/**
 * What the status, and a list with nothing in it, say in words (0.18.0), through real server processes, a host built on the
 * MCP SDK (which checks every structured result against the published schema) and a local stand-in for the service.
 * - The version of the package that answers, and no letters without words: `bfsi`, `R` and `M` stood in the text, and no
 *   document said what they are. Every structured field stays.
 * - How much of the plan's allowance is used, as far as the service has said it in this session: with a save, a read of one
 *   memory and a share, and by refusing one. Never a number the service did not send.
 * - Another key in this computer's SAIHM folder than the one the settings name: memories saved with it are not shown, and
 *   an empty list gave no reason.
 * - What SAIHM_AUTO_SAVE is set to, and nothing where it is not set.
 * Runner: npx tsx --test tests/server_status_words.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { deriveIdentity, fromHex, toHex } from '@saihm/client-pro';
import { SaihmProClient } from '../src/client.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const root = mkdtempSync(join(tmpdir(), 'saihm-words-'));
after(() => rmSync(root, { recursive: true, force: true }));
const KEY = '3d'.repeat(32);
const OTHER = '4e'.repeat(32);
const idOf = (secret: string): string => toHex(deriveIdentity(fromHex(secret)).agentIdHash);

interface Stand {
  url: string;
  /** What the service says of the allowance with its next answers: a `quota` as it stands, or 'refused' for a 429. */
  quota: unknown;
  close: () => Promise<void>;
}
/** One memory store, as the service answers for it, with `quota` beside each metered answer when it is set. */
async function stand(): Promise<Stand> {
  const s = {} as Stand;
  const store = new Map<string, { seq: string; ciphertext: string }>();
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const { method, params = {} } = JSON.parse(raw) as { method: string; params?: Record<string, any> };
      const send = (status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const said = s.quota === undefined ? {} : { quota: s.quota };
      if (method === 'saihm_status')
        return send(200, { agentIdHashHex: 'x', tier: 'PRO', activeShardCount: store.size, activeSharingContracts: 0, bfsi: 1, bfsi_R: '0', bfsi_M: '0', snapshotEpoch: '497000', custody: 'non-custodial' });
      if (params.listOnly === true)
        return send(200, { mode: 'list', cells: [...store].map(([cellId, w]) => ({ cellId, seq: w.seq, commitment: createHash('sha256').update(Buffer.from(w.ciphertext, 'hex')).digest('hex') })), next: null });
      if (s.quota === 'refused' && params.known === undefined && params.knownCellIds === undefined) return send(429, { error: 'quota_hard_cap' });
      if (method === 'saihm_remember') {
        store.set(params.wire.cellId, params.wire);
        return send(200, { cellId: params.wire.cellId, shardId: 's', seq: params.wire.seq, ...said });
      }
      if (method === 'saihm_recall' && params.cellId !== undefined) return send(200, store.has(params.cellId) ? { found: true, wire: store.get(params.cellId), ...said } : { found: false });
      if (method === 'saihm_recall') return send(200, [...store].map(([cellId, wire]) => ({ cellId, found: true, wire })));
      return send(404, { error: 'unknown_method' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  s.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  s.close = () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r())));
  return s;
}

type Said = { text: string; isError: boolean; data: Record<string, any> };
/** A host with the server on `s`, in a home of its own unless one is given; `fn` calls its tools. */
async function host(s: Stand, env: Record<string, string>, fn: (call: (name: string, args?: Record<string, unknown>) => Promise<Said>) => Promise<void>, home = mkdtempSync(join(root, 'h-'))): Promise<void> {
  const client = new Client({ name: 'words-test', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: join(ROOT, 'node_modules/.bin/tsx'),
      args: [join(ROOT, 'src/server.ts')],
      cwd: home,
      stderr: 'ignore',
      env: { PATH: process.env.PATH!, HOME: home, SAIHM_ENDPOINT_URL: s.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_TIER: 'PRO', SAIHM_EPHEMERAL_HOME: '0', ...env },
    }),
  );
  try {
    await client.listTools(); // arms the SDK's own check of every structured result
    await fn(async (name, args = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> };
      return { text: r.content[0]!.text, isError: r.isError === true, data: r.structuredContent ?? {} };
    });
  } finally {
    await client.close();
  }
}

