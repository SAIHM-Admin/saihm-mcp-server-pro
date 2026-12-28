/**
 * An agent joining a company Enterprise plan (0.16.0), against the Enterprise rig (tests/enterprise_rig.ts, P56(a)):
 * P03 `identity-record --create` (a key with no device flow, its Enterprise mark, the refusals); P06 a join on a key
 * already here (saved plan, then one FREE probe, then the mark; no device flow on a marked key); P20 the onboard refusal
 * hints; P05 the status on a token with a pool claim; and the same requests from a custom key path as from the default.
 * Runner: npx tsx --test tests/enterprise_flow.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deriveIdentity, toHex } from '@saihm/client-pro';
import { SaihmProClient, SaihmEndpointError } from '../src/client.js';
import { failText, MAX_ERROR_MESSAGE_CHARS } from '../src/render_fence.js';
import { enterpriseRig, type RigState } from './enterprise_rig.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TSX = resolve(ROOT, 'node_modules/.bin/tsx');
const SERVER = resolve(ROOT, 'src/server.ts');
const pexec = promisify(execFile);
const root = mkdtempSync(join(tmpdir(), 'saihm-ent-'));
after(() => rmSync(root, { recursive: true, force: true }));
const SECRET = 'SAIHM_MASTER_SECRET_HEX SAIHM_MASTER_SECRET_FILE SAIHM_IDENTITY SAIHM_IDENTITY_PASSPHRASE SAIHM_TIER SAIHM_PAYMENT_METHOD SAIHM_SELF_JOIN SAIHM_AUTH_HEADER SAIHM_RECALL_CACHE_PATH SAIHM_EPHEMERAL_HOME'.split(' ');

const home = (): string => mkdtempSync(join(root, 'h-'));
const envFor = (h: string, endpoint: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: h, SAIHM_HOME: h, SAIHM_ENDPOINT_URL: endpoint, SAIHM_EPHEMERAL_HOME: '0', SAIHM_ERASURE_FEED_DIR: join(h, 'feed') };
  for (const k of SECRET) if (k !== 'SAIHM_EPHEMERAL_HOME') delete e[k];
  return { ...e, ...extra };
};
async function cli(args: string[], env: NodeJS.ProcessEnv, nodeArgs: string[] = []): Promise<{ code: number; stdout: string; stderr: string }> {
  return pexec(TSX, [...nodeArgs, SERVER, ...args], { cwd: ROOT, env, timeout: 60_000 }).then(
    (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
    (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }),
  );
}
const keyHex = (h: string): string => readFileSync(join(h, 'free-identity.key'), 'utf8').trim();
const agentOf = (hex: string): string => toHex(deriveIdentity(Uint8Array.from(Buffer.from(hex, 'hex'))).agentIdHash);
/** A home holding a key (and, when `marked`, its Enterprise mark), as `identity-record --create` leaves it. */
function keyedHome(marked: boolean, hex: string = Buffer.alloc(32, 0x40 + Math.floor(Math.random() * 60)).toString('hex')): { h: string; agent: string } {
  const h = home();
  writeFileSync(join(h, 'free-identity.key'), hex, { mode: 0o600 });
  const agent = agentOf(hex);
  if (marked) writeFileSync(join(h, `enterprise.${agent.slice(0, 16)}.json`), JSON.stringify({ kind: 'saihm-enterprise-mark', version: 1, agentIdHash: agent }), { mode: 0o600 });
  return { h, agent };
}

