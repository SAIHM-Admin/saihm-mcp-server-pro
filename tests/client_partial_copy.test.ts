/**
 * What a session does not hold says nothing (0.17.0). A session starts with the free list, so what it holds of the copy on
 * this device may be any part of it for as long as it runs. What these tests hold: several sessions on one device read
 * each memory once between them, whatever each does; a save, a search or a read overtaken by anything loses nothing and
 * reads nothing twice; a memory erased by one session does not come back through another; an older version never replaces a
 * newer one; and the same for a copy kept in memory alone, which also has a bound.
 *
 * Sessions of one key against a local stand-in with the service's rules (tests/copy_endpoint_mock.ts). The same rules under
 * random orders, failures and kills: tests/client_shared_copy_model.test.ts.
 * Runner: npx tsx --test tests/client_partial_copy.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { SaihmEndpointError, SaihmProClient, type RecalledCell } from '../src/client.js';
import { emitErasureLineReporting } from '../src/erasure-feed.js';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';
import { openIndependently } from './recall_copy_view.js';

const MASTER = Buffer.alloc(32, 0x4d);
const root = mkdtempSync(join(tmpdir(), 'saihm-partial-copy-'));
process.env.SAIHM_HOME = join(root, 'home');
process.env.SAIHM_RECALL_CACHE = '0'; // silences the notice of a recall without a copy: a copy here is given by its path
after(() => rmSync(root, { recursive: true, force: true }));

/** This device's erasure feed: a new one, on, or off as with SAIHM_ERASURE_FEED=0. Read when a session starts. */
function feed(on: boolean): string {
  process.env.SAIHM_ERASURE_FEED = on ? '1' : '0';
  return (process.env.SAIHM_ERASURE_FEED_DIR = join(root, `feed-${randomBytes(4).toString('hex')}`));
}
const newPath = (): string => join(root, `copy-${randomBytes(4).toString('hex')}.json`);
/** A session on this device: its copy the file at `copy`, in memory alone, or none. */
const session = (ep: CopyEndpoint, copy: string | 'memory' | 'none'): SaihmProClient =>
  new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), {
    tier: 'PRO',
    ...(copy === 'memory' ? { sessionRecallCopy: true } : copy === 'none' ? {} : { recallCachePath: copy }),
  });
const saved = async (c: SaihmProClient, content: string, cellId?: string): Promise<string> =>
  (await c.remember(content, cellId === undefined ? {} : { cellId })).cellId;
/** `n` memories saved elsewhere, as `<word> 0`, `<word> 1`... */
async function elsewhere(ep: CopyEndpoint, n: number, word = 'elsewhere'): Promise<string[]> {
  const c = session(ep, 'none');
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await saved(c, `${word} ${i}`));
  return ids;
}
/** Another device erases a memory: this one's feed does not name it. */
async function erasedElsewhere(ep: CopyEndpoint, id: string): Promise<void> {
  const was = process.env.SAIHM_ERASURE_FEED;
  process.env.SAIHM_ERASURE_FEED = '0';
  await session(ep, 'none').forget(id);
  process.env.SAIHM_ERASURE_FEED = was;
}
/** Another device writes an erased memory again, past its number, under the same id. */
async function writtenAgain(ep: CopyEndpoint, id: string, seq: bigint, content: string): Promise<void> {
  const c = session(ep, 'none') as unknown as SaihmProClient & {
    shown: Map<string, bigint>;
    seq: { observe: (id: string, seq: bigint, commitment: string) => void };
  };
  c.shown.set(id, seq - 1n);
  c.seq.observe(id, seq - 1n, '0'.repeat(64));
  await saved(c, content, id);
}
const texts = (cells: readonly RecalledCell[]): Map<string, string> => new Map(cells.map((c) => [c.cellId, c.plaintext]));
/** What the copy file holds, by its format. */
const onFile = (copy: string): Map<string, string> => openIndependently(copy, MASTER);
/** What one call asked of the service, and the memories it read there (each counted). */
async function measured<T>(ep: CopyEndpoint, fn: () => Promise<T>): Promise<{ value: T; requests: string[]; reads: number }> {
  const [l, r] = [ep.log.length, ep.reads()];
  const value = await fn();
  return { value, requests: ep.log.slice(l), reads: ep.reads() - r };
}
/**
 * Run `during` once the next answer that brings memories is computed, before it is sent; or, for a search with nothing to
 * read, the answer that says what others share.
 */
function overtake(ep: CopyEndpoint, during: () => Promise<unknown>, hold: 'holdMany' | 'holdPointers' = 'holdMany'): void {
  ep[hold] = async () => {
    ep[hold] = undefined;
    await during();
  };
}
type Asks = { call: (method: string, params: Record<string, unknown>) => Promise<object> };
type Held = { recallCache: { cells: Map<string, RecalledCell>; maxChars: number } };
const copyOf = (c: SaihmProClient): Held['recallCache'] => (c as unknown as Held).recallCache;

/** Run `then` once, right after the client next does `what` to the file at `path`, or to one whose name begins so. */
function rightAfter(what: 'readFileSync' | 'writeFileSync', path: string, then: () => void): () => void {
  const real = fs[what] as (...a: unknown[]) => unknown;
  const undo = (): void => {
    Object.assign(fs, { [what]: real });
    syncBuiltinESMExports();
  };
  Object.assign(fs, {
    [what]: (...a: unknown[]) => {
      const out = real(...a);
      if (a[0] === path || (path.endsWith('.tmp') && String(a[0]).startsWith(path))) {
        undo();
        then();
      }
      return out;
    },
  });
  syncBuiltinESMExports();
  return undo;
}
/** What is at the copy's path while `during` runs: something that can neither be read nor written over. */
async function unusable(copy: string, during: () => Promise<unknown>): Promise<void> {
  renameSync(copy, `${copy}.aside`);
  mkdirSync(join(copy, 'in the way'), { recursive: true });
  try {
    await during();
  } finally {
    rmSync(copy, { recursive: true });
    renameSync(`${copy}.aside`, copy);
  }
}

/** The client's own `how` of the file at `path` fails while `during` runs, as on a disk that fails; it can be written. */
async function failing(how: 'openSync' | 'readFileSync', path: string, during: () => Promise<unknown>): Promise<void> {
  const real = fs[how] as (...a: unknown[]) => unknown;
  Object.assign(fs, {
    [how]: (...a: unknown[]) => {
      if (a[0] === path) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
      return real(...a);
    },
  });
  syncBuiltinESMExports();
  try {
    await during();
  } finally {
    Object.assign(fs, { [how]: real });
    syncBuiltinESMExports();
  }
}

