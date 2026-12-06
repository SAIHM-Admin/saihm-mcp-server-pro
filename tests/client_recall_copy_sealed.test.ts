/**
 * The recall copy encrypted at rest (0.16.0). Before, the copy kept every recalled memory as plaintext JSON in
 * `recall.<first 16 of the agent ID>.json` (or the file SAIHM_RECALL_CACHE_PATH names). Now each entry is sealed under a
 * key derived from the identity's key, bound to its cellId, version and commitment; the default copy has a new name; the
 * old default file and the temporary files its saves left are removed at every start, whatever the copy setting; an
 * old-format file at an explicit path is re-sealed when it is loaded, under the file's lock; and `saihm_status` says
 * what the start did. Against a local stub endpoint only (tests/copy_endpoint_mock.ts).
 * Runner: npx tsx --test tests/client_recall_copy_sealed.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deriveIdentity, toHex } from '@saihm/client-pro';
import { SaihmProClient } from '../src/client.js';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';
import { openIndependently } from './recall_copy_view.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const TSX = resolve(HERE, '../node_modules/.bin/tsx');
const MASTER = Buffer.alloc(32, 0x5a);
const OTHER = Buffer.alloc(32, 0x3c);
const agentIdOf = (master: Uint8Array): string => toHex(deriveIdentity(Uint8Array.from(master)).agentIdHash);
const ID16 = agentIdOf(MASTER).slice(0, 16);
// Never this user's real ~/.saihm: the feed and the home of every client here are under one scratch folder.
const scratchRoot = mkdtempSync(join(tmpdir(), 'saihm-sealed-root-'));
process.env.SAIHM_ERASURE_FEED_DIR = join(scratchRoot, 'feed');
process.env.SAIHM_HOME = join(scratchRoot, 'home');
after(() => rmSync(scratchRoot, { recursive: true, force: true }));

/** Every regular file under `dir` (recursively) whose bytes hold `text`. */
function filesHolding(dir: string, text: string): string[] {
  const needle = Buffer.from(text, 'utf8');
  const hits: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      const st = lstatSync(f);
      if (st.isDirectory()) walk(f);
      else if (st.isFile() && readFileSync(f).includes(needle)) hits.push(f);
    }
  };
  walk(dir);
  return hits;
}

/** A copy file in the format versions before 0.16.0 wrote: each memory's text in the clear. */
const legacyCopy = (cells: Record<string, string>): string =>
  JSON.stringify(Object.fromEntries(Object.entries(cells).map(([id, text]) => [id, { cellId: id, plaintext: text, seq: '1', commitmentHash: 'ab'.repeat(32) }])));

const ENV_KEYS = [
  'HOME', 'SAIHM_HOME', 'SAIHM_ENDPOINT_URL', 'SAIHM_AUTH_HEADER', 'SAIHM_MASTER_SECRET_HEX', 'SAIHM_MASTER_SECRET_FILE',
  'SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_TIER', 'SAIHM_PAYMENT_METHOD', 'SAIHM_SELF_JOIN', 'SAIHM_EPHEMERAL_HOME',
  'SAIHM_RECALL_CACHE', 'SAIHM_RECALL_CACHE_PATH', 'SAIHM_ERASURE_FEED', 'SAIHM_ERASURE_FEED_DIR', 'SAIHM_SESSION_CACHE',
  'SAIHM_SEQ_STATE_PATH', 'SAIHM_EVENTS',
];