test('the status says which version answers, and shows no letters without words; every field stays', async () => {
  const s = await stand();
  try {
    await host(s, { SAIHM_MASTER_SECRET_HEX: KEY }, async (call) => {
      const st = await call('saihm_status');
      assert.equal(st.isError, false, st.text);
      assert.match(st.text, new RegExp(`\\n {2}client-version=${VERSION.replaceAll('.', '\\.')}\\n`));
      assert.equal(st.data.clientVersion, VERSION);
      assert.doesNotMatch(st.text, /\b(?:bfsi|R|M)=/);
      assert.match(st.text, /\n {2}shards=0 {2}sharing=0 {2}epoch=497000\n/);
      for (const f of ['agentIdHash', 'tier', 'custody', 'plan', 'activeShardCount', 'activeSharingContracts', 'bfsi', 'snapshotEpoch', 'seqStateDegraded', 'oldRecallCopy', 'maxMemoryBytes', 'features'])
        assert.ok(f in st.data, `${f} is still there`);
      assert.equal(st.data.bfsi, 1);
    });
  } finally {
    await s.close();
  }
});

test('the status says what SAIHM_AUTO_SAVE is set to, names a value that counts as not set, and says nothing where it is not set', { timeout: 120_000 }, async () => {
  const s = await stand();
  try {
    for (const [set, said, field] of [
      ['1', 'on', 'on'], ['ask', 'ask', 'ask'], ['0', 'off', 'off'], ['yes', 'unrecognized, so off: SAIHM_AUTO_SAVE takes 1, ask or 0', 'unrecognized'], [' ', undefined, undefined], [undefined, undefined, undefined],
    ] as const)
      await host(s, { SAIHM_MASTER_SECRET_HEX: KEY, ...(set === undefined ? {} : { SAIHM_AUTO_SAVE: set }) }, async (call) => {
        const st = await call('saihm_status');
        assert.deepEqual([st.text.split('\n').filter((l) => /save=/.test(l)), st.data.autoSave], [said === undefined ? [] : [`  auto-save=${said}`], field], String(set));
        assert.equal('saving' in st.data || /when the user decides/i.test(st.text), false, 'the instructions said it');
      });
    // Where the app says nothing: what the join that made its key set.
    const h = mkdtempSync(join(root, 'joined-'));
    writeFileSync(join(h, 'free-identity.key'), KEY, { mode: 0o600 });
    writeFileSync(join(h, 'join-settings.json'), JSON.stringify({ kind: 'saihm-join-settings', SAIHM_AUTO_SAVE: 'ask', SAIHM_ERASE_CONFIRM: '1' }));
    await host(s, { SAIHM_HOME: h }, async (call) => {
      const st = await call('saihm_status');
      assert.deepEqual([st.data.autoSave, /\n {2}auto-save=ask(?:\n|$)/.test(st.text), /\n {2}erase-question=on, but this app cannot show it\n/.test(st.text)], ['ask', true, true], st.text);
    });
  } finally {
    await s.close();
  }
});

