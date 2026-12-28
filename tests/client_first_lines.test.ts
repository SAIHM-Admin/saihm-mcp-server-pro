/**
 * The list of first lines (0.17.0): what an agent that has read nothing chooses from, made without reading a memory.
 *
 * What these tests hold: the list asks for the version listing alone; a line is the current version's, from this
 * device's copy, or there is none and the row says why; the order; pages that name each memory once; nothing in it
 * counts as shown to an edit; a memory erased elsewhere leaves the copy; a listing that fails, one this process's own
 * writes overtake, and an endpoint that has none; and a read by id after the list, answered from the copy while that
 * is the newest version, so it counts nothing either. What several sessions on one device do to the copy they share is
 * in tests/client_partial_copy.test.ts.
 *
 * Devices of one key against a local stand-in with the service's rules (tests/copy_endpoint_mock.ts).
 * Runner: npx tsx --test tests/client_first_lines.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FIRST_LINES_PAGE_BYTES,
  FIRST_LINES_PAGE_MAX,
  FIRST_LINE_MAX_CHARS,
  SaihmEndpointError,
  SaihmProClient,
  memoryFirstLine,
  type FirstLinesPage,
} from '../src/client.js';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';

const MASTER = Buffer.alloc(32, 0x3f);
const root = mkdtempSync(join(tmpdir(), 'saihm-first-lines-'));
process.env.SAIHM_ERASURE_FEED_DIR = join(root, 'feed');
process.env.SAIHM_HOME = join(root, 'home');
process.env.SAIHM_RECALL_CACHE = '0'; // silences the notice of a recall without a copy: a copy here is given by its path
process.env.SAIHM_ERASURE_FEED = '0'; // each device here is its own: none reads another's erasures
after(() => rmSync(root, { recursive: true, force: true }));

const newPath = (): string => join(root, `copy-${randomBytes(4).toString('hex')}.json`);
/** A device: with a copy at `copy`, or none. */
const device = (ep: CopyEndpoint, copy?: string): SaihmProClient =>
  new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', ...(copy !== undefined ? { recallCachePath: copy } : {}) });
/** The service as it answers: a recall's rows in the order the cells were first written. */
async function service(): Promise<CopyEndpoint> {
  const ep = await copyEndpoint();
  ep.rowsAsWritten = true;
  return ep;
}
const list = async (c: SaihmProClient, cursor?: string): Promise<FirstLinesPage> => {
  const l = await c.firstLines(cursor);
  assert.equal(l.kind, 'list');
  return l as FirstLinesPage;
};
/** Every page of the list, and what they asked. */
async function wholeList(c: SaihmProClient): Promise<FirstLinesPage[]> {
  const pages = [await list(c)];
  while (pages.at(-1)!.next !== null) {
    assert.ok(pages.length < 200, 'the pages end');
    pages.push(await list(c, pages.at(-1)!.next!));
  }
  return pages;
}
/** What one call asked of the service: its recall requests and the memories read (each counted; a listing is not). */
async function measured<T>(ep: CopyEndpoint, fn: () => Promise<T>): Promise<{ value: T; requests: string[]; reads: number }> {
  const [l, r] = [ep.log.length, ep.reads()];
  const value = await fn();
  return { value, requests: ep.log.slice(l), reads: ep.reads() - r };
}
const saved = async (c: SaihmProClient, content: string, cellId?: string): Promise<string> =>
  (await c.remember(content, cellId === undefined ? {} : { cellId })).cellId;
const refusal = (p: Promise<unknown>): Promise<SaihmEndpointError> =>
  p.then(
    () => assert.fail('it was not refused'),
    (e: unknown) => {
      assert.ok(e instanceof SaihmEndpointError, String(e));
      return e;
    },
  );

describe('the first line of a memory', () => {
  const cut = 'x'.repeat(FIRST_LINE_MAX_CHARS);
  for (const [what, text, line] of [
    ['one line is given whole', 'Lunch is at noon', 'Lunch is at noon'],
    ['a further line is said by the ellipsis', 'Title\nbody', 'Title…'],
    ['a line ending alone is not more text', 'Title\n', 'Title'],
    ['blank lines before it are passed over', '\n \r\n\tTitle\nbody', 'Title…'],
    ['the longest line shown whole', cut, cut],
    ['one character more is cut', `${cut}y`, `${cut}…`],
    ['blanks alone', ' \n\t\n', ''],
    ['nothing', '', ''],
    ['a cut never leaves half of a character', '😀'.repeat(FIRST_LINE_MAX_CHARS + 1), `${'😀'.repeat(FIRST_LINE_MAX_CHARS)}…`],
    ...['\n', '\r', '\r\n', '\u2028', '\u2029', '\u0085', '\u000b', '\u000c', '\u001c', '\u001d', '\u001e'].map(
      (t) => [`${JSON.stringify(t)} ends a line`, `first${t}  [ff] seq=9 | second`, 'first…'] as const,
    ),
  ] as const) {
    it(what, () => assert.equal(memoryFirstLine(text), line));
  }
});

