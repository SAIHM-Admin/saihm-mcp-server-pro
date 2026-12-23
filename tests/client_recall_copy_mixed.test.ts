/**
 * The encrypted recall copy beside a 0.15.0 client on the same key at the same time (0.16.0), both paths, with a REAL
 * 0.15.0 MCP server process (the published package, installed as the dev dependency `saihm-mcp-server-pro-0150`) and a
 * 0.16.0 one, both started from their own code, against one local stub endpoint.
 *
 * What holds while an older client still writes the same key's copy, and what each switch costs:
 *  - DEFAULT path: 0.16.0 keeps its copy under a new name and removes the old unencrypted `recall.<id16>.json` at every
 *    start; the 0.15.0 client writes that file again at its next save, and the next 0.16.0 start removes it again.
 *  - EXPLICIT SAIHM_RECALL_CACHE_PATH (one file for both): 0.16.0 re-seals an old-format file when it loads it and at its
 *    own saves; a 0.15.0 client cannot open a sealed file, so it starts with a full recall, and writes the file
 *    unencrypted again until 0.16.0 next saves it.
 * Runner: npx tsx --test tests/client_recall_copy_mixed.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveIdentity, toHex } from '@saihm/client-pro';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';
import { openIndependently } from './recall_copy_view.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const NEW = { cmd: resolve(ROOT, 'node_modules/.bin/tsx'), args: [resolve(ROOT, 'src/server.ts')] };
const OLD_PKG = resolve(ROOT, 'node_modules/saihm-mcp-server-pro-0150');
const OLD = { cmd: process.execPath, args: [join(OLD_PKG, 'dist/server.js')] };
const MASTER = Buffer.alloc(32, 0x4d);
const ID16 = toHex(deriveIdentity(Uint8Array.from(MASTER)).agentIdHash).slice(0, 16);
const root = mkdtempSync(join(tmpdir(), 'saihm-mixed-'));
after(() => rmSync(root, { recursive: true, force: true }));

function filesHolding(dir: string, text: string): string[] {
  const needle = Buffer.from(text, 'utf8');
  const hits: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      const st = lstatSync(f);
      if (st.isDirectory()) walk(f);
      else if (st.isFile() && readFileSync(f).includes(needle)) hits.push(n);
    }
  };
  walk(dir);
  return hits.sort();
}

interface Proc {
  call: (name: string, args?: Record<string, unknown>) => Promise<string>;
  stop: () => Promise<void>;
}

/** One MCP server process over stdio, on the key in `home`. */
function start(which: typeof NEW, home: string, ep: CopyEndpoint, extra: Record<string, string> = {}): Proc {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SAIHM_HOME: home, SAIHM_ENDPOINT_URL: ep.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_TIER: 'PRO', SAIHM_EPHEMERAL_HOME: '0', SAIHM_ERASURE_FEED_DIR: join(home, 'feed'), ...extra };
  for (const k of ['SAIHM_MASTER_SECRET_HEX', 'SAIHM_MASTER_SECRET_FILE', 'SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_RECALL_CACHE', 'SAIHM_SELF_JOIN']) delete env[k];
  if (!('SAIHM_RECALL_CACHE_PATH' in extra)) delete env.SAIHM_RECALL_CACHE_PATH;
  const proc: ChildProcessWithoutNullStreams = spawn(which.cmd, which.args, { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiters = new Map<number, (m: { result?: { content?: Array<{ text?: string }> } }) => void>();
  let buf = '';
  let id = 0;
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      try {
        const m = JSON.parse(line) as { id?: number };
        if (typeof m.id === 'number') waiters.get(m.id)?.(m as never);
      } catch {
        /* not a message */
      }
    }
  });
  const rpc = (method: string, params: unknown): Promise<{ result?: { content?: Array<{ text?: string }> } }> =>
    new Promise((r) => {
      const n = ++id;
      waiters.set(n, r);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  const ready = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } }).then(() =>
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'),
  );
  return {
    call: async (name, args = {}) => {
      await ready;
      return (await rpc('tools/call', { name, arguments: args })).result?.content?.[0]?.text ?? '';
    },
    stop: () =>
      new Promise<void>((r) => {
        proc.on('close', () => r());
        proc.kill();
      }),
  };
}

function home(): string {
  const h = mkdtempSync(join(root, 'home-'));
  writeFileSync(join(h, 'free-identity.key'), MASTER.toString('hex'), { mode: 0o600 });
  return h;
}

test('the 0.15.0 package is installed for this test, and it is 0.15.0', () => {
  assert.equal((JSON.parse(readFileSync(join(OLD_PKG, 'package.json'), 'utf8')) as { version: string }).version, '0.15.0');
});