/** The join tool over stdio, one call. */
async function joinTool(env: NodeJS.ProcessEnv): Promise<string> {
  const proc = spawn(TSX, [SERVER], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const answers = new Map<number, (m: unknown) => void>();
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        const m = JSON.parse(line) as { id?: number };
        if (typeof m.id === 'number') answers.get(m.id)?.(m);
      } catch {
        /* not a message */
      }
    }
  });
  const rpc = (id: number, method: string, params: unknown): Promise<{ result?: { content?: Array<{ text?: string }> } }> =>
    new Promise((r) => {
      answers.set(id, r as never);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  try {
    await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return (await rpc(2, 'tools/call', { name: 'saihm_join', arguments: {} })).result?.content?.[0]?.text ?? '';
  } finally {
    proc.kill();
  }
}

// ── P03 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('P03: identity-record --create writes a mode-600 key and its mark, prints the same agent ID identity-record prints, and asks nothing', async () => {
  const rig = await enterpriseRig('pre-slot');
  try {
    const h = home();
    const made = await cli(['identity-record', '--create'], envFor(h, rig.base + '/mcp'));
    assert.equal(made.code, 0, made.stderr);
    const key = join(h, 'free-identity.key');
    assert.equal(statSync(key).mode & 0o777, 0o600);
    assert.equal(statSync(h).mode & 0o077, 0, 'the folder is not readable by others');
    const agent = agentOf(keyHex(h));
    assert.equal((JSON.parse(made.stdout) as { agentIdHash: string }).agentIdHash, agent);
    const mark = join(h, `enterprise.${agent.slice(0, 16)}.json`);
    assert.equal(statSync(mark).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(mark, 'utf8')), { kind: 'saihm-enterprise-mark', version: 1, agentIdHash: agent });
    assert.ok(!existsSync(join(h, 'join-settings.json')), 'a join alone sets something for its computer');
    assert.match(made.stderr, /plan owner/);
    assert.match(made.stderr, new RegExp(`enterprise\\.${agent.slice(0, 16)}\\.json in SAIHM_HOME; delete that file`));
    const again = await cli(['identity-record'], envFor(h, rig.base + '/mcp'));
    assert.equal((JSON.parse(again.stdout) as { agentIdHash: string }).agentIdHash, agent, 'the same agent ID as identity-record');
    assert.deepEqual(rig.log, [], 'no request at all: no device flow, no sign-in');
  } finally {
    await rig.close();
  }
});

test('P03: --create with a FILE that already exists refuses before any key is made: no key, no mark, the file unchanged', async () => {
  const h = home();
  const out = join(h, 'record.json');
  writeFileSync(out, 'keep');
  const r = await cli(['identity-record', '--create', out], envFor(h, 'http://127.0.0.1:9/mcp'));
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /no key created - .*exists already/);
  assert.equal(existsSync(join(h, 'free-identity.key')), false, 'no key');
  assert.deepEqual(readdirSync(h).filter((n) => n.startsWith('enterprise.')), [], 'no mark');
  assert.equal(readFileSync(out, 'utf8'), 'keep');
});

test('P03: with a key source already set, or a key present, --create refuses: no key, no mark, and it names the mark and the override', async () => {
  const cases: Array<[string, (h: string) => Record<string, string>]> = [
    ['SAIHM_MASTER_SECRET_HEX', () => ({ SAIHM_MASTER_SECRET_HEX: 'ab'.repeat(32) })],
    ['SAIHM_MASTER_SECRET_FILE', (h) => ({ SAIHM_MASTER_SECRET_FILE: join(h, 'other.key') })],
    ['SAIHM_IDENTITY', () => ({ SAIHM_IDENTITY: 'saihm-id1.x.y', SAIHM_IDENTITY_PASSPHRASE: 'AAAAA-BBBBB-CCCCC-DDDDD' })],
    ['a key already present', (h) => (writeFileSync(join(h, 'free-identity.key'), 'cd'.repeat(32), { mode: 0o600 }), {})],
  ];
  for (const [what, extra] of cases) {
    const h = home();
    const ex = extra(h);
    const before = existsSync(join(h, 'free-identity.key')) ? keyHex(h) : null;
    const r = await cli(['identity-record', '--create'], envFor(h, 'http://127.0.0.1:9/mcp', ex));
    assert.equal(r.code, 1, what);
    assert.match(r.stderr, /^saihm: no key created - /, what);
    assert.match(r.stderr, /enterprise\.<first 16 characters of its agent ID>\.json in SAIHM_HOME; delete that file/, what);
    assert.equal(existsSync(join(h, 'free-identity.key')) ? keyHex(h) : null, before, `${what}: no key written`);
    assert.ok(!readdir(h).some((n) => n.startsWith('enterprise.')), `${what}: no mark`);
  }
});