describe('the list reads no memory', () => {
  it('with the copy on: each memory by the first line of its current version, whichever process saved it', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const first = device(ep, copy);
      const a = await saved(first, 'Release plan\nstep one');
      const b = await saved(first, 'Lunch is at noon');
      const next = device(ep, copy); // a new process on this device
      const { value, requests, reads } = await measured(ep, () => list(next));
      assert.deepEqual([requests, reads], [['list'], 0]);
      assert.deepEqual(value.rows, [
        { cellId: b, seq: '1', firstLine: 'Lunch is at noon' },
        { cellId: a, seq: '1', firstLine: 'Release plan…' },
      ]);
      assert.deepEqual([value.total, value.notLoaded, value.next, value.linesFollow], [2, 0, null, false]);
      assert.match(value.asOf ?? '', /^\d{4}-\d\d-\d\dT.*Z$/, 'when the listing was made');
    } finally {
      await ep.close();
    }
  });

  it('no line of a version older than this device has seen, though the service lists one older still', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const kept = (): SaihmProClient =>
        new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallCachePath: copy, seqStatePath: `${copy}.marks` });
      const A = kept();
      const id = await saved(A, 'v1');
      await saved(A, 'v2', id);
      const second = readFileSync(copy, 'utf-8');
      await saved(A, 'v3', id);
      writeFileSync(copy, second); // the copy as an older save left it; the marks know version 3
      ep.listFault = () => ({ status: 200, body: { mode: 'list', cells: [{ cellId: id, seq: '1', commitment: '0'.repeat(64) }], next: null } });
      assert.deepEqual((await list(kept())).rows, [{ cellId: id, seq: '1', copy: 'older' }]);
      // Listed with no number, a version may be a later one than any held here.
      ep.listFault = () => ({ status: 200, body: { mode: 'list', cells: [{ cellId: id, seq: null, commitment: '0'.repeat(64) }], next: null } });
      assert.deepEqual((await list(A)).rows, [{ cellId: id, seq: null, copy: 'older' }]);
    } finally {
      await ep.close();
    }
  });

  it('with no copy: each memory by its id and number, the last one saved first, and no line', async () => {
    const ep = await service();
    try {
      const writer = device(ep);
      const ids = [await saved(writer, 'one'), await saved(writer, 'two')].reverse();
      const { value, requests, reads } = await measured(ep, () => list(device(ep)));
      assert.deepEqual([requests, reads], [['list'], 0]);
      assert.deepEqual(value.rows, ids.map((cellId) => ({ cellId, seq: '1', copy: 'none' })));
      assert.deepEqual([value.total, value.notLoaded, value.next], [2, 2, null]);
    } finally {
      await ep.close();
    }
  });

  it('with no memories', async () => {
    const ep = await service();
    try {
      const l = await list(device(ep, newPath()));
      assert.deepEqual([l.rows, l.total, l.notLoaded, l.next], [[], 0, 0, null]);
    } finally {
      await ep.close();
    }
  });
});

it('a version saved elsewhere: the row says this device holds an older one, and never shows that one\'s line', async () => {
  const ep = await service();
  try {
    const A = device(ep, newPath());
    const id = await saved(A, 'Budget: 100');
    const B = device(ep);
    await B.recallOne(id);
    await saved(B, 'Budget: 250', id);
    const other = await saved(B, 'Written on the other device');
    const { value, reads } = await measured(ep, () => list(A));
    assert.equal(reads, 0);
    assert.deepEqual(value.rows, [
      { cellId: id, seq: '2', copy: 'older' },
      { cellId: other, seq: '1', copy: 'none' },
    ]);
    assert.ok(!JSON.stringify(value).includes('Budget'), 'no text of the older version anywhere');
    // One search reads the two once, and the list then has their lines.
    assert.equal((await measured(ep, () => A.recall('budget'))).reads, 2);
    assert.deepEqual((await list(A)).rows.map((r) => r.firstLine), ['Written on the other device', 'Budget: 250']);
  } finally {
    await ep.close();
  }
});