describe('several sessions on one device', () => {
  const does: Array<[string, (c: SaihmProClient, ids: string[]) => Promise<unknown>, reads: number, left: number]> = [
    ['saves a memory', (c) => saved(c, 'its own'), 0, 51],
    ['reads one by its id', (c, ids) => c.recallOne(ids[7]!), 0, 50],
    ['searches', (c) => c.recall('elsewhere 7'), 0, 50],
    ['lists again', (c) => c.firstLines(), 0, 50],
    ['erases one it never held', (c, ids) => c.forget(ids[7]!), 0, 49],
    ['edits one after reading it', async (c, ids) => saved(c, `${(await c.recallOne(ids[7]!))!.plaintext}, edited`, ids[7]!), 0, 50],
  ];
  for (const on of [true, false]) {
    for (const [what, act, reads, left] of does) {
      it(`one that has only listed ${what}: what another read meanwhile stays, and no session reads it again (feed ${on ? 'on' : 'off'})`, async () => {
        const ep = await copyEndpoint();
        feed(on);
        try {
          const ids = await elsewhere(ep, 50);
          const copy = newPath();
          const A = session(ep, copy);
          await A.firstLines();
          const B = session(ep, copy);
          assert.equal((await measured(ep, () => B.recall())).reads, 50, 'setup: B reads them all');
          assert.equal((await measured(ep, () => act(A, ids))).reads, reads);
          assert.equal(onFile(copy).size, left);
          for (const [name, c] of [['a new session', session(ep, copy)], ['A', A], ['B', B]] as const) {
            const r = await measured(ep, () => c.recall());
            assert.deepEqual([r.reads, r.value.length], [0, left], name);
          }
          assert.equal(onFile(copy).size, left);
        } finally {
          await ep.close();
        }
      });
    }
  }

  it('three of them, each saving and reading in turn: each memory is read once on this device', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const ids = await elsewhere(ep, 30);
      const all = [session(ep, copy), session(ep, copy), session(ep, copy)] as const;
      for (const c of all) await c.firstLines();
      const start = ep.reads();
      await all[0].recall('elsewhere 1');
      for (let i = 0; i < 9; i++) await saved(all[i % 3]!, `saved here ${i}`);
      const more = await elsewhere(ep, 5, 'later');
      await all[1].recallOne(more[0]!); // not listed yet, and not on this device: read
      for (const c of all) await c.recall();
      for (const id of [...ids, ...more]) await all[2].recallOne(id);
      assert.equal(ep.reads() - start, 30 + 5, 'the 30, and the 5 saved later');
      assert.equal(onFile(copy).size, 30 + 9 + 5);
    } finally {
      await ep.close();
    }
  });

  it('two and three that search at once: one reads what is missing, and the others find it on this device', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      for (const n of [2, 3]) {
        const copy = newPath();
        const ids = [...(await session(ep, 'none').recall()).map((c) => c.cellId), ...(await elsewhere(ep, 20))];
        const r = await measured(ep, () => Promise.all(Array.from({ length: n }, () => session(ep, copy).recall())));
        assert.equal(r.reads, ids.length, `${n} sessions with nothing on this device`);
        assert.ok(r.value.every((cells) => cells.length === ids.length));
        await elsewhere(ep, 5);
        const again = await measured(ep, () => Promise.all(Array.from({ length: n }, () => session(ep, copy).recall())));
        assert.equal(again.reads, 5, `${n} sessions that lack 5`);
        assert.ok(!existsSync(`${copy}.load`), 'the lease is given up');
      }
    } finally {
      await ep.close();
    }
  });

  it('one that saved a memory while it looked at the list still loads alone', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const x = await saved(A, 'v1');
      await B.recall();
      const C = session(ep, 'none');
      await C.recallOne(x);
      await saved(C, 'v2', x);
      ep.holdList = async () => {
        ep.holdList = undefined;
        await saved(A, 'as many known here as there are listed, and one of those is missing');
      };
      let other!: Promise<RecalledCell[]>;
      overtake(ep, async () => {
        other = B.recall();
        await new Promise((r) => setTimeout(r, 60)); // it lists, and would have asked for the memory by now
      });
      const r = await measured(ep, async () => [await A.recall(), await other]);
      assert.deepEqual([r.reads, ...r.value.map((cells) => texts(cells).get(x))], [1, 'v2', 'v2']);
    } finally {
      await ep.close();
    }
  });

  it('one session asked for several searches at once reads each memory once', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      await elsewhere(ep, 20);
      for (const copy of [newPath(), 'memory'] as const) {
        const c = session(ep, copy);
        const r = await measured(ep, () => Promise.all([c.recall('elsewhere 1'), c.recall('elsewhere 2'), c.recall()]));
        assert.deepEqual([r.reads, r.value[2]!.length], [20, 20]);
      }
    } finally {
      await ep.close();
    }
  });

  it('one that finishes its load just before another takes its turn: the other looks at the file once more', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const ids = await elsewhere(ep, 20);
      const full = newPath();
      await session(ep, full).recall();
      const whole = readFileSync(full);
      for (const held of [0, 5]) {
        const copy = newPath();
        if (held > 0) writeFileSync(copy, JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(whole.toString()) as object).slice(0, held))));
        const c = session(ep, copy);
        const undo = rightAfter('writeFileSync', `${copy}.load`, () => writeFileSync(copy, whole));
        const r = await measured(ep, () => c.recall()).finally(undo);
        assert.deepEqual([r.reads, r.value.length], [0, ids.length], `${held} held before`);
      }
    } finally {
      await ep.close();
    }
  });

  it('a copy in a folder that is not there yet: two that search at once read each memory once', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      await elsewhere(ep, 10);
      const copy = join(root, `new-${randomBytes(4).toString('hex')}`, 'folder', 'copy.json');
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const r = await measured(ep, () => Promise.all([A.recall(), B.recall()]));
      assert.deepEqual([r.reads, ...r.value.map((cells) => cells.length)], [10, 10, 10]);
    } finally {
      await ep.close();
    }
  });

  it('one whose load took nearly as long as a request may keeps its turn while it saves what it read', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      await elsewhere(ep, 3);
      const copy = newPath();
      const A = session(ep, copy);
      const age = (): number => Date.now() - statSync(`${copy}.load`).mtimeMs;
      overtake(ep, async () => utimesSync(`${copy}.load`, new Date(), new Date(Date.now() - 29_000)));
      let atSave = -1;
      const undo = rightAfter('writeFileSync', `${copy}.tmp`, () => (atSave = age()));
      await A.recall().finally(undo);
      assert.ok(atSave >= 0 && atSave < 20_000, `taken over after 30 seconds untouched: ${atSave} ms`);
      assert.ok(!existsSync(`${copy}.load`));
    } finally {
      await ep.close();
    }
  });

  it('a save that lands while a session starts is taken in by it', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      await saved(A, 'one');
      const first = readFileSync(copy);
      await saved(A, 'two');
      const second = readFileSync(copy);
      writeFileSync(copy, first);
      const undo = rightAfter('readFileSync', copy, () => writeFileSync(copy, second));
      const B = session(ep, copy);
      undo();
      const r = await measured(ep, () => B.recall());
      assert.deepEqual([r.reads, r.value.length], [0, 2]);
    } finally {
      await ep.close();
    }
  });

  it('a session that died while it loaded holds nobody up, and one whose load failed passes it on', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      await elsewhere(ep, 10);
      const copy = newPath();
      const gone = spawnSync(process.execPath, ['-e', '']).pid;
      writeFileSync(`${copy}.load`, `${gone} ${Date.now()} 0011223344556677 ${hostname()}`);
      const t = Date.now();
      assert.equal((await session(ep, copy).recall()).length, 10);
      assert.ok(Date.now() - t < 5_000, 'it does not wait for a process that is gone');

      const other = newPath();
      const failing = session(ep, other);
      overtake(ep, async () => {
        throw new Error('the answer is lost'); // the stand-in answers 400
      });
      const [first, second] = await Promise.all([failing.recall().then(() => 'answered', () => 'failed'), session(ep, other).recall()]);
      assert.deepEqual([first, second.length], ['failed', 10]);
    } finally {
      await ep.close();
    }
  });

  it('one that never gives the lease up is waited for once, and not for long', async () => {
    const ep = await copyEndpoint();
    feed(true);
    const [wait, clock] = [globalThis.setTimeout, Date.now];
    try {
      const copy = newPath();
      const c = session(ep, copy);
      const hold = (): void => writeFileSync(`${copy}.load`, `${process.pid} ${clock()} 0011223344556677 ${hostname()}`);
      let [waits, waited] = [0, 0];
      let took = 0;
      const searched = async (n: number): Promise<number> => {
        await elsewhere(ep, 1);
        hold();
        [waits, waited] = [0, 0];
        // Its waits pass at once, and the clock moves on by them.
        globalThis.setTimeout = ((fn: () => void, ms = 0) => {
          if (ms !== 100) return wait(fn, ms);
          waits++;
          waited += ms;
          utimesSync(`${copy}.load`, new Date(Date.now()), new Date(Date.now())); // its holder keeps it fresh
          return wait(fn, 0);
        }) as typeof setTimeout;
        Date.now = () => clock() + waited;
        const from = Date.now();
        assert.equal((await c.recall()).length, n);
        took = Date.now() - from;
        [globalThis.setTimeout, Date.now] = [wait, clock];
        return waits;
      };
      const first = await searched(1);
      assert.ok(first <= 651 && took > 64_000 && took < 75_000, `longer than a step may take that is asked for a second time, looking each 100 ms (${first} looks, ${took} ms)`);
      assert.equal(await searched(2), 0);
      assert.ok(existsSync(`${copy}.load`), "the holder's lease is left alone");
    } finally {
      [globalThis.setTimeout, Date.now] = [wait, clock];
      await ep.close();
    }
  });

  it('one whose memories keep coming is waited for as long as they come, and no longer than until the last is here', async () => {
    const ep = await copyEndpoint();
    feed(true);
    const [wait, clock] = [globalThis.setTimeout, Date.now];
    try {
      const copy = newPath();
      const left = await elsewhere(ep, 4);
      const [c, loads] = [session(ep, copy), session(ep, copy)];
      writeFileSync(`${copy}.load`, `${process.pid} ${clock()} 0011223344556677 ${hostname()}`);
      let waited = 0;
      // Its waits pass at once, and the clock moves on by them. The session that loads brings one memory each 40 seconds.
      globalThis.setTimeout = ((fn: () => void, ms = 0) => {
        if (ms !== 100) return wait(fn, ms);
        waited += ms;
        utimesSync(`${copy}.load`, new Date(Date.now()), new Date(Date.now()));
        return wait(waited % 40_000 === 0 && left.length > 0 ? () => void loads.recallOne(left.pop()!).then(fn) : fn, 0);
      }) as typeof setTimeout;
      Date.now = () => clock() + waited;
      const r = await measured(ep, () => c.recall());
      assert.deepEqual([r.value.length, r.reads, r.requests.filter((x) => x.startsWith('step('))], [4, 4, []], 'the other session read them all');
      assert.equal(waited, 160_000);
    } finally {
      [globalThis.setTimeout, Date.now] = [wait, clock];
      await ep.close();
    }
  });

  it('a read by id after the list finds what another session has read or saved since', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [first] = await elsewhere(ep, 3);
      const A = session(ep, copy);
      await A.firstLines();
      const B = session(ep, copy);
      await B.recallOne(first!);
      const mine = await saved(B, 'saved by the other session');
      const r = await measured(ep, async () => [(await A.recallOne(first!))?.plaintext, (await A.recallOne(mine))?.plaintext]);
      assert.deepEqual([r.value, r.reads], [['elsewhere 0', 'saved by the other session'], 0]);
    } finally {
      await ep.close();
    }
  });

  it('an older version never replaces a newer one, in the file or in a session', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'v1');
      const old = readFileSync(copy, 'utf8');
      const B = session(ep, copy); // holds v1 for as long as it only saves
      await saved(A, 'v2', x);
      await saved(B, "B's own");
      assert.equal(onFile(copy).get(x), 'v2', "B's save keeps A's version");
      writeFileSync(copy, old); // an older client's save, of what it held
      await saved(A, "A's own");
      assert.equal(onFile(copy).get(x), 'v2', "A's save puts its version back over the older one");
      assert.equal(texts(await B.recall()).get(x), 'v2');
    } finally {
      await ep.close();
    }
  });

  it('a file of the same size and time as the one last read is told from it by how it ends', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'aaaa');
      const first = readFileSync(copy);
      utimesSync(copy, 1_700_000_000, 1_700_000_000);
      const B = session(ep, copy);
      await saved(A, 'bbbb', x);
      const second = readFileSync(copy);
      assert.equal(second.length, first.length, 'setup');
      writeFileSync(copy, first); // the same file for B: an inode is used again, and a clock is coarse
      utimesSync(copy, 1_700_000_000, 1_700_000_000);
      const C = session(ep, copy);
      const { ino } = statSync(copy);
      writeFileSync(copy, second);
      utimesSync(copy, 1_700_000_000, 1_700_000_000);
      assert.equal(statSync(copy).ino, ino, 'setup');
      for (const c of [B, C]) assert.equal((await measured(ep, () => c.recall())).reads, 0, 'it has seen the second');
    } finally {
      await ep.close();
    }
  });

  it('what another session took out of the file is not put back until the service lists it again', async () => {
    const ep = await copyEndpoint();
    feed(false); // without the feed, the file alone shows what another session did
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'erased by the other session');
      const y = await saved(A, 'lost to an older client');
      const B = session(ep, copy);
      await B.forget(x);
      const z = await saved(A, 'saved since');
      assert.deepEqual([...onFile(copy).keys()].sort(), [y, z].sort(), 'the erased text does not come back');
      writeFileSync(copy, '{}'); // an older client's save of a copy that held none of them
      const w = await saved(A, 'saved after that');
      assert.deepEqual([...onFile(copy).keys()], [w], 'why they are gone is not known');
      const { reads } = await measured(ep, () => A.firstLines());
      assert.equal(reads, 0);
      assert.deepEqual([...onFile(copy).keys()].sort(), [y, z, w].sort(), 'the list names them, so they are back');
      const whole = readFileSync(copy);
      writeFileSync(copy, '{}');
      await saved(A, 'saved while they are gone again');
      writeFileSync(copy, whole);
      const v = await saved(A, 'saved once another session has put them back');
      assert.deepEqual([...onFile(copy).keys()].sort(), [y, z, w, v].sort(), 'then this one keeps them there');
    } finally {
      await ep.close();
    }
  });

  it('a search on its way while another session erases a memory does not put it back', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      for (const looks of [false, true]) {
        const copy = newPath();
        const A = session(ep, copy);
        const x = await saved(A, 'to erase');
        const y = await saved(A, 'to keep');
        const B = session(ep, copy);
        await elsewhere(ep, 1); // so that the answer brings something, and A saves
        overtake(ep, async () => {
          await B.forget(x);
          if (looks) await saved(A, 'and A sees in the file that it is gone, before its answer comes');
        });
        await A.recall();
        assert.ok(!onFile(copy).has(x) && onFile(copy).has(y), `${looks}`);
        assert.ok(!texts(await A.recall()).has(x));
      }
    } finally {
      await ep.close();
    }
  });

  it('what could not be saved is not put into the file once another session has erased it', async () => {
    const ep = await copyEndpoint();
    feed(false);
    const dir = join(root, 'full');
    try {
      const [x, y] = await elsewhere(ep, 2);
      mkdirSync(dir);
      const copy = join(dir, 'copy.json');
      const A = session(ep, copy);
      rmSync(dir, { recursive: true });
      writeFileSync(dir, 'not a folder');
      assert.equal((await A.recall()).length, 2);
      rmSync(dir);
      mkdirSync(dir);
      await session(ep, copy).forget(x!);
      const mine = await saved(A, 'mine');
      assert.deepEqual([...onFile(copy).keys()], [mine], 'whether the others are still there is not known');
      assert.equal((await A.recall()).length, 2);
      assert.deepEqual([...onFile(copy).keys()].sort(), [mine, y!].sort());
    } finally {
      await ep.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an erased memory that an older client puts back into the file is taken out again', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'erased here');
      const before = readFileSync(copy);
      await A.forget(x);
      writeFileSync(copy, before);
      const y = await saved(A, 'mine');
      assert.deepEqual([...onFile(copy).keys()], [y]);
    } finally {
      await ep.close();
    }
  });

  it('a memory erased elsewhere leaves the file at the first list, read, edit or share that finds it gone, whichever session put it there', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const grant = (cellId: string): Parameters<SaihmProClient['share']>[0] =>
        ({ cellId, recipientRecord: {}, recipientPinnedAgentIdHashHex: 'zz' }) as unknown as Parameters<SaihmProClient['share']>[0];
      const finds: Array<[string, (c: SaihmProClient, id: string) => Promise<unknown>]> = [
        ['a list', (c) => c.firstLines()],
        ['a read by id', async (c, id) => assert.equal(await c.recallOne(id), null)],
        ['an edit', (c, id) => assert.rejects(c.remember('an edit', { cellId: id, baseSeq: '1' }))],
        ['a share', (c, id) => assert.rejects(c.share(grant(id)))],
      ];
      for (const [by, find] of finds) {
        const copy = newPath();
        const A = session(ep, copy);
        const [x, y] = [await saved(session(ep, copy), `erased elsewhere, ${by}`), await saved(session(ep, copy), `kept, ${by}`)];
        await erasedElsewhere(ep, x);
        await find(A, x);
        assert.deepEqual([onFile(copy).has(x), onFile(copy).has(y)], [false, true], by);
      }
    } finally {
      await ep.close();
    }
  });

  it('what another session reads while an answer is on its way stays: in the file, and on the list', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const [first] = await elsewhere(ep, 1);
      let later!: string;
      overtake(ep, async () => {
        [later] = (await elsewhere(ep, 1)) as [string];
        await B.recallOne(later);
        await saved(A, 'so that A takes the file in');
      });
      assert.ok(!texts(await A.recall()).has(later), 'setup: not in this answer');
      assert.ok(onFile(copy).has(later) && onFile(copy).has(first!));

      const readBeside = async (): Promise<string> => {
        const [id] = await elsewhere(ep, 1);
        ep.holdList = async () => {
          ep.holdList = undefined;
          await B.recallOne(id!);
        };
        return id!;
      };
      const third = await readBeside();
      const l = await A.firstLines();
      assert.deepEqual(l.kind === 'list' && [l.notLoaded, l.rows.find((r) => r.cellId === third)?.firstLine], [0, 'elsewhere 0']);
      const fourth = await readBeside();
      const r = await measured(ep, () => A.recall());
      assert.deepEqual([r.reads, texts(r.value).get(fourth)], [1, 'elsewhere 0'], "B's read alone: the search finds it on this device");
    } finally {
      await ep.close();
    }
  });

  it('a memory erased here and written again elsewhere: read by its id, or edited here, it is held from then on', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'v1');
      await A.forget(x);
      await writtenAgain(ep, x, 2n, 'v2, written again');
      const read = await measured(ep, () => A.recallOne(x));
      assert.deepEqual([read.reads, read.value?.plaintext], [1, 'v2, written again']);
      assert.equal((await measured(ep, () => A.recall())).reads, 0, 'the search does not read it again');
      await saved(A, 'v3, edited here', x);
      const r = await measured(ep, () => session(ep, copy).recall());
      assert.deepEqual([r.reads, texts(r.value).get(x)], [0, 'v3, edited here'], 'nor does the next session');
    } finally {
      await ep.close();
    }
  });

  it('a memory erased here and written again elsewhere: a session without the feed keeps the mark of one that reads it', async () => {
    const ep = await copyEndpoint();
    const dir = feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'v1');
      await A.forget(x);
      process.env.SAIHM_ERASURE_FEED = '0';
      const B = session(ep, copy);
      await writtenAgain(ep, x, 2n, 'v2, written again');
      await B.recallOne(x); // it cannot know that this version is newer than the erasure on the feed
      Object.assign(process.env, { SAIHM_ERASURE_FEED: '1', SAIHM_ERASURE_FEED_DIR: dir });
      assert.equal((await A.recall()).length, 1); // A can, and says so in the file
      await saved(B, "B's own");
      const r = await measured(ep, () => session(ep, copy).recall());
      assert.deepEqual([r.reads, r.value.length], [0, 2], 'a new session that reads the feed finds it there');
    } finally {
      await ep.close();
    }
  });

  it('an entry the file holds with the mark of an older erasure does not replace the mark of the newest one', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'v1');
      await A.forget(x);
      await writtenAgain(ep, x, 2n, 'v2, written again');
      await A.recall();
      const once = readFileSync(copy);
      emitErasureLineReporting({ cellId: x, agentIdHash: A.agentIdHash, at: '2026-12-22T00:00:00.000Z', complete: true, destructionAnchor: 'anchor-1', source: 'server-event' });
      await A.recall(); // listed after that line too
      writeFileSync(copy, once);
      await saved(A, 'another');
      assert.equal(onFile(copy).get(x), 'v2, written again');
    } finally {
      await ep.close();
    }
  });

  it('an erased memory put back into the file leaves it at the next list of a session that only knows of the erasure from the feed', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const [x, y] = [await saved(A, 'to erase'), await saved(A, 'to keep')];
      await B.recall();
      const before = readFileSync(copy);
      await A.forget(x);
      writeFileSync(copy, before);
      await B.firstLines();
      assert.deepEqual([...onFile(copy).keys()], [y]);
    } finally {
      await ep.close();
    }
  });

  it('a list asked for before an erasure here does not let the memory in again', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const [x, y] = [await saved(A, 'to erase'), await saved(A, 'to keep')];
      const before = readFileSync(copy);
      ep.holdList = async () => {
        ep.holdList = undefined;
        await A.forget(x);
        writeFileSync(copy, before); // as an older client's save leaves it
      };
      await A.firstLines();
      assert.deepEqual([[...onFile(copy).keys()], [...copyOf(A).cells.keys()]], [[y], [y]]);
    } finally {
      await ep.close();
    }
  });

  it('a memory erased here and written again elsewhere: the session that erased it keeps the version another one read', async () => {
    for (const on of [true, false]) {
      const ep = await copyEndpoint();
      feed(on);
      try {
        const copy = newPath();
        const A = session(ep, copy);
        const x = await saved(A, 'v1');
        await A.forget(x);
        await writtenAgain(ep, x, 2n, 'v2, written again');
        const B = session(ep, copy);
        assert.equal(texts(await B.recall()).get(x), 'v2, written again');
        assert.ok(JSON.stringify(await B.firstLines(), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).includes('v2, written again'), `listed by its line, though erased once (feed ${on})`);
        await saved(A, "A's own");
        assert.equal(onFile(copy).get(x), 'v2, written again', `feed ${on}`);
        const r = await measured(ep, () => A.recall());
        assert.deepEqual([r.reads, texts(r.value).get(x)], [0, 'v2, written again']);
      } finally {
        await ep.close();
      }
    }
  });
});