/** Run `fn` with a fresh home holding the default key file, a stub endpoint and these settings; restore everything after. */
async function withHome(env: Record<string, string>, fn: (s: { home: string; ep: CopyEndpoint }) => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const home = mkdtempSync(join(tmpdir(), 'saihm-sealed-'));
  const ep = await copyEndpoint();
  for (const k of ENV_KEYS) delete process.env[k];
  writeFileSync(join(home, 'free-identity.key'), MASTER.toString('hex'), { mode: 0o600 });
  Object.assign(process.env, {
    HOME: home,
    SAIHM_HOME: home,
    SAIHM_ENDPOINT_URL: ep.url,
    SAIHM_AUTH_HEADER: 'Bearer test',
    SAIHM_TIER: 'PRO',
    SAIHM_EPHEMERAL_HOME: '0',
    SAIHM_ERASURE_FEED_DIR: join(home, 'feed'),
    ...env,
  });
  try {
    await fn({ home, ep });
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await ep.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const quietly = async <T>(fn: () => Promise<T>): Promise<T> => {
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    return await fn();
  } finally {
    process.stderr.write = write;
  }
};

test('sealed at rest: the copy file holds no memory text, and each entry opens only under this identity\'s key at its own id and version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saihm-sealed-file-'));
  const ep = await copyEndpoint();
  const path = join(dir, 'copy.json');
  try {
    const c = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallCachePath: path });
    const a = await c.remember('ALPHA private note about the launch');
    const b = await c.remember('BRAVO second private note');
    assert.equal((await c.recall()).length, 2);
    assert.deepEqual(filesHolding(dir, 'ALPHA private note'), [], 'no file holds the first memory\'s text');
    assert.deepEqual(filesHolding(dir, 'BRAVO second'), [], 'no file holds the second memory\'s text');
    // Positive control: the entries ARE the memories, sealed as specified, under this identity's key.
    const opened = openIndependently(path, MASTER);
    assert.equal(opened.get(a.cellId), 'ALPHA private note about the launch');
    assert.equal(opened.get(b.cellId), 'BRAVO second private note');
    // Each entry is bound to its cellId: swapped, neither opens, and a fresh session fetches both again.
    const file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, { sealed: string }>;
    [file[a.cellId]!.sealed, file[b.cellId]!.sealed] = [file[b.cellId]!.sealed, file[a.cellId]!.sealed];
    writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
    const fresh = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallCachePath: path });
    const r0 = ep.reads();
    const texts = (await fresh.recall()).map((x) => x.plaintext).sort();
    assert.deepEqual(texts, ['ALPHA private note about the launch', 'BRAVO second private note']);
    assert.equal(ep.reads() - r0, 2, 'both moved entries were left out and read again');
    // Another identity at the same path opens nothing of it (its own endpoint holds none of its memories, so what it
    // recalls can only have come from the file).
    const otherEp = await copyEndpoint();
    try {
      const other = new SaihmProClient(otherEp.url, 'Bearer test', Uint8Array.from(OTHER), { tier: 'PRO', recallCachePath: path });
      assert.equal((await other.recall()).length, 0, 'the other identity opened none of these');
    } finally {
      await otherEp.close();
    }
  } finally {
    await ep.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('default path: the copy is recall.<id16>.sealed.json, and after a recall no file under SAIHM_HOME holds a memory\'s text', async () => {
  await withHome({}, async ({ home }) => {
    const c = SaihmProClient.bootFromEnv();
    await c.remember('CHARLIE the default copy holds this');
    await c.recall();
    assert.ok(existsSync(join(home, `recall.${ID16}.sealed.json`)), 'the sealed copy is under its new name');
    assert.ok(!existsSync(join(home, `recall.${ID16}.json`)), 'nothing is written under the old name');
    assert.deepEqual(filesHolding(home, 'CHARLIE the default'), []);
    assert.equal(openIndependently(join(home, `recall.${ID16}.sealed.json`), MASTER).size, 1, 'positive control: the memory is in the copy');
  });
});

for (const [name, env] of [
  ['the copy on (default)', {}],
  ['SAIHM_RECALL_CACHE=0', { SAIHM_RECALL_CACHE: '0' }],
  ['a temporary home', { SAIHM_EPHEMERAL_HOME: '1' }],
  ['an explicit SAIHM_RECALL_CACHE_PATH elsewhere', { SAIHM_RECALL_CACHE_PATH: '' }],
] as const) {
  test(`the old unencrypted default copy and its stale temporary files are removed at EVERY start, with ${name}`, async () => {
    await withHome({}, async ({ home }) => {
      if ('SAIHM_RECALL_CACHE_PATH' in env) process.env.SAIHM_RECALL_CACHE_PATH = join(home, 'elsewhere', 'copy.json');
      else Object.assign(process.env, env);
      const legacy = join(home, `recall.${ID16}.json`);
      const leftover = `${legacy}.tmp.999999.1700000000000`;
      for (let start = 1; start <= 2; start++) {
        writeFileSync(legacy, legacyCopy({ x: `DELTA old plaintext, start ${start}` }), { mode: 0o600 });
        writeFileSync(leftover, legacyCopy({ y: 'ECHO stranded by a kill' }), { mode: 0o600 });
        const c = await quietly(async () => SaihmProClient.bootFromEnv());
        assert.ok(!existsSync(legacy), `start ${start}: the old copy is gone`);
        assert.ok(!existsSync(leftover), `start ${start}: the temporary file its killed save left is gone`);
        assert.equal(c.oldRecallCopy, 'removed', `start ${start}: the status says so`);
        assert.deepEqual(filesHolding(home, 'old plaintext'), []);
        assert.deepEqual(filesHolding(home, 'ECHO stranded'), []);
      }
      // Nothing left to remove: nothing to say.
      assert.equal((await quietly(async () => SaihmProClient.bootFromEnv())).oldRecallCopy, null);
    });
  });
}

test('explicit path: an old-format file is re-sealed when it is loaded, and the status says so', async () => {
  await withHome({}, async ({ home }) => {
    const path = join(home, 'mine', 'copy.json');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, legacyCopy({ f1: 'FOXTROT kept by an older client', f2: 'GOLF also older' }), { mode: 0o600 });
    process.env.SAIHM_RECALL_CACHE_PATH = path;
    const c = SaihmProClient.bootFromEnv();
    assert.equal(c.oldRecallCopy, 'resealed');
    assert.deepEqual(filesHolding(home, 'FOXTROT kept'), [], 'the text left the file');
    assert.deepEqual(filesHolding(home, 'GOLF also'), []);
    const opened = openIndependently(path, MASTER);
    assert.deepEqual([...opened.values()].sort(), ['FOXTROT kept by an older client', 'GOLF also older'], 'nothing was lost: both re-sealed');
  });
});

