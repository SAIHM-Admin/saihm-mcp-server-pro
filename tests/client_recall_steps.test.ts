/**
 * Any number of memories on a new device (0.18.0). A search asks for the free list, and then for what this device lacks by
 * the ids, a step at a time. What these tests hold: each memory is read, and counted, once, whatever cuts a step short;
 * what a step brought is kept before the next one is asked for; an answer that is a part says so, and an error is given
 * where the caller did not ask for parts; a search that would read a large part of the allowance does not begin; sessions
 * and searches side by side share one load; a cancelled search ends at once; and an endpoint that knows no steps is read
 * by count, in answers this client accepts.
 *
 * Against a local stand-in with the service's rules (tests/copy_endpoint_mock.ts). How the service fills and counts a step
 * is tested beside the service.
 * Runner: npx tsx --test tests/client_recall_steps.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SaihmEndpointError, SaihmProClient, withAnswerNotes, type RecalledCell } from '../src/client.js';
import { FileLease } from '../src/file-lock.js';
import { failText, MAX_ERROR_MESSAGE_CHARS } from '../src/render_fence.js';
import {
  FIRST_STEP_BYTES,
  FREE_SEARCH_READS,
  LEAST_STEP_BYTES,
  Load,
  MAX_STEP_BYTES,
  MAX_STEP_IDS,
  QUICK_STEP_MS,
  StepSize,
  stepAnswerFrom,
  stepsOfferOf,
  tooManyReads,
} from '../src/recall-steps.js';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';
import { openIndependently } from './recall_copy_view.js';

const MASTER = Buffer.alloc(32, 0x4d);
const root = mkdtempSync(join(tmpdir(), 'saihm-recall-steps-'));
process.env.SAIHM_HOME = join(root, 'home');
process.env.SAIHM_RECALL_CACHE = '0'; // silences the notice of a recall without a copy: a copy here is given by its path
process.env.SAIHM_ERASURE_FEED_DIR = join(root, 'feed');
after(() => rmSync(root, { recursive: true, force: true }));

const newPath = (): string => join(root, `copy-${randomBytes(4).toString('hex')}.json`);
const session = (ep: CopyEndpoint, copy: string | 'memory' | 'none', more: { requestTimeoutMs?: number; seqStatePath?: string } = {}): SaihmProClient =>
  new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), {
    tier: 'PRO',
    ...(copy === 'memory' ? { sessionRecallCopy: true } : copy === 'none' ? {} : { recallCachePath: copy }),
    ...more,
  });
/** `n` memories saved by another device, `chars` long. */
async function elsewhere(ep: CopyEndpoint, n: number, chars = 200): Promise<string[]> {
  const c = session(ep, 'none');
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await c.remember(`memory ${i} `.padEnd(chars, '.'))).cellId);
  return ids;
}
const idsOf = (cells: readonly RecalledCell[]): string[] => cells.map((c) => c.cellId).sort();
/** A search's time limit that the first step keeps on a busy machine, too. */
const SHORT_MS = 2_000;
/** How many of a step's rows its log line names. */
const sizes = (log: readonly string[]): number[] =>
  log.filter((l) => /^(?:step|delta)\(/.test(l)).map((l) => l.slice(l.indexOf('+') + 1).split(',').filter((x) => x !== '').length);
const failsWith = (code: string) => (e: unknown) => {
  assert.ok(e instanceof SaihmEndpointError, String(e));
  assert.equal(e.code, code, e.message);
  assert.ok(e.message.length <= MAX_ERROR_MESSAGE_CHARS, `${e.message.length} characters: ${e.message}`);
  return true;
};
/** Wait until `ready`, for 20 seconds at the most. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 20_000; !ready(); ) {
    assert.ok(Date.now() < end, `never came: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('a device that holds nothing yet', () => {
  for (const kind of ['a file', 'memory', 'none'] as const) {
    it(`reads each memory once, a step at a time (copy: ${kind})`, async () => {
      const ep = await copyEndpoint();
      try {
        const ids = await elsewhere(ep, 60);
        ep.stepBytes = 40_000; // three or four memories
        const copy = kind === 'a file' ? newPath() : kind;
        const c = session(ep, copy);
        let kept = 0;
        ep.holdMany = async () => {
          if (kind !== 'a file') return;
          // This answer is computed and not sent: everything the answers before it brought is in the file.
          assert.equal(existsSync(copy) ? openIndependently(copy, MASTER).size : 0, kept);
          kept += sizes(ep.log).at(-1)!;
        };
        const found = await c.recallWithShared();
        assert.deepEqual([idsOf(found.cells), found.searched, found.complete, found.missing], [ids.sort(), 60, true, 0]);
        assert.deepEqual([ep.reads(), ep.counted()], [60, 60]);
        assert.deepEqual([ep.log[0], ep.log.filter((l) => l === 'pointers').length], ['list', 1]);
        const steps = sizes(ep.log);
        assert.ok(steps.length >= 15 && steps.every((n) => n <= 4), `many steps, none larger than asked for: ${steps}`);
        assert.equal(ep.log.at(-1), 'list', 'after several steps the list is asked for once more');
        assert.deepEqual([...new Set(ep.asked.filter((a) => a.cellIds.length > 0).map((a) => a.step))].length, 1, 'one number for all of them');
        const reads = ep.reads();
        assert.equal((await c.recall()).length, 60);
        assert.equal(ep.reads() - reads, kind === 'none' ? 60 : 0, 'what a copy holds is read no second time');
      } finally {
        await ep.close();
      }
    });
  }

  it('reads in the order they were first saved, so the last one saved comes first on the list; and an order nobody states is by id', async () => {
    const ep = await copyEndpoint();
    ep.rowsAsWritten = true;
    try {
      const ids = await elsewhere(ep, 30);
      for (const steps of [true, false]) {
        ep.steps = steps;
        ep.stepRows = 7;
        const c = session(ep, newPath());
        assert.deepEqual((await c.recall()).map((x) => x.cellId), ids, `steps: ${steps}`);
        const list = await c.firstLines();
        assert.deepEqual(list.kind === 'list' && list.rows.map((r) => r.cellId), [...ids].reverse());
      }
    } finally {
      await ep.close();
    }
  });

  it('asks for more with each quick step, and never for more than the endpoint says it gives', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 40);
      ep.stepBytes = 3 * 1024 * 1024;
      await session(ep, newPath()).recall();
      assert.deepEqual(ep.asked.filter((a) => a.cellIds.length > 0).map((a) => a.maxBytes), [FIRST_STEP_BYTES], 'all 40 fit the first one');
      ep.asked.length = 0;
      ep.stepRows = 7; // the endpoint ends each step early, as at its time limit
      await session(ep, newPath()).recall();
      assert.deepEqual(ep.asked.filter((a) => a.cellIds.length > 0).map((a) => a.maxBytes).slice(0, 4), [FIRST_STEP_BYTES, 2 * FIRST_STEP_BYTES, 3 * 1024 * 1024, 3 * 1024 * 1024]);
    } finally {
      await ep.close();
    }
  });

  it('takes the largest memory there is, alone in its step', async () => {
    const ep = await copyEndpoint();
    try {
      const c = session(ep, 'none');
      const big = (await c.remember('L'.repeat(518_000))).cellId;
      const small = (await c.remember('small')).cellId;
      ep.stepBytes = 1; // one memory a step, however large
      const found = await session(ep, newPath()).recall();
      assert.deepEqual(new Map(found.map((x) => [x.cellId, x.plaintext.length])), new Map([[big, 518_000], [small, 5]]));
    } finally {
      await ep.close();
    }
  });
});

describe('a step that does not come whole', () => {
  it('is asked for again, half as large, under the same number, so nothing is counted twice', async () => {
    for (const fault of ['cut', 'lost', { status: 502, body: { error: 'bad_gateway' } }, { status: 503, body: {} }, { status: 504, body: {} }] as const) {
      const ep = await copyEndpoint();
      try {
        await elsewhere(ep, 30);
        ep.stepRows = 10;
        const c = session(ep, newPath());
        let n = 0;
        ep.stepFault = () => (++n === 2 || n === 3 ? fault : undefined);
        assert.equal((await c.recall()).length, 30, JSON.stringify(fault));
        const asked = ep.asked.filter((a) => a.cellIds.length > 0);
        assert.equal(ep.counted(), 30, 'each memory is counted once, also one whose answer was lost');
        assert.equal(new Set(asked.map((a) => a.step)).size, 1);
        if (fault === 'lost') assert.deepEqual(asked.slice(0, 5).map((a) => a.maxBytes / FIRST_STEP_BYTES), [1, 2, 1, 0.5, 1], 'doubled, halved twice, doubled');
      } finally {
        await ep.close();
      }
    }
  });

  it('a memory read by its id after a search costs no read while it is the newest, and one when another device has saved it again', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 6);
      const c = session(ep, newPath());
      await c.recall();
      const counted = ep.counted();
      for (const id of ids) assert.equal((await c.recallOne(id))?.cellId, id);
      assert.equal(ep.counted(), counted);
      const other = session(ep, newPath());
      await other.recallOne(ids[2]!);
      await other.remember('said anew', { cellId: ids[2]! });
      const before = ep.counted();
      assert.equal((await c.recallOne(ids[2]!))?.plaintext, 'said anew');
      assert.equal(ep.counted(), before + 1);
    } finally {
      await ep.close();
    }
  });

  it('once the endpoint has answered its list with every memory, a read by id reads that memory alone', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 8);
      const c = session(ep, newPath());
      await c.recall();
      ep.listing = false;
      await c.recall();
      const before = ep.reads();
      assert.equal((await c.recallOne(ids[0]!))?.cellId, ids[0]);
      assert.equal(ep.reads() - before, 1);
    } finally {
      await ep.close();
    }
  });

  it('what a load finds once its search has left is known to the next search, too', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      await new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(9), { tier: 'PRO' }).remember('of another identity');
      const c = session(ep, newPath());
      const caller = new AbortController();
      ep.holdMany = async () => void ((ep.holdMany = undefined), caller.abort(new Error('gone')));
      await assert.rejects(c.recallWithShared('memory', { parts: true, signal: caller.signal }), /gone/);
      await until(() => (c as unknown as { loading: unknown }).loading === undefined, 'the end of the load');
      const part = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([part.searched, part.reason, ep.reads()], [3, 'refused', 4]);
    } finally {
      await ep.close();
    }
  });

  it('a listing that goes off between its two looks costs the next read by id one read', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 6);
      const c = session(ep, newPath());
      await c.recall();
      await session(ep, newPath()).forget(ids[5]!);
      ep.holdList = async () => void ((ep.holdList = undefined), (ep.listing = false));
      await c.recall();
      const before = ep.reads();
      assert.equal((await c.recallOne(ids[0]!))?.cellId, ids[0]);
      assert.equal(ep.reads() - before, 1);
    } finally {
      await ep.close();
    }
  });

  it('what a load of everything says when it could not: one memory in all, one of several, and more', () => {
    const c = session({ url: 'http://127.0.0.1:9/mcp' } as CopyEndpoint, 'memory') as unknown as { notWhole: (why: string, missing: number, total: number) => Error; stopLoading: () => void };
    const said = (why: string, missing: number, total: number): string => c.notWhole(why, missing, total).message;
    assert.deepEqual(
      [[1, 1], [1, 4], [1_000, 1_234]].map(([m, t]) => ['loading', 'unreadable', 'allowance'].map((why) => said(why, m!, t!).replace(/ To read more.*$/, ''))),
      [
        ['Call again in a minute: your one memory is on its way.', 'Try again later: SAIHM could not read your one memory just now.', 'Your one memory is not loaded: no reads are left for it.'],
        ['Call again in a minute: 3 of your 4 memories are loaded, and the other one is on its way.', 'Try again later: SAIHM could not read 1 of your 4 memories just now.', 'One of your 4 memories is not loaded: no reads are left for it.'],
        ['Call again in a minute: 234 of your 1,234 memories are loaded, and the others are on their way.', 'Try again later: SAIHM could not read 1,000 of your 1,234 memories just now.', '1,000 of your 1,234 memories are not loaded: no reads are left for them.'],
      ],
    );
    c.stopLoading();
    assert.deepEqual([said('loading', 1, 1), said('loading', 2, 4)], ['Call again: your one memory is not loaded yet.', 'Call again: 2 of your 4 memories are loaded, and the next call goes on from there.']);
  });

  it('one that cannot be read just now does not have the copy written again at every search', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 5);
      ep.unreadable = new Set([ids[0]!]);
      const copy = newPath();
      const c = session(ep, copy);
      assert.equal((await c.recallWithShared('memory', { parts: true })).searched, 4);
      const { ino } = statSync(copy);
      for (let n = 0; n < 2; n++) {
        assert.equal((await c.recallWithShared('memory', { parts: true })).missing, 1);
        assert.equal(statSync(copy).ino, ino, 'a save puts a new file in its place, and a second one may bring the first number back');
      }
    } finally {
      await ep.close();
    }
  });

  it('memories that hang one after the other hold up no others: the load goes on from its other end', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 12);
      const hang = new Set(ids.slice(0, 3));
      ep.unreadable = hang;
      // One that hangs is named unreadable once it had a step's time to itself, and the step ends there with nothing sent.
      ep.stepFault = ([first]) =>
        hang.has(first!) ? { status: 200, body: { mode: 'step', cells: [], gone: [], unreadable: [first], stopped: 'time', left: null, quota: { used: '0', limit: null } } } : undefined;
      const copy = newPath();
      const c = session(ep, copy);
      const part = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([part.searched, part.complete, part.missing, part.reason], [9, false, 3, 'unreadable']);
      // The last one saved still comes first, here and in the next session.
      for (const s of [c, session(ep, copy)]) {
        const rows = ((await s.firstLines()) as { rows: readonly { cellId: string; firstLine?: string }[] }).rows;
        assert.deepEqual(rows.filter((r) => r.firstLine !== undefined).map((r) => r.cellId), ids.slice(3).reverse());
      }
    } finally {
      await ep.close();
    }
  });

  it('after three failures in a row the search fails with the last one, and what was read stays for the next', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 30);
      ep.stepRows = 10;
      const copy = newPath();
      const c = session(ep, copy);
      let n = 0;
      ep.stepFault = () => (++n > 1 ? { status: 503, body: {} } : undefined);
      await assert.rejects(c.recall(), (e: unknown) => e instanceof SaihmEndpointError && e.status === 503);
      assert.equal(n, 4, 'one that came, and three that did not');
      assert.equal(openIndependently(copy, MASTER).size, 10);
      const part = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([part.complete, part.searched, part.missing, part.reason], [false, 10, 20, 'failed']);
      assert.match(failText(part.failure), /status 503/);
      ep.stepFault = undefined;
      assert.deepEqual([(await c.recall()).length, ep.counted()], [30, 30]);
    } finally {
      await ep.close();
    }
  });

  it('for one memory too long for the connection: it is read last and holds up no other', async () => {
    const ep = await copyEndpoint();
    try {
      const long = (await session(ep, 'none').remember('x'.repeat(500_000))).cellId;
      await elsewhere(ep, 29);
      ep.stepFault = (asked) => (asked[0] === long ? 'lost' : undefined); // it is sent first or not at all: no other fits beside it
      const c = session(ep, newPath());
      const r = await c.recallWithShared(undefined, { parts: true });
      assert.deepEqual([r.cells.length, r.complete, r.missing, r.reason], [29, false, 1, 'failed']);
      assert.equal((r.failure as SaihmEndpointError).code, 'network');
      ep.stepFault = undefined;
      assert.equal((await c.recall()).length, 30, 'and is read once it comes');
    } finally {
      await ep.close();
    }
  });

  it('is not asked for again when the endpoint refuses it', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      let n = 0;
      ep.stepFault = () => (n++, { status: 400, body: { error: 'too_large' } });
      await assert.rejects(session(ep, newPath()).recall(), failsWith('too_large'));
      assert.equal(n, 1);
    } finally {
      await ep.close();
    }
  });

  it('that is not a step, names a memory not asked for, or one twice, is refused, and nothing of it is taken', async () => {
    const ep = await copyEndpoint();
    try {
      const [a, b] = await elsewhere(ep, 2);
      const good = { mode: 'step', cells: [], gone: [], unreadable: [], stopped: 'end', left: null };
      for (const body of [[], { ...good, mode: 'other' }, { ...good, cells: 1 }, { ...good, stopped: 'later' }, { ...good, gone: [a, a] }, { ...good, gone: [a], unreadable: [a] }, { ...good, gone: ['x'] }, { ...good, unreadable: [a, b, 'x'] }]) {
        ep.stepFault = () => ({ status: 200, body });
        await assert.rejects(session(ep, newPath()).recall(), failsWith('malformed_response'), JSON.stringify(body));
      }
      ep.stepFault = undefined;
      assert.equal((await session(ep, newPath()).recall()).length, 2);
    } finally {
      await ep.close();
    }
  });
});

describe('a memory that cannot be answered', () => {
  it('one the service cannot read just now holds up no other: an error without parts, and named by its count with them', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 12);
      ep.unreadable = new Set([ids[3]!]);
      const c = session(ep, newPath());
      await assert.rejects(c.recall(), failsWith('memories_unreadable'));
      const part = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([part.cells.length, part.searched, part.complete, part.missing, part.reason, part.notRead], [11, 11, false, 1, 'unreadable', [ids[3]]]);
      assert.equal(ep.counted(), 11, 'the others are read once');
      assert.deepEqual(ep.asked.map((a) => a.cellIds.length).filter((n) => n > 0), [12, 1], 'and it is asked for once a search');
      ep.unreadable = undefined;
      assert.deepEqual([(await c.recall()).length, ep.counted()], [12, 12]);
    } finally {
      await ep.close();
    }
  });

  it('one that does not open keeps the others, fails a search that takes no parts, is named by one that does, and is read again by a recall of everything or at another version', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 5);
      const stranger = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(9), { tier: 'PRO' });
      const bad = (await stranger.remember('of another identity')).cellId;
      const copy = newPath();
      const c = session(ep, copy);
      await assert.rejects(c.recallWithShared('memory'), failsWith('foreign_envelope'));
      const part = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([part.cells.length, part.searched, part.complete, part.missing, part.reason, part.refused?.map((r) => r.cellId)], [5, 5, false, 1, 'refused', [bad]]);
      assert.ok(failsWith('foreign_envelope')(part.refused![0]!.why) && part.failure === part.refused![0]!.why);
      assert.doesNotMatch(String((part.refused![0]!.why as Error).stack), /openRe|openRow/, 'not the error that was thrown: its frames hold the memory');
      assert.deepEqual([openIndependently(copy, MASTER).size, ep.reads()], [5, 6], 'a search does not read that version twice');
      assert.deepEqual([(await c.recallWithShared('memory', { parts: true })).refused?.length, ep.reads()], [1, 6]);
      await c.recallWithShared('memory', { parts: true, readAll: true });
      assert.equal(ep.reads(), 7, 'who asks for all of them asks for it as well');
      // Beside one saved elsewhere, with just as many reads left as a search takes one of by itself.
      await elsewhere(ep, 1);
      ep.left = 3;
      const beside = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([beside.searched, beside.reason, ep.reads()], [6, 'refused', 8]);
      ep.left = undefined;
      await assert.rejects(c.recall(), failsWith('foreign_envelope'));
      assert.equal(ep.reads(), 9, 'a recall of everything asks once more');
      await stranger.remember('saved again', { cellId: bad });
      assert.deepEqual([(await c.recallWithShared('memory', { parts: true })).refused?.length, ep.reads()], [1, 10], 'and a search reads another version');
      await c.forget(bad);
      assert.deepEqual([(await c.recall()).length, ep.reads()], [6, 10]);
      // Where nothing opens there is no part to answer with.
      const nobody = new SaihmProClient(ep.url, 'Bearer test', new Uint8Array(32).fill(8), { tier: 'PRO' });
      await assert.rejects(nobody.recallWithShared('memory', { parts: true }), failsWith('foreign_envelope'));
      // Who asks for all there is, however little, is told of each one: they are read once.
      const reads = ep.reads();
      const none = await nobody.recallWithShared(undefined, { parts: true, readAll: true });
      assert.deepEqual([none.cells, none.missing, none.refused?.length, none.notRead, none.reason, ep.reads() - reads], [[], 6, 6, undefined, 'refused', 6]);
    } finally {
      await ep.close();
    }
  });

  it('one that only a newer version reads is counted apart, wherever a caller can ask what is missing, and a recall is what it was', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 7);
      const c = session(ep, newPath());
      ep.listPage = 3;
      for (const [says, is] of [[2, 2], [undefined, undefined], ['2', undefined]] as [unknown, number | undefined][]) {
        ep.needNewer = says;
        assert.deepEqual((await c.recall()).map((m) => m.cellId).sort(), [...ids].sort());
        const [found, page, list] = [await c.recallWithShared('memory'), await c.firstLines(), await c.listVersions()];
        assert.ok(page.kind === 'list');
        assert.deepEqual([found.needNewer, page.needNewer, list.needNewer, found.complete, found.missing, page.total], [is, is, is, true, 0, 7]);
        for (const answer of [found, page, list]) assert.equal('needNewer' in answer, is !== undefined);
      }
      // On whichever page of the list it stands: the highest counts.
      const pages = [undefined, 4, 2];
      Object.defineProperty(ep, 'needNewer', { get: () => pages.shift() });
      assert.deepEqual([(await c.firstLines()).kind === 'list' && pages.length, pages.push(undefined, 4, 2), (await c.recallWithShared('memory')).needNewer], [0, 3, 4]);
    } finally {
      await ep.close();
    }
  });

  it('one erased elsewhere while the others are read is neither answered nor missed', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 30);
      ep.stepRows = 10;
      const copy = newPath();
      const c = session(ep, copy);
      // Both after the first step has brought the first ten: one of those, and one that is still to be asked for.
      const [read, unread] = [[...ids].sort()[0]!, [...ids].sort()[25]!];
      let n = 0;
      ep.holdMany = async () => {
        if (++n !== 2) return;
        const was = process.env.SAIHM_ERASURE_FEED;
        process.env.SAIHM_ERASURE_FEED = '0'; // another device's: this one's feed does not name them
        for (const id of [read, unread]) await session(ep, 'none').forget(id);
        process.env.SAIHM_ERASURE_FEED = was;
      };
      const found = await c.recallWithShared();
      assert.deepEqual([idsOf(found.cells), found.complete, found.missing], [ids.filter((id) => id !== read && id !== unread).sort(), true, 0]);
      assert.ok(!openIndependently(copy, MASTER).has(read), 'nor is its text in the file');
    } finally {
      await ep.close();
    }
  });
});

describe('a memory erased and saved again elsewhere', () => {
  it('found gone here, and then read in a step: it is edited like any other', async () => {
    const ep = await copyEndpoint();
    try {
      const c = session(ep, newPath());
      const x = (await c.remember('v1')).cellId;
      const other = session(ep, 'none') as unknown as SaihmProClient & { shown: Map<string, bigint>; seq: { observe: (id: string, seq: bigint, commitment: string) => void } };
      const was = process.env.SAIHM_ERASURE_FEED;
      process.env.SAIHM_ERASURE_FEED = '0'; // another device's erasure: this one's feed does not name it
      await session(ep, 'none').forget(x);
      process.env.SAIHM_ERASURE_FEED = was;
      assert.equal((await c.recall()).length, 0);
      await assert.rejects(c.remember('v1, edited', { cellId: x }), /erased/, 'setup: known gone');
      other.shown.set(x, 1n);
      other.seq.observe(x, 1n, '0'.repeat(64));
      await other.remember('v2, saved again', { cellId: x });
      assert.deepEqual((await c.recall()).map((m) => m.plaintext), ['v2, saved again']);
      assert.equal((await c.remember('v3', { cellId: x })).seq, '3');
    } finally {
      await ep.close();
    }
  });
});

describe('what this client does while a search is on its way', () => {
  it('a memory found gone, saved again elsewhere, and then brought by a step is live again: it is edited like any other', async () => {
    const ep = await copyEndpoint();
    const was = process.env.SAIHM_ERASURE_FEED;
    process.env.SAIHM_ERASURE_FEED = '0'; // another device's changes: this one's feed does not name them
    try {
      const [, x] = await elsewhere(ep, 2);
      ep.stepRows = 1;
      const c = session(ep, newPath());
      ep.holdMany = async () => {
        ep.holdMany = undefined;
        await session(ep, 'none').forget(x!);
        assert.equal(await c.recallOne(x!), null, 'setup: found gone, after the list named it');
        const other = session(ep, 'none') as unknown as SaihmProClient & { shown: Map<string, bigint>; seq: { observe: (id: string, seq: bigint, commitment: string) => void } };
        other.shown.set(x!, 1n);
        other.seq.observe(x!, 1n, '0'.repeat(64));
        await other.remember('saved again', { cellId: x! });
      };
      assert.equal((await c.recall()).find((m) => m.cellId === x)?.plaintext, 'saved again');
      assert.equal((await c.remember('v3', { cellId: x! })).seq, '3');
    } finally {
      if (was === undefined) delete process.env.SAIHM_ERASURE_FEED;
      else process.env.SAIHM_ERASURE_FEED = was;
      await ep.close();
    }
  });

  it('a memory that has left again by the time it answers is asked about once more: it is neither missed nor taken for not loaded', async () => {
    for (const there of [true, false]) {
      const ep = await copyEndpoint();
      try {
        const [x] = await elsewhere(ep, 3);
        const c = session(ep, newPath());
        const { cells } = (c as unknown as { recallCache: { cells: Map<string, RecalledCell> } }).recallCache;
        ep.holdPointers = async () => {
          ep.holdPointers = undefined;
          await until(() => cells.size === 3, 'all of them, read before the search has what it waits for last');
          if (!there) await session(ep, 'none').forget(x!);
          cells.delete(x!); // as the line of an earlier erasure takes it out
        };
        assert.deepEqual([(await c.recall()).length, ep.reads()], there ? [3, 4] : [2, 3]);
      } finally {
        await ep.close();
      }
    }
  });

  it('a memory another session on this device erases meanwhile is not answered, whatever copy is kept', async () => {
    for (const kind of ['file', 'memory', 'none'] as const) {
      for (const steps of [true, false]) {
        const ep = await copyEndpoint();
        ep.steps = steps;
        try {
          const [x, ...others] = await elsewhere(ep, 3);
          const c = session(ep, kind === 'file' ? newPath() : kind);
          ep.holdMany = async () => void ((ep.holdMany = undefined), await session(ep, 'none').forget(x!));
          assert.deepEqual(idsOf(await c.recall()), others.sort(), `${kind}, steps ${steps}`);
        } finally {
          await ep.close();
        }
      }
    }
  });

  it('what it reads by its id is not read again by a later step', async () => {
    for (const kind of ['file', 'memory', 'none'] as const) {
      const ep = await copyEndpoint();
      try {
        const ids = await elsewhere(ep, 30);
        ep.stepRows = 10;
        const c = session(ep, kind === 'file' ? newPath() : kind);
        ep.holdMany = async () => void ((ep.holdMany = undefined), await c.recallOne(ids[25]!));
        assert.deepEqual([(await c.recall()).length, ep.reads()], [30, 30], kind);
      } finally {
        await ep.close();
      }
    }
  });

  it('what it saves is what the search answers, also where no copy is kept', async () => {
    for (const kind of ['file', 'memory', 'none'] as const) {
      const ep = await copyEndpoint();
      try {
        const [x] = await elsewhere(ep, 3);
        const c = session(ep, kind === 'file' ? newPath() : kind);
        await c.recallOne(x!);
        await c.remember('v2', { cellId: x! });
        let n = 0;
        ep.holdMany = async () => void (++n === 1 && (await c.remember('v3, saved while the step was on its way', { cellId: x! })));
        const cells = await c.recall();
        assert.deepEqual([cells.length, cells.find((m) => m.cellId === x)?.plaintext], [3, 'v3, saved while the step was on its way'], kind);
        assert.equal(ep.reads(), kind === 'none' ? 4 : 3, `${kind}: one by its id, and once each what is not here`);
      } finally {
        await ep.close();
      }
    }
  });
});

describe('a client that keeps no copy', () => {
  it('lists each memory by its id alone, also while a search is on its way', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 3);
      const c = session(ep, 'none');
      let page: Awaited<ReturnType<SaihmProClient['firstLines']>> | undefined;
      ep.holdPointers = async () => {
        ep.holdPointers = undefined;
        await until(() => ep.reads() === 3 && (c as unknown as { loading: unknown }).loading === undefined, 'all of them, read');
        page = await c.firstLines();
      };
      assert.equal((await c.recall()).length, 3);
      assert.ok(page?.kind === 'list');
      assert.deepEqual([page.rows, page.notLoaded], [[...ids].reverse().map((cellId) => ({ cellId, seq: '1', copy: 'none' })), 3]);
    } finally {
      await ep.close();
    }
  });

  it('a read by id whose answer is overtaken, by its own save or by what a search has read since, is made again: no alarm about the service', async () => {
    for (const by of ['its own save', 'a search'] as const) {
      const ep = await copyEndpoint();
      try {
        const [x] = await elsewhere(ep, 2);
        const c = session(ep, 'none');
        await c.recallOne(x!);
        let release: (() => void) | undefined;
        ep.holdOne = async () => void ((ep.holdOne = undefined), await new Promise<void>((r) => (release = r)));
        const read = c.recallOne(x!);
        await until(() => release !== undefined, 'the read, answered with the first version and not sent');
        if (by === 'its own save') await c.remember('the newer text', { cellId: x! });
        else {
          const other = session(ep, 'none');
          await other.recallOne(x!);
          await other.remember('the newer text', { cellId: x! });
          assert.equal((await c.recall()).length, 2);
        }
        release!();
        assert.equal((await read)?.plaintext, 'the newer text', by);
      } finally {
        await ep.close();
      }
    }
  });
});

describe('the allowance', () => {
  it('that ends in the middle: an error without parts, a part with them, and later only the rest', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 12);
      ep.left = 5;
      const c = session(ep, newPath());
      await assert.rejects(c.recall(), (e: unknown) => failsWith('quota_hard_cap')(e) && /7 of your 12 memories are not loaded/.test((e as Error).message));
      const part = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([part.cells.length, part.complete, part.missing, part.reason, part.tooMany, ep.asked.filter((a) => a.cellIds.length > 0).length], [5, false, 7, 'allowance', undefined, 1], 'nothing left: not begun');
      ep.left = 6;
      const few = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([few.cells.length, few.missing, few.reason, few.tooMany, ep.counted()], [5, 7, 'not-loaded', 'more-than-left', 5]);
      ep.left = 100;
      assert.deepEqual([(await c.recall()).length, ep.counted()], [12, 12]);
    } finally {
      await ep.close();
    }
  });

  it('used up on a key whose plan ended: the error says how to renew it, whole at the longest names', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 2);
      ep.left = 0;
      const c = session(ep, newPath());
      (c as unknown as { refusedPlan: { tier: string; ended: boolean } }).refusedPlan = { tier: 'PRO_FAST', ended: true };
      await assert.rejects(c.recall(), (e: unknown) => {
        failsWith('quota_hard_cap')(e);
        const text = (e as Error).message;
        assert.match(text, /^2 of your 2 memories are not loaded: no reads are left for them\. This key's PRO_FAST plan was not found\. Renew: npx .* Wait an hour\.$/);
        assert.ok(text.length + 2 * '999,999'.length - 2 <= MAX_ERROR_MESSAGE_CHARS, 'also with 999,999 memories');
        return true;
      });
    } finally {
      await ep.close();
    }
  });

  it('is not begun by a search that would take a large part of it: more than is left, than a third, or 300 on a free plan', async () => {
    const offer = (left: bigint | null | undefined, tier = 'PRO') => ({ maxBytes: 1, tier, left });
    assert.deepEqual(
      [tooManyReads(11, offer(10n)), tooManyReads(10, offer(10n)), tooManyReads(3, offer(10n)), tooManyReads(4, offer(12n)), tooManyReads(5, offer(12n))],
      ['more-than-left', 'a-third', undefined, undefined, 'a-third'],
    );
    assert.deepEqual([FREE_SEARCH_READS, tooManyReads(300, offer(2_000n, 'FREE')), tooManyReads(301, offer(2_000n, 'FREE')), tooManyReads(301, offer(2_000n))], [300, undefined, 'free', undefined]);
    for (const none of [offer(null, 'FREE'), offer(undefined, 'FREE'), undefined]) assert.equal(tooManyReads(9_999, none), undefined, 'no limit, or none stated');
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 12);
      ep.left = 30;
      const c = session(ep, newPath());
      const not = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([not.cells.length, not.complete, not.missing, not.reason, not.tooMany, ep.reads()], [0, false, 12, 'not-loaded', 'a-third', 0]);
      assert.equal((await c.recall()).length, 12, 'without parts the caller asked for all of them');
      await elsewhere(ep, 5);
      const some = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([some.cells.length, some.complete, some.missing, some.reason], [17, true, 0, undefined], 'a few new ones are read');
    } finally {
      await ep.close();
    }
  });
});

describe('a search while everything is being loaded', () => {
  it('waits for what is on its way, and does not weigh it as its own; once nobody loads any more, it does', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 30);
      [ep.tier, ep.left, ep.stepRows] = ['PRO', 60, 10];
      const c = session(ep, newPath());
      let release: (() => void) | undefined;
      let n = 0;
      ep.holdMany = async () => void (++n === 2 && (await new Promise<void>((r) => (release = r))));
      const caller = new AbortController();
      const all = c.recallWithShared(undefined, { signal: caller.signal });
      all.catch(() => undefined);
      await until(() => release !== undefined, 'the second step');
      const during = await c.recallWithShared('memory', { parts: true, withinMs: 300 });
      assert.deepEqual([during.complete, during.missing, during.reason], [false, 20, 'loading']);
      c.stopLoading(); // it would go on for that search now
      caller.abort(new Error('gone'));
      await assert.rejects(all, /gone/);
      const after = await c.recallWithShared('memory', { parts: true });
      assert.deepEqual([after.reason, after.tooMany, n], ['not-loaded', 'a-third', 2]);
      release!();
    } finally {
      await ep.close();
    }
  });
});

describe('a search with a time limit', () => {
  it('answers with what is here by then and says so; the reading goes on for the next one', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 30);
      ep.stepRows = 10;
      const c = session(ep, newPath());
      let release!: () => void;
      let n = 0;
      ep.holdMany = async () => void (++n === 2 && (await new Promise<void>((r) => (release = r))));
      const t = performance.now();
      const part = await c.recallWithShared('memory', { parts: true, withinMs: SHORT_MS });
      assert.ok(performance.now() - t < 20_000);
      assert.deepEqual([part.cells.length, part.searched, part.complete, part.missing, part.reason], [10, 10, false, 20, 'loading']);
      release();
      await until(() => ep.reads() === 30, 'the rest, read without a search that waits');
      const r = await c.recallWithShared('memory', { parts: true, withinMs: 20_000 });
      assert.deepEqual([r.cells.length, r.complete, ep.reads()], [30, true, 30]);
    } finally {
      await ep.close();
    }
  });

  it('without parts it is an error that says how far it is, and the next call finds the rest', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 30);
      ep.stepRows = 10;
      const c = session(ep, newPath());
      let release!: () => void;
      let n = 0;
      ep.holdMany = async () => void (++n === 2 && (await new Promise<void>((r) => (release = r))));
      await assert.rejects(c.recallWithShared(undefined, { withinMs: SHORT_MS }), (e: unknown) => failsWith('still_loading')(e) && /10 of your 30 memories are loaded/.test((e as Error).message));
      release();
      assert.deepEqual([(await c.recallWithShared(undefined, { withinMs: 20_000 })).cells.length, ep.reads()], [30, 30]);
    } finally {
      await ep.close();
    }
  });

  it('and where nothing goes on after it, the error says so', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 30);
      ep.stepRows = 10;
      for (const [copy, says] of [
        ['none', /^Allow more time: 10 of your 30 memories were read, and this client keeps no copy to go on from\.$/],
        [newPath(), /^Call again: 10 of your 30 memories are loaded, and the next call goes on from there\.$/],
      ] as const) {
        const c = session(ep, copy);
        let release!: () => void;
        let n = 0;
        ep.holdMany = async () => void (++n === 2 && (await new Promise<void>((r) => (release = r))));
        const recall = c.recallWithShared(undefined, { withinMs: SHORT_MS });
        recall.catch(() => undefined);
        await until(() => n === 2, 'the second step');
        if (copy !== 'none') c.stopLoading();
        await assert.rejects(recall, (e: unknown) => failsWith('still_loading')(e) && says.test((e as Error).message));
        release();
        await until(() => (c as unknown as { loading: unknown }).loading === undefined, 'the end of the load');
      }
    } finally {
      await ep.close();
    }
  });

  it('beside a part, a file that could not be saved is named without a word of a complete answer', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = await elsewhere(ep, 3);
      const noFolder = join(root, 'no-folder');
      writeFileSync(noFolder, '');
      for (const [more, copy, says] of [
        [{}, join(noFolder, 'copy.json'), 'the copy of your memories on this device could not be saved in '],
        [{ seqStatePath: join(noFolder, 'marks.json') }, newPath(), 'the file SAIHM_SEQ_STATE_PATH names could not be written ('],
      ] as const) {
        const c = session(ep, copy, more);
        ep.unreadable = new Set([ids[0]!]);
        const part = await c.recallWithShared(undefined, { parts: true });
        assert.deepEqual([part.complete, part.localCacheResidual?.startsWith(says)], [false, true], part.localCacheResidual);
        ep.unreadable = undefined;
        assert.deepEqual([(await session(ep, copy, more).recallWithShared()).localCacheResidual?.startsWith(`this answer is complete, but ${says}`)], [true]);
      }
    } finally {
      await ep.close();
    }
  });

  it('stopLoading ends the reading that goes on, before its next step; and none goes on where no copy is kept', async () => {
    for (const copy of [newPath(), 'none']) {
      const ep = await copyEndpoint();
      try {
        await elsewhere(ep, 30);
        ep.stepRows = 10;
        const c = session(ep, copy);
        let release!: () => void;
        let n = 0;
        ep.holdMany = async () => void (++n === 2 && (await new Promise<void>((r) => (release = r))));
        assert.equal((await c.recallWithShared('memory', { parts: true, withinMs: SHORT_MS })).missing, 20);
        if (copy !== 'none') c.stopLoading();
        release();
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(n, 2, 'the step under way is the last one');
        if (copy === 'none') continue;
        assert.equal(openIndependently(copy, MASTER).size, 20, 'and what it brought is kept');
        assert.deepEqual([(await c.recall()).length, ep.reads()], [30, 30], 'a later search reads while its caller waits');
        // Also one that comes before the step under way has ended: it reads on from there.
        await elsewhere(ep, 30);
        let held!: () => void;
        ep.holdMany = async () => void ((ep.holdMany = undefined), await new Promise<void>((r) => (held = r)));
        const first = c.recallWithShared('memory', { parts: true });
        await until(() => held !== undefined, 'a step under way');
        c.stopLoading();
        const next = c.recall();
        await new Promise((r) => setTimeout(r, 50));
        held();
        assert.deepEqual([(await first).complete, (await next).length, ep.reads()], [false, 60, 60]);
      } finally {
        await ep.close();
      }
    }
  });
});

describe('a search its caller cancels', () => {
  it('ends at once and reads nothing more; what the step under way brings is kept', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 30);
      ep.stepRows = 10;
      const copy = newPath();
      const c = session(ep, copy);
      let release!: () => void;
      let n = 0;
      ep.holdMany = async () => void (++n === 2 && (await new Promise<void>((r) => (release = r))));
      const caller = new AbortController();
      const search = c.recallWithShared('memory', { signal: caller.signal, parts: true });
      await until(() => n === 2, 'the second step');
      caller.abort(new Error('the caller has gone'));
      await assert.rejects(search, /the caller has gone/);
      release();
      await until(() => existsSync(copy) && openIndependently(copy, MASTER).size === 20, 'the second step, kept');
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual([n, existsSync(`${copy}.load`)], [2, false], 'no third step, and the turn is given back');
    } finally {
      await ep.close();
    }
  });

  it('before anything is asked for, asks for nothing; and one of two that wait leaves the other its answer', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 10);
      const c = session(ep, newPath());
      await assert.rejects(c.recallWithShared('memory', { signal: AbortSignal.abort(new Error('gone already')) }), /gone already/);
      assert.deepEqual(ep.log, []);
      const caller = new AbortController();
      ep.holdList = async () => {
        ep.holdList = undefined;
        caller.abort(new Error('gone during the list'));
        await new Promise((r) => setTimeout(r, 50));
      };
      await assert.rejects(c.recallWithShared('memory', { signal: caller.signal }), /gone during the list/);
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual(ep.log, ['list'], 'the list alone');
      const other = new AbortController();
      ep.holdMany = async () => {
        ep.holdMany = undefined;
        other.abort(new Error('one of two'));
        await new Promise((r) => setTimeout(r, 50));
      };
      const [gone, stays] = await Promise.allSettled([c.recallWithShared('memory', { signal: other.signal }), c.recallWithShared('memory')]);
      assert.equal(gone.status, 'rejected');
      assert.deepEqual([stays.status === 'fulfilled' && stays.value.cells.length, ep.reads()], [10, 10]);
    } finally {
      await ep.close();
    }
  });

  it('is seen all the same: an older version of what a step brought is refused after it, also where no copy is kept', async () => {
    for (const kind of ['file', 'memory', 'none'] as const) {
      const ep = await copyEndpoint();
      try {
        const [id] = await elsewhere(ep, 1);
        const ask = async (params: object): Promise<unknown> =>
          (await fetch(ep.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'saihm_recall', params }) })).json();
        const [list, step] = [await ask({ listOnly: true }), await ask({ listOnly: true, cellIds: [id], maxBytes: 8_388_608, step: 'a'.repeat(32) })];
        const other = session(ep, 'none');
        await other.recallOne(id!);
        await other.remember('the newer text', { cellId: id! });
        const c = session(ep, kind === 'file' ? newPath() : kind);
        const caller = new AbortController();
        ep.holdMany = async () => void ((ep.holdMany = undefined), caller.abort(new Error('gone')));
        await assert.rejects(c.recallWithShared(undefined, { signal: caller.signal }), /gone/);
        await until(() => (c as unknown as { loading: unknown }).loading === undefined, 'the end of the load, with what the step brought');
        ep.listFault = () => ({ status: 200, body: list });
        ep.stepFault = () => ({ status: 200, body: step });
        await assert.rejects(c.recallWithShared(undefined, { parts: true }), failsWith('stale_cell'), kind);
      } finally {
        await ep.close();
      }
    }
  });

  it('as the turn to load comes to it, reads nothing', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 10);
      const copy = newPath();
      const another = new FileLease(`${copy}.load`); // as a session holds it that loads
      assert.equal(another.acquire(), 'held');
      const caller = new AbortController();
      const search = session(ep, copy).recallWithShared('memory', { signal: caller.signal });
      await until(() => ep.log.includes('list'), 'the list');
      await new Promise((r) => setTimeout(r, 250));
      another.release();
      caller.abort(new Error('gone'));
      await assert.rejects(search, /gone/);
      await new Promise((r) => setTimeout(r, 400));
      assert.deepEqual([ep.reads(), existsSync(`${copy}.load`)], [0, false]);
    } finally {
      await ep.close();
    }
  });

  it('while another session loads, it gives its place up within a moment', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 10);
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      let release!: () => void;
      ep.holdMany = async () => void ((ep.holdMany = undefined), await new Promise<void>((r) => (release = r)));
      const first = A.recall();
      await until(() => release !== undefined, "A's step");
      const caller = new AbortController();
      const second = B.recallWithShared('memory', { signal: caller.signal });
      setTimeout(() => caller.abort(new Error('B gave up')), 100);
      const t = performance.now();
      await assert.rejects(second, /B gave up/);
      assert.ok(performance.now() - t < 5_000);
      release();
      assert.equal((await first).length, 10);
      assert.equal(ep.reads(), 10);
    } finally {
      await ep.close();
    }
  });
});

describe('several at once', () => {
  it('two sessions: one saved elsewhere between their lists is read once', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 20);
      ep.stepRows = 5;
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      let second!: Promise<RecalledCell[]>;
      let n = 0;
      ep.holdMany = async () => {
        if (++n !== 2) return;
        await elsewhere(ep, 1);
        second = B.recall();
        await until(() => ep.log.filter((l) => l === 'list').length === 2, "B's list");
      };
      const first = await A.recall();
      assert.deepEqual([first.length, (await second).length, ep.reads()], [20, 21, 21], 'the first answers as of its list');
      assert.deepEqual([(await A.recall()).length, ep.reads()], [21, 21]);
    } finally {
      await ep.close();
    }
  });

  it('what another call of a waiting session has taken in from the file is not read again', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 30);
      const copy = newPath();
      const [A, B] = [session(ep, copy), session(ep, copy)];
      let release!: () => void;
      ep.holdMany = async () => void ((ep.holdMany = undefined), await new Promise<void>((r) => (release = r)));
      const first = A.recall();
      await until(() => release !== undefined, "A's step");
      const second = B.recall();
      await until(() => (B as unknown as { loading: unknown }).loading !== undefined, "B's load, which waits for A's");
      release();
      await first;
      await B.firstLines(); // takes in what A has just saved, before B's load looks again
      assert.deepEqual([(await second).length, ep.reads()], [30, 30]);
    } finally {
      await ep.close();
    }
  });

  it('searches of one session join one load, and one with nothing to read waits for none', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 20);
      ep.stepRows = 5;
      const c = session(ep, newPath());
      const all = await Promise.all([c.recall('memory 1'), c.recall(), c.recall('memory 7')]);
      assert.deepEqual([all.map((x) => x.length), ep.reads()], [[11, 20, 2], 20]);
      await elsewhere(ep, 1);
      let release!: () => void;
      ep.holdMany = async () => void ((ep.holdMany = undefined), await new Promise<void>((r) => (release = r)));
      const slow = c.recall();
      await until(() => release !== undefined, 'the step for the new one');
      const [, id] = (/^step\(1\)\+(.*)$/.exec(ep.log.at(-1)!) ?? /^step\(1\)\+(.*)$/.exec(ep.log.at(-2)!))!;
      await session(ep, 'none').forget(id!); // so the next list has nothing this session lacks
      assert.equal((await c.recall()).length, 20);
      release();
      await slow;
    } finally {
      await ep.close();
    }
  });

  it('a search that begins while a step is on its way takes nothing older than its own list from it: no old version, and nothing erased', async () => {
    for (const kind of ['file', 'memory', 'none'] as const) {
      for (const steps of [true, false]) {
        const ep = await copyEndpoint();
        ep.steps = steps;
        const was = process.env.SAIHM_ERASURE_FEED;
        process.env.SAIHM_ERASURE_FEED = '0'; // another device's changes: this one's feed does not name them
        try {
          const [edited, erased, , again] = await elsewhere(ep, 5);
          const other = session(ep, 'none') as unknown as SaihmProClient & { shown: Map<string, bigint>; seq: { observe: (id: string, seq: bigint, commitment: string) => void } };
          await other.recall();
          const c = session(ep, kind === 'file' ? newPath() : kind);
          let release!: () => void;
          ep.holdMany = async () => void ((ep.holdMany = undefined), await new Promise<void>((r) => (release = r)));
          const first = c.recall();
          await until(() => release !== undefined, 'the step, computed and not sent');
          await other.remember('edited since', { cellId: edited! });
          await other.forget(erased!);
          // Erased, and saved again under its id by a session that has not heard of that.
          await other.forget(again!);
          const rewriter = session(ep, 'none') as unknown as typeof other;
          rewriter.shown.set(again!, 1n);
          rewriter.seq.observe(again!, 1n, '0'.repeat(64));
          await rewriter.remember('saved again', { cellId: again! });
          const listed = (): unknown => (c as unknown as { loading: { listed: unknown } }).loading.listed;
          const byFirst = listed();
          const second = c.recall();
          await until(() => listed() !== byFirst, 'the second search, with its list, at the same load');
          release();
          const one = (await first).map((x) => x.cellId);
          assert.deepEqual([one.length, one.includes(erased!)], [4, false], 'nor does the first one show what this process has since found erased');
          const texts = new Map((await second).map((x) => [x.cellId, x.plaintext]));
          assert.deepEqual([texts.size, texts.get(edited!), texts.has(erased!), texts.get(again!)], [4, 'edited since', false, 'saved again'], `${kind}, steps ${steps}`);
        } finally {
          if (was === undefined) delete process.env.SAIHM_ERASURE_FEED;
          else process.env.SAIHM_ERASURE_FEED = was;
          await ep.close();
        }
      }
    }
  });

  it('a step of one search does not show in the notes of the call that began the load', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      const { notes } = await withAnswerNotes(() => session(ep, newPath()).recall());
      assert.deepEqual([...notes.keys()].filter((k) => k !== 'saihm_recall'), []);
    } finally {
      await ep.close();
    }
  });
});

describe('the list', () => {
  it('that lacks a page takes nothing out of the copy: it is asked for again at once, and only both together say erased', async () => {
    const ep = await copyEndpoint();
    try {
      const ids = (await elsewhere(ep, 10)).sort();
      const copy = newPath();
      const c = session(ep, copy);
      await c.recall();
      const lists = (): number => ep.log.filter((l) => l === 'list').length;
      const page = { mode: 'list', cells: [], next: null };
      for (const ask of [() => c.recall(), () => c.firstLines()]) {
        let n = 0;
        ep.listFault = () => (++n === 1 ? { status: 200, body: page } : undefined);
        const before = lists();
        const r = await ask();
        assert.deepEqual([Array.isArray(r) ? r.length : (r as { total: number }).total, lists() - before, ep.reads()], [10, 2, 10]);
        assert.equal(openIndependently(copy, MASTER).size, 10);
      }
      ep.listFault = undefined;
      await session(ep, 'none').forget(ids[0]!);
      const before = lists();
      assert.equal((await c.firstLines() as { total: number }).total, 9);
      assert.deepEqual([lists() - before, openIndependently(copy, MASTER).has(ids[0]!)], [2, false], 'erased: both lists lack it');
      await c.firstLines();
      assert.equal(lists() - before, 3, 'and once it has left, one list is enough');
    } finally {
      await ep.close();
    }
  });

  it('that lacks a page counts no memory as erased where there is no copy either; the second one in a row that lacks it does', async () => {
    const ep = await copyEndpoint();
    const was = process.env.SAIHM_ERASURE_FEED;
    process.env.SAIHM_ERASURE_FEED = '0';
    try {
      const c = session(ep, 'none');
      const x = (await c.remember('v1')).cellId;
      const lost = { status: 200, body: { mode: 'list', cells: [], next: null, steps: { v: [1], maxBytes: 8_388_608, tier: 'PRO', left: null } } };
      ep.listFault = () => lost;
      assert.deepEqual(await c.recall(), []);
      ep.listFault = undefined;
      assert.equal((await c.remember('v2', { cellId: x })).seq, '2', 'one listing without it: not known erased, and the edit is stored');
      ep.listFault = () => lost;
      for (let i = 0; i < 2; i++) await c.recall();
      ep.listFault = undefined;
      const writes = ep.writes.length;
      await assert.rejects(c.remember('v3', { cellId: x }), /erased/);
      assert.equal(ep.writes.length, writes, 'nothing was sent');
      await c.recall();
      assert.equal((await c.remember('v3', { cellId: x })).seq, '3', 'listed and read again, it is there');
    } finally {
      if (was === undefined) delete process.env.SAIHM_ERASURE_FEED;
      else process.env.SAIHM_ERASURE_FEED = was;
      await ep.close();
    }
  });

  it('names at most as many ids in a step as a request may carry', async () => {
    const load = new Load<number, never>();
    for (let i = 0; i < 30_000; i++) load.want(`cell-${i}`, i);
    const c = session({ url: 'http://127.0.0.1:9/mcp' } as CopyEndpoint, 'none') as unknown as { stepIds: (l: typeof load, most: number) => string[] };
    assert.equal(c.stepIds(load, 1_024).length, MAX_STEP_IDS);
    const long = new Load<number, never>();
    for (let i = 0; i < 500; i++) long.want(`${i}`.padEnd(4_096, 'x'), i);
    const ids = c.stepIds(long, 1_024);
    assert.ok(ids.length > 50 && Buffer.byteLength(JSON.stringify(ids)) < 300_000, `${ids.length} long ids`);
  });
});

describe('a copy kept in memory alone, at its bound', () => {
  it('a save while a search is on its way pushes nothing out of its answer; after a save the bound holds', async () => {
    const ep = await copyEndpoint();
    try {
      const c = session(ep, 'memory');
      const copy = (c as unknown as { recallCache: { cells: Map<string, RecalledCell>; maxChars: number; sealedOf: WeakMap<RecalledCell, { sealed: string }> } }).recallCache;
      const held = (): number => [...copy.cells.values()].reduce((n, x) => n + copy.sealedOf.get(x)!.sealed.length, 0);
      const text = (i: number): string => `memory ${i} `.padEnd(1_000, '.');
      for (let i = 0; i < 10; i++) await c.remember(text(i));
      copy.maxChars = held(); // exactly what is there
      for (const hold of ['holdList', 'holdPointers'] as const) {
        const n = (await session(ep, 'none').recall()).length;
        ep[hold] = async () => {
          ep[hold] = undefined;
          for (let i = 10; i < 14; i++) await c.remember(text(i));
          assert.ok(held() > copy.maxChars, 'setup: past the bound while the search is on its way');
        };
        const r = await c.recallWithShared('"memory 0 "');
        assert.deepEqual([r.cells.length, r.searched >= n, r.complete], [1, true, true], hold);
        assert.ok(held() <= copy.maxChars, 'and once it has its answer the bound holds again');
      }
      for (let i = 0; i < 5; i++) {
        await c.remember(text(i));
        assert.ok(held() <= copy.maxChars, 'after a save, with no search on its way');
      }
    } finally {
      await ep.close();
    }
  });
});

describe('an endpoint that knows no steps', () => {
  it('is read by count: eight, then twice as many while they fit; each memory once', async () => {
    const ep = await copyEndpoint();
    ep.steps = false;
    try {
      const ids = await elsewhere(ep, 60);
      const c = session(ep, newPath());
      const found = await c.recallWithShared();
      assert.deepEqual(found.cells.map((x) => x.cellId), [...ids].sort(), 'in the order the endpoint names them');
      assert.deepEqual([found.complete, sizes(ep.log), ep.reads()], [true, [0, 8, 16, 32, 4], 60], 'the order first, which reads nothing');
      const before = ep.log.length;
      assert.equal((await c.recall()).length, 60);
      assert.deepEqual(ep.log.slice(before), ['list', 'delta(60)+'], 'nothing to read: the list, and what others share');
    } finally {
      await ep.close();
    }
  });

  it('halves an answer too large for this client, and keeps what came before', async () => {
    const ep = await copyEndpoint();
    ep.steps = false;
    try {
      await elsewhere(ep, 60);
      const c = session(ep, newPath());
      const service = c as unknown as { call: (m: string, p: { knownCellIds?: string[] }, s?: object) => Promise<unknown> };
      const call = service.call.bind(c);
      service.call = async (m, p, s) => {
        if (p.knownCellIds !== undefined && 60 - p.knownCellIds.length > 20) throw new SaihmEndpointError(0, 'response_too_large', 'too large');
        return call(m, p, s);
      };
      assert.equal((await c.recall()).length, 60);
      assert.deepEqual([sizes(ep.log), ep.reads()], [[0, 8, 16, 16, 20], 60], 'eight, sixteen, thirty-two refused, sixteen, and the last twenty');
    } finally {
      await ep.close();
    }
  });

  it('and one whose steps are switched off after it listed is read by count from there', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 10);
      ep.holdList = async () => void (ep.steps = false);
      const found = await session(ep, newPath()).recallWithShared();
      assert.deepEqual([found.cells.length, found.complete, ep.reads()], [10, true, 10]);
    } finally {
      await ep.close();
    }
  });
});

describe('the decisions', () => {
  it('the size of a step: twice after a quick one, the same after a slow one, half after one that failed', () => {
    const s = new StepSize();
    const taken = (): [number, number] => [s.maxBytes, s.memories];
    assert.deepEqual(taken(), [FIRST_STEP_BYTES, 8]);
    s.came(QUICK_STEP_MS, 100);
    assert.deepEqual(taken(), [2 * FIRST_STEP_BYTES, 16]);
    s.came(QUICK_STEP_MS + 1, 100);
    assert.deepEqual(taken(), [2 * FIRST_STEP_BYTES, 16]);
    s.came(10, MAX_STEP_BYTES / 2 + 1);
    assert.deepEqual(taken(), [4 * FIRST_STEP_BYTES, 16], 'by count, only while twice as much would still have fitted');
    for (let i = 0; i < 20; i++) s.came(10, 100);
    assert.deepEqual(taken(), [MAX_STEP_BYTES, MAX_STEP_IDS]);
    assert.equal(s.failed(), true);
    assert.deepEqual(taken(), [MAX_STEP_BYTES / 2, MAX_STEP_IDS / 2]);
    for (let i = 0; i < 30; i++) s.failed();
    assert.deepEqual([...taken(), s.failed()], [LEAST_STEP_BYTES, 1, false]);
    const small = new StepSize(1);
    small.came(1, 1);
    assert.deepEqual([small.maxBytes, small.failed(), small.maxBytes], [1, true, 1], 'never more than the endpoint gives');
  });

  it('an offer this client cannot use is none; what is left is a decimal, or null for no limit', () => {
    const ok = { v: [1], maxBytes: 8_388_608, tier: 'PRO', left: '7' };
    assert.deepEqual(stepsOfferOf({ steps: ok }), { maxBytes: 8_388_608, tier: 'PRO', left: 7n });
    assert.deepEqual(stepsOfferOf({ steps: { ...ok, left: null, tier: 1 } }), { maxBytes: 8_388_608, tier: undefined, left: null });
    for (const left of [undefined, 7, '-1', '7x', '', '123456789012345678901']) assert.equal(stepsOfferOf({ steps: { ...ok, left } })?.left, undefined, String(left));
    for (const steps of [undefined, null, 1, [], { ...ok, v: [2] }, { ...ok, v: 1 }, { ...ok, maxBytes: 0 }, { ...ok, maxBytes: 1.5 }, { ...ok, maxBytes: '1' }]) assert.equal(stepsOfferOf({ steps }), undefined);
    for (const page of [null, undefined, 1, Object.create({ steps: ok })]) assert.equal(stepsOfferOf(page), undefined);
  });

  it('a page of the list as the answer to a step means that the endpoint knows none', () => {
    assert.equal(stepAnswerFrom({ mode: 'list', cells: [], next: null }, new Set(['a']), Error), null);
  });
});
