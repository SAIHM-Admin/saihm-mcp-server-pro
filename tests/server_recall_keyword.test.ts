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

test('the matcher: a letter with a mark saved as one character, or as the letter and its mark, is the same letter, both ways', () => {
  const [one, two] = ['M\u00fcller', 'Mu\u0308ller']; // as most keyboards type it, and as macOS and some editors write it
  assert.notEqual(one, two);
  for (const text of [`Jana ${one} calls before ten`, `Jana ${two} calls before ten`])
    for (const q of [one, two, one.toUpperCase(), two.toUpperCase(), `calls ${two}`, `"${one} calls"`, `"${two} calls"`]) assert.equal(recallQueryMatcher(q)!(text), true, JSON.stringify([q, text]));
  assert.equal(recallQueryMatcher('Muller')!(`Jana ${one}`), false, 'a letter without the mark is another one');
  // Hangul, as macOS names files with it.
  assert.equal(recallQueryMatcher('\ud55c\uae00')!('\u1112\u1161\u11ab\u1100\u1173\u11af'), true);
});

test('recall: when no memory holds all of the words, how many hold each one; nothing of it for one word, a match or an empty store', async () => {
  const ep = await copyEndpoint();
  try {
    const c = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(0x62), { tier: 'PRO' });
    assert.equal('words' in (await c.recallWithShared('branch naming')), false, 'no memories');
    await c.remember('Branches are called lk/398-mail-footer');
    await c.remember('The branch office is closed on Mu\u0308ller street');
    await c.remember('neither word here');
    const words = async (q?: string) => (await c.recallWithShared(q)).words;
    assert.deepEqual(await words('Branch naming'), [{ word: 'branch', memories: 2 }, { word: 'naming', memories: 0 }]);
    assert.deepEqual(await words('naming "branch office" M\u00fcller NAMING zulu'), [
      { word: 'naming', memories: 0 },
      { word: 'branch office', memories: 1 },
      { word: 'm\u00fcller', memories: 1 },
      { word: 'zulu', memories: 0 },
    ]);
    for (const q of [undefined, '', 'zulu', '"no such phrase"', 'branch office']) assert.equal(await words(q), undefined, JSON.stringify(q));
    // A pasted text is not a search: its first words, each on one line and cut where it is long.
    const pasted = await words(`"two\nlines" ${'x'.repeat(500)} ${Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ')}`);
    assert.equal(pasted?.length, 16);
    assert.deepEqual(pasted?.slice(0, 3).map((w) => w.word), ['two\u2026', `${'x'.repeat(120)}\u2026`, 'w0']);
  } finally {
    await ep.close();
  }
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
function server(env: NodeJS.ProcessEnv): {
  call: (name: string, args: Record<string, unknown>) => Promise<string>;
  data: (name: string, args: Record<string, unknown>) => Promise<Record<string, any>>;
  stop: () => void;
} {
  const proc = spawn(TSX, [SERVER], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiters = new Map<number, (m: { result?: { content?: Array<{ text?: string }>; structuredContent?: Record<string, any> } }) => void>();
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
  const rpc = (method: string, params: unknown): Promise<{ result?: { content?: Array<{ text?: string }>; structuredContent?: Record<string, any> } }> =>
    new Promise((r) => {
      const n = ++id;
      waiters.set(n, r);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  let ready: Promise<unknown> | undefined;
  const tool = async (name: string, args: Record<string, unknown>) => {
    ready ??= rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } }).then(() =>
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'),
    );
    await ready;
    return (await rpc('tools/call', { name, arguments: args })).result;
  };
  return {
    call: async (name, args) => (await tool(name, args))?.content?.[0]?.text ?? '',
    data: async (name, args) => (await tool(name, args))?.structuredContent ?? {},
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
    assert.equal(await full.call('saihm_recall', { query: 'zulu' }), 'No memory matched the query; it was matched against 2 memories.\nTry another word.');
    assert.match(await full.call('saihm_recall', { query: 'echo charlie' }), /^RECALL 1 memories/);
    // Two words that no memory holds together (0.18.0): how many hold each one, in the text and in the structured result,
    // since most hosts give their model only one of them.
    const said = 'How many memories hold each word: "charlie" 1, "golf" 1, "zulu" 0. Search for one of them alone.';
    assert.equal(await full.call('saihm_recall', { query: 'Charlie golf zulu' }), `No memory matched the query; it was matched against 2 memories.\n${said}`);
    const both = await full.data('saihm_recall', { query: 'Charlie golf zulu' });
    assert.deepEqual([both.count, both.searched, both.note, both.words], [0, 2, said, [{ word: 'charlie', memories: 1 }, { word: 'golf', memories: 1 }, { word: 'zulu', memories: 0 }]]);
    assert.equal((await full.data('saihm_recall', { query: 'zulu yankee' })).note, 'None of these words is in any of them: try another word.');
    // The first 16 words are counted, and no more is said of the others.
    const zulus = Array.from({ length: 16 }, (_, i) => `zulu${i}`).join(' ');
    assert.equal((await full.data('saihm_recall', { query: `${zulus} golf` })).note, 'None of the first 16 words is in any of them: try another word.');
    assert.match((await full.data('saihm_recall', { query: `golf ${zulus}` })).note, /^How many memories hold each of the first 16 words: "golf" 1, "zulu0" 0, .*"zulu14" 0\. Search for one of them alone\.$/);
    const one = await full.data('saihm_recall', { query: 'zulu' });
    assert.deepEqual([one.note, 'words' in one], ['Try another word.', false], 'one word: nothing to count');
    assert.deepEqual(Object.keys(await full.data('saihm_recall', { query: 'golf' })).filter((k) => k === 'words' || k === 'note'), [], 'found: nothing to say');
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