test('an explicit SAIHM_RECALL_CACHE_PATH naming the old default name is the copy in use: re-sealed at load, never removed as the old copy', async () => {
  await withHome({}, async ({ home }) => {
    const legacy = join(home, `recall.${ID16}.json`);
    writeFileSync(legacy, legacyCopy({ n1: 'NOVEMBER kept at the old name on purpose' }), { mode: 0o600 });
    process.env.SAIHM_RECALL_CACHE_PATH = legacy;
    for (let start = 1; start <= 2; start++) {
      const c = await quietly(async () => SaihmProClient.bootFromEnv());
      assert.ok(existsSync(legacy), `start ${start}: the copy in use is still there`);
      assert.deepEqual([...openIndependently(legacy, MASTER).values()], ['NOVEMBER kept at the old name on purpose'], `start ${start}: nothing lost`);
      assert.equal(c.oldRecallCopy, start === 1 ? 'resealed' : null, `start ${start}: re-sealed once, never "removed"`);
    }
    assert.deepEqual(filesHolding(home, 'NOVEMBER kept'), [], 'and it is sealed');
  });
});

test('a library client built with persistRecallCache removes the old unencrypted default copy too; one that keeps no copy touches nothing', async () => {
  await withHome({}, async ({ home, ep }) => {
    const legacy = join(home, `recall.${ID16}.json`);
    writeFileSync(legacy, legacyCopy({ o: 'OSCAR old plaintext' }), { mode: 0o600 });
    const plain = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO' });
    assert.ok(existsSync(legacy), 'a client that keeps no copy removes nothing');
    assert.equal(plain.oldRecallCopy, null);
    const keeping = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', persistRecallCache: true });
    assert.ok(!existsSync(legacy), 'the old copy is gone');
    assert.equal(keeping.oldRecallCopy, 'removed', 'and the client says so');
    assert.deepEqual(filesHolding(home, 'OSCAR old'), []);
  });
});

