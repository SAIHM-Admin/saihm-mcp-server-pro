/**
 * What saihm_recall answers when it did not look at every memory (0.18.0), through real server processes against a local
 * stand-in with the service's rules (tests/copy_endpoint_mock.ts). What these tests hold: the text and the structured
 * result both say that an answer is a part, how many memories it leaves out, why, and what to do; a search that would read
 * a large part of the allowance answers with the free list instead; loadAll answers whole or with an error; an answer
 * longer than a host takes is refused with a way on, and the server goes on; and reading between calls ends with the host.
 * How the memories are loaded is tests/client_recall_steps.test.ts.
 * Runner: npx tsx --test tests/server_recall_parts.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';
import { SaihmProClient } from '../src/client.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '../src/server.ts');
const TSX = resolve(HERE, '../node_modules/.bin/tsx');
const root = mkdtempSync(join(tmpdir(), 'saihm-recall-parts-'));
process.env.SAIHM_HOME = join(root, 'home');
process.env.SAIHM_RECALL_CACHE = '0';
process.env.SAIHM_ERASURE_FEED_DIR = join(root, 'feed');
after(() => rmSync(root, { recursive: true, force: true }));

interface Result {
  text: string;
  isError: boolean;
  structured: Record<string, any>;
}
interface Host {
  proc: ChildProcess;
  recall: (args: object) => Promise<Result>;
  send: (args: object) => void;
  stop: () => Promise<void>;
}

/** A server process on `ep` with a recall copy of its own, as the AI app starts it. */
async function host(ep: CopyEndpoint, extra: Record<string, string> = {}): Promise<Host> {
  const home = mkdtempSync(join(root, 'home-'));
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('SAIHM_')) env[k] = v;
  const proc = spawn(TSX, [SERVER], {
    env: {
      ...env, SAIHM_ENDPOINT_URL: ep.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_MASTER_SECRET_HEX: '5c'.repeat(32), SAIHM_TIER: 'PRO',
      SAIHM_HOME: home, SAIHM_SELF_JOIN: '0', SAIHM_RECALL_CACHE_PATH: join(home, 'copy.json'), ...extra,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: home,
  });
  let buf = '';
  let stderr = '';
  let next = 1;
  const waiting = new Map<number, (m: any) => void>();
  proc.stderr!.on('data', (d) => (stderr += d));
  proc.stdout!.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim() !== '') waiting.get((JSON.parse(line) as { id: number }).id)?.(JSON.parse(line));
    }
  });
  const write = (m: object): void => void proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const rpc = (method: string, params: unknown): Promise<any> =>
    new Promise((res, rej) => {
      const id = next++;
      const t = setTimeout(() => rej(new Error(`no answer to ${method}; stderr: ${stderr}`)), 60_000);
      waiting.set(id, (m) => (clearTimeout(t), res(m)));
      write({ id, method, params });
    });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'parts-test', version: '0' } });
  write({ method: 'notifications/initialized' });
  const tool = ((await rpc('tools/list', {})).result.tools as Array<{ name: string; outputSchema: unknown }>).find((t) => t.name === 'saihm_recall')!;
  const fits = new AjvJsonSchemaValidator().getValidator(tool.outputSchema as never);
  return {
    proc,
    recall: async (args) => {
      const m = await rpc('tools/call', { name: 'saihm_recall', arguments: args });
      const structured = m.result.structuredContent;
      if (structured !== undefined) assert.ok(fits(structured).valid, `not as the tool says: ${fits(structured).errorMessage}`);
      return { text: m.result.content[0].text, isError: m.result.isError === true, structured: structured ?? {} };
    },
    send: (args) => write({ id: next++, method: 'tools/call', params: { name: 'saihm_recall', arguments: args } }),
    stop: () =>
      new Promise<void>((r) => {
        if (proc.exitCode !== null) return r();
        proc.on('exit', () => r());
        proc.kill();
      }),
  };
}
async function elsewhere(ep: CopyEndpoint, n: number, text = (i: number): string => `note ${i}`): Promise<string[]> {
  const c = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(0x5c), { tier: 'PRO' });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await c.remember(text(i))).cellId);
  return ids;
}
/** Both channels say the sentence, and the fields say it for a program. */
function says(r: Result, sentence: string, fields: object): void {
  assert.equal(r.isError, false, r.text);
  assert.ok(r.text.includes(sentence), r.text);
  assert.ok(String(r.structured.note).startsWith(sentence), String(r.structured.note));
  assert.deepEqual({ complete: r.structured.complete, missing: r.structured.missing, reason: r.structured.reason }, fields);
}

