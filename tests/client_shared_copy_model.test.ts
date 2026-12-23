/**
 * PC-SHARED-COPY-MODEL (0.17.0) - a random model of two sessions that share this device's copy of the memories.
 *
 * Each session is a real client; the service is a stand-in in this process (one current version per id, a write at or
 * below an id's high-water number refused, an erasure keeps that number). Up to three operations run at once, six at
 * every fourth step - save, edit, erase, list, search, read by id - beside saves, edits and erasures made on another
 * device, and a seeded scheduler decides which request is answered next, so an answer may be overtaken by anything.
 * Every change a session makes to a file goes through here (`node:fs` is patched for this file alone), so one of them
 * can fail, or the session be killed before it or half way through a write: a killed session changes no file and sends
 * nothing from then on, its locks name a process that is gone, and a new session starts on the files it left. With the
 * erasure feed on and off, and once more for sessions that each keep a copy in their own memory alone.
 *
 * What must hold, checked at every request, every save and every answer:
 * - ERASED: an answer never holds a memory that was erased before its request, and a save never puts back one that a
 *   session here has erased, or that the file no longer held. (With the feed off, one read before the erasure and
 *   answered after it may return until the next listing: that alone is allowed, and counted.)
 * - OLDER: an answer never holds a version older than the one current when it was asked for, and a save never puts an
 *   older version where the file has held a newer one.
 * - WHOLE: a search answers every memory that was there all the while, and the pages of a list name it once.
 * - KEPT: a save never drops a current version that the file held. (The erasure wins until the service lists a version
 *   again: one written while this session was erasing the memory or finding it gone, or one the feed's erasure may be of.)
 * - ONCE: a search never asks for a version that this device's file held when it began, and with nothing failing no
 *   version is read by two searches on this device (of one session, for a copy in memory), those that ran while it was
 *   being saved aside.
 *
 * COPY_MODEL_SEQS, COPY_MODEL_LEN and COPY_MODEL_SEED scale it, and COPY_MODEL_ONE runs one sequence by the seed a failure
 * names. Runner: npx tsx --test tests/client_shared_copy_model.test.ts
 */