describe('an erasure and a new version of the same memory at once', () => {
  for (const on of [true, false]) {
    for (const look of ['search', 'list and read by id'] as const) {
      it(`written again before the session that erased it had its answer: once the service lists it, no session reads it a second time (${look}, feed ${on ? 'on' : 'off'})`, async () => {
        const ep = await copyEndpoint();
        feed(on);
        try {
          const copy = newPath();
          const [A, B] = [session(ep, copy), session(ep, copy)];
          const x = await saved(A, 'v1');
          await saved(A, 'another');
          await B.recall();
          const service = A as unknown as Asks;
          const call = service.call.bind(A);
          service.call = async (method, params) => {
            const r = await call(method, params);
            if (method === 'saihm_forget') {
              await writtenAgain(ep, x, 2n, 'v2, written again');
              await B.recallOne(x);
            }
            return r;
          };
          await A.forget(x);
          assert.ok(!onFile(copy).has(x), 'A cannot tell that this version is newer than the erasure, and takes it out');
          await B.recall();
          assert.equal(onFile(copy).get(x), 'v2, written again', 'B found it listed');
          const r = await measured(ep, async () => {
            if (look === 'search') return texts(await A.recall()).get(x);
            await A.firstLines();
            return (await A.recallOne(x))?.plaintext;
          });
          assert.deepEqual([r.reads, r.value], [0, 'v2, written again']);
        } finally {
          await ep.close();
        }
      });
    }
  }
});