test('a new device: a search that would read more than a third of what is left answers with the free list and one sentence; loadAll loads', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    const ids = await elsewhere(ep, 12);
    ep.left = 30;
    const theirs = { sharer: 'ab'.repeat(32), cellId: 'theirs', scope: 'read', expiryEpoch: null };
    ep.shares = [theirs];
    const r = await h.recall({ query: 'note 3' });
    // What was shared with the user, the search has asked for: it is named here, and nobody is sent to look for it.
    assert.deepEqual([r.structured.shared, r.structured.sharedTruncated], [[{ ...theirs, verified: false }], false]);
    assert.ok(r.text.includes('SHARED WITH YOU: 1 unverified pointer(s)') && !/shared with you are not listed/.test(r.text), r.text);
    ep.shares = Array.from({ length: 9 }, (_, i) => ({ ...theirs, cellId: `theirs ${i}` }));
    const more = await h.recall({ query: 'note 3' });
    assert.deepEqual([more.structured.shared, more.structured.note.endsWith('More memories are shared with you than fit here: sharesOnly: true lists them.')], [undefined, true]);
    ep.shares = undefined;
    says(r, 'A search reads all 12 of your memories once, more than a third of the reads you have left. Read one by its cellId, or call saihm_recall with loadAll.', {
      complete: false, missing: 12, reason: 'not-loaded',
    });
    assert.deepEqual([r.structured.mode, r.structured.total, r.structured.notLoaded, ep.reads()], ['first-lines', 12, 12, 0]);
    // A page of the list names ten that are not loaded, the last ones saved first, and the next one the rest.
    assert.deepEqual(r.structured.firstLines.map((x: { cellId: string }) => x.cellId), [...ids].reverse().slice(0, 10));
    assert.ok(r.text.includes(ids[11]!) && r.structured.note.includes('More of the list follows: pass next as after.'), r.structured.note);
    const rest = await h.recall({ after: r.structured.next });
    assert.deepEqual(rest.structured.firstLines.map((x: { cellId: string }) => x.cellId), [ids[1], ids[0]]);
    const all = await h.recall({ loadAll: true });
    assert.deepEqual([all.structured.count, all.structured.complete, all.structured.missing, all.structured.reason, ep.reads()], [12, true, 0, undefined, 12]);
    const found = await h.recall({ query: 'note 3' });
    assert.deepEqual([found.structured.count, found.structured.searched, found.structured.complete, found.structured.missing, found.structured.note], [1, 12, true, 0, undefined]);
    // Some are here: the search answers from those, and says the same.
    ep.left = 30;
    await elsewhere(ep, 12, (i) => `later ${i}`);
    const some = await h.recall({ query: 'note 3' });
    says(some, 'This search looked at 12 of your 24 memories. Another 12 would be read once, more than a third of the reads you have left. Read one by its cellId, or call saihm_recall with loadAll.', {
      complete: false, missing: 12, reason: 'not-loaded',
    });
    assert.deepEqual([some.structured.count, some.structured.searched, ep.reads()], [1, 12, 12]);
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('fewer reads left than memories to read: the search does not send anybody to loadAll, which would use them up and not reach the newest', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    await elsewhere(ep, 5);
    ep.left = 3;
    says(
      await h.recall({ query: 'note' }),
      'A search reads all 5 of your memories once, more than the reads you have left. Read one by its cellId: loadAll would use up the reads that are left, the oldest memories first, and not reach them all.',
      { complete: false, missing: 5, reason: 'not-loaded' },
    );
    assert.equal(ep.left, 3);
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('more than 16 memories shared with the user, on a service that knows steps: a search names the newest 16 and how many there are', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    await elsewhere(ep, 2);
    ep.sharedOrder = 'newest-first';
    ep.shares = Array.from({ length: 20 }, (_, i) => ({ sharer: 'ab'.repeat(32), cellId: `theirs-${String(i).padStart(2, '0')}`, scope: 'read', expiryEpoch: null }));
    const { structured: s } = await h.recall({ query: 'note' });
    assert.deepEqual([s.complete, s.shared.length, s.shared[0].cellId, s.sharedTruncated, s.sharedKept, s.sharedTotal], [true, 16, 'theirs-00', true, 'newest', 20]);
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('nothing left to read: a search says so and what to do, and so does loadAll, as an error', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    await elsewhere(ep, 5);
    ep.left = 0;
    const next = "To read more of them, upgrade, or wait for a paid plan's next month.";
    const r = await h.recall({ query: 'note' });
    says(r, `None of your 5 memories is loaded on this device, and no reads are left. ${next}`, { complete: false, missing: 5, reason: 'allowance' });
    assert.equal(r.structured.mode, 'first-lines', 'the list is free');
    const all = await h.recall({ loadAll: true });
    assert.equal(all.isError, true);
    assert.equal(all.text, `SAIHM error [quota_hard_cap] (status 429): 5 of your 5 memories are not loaded: no reads are left for them. ${next}`);
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('one memory in all is said as one', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    const [only] = await elsewhere(ep, 1);
    ep.left = 0;
    const next = "To read more of them, upgrade, or wait for a paid plan's next month.";
    says(await h.recall({ query: 'note' }), `Your one memory is not loaded on this device, and no reads are left. ${next}`, { complete: false, missing: 1, reason: 'allowance' });
    assert.equal((await h.recall({ loadAll: true })).text, `SAIHM error [quota_hard_cap] (status 429): Your one memory is not loaded: no reads are left for it. ${next}`);
    ep.left = undefined;
    ep.unreadable = new Set([only!]);
    says(await h.recall({ query: 'note' }), 'SAIHM could not read your one memory just now: search again later.', { complete: false, missing: 1, reason: 'unreadable' });
    assert.equal((await h.recall({ loadAll: true })).text, 'SAIHM error [memories_unreadable]: Try again later: SAIHM could not read your one memory just now.');
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('nothing left to read on a free key, and on one whose plan ended: a search and loadAll name the command for it, as a read of one memory does', async () => {
  const ep = await copyEndpoint();
  const [first] = await elsewhere(ep, 5);
  ep.left = 0;
  ep.tier = 'FREE';
  // The service in front of the stand-in: this key signs in free, and on its plan while it has one.
  let paid: { tier: string; paymentMethod: string } | undefined;
  const front = createServer((req, res) => {
    void (async () => {
      let raw = '';
      for await (const c of req) raw += c;
      const send = (status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/api/onboard/challenge?v=2') return send(200, { v: 2, nonce: randomBytes(32).toString('hex') });
      if (req.url === '/api/onboard') {
        const iat = Math.floor(Date.now() / 1000);
        const part = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
        const { tier } = JSON.parse(raw);
        if (tier !== 'FREE' && tier !== paid?.tier) return send(401, { error: 'verification_failed', reason: 'no_active_subscription' });
        return send(201, { jwt: `${part({ alg: 'EdDSA' })}.${part({ tier, iat, exp: iat + 3600 })}.s`, ...(paid === undefined ? {} : { paid }) });
      }
      if (req.url !== '/mcp') return send(404, { error: 'not_found' });
      const asked = JSON.parse(raw);
      if (asked.method === 'saihm_recall' && asked.params?.cellId !== undefined) return send(429, { error: 'quota_hard_cap' });
      const a = await fetch(ep.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
      res.writeHead(a.status, { 'content-type': 'application/json' }).end(await a.text());
    })();
  });
  await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
  const at = `http://127.0.0.1:${(front.address() as AddressInfo).port}/mcp`;
  const id = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(0x5c), { tier: 'FREE' }).agentIdHash.slice(0, 16);
  try {
    for (const [plan, command] of [['FREE', `upgrade PRO ${id}`], ['PRO', `This key's PRO plan was not found. Renew: npx -y @saihm/mcp-server-pro upgrade PRO ${id}.`]] as const) {
      const settings = { SAIHM_ENDPOINT_URL: at, SAIHM_AUTH_HEADER: '', SAIHM_TIER: 'FREE', SAIHM_HOME: mkdtempSync(join(root, 'plan-')) };
      if (plan === 'PRO') {
        // One session finds the plan and keeps it; then the plan ends.
        paid = { tier: 'PRO', paymentMethod: 'stripe' };
        const before = await host(ep, settings);
        assert.equal((await before.recall({})).isError, false);
        await before.stop();
        paid = undefined;
      }
      const h = await host(ep, { ...settings, SAIHM_SESSION_CACHE: '0' });
      try {
        const [one, search, all] = [await h.recall({ cellId: first }), await h.recall({ query: 'note' }), await h.recall({ loadAll: true })];
        says(search, 'None of your 5 memories is loaded on this device, and no reads are left. ', { complete: false, missing: 5, reason: 'allowance' });
        for (const r of [one, search, all]) {
          assert.ok(r.text.includes(command), `${plan}: ${r.text}`);
          assert.ok(!r.text.includes("wait for a paid plan's next month"), `${plan}: ${r.text}`);
        }
      } finally {
        await h.stop();
      }
    }
  } finally {
    front.closeAllConnections();
    await new Promise<void>((r) => front.close(() => r()));
    await ep.close();
  }
});

test('a memory the service cannot read just now: a search answers without it and says so, also when nothing matches; loadAll is an error', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    const ids = await elsewhere(ep, 4);
    ep.unreadable = new Set([ids[2]!]);
    const said = 'This search looked at 3 of your 4 memories. SAIHM could not read the other one just now: search again later.';
    const fields = { complete: false, missing: 1, reason: 'unreadable' };
    says(await h.recall({ query: 'note 1' }), said, fields);
    const none = await h.recall({ query: 'note 2' });
    says(none, said, fields);
    assert.equal((await h.recall({ query: 'note nowhere' })).structured.words, undefined, 'no counts of words over a part');
    assert.deepEqual([none.structured.count, none.structured.searched], [0, 3]);
    const all = await h.recall({ loadAll: true });
    assert.deepEqual([all.isError, all.text], [true, 'SAIHM error [memories_unreadable]: Try again later: SAIHM could not read 1 of your 4 memories just now.']);
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('no memory can be read just now: a search says that, and never that none are stored', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    ep.unreadable = new Set(await elsewhere(ep, 3));
    for (const query of ['note', 'nowhere']) {
      const r = await h.recall({ query });
      says(r, 'This search looked at 0 of your 3 memories. SAIHM could not read the other 3 just now: search again later.', { complete: false, missing: 3, reason: 'unreadable' });
      assert.doesNotMatch(r.text, /No memories stored/);
      assert.deepEqual([r.structured.count, r.structured.searched], [0, 0]);
    }
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('reading that stops: a search answers from what is here and names the failure', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    await elsewhere(ep, 12);
    ep.stepRows = 5;
    let n = 0;
    ep.stepFault = () => (++n > 1 ? { status: 400, body: { error: 'bad_request' } } : undefined);
    says(await h.recall({ query: 'note' }), 'This search looked at 5 of your 12 memories. Reading the others stopped: SAIHM error [bad_request] (status 400)', { complete: false, missing: 7, reason: 'failed' });
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('a search that is still loading after 40 seconds answers with what is here, before an AI app gives up on it', async () => {
  const ep = await copyEndpoint();
  // The server's own clock and long waits run 40 times as fast, so its 40 seconds are one.
  const fast = join(root, 'fast.mjs');
  writeFileSync(fast, 'const now = performance.now.bind(performance);\nperformance.now = () => now() * 40;\nconst wait = globalThis.setTimeout;\nglobalThis.setTimeout = (f, ms, ...a) => wait(f, ms > 900 ? ms / 40 : ms, ...a);\n');
  const h = await host(ep, { NODE_OPTIONS: `--import ${pathToFileURL(fast).href}` });
  try {
    await elsewhere(ep, 12);
    ep.stepRows = 5;
    let n = 0;
    ep.holdMany = async () => void (++n > 1 && (await new Promise(() => undefined)));
    says(await h.recall({ query: 'note' }), 'This search looked at 5 of your 12 memories. The others are being loaded: search again in a minute.', { complete: false, missing: 7, reason: 'loading' });
    const all = await h.recall({ loadAll: true });
    assert.deepEqual([all.isError, all.text], [true, 'SAIHM error [still_loading]: Call again in a minute: 5 of your 12 memories are loaded, and the others are on their way.']);
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('a memory that does not open holds up no search: the answer names it, in both channels, and has the others; loadAll says why it is no whole answer', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    await elsewhere(ep, 3);
    const stranger = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(9), { tier: 'PRO' });
    const bad = (await stranger.remember('of another key')).cellId;
    const one = await h.recall({ query: 'note 1' });
    says(one, `This search looked at 3 of your 4 memories. SAIHM could not open one of them: ${bad}. To try it again, read it by its cellId. If that does not help, email ops@saihm.net.`, { complete: false, missing: 1, reason: 'refused' });
    assert.deepEqual([one.structured.count, one.structured.searched, one.structured.memories.map((m: { plaintext: string }) => m.plaintext)], [1, 3, ['note 1']]);
    const all = await h.recall({ loadAll: true });
    assert.deepEqual([all.isError, all.text.includes('[foreign_envelope]')], [true, true], all.text);
    // The list says the same of it, and sends nobody to loadAll, which ends with its error.
    const list = await h.recall({});
    const said = `First lines only; no memory was read. To read one, as an edit of it needs first, pass its cellId; to search, pass query. SAIHM could not open one of them: ${bad}. To try it again, read it by its cellId. If that does not help, email ops@saihm.net. A search does not ask for it again.`;
    assert.ok(list.text.includes(said) && list.structured.note.startsWith(said), list.text);
    assert.deepEqual([list.structured.total, list.structured.notLoaded], [4, 1]);
    // More of them than are worth naming, beside one that the service cannot read just now.
    for (let i = 0; i < 4; i++) await stranger.remember(`another ${i}`);
    const [unread] = await elsewhere(ep, 1, () => 'later');
    ep.unreadable = new Set([unread!]);
    const more = await h.recall({ query: 'note 1' });
    assert.match(String(more.structured.note), /^This search looked at 3 of your 9 memories\. SAIHM could not open 5 of them: \S+, \S+, \S+ and others\. To try one again, read it by its cellId\. If that does not help, email ops@saihm\.net\. SAIHM could not read the other one just now: search again later\.$/);
    assert.deepEqual([more.structured.reason, more.structured.missing, more.structured.count], ['unreadable', 6, 1]);
    assert.match((await h.recall({})).structured.note, / to search, pass query\. This device has not loaded the current version of 1 of them \(no first line\): a search reads it as well, unless that is too much for your plan\. Each read counts toward your plan's allowance\. SAIHM could not open 5 of them: \S+, \S+, \S+ and others\. .* A search does not ask for them again\./);
    // One that was saved again is another version, which a search does ask for.
    await stranger.remember('saved again', { cellId: bad });
    assert.match((await h.recall({})).structured.note, / the current version of 2 of them .* SAIHM could not open 4 of them: /);
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('a memory that comes older than this device has seen it is said as that, not as one that does not open', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    const [id] = await elsewhere(ep, 2);
    const ask = async (params: object): Promise<unknown> =>
      (await fetch(ep.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'saihm_recall', params }) })).json();
    const old = [await ask({ listOnly: true }), await ask({ listOnly: true, cellIds: [id], maxBytes: 8_388_608, step: 'a'.repeat(32) })];
    await h.recall({ query: 'note' });
    const other = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(0x5c), { tier: 'PRO' });
    await other.recallOne(id!);
    await other.remember('note, the newer text', { cellId: id! });
    await h.recall({ query: 'note' });
    ep.listFault = () => ({ status: 200, body: old[0] });
    ep.stepFault = () => ({ status: 200, body: old[1] });
    const r = await h.recall({ query: 'note' });
    says(r, `This search looked at 1 of your 2 memories. The service did not send the newest version this device has seen of one of them: ${id}. To try it again, read it by its cellId. If that does not help, email ops@saihm.net.`, { complete: false, missing: 1, reason: 'refused' });
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('memories that only a newer version reads: a search, a load and the list of first lines say how many, once and in both channels, and nothing else changes; what is no such number is ignored', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  const said = '3 more of your memories need a newer version of SAIHM: update it to read them.';
  /** An answer without the times in it. */
  const asIs = (r: Result): string => JSON.stringify([r.text, { ...r.structured, asOf: 0 }]);
  try {
    await elsewhere(ep, 12);
    await h.recall({ loadAll: true });
    const asks = [{ query: 'note 1' }, { query: 'nowhere' }, { query: 'note nowhere' }, { loadAll: true }, {}, { listOnly: true }];
    const run = async (): Promise<{ answers: Result[]; calls: number }> => {
      const before = ep.calls();
      const answers: Result[] = [];
      for (const a of asks) answers.push(await h.recall(a));
      return { answers, calls: ep.calls() - before };
    };
    ep.listPage = 5; // three pages, each with the number
    await run(); // what a process asks for once is asked by now
    const plain = await run();
    for (const r of plain.answers) assert.ok(!('needNewer' in r.structured) && !r.text.includes('newer version'), r.text);
    ep.needNewer = 3;
    const newer = await run();
    assert.equal(newer.calls, plain.calls, 'nothing more is asked');
    for (const [i, r] of newer.answers.entries()) {
      const was = plain.answers[i]!;
      const what = JSON.stringify(asks[i]);
      assert.equal(r.structured.needNewer, 3, what);
      if (i < 5) assert.deepEqual([r.text.split(said).length, String(r.structured.note).split(said).length], [2, 2], what);
      // Apart from that, the answer is what it was.
      const { needNewer: _, note, ...rest } = r.structured;
      const { note: noted, ...before } = was.structured;
      assert.deepEqual({ ...rest, asOf: 0 }, { ...before, asOf: 0 }, what);
      assert.deepEqual([r.text.replace(` ${said}`, '').replace(`${said}\n`, '').replace(`\n${said}`, ''), String(note ?? '').replace(` ${said}`, '').replace(said, '')], [was.text, String(noted ?? '')], what);
    }
    assert.deepEqual([newer.answers[0]!.structured.complete, newer.answers[0]!.structured.missing, newer.answers[4]!.structured.total], [true, 0, 12]);
    ep.needNewer = 1;
    assert.equal((await h.recall({ query: 'note 1' })).structured.note, '1 more of your memories needs a newer version of SAIHM: update SAIHM to read it.');
    ep.needNewer = 1_000_000;
    assert.match((await h.recall({ query: 'note 1' })).structured.note, /^1,000,000 more of your memories need /);
    for (const no of [0, -3, 1.5, 1_000_001, 1e300, '3', null, true, [3], { n: 3 }]) {
      ep.needNewer = no;
      const { answers } = await run();
      for (const [i, r] of answers.entries()) assert.equal(asIs(r), asIs(plain.answers[i]!), `${JSON.stringify(no)}, ${JSON.stringify(asks[i])}`);
    }
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('memories that only a newer version reads, and nothing else there: a list, a search and a load say that this version reads none, and not that some are more', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    ep.needNewer = 3;
    for (const args of [{}, { query: 'note' }, { loadAll: true }]) {
      const r = await h.recall(args);
      const said = '3 of your memories need a newer version of SAIHM: update it to read them.';
      assert.ok(r.text.startsWith('No memories that this version reads.') && r.text.includes(said) && r.structured.note.includes(said), r.text);
    }
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('an answer longer than a host takes is refused with a way on, and the server goes on', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    // Quotes and line ends take more room in an answer than in a memory.
    await elsewhere(ep, 10, (i) => `big ${i}\n${'say "it"\n'.repeat(45_000)}`);
    const all = await h.recall({ loadAll: true });
    assert.equal(all.isError, true);
    assert.match(all.text, /^SAIHM error \[answer_too_large\]: Search your memories with query, or read one by its cellId: all 10 are loaded here, and together they are too long for one answer \(\d+\.\d MB\)\.$/);
    assert.match((await h.recall({ query: 'big' })).text, /\[answer_too_large\]: Search with more words, or read one by its cellId: the 10 memories that match are too long for one answer/);
    const one = await h.recall({ query: '"big 3"' });
    assert.deepEqual([one.structured.count, one.structured.complete, ep.reads()], [1, true, 10], 'one of them fits, and each was read once');
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('the version listing of a service that states each memory\'s place is the one this tool describes', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    const ids = await elsewhere(ep, 2);
    const r = await h.recall({ listOnly: true }); // checked against the published schema, as every result here
    assert.deepEqual(r.structured.cells.map((c: object) => Object.keys(c)), [['cellId', 'seq', 'commitment'], ['cellId', 'seq', 'commitment']]);
    assert.deepEqual(r.structured.cells.map((c: { cellId: string }) => c.cellId), [...ids].sort());
  } finally {
    await h.stop();
    await ep.close();
  }
});

test('when the host closes its connection, loading ends with the step under way, and the process ends', async () => {
  const ep = await copyEndpoint();
  const h = await host(ep);
  try {
    await elsewhere(ep, 40);
    ep.stepRows = 2;
    let n = 0;
    ep.holdMany = async () => {
      if (++n === 2) h.proc.stdin!.end();
      await new Promise((r) => setTimeout(r, 300));
    };
    const ended = new Promise<void>((r) => h.proc.on('exit', () => r()));
    h.send({ query: 'note' });
    const t = Date.now();
    await ended;
    assert.ok(n < 10, `${n} of 20 steps: the one under way when the host left is the last, or one soon after it`);
    assert.ok(Date.now() - t < 20_000);
  } finally {
    await h.stop();
    await ep.close();
  }
});
