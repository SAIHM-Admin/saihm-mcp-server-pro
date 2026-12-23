// A local stub of the SAIHM endpoint for the recall copy's tests (0.16.0): remember, forget, the version listing, the
// delta recall, a read by id and recall-all, with the hosted service's rules that matter to a copy: one current version
// per cell id; a write at or below the cell's high-water sequence refused 409 BLIND_STALE_SEQ, and the high-water mark
// kept after a forget, so a memory written again under an erased id is a newer version; a write whose commitment is not
// sha256(ciphertext) refused; and, when a test asks, a paged version listing, none at all, and the paged share listing.
// Static auth only: the bearer is not checked. Not a test file: the tests that use it import it.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';

export interface StoredWire {
  cellId: string;
  seq: string;
  ciphertext: string;
  publicMeta: { commitmentHash: string };
}

export interface CopyEndpoint {
  url: string;
  /** Each recall-shaped request, in order: `list`, `delta(<known>)+<ids read>`, `one:<id>`, `all:<n>`, `shares`. */
  log: string[];
  /** Cells read and returned with content (a delta's or a recall-all's rows, a read by id). */
  reads: () => number;
  /** Every JSON-RPC request of any method. */
  calls: () => number;
  /** Each write stored, in order: `<id>@<seq>`. */
  writes: string[];
  /** Store the next write and close its connection without an answer. */
  loseNextAnswer: () => void;
  /** Replaces the answer to a read by id, before anything is read. */
  oneFault?: ((id: string) => { status: number; body: unknown } | undefined) | undefined;
  /** Awaited once the answer to a read by id is computed and before it is sent. */
  holdOne?: (() => Promise<void>) | undefined;
  /** Awaited once the answer to a recall of many memories is computed and before it is sent. */
  holdMany?: (() => Promise<void>) | undefined;
  /** Awaited before a status is answered. */
  holdStatus?: (() => Promise<void>) | undefined;
  /** Awaited once a write is stored and before its answer is sent. */
  holdWrite?: (() => Promise<void>) | undefined;
  /** The most rows a page of the version listing holds; every row on one page when left out. */
  listPage?: number | undefined;
  /** `false`: an endpoint without the version listing. It ignores `listOnly` and answers, and reads, every cell. */
  listing?: boolean | undefined;
  /** Replaces the answer to the version listing's page after `after`, before anything is listed. */
  listFault?: ((after: string | undefined) => { status: number; body: unknown } | undefined) | undefined;
  /** Awaited once a listing page is computed and before it is sent. */
  holdList?: (() => Promise<void>) | undefined;
  /** Rows of a recall in the order the cells were first written, as the hosted service answers; by cell id when left out. */
  rowsAsWritten?: boolean | undefined;
  /** Shares made to this identity, as announced on a recall and listed by the paged listing. */
  shares?: Array<{ sharer: string; cellId: string; scope: string; expiryEpoch: string | null }> | undefined;
  /** The paged share listing: offered in the status and answered. Left out: neither, as an older endpoint. */
  sharesPaged?: boolean | undefined;
  /** Replaces the answer to a page of the share listing. */
  sharesFault?: (() => { status: number; body: unknown } | undefined) | undefined;
  close: () => Promise<void>;
}

const commitmentOf = (w: StoredWire): string => createHash('sha256').update(Buffer.from(w.ciphertext, 'hex')).digest('hex');

