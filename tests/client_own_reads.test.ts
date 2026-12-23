// The client half of the own-cell reads and receipts: a write's receipt carries the origin's commit time, an erasure's
// own line carries the destruction anchor only when the receipt proves it, an erasure leaves one line whichever of its
// receipt and its event arrives first, the version listing is taken whole or not at all, and an erasure recorded in the
// rotated predecessor still keeps a cached copy off the disk.
//
// Runner: npx tsx --test tests/client_own_reads.test.ts
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WireEnvelope } from '@saihm/client-pro';
import { deriveIdentity, toHex } from '@saihm/client-pro';
import { SaihmProClient, SaihmEndpointError, versionListingFrom, MAX_LISTING_PAGE } from '../src/client.ts';

const SEED = new Uint8Array(32).fill(71);
const H = toHex(deriveIdentity(SEED).agentIdHash);
const C1 = '44'.repeat(32);
const ANCHOR = 'A-z.0_9:x';

interface Rig {
  client: SaihmProClient;
  calls: Array<{ method: string; params: Record<string, unknown> }>;
  set: (k: 'rememberAt' | 'forget' | 'list', v: unknown) => void;
  root: string;
  done: () => Promise<void>;
}

async function rig(opts: { recallCachePath?: string } = {}): Promise<Rig> {
  const cells = new Map<string, WireEnvelope>();
  const calls: Rig['calls'] = [];
  const conf: Record<string, unknown> = { rememberAt: undefined, forget: { complete: false }, list: () => ({ mode: 'list', cells: [], next: null }) };
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { method, params = {} } = JSON.parse(body) as { method: string; params?: Record<string, unknown> };
      calls.push({ method, params });
      const send = (o: unknown) => { const t = JSON.stringify(o); res.writeHead(200, { 'content-type': 'application/json' }).end(t); };
      if (method === 'saihm_remember') {
        const wire = params.wire as WireEnvelope;
        cells.set(wire.cellId, wire);
        return send({ cellId: wire.cellId, shardId: 'ab'.repeat(32), seq: wire.seq, ...(conf.rememberAt !== undefined ? { at: conf.rememberAt } : {}) });
      }
      if (method === 'saihm_recall' && params.listOnly === true) return send((conf.list as (p: unknown) => unknown)(params));
      if (method === 'saihm_recall' && typeof params.cellId === 'string') {
        const wire = cells.get(params.cellId);
        return send(wire ? { found: true, wire } : { found: false });
      }
      if (method === 'saihm_recall') return send([...cells.values()].map((wire) => ({ cellId: wire.cellId, found: true, wire })));
      if (method === 'saihm_forget') return send({ cellId: params.id, shardId: 'ab'.repeat(32), sharesPurged: 0, steps: [], epoch: '1', ...(conf.forget as object) });
      res.writeHead(400).end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const root = mkdtempSync(join(tmpdir(), 'saihm-own-reads-'));
  const client = new SaihmProClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, 'Bearer test', SEED, {
    tier: 'PRO', seqStatePath: join(root, 'seq.json'), ...(opts.recallCachePath ? { recallCachePath: opts.recallCachePath } : {}),
  });
  return {
    client, calls, root, set: (k, v) => { conf[k] = v; },
    done: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); rmSync(root, { recursive: true, force: true }); },
  };
}

/** Run with the erasure feed rooted in `root`, restoring the environment whatever happens. */
async function withFeedRoot<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const was = process.env.SAIHM_ERASURE_FEED_DIR;
  process.env.SAIHM_ERASURE_FEED_DIR = root;
  try { return await fn(); } finally { if (was === undefined) delete process.env.SAIHM_ERASURE_FEED_DIR; else process.env.SAIHM_ERASURE_FEED_DIR = was; }
}

test('a write receipt carries the origin\'s commit time when it is a zoned time, in one UTC form; otherwise null', async () => {
  const r = await rig();
  try {
    const cases: Array<[unknown, string | null]> = [
      ['2026-10-03T09:00:00.000Z', '2026-10-03T09:00:00.000Z'],
      ['2026-10-03T11:00:00.000+02:00', '2026-10-03T09:00:00.000Z'],
      [undefined, null], ['yesterday', null], ['2026-10-03T09:00:00', null], [1759482000000, null], [{}, null], ['x'.repeat(100), null],
    ];
    for (const [given, want] of cases) {
      r.set('rememberAt', given);
      const out = await r.client.remember('hello');
      assert.equal(out.at, want, JSON.stringify(given));
      assert.match(out.commitmentHash, /^[0-9a-f]{64}$/);
    }
  } finally { await r.done(); }
});