test('stale temporary files beside an explicit copy are removed at start', async () => {
  await withHome({}, async ({ home }) => {
    const path = join(home, 'mine', 'copy.json');
    mkdirSync(dirname(path), { recursive: true });
    const stranded = `${path}.tmp.999999.1700000000000`;
    writeFileSync(stranded, legacyCopy({ h: 'HOTEL stranded beside the copy' }), { mode: 0o600 });
    process.env.SAIHM_RECALL_CACHE_PATH = path;
    SaihmProClient.bootFromEnv();
    assert.ok(!existsSync(stranded), 'the temporary file a killed save left is gone');
    assert.deepEqual(filesHolding(home, 'HOTEL stranded'), []);
  });
});

test('the re-seal holds the file\'s lock: a forget by an older session that lands while it waits is not undone (the 0.7.0 race)', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saihm-sealed-lock-'));
  const ep = await copyEndpoint();
  const path = join(dir, 'copy.json');
  const lock = `${path}.lock`;
  try {
    writeFileSync(path, legacyCopy({ x: 'INDIA forgotten by the older session', y: 'JULIET kept' }), { mode: 0o600 });
    // The older session's forget holds the lock (a live holder: this process) while it removes the cell.
    writeFileSync(lock, `${process.pid} ${Date.now()} older-session`, { mode: 0o600 });
    const script = join(dir, 'child.mts');
    writeFileSync(
      script,
      `import { SaihmProClient } from ${JSON.stringify(pathToFileURL(resolve(HERE, '../src/client.ts')).href)};\n` +
        `process.stdout.write('ready\\n');\n` +
        `const c = new SaihmProClient(process.env.EP, 'Bearer test', Uint8Array.from(Buffer.from(process.env.MK, 'hex')), { tier: 'PRO', recallCachePath: process.env.CP });\n` +
        `process.stdout.write('loaded ' + String(c.oldRecallCopy) + '\\n');\n`,
    );
    const child = spawn(TSX, [script], {
      env: { ...process.env, EP: ep.url, MK: MASTER.toString('hex'), CP: path, SAIHM_HOME: join(dir, 'home'), SAIHM_ERASURE_FEED: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const ready = new Promise<void>((r) => child.stdout.on('data', (d) => ((out += d), out.includes('ready') && r())));
    const exited = new Promise<number>((r) => child.on('close', (code) => r(code ?? -1)));
    await ready;
    await new Promise((r) => setTimeout(r, 400)); // the child has read the old file and now waits for the lock
    writeFileSync(path, legacyCopy({ y: 'JULIET kept' }), { mode: 0o600 }); // the forget's own save, under the lock
    unlinkSync(lock);
    assert.equal(await exited, 0);
    assert.match(out, /loaded resealed/);
    assert.deepEqual([...openIndependently(path, MASTER).values()], ['JULIET kept'], 'the forgotten cell did not come back, sealed or not');
    assert.deepEqual(filesHolding(dir, 'INDIA forgotten'), []);
    assert.deepEqual(filesHolding(dir, 'JULIET kept'), [], 'and the file is sealed');
  } finally {
    await ep.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('forget purges the sealed entry, and a warm recall reads no memory again (delta recall kept)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saihm-sealed-forget-'));
  const ep = await copyEndpoint();
  const path = join(dir, 'copy.json');
  try {
    const c = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallCachePath: path });
    const k = await c.remember('KILO to be forgotten');
    const l = await c.remember('LIMA to keep');
    await c.recall();
    const r0 = ep.reads();
    assert.equal((await c.recall()).length, 2);
    assert.equal(ep.reads() - r0, 0, 'a warm copy reads nothing again');
    await c.forget(k.cellId);
    const file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(file), [l.cellId], 'the forgotten entry left the file');
    assert.deepEqual([...openIndependently(path, MASTER).values()], ['LIMA to keep']);
    assert.deepEqual((await c.recall()).map((x) => x.plaintext), ['LIMA to keep']);
  } finally {
    await ep.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the copy key is this identity\'s alone: a random key never opens an entry (negative control of the independent opener)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saihm-sealed-neg-'));
  const ep = await copyEndpoint();
  const path = join(dir, 'copy.json');
  try {
    const c = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallCachePath: path });
    await c.remember('MIKE sealed');
    await c.recall();
    assert.throws(() => openIndependently(path, randomBytes(32)), 'another key cannot open the entry');
    assert.equal(openIndependently(path, MASTER).size, 1);
  } finally {
    await ep.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