import { after, describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { deriveIdentity, encodeEnvelope, sealCell, utf8 } from '@saihm/client-pro';
import { SaihmEndpointError, SaihmProClient } from '../src/client.js';
import { openIndependently } from './recall_copy_view.js';

const ROOT = mkdtempSync(join(tmpdir(), 'saihm-shared-copy-'));
const MASTER = new Uint8Array(32).fill(57);
const KEYS = deriveIdentity(Uint8Array.from(MASTER));
const SEQS = Number(process.env.COPY_MODEL_SEQS ?? 20);
const LEN = Number(process.env.COPY_MODEL_LEN ?? 14);
const SEED = Number(process.env.COPY_MODEL_SEED ?? 1);
/** A process id that is gone: a child that has exited. */
const GONE_PID = spawnSync(process.execPath, ['-e', '']).pid;

/** mulberry32: the sequence of a seed is the same on every machine. */
function random(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

// ── the sessions, and what they do to files ─────────────────────────────────────────────────────────────────────────
interface Session {
  readonly name: string;
  client: SaihmProClient;
  dead: boolean;
  readonly death: Promise<'killed'>;
  die: () => void;
  /** File changes until this one fails or this session is killed; undefined: neither. */
  left: number | undefined;
  then: 'fail' | 'kill';
  /** Whether one failed since the operations now running began. */
  failed: boolean;
  /** By id, the newest number there was when this session found it gone: gone for it until it lists again (see KEPT). */
  readonly gone: Map<string, bigint>;
  /** What the answer it is given now held: allowed back into the file by its save (see ERASED). */
  brought: Set<string>;
  /** Its lock files, by path. */
  readonly locks: Map<string, string>;
}
/** The operation that runs, and what the copy file held when it asked for a listing. */
interface Running { readonly s: Session; atList?: ReadonlyMap<string, OnFile> }
const running = new AsyncLocalStorage<Running>();
let world: World | undefined;
const real = { ...fs };
class Killed extends Error {}

/** Node writes a whole file with the functions patched here: those calls are not changes of their own. */
let inside = false;
const whole = <T>(make: () => T): T => {
  const was = inside;
  inside = true;
  try {
    return make();
  } finally {
    inside = was;
  }
};
/**
 * One file change of the running session: made, failed (a full disk), or never made because the session is dead. `half`
 * makes a part of it first; one that returns a count is a write that says so, and the next change is the one refused.
 */
function change<T>(path: string, make: () => T, half?: () => T | void, fails = true): T {
  const s = running.getStore()?.s;
  if (inside || s === undefined || world === undefined || !path.startsWith(world.dir)) return make();
  if (s.dead) throw new Killed('killed');
  if (s.left !== undefined && (fails || s.then === 'kill') && --s.left < 0) {
    s.left = undefined;
    const part = half !== undefined && world.pick(2) === 0 ? whole(half) : undefined;
    if (part !== undefined) {
      s.left = 0;
      return part;
    }
    if (s.then === 'kill') {
      s.die();
      throw new Killed('killed');
    }
    s.failed = true;
    throw Object.assign(new Error(`ENOSPC: no space left on device, '${path}'`), { code: 'ENOSPC' });
  }
  return whole(make);
}
type Fs = Record<string, (...a: never[]) => unknown>;
const isLock = (path: string): boolean => /\.(lock|load)$/.test(path);
const patched: Record<string, unknown> = {
  writeFileSync: (path: string, data: string, o: { flag?: string }) =>
    change(
      String(path),
      () => {
        real.writeFileSync(path, data, o);
        if (isLock(String(path))) running.getStore()?.s.locks.set(String(path), data);
      },
      isLock(String(path)) ? undefined : () => real.writeFileSync(path, data.slice(0, data.length >> 1), o),
    ),
  renameSync: (from: string, to: string) =>
    change(String(to), () => {
      const saves = world !== undefined && to === world.copy;
      const before = saves ? world!.onFile() : undefined;
      real.renameSync(from, to);
      if (before !== undefined) world!.saved(before);
    }),
  unlinkSync: (path: string) => change(String(path), () => real.unlinkSync(path), undefined, false),
  mkdirSync: (path: string, o: object) => (existsSync(path) ? real.mkdirSync(path, o) : change(String(path), () => real.mkdirSync(path, o))),
  utimesSync: (path: string, a: Date, m: Date) => change(String(path), () => real.utimesSync(path, a, m)),
  writeSync: (fd: number, b: Buffer, off: number, len: number) => {
    // One line is one call: a kill comes before it or after it.
    const cut = running.getStore()?.s.then === 'fail' && len > 1 ? (): number => real.writeSync(fd, b, off, len >> 1) : undefined;
    return change(world?.dir ?? '', () => real.writeSync(fd, b, off, len), cut);
  },
  ftruncateSync: (fd: number, len: number) => change(world?.dir ?? '', () => real.ftruncateSync(fd, len)),
};
const clock = Date.now;
let last = 0;
Date.now = () => (last = Math.max(last + 1, clock())); // two sessions are two processes: they never name a file alike
const wait = globalThis.setTimeout;
// A session that waits for the one that loads looks again at once.
globalThis.setTimeout = ((fn: () => void, ms?: number) => wait(fn, running.getStore() === undefined ? ms : Math.min(ms ?? 0, 1))) as typeof setTimeout;
Object.assign(fs as unknown as Fs, patched);
syncBuiltinESMExports();
after(() => {
  for (const name of Object.keys(patched)) (fs as unknown as Fs)[name] = (real as unknown as Fs)[name]!;
  syncBuiltinESMExports();
  globalThis.setTimeout = wait;
  Date.now = clock;
  rmSync(ROOT, { recursive: true, force: true });
});

// ── the service, the device's files and the rules ───────────────────────────────────────────────────────────────────
interface Version { readonly seq: bigint; readonly commitment: string; readonly wire: unknown }
interface OnFile { readonly seq: bigint; readonly commitment: string; readonly after: string | undefined }
/** What was there when a request was made: every memory's current version. */
type Then = ReadonlyMap<string, Version>;

class World {
  readonly dir: string;
  readonly copy: string;
  readonly pick: (n: number) => number;
  readonly live = new Map<string, Version>();
  readonly number = new Map<string, bigint>();
  readonly texts = new Map<string, string>();
  /** The number an id was last erased at by a session here, at the service, and once that session has said so. */
  readonly erasedAt = new Map<string, bigint>();
  readonly erasedHere = new Map<string, bigint>();
  /** Saved, and erased by a session here, since the operations now running began. */
  since = new Set<string>();
  /** Erased by a session here, or written again after an erasure, since then: in doubt until the next answer. */
  erasing = new Set<string>();
  /** The highest number of each id the file has held. */
  readonly highest = new Map<string, bigint>();
  readonly readBySearch = new Map<string, number>();
  readonly waiting: Array<() => void> = [];
  readonly bad: string[] = [];
  readonly sessions: Session[] = [];
  readonly trail: string[] = [];
  returned = 0;
  killed = 0;
  private made = 0;

  constructor(seed: number, readonly feed: boolean, readonly inFile: boolean) {
    this.pick = random(seed);
    this.dir = mkdtempSync(join(ROOT, `w${seed}-`));
    this.copy = join(this.dir, 'copy.json');
    world = this;
    process.env.SAIHM_ERASURE_FEED_DIR = join(this.dir, 'feed');
    process.env.SAIHM_ERASURE_FEED = feed ? '1' : '0';
    process.env.SAIHM_HOME = join(this.dir, 'home');
    process.env.SAIHM_RECALL_CACHE = '0';
    this.start(0);
    this.start(1);
    for (let i = this.pick(5); i > 0; i--) this.savedElsewhere(`e${++this.made}`); // there before either session asks
  }

  start(at: number): void {
    let die!: () => void;
    const death = new Promise<'killed'>((r) => (die = () => r('killed')));
    const s: Session = {
      name: `S${++this.made}`,
      client: undefined as unknown as SaihmProClient,
      dead: false,
      death,
      die: () => {
        s.dead = true;
        this.killed++;
        // Its process is gone: the locks it leaves name one that no longer runs.
        for (const [path, token] of s.locks) {
          if (existsSync(path) && readFileSync(path, 'utf8') === token) real.writeFileSync(path, token.replace(/^\d+/, String(GONE_PID)));
        }
        die();
      },
      left: undefined,
      then: 'fail',
      failed: false,
      gone: new Map(),
      brought: new Set(),
      locks: new Map(),
    };
    running.run({ s }, () => {
      s.client = new SaihmProClient('http://127.0.0.1:9/mcp', 'Bearer test', Uint8Array.from(MASTER), {
        tier: 'PRO',
        ...(this.inFile ? { recallCachePath: this.copy } : { sessionRecallCopy: true }),
        seqStatePath: join(this.dir, 'seq.json'),
      });
    });
    (s.client as unknown as { call: unknown }).call = (method: string, params: Record<string, unknown>) => this.call(s, method, params);
    this.sessions[at] = s;
  }

  /** Until the scheduler lets it go on. */
  private turn(): Promise<void> {
    return new Promise((r) => this.waiting.push(r));
  }

  private async call(s: Session, method: string, params: Record<string, unknown>): Promise<unknown> {
    if (s.dead) return new Promise(() => {});
    const op = running.getStore()!;
    if (params.listOnly === true && params.after === undefined) op.atList = this.onFile();
    if (Array.isArray(params.knownCellIds)) this.asked(s, op.atList ?? this.onFile(), new Set(params.knownCellIds as string[]));
    await this.turn();
    const answer = this.answer(method, params, this.inFile ? '' : `${s.name} `);
    await this.turn();
    if (s.dead) return new Promise(() => {});
    if (answer instanceof Error) throw answer;
    const rows = (answer as { added?: Array<{ wire: { publicMeta: { commitmentHash: string } } }>; wire?: { publicMeta: { commitmentHash: string } } }) ?? {};
    s.brought = new Set([...(rows.added ?? []), ...(rows.wire ? [{ wire: rows.wire }] : [])].map((r) => r.wire.publicMeta.commitmentHash.toLowerCase()));
    return answer;
  }

  private answer(method: string, p: Record<string, unknown>, whose = ''): unknown {
    if (method === 'saihm_remember') {
      const w = p.wire as { cellId: string; seq: string; ciphertext: string };
      const commitment = createHash('sha256').update(Buffer.from(w.ciphertext, 'hex')).digest('hex');
      const seq = BigInt(w.seq);
      if (seq <= (this.number.get(w.cellId) ?? 0n)) return new SaihmEndpointError(409, 'BLIND_STALE_SEQ', '409 Conflict (BLIND_STALE_SEQ)');
      if (this.number.has(w.cellId) && !this.live.has(w.cellId)) this.erasing.add(w.cellId);
      this.number.set(w.cellId, seq);
      this.live.set(w.cellId, { seq, commitment, wire: w });
      this.since.add(`${w.cellId}@${seq}`);
      return { cellId: w.cellId, shardId: 's', seq: w.seq, commitmentHash: commitment };
    }
    if (method === 'saihm_forget') {
      const id = p.id as string;
      const was = this.live.get(id);
      this.live.delete(id);
      this.erasing.add(id);
      this.erasedAt.set(id, this.number.get(id) ?? 0n);
      return { cellId: id, shardId: 's', complete: was !== undefined, destructionAnchor: 'anchor-1', sharesPurged: 0, steps: [], epoch: '1' };
    }
    if (method !== 'saihm_recall') return new SaihmEndpointError(400, 'unknown_method', method);
    const ids = [...this.live.keys()].sort();
    if (p.listOnly === true) {
      const rest = ids.filter((id) => typeof p.after !== 'string' || id > p.after);
      const page = rest.slice(0, 3);
      return {
        mode: 'list',
        cells: page.map((id) => ({ cellId: id, seq: String(this.live.get(id)!.seq), commitment: this.live.get(id)!.commitment })),
        next: page.length < rest.length ? page[page.length - 1] : null,
      };
    }
    if (typeof p.cellId === 'string') {
      const v = this.live.get(p.cellId);
      return v === undefined ? { found: false } : { found: true, wire: v.wire };
    }
    const known = new Set(p.knownCellIds as string[]);
    const added = ids.filter((id) => !known.has(id));
    for (const id of added) {
      const key = `${id}@${this.live.get(id)!.seq}`;
      if (!this.since.has(key)) this.readBySearch.set(whose + key, (this.readBySearch.get(whose + key) ?? 0) + 1);
    }
    return { mode: 'delta', added: added.map((id) => ({ cellId: id, found: true, wire: this.live.get(id)!.wire })), liveCellIds: ids };
  }

  /** What the copy file holds and opens under this key. */
  onFile(): Map<string, OnFile> {
    if (!existsSync(this.copy)) return new Map();
    const file = JSON.parse(readFileSync(this.copy, 'utf8')) as Record<string, { seq: string; commitmentHash: string; afterErasure?: string }>;
    const open = openIndependently(this.copy, MASTER);
    return new Map(Object.entries(file).filter(([id]) => open.has(id)).map(([id, e]) => [id, { seq: BigInt(e.seq), commitment: e.commitmentHash, after: e.afterErasure }]));
  }
  /** The digest of the newest line of the erasure feed that names `id`, as an entry of the copy written after it carries it. */
  private lineOn(id: string): string | undefined {
    const feed = join(this.dir, 'feed');
    if (!this.feed || !existsSync(feed)) return undefined;
    const files = (real.readdirSync(feed, { recursive: true }) as string[]).filter((f) => f.endsWith('erasures.ndjson'));
    const lines = files.flatMap((f) => readFileSync(join(feed, f), 'utf8').split('\n')).filter((l) => l.includes(`"cellId":"${id}"`));
    return lines.length === 0 ? undefined : createHash('sha256').update(lines.at(-1)!).digest('base64');
  }

  /** ONCE: a search is sent; `held` is what the file held when it asked for its listing. */
  private asked(s: Session, held: ReadonlyMap<string, OnFile>, known: ReadonlySet<string>): void {
    for (const [id, e] of held) {
      if (e.seq <= (s.gone.get(id) ?? -1n)) continue; // see KEPT: this session may have taken it out since
      if (this.live.get(id)?.commitment === e.commitment && !known.has(id)) this.bad.push(`ONCE ${s.name} asks for ${id}@${e.seq}, which the file holds`);
    }
  }

  /** ERASED, OLDER and KEPT: a save is on the file, which held `before`. */
  saved(before: ReadonlyMap<string, OnFile>): void {
    const { s } = running.getStore()!;
    const now = this.onFile();
    for (const [id, e] of now) {
      const back = !before.has(id) && this.highest.has(id) && !this.live.has(id);
      if (this.feed && e.seq <= (this.erasedHere.get(id) ?? -1n)) this.bad.push(`ERASED ${s.name} left ${id}@${e.seq} in the file it saved`);
      else if (back && !s.brought.has(e.commitment)) this.bad.push(`ERASED ${s.name} put ${id}@${e.seq} back, which it had not just read`);
      else if (back) this.returned++;
      if (e.seq < (this.highest.get(id) ?? 0n)) this.bad.push(`OLDER ${s.name} put ${id}@${e.seq} where the file has held @${this.highest.get(id)}`);
      else this.highest.set(id, e.seq);
    }
    for (const [id, e] of before) {
      if (this.live.get(id)?.commitment !== e.commitment || now.get(id)?.commitment === e.commitment) continue;
      const line = this.lineOn(id);
      if (this.erasing.has(id) || e.seq <= (s.gone.get(id) ?? -1n) || (line !== undefined && line !== e.after)) continue;
      this.bad.push(`KEPT ${s.name} dropped ${id}@${e.seq}, which is current`);
    }
  }
  /** ERASED, OLDER and the text of what an answer holds; `then` is what was there when it was asked for. */
  private checked(s: Session, what: string, then: Then, cells: ReadonlyArray<{ cellId: string; seq: string; text?: string }>): void {
    for (const c of cells) {
      const at = then.get(c.cellId);
      const now = this.number.get(c.cellId) ?? 0n;
      const seq = BigInt(c.seq);
      if (at === undefined && !this.since.has(`${c.cellId}@${seq}`)) this.bad.push(`ERASED ${what} of ${s.name} answers ${c.cellId}@${seq}`);
      if (at !== undefined && seq < at.seq) this.bad.push(`OLDER ${what} of ${s.name} answers ${c.cellId}@${seq}, and @${at.seq} was there`);
      if (seq > now) this.bad.push(`${what} of ${s.name} answers ${c.cellId}@${seq}, which nobody saved`);
      if (c.text !== undefined && this.texts.get(`${c.cellId}@${seq}`) !== undefined && this.texts.get(`${c.cellId}@${seq}`) !== c.text) {
        this.bad.push(`${what} of ${s.name} answers another text for ${c.cellId}@${seq}`);
      }
    }
  }
  private whole(s: Session, what: string, then: Then, named: ReadonlySet<string>): void {
    for (const [id] of then) if (this.live.has(id) && !named.has(id) && !this.erasing.has(id)) this.bad.push(`WHOLE ${what} of ${s.name} leaves out ${id}`);
  }

  private async one(s: Session, op: string): Promise<void> {
    const then: Then = new Map(this.live);
    const ids = [...this.number.keys()];
    const id = ids[this.pick(ids.length || 1)] ?? 'm0';
    const text = `${'x'.repeat(this.pick(3))}${op} ${++this.made}`;
    const c = s.client;
    const store = async (at: string, o: { baseSeq?: string }): Promise<void> => {
      const r = await c.remember(text, { cellId: at, ...o });
      this.texts.set(`${at}@${r.seq}`, text);
    };
    const gone = (x: string): unknown => s.gone.set(x, this.number.get(x) ?? 0n);
    const listed = (before: ReadonlyMap<string, bigint>, named: ReadonlySet<string>): void => {
      for (const [x, n] of before) if (s.gone.get(x) === n) s.gone.delete(x);
      for (const [x] of this.number) if (!named.has(x)) gone(x);
    };
    const before = new Map(s.gone);
    if (op === 'save') return store(`m${this.made}`, {});
    if (op === 'edit') {
      const read = await c.recallOne(id);
      if (read === null) gone(id);
      else await store(id, { baseSeq: read.seq });
      return;
    }
    if (op === 'erase') {
      const r = await c.forget(id);
      gone(id);
      if (r.feedResidual === undefined) this.erasedHere.set(id, this.erasedAt.get(id)!);
      return;
    }
    if (op === 'one') {
      const read = await c.recallOne(id);
      if (read === null) gone(id);
      else this.checked(s, 'a read by id', then, [{ cellId: id, seq: read.seq, text: read.plaintext }]);
      return this.whole(s, 'a read by id', new Map([...then].filter(([x]) => x === id)), new Set(read === null ? [] : [id]));
    }
    if (op === 'search') {
      const { cells } = await c.recallWithShared();
      this.checked(s, 'a search', then, cells.map((x) => ({ cellId: x.cellId, seq: x.seq, text: x.plaintext })));
      const answered = new Set(cells.map((x) => x.cellId));
      listed(before, answered);
      return this.whole(s, 'a search', then, answered);
    }
    const named = new Set<string>();
    for (let after: string | null | undefined; after !== null; ) {
      const there: Then = new Map(this.live);
      const l = await c.firstLines(after);
      assert.equal(l.kind, 'list');
      if (l.kind !== 'list') return;
      this.checked(s, 'a list', there, l.rows.filter((r) => r.copy === undefined).map((r) => ({ cellId: r.cellId, seq: r.seq!, text: r.firstLine! })));
      for (const { cellId } of l.rows) {
        if (named.has(cellId)) this.bad.push(`WHOLE a list of ${s.name} names ${cellId} twice`);
        named.add(cellId);
      }
      after = l.next;
    }
    listed(before, named);
    this.whole(s, 'a list', then, named);
  }

  /** Another device: a few saves, an edit, an erasure, or an erased id written again, at the service alone. */
  private elsewhere(): string {
    const [live, numbers] = [[...this.live.keys()], [...this.number.keys()]];
    const what = this.pick(6);
    if (live.length > 0 && what < 2) {
      const id = live[this.pick(live.length)]!;
      this.live.delete(id);
      return `elsewhere erases ${id}`;
    }
    if (numbers.length > 0 && what < 4) return this.savedElsewhere(numbers[this.pick(numbers.length)]!);
    return Array.from({ length: 1 + this.pick(3) }, () => this.savedElsewhere(`e${++this.made}`)).join(', ');
  }
  private savedElsewhere(cellId: string): string {
    const seq = (this.number.get(cellId) ?? 0n) + 1n;
    const text = `elsewhere ${++this.made}`;
    const { kek, mldsaSecretKey, mldsaPubKey, agentIdHash } = KEYS;
    this.answer('saihm_remember', { wire: encodeEnvelope(sealCell({ plaintext: utf8(text), kek, mldsaSecretKey, mldsaPubKey, agentIdHash, cellId, seq, tier: 'PRO' })) });
    this.texts.set(`${cellId}@${seq}`, text);
    return `elsewhere saves ${cellId}@${seq}`;
  }

  async step(ops: readonly string[]): Promise<void> {
    this.trail.push(ops.join(' | '));
    this.since = new Set();
    this.erasing = new Set();
    for (const s of this.sessions) s.failed = false;
    let open = 0;
    const errors: unknown[] = [];
    for (const op of ops) {
      if (op === 'elsewhere') {
        this.trail.push(`  ${this.elsewhere()}`);
        continue;
      }
      const s = this.sessions[this.pick(2)]!;
      this.trail.push(`  ${s.name} ${op}${s.left !== undefined ? ` (${s.then} in ${s.left})` : ''}`);
      open++;
      void running
        .run({ s }, () => Promise.race([this.one(s, op).catch((e: unknown) => void errors.push([s, op, e])), s.death]))
        .finally(() => open--);
    }
    for (let idle = 0; open > 0; ) {
      await new Promise((r) => setImmediate(r));
      const next = this.waiting.length;
      if (next > 0) this.waiting.splice(this.pick(next), 1)[0]!();
      idle = next > 0 ? 0 : idle + 1;
      if (idle > 3) await new Promise((r) => setTimeout(r, 1)); // one waits for the session that loads
      assert.ok(idle < 6000, `an operation never ends: ${this.trail.slice(-8).join('\n')}`);
    }
    for (const [s, op, e] of errors as Array<[Session, string, unknown]>) {
      if (s.dead || /ENOSPC/.test(String((e as Error).message))) continue;
      if (e instanceof SaihmEndpointError && e.code === 'BLIND_STALE_SEQ') continue; // an edit overtaken by another
      // A save whose marks file could not be written has failed after it was stored: a read on its way then finds the older one.
      if (e instanceof SaihmEndpointError && e.code === 'stale_cell' && s.failed) continue;
      this.bad.push(`${op} of ${s.name} failed: ${String((e as Error).stack)}`);
    }
    for (const [at, s] of this.sessions.entries()) if (s.dead) this.start(at);
  }
}

const OPS = ['save', 'save', 'edit', 'erase', 'one', 'one', 'search', 'search', 'search', 'list', 'list', 'elsewhere', 'elsewhere'];

for (const [feed, inFile] of [[true, true], [false, true], [true, false], [false, false]] as const) {
  describe(`two sessions ${inFile ? "share this device's copy" : 'each keep a copy in memory alone'}, erasure feed ${feed ? 'on' : 'off'}`, () => {
    for (const faults of inFile ? [false, true] : [false]) {
      it(`${SEQS} random sequences${faults ? ', with file changes that fail and sessions killed between any two' : ''}`, async () => {
        let [returned, killed, reads] = [0, 0, 0];
        for (let n = 0; n < SEQS; n++) {
          const seed = Number(process.env.COPY_MODEL_ONE ?? SEED * 1_000_003 + n * 4 + (faults ? 1 : 0) + (feed ? 2 : 0));
          const w = new World(seed, feed, inFile);
          for (let step = 0; step < LEN && w.bad.length === 0; step++) {
            if (faults && w.pick(3) === 0) {
              const s = w.sessions[w.pick(2)]!;
              s.left = w.pick(12);
              s.then = w.pick(2) === 0 ? 'fail' : 'kill';
            }
            await w.step(Array.from({ length: 1 + w.pick(step % 4 === 3 ? 6 : 3) }, () => OPS[w.pick(OPS.length)]!));
          }
          if (!faults) for (const [v, times] of w.readBySearch) if (times > 1 && !w.erasedAt.has(v.slice(v.indexOf(' ') + 1, v.indexOf('@')))) w.bad.push(`ONCE ${v} was read by ${times} searches`);
          if (w.bad.length > 0) console.log(`seed ${seed}: ${w.bad.join('; ')}\n${w.trail.join('\n')}`);
          assert.deepEqual(w.bad, [], `seed ${seed}\n${w.trail.join('\n')}\nfiles: ${real.readdirSync(w.dir).map((f) => basename(f)).join(' ')} on ${hostname()}`);
          returned += w.returned;
          killed += w.killed;
          reads += w.readBySearch.size;
          world = undefined;
          rmSync(w.dir, { recursive: true, force: true });
        }
        // The model did what it says.
        if (SEQS >= 20) assert.ok(reads > 2 * SEQS && (!faults || killed > SEQS / 4), `${reads} versions read by searches, ${killed} sessions killed`);
        console.log(`feed ${feed ? 'on' : 'off'}, ${faults ? 'faults' : 'no faults'}: ${reads} versions read by searches, ${killed} sessions killed, ${returned} saves with a memory erased while it was read`);
      });
    }
  });
}