test('P03: refuses a temporary home and a SAIHM_HOME with the shape of a key; under SAIHM_SELF_JOIN=0 it creates and says to name the key file', async () => {
  const t = home();
  const temp = await cli(['identity-record', '--create'], envFor(t, 'http://127.0.0.1:9/mcp', { SAIHM_EPHEMERAL_HOME: '1' }));
  assert.equal(temp.code, 1);
  assert.match(temp.stderr, /SAIHM_EPHEMERAL_HOME marks this home as temporary/);
  assert.ok(!existsSync(join(t, 'free-identity.key')));
  const shaped = join(home(), 'ab'.repeat(32));
  const ks = await cli(['identity-record', '--create'], envFor(shaped, 'http://127.0.0.1:9/mcp'));
  assert.equal(ks.code, 1);
  assert.match(ks.stderr, /no key is created there/);
  const off = home();
  const r = await cli(['identity-record', '--create'], envFor(off, 'http://127.0.0.1:9/mcp', { SAIHM_SELF_JOIN: '0' }));
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /Under SAIHM_SELF_JOIN=0 the default key file is not read: set SAIHM_MASTER_SECRET_FILE/);
  assert.equal((JSON.parse(r.stdout) as { agentIdHash: string }).agentIdHash, agentOf(keyHex(off)));
});

const readdir = (d: string): string[] => (existsSync(d) ? readdirSync(d) : []);

/** A preload that fails the Enterprise mark's write as a full disk would, before the CLI loads (the key's own writes, and the record's, are untouched). */
function failMarkPreload(): string {
  const preload = join(root, 'fail-mark.mjs');
  writeFileSync(
    preload,
    "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst real = fs.writeFileSync;\n" +
      'fs.writeFileSync = function (p, ...rest) {\n' +
      "  if (typeof p === 'string' && /enterprise\\.[0-9a-f]{16}\\.json$/.test(p)) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });\n" +
      '  return real.call(this, p, ...rest);\n};\nsyncBuiltinESMExports();\n',
  );
  return preload;
}

/** A preload that fails every write through an open file descriptor, as a full disk would: the record --create writes into the FILE it opened. */
function failFdWritePreload(): string {
  const preload = join(root, 'fail-fd-write.mjs');
  writeFileSync(
    preload,
    "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst real = fs.writeFileSync;\n" +
      'fs.writeFileSync = function (p, ...rest) {\n' +
      "  if (typeof p === 'number') throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });\n" +
      '  return real.call(this, p, ...rest);\n};\nsyncBuiltinESMExports();\n',
  );
  return preload;
}

test('P03: --create FILE whose record cannot be written after the key and mark exist: the empty FILE is removed, the agent ID is given, and the recovery is named', async () => {
  const h = home();
  const out = join(h, 'record.json');
  const r = await cli(['identity-record', '--create', out], envFor(h, 'http://127.0.0.1:9/mcp'), ['--import', pathToFileURL(failFdWritePreload()).href]);
  assert.equal(r.code, 1, r.stderr);
  const agent = agentOf(keyHex(h));
  assert.match(r.stderr, /could not be written: ENOSPC\. The key and its mark stay; its agent ID \(agentIdHash\) is ([0-9a-f]{64})\. To write the record, run identity-record without --create/);
  assert.ok(r.stderr.includes(agent), 'the agent ID of the key on disk');
  assert.equal(existsSync(out), false, 'the empty FILE is removed');
  assert.equal(existsSync(join(h, `enterprise.${agent.slice(0, 16)}.json`)), true, 'the mark stays');
});

test('P03: under SAIHM_SELF_JOIN=0 the same failure names SAIHM_MASTER_SECRET_FILE for the recovery, since the default key file is not read then', async () => {
  const h = home();
  const out = join(h, 'record.json');
  const r = await cli(['identity-record', '--create', out], envFor(h, 'http://127.0.0.1:9/mcp', { SAIHM_SELF_JOIN: '0' }), ['--import', pathToFileURL(failFdWritePreload()).href]);
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /To write the record, run identity-record without --create, with SAIHM_MASTER_SECRET_FILE set to the key file above\./);
});