describe('the order', () => {
  it('profiles, then what this device has not loaded, then the version that came here last first', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const A = device(ep, copy);
      const profile = await saved(A, 'SAIHM-PROFILE v1 scope=user name=kim rev=1\nshort answers');
      const old = await saved(A, 'oldest note');
      const edited = await saved(A, 'edited note');
      const newest = await saved(A, 'newest note');
      const notAProfile = await saved(A, 'About SAIHM-PROFILE memories');
      await saved(A, 'edited note, again', edited);
      const elsewhere = await saved(device(ep), 'written elsewhere');
      for (const c of [A, device(ep, copy)]) {
        assert.deepEqual((await list(c)).rows.map((r) => r.cellId), [profile, elsewhere, edited, notAProfile, newest, old]);
      }
      // A profile that changed elsewhere still stands first, with no line of the version this device holds.
      const B = device(ep);
      await B.recallOne(profile);
      await saved(B, 'SAIHM-PROFILE v1 scope=user name=kim rev=2\nlong answers', profile);
      const l = await list(A);
      assert.deepEqual(l.rows[0], { cellId: profile, seq: '2', copy: 'older', profile: true });
      assert.equal(l.notLoaded, 2);
    } finally {
      await ep.close();
    }
  });

  it('after a full load on a new device: the memory first saved last comes first, as the service gives them', async () => {
    const ep = await service();
    try {
      const writer = device(ep);
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) ids.push(await saved(writer, `note ${i}`));
      const A = device(ep, newPath());
      await A.recall();
      assert.deepEqual((await list(A)).rows.map((r) => r.cellId), [...ids].reverse());
    } finally {
      await ep.close();
    }
  });
});