describe('an erasure that this device hears of late', () => {
  it('while a search brings the memory, written again since: the next search answers it, and it is read no second time', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      await saved(A, 'another');
      const line = (id: string): unknown =>
        emitErasureLineReporting({ cellId: id, agentIdHash: A.agentIdHash, at: new Date().toISOString(), complete: true, destructionAnchor: 'anchor-1', source: 'server-event' });
      // Erased and written again elsewhere, before this device hears of the erasure; then the same line twice.
      for (const known of [false, true]) {
        const [x] = await elsewhere(ep, 1);
        await erasedElsewhere(ep, x!);
        await writtenAgain(ep, x!, 2n, 'written again');
        if (known) {
          line(x!);
          await A.recall();
        }
        await new Promise((r) => setTimeout(r, 5)); // another line than the one before it
        overtake(ep, async () => line(x!), known ? 'holdPointers' : 'holdMany'); // held here already, it is not asked for
        // The line may be of an erasure made during this search, so the search leaves the memory out.
        assert.equal(texts(await A.recall()).get(x!), undefined, `${known}`);
        assert.ok(!onFile(copy).has(x!), 'not written while the line may be of this version');
        const next = await measured(ep, () => A.recall());
        assert.deepEqual([next.reads, texts(next.value).get(x!), onFile(copy).get(x!)], [0, 'written again', 'written again']);
      }
    } finally {
      await ep.close();
    }
  });

  for (const by of ['a list', 'a search', 'neither'] as const) {
    it(`of a memory saved again since, with ${by} in between: ${by === 'neither' ? 'in doubt, so its text goes' : 'the service lists the version held here, so it stays'}`, async () => {
      const ep = await copyEndpoint();
      const dir = feed(true);
      try {
        const copy = newPath();
        const A = session(ep, copy);
        const x = await saved(A, 'current');
        // The event feed's report of an erasure made elsewhere before that version was saved.
        const line = { cellId: x, agentIdHash: A.agentIdHash, at: new Date().toISOString(), complete: false, source: 'server-event' };
        mkdirSync(join(dir, 'tenants', A.agentIdHash), { recursive: true });
        writeFileSync(join(dir, 'tenants', A.agentIdHash, 'erasures.ndjson'), `${JSON.stringify(line)}\n`);
        if (by === 'a list') await A.firstLines();
        if (by === 'a search') await A.recall();
        await saved(A, 'another');
        assert.equal(onFile(copy).get(x), by === 'neither' ? undefined : 'current');
      } finally {
        await ep.close();
      }
    });
  }
});

