// A local stub of the SAIHM endpoint for the recall copy's tests (0.16.0): remember, forget, the version listing, the
// delta recall, a read by id and recall-all, with the hosted service's rules that matter to a copy: one current version
// per cell id; a write at or below the cell's high-water sequence refused 409 BLIND_STALE_SEQ, and the high-water mark
// kept after a forget, so a memory written again under an erased id is a newer version; a write whose commitment is not
// sha256(ciphertext) refused. Static auth only: the bearer is not checked. Not a test file: the tests that use it import it.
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
  /** Each recall-shaped request, in order: `list`, `delta(<known>)+<ids read>`, `one:<id>`, `all:<n>`. */
  log: string[];
  /** Cells read and returned with content (a delta's or a recall-all's rows, a read by id). */
  reads: () => number;
  /** Every JSON-RPC request of any method. */
  calls: () => number;
  close: () => Promise<void>;
}

const commitmentOf = (w: StoredWire): string => createHash('sha256').update(Buffer.from(w.ciphertext, 'hex')).digest('hex');

export async function copyEndpoint(): Promise<CopyEndpoint> {
  const store = new Map<string, StoredWire>();
  const hwm = new Map<string, bigint>();
  const log: string[] = [];
  let reads = 0;
  let calls = 0;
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
      return { status: 200, body: { cellId: wire.cellId, shardId: 's', seq: wire.seq, commitmentHash: commitmentOf(wire) } };
    }
    if (method === 'saihm_forget') {
      const id = params.id as string;
      store.delete(id);
      return { status: 200, body: { cellId: id, shardId: 's', complete: true, destructionAnchor: 'anchor-1', sharesPurged: 0, steps: [], epoch: '1' } };
    }
    if (method === 'saihm_status') {
      return { status: 200, body: { agentIdHashHex: 'x', tier: 'PRO', activeShardCount: 0, activeSharingContracts: 0, bfsi: 0.5, snapshotEpoch: '1', custody: 'SAIHM' } };
    }
    if (method !== 'saihm_recall') return { status: 400, body: { error: 'unknown_method' } };
    const ids = [...store.keys()].sort();
    if (params.listOnly === true) {
      log.push('list');
      return {
        status: 200,
        body: {
          mode: 'list',
          cells: ids.map((id) => ({ cellId: id, seq: String(hwm.get(id)), commitment: store.get(id)!.publicMeta.commitmentHash.toLowerCase() })),
          next: null,
          asOf: new Date().toISOString(),
        },
      };
    }
    if (typeof params.cellId === 'string') {
      log.push(`one:${params.cellId}`);
      return { status: 200, body: store.has(params.cellId) ? row(params.cellId) : { found: false } };
    }
    if (Array.isArray(params.knownCellIds)) {
      const known = new Set(params.knownCellIds as string[]);
      const added = ids.filter((id) => !known.has(id)).map(row);
      log.push(`delta(${known.size})+${added.map((a) => a.cellId).join(',')}`);
      return { status: 200, body: { mode: 'delta', added, liveCellIds: ids } };
    }
    log.push(`all:${ids.length}`);
    return { status: 200, body: ids.map(row) };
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
      } catch {
        a = { status: 400, body: { error: 'bad_request' } };
      }
      const t = JSON.stringify(a.body);
      res.writeHead(a.status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(t)) }).end(t);
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    log,
    reads: () => reads,
    calls: () => calls,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}