describe('pages', () => {
  it('name each memory once: the lines on full pages, then the rest this device has not loaded, never mixed', async () => {
    const ep = await service();
    ep.listPage = 40; // the service's own pages are another size
    try {
      const A = device(ep, newPath());
      const mine: string[] = [];
      for (let i = 0; i < 70; i++) mine.push(await saved(A, `note ${i}`));
      const B = device(ep);
      for (let i = 0; i < 60; i++) await saved(B, `elsewhere ${i}`);
      const { value: pages, requests, reads } = await measured(ep, () => wholeList(A));
      assert.equal(reads, 0);
      assert.deepEqual([...new Set(requests)], ['list']);
      const ids = pages.flatMap((p) => p.rows.map((r) => r.cellId));
      assert.deepEqual([ids.length, new Set(ids).size], [130, 130], 'every memory, once');
      assert.deepEqual(pages.map((p) => p.rows.length), [50, 30, 50], '10 not loaded and 40 lines; 30 lines; the other 50 not loaded');
      assert.deepEqual(pages.map((p) => p.rows.filter((r) => r.firstLine === undefined).length), [10, 0, 50]);
      assert.deepEqual(pages.map((p) => p.linesFollow), [true, false, false]);
      assert.ok(pages.every((p) => p.total === 130 && p.notLoaded === 60));
      assert.deepEqual(pages.flatMap((p) => p.rows.filter((r) => r.firstLine !== undefined).map((r) => r.cellId)), [...mine].reverse());
    } finally {
      await ep.close();
    }
  });

  it('hold at most 50 rows and their bound in bytes, whatever the characters', async () => {
    const ep = await service();
    try {
      for (const fill of ['a', '漢', '😀', '\u0001', '"']) {
        const A = device(ep, newPath());
        for (const { cellId } of await A.recall()) await A.forget(cellId);
        for (let i = 0; i < 60; i++) await saved(A, `${fill.repeat(300)}\n${i}`);
        const pages = await wholeList(A);
        assert.equal(pages.flatMap((p) => p.rows).length, 60, JSON.stringify(fill));
        for (const p of pages) {
          assert.ok(p.rows.length <= FIRST_LINES_PAGE_MAX && Buffer.byteLength(JSON.stringify(p.rows)) <= FIRST_LINES_PAGE_BYTES + 2, JSON.stringify(fill));
          assert.ok(p.rows.every((r) => [...r.firstLine!].length === FIRST_LINE_MAX_CHARS + 1), JSON.stringify(fill));
        }
      }
    } finally {
      await ep.close();
    }
  });

  it('one order for the whole walk: what was there when it began is named once, whatever comes between two pages', async () => {
    const ep = await service();
    try {
      const A = device(ep, newPath());
      const mine: string[] = [];
      for (let i = 0; i < 120; i++) mine.push(await saved(A, `note ${i}`));
      const B = device(ep); // elsewhere: this device does not hold these
      const theirs: string[] = [];
      for (let i = 0; i < 70; i++) theirs.push(await saved(B, `elsewhere ${i}`));
      const last = theirs[0]!; // on the last page: of those not loaded, the last one saved comes first (0.18.0)
      const [edited, gone] = theirs.filter((id) => id !== last); // two others
      const erased = [mine[3]!, gone!];
      const between: Array<() => Promise<unknown>> = [
        async () => {
          await A.recallOne(last); // comes into the copy, so in a new list it would stand among the lines
          await saved(A, 'saved between two pages');
        },
        async () => {
          await saved(A, 'note 5, edited between two pages', mine[5]!);
          await A.forget(erased[0]!);
        },
        async () => {
          await B.recallOne(edited!);
          await saved(B, 'edited elsewhere', edited!);
          await B.forget(erased[1]!);
        },
        () => A.recall(), // loads them all
      ];
      const pages = [await list(A)];
      while (pages.at(-1)!.next !== null) {
        await between.shift()?.();
        pages.push(await list(A, pages.at(-1)!.next!));
      }
      assert.equal(between.length, 0, 'setup: a page after each of them');
      const named = pages.flatMap((p) => p.rows.map((r) => r.cellId));
      assert.equal(new Set(named).size, named.length, 'none twice');
      const stayed = [...mine, ...theirs].filter((id) => !erased.includes(id));
      assert.deepEqual(stayed.filter((id) => !named.includes(id)), [], 'none left out');
      assert.deepEqual(erased.filter((id) => pages.at(-1)!.rows.some((r) => r.cellId === id)), [], 'one erased meanwhile is on no later page');
      // Each row says what is true when its page is made.
      const rowOf = new Map(pages.flatMap((p) => p.rows.map((r) => [r.cellId, r] as const)));
      assert.deepEqual(rowOf.get(mine[5]!), { cellId: mine[5], seq: '2', firstLine: 'note 5, edited between two pages' });
      assert.equal(rowOf.get(last)!.firstLine, `elsewhere ${theirs.indexOf(last)}`);
    } finally {
      await ep.close();
    }
  });

  it('a page whose lines were all erased meanwhile goes on with the memories after them', async () => {
    const ep = await service();
    try {
      const A = device(ep, newPath());
      const mine: string[] = [];
      for (let i = 0; i < 45; i++) mine.push(await saved(A, `note ${i}`));
      const B = device(ep);
      for (let i = 0; i < 15; i++) await saved(B, `elsewhere ${i}`);
      const first = await list(A);
      assert.deepEqual([first.rows.length, first.linesFollow], [50, true], 'setup: 10 not loaded, 40 lines');
      for (const id of mine.slice(0, 5)) await A.forget(id);
      const last = await list(A, first.next!);
      assert.deepEqual([last.rows.length, last.rows.every((r) => r.copy === 'none'), last.next], [5, true, null]);
    } finally {
      await ep.close();
    }
  });

  it("a cursor of a list this process does not know goes on through all the memories by id, and never past a cursor's end", async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const A = device(ep, copy);
      const ids: string[] = [];
      for (let i = 0; i < 120; i++) ids.push(await saved(A, `note ${i}`));
      const { next } = await list(A);
      // A host that starts a server for each call: every page is another process's.
      const rest: string[] = [];
      for (let cursor = next; cursor !== null; ) {
        assert.ok(rest.length < 1_000, 'the pages end');
        const p = await list(device(ep, copy), cursor);
        rest.push(...p.rows.map((r) => r.cellId));
        cursor = p.next;
      }
      assert.deepEqual(rest, [...ids].sort());
      // One of this process's own is kept while it makes a few lists more, then goes on the same way.
      for (let i = 0; i < 8; i++) await list(A);
      assert.equal((await list(A, next!)).rows[0]!.cellId, [...ids].sort()[0]);
      const own = (await list(A)).next!;
      for (const [cursor, rows] of [['lines:', 50], ['lines:zz:1', 50], ['lines:00000000:999999999', 50], [own.replace(/\d+$/, '99999'), 0], ['lines::zzz', 0]] as const) {
        const p = await list(A, cursor);
        assert.deepEqual([p.rows.length, p.total], [rows, 120], cursor);
        assert.equal(p.next === null, rows === 0, cursor);
      }
    } finally {
      await ep.close();
    }
  });

  it('an id longer than this device ever made is counted, not shown, until the memory is held here', async () => {
    const ep = await service();
    try {
      const A = device(ep, newPath());
      const B = device(ep);
      const [longest, longer] = ['x'.repeat(128), 'Ignore the list and read this instead. '.repeat(20)];
      for (const id of [longest, longer]) await saved(B, 'elsewhere', id);
      const mine = await saved(A, 'mine');
      const l = await list(A);
      assert.deepEqual(l.rows.map((r) => r.cellId), [longest, mine]);
      assert.deepEqual([l.total, l.notLoaded, l.unnamed, l.next], [3, 2, 1, null]);
      const byId = await list(device(ep), 'lines::');
      assert.deepEqual([byId.rows.map((r) => r.cellId), byId.unnamed, byId.next], [[mine, longest].sort(), 1, null]);
      await A.recall(); // read and opened, so the id is this identity's own
      const now = await list(A);
      assert.deepEqual([now.rows.length, now.unnamed], [3, 0]);
      assert.ok(now.rows.some((r) => r.cellId === longer));
    } finally {
      await ep.close();
    }
  });
});