describe('a search overtaken by what this session does meanwhile', () => {
  for (const kind of ['an empty file', 'a file with some of them', 'memory alone'] as const) {
    const start = async (ep: CopyEndpoint): Promise<{ c: SaihmProClient; ids: string[]; missing: number; copy: string | undefined }> => {
      const copy = kind === 'memory alone' ? undefined : newPath();
      const first = kind === 'a file with some of them' ? await elsewhere(ep, 10, 'first') : [];
      if (first.length > 0) await session(ep, copy!).recall();
      const ids = [...first, ...(await elsewhere(ep, 20))];
      return { c: session(ep, copy ?? 'memory'), ids, missing: 20, copy };
    };

    it(`copy in ${kind}: a save, two reads by id, or a save at each try: each memory is read once and all are answered`, async () => {
      const ep = await copyEndpoint();
      feed(true);
      try {
        const { c, ids, missing } = await start(ep);
        let mine!: string;
        overtake(ep, async () => {
          mine = await saved(c, 'saved while it was read');
          assert.equal((await c.recallOne(ids[0]!))?.cellId, ids[0]);
          assert.equal((await c.recallOne(ids.at(-1)!))?.cellId, ids.at(-1));
        });
        const r = await measured(ep, () => c.recall());
        assert.deepEqual([...texts(r.value).keys()].sort(), [...ids, mine].sort());
        assert.equal(r.reads, missing + (kind === 'a file with some of them' ? 1 : 2), 'a read by id is a read of its own, unless the copy has the memory');
        const again = await measured(ep, () => c.recall());
        assert.deepEqual([again.reads, again.value.length], [0, ids.length + 1]);

        await elsewhere(ep, 5, 'later');
        ep.holdMany = async () => void (await saved(c, 'one more save'));
        const busy = await measured(ep, () => c.recall());
        ep.holdMany = undefined;
        assert.deepEqual([busy.reads, busy.value.length], [5, ids.length + 1 + 5 + 1], 'never refused, however often it is overtaken');
      } finally {
        await ep.close();
      }
    });

    it(`copy in ${kind}: an erasure: its text is neither answered nor kept, held here before or not`, async () => {
      for (const on of [true, false]) {
        const ep = await copyEndpoint();
        feed(on);
        try {
          const { c, ids, copy } = await start(ep);
          const [held, missing] = [ids[0]!, ids.at(-1)!];
          overtake(ep, async () => {
            await c.forget(held);
            await c.forget(missing);
          });
          const cells = texts(await c.recall());
          assert.deepEqual([cells.has(held), cells.has(missing), cells.size], [false, false, ids.length - 2], `feed ${on}`);
          assert.ok(!copyOf(c).cells.has(held) && !copyOf(c).cells.has(missing), 'not in the copy in memory');
          if (copy !== undefined) assert.ok(!onFile(copy).has(held) && !onFile(copy).has(missing), 'nor in the file');
          assert.equal((await c.recall()).length, ids.length - 2);
        } finally {
          await ep.close();
        }
      }
    });

    it(`copy in ${kind}: a read by id that found a newer version is answered at that version, and one that found it gone is not`, async () => {
      const ep = await copyEndpoint();
      feed(true);
      try {
        const { c, ids } = await start(ep);
        const [changed, gone] = [ids.at(-1)!, ids.at(-2)!];
        overtake(ep, async () => {
          const B = session(ep, 'none');
          await B.recallOne(changed);
          await saved(B, 'edited elsewhere', changed);
          await erasedElsewhere(ep, gone);
          await c.recallOne(changed);
          assert.equal(await c.recallOne(gone), null);
        });
        const cells = texts(await c.recall());
        assert.deepEqual([cells.get(changed), cells.has(gone), cells.size], ['edited elsewhere', false, ids.length - 1]);
      } finally {
        await ep.close();
      }
    });
  }

  it('saved while the search looked at the list, a memory is answered from here and not read', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      for (const copy of [newPath(), 'memory'] as const) {
        const A = session(ep, copy);
        const x = await saved(A, 'v1');
        let mine!: string;
        ep.holdList = async () => {
          ep.holdList = undefined;
          await saved(A, 'v2', x);
          mine = await saved(A, 'saved meanwhile');
        };
        const r = await measured(ep, () => A.recall());
        assert.deepEqual([r.reads, texts(r.value).get(x), texts(r.value).get(mine)], [0, 'v2', 'saved meanwhile']);
        for (const id of [x, mine]) await A.forget(id);
      }
    } finally {
      await ep.close();
    }
  });

  it('an edit whose memory was erased here before its answer came does not bring it back into the copy', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const [x, y] = [await saved(A, 'v1'), await saved(A, 'another')];
      ep.holdWrite = async () => {
        ep.holdWrite = undefined;
        await A.forget(x);
      };
      await saved(A, 'v2', x);
      assert.deepEqual([[...onFile(copy).keys()], [...copyOf(A).cells.keys()]], [[y], [y]]);
    } finally {
      await ep.close();
    }
  });

  it('a read by id overtaken by an edit here answers the version saved, and that one stays', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      for (const copy of [newPath(), 'memory'] as const) {
        const A = session(ep, copy);
        const x = await saved(A, 'v1');
        ep.holdOne = async () => {
          ep.holdOne = undefined;
          await saved(A, 'v2', x);
        };
        const read = await A.recallOne(x);
        assert.deepEqual([read?.plaintext, read?.seq], ['v2', '2']);
        assert.equal((await A.remember('v3', { cellId: x })).seq, '3', 'and it counts as shown');
        await A.forget(x);
      }
    } finally {
      await ep.close();
    }
  });

  it('a read by id overtaken by an edit of another session answers that version, and an older one is refused from then on', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const x = await saved(A, 'v1');
      await B.recall();
      const v1 = await (A as unknown as Asks).call('saihm_recall', { cellId: x });
      ep.holdOne = async () => {
        ep.holdOne = undefined;
        await saved(B, 'v2', x);
        await saved(A, "A's own"); // takes in what B saved
      };
      assert.equal((await A.recallOne(x))?.plaintext, 'v2');
      ep.oneFault = () => ({ status: 200, body: v1 });
      await assert.rejects(A.recallOne(x), (e: unknown) => e instanceof SaihmEndpointError && e.code === 'stale_cell');
    } finally {
      await ep.close();
    }
  });

  it('an answer on its way while this session edits a memory and another one erases it: no failure, and no text of it', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      for (const search of [true, false]) {
        const copy = newPath();
        const [A, B] = [session(ep, copy), session(ep, copy)];
        const x = await saved(A, 'v1');
        await B.recall();
        const v2 = session(ep, 'none');
        await v2.recallOne(x);
        await saved(v2, 'v2, saved elsewhere', x); // so the search asks for it
        const during = async (): Promise<void> => {
          [ep.holdOne, ep.holdMany] = [undefined, undefined];
          await A.recallOne(x);
          await saved(A, 'v3', x);
          await B.forget(x);
          await saved(A, "A's own"); // takes in what B did
        };
        ep[search ? 'holdMany' : 'holdOne'] = during;
        const text = search ? texts(await A.recall()).get(x) : (await A.recallOne(x))?.plaintext;
        assert.equal(text, undefined, search ? 'a search' : 'a read by id');
      }
    } finally {
      await ep.close();
    }
  });

  it('a search on its way while another session erases a memory it brings: no text of it in the answer or in the file, also of one written again before', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      for (const again of [false, true]) {
        const copy = newPath();
        const [A, B] = [session(ep, copy), session(ep, copy)];
        const [x, y] = await elsewhere(ep, 2);
        if (again) {
          await erasedElsewhere(ep, x!);
          await writtenAgain(ep, x!, 2n, 'written again');
        }
        overtake(ep, async () => assert.equal((await B.forget(x!)).complete, true));
        const got = texts(await A.recall());
        assert.deepEqual([got.has(x!), got.get(y!), onFile(copy).has(x!)], [false, 'elsewhere 1', false], `${again}`);
        assert.ok(!texts(await A.recall()).has(x!));
      }
    } finally {
      await ep.close();
    }
  });

  it('an erasure says so when the copy file is there, cannot be read just now, and may hold the memory', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const W = session(ep, copy);
      for (const before of ['nothing', 'a list', 'a search']) {
        const x = await saved(W, `to erase after ${before}`);
        await failing('readFileSync', copy, async () => {
          const A = session(ep, copy);
          if (before === 'a list') await A.firstLines();
          if (before === 'a search') await A.recall();
          const done = await A.forget(x);
          assert.deepEqual([done.complete, done.localCacheResidual?.includes(copy)], [true, true], before);
        });
        assert.ok(onFile(copy).has(x), 'setup: it is still there');
        await session(ep, copy).firstLines();
        assert.ok(!onFile(copy).has(x), 'and the next list takes it out');
      }
    } finally {
      await ep.close();
    }
  });

  it('an edit sent before its session was shown the memory is refused, though another call reads it meanwhile', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const A = session(ep, newPath());
      const [x] = await elsewhere(ep, 1);
      ep.holdOne = async () => {
        ep.holdOne = undefined;
        const other = session(ep, 'none');
        await other.recallOne(x!);
        await saved(other, 'v2, saved elsewhere', x!);
        assert.equal((await A.recallOne(x!))?.plaintext, 'v2, saved elsewhere');
      };
      await assert.rejects(A.remember('an edit', { cellId: x! }), { code: 'BLIND_STALE_SEQ' });
      assert.equal((await session(ep, 'none').recallOne(x!))?.plaintext, 'v2, saved elsewhere');
    } finally {
      await ep.close();
    }
  });

  it('a list on its way while another session erases a memory this one holds: its id, and no line of it', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const [A, B] = [session(ep, 'memory'), session(ep, newPath())];
      const [x, y] = [await saved(A, 'a secret line'), await saved(A, 'another line')];
      ep.holdList = async () => {
        ep.holdList = undefined;
        assert.equal((await B.forget(x)).complete, true);
      };
      const page = JSON.stringify(await A.firstLines(), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
      assert.deepEqual([page.includes('a secret line'), page.includes(x), page.includes('another line'), page.includes(y)], [false, true, true, true], page);
      assert.ok(!JSON.stringify(await A.firstLines(), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).includes(x), 'and the next one leaves it out');
    } finally {
      await ep.close();
    }
  });

  it('a list answered late does not count a memory as erased that was written again and read here since', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const A = session(ep, newPath());
      const [x] = await elsewhere(ep, 1);
      await A.recallOne(x!);
      await erasedElsewhere(ep, x!);
      ep.holdList = async () => {
        ep.holdList = undefined;
        await writtenAgain(ep, x!, 2n, 'written again');
        await A.recallOne(x!);
      };
      await A.firstLines();
      assert.equal(String((await A.remember('an edit of it', { cellId: x!, baseSeq: '2' })).seq), '3');
    } finally {
      await ep.close();
    }
  });

  it('whatever a read by id is made for, one on its way while another session erases the memory leaves no text of it in the file', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const grant = (cellId: string): Parameters<SaihmProClient['share']>[0] =>
        ({ cellId, recipientRecord: {}, recipientPinnedAgentIdHashHex: 'zz' }) as unknown as Parameters<SaihmProClient['share']>[0];
      const reads: Array<[string, (c: SaihmProClient, id: string) => Promise<unknown>]> = [
        ['to be answered', (c, id) => c.recallOne(id)],
        ['for a share', (c, id) => assert.rejects(c.share(grant(id)))],
        ['before an edit', (c, id) => assert.rejects(c.remember('an edit', { cellId: id, baseSeq: '2' }))],
        ['after a refused edit', (c, id) => assert.rejects(c.remember('an edit', { cellId: id }), { code: 'BLIND_STALE_SEQ' })],
      ];
      for (const [what, read] of reads) {
        const copy = newPath();
        const [A, B] = [session(ep, copy), session(ep, copy)];
        const mine = await saved(A, 'mine');
        let x = '';
        // One of its own that did not reach the file, so that no session can take it out there.
        if (what === 'after a refused edit') await unusable(copy, async () => (x = await saved(A, 'v1')));
        else x = (await elsewhere(ep, 1))[0]!;
        const dev = session(ep, 'none');
        await dev.recallOne(x);
        await saved(dev, 'v2', x);
        ep.holdOne = async () => {
          ep.holdOne = undefined;
          await B.forget(x);
        };
        await read(A, x);
        await saved(A, 'another');
        assert.equal(ep.holdOne, undefined, `setup: ${what}`);
        assert.ok(!onFile(copy).has(x) && onFile(copy).has(mine), what);
      }
    } finally {
      await ep.close();
    }
  });

  it('an edit refused while another session saves is no word that the copy cannot be saved', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const x = await saved(A, 'v1');
      await A.firstLines();
      const dev = session(ep, 'none');
      await dev.recallOne(x);
      await saved(dev, 'v2', x);
      writeFileSync(`${copy}.lock`, `${process.pid} ${Date.now()} abcd`);
      await assert.rejects(A.remember('from v1', { cellId: x }), { code: 'BLIND_STALE_SEQ' });
      const read = await measured(ep, () => A.recallOne(x));
      assert.deepEqual([read.reads, read.value?.plaintext, read.value?.localCacheResidual], [0, 'v2', undefined]);
    } finally {
      await ep.close();
    }
  });

  it('a read by id whose memory was erased here while it was on its way does not bring it back into the copy', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      const [x] = await elsewhere(ep, 1);
      const copy = newPath();
      const A = session(ep, copy);
      await saved(A, 'mine');
      ep.holdOne = async () => {
        ep.holdOne = undefined;
        await A.forget(x!);
      };
      await A.recallOne(x!);
      assert.ok(!onFile(copy).has(x!) && !copyOf(A).cells.has(x!));
    } finally {
      await ep.close();
    }
  });

  it('a save answered late does not bring back a memory erased elsewhere in between: not in a search, not on the list', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      for (const search of [true, false]) {
        const A = session(ep, newPath());
        await saved(A, 'mine');
        let answer!: () => void;
        const stored = new Promise<void>((r) => {
          ep.holdWrite = () => {
            ep.holdWrite = undefined;
            r();
            return new Promise<void>((go) => (answer = go));
          };
        });
        const id = `late ${search}`;
        const save = saved(A, 'answered late', id);
        await stored;
        await erasedElsewhere(ep, id);
        const during = async (): Promise<void> => {
          [ep.holdPointers, ep.holdList] = [undefined, undefined];
          answer();
          await save;
        };
        ep[search ? 'holdPointers' : 'holdList'] = during; // a search with nothing to read asks for the list and for shares
        const l = search ? undefined : await A.firstLines();
        const named = l === undefined ? [...texts(await A.recall()).keys()] : l.kind === 'list' ? l.rows.map((r) => r.cellId) : [];
        assert.ok(named.length > 0 && !named.includes(id));
      }
    } finally {
      await ep.close();
    }
  });

  it('nor, with the feed off, does it put one back into the file that another session took out in between', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const [x, y] = [await saved(A, 'v1'), await saved(A, 'to keep')];
      await B.recall();
      ep.holdWrite = async () => {
        ep.holdWrite = undefined;
        await B.forget(x);
        await saved(A, 'its own'); // takes in what B left
      };
      await saved(A, 'v2', x);
      assert.ok(!onFile(copy).has(x) && onFile(copy).has(y));
      await saved(A, 'v2', y);
      await A.firstLines();
      assert.deepEqual([onFile(copy).has(x), onFile(copy).get(y)], [false, 'v2']);
    } finally {
      await ep.close();
    }
  });

  it('a read made for an edit or a share, overtaken by a newer version: no alarm about the service', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const x = await saved(A, 'v1');
      let n = 1;
      const overtaken = (reader: SaihmProClient): void => {
        ep.holdOne = async () => {
          ep.holdOne = undefined;
          await B.recallOne(x);
          await saved(B, `v${++n}`, x);
          await saved(reader, 'its own'); // takes in what B saved
        };
      };
      const C = session(ep, copy);
      overtaken(C);
      await assert.rejects(C.remember('from v1', { cellId: x, baseSeq: '1' }), { code: 'BLIND_STALE_SEQ' });
      overtaken(A);
      const grant = { cellId: x, recipientRecord: {}, recipientPinnedAgentIdHashHex: 'zz' } as unknown as Parameters<SaihmProClient['share']>[0];
      await assert.rejects(A.share(grant), (e: { code?: string }) => e.code !== 'stale_cell');
    } finally {
      await ep.close();
    }
  });

  it('an answer older than the version in the copy is refused, though another session read that one, not this one', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      const x = await saved(A, 'v1');
      await B.recall();
      const v1 = { cellId: x, ...(await (B as unknown as Asks).call('saihm_recall', { cellId: x })) } as unknown as { wire: { publicMeta: { commitmentHash: string } } };
      await saved(A, 'v2', x);
      const refused = (e: unknown): boolean => e instanceof SaihmEndpointError && e.code === 'stale_cell';
      ep.oneFault = () => ({ status: 200, body: v1 });
      await assert.rejects(session(ep, copy).recallOne(x), refused, 'a read by id');
      assert.equal((await B.recallOne(x))?.plaintext, 'v2', 'after a search the list says which one is the newest, and the copy has it');
      const service = B as unknown as Asks;
      const call = service.call.bind(B);
      service.call = async (method, params) =>
        method !== 'saihm_recall'
          ? call(method, params)
          : params.listOnly === true
            ? { mode: 'list', cells: [{ cellId: x, seq: '1', commitment: v1.wire.publicMeta.commitmentHash.toLowerCase() }], next: null }
            : { mode: 'delta', added: [v1], liveCellIds: [x] };
      await assert.rejects(B.recall(), refused, 'a search');
      ep.oneFault = undefined;
      service.call = call;
      assert.equal((await B.recallOne(x))?.plaintext, 'v2', 'that very version is read as ever');
    } finally {
      await ep.close();
    }
  });

  it('an answer older than a version seen here is refused, also when the copy has taken in that old version meanwhile', async () => {
    const ep = await copyEndpoint();
    feed(false);
    try {
      const marks = `${newPath()}.marks`;
      const here = (copy: string): SaihmProClient =>
        new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallCachePath: copy, seqStatePath: marks });
      const first = newPath();
      const A = here(first);
      const x = await saved(A, 'v1');
      const old = { file: readFileSync(first), row: { cellId: x, ...(await (A as unknown as Asks).call('saihm_recall', { cellId: x })) } };
      await saved(A, 'v2', x);
      for (const search of [true, false]) {
        const copy = newPath();
        const B = here(copy);
        const service = B as unknown as Asks;
        const call = service.call.bind(B);
        service.call = async (method, params) => {
          const brings = search ? Array.isArray(params.cellIds) && params.cellIds.length > 0 : params.listOnly !== true;
          if (method !== 'saihm_recall' || !brings) return call(method, params);
          service.call = call;
          writeFileSync(copy, old.file); // the copy as it was before the edit
          await saved(B, "B's own"); // takes it in
          return search ? { mode: 'step', cells: [old.row], gone: [], unreadable: [], stopped: 'end', left: null } : old.row;
        };
        await assert.rejects(
          search ? B.recall() : B.recallOne(x),
          (e: unknown) => e instanceof SaihmEndpointError && e.code === 'stale_cell',
          search ? 'a search' : 'a read by id',
        );
      }
    } finally {
      await ep.close();
    }
  });
});

