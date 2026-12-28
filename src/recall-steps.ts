/**
 * Reading many memories in steps (0.18.0): what a step asks for, what its answer says, and when a search does not read.
 *
 * Until 0.17.0 a search asked for every memory this device lacked in one answer. Past about 1,300 memories that answer is
 * larger than this client accepts, or takes longer than a request may, so on a new device every search failed, and each try
 * was counted. Now the free list comes first, and then the memories by their ids, a step at a time: the endpoint fills an
 * answer up to a size, counts what it sends, and says why it stopped.
 *
 * This file decides and checks; it asks for nothing itself (see `SaihmProClient.runLoad`).
 */
import { randomBytes } from 'node:crypto';

/** The first step's size in bytes; the largest a step is asked to be; and the smallest one that failing steps come down to. */
export const FIRST_STEP_BYTES = 1024 * 1024;
export const MAX_STEP_BYTES = 8 * 1024 * 1024;
export const LEAST_STEP_BYTES = 64 * 1024;
/** A step that came whole within this time was quick, and the next one may hold twice as much. */
export const QUICK_STEP_MS = 5_000;
/** The most ids one step names. No memory takes less than about 10 KB of an answer, so this fills the largest step. */
export const MAX_STEP_IDS = 1_000;
/** Memories asked for at first where the endpoint knows no steps: eight of the longest ones fit in one answer. */
export const FIRST_STEP_COUNT = 8;

/** What the version listing says of reading in steps; absent from an endpoint that does not offer it. */
export interface StepsOffer {
  /** The most bytes the endpoint puts into one step. */
  readonly maxBytes: number;
  /** The plan the reads are counted on, as the endpoint names it. */
  readonly tier: string | undefined;
  /** How many reads are left on it: null for no limit, undefined where the endpoint does not say. */
  readonly left: bigint | null | undefined;
}

const DIGITS = /^[0-9]{1,20}$/;
/** An own field of a parsed answer, read once. */
const own = (o: object, k: string): unknown => (Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);
/** A count of reads left, as the endpoint states one: null for no limit; undefined for anything else it says. */
function leftOf(v: unknown): bigint | null | undefined {
  return v === null ? null : typeof v === 'string' && DIGITS.test(v) ? BigInt(v) : undefined;
}

/** The offer a version listing's page carries, or undefined: none, or one this client cannot use. */
export function stepsOfferOf(page: unknown): StepsOffer | undefined {
  if (typeof page !== 'object' || page === null) return undefined;
  const s = own(page, 'steps');
  if (typeof s !== 'object' || s === null || Array.isArray(s)) return undefined;
  const v = own(s, 'v');
  const maxBytes = own(s, 'maxBytes');
  const tier = own(s, 'tier');
  if (!Array.isArray(v) || !v.includes(1) || typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes < 1) return undefined;
  return { maxBytes, tier: typeof tier === 'string' ? tier : undefined, left: leftOf(own(s, 'left')) };
}

/** Why a step ended: nothing was left to look at, or its size, its time or the allowance ended it. */
export type StepEnd = 'end' | 'size' | 'time' | 'allowance';

/** One step's answer, checked: every id in it is one that was asked for, and none is named twice. */
export interface StepAnswer {
  /** The memories sent, as a recall's rows; each is opened and checked like one. */
  readonly rows: readonly unknown[];
  /** Asked for, and the endpoint holds nothing of them. */
  readonly gone: readonly string[];
  /** Asked for and held there, and it could not read them just now. */
  readonly unreadable: readonly string[];
  readonly stopped: StepEnd;
  readonly left: bigint | null | undefined;
}

/**
 * A step's answer, or null when it is a page of the version listing: that is how an endpoint answers which does not know
 * steps, or has them switched off. `malformed` is thrown for anything else that is not a step's answer: an id that was not
 * asked for, one named twice, or a field of another kind. Rows are matched to their ids where they are opened.
 */