test('an own erasure line says complete:true, with the anchor, only when the receipt proves the destruction', async () => {
  const r = await rig();
  try {
    await withFeedRoot(r.root, async () => {
      const cases: Array<[Record<string, unknown>, boolean]> = [
        [{ complete: true, destructionAnchor: ANCHOR }, true],
        [{ complete: true }, false],
        [{ complete: false, destructionAnchor: ANCHOR }, false],
        [{ complete: true, destructionAnchor: 'has space' }, false],
        [{ complete: true, destructionAnchor: '' }, false],
        [{ complete: true, destructionAnchor: 'a'.repeat(257) }, false],
        [{ complete: 'true', destructionAnchor: ANCHOR }, false],
      ];
      for (const [receipt, proven] of cases) {
        r.set('forget', receipt);
        const cellId = `cell-${Math.random().toString(16).slice(2, 10)}`;
        const out = await r.client.forget(cellId);
        assert.equal(out.feedResidual, undefined, JSON.stringify(receipt));
        const lines = readFileSync(join(r.root, 'tenants', H, 'erasures.ndjson'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        const line = lines.find((l) => l.cellId === cellId);
        assert.ok(line, JSON.stringify(receipt));
        assert.equal(line.complete, proven, JSON.stringify(receipt));
        assert.equal(line.destructionAnchor, proven ? ANCHOR : undefined, JSON.stringify(receipt));
        assert.equal(line.source, 'mcp-client');
      }
    });
  } finally { await r.done(); }
});

/** When a forget's answer and the event that reports the same erasure reach the client. */
type Order =
  | 'answer first'                    // the test sends the event itself, once the forget has returned
  | 'event first'                     // the answer leaves only after the client has written the event's lines
  | 'event while the answer arrives'  // half of the answer, then the event and its lines, then the rest
  | 'both at once'                    // the same instant, on their two connections
  | 'event, then no answer';          // the connection drops instead
interface Forget { order: Order; anchor: string | null; eventAnchor?: string | null; between?: () => void }

/**
 * An endpoint that reports this identity's own erasures as events, and any number of clients that follow them, each as
 * its own process would (the first to start holds the writer's lease of the shared folder; `events: false` follows none).
 */
async function followed(fn: (r: {
  start: (opts?: { events?: boolean; recallCachePath?: string }) => Promise<SaihmProClient>;
  next: (f: Forget) => void;
  report: () => Promise<void>;
  elsewhere: (cellId: string, anchor: string) => Promise<void>;
  settled: () => Promise<void>;
  lines: (cellId: string) => Record<string, unknown>[];
  gaps: () => unknown[];
  dir: string;
  root: string;
}) => Promise<void>): Promise<void> {
  const OPERATOR = '0f'.repeat(16);
  const log: Record<string, unknown>[] = [];
  const waiting = new Set<() => void>();
  const asked: Array<{ pos: number; go: () => void }> = [];
  let polled = -1, idn = 0, owed: (() => void) | undefined;
  let how: Forget = { order: 'answer first', anchor: ANCHOR };
  const root = mkdtempSync(join(tmpdir(), 'saihm-one-line-'));
  const dir = join(root, 'tenants', H);
  // A poll whose cursor covers an event proves its lines are in: the cursor moves only after they are.
  // Bounded, so a client that stops polling fails the test instead of hanging it.
  const past = (pos: number): Promise<void> => (polled >= pos ? Promise.resolve() : new Promise((go, fail) => {
    const t = setTimeout(() => fail(new Error(`no poll past event ${pos}`)), 60_000);
    asked.push({ pos, go: () => { clearTimeout(t); go(); } });
  }));
  const event = (cellId: string, at: string, anchor: string | null): number => {
    log.push({ id: (++idn).toString(16).padStart(64, '0'), kind: 'cell-erased', at, cellId, ...(anchor === null ? { complete: false, reason: 'not-attested' } : { complete: true, destructionAnchor: anchor }) });
    for (const w of [...waiting]) w();
    return log.length;
  };
  const server: Server = createServer((req, res: ServerResponse) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const send = (o: unknown): void => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(o)); };
      if (req.url === '/mcp/info') {
        return send({ events: { v: [1], path: '/mcp/events', operator: OPERATOR, maxWaitMs: 25000, maxEvents: 256, maxResponseBytes: 262144, retentionS: 604800, maxPollsPerIdentity: 4, minEmptyPollMs: 5000, maxCellIdBytes: 256, kinds: ['share-created', 'cell-written', 'cell-erased'] } });
      }
      const b = JSON.parse(body) as { cursor?: string | null; method?: string; params?: Record<string, unknown> };
      if (req.url === '/mcp/events') {
        const from = b.cursor === null ? null : Number(String(b.cursor).slice(1));
        if (from !== null) { polled = Math.max(polled, from); for (const a of asked.splice(0)) if (a.pos <= polled) a.go(); else asked.push(a); }
        const answer = (): void => send({ v: 1, operator: OPERATOR, events: log.slice(from ?? log.length), cursor: `p${log.length}`, more: false, gap: from === null });
        if (from === null || log.length > from) return answer();
        const wake = (): void => { waiting.delete(wake); answer(); };
        waiting.add(wake);
        res.on('close', () => waiting.delete(wake));
        return;
      }
      if (b.method !== 'saihm_forget') return send(b.params?.sharesOnly === true ? { mode: 'shares', added: [], liveSharedKeys: [] } : []);
      const cellId = String(b.params?.id), at = new Date().toISOString(), { order, anchor, between } = how;
      const report = (): number => event(cellId, at, how.eventAnchor === undefined ? anchor : how.eventAnchor);
      const answer = JSON.stringify({ cellId, shardId: 'ab'.repeat(32), sharesPurged: 0, steps: [], epoch: '1', at, ...(anchor === null ? { complete: false, reason: 'not-attested' } : { complete: true, destructionAnchor: anchor }) });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (order === 'answer first') { owed = report; res.end(answer); return; }
      if (order === 'both at once') { report(); res.end(answer); return; }
      if (order === 'event while the answer arrives') res.write(answer.slice(0, 40));
      await past(report());
      between?.();
      if (order === 'event, then no answer') res.destroy(); else res.end(order === 'event first' ? answer : answer.slice(40));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const clients: SaihmProClient[] = [];
  const read = (name: string): Record<string, unknown>[] => {
    try { return readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>); } catch { return []; }
  };
  try {
    await withFeedRoot(root, () => fn({
      dir, root,
      start: async (opts = {}) => {
        const c = new SaihmProClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, 'Bearer test', SEED, {
          tier: 'PRO', seqStatePath: join(root, `seq-${clients.length}.json`), ...(opts.recallCachePath ? { recallCachePath: opts.recallCachePath } : {}),
        });
        clients.push(c);
        if (opts.events === false) return c;
        c.startShareEvents();
        await past(0);   // the first client's second poll: it leads, and its opening gap is written
        return c;
      },
      next: (f) => { how = f; },
      report: async () => { const go = owed; owed = undefined; assert.ok(go, 'a forget answered first'); go(); await past(log.length); },
      // An erasure no client here asked for.
      elsewhere: (cellId, anchor) => past(event(cellId, new Date().toISOString(), anchor)),
      settled: () => past(log.length),
      // The rotated file first, as a reader takes them.
      lines: (cellId) => [...read('erasures.ndjson.1'), ...read('erasures.ndjson')].filter((l) => l.cellId === cellId),
      gaps: () => read('changes.ndjson').filter((l) => l.kind === 'gap').map((l) => l.reason),
    }));
  } finally {
    for (const c of clients) await c.stopShareEvents();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
}
const sources = (ls: Record<string, unknown>[]): unknown[] => ls.map((l) => l.source);