export async function copyEndpoint(): Promise<CopyEndpoint> {
  const store = new Map<string, StoredWire>();
  const hwm = new Map<string, bigint>();
  const log: string[] = [];
  const writes: string[] = [];
  let reads = 0;
  let calls = 0;
  let lose = false;
  const ep = {} as CopyEndpoint;
  const row = (id: string): Record<string, unknown> => {
    reads++;
    return { cellId: id, found: true, wire: store.get(id) };
  };
  const handle = (method: string, params: Record<string, unknown>): { status: number; body: unknown } => {
    if (method === 'saihm_remember') {
      const wire = params.wire as StoredWire;
      if (wire.publicMeta.commitmentHash.toLowerCase() !== commitmentOf(wire)) return { status: 400, body: { error: 'verify_failed' } };
      const seq = BigInt(wire.seq);
      if (seq <= (hwm.get(wire.cellId) ?? 0n)) return { status: 409, body: { error: 'BLIND_STALE_SEQ', reason: 'seq <= high-water mark' } };
      hwm.set(wire.cellId, seq);
      store.set(wire.cellId, wire);
      writes.push(`${wire.cellId}@${wire.seq}`);
      return { status: 200, body: { cellId: wire.cellId, shardId: 's', seq: wire.seq, commitmentHash: commitmentOf(wire) } };
    }
    if (method === 'saihm_forget') {
      const id = params.id as string;
      store.delete(id);
      return { status: 200, body: { cellId: id, shardId: 's', complete: true, destructionAnchor: 'anchor-1', sharesPurged: 0, steps: [], epoch: '1' } };
    }
    if (method === 'saihm_status') {
      const features = ep.sharesPaged === true ? { features: { sharesPaged: { v: [1], max: 1000 } } } : {};
      return { status: 200, body: { agentIdHashHex: 'x', tier: 'PRO', activeShardCount: 0, activeSharingContracts: 0, bfsi: 0.5, snapshotEpoch: '1', custody: 'SAIHM', ...features } };
    }
    if (method !== 'saihm_recall') return { status: 400, body: { error: 'unknown_method' } };
    const shares = [...(ep.shares ?? [])].sort((a, b) => (a.sharer < b.sharer || (a.sharer === b.sharer && a.cellId < b.cellId) ? -1 : 1));
    if (params.sharesOnly === true && ep.sharesPaged === true) {
      log.push('shares');
      const faulted = ep.sharesFault?.();
      if (faulted) return faulted;
      const max = params.max as number;
      const from = typeof params.after === 'string' ? Number(params.after.slice(1)) : 0;
      const page = shares.slice(from, from + max).map((x) => ({ shared: true, ...x }));
      const more = from + page.length < shares.length;
      return { status: 200, body: { mode: 'shares', added: page, next: more ? `s${from + page.length}` : null, total: shares.length } };
    }
    const ids = [...store.keys()];
    if (ep.rowsAsWritten !== true) ids.sort();
    if (params.listOnly === true && ep.listing !== false) {
      log.push('list');
      const after = typeof params.after === 'string' ? params.after : undefined;
      const faulted = ep.listFault?.(after);
      if (faulted) return faulted;
      const rest = [...ids].sort().filter((id) => after === undefined || id > after);
      const page = rest.slice(0, ep.listPage ?? rest.length);
      return {
        status: 200,
        body: {
          mode: 'list',
          cells: page.map((id) => ({ cellId: id, seq: String(hwm.get(id)), commitment: store.get(id)!.publicMeta.commitmentHash.toLowerCase() })),
          next: page.length < rest.length ? page[page.length - 1]! : null,
          asOf: new Date().toISOString(),
        },
      };
    }
    const announced = shares.map((x) => ({ shared: true, ...x }));
    if (typeof params.cellId === 'string') {
      log.push(`one:${params.cellId}`);
      const faulted = ep.oneFault?.(params.cellId);
      if (faulted) return faulted;
      return { status: 200, body: store.has(params.cellId) ? row(params.cellId) : { found: false } };
    }
    if (Array.isArray(params.knownCellIds)) {
      const known = new Set(params.knownCellIds as string[]);
      const added = ids.filter((id) => !known.has(id)).map(row);
      log.push(`delta(${known.size})+${added.map((a) => a.cellId).join(',')}`);
      return { status: 200, body: { mode: 'delta', added: [...added, ...announced], liveCellIds: ids } };
    }
    log.push(`all:${ids.length}`);
    return { status: 200, body: [...ids.map(row), ...announced] };
  };
  const server: Server = createServer((req, res) => {
    void (async () => {
      let body = '';
      for await (const c of req) body += c;
      calls++;
      let a: { status: number; body: unknown };
      try {
        const { method, params = {} } = JSON.parse(body) as { method: string; params?: Record<string, unknown> };
        a = handle(method, params);
        if (method === 'saihm_remember' && a.status === 200 && lose) {
          lose = false;
          return void req.socket.destroy();
        }
        if (method === 'saihm_recall' && params.listOnly !== true) await (typeof params.cellId === 'string' ? ep.holdOne : ep.holdMany)?.();
        if (method === 'saihm_recall' && params.listOnly === true) await ep.holdList?.();
        if (method === 'saihm_status') await ep.holdStatus?.();
        if (method === 'saihm_remember') await ep.holdWrite?.();
      } catch {
        a = { status: 400, body: { error: 'bad_request' } };
      }
      const t = JSON.stringify(a.body);
      res.writeHead(a.status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(t)) }).end(t);
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return Object.assign(ep, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    log,
    writes,
    loseNextAnswer: () => void (lose = true),
    reads: () => reads,
    calls: () => calls,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  });
}

/**
 * Hold the next answer `ep` sends of one kind: `arrived` resolves once that answer is ready, `release` sends it. The wait
 * has a limit, so a request that never comes fails the test that waits for it; without one its open stand-in kept the
 * whole file from ending.
 */
export function holdNext(ep: CopyEndpoint, kind: 'holdOne' | 'holdMany' | 'holdStatus' | 'holdWrite'): { arrived: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const arrived = new Promise<void>((ready, never) => {
    const limit = setTimeout(() => never(new Error(`${kind}: no such request came within 20 seconds`)), 20_000);
    ep[kind] = () => {
      ep[kind] = undefined;
      clearTimeout(limit);
      ready();
      return new Promise<void>((r) => (release = r));
    };
  });
  return { arrived, release: () => release() };
}