test('the status says how much of the allowance is used, by kind, as the service said it in this session, and no number it did not send', async () => {
  const s = await stand();
  try {
    await host(s, { SAIHM_MASTER_SECRET_HEX: KEY }, async (call) => {
      const line = async (): Promise<string> => (await call('saihm_status')).text.split('\n').find((l) => l.startsWith('  allowance used'))!;
      const fields = async (): Promise<unknown> => (await call('saihm_status')).data.allowance;
      assert.equal(await line(), '  allowance used: the service says it with the next save, read by cellId or share of this session');
      assert.deepEqual(await fields(), { saves: null, reads: null, shares: null });
      s.quota = { used: '12', limit: '250' };
      const cellId = (await call('saihm_remember', { content: 'kitchen: warm white' })).data.cellId as string;
      assert.equal(await line(), '  allowance used, as last said: saves 12 of 250; reads not said yet; shares not said yet');
      s.quota = { used: '40', limit: '0' };
      await call('saihm_recall', { cellId });
      assert.equal(await line(), '  allowance used, as last said: saves 12 of 250; reads 40, no limit; shares not said yet');
      assert.deepEqual(await fields(), { saves: { used: 12, limit: 250, usedUp: false }, reads: { used: 40, limit: null, usedUp: false }, shares: null });
      s.quota = { used: '250', limit: '250' };
      await call('saihm_remember', { content: 'hall: grey' });
      assert.match(await line(), /: saves 250 of 250, used up; /);
      // A refusal says that a kind is used up, with the last numbers there were.
      s.quota = 'refused';
      assert.equal((await call('saihm_recall', { cellId })).isError, true);
      assert.match(await line(), /; reads 40, no limit, used up; |; reads 40, used up; /);
      // What is no count is not shown, and takes nothing away.
      for (const q of [{ used: '-1', limit: '5' }, { used: 7, limit: 9 }, { used: '9'.repeat(30), limit: '1' }, 'x', null]) {
        s.quota = q;
        await call('saihm_remember', { content: 'again' });
        assert.match(await line(), /: saves 250 of 250, used up; /, JSON.stringify(q));
      }
    });
  } finally {
    await s.close();
  }
});