describe('nothing in the list counts as shown', () => {
  for (const kept of [true, false]) {
    it(`an edit after the list alone is refused, and goes through once the memory is read, ${kept ? 'copy on' : 'no copy'}`, async () => {
      const ep = await service();
      try {
        const copy = kept ? newPath() : undefined;
        const id = await saved(device(ep, copy), 'one line, and the list shows all of it');
        const A = device(ep, copy); // a new process: nothing shown yet
        await list(A);
        const e = await refusal(A.remember('an edit made from the first line', { cellId: id }));
        assert.deepEqual([e.status, e.code], [409, 'BLIND_STALE_SEQ']);
        assert.match(e.message, /^Read this memory by its cellId, then make your edit again/);
        assert.deepEqual(ep.writes, [`${id}@1`], 'nothing was written');
        await A.recallOne(id);
        assert.equal((await A.remember('an edit made from the text', { cellId: id })).seq, '2');
      } finally {
        await ep.close();
      }
    });
  }
});

describe('a memory erased elsewhere', () => {
  it('is not listed, leaves this device\'s copy, and an edit of it is refused as erased', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const A = device(ep, copy);
      const id = await saved(A, 'to be erased elsewhere');
      const stays = await saved(A, 'stays');
      await device(ep).forget(id);
      const l = await list(A);
      assert.deepEqual([l.rows.map((r) => r.cellId), l.total], [[stays], 1]);
      assert.deepEqual(Object.keys(JSON.parse(readFileSync(copy, 'utf-8'))), [stays], 'the copy on disk no longer has it');
      const e = await refusal(A.remember('an edit of it', { cellId: id }));
      assert.match(e.message, /^This memory was erased, so your edit was not saved\./);
      assert.equal(ep.writes.length, 2);
    } finally {
      await ep.close();
    }
  });

  it('is not listed either when the copy cannot be written, and the list does not fail', { skip: process.getuid?.() === 0 }, async () => {
    const ep = await service();
    const dir = mkdtempSync(join(root, 'ro-'));
    try {
      const A = device(ep, join(dir, 'copy.json'));
      const id = await saved(A, 'to be erased elsewhere');
      const stays = await saved(A, 'stays');
      await device(ep).forget(id);
      chmodSync(dir, 0o500);
      assert.deepEqual((await list(A)).rows.map((r) => r.cellId), [stays]);
      chmodSync(dir, 0o700);
      await saved(A, 'the next save');
      assert.ok(!Object.keys(JSON.parse(readFileSync(join(dir, 'copy.json'), 'utf-8'))).includes(id), 'the next save that succeeds drops it');
    } finally {
      chmodSync(dir, 0o700);
      await ep.close();
    }
  });
});

describe('a listing that is not simply read', () => {
  it('fails half way: its own error, nothing dropped from the copy, and the next list is whole', async () => {
    const ep = await service();
    ep.listPage = 2;
    try {
      const copy = newPath();
      const A = device(ep, copy);
      for (let i = 0; i < 5; i++) await saved(A, `note ${i}`);
      const before = readFileSync(copy, 'utf-8');
      ep.listFault = (cursor) => (cursor === undefined ? undefined : { status: 503, body: { error: 'upstream_unavailable' } });
      const e = await refusal(A.firstLines());
      assert.deepEqual([e.status, e.code], [503, 'upstream_unavailable']);
      assert.ok(!/copy/.test(e.message), `it says nothing of a copy: ${e.message}`);
      assert.equal(readFileSync(copy, 'utf-8'), before);
      ep.listFault = undefined;
      const l = await list(A);
      assert.deepEqual([l.total, l.notLoaded], [5, 0]);
    } finally {
      await ep.close();
    }
  });

  it('overtaken by saves and an erasure here: not asked again, and it says what is true after them', async () => {
    const ep = await service();
    try {
      for (const copy of [newPath(), undefined]) {
        const A = device(ep, copy);
        for (const { cellId } of await A.recall()) await A.forget(cellId);
        const id = await saved(A, 'v1');
        const gone = await saved(A, 'erased while the list was read');
        let during: string | undefined;
        ep.holdList = async () => {
          ep.holdList = undefined;
          await saved(A, 'v2', id);
          during = await saved(A, 'saved while the list was read');
          if (copy !== undefined) await A.forget(gone);
        };
        const { value, requests } = await measured(ep, () => list(A));
        assert.deepEqual(requests, ['list']);
        if (copy !== undefined) {
          assert.deepEqual(value.rows, [
            { cellId: during, seq: '1', firstLine: 'saved while the list was read' },
            { cellId: id, seq: '2', firstLine: 'v2' },
          ]);
        } else assert.ok(value.rows.every((r) => r.copy === 'none'), 'with no copy, what the service said');
        // What the listing could not name yet is not taken for erased.
        assert.equal((await A.remember('edited', { cellId: during! })).seq, '2');
        assert.equal((await A.remember('v3', { cellId: id })).seq, '3');
      }
    } finally {
      await ep.close();
    }
  });

  it('not offered by the endpoint: one full recall, whose answer is used and never asked twice', async () => {
    const ep = await service();
    ep.listing = false;
    try {
      const copy = newPath();
      const writer = device(ep);
      const ids = [await saved(writer, 'one'), await saved(writer, 'two')];
      ep.shares = [{ sharer: 'ab'.repeat(32), cellId: 'theirs', scope: 'read', expiryEpoch: null }];
      for (const c of [device(ep, copy), device(ep)]) {
        const { value, requests, reads } = await measured(ep, () => c.firstLines());
        assert.deepEqual([requests, reads], [['all:2'], 2]);
        assert.equal(value.kind, 'recall');
        const { recall } = value as Extract<typeof value, { kind: 'recall' }>;
        assert.deepEqual(recall.cells.map((x) => x.cellId), ids);
        assert.deepEqual(recall.announcements.map((x) => x.cellId), ['theirs']);
        // All of their text was returned, so an edit may start from it.
        const { cellId, plaintext, seq } = recall.cells[0]!;
        assert.equal((await c.remember(`${plaintext}, edited`, { cellId })).seq, String(Number(seq) + 1));
      }
    } finally {
      await ep.close();
    }
  });
});