test('P03: a mark that cannot be written after the key was made: --create says the key is there, unmarked, and names the recovery; the key stays', async () => {
  const h = home();
  const r = await cli(['identity-record', '--create'], envFor(h, 'http://127.0.0.1:9/mcp'), ['--import', pathToFileURL(failMarkPreload()).href]);
  assert.equal(r.code, 1, r.stderr);
  assert.doesNotMatch(r.stderr, /no key created/, 'the key WAS created');
  assert.match(r.stderr, new RegExp(`created this agent's key: ${join(h, 'free-identity.key').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, readable only by you`));
  assert.match(r.stderr, /could not be marked for a company Enterprise plan - .*ENOSPC/);
  assert.match(r.stderr, /run identity-record \(without --create\) for its agent ID/);
  assert.equal(statSync(join(h, 'free-identity.key')).mode & 0o777, 0o600, 'the key stays');
  assert.deepEqual(readdir(h).filter((n) => n.startsWith('enterprise.')), [], 'positive control: no mark was written');
});

test('P03: under SAIHM_SELF_JOIN=0, a mark that cannot be written: the way on names SAIHM_MASTER_SECRET_FILE, and that run prints the agent ID', async () => {
  const h = home();
  const out = join(h, 'record.json');
  const r = await cli(['identity-record', '--create', out], envFor(h, 'http://127.0.0.1:9/mcp', { SAIHM_SELF_JOIN: '0' }), ['--import', pathToFileURL(failMarkPreload()).href]);
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /could not be marked for a company Enterprise plan - .*ENOSPC/);
  assert.match(r.stderr, /run identity-record \(without --create\) with SAIHM_MASTER_SECRET_FILE set to that path for its agent ID/);
  assert.match(r.stderr, /Under SAIHM_SELF_JOIN=0 the default key file is not read: set SAIHM_MASTER_SECRET_FILE to that path in the settings\./);
  assert.equal(existsSync(out), false, 'the record file it made first is removed: no record went into it');
  // The way on works as the text names it; the run it named before is refused under SAIHM_SELF_JOIN=0.
  const named = await cli(['identity-record'], envFor(h, 'http://127.0.0.1:9/mcp', { SAIHM_SELF_JOIN: '0', SAIHM_MASTER_SECRET_FILE: join(h, 'free-identity.key') }));
  assert.equal(named.code, 0, named.stderr);
  assert.equal((JSON.parse(named.stdout) as { agentIdHash: string }).agentIdHash, agentOf(keyHex(h)));
  const bare = await cli(['identity-record'], envFor(h, 'http://127.0.0.1:9/mcp', { SAIHM_SELF_JOIN: '0' }));
  assert.equal(bare.code, 1);
  assert.match(bare.stderr, /no SAIHM identity is configured here/);
});

test('P03: --create with a FILE that cannot be made - a folder not there or not writable, a link to nothing, a name ending in "/" - refuses before any key is made', async () => {
  const cases: Array<[string, (h: string) => string, RegExp]> = [
    ['a folder that is not there', (h) => join(h, 'no-such-folder', 'record.json'), /^saihm: no key created - that file could not be created: ENOENT\. /],
    ['a link to a file that is not there', (h) => (symlinkSync(join(h, 'nowhere', 'record.json'), join(h, 'record.json')), join(h, 'record.json')), /^saihm: no key created - a file or link by that name exists already/],
    ['a name ending in "/"', (h) => `${join(h, 'record')}/`, /^saihm: no key created - that file could not be created: E[A-Z]+\. /],
  ];
  // A folder this user cannot write in (root writes anywhere, so the case is not built there).
  if (process.getuid?.() !== 0) cases.push(['a read-only folder', (h) => (mkdirSync(join(h, 'ro'), { mode: 0o500 }), join(h, 'ro', 'record.json')), /^saihm: no key created - that file could not be created: EACCES\. /]);
  for (const [what, target, said] of cases) {
    const h = home();
    const r = await cli(['identity-record', '--create', target(h)], envFor(h, 'http://127.0.0.1:9/mcp'));
    assert.equal(r.code, 1, `${what}: ${r.stderr}`);
    assert.match(r.stderr, said, what);
    assert.equal(existsSync(join(h, 'free-identity.key')), false, `${what}: no key`);
    assert.deepEqual(readdir(h).filter((n) => n.startsWith('enterprise.')), [], `${what}: no mark`);
    assert.ok(!existsSync(join(h, 'nowhere')) && !existsSync(join(h, 'record')), `${what}: nothing made where the name points`);
    if (existsSync(join(h, 'ro'))) chmodSync(join(h, 'ro'), 0o700);
  }
  const linked = home();
  symlinkSync(join(linked, 'nowhere', 'record.json'), join(linked, 'record.json'));
  await cli(['identity-record', '--create', join(linked, 'record.json')], envFor(linked, 'http://127.0.0.1:9/mcp'));
  assert.ok(lstatSync(join(linked, 'record.json')).isSymbolicLink(), 'the link is kept');
});