describe('a copy file that is not as a session left it', () => {
  it('missing, cut short or not to be read: a session forgets nothing for it, and its next save writes all', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      let n = 0;
      const all = async (how: string): Promise<void> => {
        await saved(A, `saved after: ${how}`);
        assert.equal(onFile(copy).size, ++n, how);
        const r = await measured(ep, () => session(ep, copy).recall());
        assert.deepEqual([r.reads, r.value.length], [0, n], how);
      };
      await all('nothing');
      rmSync(copy);
      await all('missing');
      const text = readFileSync(copy);
      writeFileSync(copy, text.subarray(0, text.length >> 1));
      await all('cut short');
      writeFileSync(copy, readFileSync(copy).subarray(0, 40));
      assert.equal((await A.firstLines() as { notLoaded: number }).notLoaded, 0);
      assert.equal(onFile(copy).size, n, 'a list writes it too');
      await saved(B, 'by the other session');
      n++;
      await unusable(copy, () => saved(A, 'saved meanwhile')); // no failure
      assert.equal(onFile(copy).size, n++, 'and what is there is not replaced by less');
      await all('not to be read');
      // One that starts at such a moment holds nothing, and replaces nothing.
      let C!: SaihmProClient;
      await unusable(copy, async () => (C = session(ep, copy)));
      await saved(C, 'by the one that started then');
      assert.equal(onFile(copy).size, ++n);
      // Nor is it written over where that could be done, by a session that ran or by one that starts then.
      for (const how of ['openSync', 'readFileSync'] as const) {
        await saved(B, 'by the other session, not seen by the first');
        const there = readFileSync(copy);
        await failing(how, copy, async () => {
          await saved(A, 'saved meanwhile');
          C = session(ep, copy);
          await saved(C, 'saved by the one that started then');
        });
        assert.deepEqual(readFileSync(copy), there, how);
        for (const c of [A, C]) await saved(c, 'saved after');
        assert.equal(onFile(copy).size, (n += 5), how);
      }
    } finally {
      await ep.close();
    }
  });

  it('cut short and still holding a memory that is erased here, or was elsewhere: the erasure or the next list takes it out', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      for (const how of ['erased first', 'erased first, by a session open from before the first save', 'listed, then erased', 'erased on another device, then listed'] as const) {
        const copy = newPath();
        const early = session(ep, copy); // it holds nothing
        const W = session(ep, copy);
        const x = await saved(W, `to erase, ${how}`);
        for (let i = 0; i < 6; i++) await saved(W, `to keep ${i}, ${how}`);
        const there = readFileSync(copy);
        writeFileSync(copy, there.subarray(0, Math.floor(there.length * 0.7))); // what a power cut can leave
        const holdsIt = (): boolean => readFileSync(copy, 'utf8').includes(x);
        assert.ok(holdsIt(), 'setup: its entry is before the cut');
        if (how === 'erased on another device, then listed') await erasedElsewhere(ep, x);
        const A = how.endsWith('the first save') ? early : session(ep, copy);
        if (how.includes('listed')) await A.firstLines();
        if (how !== 'erased on another device, then listed') {
          const r = await A.forget(x);
          assert.deepEqual([r.complete, r.localCacheResidual], [true, undefined], how);
        }
        assert.ok(!holdsIt(), how);
        assert.ok(![...onFile(copy).keys()].includes(x), `${how}: a whole copy again`);
      }
    } finally {
      await ep.close();
    }
  });

  it('deleted as the answer to an erasure says: the erased text stays away, and the rest is there again', async () => {
    const ep = await copyEndpoint();
    try {
      for (const on of [true, false]) {
        feed(on);
        const copy = newPath();
        const [A, B] = [session(ep, copy), session(ep, copy)];
        const [x, y] = [await saved(A, 'to erase'), await saved(A, 'to keep')];
        await B.recall();
        await unusable(copy, async () => {
          const r = await A.forget(x);
          assert.match(r.localCacheResidual ?? '', /this memory may remain in .* To remove it now, delete that file/);
        });
        assert.ok(onFile(copy).has(x), 'setup: it is still there');
        rmSync(copy);
        const z = await saved(B, 'saved after that');
        assert.deepEqual([...onFile(copy).keys()].sort(), on ? [y, z].sort() : [z], 'without the feed the file alone tells: what it lacks waits for the list');
        const r = await measured(ep, () => B.firstLines());
        assert.deepEqual([r.reads, [...onFile(copy).keys()].sort()], [0, [y, z].sort()]);
        for (const id of [y, z]) await B.forget(id);
      }
    } finally {
      await ep.close();
    }
  });

  it('erased text that an erasure could not take out leaves with the next list, although that finds nothing else gone', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      const [x, y] = [await saved(A, 'to erase'), await saved(A, 'to keep')];
      await unusable(copy, () => A.forget(x));
      assert.ok(onFile(copy).has(x), 'setup');
      await A.firstLines();
      assert.deepEqual([...onFile(copy).keys()], [y]);
    } finally {
      await ep.close();
    }
  });
});