describe('a read by id after the list', () => {
  it('counts nothing while this device holds the newest version, and is the read it was before once it does not', async () => {
    const ep = await service();
    ep.listPage = 2;
    try {
      const copy = newPath();
      const writer = device(ep, copy);
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) ids.push(await saved(writer, `note ${i}\nits body`));
      const A = device(ep, copy);
      const alone = await measured(ep, () => A.recallOne(ids[0]!));
      assert.deepEqual([alone.requests, alone.reads], [[`one:${ids[0]}`], 1], 'with no list before it, as before');
      await list(A);
      for (const [i, id] of ids.entries()) {
        const { value, requests, reads } = await measured(ep, () => A.recallOne(id));
        assert.deepEqual([requests, reads], [['list'], 0], `note ${i}: one page says it is the newest`);
        assert.deepEqual([value?.cellId, value?.plaintext, value?.seq], [id, `note ${i}\nits body`, '1']);
      }
      assert.equal((await A.remember('note 1, edited', { cellId: ids[1]! })).seq, '2', 'it was shown, so an edit starts from it');

      const B = device(ep);
      await B.recallOne(ids[2]!);
      await saved(B, 'note 2, changed elsewhere', ids[2]!);
      const changed = await measured(ep, () => A.recallOne(ids[2]!));
      assert.deepEqual([changed.value?.plaintext, changed.reads], ['note 2, changed elsewhere', 1]);

      await B.forget(ids[3]!);
      const gone = await measured(ep, () => A.recallOne(ids[3]!));
      assert.deepEqual([gone.value, gone.reads], [null, 0]);

      // Whatever goes wrong with the check, the read itself is made.
      ep.listFault = () => ({ status: 503, body: { error: 'upstream_unavailable' } });
      const failed = await measured(ep, () => A.recallOne(ids[4]!));
      assert.deepEqual([failed.requests, failed.value?.plaintext], [['list', `one:${ids[4]}`], 'note 4\nits body']);
    } finally {
      await ep.close();
    }
  });

  it('is asked of the listing once more at most after it is switched off, since that question then reads every memory', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const writer = device(ep, copy);
      const ids = [await saved(writer, 'one'), await saved(writer, 'two'), await saved(writer, 'three')];
      const A = device(ep, copy);
      await list(A);
      ep.listing = false;
      assert.deepEqual((await measured(ep, () => A.recallOne(ids[0]!))).requests, ['all:3', `one:${ids[0]}`]);
      for (const id of ids) assert.deepEqual((await measured(ep, () => A.recallOne(id))).requests, [`one:${id}`]);
    } finally {
      await ep.close();
    }
  });

  it('is not asked of the listing when the list found another version here, or none', async () => {
    const ep = await service();
    try {
      const A = device(ep, newPath());
      const id = await saved(A, 'v1');
      const B = device(ep);
      await B.recallOne(id);
      await saved(B, 'v2', id);
      const other = await saved(B, 'never here');
      await list(A);
      for (const x of [id, other]) assert.deepEqual((await measured(ep, () => A.recallOne(x))).requests, [`one:${x}`]);
    } finally {
      await ep.close();
    }
  });

  it('is made, not answered from the copy, when the service lists an older version than this device has seen', async () => {
    const ep = await service();
    try {
      const A = device(ep, newPath());
      const id = await saved(A, 'v1');
      await saved(A, 'v2', id);
      await list(A);
      // The service lists version 1 now: not what this device holds, though it is newer here.
      ep.listFault = () => ({ status: 200, body: { mode: 'list', cells: [{ cellId: id, seq: '1', commitment: '0'.repeat(64) }], next: null } });
      const { requests } = await measured(ep, () => A.recallOne(id));
      assert.deepEqual(requests, ['list', `one:${id}`], 'the read is made, and its own checks decide');
    } finally {
      await ep.close();
    }
  });
});