test('P03: --create with a FILE it can make writes the record into it; refused after it made the file (a temporary home, a key already here), it removes the file', async () => {
  const h = home();
  const out = join(h, 'record.json');
  const made = await cli(['identity-record', '--create', out], envFor(h, 'http://127.0.0.1:9/mcp'));
  assert.equal(made.code, 0, made.stderr);
  assert.equal((JSON.parse(readFileSync(out, 'utf8')) as { agentIdHash: string }).agentIdHash, agentOf(keyHex(h)), 'the record of the key it made');
  const umask = process.umask(0);
  process.umask(umask);
  assert.equal(statSync(out).mode & 0o777, 0o644 & ~umask);
  for (const [what, extra, prep] of [
    ['a temporary home', { SAIHM_EPHEMERAL_HOME: '1' }, (): void => undefined],
    ['a key already here', {}, (d: string): void => writeFileSync(join(d, 'free-identity.key'), 'cd'.repeat(32), { mode: 0o600 })],
  ] as const) {
    const d = home();
    prep(d);
    const file = join(d, 'record.json');
    const r = await cli(['identity-record', '--create', file], envFor(d, 'http://127.0.0.1:9/mcp', extra));
    assert.equal(r.code, 1, `${what}: ${r.stderr}`);
    assert.match(r.stderr, /^saihm: no key created - /, what);
    assert.equal(existsSync(file), false, `${what}: the file it made is removed`);
    assert.deepEqual(readdir(d).filter((n) => n.startsWith('enterprise.')), [], `${what}: no mark`);
  }
});

// ── P06 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const waitingRe = (agent: string): RegExp =>
  new RegExp(`set up for a company Enterprise plan \\(enterprise\\.${agent.slice(0, 16)}\\.json in SAIHM_HOME\\).*no free activation was started.*plan owner.*delete that file`, 's');

test('P06: a marked key with no saved plan and no slot: the probe runs first and finds nothing, then the join and free-join wait for the slot, with no device flow', async () => {
  for (const arm of ['tool', 'free-join'] as const) {
    const rig = await enterpriseRig('pre-slot');
    try {
      const { h, agent } = keyedHome(true);
      const text = arm === 'tool' ? await joinTool(envFor(h, rig.base + '/mcp')) : (await cli(['free-join'], envFor(h, rig.base + '/mcp'))).stdout;
      assert.match(text, waitingRe(agent), arm);
      assert.deepEqual(rig.onboards, ['FREE'], `${arm}: one FREE probe, first`);
      assert.equal(rig.deviceFlow(), 0, `${arm}: no device flow`);
      assert.ok(!existsSync(join(h, `plan.${agent.slice(0, 16)}.json`)), `${arm}: no plan saved`);
    } finally {
      await rig.close();
    }
  }
});

test('P06: a marked key whose slot is usable: the probe finds the plan, nothing to join, plan saved; a saved plan answers with no request', async () => {
  const rig = await enterpriseRig('slot');
  try {
    const { h, agent } = keyedHome(true);
    assert.match(await joinTool(envFor(h, rig.base + '/mcp')), /holds the ENTERPRISE plan, found from the server\. There is nothing to join/);
    assert.equal(rig.deviceFlow(), 0);
    const plan = JSON.parse(readFileSync(join(h, `plan.${agent.slice(0, 16)}.json`), 'utf8')) as { tier: string };
    assert.equal(plan.tier, 'ENTERPRISE', 'the plan the probe found is saved');
    rig.log.length = 0;
    const r = await cli(['free-join'], envFor(h, rig.base + '/mcp'));
    assert.match(r.stdout, /holds the ENTERPRISE plan/);
    assert.deepEqual(rig.log, [], 'a saved plan answers with no request');
  } finally {
    await rig.close();
  }
});