export function stepAnswerFrom(r: unknown, asked: ReadonlySet<string>, malformed: (what: string) => Error): StepAnswer | null {
  if (typeof r !== 'object' || r === null || Array.isArray(r)) throw malformed('not an object');
  const mode = own(r, 'mode');
  if (mode === 'list') return null;
  if (mode !== 'step') throw malformed('not a step');
  const [rows, gone, unreadable, stopped] = [own(r, 'cells'), own(r, 'gone'), own(r, 'unreadable'), own(r, 'stopped')];
  if (!Array.isArray(rows) || !Array.isArray(gone) || !Array.isArray(unreadable)) throw malformed('no memories');
  if (stopped !== 'end' && stopped !== 'size' && stopped !== 'time' && stopped !== 'allowance') throw malformed('no reason');
  if (rows.length + gone.length + unreadable.length > asked.size) throw malformed('more than was asked for');
  const named = new Set<string>();
  for (const id of [...(gone as unknown[]), ...(unreadable as unknown[])]) {
    if (typeof id !== 'string' || !asked.has(id) || named.has(id)) throw malformed('an id not asked for, or named twice');
    named.add(id);
  }
  return { rows, gone: gone as string[], unreadable: unreadable as string[], stopped, left: leftOf(own(r, 'left')) };
}

/**
 * How large the next step is. Bytes for an endpoint that knows steps; a number of memories for one that does not, where an
 * answer too large for this client is counted all the same: there it starts small, and grows only while twice as much would
 * still have fitted.
 */
export class StepSize {
  private bytes: number;
  private count = FIRST_STEP_COUNT;

  constructor(private readonly most: number = MAX_STEP_BYTES) {
    this.bytes = Math.min(FIRST_STEP_BYTES, this.cap());
  }

  private cap(): number {
    return Math.min(MAX_STEP_BYTES, this.most);
  }

  get maxBytes(): number {
    return this.bytes;
  }

  get memories(): number {
    return this.count;
  }

  /** The step came whole, `size` bytes in `ms`. */
  came(ms: number, size: number): void {
    if (ms > QUICK_STEP_MS) return;
    this.bytes = Math.min(this.cap(), this.bytes * 2);
    if (size * 2 <= MAX_STEP_BYTES) this.count = Math.min(MAX_STEP_IDS, this.count * 2);
  }

  /** The step did not come whole. False when it cannot be made smaller. */
  failed(): boolean {
    const [bytes, count] = [this.bytes, this.count];
    this.bytes = Math.max(Math.min(LEAST_STEP_BYTES, this.cap()), Math.floor(bytes / 2));
    this.count = Math.max(1, Math.floor(count / 2));
    return this.bytes < bytes || this.count < count;
  }
}

/**
 * The number a load gives its steps: an endpoint counts no version twice for one number within an hour, so a step whose
 * answer was lost, asked for again, whole or in smaller parts, costs nothing more.
 */
export const stepNumber = (): string => randomBytes(16).toString('hex');

/** Why a search does not read what this device lacks: more than is left, more than a third of it, or many on a free plan. */
export type TooManyReads = 'more-than-left' | 'a-third' | 'free';
/** The most memories a search reads by itself on a free plan, whose allowance does not come back each month. */
export const FREE_SEARCH_READS = 300;

/**
 * Whether reading `missing` memories is more than a search may decide by itself. Undefined when it may, and wherever the
 * endpoint does not say what is left: there a search reads, as it always did.
 */
export function tooManyReads(missing: number, offer: StepsOffer | undefined): TooManyReads | undefined {
  if (offer === undefined || offer.left === undefined || offer.left === null) return undefined;
  const n = BigInt(missing);
  if (n > offer.left) return 'more-than-left';
  if (n * 3n > offer.left) return 'a-third';
  return offer.tier === 'FREE' && missing > FREE_SEARCH_READS ? 'free' : undefined;
}

/** Why a load ended: every memory was looked at; the allowance, the storage or a failure stopped it; or nobody waits for it. */
export type LoadEnd = 'done' | 'allowance' | 'unreadable' | 'failed' | 'unwanted';