test('an agent told to save, or to offer it, hears once a session, with the save that reaches four fifths, how much of the allowance is used; never without numbers of the service, and never where the setting is off or not set', async () => {
  const s = await stand();
  const NOTICE = "Your plan's allowance: saves 200 of 250. Tell your user so in one line.";
  try {
    await host(s, { SAIHM_MASTER_SECRET_HEX: KEY, SAIHM_AUTO_SAVE: '1' }, async (call) => {
      const says = async (quota: unknown): Promise<unknown> => {
        s.quota = quota;
        const r = await call('saihm_remember', { content: 'a made-up fact' });
        assert.match(r.text, /^REMEMBERED \[/, 'the first line stays the receipt');
        assert.equal(r.text.split('\n').slice(1).join('\n'), r.data.saving ?? '', 'the same in the text and in the field, and nothing else');
        return r.data.saving;
      };
      for (const none of [undefined, { used: '199', limit: '250' }, { used: '900', limit: '0' }, { used: 'x', limit: '1' }]) assert.equal(await says(none), undefined, JSON.stringify(none));
      assert.equal(await says({ used: '200', limit: '250' }), NOTICE);
      assert.equal(await says({ used: '240', limit: '250' }), undefined, 'once a session');
    });
    for (const [set, said] of [[{ SAIHM_AUTO_SAVE: 'ask' }, NOTICE], [{ SAIHM_AUTO_SAVE: '0' }, undefined], [{}, undefined]] as [Record<string, string>, unknown][])
      await host(s, { SAIHM_MASTER_SECRET_HEX: KEY, ...set }, async (call) => {
        s.quota = { used: '200', limit: '250' };
        assert.equal((await call('saihm_remember', { content: 'a made-up fact' })).data.saving, said, JSON.stringify(set));
      });
    // A key that comes after the start: the first answer has to say what the agent is told about saving, so the next one says this.
    const home = mkdtempSync(join(root, 'h-'));
    await host(s, { SAIHM_AUTO_SAVE: '1' }, async (call) => {
      mkdirSync(join(home, '.saihm'), { mode: 0o700 });
      writeFileSync(join(home, '.saihm', 'free-identity.key'), KEY, { mode: 0o600 });
      assert.match((await call('saihm_remember', { content: 'a made-up fact' })).data.saving, /^Save as you go: /);
      assert.equal((await call('saihm_recall')).data.saving, NOTICE);
    }, home);
  } finally {
    await s.close();
  }
});

test('the numbers of one plan are not shown for another: after a switch, nothing is said until the service says it', async () => {
  const s = await stand();
  try {
    s.quota = { used: '12', limit: '250' };
    const c = new SaihmProClient(s.url, 'Bearer test', fromHex(KEY), { tier: 'FREE' });
    await c.remember('one');
    assert.deepEqual(c.allowance.saves, { used: 12, limit: 250, usedUp: false });
    (c as unknown as { tier: string }).tier = 'PRO'; // as the switch to the plan found at sign-in does
    assert.equal(c.allowance.saves, null);
    await c.remember('two');
    assert.deepEqual(c.allowance.saves, { used: 12, limit: 250, usedUp: false });
  } finally {
    await s.close();
  }
});

test('another key in ~/.saihm than the one the settings name: the status says so by its agent ID, and so does an empty list; not where it is the same key, or where there are memories', async () => {
  const s = await stand();
  const home = mkdtempSync(join(root, 'h-'));
  mkdirSync(join(home, '.saihm'));
  writeFileSync(join(home, '.saihm', 'free-identity.key'), OTHER, { mode: 0o600 });
  const words = '~/.saihm holds another SAIHM key than the one used here, which the setting SAIHM_MASTER_SECRET_HEX names: memories saved with that key are not shown.';
  try {
    await host(s, { SAIHM_MASTER_SECRET_HEX: KEY }, async (call) => {
      const st = await call('saihm_status');
      assert.ok(st.text.endsWith(`\n  other-key=${idOf(OTHER).slice(0, 16)}…  ${words}`) || st.text.includes(`\n  other-key=${idOf(OTHER).slice(0, 16)}…  ${words}\n`), st.text);
      assert.deepEqual(st.data.otherKey, { agentIdHash: idOf(OTHER), folder: '~/.saihm' });
      assert.ok(!st.text.includes(OTHER.slice(0, 16)), 'no key bytes');
      const empty = await call('saihm_recall');
      assert.ok(empty.data.note.startsWith(`No memories stored. ${words}`), empty.data.note);
      assert.ok(empty.text.startsWith(`No memories stored. ${words}`), empty.text);
      const search = await call('saihm_recall', { query: 'kitchen' });
      assert.equal(search.data.note, words);
      assert.ok(search.text.startsWith('No memories stored.\n') && search.text.includes(words), search.text);
      await call('saihm_remember', { content: 'kitchen: warm white' });
      for (const args of [{}, { query: 'kitchen' }, { query: 'garden' }]) assert.ok(!(await call('saihm_recall', args)).text.includes('another SAIHM key'), JSON.stringify(args));
    }, home);
    // A folder of its own for this agent: the key in ~/.saihm is still another one. The same key by another way in: nothing.
    const work = join(home, 'work');
    mkdirSync(work);
    writeFileSync(join(work, 'free-identity.key'), KEY, { mode: 0o600 });
    await host(s, { SAIHM_HOME: work }, async (call) => {
      const st = await call('saihm_status');
      assert.deepEqual(st.data.otherKey, { agentIdHash: idOf(OTHER), folder: '~/.saihm' });
      assert.ok(st.text.includes('than the one used here, which the setting SAIHM_HOME names: '), st.text);
    }, home);
    for (const env of [{}, { SAIHM_MASTER_SECRET_HEX: OTHER }, { SAIHM_MASTER_SECRET_FILE: join(home, '.saihm', 'free-identity.key') }] as Record<string, string>[])
      await host(s, env, async (call) => {
        const st = await call('saihm_status');
        assert.equal(st.data.otherKey, null, JSON.stringify(Object.keys(env)));
        assert.ok(!st.text.includes('other-key='));
      }, home);
    // A pipe by that name is no key file, and is not waited on.
    if (process.platform !== 'win32') {
      const piped = mkdtempSync(join(root, 'h-'));
      mkdirSync(join(piped, '.saihm'));
      execFileSync('mkfifo', [join(piped, '.saihm', 'free-identity.key')]);
      await host(s, { SAIHM_MASTER_SECRET_HEX: KEY }, async (call) => assert.equal((await call('saihm_status')).data.otherKey, null), piped);
    }
  } finally {
    await s.close();
  }
});