test('P06: an unmarked key with no plan: one FREE probe, then the join goes on as in 0.15.0 (the device flow starts)', async () => {
  const rig = await enterpriseRig('pre-slot');
  try {
    const { h } = keyedHome(false);
    await cli(['free-join'], envFor(h, rig.base + '/mcp'));
    assert.equal(rig.onboards[0], 'FREE', 'the probe came first');
    assert.ok(rig.deviceFlow() >= 1, 'then the free device flow started');
  } finally {
    await rig.close();
  }
});

test('P06: the mark holds with SAIHM_TIER=FREE set too: the join and free-join wait for the slot, with no device flow', async () => {
  for (const arm of ['tool', 'free-join'] as const) {
    const rig = await enterpriseRig('pre-slot');
    try {
      const { h, agent } = keyedHome(true);
      const env = envFor(h, rig.base + '/mcp', { SAIHM_TIER: 'FREE' });
      const text = arm === 'tool' ? await joinTool(env) : (await cli(['free-join'], env)).stdout;
      assert.match(text, waitingRe(agent), arm);
      assert.deepEqual(rig.onboards, ['FREE'], `${arm}: one FREE probe`);
      assert.equal(rig.deviceFlow(), 0, `${arm}: no device flow`);
    } finally {
      await rig.close();
    }
  }
});

test('P06: the SAIHM_SELF_JOIN=0 route the docs give (SAIHM_TIER=FREE, the marked key named by SAIHM_MASTER_SECRET_FILE): free-join waits, a memory call names the mark, and a filled slot is found at sign-in', async () => {
  const { h, agent } = keyedHome(true);
  const extra = { SAIHM_SELF_JOIN: '0', SAIHM_TIER: 'FREE', SAIHM_MASTER_SECRET_FILE: join(h, 'free-identity.key') };
  const pre = await enterpriseRig('pre-slot');
  try {
    assert.match((await cli(['free-join'], envFor(h, pre.base + '/mcp', extra))).stdout, waitingRe(agent));
    assert.equal(pre.deviceFlow(), 0, 'no device flow');
    const e = await statusOnEnv(envFor(h, pre.base + '/mcp', extra)).then(() => undefined, (x: unknown) => x);
    assert.ok(e instanceof SaihmEndpointError, String(e));
    assert.match(e.message, /This key is set up for a company Enterprise plan: its owner adds this agent ID to a slot\./);
  } finally {
    await pre.close();
  }
  const slot = await enterpriseRig('slot');
  try {
    await statusOnEnv(envFor(h, slot.base + '/mcp', extra));
    assert.deepEqual(slot.onboards, ['FREE', 'ENTERPRISE'], 'a FREE sign-in, then one on the plan its answer named');
  } finally {
    await slot.close();
  }
});

// ── P20 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function refusedFreeSignIn(marked: boolean, selfJoin: boolean): Promise<string> {
  const rig = await enterpriseRig('pre-slot');
  const { h, agent } = keyedHome(marked);
  const saved = Object.fromEntries(['SAIHM_HOME', 'HOME', 'SAIHM_SELF_JOIN'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { SAIHM_HOME: h, HOME: h });
  if (!selfJoin) process.env.SAIHM_SELF_JOIN = '0';
  else delete process.env.SAIHM_SELF_JOIN;
  try {
    const c = new SaihmProClient(rig.base + '/mcp', undefined, Uint8Array.from(Buffer.from(keyHex(h), 'hex')), { tier: 'FREE', detectPlan: true });
    assert.equal(c.agentIdHash, agent);
    const e = await c.status().then(() => undefined, (x: unknown) => x);
    assert.ok(e instanceof SaihmEndpointError, String(e));
    const shown = failText(e);
    assert.ok(e.message.length <= MAX_ERROR_MESSAGE_CHARS && shown.endsWith(e.message), `rendered whole: ${e.message.length} characters`);
    return e.message;
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rig.close();
  }
}

test('P20: on a marked key a refused free sign-in says only the slot route, naming the mark and its override', async () => {
  const m = await refusedFreeSignIn(true, true);
  assert.match(m, /This key is set up for a company Enterprise plan: its owner adds this agent ID to a slot\. For a personal key, delete enterprise\.[0-9a-f]{16}\.json in SAIHM_HOME\.$/);
  assert.doesNotMatch(m, /free join|Free join/i);
});