test('an erasure leaves one line, whichever of its answer and its event arrives first, and that line is in before forget returns', async () => {
  await followed(async (r) => {
    const c = await r.start();
    let n = 0;
    for (const [order, source] of [['answer first', 'mcp-client'], ['event first', 'server-event'], ['event while the answer arrives', 'server-event']] as const) {
      const id = `cell-${++n}`, anchor = `anchor-${n}`;
      r.next({ order, anchor });
      const out = await c.forget(id);
      assert.deepEqual([out.complete, out.destructionAnchor, out.feedResidual], [true, anchor, undefined], order);
      assert.deepEqual(sources(r.lines(id)), [source], `${order}: when forget returned`);
      if (order === 'answer first') await r.report();
      await r.settled();
      const [line, ...more] = r.lines(id);
      assert.deepEqual(more, [], `${order}: after the event`);
      // Whichever side wrote it, it says all a reader uses. The feed's report adds only when it arrived.
      const { at, receivedAt, ...rest } = line!;
      assert.deepEqual(rest, { v: 1, cellId: id, agentIdHash: H, complete: true, destructionAnchor: anchor, source }, order);
      assert.match(String(at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, order);
      assert.equal(receivedAt === undefined, source === 'mcp-client', order);
    }
    // The two answers on their two connections in the same instant: either may be read first.
    for (let i = 0; i < 25; i++) {
      r.next({ order: 'both at once', anchor: `race-${i}` });
      await c.forget(`race-${i}`);
      await r.settled();
      assert.equal(r.lines(`race-${i}`).length, 1, `race ${i}: ${JSON.stringify(sources(r.lines(`race-${i}`)))}`);
    }
  });
});

test('only the report of this very erasure stands in for its line: none without an anchor, or under another one, and one report for one forget', async () => {
  await followed(async (r) => {
    const c = await r.start();
    // Without an anchor nothing names the erasure, so both lines are written, as before, in either order.
    r.next({ order: 'event first', anchor: null });
    await c.forget('bare-1');
    assert.deepEqual(sources(r.lines('bare-1')), ['server-event', 'mcp-client']);
    r.next({ order: 'answer first', anchor: null });
    await c.forget('bare-2');
    await r.report();
    assert.deepEqual(sources(r.lines('bare-2')), ['mcp-client', 'server-event']);
    // An event under another anchor is another erasure of the id, made elsewhere: its line says so, though it arrived while
    // this one was on its way, and this one still gets its own.
    r.next({ order: 'event first', anchor: 'mine', eventAnchor: 'theirs' });
    await c.forget('two');
    assert.deepEqual(
      r.lines('two').map((l) => [l.source, l.destructionAnchor, 'receivedAt' in l]),
      [['server-event', 'theirs', true], ['mcp-client', 'mine', false]],
    );
    // An endpoint that names two erasures of one id alike: the report that stood in for the first does not swallow the
    // second. Its line is in when forget returns, not only once its own event arrives.
    r.next({ order: 'event first', anchor: 'reused' });
    await c.forget('again');
    assert.deepEqual(sources(r.lines('again')), ['server-event']);
    r.next({ order: 'answer first', anchor: 'reused' });
    await c.forget('again');
    assert.deepEqual(sources(r.lines('again')), ['server-event', 'mcp-client']);
    await r.report();
    assert.equal(r.lines('again').length, 2);
    // Nor one made elsewhere later.
    r.next({ order: 'event first', anchor: 'reused' });
    await c.forget('third');
    await r.elsewhere('third', 'reused');
    assert.deepEqual(sources(r.lines('third')), ['server-event', 'server-event']);
  });
});

test('a forget that gets no answer keeps the line its event left, and says it failed', async () => {
  await followed(async (r) => {
    const c = await r.start();
    r.next({ order: 'event, then no answer', anchor: 'lost' });
    await assert.rejects(c.forget('cell-1'), (e: unknown) => e instanceof SaihmEndpointError);
    await r.settled();
    assert.deepEqual(r.lines('cell-1').map((l) => [l.source, l.complete, l.destructionAnchor]), [['server-event', true, 'lost']]);
    // Asked again, the endpoint has nothing more to erase and says so: that answer is recorded, as before.
    r.next({ order: 'answer first', anchor: null });
    const out = await c.forget('cell-1');
    assert.equal(out.complete, false);
    assert.deepEqual(sources(r.lines('cell-1')), ['server-event', 'mcp-client']);
  });
});

test('the erasure file unwritable or rotated between the event and the answer: one line, or the answer says there is none', async () => {
  await followed(async (r) => {
    const c = await r.start();
    const file = join(r.dir, 'erasures.ndjson'), aside = join(r.root, 'aside');
    // Unwritable when the event arrives (a gap covers it), writable again for the forget: its own line.
    mkdirSync(file);
    r.next({ order: 'event first', anchor: 'k1', between: () => rmSync(file, { recursive: true }) });
    let out = await c.forget('late');
    assert.equal(out.feedResidual, undefined);
    assert.deepEqual(sources(r.lines('late')), ['mcp-client']);
    assert.deepEqual(r.gaps(), ['fresh-start', 'unwritable-event']);
    // The event's line is in, then the file cannot be written: nothing is owed, so nothing is reported as missing.
    r.next({ order: 'event first', anchor: 'k2', between: () => { renameSync(file, aside); mkdirSync(file); } });
    out = await c.forget('early');
    assert.equal(out.feedResidual, undefined);
    rmSync(file, { recursive: true });
    renameSync(aside, file);
    assert.deepEqual(sources(r.lines('early')), ['server-event']);
    // Rotated in between, as the writer moves it.
    r.next({ order: 'event first', anchor: 'k3', between: () => renameSync(file, `${file}.1`) });
    out = await c.forget('moved');
    assert.equal(out.feedResidual, undefined);
    assert.equal(existsSync(file), false, 'no second line opened a new file');
    assert.deepEqual(sources(r.lines('moved')), ['server-event']);
    // Unwritable throughout: no line, and the answer says so, as before.
    mkdirSync(file);
    r.next({ order: 'event first', anchor: 'k4' });
    out = await c.forget('never');
    assert.match(String(out.feedResidual), /erasure feed line could not be written/);
    rmSync(file, { recursive: true });
    assert.deepEqual(r.lines('never'), []);
  });
});

test('two processes on one home still leave a line each; without events, and with the copy locked by another session, the forget keeps its own rules', async () => {
  await followed(async (r) => {
    const leader = await r.start(), other = await r.start(), silent = await r.start({ events: false });
    // The one that follows events cannot know the other's erasure for its own: both lines, in either order.
    r.next({ order: 'event first', anchor: 'k1' });
    await other.forget('b1');
    assert.deepEqual(sources(r.lines('b1')), ['server-event', 'mcp-client']);
    r.next({ order: 'answer first', anchor: 'k2' });
    await other.forget('b2');
    await r.report();
    assert.deepEqual(sources(r.lines('b2')), ['mcp-client', 'server-event']);
    // A client that follows no events writes its own line, always.
    r.next({ order: 'event first', anchor: 'k3' });
    await silent.forget('b3');
    assert.deepEqual(sources(r.lines('b3')), ['server-event', 'mcp-client']);
    // The leader's own erasures leave one.
    r.next({ order: 'event first', anchor: 'k4' });
    await leader.forget('b4');
    assert.deepEqual(sources(r.lines('b4')), ['server-event']);
  });
  await followed(async (r) => {
    const copy = join(r.root, 'copy.json');
    const c = await r.start({ recallCachePath: copy });
    // Another live session holds the copy: the forget waits, then goes on without the lock and says the copy was not purged.
    writeFileSync(`${copy}.lock`, `${process.pid} ${Date.now()} aa`);
    r.next({ order: 'event first', anchor: 'k1' });
    const out = await c.forget('held');
    assert.match(String(out.localCacheResidual), /could not be cleaned/);
    assert.equal(out.feedResidual, undefined);
    assert.deepEqual(sources(r.lines('held')), ['server-event']);
  });
});

test('the version listing: requested alone, paged with after, a null seq kept; a recall answer is not a listing', async () => {
  const r = await rig();
  try {
    r.set('list', (p: { after?: string }) => (p.after === undefined
      ? { mode: 'list', cells: [{ cellId: 'a', seq: '4', commitment: C1 }, { cellId: 'b', seq: null, commitment: C1 }], next: 'b', asOf: '2026-10-03T11:00:00+02:00' }
      : { mode: 'list', cells: [{ cellId: 'c', seq: '1', commitment: C1 }], next: null }));
    const one = await r.client.listVersions();
    assert.deepEqual(one, { cells: [{ cellId: 'a', seq: '4', commitment: C1 }, { cellId: 'b', seq: null, commitment: C1 }], next: 'b', asOf: '2026-10-03T09:00:00.000Z' });
    const two = await r.client.listVersions(one.next!);
    assert.deepEqual(two, { cells: [{ cellId: 'c', seq: '1', commitment: C1 }], next: null });
    assert.deepEqual(r.calls.map((c) => c.params), [{ listOnly: true }, { listOnly: true, after: 'b' }], 'nothing else travels with it');
    // The recall-all array an endpoint without the listing answers with is refused by name; any other answer that is not
    // a listing (no hosted build sends one) is a listing this client cannot read.
    r.set('list', () => [{ cellId: 'a', found: false }]);
    await assert.rejects(r.client.listVersions(), (e: unknown) => e instanceof SaihmEndpointError && e.code === 'listing_unsupported');
    r.set('list', () => ({ mode: 'delta', added: [], liveCellIds: [] }));
    await assert.rejects(
      r.client.listVersions(),
      (e: unknown) => e instanceof SaihmEndpointError && e.code === 'malformed_response' && e.message.endsWith('(not a listing)'),
    );
  } finally { await r.done(); }
});

test('a listing page with anything this client cannot read is refused whole: nothing skipped, nothing cut', () => {
  const ok = { mode: 'list', cells: [{ cellId: 'a', seq: '1', commitment: C1 }], next: null };
  assert.deepEqual(versionListingFrom(ok), { cells: [{ cellId: 'a', seq: '1', commitment: C1 }], next: null });
  const bad: Array<[string, unknown]> = [
    ['no cells', { mode: 'list', next: null }],
    ['cells not a list', { mode: 'list', cells: {}, next: null }],
    ['an entry not an object', { ...ok, cells: ['a'] }],
    ['an empty id', { ...ok, cells: [{ cellId: '', seq: '1', commitment: C1 }] }],
    ['an id too long', { ...ok, cells: [{ cellId: 'x'.repeat(4097), seq: '1', commitment: C1 }] }],
    ['a seq not digits', { ...ok, cells: [{ cellId: 'a', seq: 1, commitment: C1 }] }],
    ['a seq missing', { ...ok, cells: [{ cellId: 'a', commitment: C1 }] }],
    ['a commitment missing', { ...ok, cells: [{ cellId: 'a', seq: '1' }] }],
    ['a commitment null', { ...ok, cells: [{ cellId: 'a', seq: '1', commitment: null }] }],
    ['a commitment upper case', { ...ok, cells: [{ cellId: 'a', seq: '1', commitment: 'AB'.repeat(32) }] }],
    ['a cell twice', { ...ok, cells: [{ cellId: 'a', seq: '1', commitment: C1 }, { cellId: 'a', seq: '2', commitment: C1 }] }],
    ['next missing', { mode: 'list', cells: [] }],
    ['next empty', { mode: 'list', cells: [], next: '' }],
    ['next a number', { mode: 'list', cells: [], next: 5 }],
    ['a page too long', { mode: 'list', cells: Array.from({ length: MAX_LISTING_PAGE + 1 }, (_, i) => ({ cellId: `c${i}`, seq: '1', commitment: C1 })), next: null }],
  ];
  for (const [what, page] of bad) {
    assert.throws(() => versionListingFrom(page), (e: unknown) => e instanceof SaihmEndpointError && e.code === 'malformed_response', what);
  }
  // Boundaries that are fine: the longest id, the longest page, an asOf that is not a time is left out.
  assert.equal(versionListingFrom({ ...ok, cells: [{ cellId: 'x'.repeat(4096), seq: '1', commitment: C1 }] }).cells.length, 1);
  assert.equal(versionListingFrom({ mode: 'list', cells: Array.from({ length: MAX_LISTING_PAGE }, (_, i) => ({ cellId: `c${i}`, seq: null, commitment: C1 })), next: 'c9' }).cells.length, MAX_LISTING_PAGE);
  assert.equal('asOf' in versionListingFrom({ ...ok, asOf: 'soon' }), false);
  assert.throws(() => versionListingFrom('list'), (e: unknown) => e instanceof SaihmEndpointError && e.code === 'malformed_response');
  assert.throws(() => versionListingFrom(null), (e: unknown) => e instanceof SaihmEndpointError && e.code === 'malformed_response');
});

test('an own cell read by id opens and authenticates it; a missing one is null', async () => {
  const r = await rig();
  try {
    const w = await r.client.remember('by id', { cellId: 'note-1' });
    const c = await r.client.recallOne('note-1');
    assert.deepEqual([c?.cellId, c?.plaintext, c?.seq, c?.commitmentHash], ['note-1', 'by id', w.seq, w.commitmentHash]);
    assert.equal(await r.client.recallOne('nothing-here'), null);
  } finally { await r.done(); }
});

test('an erasure recorded only in the rotated predecessor still keeps that cell\'s cached plaintext off the disk', async () => {
  for (const where of ['erasures.ndjson.1', 'nowhere'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'saihm-own-cache-'));
    try {
      const cachePath = join(dir, 'cache.json');
      const cell = (cellId: string) => ({ cellId, plaintext: `secret ${cellId}`, seq: '1', commitmentHash: 'ab'.repeat(32) });
      writeFileSync(cachePath, JSON.stringify({ gone: cell('gone'), kept: cell('kept') }));
      const feedDir = join(dir, 'tenants', H);
      mkdirSync(feedDir, { recursive: true });
      if (where !== 'nowhere') writeFileSync(join(feedDir, where), `${JSON.stringify({ v: 1, cellId: 'gone', agentIdHash: H, at: '2026-10-03T09:00:00.000Z', complete: false, source: 'server-event' })}\n`);
      await withFeedRoot(dir, async () => {
        const r = await rig({ recallCachePath: cachePath });
        try {
          await r.client.remember('new', { cellId: 'fresh' });
          const onDisk = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, unknown>;
          assert.equal('gone' in onDisk, where === 'nowhere', where);
          assert.equal('kept' in onDisk, true, where);
          assert.equal('fresh' in onDisk, true, where);
        } finally { await r.done(); }
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a feed file rewritten in place to the same inode, size and time is still read again: its first line differs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saihm-own-reuse-'));
  try {
    const cachePath = join(dir, 'cache.json');
    const cell = (cellId: string) => ({ cellId, plaintext: `secret ${cellId}`, seq: '1', commitmentHash: 'ab'.repeat(32) });
    writeFileSync(cachePath, JSON.stringify({ pp: cell('pp'), kept: cell('kept') }));
    const feedDir = join(dir, 'tenants', H);
    mkdirSync(feedDir, { recursive: true });
    const feed = join(feedDir, 'erasures.ndjson');
    const line = (cellId: string) => `${JSON.stringify({ v: 1, cellId, agentIdHash: H, at: '2026-10-03T09:00:00.000Z', complete: false, source: 'server-event' })}\n`;
    writeFileSync(feed, line('aa'));
    // Whole seconds: the time a coarse clock gives two versions of a file written within one tick.
    const T = 1_759_482_000;
    utimesSync(feed, T, T);
    const before = statSync(feed);
    await withFeedRoot(dir, async () => {
      const r = await rig({ recallCachePath: cachePath });
      try {
        // Another session's erasure lands in a file that looks the same by inode, size and time: what a reused inode
        // after a rotation or a delete looks like to a reader that does not open the file.
        const fd = openSync(feed, 'r+');
        writeSync(fd, line('pp'), 0);
        closeSync(fd);
        utimesSync(feed, T, T);
        const after = statSync(feed);
        assert.deepEqual([after.ino, after.size, after.mtimeMs], [before.ino, before.size, before.mtimeMs], 'the simulation holds');
        await r.client.remember('new', { cellId: 'fresh' });   // a save reads the feed again first
        const onDisk = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, unknown>;
        assert.equal('pp' in onDisk, false, 'the erasure in the rewritten file was seen');
        assert.equal('kept' in onDisk, true);
      } finally { await r.done(); }
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