describe('a copy that cannot be written', () => {
  it('fails no call: each answers in full, one says so and what to do, and nothing is read a second time', async () => {
    const ep = await copyEndpoint();
    feed(true);
    const dir = join(root, 'unwritable');
    try {
      const ids = await elsewhere(ep, 12);
      const first: Array<[string, (c: SaihmProClient) => Promise<{ n: number; said: string | undefined }>, reads: number]> = [
        ['a search', async (c) => c.recallWithShared().then((r) => ({ n: r.cells.length, said: r.localCacheResidual })), 12],
        ['a list', async (c) => (await saved(c, 'mine'), c.firstLines().then((l) => ({ n: l.kind === 'list' ? l.total - 1 : 0, said: l.kind === 'list' ? l.localCacheResidual : '' }))), 0],
        ['a read by id', async (c) => c.recallOne(ids[0]!).then((m) => ({ n: m === null ? 0 : 12, said: m?.localCacheResidual })), 1],
      ];
      for (const [what, call, reads] of first) {
        mkdirSync(dir);
        const copy = join(dir, 'copy.json');
        const c = session(ep, copy);
        rmSync(dir, { recursive: true });
        writeFileSync(dir, 'not a folder');
        const r = await measured(ep, () => call(c));
        assert.deepEqual([r.reads, r.value.n], [reads, 12], what);
        assert.match(r.value.said ?? '', /^this answer is complete, but .* could not be saved in .*copy\.json: the next session here reads again what that file lacks, and each read counts .*Check that the disk has room/, what);
        const read = (await measured(ep, () => c.recall())).reads;
        assert.equal(read + (what === 'a search' ? 0 : reads), what === 'a list' ? 12 : what === 'a search' ? 0 : 12, what);
        const again = await measured(ep, () => c.recallWithShared());
        assert.deepEqual([again.reads, again.value.localCacheResidual, (await c.firstLines() as { localCacheResidual?: string }).localCacheResidual], [0, undefined, undefined], 'said once');
        // Its marks have moved with it: an edit that starts from an older text is refused here, and nothing is asked.
        (c as unknown as { shown: Map<string, bigint> }).shown.set(ids[0]!, 0n);
        const calls = ep.calls();
        await assert.rejects(c.remember('an edit', { cellId: ids[0]! }), { code: 'BLIND_STALE_SEQ' });
        assert.equal(ep.calls(), calls);
        rmSync(dir);
        const saves = await measured(ep, () => c.recall());
        assert.equal(saves.reads, 0);
        assert.equal(onFile(copy).size, saves.value.length, 'and the file has them all');
        for (const cell of saves.value) if (!ids.includes(cell.cellId)) await c.forget(cell.cellId);
        rmSync(dir, { recursive: true });
      }
    } finally {
      await ep.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says more when an erased memory may still be in the file, and says it again after a save that succeeded', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const copy = newPath();
      const A = session(ep, copy);
      for (const again of [false, true]) {
        const [x] = [await saved(A, `to erase ${again}`), await saved(A, `to keep ${again}`)];
        const said: Array<string | undefined> = [];
        await unusable(copy, async () => {
          await saved(A, `saved meanwhile ${again}`);
          said.push((await A.recallWithShared()).localCacheResidual);
          await erasedElsewhere(ep, x);
          for (let i = 0; i < 2; i++) said.push((await A.recallWithShared()).localCacheResidual);
        });
        assert.match(said[0] ?? '', /^this answer is complete, but/);
        assert.match(said[1] ?? '', /^the copy on this device could not be cleaned: an erased memory may remain in .* delete that file/);
        assert.equal(said[2], undefined);
        await A.recall();
        assert.ok(!onFile(copy).has(x));
      }
    } finally {
      await ep.close();
    }
  });
});

