/**
 * The recall keyword (0.16.0). An unquoted query of several words finds a memory holding ALL of them, in any order and
 * case-insensitively; a part in double quotes must appear as that exact phrase. Before, the whole query was one literal
 * phrase, so "plan release" missed "the release plan". A query that matches nothing says so, with how many memories it
 * was matched against; "No memories stored." is kept for an agent with no memories of its own. Against a local stub only.
 * Runner: npx tsx --test tests/server_recall_keyword.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SaihmProClient, recallQueryMatcher } from '../src/client.js';
import { copyEndpoint } from './copy_endpoint_mock.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TSX = resolve(ROOT, 'node_modules/.bin/tsx');
const SERVER = resolve(ROOT, 'src/server.ts');
const scratch = mkdtempSync(join(tmpdir(), 'saihm-keyword-'));
process.env.SAIHM_ERASURE_FEED_DIR = join(scratch, 'feed');
process.env.SAIHM_HOME = join(scratch, 'home');

test('the matcher: every word in any order, case-insensitive; a quoted part as an exact phrase; no words filter nothing', () => {
  const m = (q: string | undefined) => recallQueryMatcher(q);
  assert.equal(m(undefined), undefined);
  assert.equal(m(''), undefined);
  assert.equal(m('   '), undefined);
  assert.equal(m('""'), undefined);
  const plan = m('plan release')!;
  assert.equal(plan('The Release PLAN for Friday'), true, 'both words, other order, other case');
  assert.equal(plan('the release date'), false, 'one word is not enough');
  const phrase = m('"release plan"')!;
  assert.equal(phrase('the release plan'), true);
  assert.equal(phrase('the plan to release'), false, 'quoted: the exact phrase only');
  const mixed = m('"release plan" friday')!;
  assert.equal(mixed('Friday: the release plan'), true);
  assert.equal(mixed('the release plan'), false);
  assert.equal(m('a')!('banana'), true, 'a word matches inside a longer one, as the phrase match did');
  // A LONE double quote is a space (0.16.0): '"release plan' was the word `"release`, which no memory holds.
  assert.equal(m('"release plan')!('the release plan'), true, 'an opening quote with no close');
  assert.equal(m('release plan"')!('the release plan'), true, 'a closing quote with no open');
  assert.equal(m('"release plan')!('the release date'), false, 'still every word');
  assert.equal(m('"'), undefined, 'a quote alone has no words');
});

test('recall: "b a" finds a memory holding "a ... b"; a quoted phrase needs the exact phrase', async () => {
  const ep = await copyEndpoint();
  try {
    const c = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(0x61), { tier: 'PRO' });
    await c.remember('Alpha comes first, then bravo');
    await c.remember('bravo alpha side by side');
    await c.remember('neither word here');
    const texts = async (q: string): Promise<string[]> => (await c.recall(q)).map((x) => x.plaintext).sort();
    assert.deepEqual(await texts('bravo alpha'), ['Alpha comes first, then bravo', 'bravo alpha side by side']);
    assert.deepEqual(await texts('"bravo alpha"'), ['bravo alpha side by side']);
    assert.deepEqual(await texts('ALPHA'), ['Alpha comes first, then bravo', 'bravo alpha side by side']);
  } finally {
    await ep.close();
  }
});

/** One server process over stdio: `call` sends a tools/call and returns its text. */
function server(env: NodeJS.ProcessEnv): { call: (name: string, args: Record<string, unknown>) => Promise<string>; stop: () => void } {
  const proc = spawn(TSX, [SERVER], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiters = new Map<number, (m: { result?: { content?: Array<{ text?: string }> } }) => void>();
  let buf = '';
  let id = 0;
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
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
  let ready: Promise<unknown> | undefined;
  return {
    call: async (name, args) => {
      ready ??= rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } }).then(() =>
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'),
      );
      await ready;
      const r = await rpc('tools/call', { name, arguments: args });
      return r.result?.content?.[0]?.text ?? '';
    },
    stop: () => proc.kill(),
  };
}

test('saihm_recall: a query that matches nothing says so with the count searched; no own memories still reads "No memories stored."', { timeout: 120_000 }, async () => {
  const ep = await copyEndpoint();
  const emptyEp = await copyEndpoint(); // the identity with no memories has its own endpoint (the stub keeps one store)
  const env = (fill: string, url: string = ep.url): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = {
      ...process.env,
      SAIHM_ENDPOINT_URL: url,
      SAIHM_AUTH_HEADER: 'Bearer test',
      SAIHM_MASTER_SECRET_HEX: fill.repeat(64),
      SAIHM_TIER: 'PRO',
      SAIHM_HOME: join(scratch, `home-${fill}`),
      SAIHM_EPHEMERAL_HOME: '0',
    };
    for (const k of ['SAIHM_MASTER_SECRET_FILE', 'SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_RECALL_CACHE_PATH']) delete e[k];
    return e;
  };
  const full = server(env('b'));
  const empty = server(env('c', emptyEp.url));
  try {
    await full.call('saihm_remember', { content: 'charlie delta echo' });
    await full.call('saihm_remember', { content: 'foxtrot golf' });
    assert.equal(await full.call('saihm_recall', { query: 'zulu' }), 'No memory matched the query; it was matched against 2 memories.');
    assert.match(await full.call('saihm_recall', { query: 'echo charlie' }), /^RECALL 1 memories/);
    assert.equal(await empty.call('saihm_recall', { query: 'zulu' }), 'No memories stored.');
    assert.equal(await empty.call('saihm_recall', { loadAll: true }), 'No memories stored.');
  } finally {
    full.stop();
    empty.stop();
    await ep.close();
    await emptyEp.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