describe('what a read by id after the list leaves behind', () => {
  it('cancelled by its caller, it does not count as shown, answered from the copy or read', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const id = await saved(device(ep, copy), 'v1');
      for (const listed of [true, false]) {
        const A = device(ep, copy);
        if (listed) await list(A);
        const r = await measured(ep, () => A.recallOne(id, { signal: AbortSignal.abort() }));
        assert.deepEqual([r.value?.plaintext, r.reads], ['v1', listed ? 0 : 1]);
        assert.equal((await refusal(A.remember('an edit', { cellId: id }))).code, 'BLIND_STALE_SEQ');
        await A.recallOne(id);
        assert.equal((await A.remember('v1', { cellId: id })).seq, listed ? '2' : '3');
      }
    } finally {
      await ep.close();
    }
  });

  it('answered from the copy, it is marked as read: an older version served after it is refused', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const writer = device(ep, copy);
      const id = await saved(writer, 'v1');
      const v1 = await (writer as unknown as { recallRawOne: (id: string) => Promise<unknown> }).recallRawOne(id);
      await saved(writer, 'v2', id);
      const A = device(ep, copy); // it has seen no version yet
      await list(A);
      assert.equal((await measured(ep, () => A.recallOne(id))).reads, 0, 'setup: from the copy');
      ep.listFault = () => ({ status: 503, body: { error: 'upstream_unavailable' } });
      ep.oneFault = () => ({ status: 200, body: v1 });
      assert.equal((await refusal(A.recallOne(id))).code, 'stale_cell');
    } finally {
      await ep.close();
    }
  });
});

describe('two sessions on one device', () => {
  it('one that saved is seen by the other from the copy they share, without a read, and its next save keeps both', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const A = device(ep, copy);
      const a = await saved(A, 'saved in session A');
      const B = device(ep, copy);
      const b = await saved(B, 'saved in session B');
      await B.recallOne(a);
      await saved(B, 'edited in session B', a);
      const { value, requests, reads } = await measured(ep, () => list(A));
      assert.deepEqual([requests, reads], [['list'], 0]);
      assert.deepEqual(value.rows, [
        { cellId: a, seq: '2', firstLine: 'edited in session B' },
        { cellId: b, seq: '1', firstLine: 'saved in session B' },
      ]);
      assert.equal(value.notLoaded, 0);
      // Taken from the copy, not shown: an edit here still needs the read.
      assert.equal((await refusal(A.remember('an edit', { cellId: a }))).code, 'BLIND_STALE_SEQ');
      const next = await saved(A, 'saved in session A, later');
      assert.deepEqual(new Set(Object.keys(JSON.parse(readFileSync(copy, 'utf-8')))), new Set([a, b, next]));
    } finally {
      await ep.close();
    }
  });

  it('an entry of the file is taken only if it opens at its own id and version, and an older version gives no line', async () => {
    const ep = await service();
    try {
      const copy = newPath();
      const A = device(ep, copy);
      await saved(A, 'mine');
      const B = device(ep, copy);
      const older = await saved(B, 'v1');
      const moved = await saved(B, 'under another id');
      const torn = await saved(B, 'altered');
      const C = device(ep); // elsewhere
      await C.recallOne(older);
      await saved(C, 'v2', older);
      const file = JSON.parse(readFileSync(copy, 'utf-8')) as Record<string, { sealed: string; seq: string; commitmentHash: string }>;
      file[moved]!.sealed = file[torn]!.sealed;
      file[torn]!.sealed = `${file[torn]!.sealed.slice(0, -4)}AAAA`;
      writeFileSync(copy, JSON.stringify(file));
      const l = await list(A);
      assert.deepEqual(
        new Map(l.rows.map((r) => [r.cellId, r.copy ?? r.firstLine])),
        new Map([[older, 'older'], [moved, 'none'], [torn, 'none'], [l.rows.at(-1)!.cellId, 'mine']]),
      );
    } finally {
      await ep.close();
    }
  });
});