describe('a copy kept in memory alone', () => {
  it('stays within its bound: the memories that came first go, and a search reads them again', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const c = session(ep, 'memory');
      const ids: string[] = [];
      for (let i = 0; i < 10; i++) ids.push(await saved(c, `${i} `.repeat(500))); // each sealed in about 1,400 characters
      const newest = await saved(c, 'the newest');
      copyOf(c).maxChars = 5 * 1_500;
      const first = await measured(ep, () => c.recall());
      assert.deepEqual([first.value.length, first.reads], [11, 0], 'the bound is kept once the answer is made, so it leaves nothing out');
      assert.deepEqual([...copyOf(c).cells.keys()], [...ids.slice(5), newest]);
      const next = await measured(ep, () => c.recall());
      assert.deepEqual([next.value.length, next.reads], [11, 5], 'all are answered; those that went are read again');
      assert.deepEqual(new Set(copyOf(c).cells.keys()), new Set([newest, ...ids.slice(0, 5)]), 'and the last to come stay');
    } finally {
      await ep.close();
    }
  });

  it('a read by id overtaken by an edit whose version has left that copy again is made again', async () => {
    const ep = await copyEndpoint();
    try {
      const A = session(ep, 'memory');
      const x = await saved(A, 'v1');
      copyOf(A).maxChars = 0;
      ep.holdOne = async () => {
        ep.holdOne = undefined;
        await saved(A, 'v2', x);
        await A.recall();
        assert.equal(copyOf(A).cells.size, 0, 'setup: past the bound');
      };
      assert.equal((await A.recallOne(x))?.plaintext, 'v2');
    } finally {
      await ep.close();
    }
  });

  it('holds no text open, also after an answer that is no delta, and what it answers is a copy of its own', async () => {
    const ep = await copyEndpoint();
    feed(true);
    try {
      const [id] = await elsewhere(ep, 2);
      for (const listing of [true, false]) {
        ep.listing = listing;
        const c = session(ep, 'memory');
        if (!listing) assert.equal((await c.firstLines()).kind, 'recall', 'setup: every memory, in an answer that is no delta');
        const cells = await c.recall();
        assert.ok([...copyOf(c).cells.values()].every((x) => typeof Object.getOwnPropertyDescriptor(x, 'plaintext')!.get === 'function'), 'sealed');
        const cell = cells.find((x) => x.cellId === id)!;
        cell.plaintext = 'changed by its reader';
        assert.equal(texts(await c.recall()).get(id!), 'elsewhere 0');
        if (!listing) continue;
        await c.firstLines();
        const byId = await measured(ep, () => c.recallOne(id!));
        assert.equal(byId.reads, 0, 'setup: from the copy');
        byId.value!.plaintext = 'changed by its reader';
        assert.equal((await c.recallOne(id!))?.plaintext, 'elsewhere 0');
      }
    } finally {
      await ep.close();
    }
  });
});