/** The longest wait a timer takes. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * One load under way: the memories still to be read, each with what its search knew of it (`V`), and the searches that wait
 * for them. One at a time in a process: a search that lacks something while a load runs adds it there and waits with the
 * others. The load goes on while a search waits for it, and after one has answered with what was here by then.
 */
export class Load<V> {
  readonly started = performance.now();
  /** Still to be read, in the order they are asked for. */
  readonly queue = new Map<string, V>();
  /** What was still to be read, in its own order, when that was first turned round (see {@link turn}). */
  order: readonly string[] | undefined;
  /** Asked for here, and not readable just now: not asked for again by this load. */
  readonly unreadable = new Set<string>();
  /** Sent, and refused by this client, with the error: an envelope that does not open, or an older one than was seen here. */
  readonly refused = new Map<string, unknown>();
  /** Steps taken since the last listing. */
  steps = 0;
  /** Everything is read, and the load has yet to ask for the listing once more (see `SaihmProClient.lastLook`). */
  looking = false;
  end: LoadEnd | undefined;
  failure: unknown;
  private waiting = 0;
  private goesOn = false;
  private stopped = false;
  private tell!: () => void;
  private told!: Promise<void>;

  constructor() {
    this.renew();
  }

  private renew(): void {
    this.told = new Promise<void>((r) => (this.tell = r));
  }

  /** Whether anybody still wants what it brings. */
  get wanted(): boolean {
    return !this.stopped && (this.waiting > 0 || this.goesOn);
  }

  /**
   * Read this one too: the newest word on it is `v`. Also one that this load could not read or take before, and after
   * {@link stop}: a later search asks for it, by its own list.
   */
  want(id: string, v: V): void {
    this.stopped = false;
    this.unreadable.delete(id);
    this.refused.delete(id);
    this.queue.set(id, v);
  }

  /** Read this one after all the others. */
  defer(id: string): void {
    const v = this.queue.get(id);
    if (v !== undefined && this.queue.delete(id)) this.queue.set(id, v);
  }

  /** Go on from the other end: after a step that brought nothing, so that memories that hang at one end hold up no others. */
  turn(): void {
    this.order ??= [...this.queue].map(([id]) => id);
    for (const [id, v] of [...this.queue].reverse()) {
      this.queue.delete(id);
      this.queue.set(id, v);
    }
  }

  /** Something came, or ended: every search that waits looks again. */
  progress(): void {
    const tell = this.tell;
    this.renew();
    tell();
  }

  finish(end: LoadEnd, failure?: unknown): void {
    this.end = end;
    this.failure = failure;
    this.progress();
  }

  /** End it before its next step, whoever waits: each answers with what is here. */
  stop(): void {
    this.stopped = true;
    this.goesOn = false;
    this.progress();
  }

  /**
   * Wait until none of `ids` is left to read, the load has ended, or `until` (performance.now()) has passed; then the load
   * goes on without this caller if `goOn` says so. A caller that is cancelled leaves at once, with its signal's reason.
   */
  async settled(ids: readonly string[], until: number, goOn: () => boolean, signal?: AbortSignal): Promise<void> {
    this.waiting++;
    try {
      while (this.end === undefined && !this.stopped && (this.looking || ids.some((id) => this.queue.has(id)))) {
        signal?.throwIfAborted();
        const ms = until - performance.now();
        if (ms <= 0) {
          this.goesOn ||= goOn();
          return;
        }
        let timer: NodeJS.Timeout | undefined;
        let left: (() => void) | undefined;
        await new Promise<void>((r) => {
          void this.told.then(r);
          if (ms !== Infinity) timer = setTimeout(r, Math.min(ms, MAX_TIMER_MS));
          signal?.addEventListener('abort', (left = () => r()), { once: true });
        });
        clearTimeout(timer);
        if (left !== undefined) signal?.removeEventListener('abort', left);
      }
    } finally {
      this.waiting--;
    }
  }
}