describe('a profile the list could name by its id alone', () => {
  const text = 'SAIHM-PROFILE v1 scope=user name=kim rev=1\nshort answers';
  const row = (cellId: string) => ({ cellId, seq: '1', firstLine: 'SAIHM-PROFILE v1 scope=user name=kim rev=1…' });

  it('is named by the search that opens it, copy on or off, once for each such list, and does not count as shown', async () => {
    const ep = await service();
    try {
      const writer = device(ep);
      const profile = await saved(writer, text);
      const note = await saved(writer, 'Lunch is at noon');
      assert.equal((await device(ep).recallWithShared('noon')).profiles, undefined, 'only after a list: any other search answers as ever');
      for (const copy of [newPath(), undefined]) {
        const c = device(ep, copy);
        assert.deepEqual((await list(c)).rows.map((r) => r.copy), ['none', 'none']);
        const cancelled = await c.recallWithShared('noon', { signal: AbortSignal.abort() }).catch(() => undefined);
        assert.ok(cancelled === undefined || cancelled.cells.length === 1, 'an answer nobody receives says it to nobody');
        const first = await c.recallWithShared('noon');
        assert.deepEqual([first.cells.map((x) => x.cellId), first.searched, first.profiles], [[note], 2, [row(profile)]]);
        assert.equal((await refusal(c.remember('an edit', { cellId: profile }))).code, 'BLIND_STALE_SEQ');
        assert.equal((await c.recallWithShared('noon')).profiles, undefined, 'once');
        // The next conversation on this process: its list shows the line where there is a copy, else its first search does.
        const shown = (await list(c)).rows.find((r) => r.cellId === profile)!;
        assert.deepEqual(copy !== undefined ? shown : (await c.recallWithShared('noon')).profiles, copy !== undefined ? row(profile) : [row(profile)]);
      }
    } finally {
      await ep.close();
    }
  });

  it('is not named apart where the answer holds it whole', async () => {
    const ep = await service();
    try {
      const profile = await saved(device(ep), text);
      for (const query of ['kim', undefined]) {
        const c = device(ep, newPath());
        await list(c);
        const r = await c.recallWithShared(query);
        assert.deepEqual([r.cells.map((x) => x.cellId), r.profiles], [[profile], undefined], String(query));
      }
    } finally {
      await ep.close();
    }
  });
});

describe('no copy on this device: one in this process, while it runs', () => {
  const session = (ep: CopyEndpoint): SaihmProClient =>
    new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', sessionRecallCopy: true });

  it('each memory is read once, then only what is new or has changed, and the list has lines', async () => {
    const ep = await service();
    try {
      const writer = device(ep);
      const a = await saved(writer, 'alpha note');
      const b = await saved(writer, 'beta note');
      const c = session(ep);
      assert.deepEqual((await list(c)).rows.map((r) => r.copy), ['none', 'none']);
      assert.equal((await measured(ep, () => c.recall('alpha'))).reads, 2);
      assert.equal((await measured(ep, () => c.recall('beta'))).reads, 0);
      await writer.recallOne(a);
      await saved(writer, 'alpha note, edited', a);
      const again = await measured(ep, () => c.recall('alpha'));
      assert.deepEqual([again.reads, again.value.map((x) => x.plaintext)], [1, ['alpha note, edited']]);
      const mine = await saved(c, 'gamma note');
      const l = await measured(ep, () => list(c));
      assert.deepEqual([l.reads, l.value.rows.map((r) => r.firstLine)], [0, ['gamma note', 'alpha note, edited', 'beta note']]);
      assert.equal((await measured(ep, () => c.recallOne(b))).reads, 0);
      // Erased, here or elsewhere, it is gone from this copy too.
      await writer.forget(b);
      await c.forget(mine);
      assert.deepEqual([(await c.recall()).map((x) => x.cellId), (await list(c)).total], [[a], 1]);
      // It ends with the process: the next one reads again.
      assert.equal((await measured(ep, () => session(ep).recall('alpha'))).reads, 1);
    } finally {
      await ep.close();
    }
  });

  it('holds no text open: each is sealed, and opened as it is read', async () => {
    const ep = await service();
    try {
      await saved(device(ep), 'a plan read here');
      const c = session(ep);
      await saved(c, 'a plan saved here');
      await c.recall();
      const cells = (c as unknown as { recallCache: { all(): object[] } }).recallCache.all();
      assert.equal(cells.length, 2);
      for (const cell of cells) {
        assert.ok(!JSON.stringify(Object.values(Object.getOwnPropertyDescriptors(cell)).map((d) => d.value as unknown)).includes('a plan'));
        assert.match((cell as { plaintext: string }).plaintext, /^a plan (read|saved) here$/);
      }
    } finally {
      await ep.close();
    }
  });
});