test('default path, a 0.15.0 client running alongside: the old copy is removed at every 0.16.0 start; the old client writes it again at its saves', { timeout: 180_000 }, async () => {
  const h = home();
  const ep = await copyEndpoint();
  const legacy = `recall.${ID16}.json`;
  const sealed = `recall.${ID16}.sealed.json`;
  let old = start(OLD, h, ep);
  let neu: Proc | undefined;
  try {
    await old.call('saihm_remember', { content: 'ROMEO written by 0.15.0' });
    await old.call('saihm_recall');
    assert.deepEqual(filesHolding(h, 'ROMEO written'), [legacy], 'positive control: 0.15.0 keeps the old copy, unencrypted');

    neu = start(NEW, h, ep);
    assert.match(await neu.call('saihm_status'), /\n {2}old-recall-copy=removed/);
    assert.match(await neu.call('saihm_recall', { loadAll: true }), /ROMEO written by 0\.15\.0/);
    assert.ok(existsSync(join(h, sealed)) && !existsSync(join(h, legacy)));
    assert.deepEqual(filesHolding(h, 'ROMEO written'), [], 'no file holds the text while the old client is idle');

    // The old client, still running, saves again: its unencrypted copy is back (the documented limit) ...
    await old.call('saihm_remember', { content: 'SIERRA saved while both run' });
    assert.deepEqual(filesHolding(h, 'SIERRA saved'), [legacy]);
    assert.match(await neu.call('saihm_recall', { loadAll: true }), /SIERRA saved while both run/, '0.16.0 recalls what the old client saved');
    // ... until the next 0.16.0 start removes it again.
    await neu.stop();
    neu = start(NEW, h, ep);
    assert.match(await neu.call('saihm_status'), /old-recall-copy=removed/);
    assert.deepEqual(filesHolding(h, 'SIERRA saved'), []);
    assert.equal(openIndependently(join(h, sealed), MASTER).size, 2, 'the sealed copy holds both memories');

    // The old client, restarted, finds no copy of its own: one full recall, then on as before.
    await old.stop();
    old = start(OLD, h, ep);
    const r0 = ep.reads();
    const text = await old.call('saihm_recall');
    assert.match(text, /^RECALL 2 memories/);
    assert.equal(ep.reads() - r0, 2, 'the switch cost the old client one full recall');
  } finally {
    await neu?.stop();
    await old.stop();
    await ep.close();
  }
});

test('explicit SAIHM_RECALL_CACHE_PATH shared with a running 0.15.0 client: re-sealed at load and at each 0.16.0 save; the old client pays a full recall per switch', { timeout: 180_000 }, async () => {
  const h = home();
  const ep = await copyEndpoint();
  const path = join(h, 'shared', 'copy.json');
  mkdirSync(dirname(path), { recursive: true });
  const both = { SAIHM_RECALL_CACHE_PATH: path };
  let old = start(OLD, h, ep, both);
  let neu: Proc | undefined;
  try {
    await old.call('saihm_remember', { content: 'TANGO written by 0.15.0' });
    await old.call('saihm_recall');
    assert.deepEqual(filesHolding(h, 'TANGO written'), ['copy.json'], 'positive control: 0.15.0 wrote it unencrypted');

    neu = start(NEW, h, ep, both);
    assert.match(await neu.call('saihm_status'), /old-recall-copy=resealed/);
    assert.deepEqual(filesHolding(h, 'TANGO written'), [], 're-sealed when 0.16.0 loaded it');

    await old.call('saihm_remember', { content: 'UNIFORM saved while both run' });
    // On a busy computer the old client can skip one write of its copy; its next recall writes it.
    for (let i = 0; i < 5 && filesHolding(h, 'UNIFORM saved').length === 0; i++) await old.call('saihm_recall');
    assert.deepEqual(filesHolding(h, 'UNIFORM saved'), ['copy.json'], 'the old client writes it unencrypted again (the documented limit)');
    assert.match(await neu.call('saihm_recall', { loadAll: true }), /UNIFORM saved while both run/);
    assert.deepEqual(filesHolding(h, 'UNIFORM saved'), [], "0.16.0's next save seals it again");
    assert.deepEqual([...openIndependently(path, MASTER).values()].sort(), ['TANGO written by 0.15.0', 'UNIFORM saved while both run']);

    await old.stop();
    old = start(OLD, h, ep, both);
    const r0 = ep.reads();
    assert.match(await old.call('saihm_recall'), /^RECALL 2 memories/);
    assert.equal(ep.reads() - r0, 2, 'a 0.15.0 start on a sealed file is a full recall');
    assert.deepEqual(filesHolding(h, 'TANGO written'), ['copy.json']);
    await neu.stop();
    neu = start(NEW, h, ep, both);
    assert.match(await neu.call('saihm_status'), /old-recall-copy=resealed/);
    assert.deepEqual(filesHolding(h, 'TANGO written'), []);
  } finally {
    await neu?.stop();
    await old.stop();
    await ep.close();
  }
});