test('P20: unmarked, the hint names "Add SAIHM", the renewal of a plan that ended (0.17.0) and the Enterprise route; under SAIHM_SELF_JOIN=0 no activation phrase at all', async () => {
  const on = await refusedFreeSignIn(false, true);
  assert.match(on, /Free join waiting\? Use its link and code, or say "Add SAIHM"\. Plan ended\? Run npx -y @saihm\/mcp-server-pro upgrade PRO [0-9a-f]{16}\. Enterprise plan\? Ask its owner\.$/);
  assert.doesNotMatch(on, /Join SAIHM/);
  const off = await refusedFreeSignIn(false, false);
  assert.match(off, /link and code\. Plan ended\? Run npx -y @saihm\/mcp-server-pro upgrade PRO [0-9a-f]{16}\. Enterprise plan\? Ask its owner\.$/);
  assert.doesNotMatch(off, /Add SAIHM|Join SAIHM|saihm_join/);
});

// ── P05 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function statusOn(state: RigState): Promise<{ text: string; structured: Record<string, unknown> }> {
  const rig = await enterpriseRig(state);
  const { h } = keyedHome(false);
  const proc = spawn(TSX, [SERVER], { cwd: ROOT, env: envFor(h, rig.base + '/mcp'), stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const got = new Map<number, (m: unknown) => void>();
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        const m = JSON.parse(line) as { id?: number };
        if (typeof m.id === 'number') got.get(m.id)?.(m);
      } catch {
        /* not a message */
      }
    }
  });
  const rpc = (id: number, method: string, params: unknown): Promise<{ result: { content: Array<{ text: string }>; structuredContent: Record<string, unknown>; isError?: boolean } }> =>
    new Promise((r) => {
      got.set(id, r as never);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  try {
    await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const r = (await rpc(2, 'tools/call', { name: 'saihm_status', arguments: {} })).result;
    assert.notEqual(r.isError, true, r.content[0]?.text);
    return { text: r.content[0]!.text, structured: r.structuredContent };
  } finally {
    proc.kill();
    await rig.close();
  }
}

test('P05: on a token with a pool claim the status says "Enterprise plan" and its period end, in one line and one additive field, never the slot id or a quota share', { timeout: 120_000 }, async () => {
  const ent = await statusOn('slot');
  assert.match(ent.text, /\n {2}Enterprise plan {2}period-end=2027-01-01T00:00:00\.000Z(\n|$)/);
  assert.deepEqual(ent.structured.enterprise, { periodEnd: '2027-01-01T00:00:00.000Z' });
  const all = JSON.stringify(ent);
  for (const leak of ['slotId', 'f'.repeat(32), 'quotaPpm', '500000']) assert.ok(!all.includes(leak), `no ${leak} anywhere`);
  const retail = await statusOn('retail');
  assert.doesNotMatch(retail.text, /Enterprise/);
  assert.ok(!('enterprise' in retail.structured), 'a plan bought with the key: no enterprise field at all');
});

// ── P56(a): the same requests from a custom key path as from the default one ─────────────────────────────────────────
test('P56(a): one key at the default path and at a custom SAIHM_MASTER_SECRET_FILE path sends the same sign-in requests', async () => {
  const runs: string[][] = [];
  const hex = Buffer.alloc(32, 0x5e).toString('hex');
  for (const where of ['default', 'custom'] as const) {
    const rig = await enterpriseRig('slot');
    const { h } = keyedHome(false, hex);
    const extra: Record<string, string> = {};
    if (where === 'custom') {
      const custom = join(h, 'elsewhere', 'agent.key');
      mkdirSync(dirname(custom), { recursive: true });
      copyFileSync(join(h, 'free-identity.key'), custom);
      rmSync(join(h, 'free-identity.key'));
      extra.SAIHM_MASTER_SECRET_FILE = custom;
    }
    try {
      await statusOnEnv(envFor(h, rig.base + '/mcp', extra));
      runs.push(rig.sent);
    } finally {
      await rig.close();
    }
  }
  assert.ok(runs[0]!.length >= 2, 'positive control: a FREE sign-in, then one on the plan it named');
  assert.deepEqual(runs[1], runs[0]);
});

async function statusOnEnv(env: NodeJS.ProcessEnv): Promise<void> {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('SAIHM_')) delete process.env[k];
  Object.assign(process.env, env);
  try {
    await SaihmProClient.bootFromEnv().status();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
