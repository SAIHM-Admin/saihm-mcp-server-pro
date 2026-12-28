/**
 * An edit never replaces text its caller was not shown (0.17.0).
 *
 * THE FAULT. Every recall marked every own memory as seen, also those its query left out of the answer, and an edit of a
 * memory the process had not read first read the live version itself and wrote over it. So an agent holding older text
 * replaced another device's newer version without a word; the old version's key is gone, so it was lost for good.
 *
 * THE RULE. An edit starts from a version: the newest one whose text this process returned to its caller or wrote itself,
 * or the one `baseSeq` names. It is sent, at the number after that version, only when that is the newest version this
 * process knows; the service's own check of the number covers what it does not know. Anything else is refused with
 * nothing written.
 *
 * Two devices of one key against a local stand-in with the service's rules (tests/copy_endpoint_mock.ts).
 * Runner: npx tsx --test tests/client_edit_shown.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveIdentity, encodeIdentityRecord, toHex } from '@saihm/client-pro';
import { SaihmEndpointError, SaihmProClient, type RecalledCell, type RememberOpts } from '../src/client.js';
import { MAX_ERROR_MESSAGE_CHARS, failText } from '../src/render_fence.js';
import { copyEndpoint, holdNext, type CopyEndpoint } from './copy_endpoint_mock.js';

const MASTER = Buffer.alloc(32, 0x2e);
const root = mkdtempSync(join(tmpdir(), 'saihm-edit-shown-'));
process.env.SAIHM_ERASURE_FEED_DIR = join(root, 'feed');
process.env.SAIHM_HOME = join(root, 'home');
process.env.SAIHM_RECALL_CACHE = '0'; // silences the notice of a recall without a copy: a copy here is given by its path
delete process.env.SAIHM_ERASURE_FEED;
after(() => rmSync(root, { recursive: true, force: true }));

const newId = (): string => randomBytes(16).toString('hex');
const newPath = (name: string): string => join(root, `${name}-${randomBytes(4).toString('hex')}.json`);
const device = (ep: CopyEndpoint, o: { copy?: string | undefined; marks?: string | undefined } = {}): SaihmProClient =>
  new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), {
    tier: 'PRO',
    ...(o.copy !== undefined ? { recallCachePath: o.copy } : {}),
    ...(o.marks !== undefined ? { seqStatePath: o.marks } : {}),
  });
/** A device elsewhere: it keeps no copy and reads no erasure feed of this one. */
function elsewhere(ep: CopyEndpoint): SaihmProClient {
  process.env.SAIHM_ERASURE_FEED = '0';
  try {
    return device(ep);
  } finally {
    delete process.env.SAIHM_ERASURE_FEED;
  }
}
const text = (cells: RecalledCell[], id: string): string | undefined => cells.find((c) => c.cellId === id)?.plaintext;
/** What the service holds now, read on a device with nothing kept. */
const truth = async (ep: CopyEndpoint, id: string): Promise<string | undefined> => text(await elsewhere(ep).recall(), id);
/** The number the service holds the memory at. */
const numberOf = async (ep: CopyEndpoint, id: string): Promise<string | undefined> => (await elsewhere(ep).recall()).find((c) => c.cellId === id)?.seq;
const attempt = (c: SaihmProClient, content: string, cellId: string, baseSeq?: string): Promise<unknown> =>
  c.remember(content, { cellId, ...(baseSeq !== undefined ? { baseSeq } : {}) }).then(
    () => 'stored',
    (e: unknown) => e,
  );
/** Another device's edit: it reads the memory, then saves its text under it. */
const editedOn = async (c: SaihmProClient, id: string, content: string): Promise<void> => {
  assert.ok(await c.recallOne(id), 'setup: the other device reads it first');
  await c.remember(content, { cellId: id });
};
/** Another device's erasure: this device's own erasure feed does not name it. */
const erasedOn = async (c: SaihmProClient, id: string): Promise<void> => {
  process.env.SAIHM_ERASURE_FEED = '0';
  try {
    await c.forget(id);
  } finally {
    delete process.env.SAIHM_ERASURE_FEED;
  }
};
/** The refusals: made here with nothing written, and the service's, whose own words follow. */
const UNSHOWN =
  'Read this memory by its cellId, then make your edit again, with baseSeq set to the seq you read. Nothing was saved: ' +
  'the memory may hold text you have not been shown.';
const CHANGED =
  'This memory has changed since this device last read or saved it, so your edit was not saved. Read it by its cellId, ' +
  'then make your edit again, with baseSeq set to the seq you read.';
const ERASED =
  'This memory was erased, so your edit was not saved. Ask the user before saving this text again as a new memory ' +
  'without a cellId.';
const ID_USED =
  'This cellId was already used by a memory saved earlier, which may since have been erased, so this one was not ' +
  'saved under it. Ask the user before saving this text as a new memory without a cellId.';
const NO_SUCH_BASE =
  'Ask the user before saving this text as a new memory without a cellId. Nothing was saved: no memory has this cellId ' +
  'now, so the one you are editing may have been erased.';
const SERVICE_SAYS = ' SAIHM endpoint saihm_remember failed: 409 Conflict (BLIND_STALE_SEQ)';
/** What one call asked of the service: its recall requests, the memories read (each charged; a listing is free) and the writes stored. */
async function measured<T>(ep: CopyEndpoint, fn: () => Promise<T>): Promise<{ value: T; requests: string[]; reads: number; writes: string[] }> {
  const [l, r, w] = [ep.log.length, ep.reads(), ep.writes.length];
  const value = await fn();
  return { value, requests: ep.log.slice(l), reads: ep.reads() - r, writes: ep.writes.slice(w) };
}
/** `e` is a refused edit whose message is exactly `text`. */
const refusedAs = (e: unknown, text: string, why = ''): void => {
  assert.ok(e instanceof SaihmEndpointError, `${why}: expected a refusal, got: ${String(e)}`);
  assert.deepEqual([e.status, e.code, e.message], [409, 'BLIND_STALE_SEQ', text], why);
};
const RECIPIENT = deriveIdentity(new Uint8Array(32).fill(94));
const shareOf = (cellId: string) => ({
  cellId,
  recipientRecord: encodeIdentityRecord(RECIPIENT.identityRecord),
  recipientPinnedAgentIdHashHex: toHex(RECIPIENT.agentIdHash),
});

/** A holds a memory at version 5, which it was shown, beside another memory; B read version 5 and saved version 6. */
async function twoDevices(ep: CopyEndpoint, copy: string | undefined): Promise<{ A: SaihmProClient; B: SaihmProClient; id: string }> {
  const A = device(ep, { copy });
  const B = elsewhere(ep);
  const id = newId();
  for (let v = 1; v <= 5; v++) await A.remember(`rollout plan v${v}`, { cellId: id });
  await A.remember('an unrelated note about lunch');
  assert.equal(text(await A.recall(), id), 'rollout plan v5', 'setup: A was shown version 5');
  assert.equal((await B.recallOne(id))?.seq, '5', 'setup: B read version 5');
  await B.remember('rollout plan v6, with the date B added', { cellId: id });
  return { A, B, id };
}

describe('two devices with one key: A was shown version 5 and B saved version 6', () => {
  for (const kept of ['on', 'off'] as const) {
    const path = (): string | undefined => (kept === 'on' ? newPath('copy') : undefined);
    /** What A's process did between B's save and A's edit, and what the edit is then refused with. */
    const since: Record<string, { does: (A: SaihmProClient, id: string) => Promise<void>; says: string; asks: number }> = {
      'nothing since': { does: async () => {}, says: CHANGED + SERVICE_SAYS, asks: 1 },
      'a keyword recall whose answer left the memory out': {
        does: async (A, id) => {
          const cells = await A.recall('lunch');
          assert.deepEqual([cells.length, text(cells, id)], [1, undefined], 'setup: the answer holds the other memory alone');
        },
        says: UNSHOWN,
        asks: 0,
      },
      'only a read of its own, for a share': {
        // The stand-in serves no shares: the read the client makes before one is what counts here.
        does: async (A, id) => void (await A.share(shareOf(id)).catch(() => undefined)),
        says: UNSHOWN,
        asks: 0,
      },
      'only a read of its own, to explain an edit refused before': {
        does: async (A, id) => refusedAs(await attempt(A, 'an earlier try', id), CHANGED + SERVICE_SAYS, 'setup'),
        says: UNSHOWN,
        asks: 0,
      },
    };
    for (const [name, { does, says, asks }] of Object.entries(since)) {
      it(`copy ${kept}, ${name}: A's edit is refused and nothing is written; once A reads version 6, its edit is version 7`, async () => {
        const ep = await copyEndpoint();
        try {
          const { A, id } = await twoDevices(ep, path());
          await does(A, id);
          const r = await measured(ep, () => attempt(A, 'rollout plan v5 + added on A', id));
          assert.deepEqual(r.writes, [], `nothing is written (the edit was ${String(r.value)})`);
          refusedAs(r.value, says);
          assert.equal(r.reads, asks, 'a refusal made here reads nothing; one the service made is explained by one read');
          assert.equal(await truth(ep, id), 'rollout plan v6, with the date B added', "B's version is kept");
          const again = await measured(ep, () => attempt(A, 'rollout plan v5 + added on A', id));
          refusedAs(again.value, UNSHOWN, 'the same edit again');
          assert.deepEqual([again.requests, again.writes], [[], []], 'which asks nothing, however often it is tried');
          // The way out the refusals name, and what it costs: one read without a copy; none where the copy has it by then, since a
          // search came before and the list, which is free, says that it is still the newest.
          const seen = await measured(ep, () => A.recallOne(id));
          assert.deepEqual([seen.value?.seq, seen.value?.plaintext, seen.reads], ['6', 'rollout plan v6, with the date B added', kept === 'on' ? 0 : 1]);
          const edit = await measured(ep, () => attempt(A, `${seen.value!.plaintext} + added on A`, id));
          assert.deepEqual([edit.value, edit.reads], ['stored', 0]);
          assert.deepEqual([await numberOf(ep, id), await truth(ep, id)], ['7', 'rollout plan v6, with the date B added + added on A']);
        } finally {
          await ep.close();
        }
      });
    }

    it(`copy ${kept}, a new session that has read nothing: its edit's own read is not a showing, so the edit is refused`, async () => {
      const ep = await copyEndpoint();
      try {
        const copy = path();
        const { id } = await twoDevices(ep, copy);
        const next = device(ep, { copy });
        const r = await measured(ep, () => attempt(next, 'rollout plan v5 + added on A', id));
        assert.deepEqual(r.writes, [], `nothing is written (the edit was ${String(r.value)})`);
        refusedAs(r.value, UNSHOWN);
        assert.deepEqual(r.requests, [`one:${id}`], 'one read, as every edit of a new session has made: it tells an erased memory from a live one');
        const again = await measured(ep, () => attempt(next, 'rollout plan v5 + added on A', id));
        refusedAs(again.value, UNSHOWN);
        assert.deepEqual([again.requests, again.writes], [[], []], 'the same edit again asks nothing');
        const seen = await measured(ep, () => next.recallOne(id));
        assert.equal(seen.reads, 1);
        assert.equal(await attempt(next, `${seen.value!.plaintext} + added on A`, id), 'stored');
        assert.equal(await numberOf(ep, id), '7');
      } finally {
        await ep.close();
      }
    });

    it(`copy ${kept}: a keyword recall that answers the memory shows it, so the edit made from that answer is stored`, async () => {
      const ep = await copyEndpoint();
      try {
        const { A, id } = await twoDevices(ep, path());
        const seen = text(await A.recall('rollout'), id);
        assert.equal(seen, 'rollout plan v6, with the date B added');
        const edit = await measured(ep, () => attempt(A, `${seen} + added on A`, id));
        assert.deepEqual([edit.value, edit.requests], ['stored', []]);
        assert.equal(await numberOf(ep, id), '7');
      } finally {
        await ep.close();
      }
    });
  }

  it('the refusal keeps nothing of the edit: its text is in no message, on no stream and in no file', async () => {
    const ep = await copyEndpoint();
    const written: string[] = [];
    const streams = [process.stderr, process.stdout].map((s) => ({ s, write: s.write }));
    try {
      const copy = newPath('copy');
      const { A, id } = await twoDevices(ep, copy);
      await A.recall('lunch');
      const secret = 'the caller text nobody else may see';
      for (const { s } of streams) s.write = ((chunk: unknown, ...rest: unknown[]) => (written.push(String(chunk)), (rest.at(-1) as (() => void) | undefined)?.call?.(s), true)) as typeof s.write;
      const e = await attempt(A, secret, id);
      for (const { s, write } of streams) s.write = write;
      refusedAs(e, UNSHOWN);
      assert.ok(!JSON.stringify([failText(e), (e as Error).stack, written]).includes(secret));
      assert.ok(!(await A.recall()).some((c) => c.plaintext.includes(secret)), 'nor is it in the copy');
    } finally {
      for (const { s, write } of streams) s.write = write;
      await ep.close();
    }
  });
});

describe('the flows that worked keep working, at no higher cost', () => {
  /** A path no file can be written at: its folder is a regular file. */
  const unwritable = (): string => {
    const f = newPath('not-a-folder');
    writeFileSync(f, '');
    return join(f, 'copy.json');
  };
  const copies = { on: () => newPath('copy'), off: () => undefined, unwritable } as const;
  const marks = { kept: () => newPath('marks'), 'in memory': () => undefined } as const;
  for (const [copy, copyPath] of Object.entries(copies)) {
    for (const [mark, marksPath] of Object.entries(marks)) {
      it(`copy ${copy}, marks ${mark}: saved, read by id or recalled, then edited; twice in a row; under a chosen id`, async () => {
        const ep = await copyEndpoint();
        try {
          const A = device(ep, { copy: copyPath(), marks: marksPath() });
          const stored = async (what: string, id: string, content: string): Promise<void> => {
            const r = await measured(ep, () => attempt(A, content, id));
            assert.equal(r.value, 'stored', what);
            assert.deepEqual(r.requests, [], `${what}: nothing is read for it`);
          };
          const { cellId: a } = await A.remember('note one v1, about tea');
          await stored('saved, then edited', a, 'note one v2, about tea');
          await stored('edited twice in a row', a, 'note one v3, about tea');
          const chosen = newId();
          const first = await measured(ep, () => attempt(A, 'a memory under a chosen id v1', chosen));
          assert.deepEqual([first.value, first.reads], ['stored', 0], 'a new memory under a chosen id: looked for, and charged nothing');
          await stored('under a chosen id, then edited', chosen, 'a memory under a chosen id v2');
          await editedOn(elsewhere(ep), a, 'note one v4 from B, about tea');
          assert.equal((await A.recallOne(a))?.plaintext, 'note one v4 from B, about tea');
          await stored('read by its cellId, then edited', a, 'note one v5, about tea');
          if (copy !== 'unwritable') {
            // A recall whose copy cannot be written fails and answers nothing, as before.
            await editedOn(elsewhere(ep), a, 'note one v6 from B, about tea');
            assert.equal(text(await A.recall('tea'), a), 'note one v6 from B, about tea');
            await stored('found by a keyword recall, then edited', a, 'note one v7, about tea');
            await editedOn(elsewhere(ep), chosen, 'a memory under a chosen id v3 from B');
            assert.equal(text(await A.recall(), chosen), 'a memory under a chosen id v3 from B');
            await stored('recalled with everything, then edited', chosen, 'a memory under a chosen id v4');
          }
          assert.equal(await truth(ep, a), copy === 'unwritable' ? 'note one v5, about tea' : 'note one v7, about tea');
        } finally {
          await ep.close();
        }
      });

      it(`copy ${copy}, marks ${mark}: an erased memory and an id used elsewhere are refused as before, in the same words`, async () => {
        const ep = await copyEndpoint();
        try {
          const o = { copy: copyPath(), marks: marksPath() };
          const A = device(ep, o);
          const [mine, theirs] = [newId(), newId()];
          await A.remember('a note to erase', { cellId: mine });
          await elsewhere(ep).remember('another note to erase', { cellId: theirs });
          await A.forget(mine);
          const known = await measured(ep, () => attempt(A, 'a note to erase, edited', mine));
          refusedAs(known.value, ERASED, 'erased by this process');
          assert.deepEqual(known.requests, []);
          await elsewhere(ep).forget(theirs);
          const later = await measured(ep, () => attempt(device(ep, o), 'a note to erase, edited', mine));
          // A later session knows the memory by its marks file; without one the id is only one some memory used.
          refusedAs(later.value, mark === 'kept' ? ERASED : ID_USED + SERVICE_SAYS, 'erased, in a later session');
          refusedAs(await attempt(A, 'my own text for that id', theirs), ID_USED + SERVICE_SAYS, 'an id a memory erased elsewhere used');
          assert.deepEqual([await truth(ep, mine), await truth(ep, theirs)], [undefined, undefined], 'neither memory is back');
        } finally {
          await ep.close();
        }
      });
    }
  }

  it('an answer this client cannot read: a memory known here is not edited, an id nothing is known of is tried at number 1', async () => {
    const ep = await copyEndpoint();
    try {
      const marksFile = newPath('marks');
      const [known, used, free] = [newId(), newId(), newId()];
      await device(ep, { marks: marksFile }).remember('menu v1', { cellId: known });
      await elsewhere(ep).remember('saved elsewhere', { cellId: used });
      ep.oneFault = () => ({ status: 200, body: { found: true } }); // no envelope
      const next = device(ep, { marks: marksFile });
      for (const baseSeq of [undefined, '1']) {
        const r = await measured(ep, () => attempt(next, 'menu v1 + edited', known, baseSeq));
        refusedAs(r.value, UNSHOWN, `baseSeq ${baseSeq}`);
        assert.deepEqual(r.writes, []);
      }
      const named = await measured(ep, () => attempt(next, 'from version 1 of it', free, '1'));
      refusedAs(named.value, UNSHOWN, 'a version named of an id nothing is known of');
      assert.deepEqual(named.writes, []);
      refusedAs(await attempt(next, 'mine', used), ID_USED + SERVICE_SAYS, 'the service refuses number 1 where any memory was');
      assert.equal(await attempt(next, 'mine', free), 'stored');
      ep.oneFault = undefined;
      assert.deepEqual([await truth(ep, known), await truth(ep, used), await numberOf(ep, free)], ['menu v1', 'saved elsewhere', '1']);
    } finally {
      await ep.close();
    }
  });

  it('a marks file of its own that cannot be written: the save is stored and says so, and the next edit starts from it', async () => {
    const ep = await copyEndpoint();
    try {
      const A = device(ep, { marks: unwritable() });
      const id = newId();
      for (const [n, content] of ['ledger v1', 'ledger v2'].entries()) {
        const r = await measured(ep, () => attempt(A, content, id));
        assert.match(String((r.value as Error).message), /^cell stored; local sequence marks could not be updated/);
        assert.deepEqual(r.writes, [`${id}@${n + 1}`]);
      }
      assert.equal(await truth(ep, id), 'ledger v2');
    } finally {
      await ep.close();
    }
  });
});

describe('a save whose answer was lost, then tried again', () => {
  for (const kept of ['on', 'off'] as const) {
    const path = (): string | undefined => (kept === 'on' ? newPath('copy') : undefined);
    const lost = async (ep: CopyEndpoint, c: SaihmProClient, content: string, id: string): Promise<void> => {
      ep.loseNextAnswer();
      const e = await attempt(c, content, id);
      assert.ok(e instanceof SaihmEndpointError && e.code === 'network', `setup: the answer is lost: ${String(e)}`);
    };

    it(`copy ${kept}: the edit was stored; trying it again is refused as before, and the next try is stored with nothing to read`, async () => {
      const ep = await copyEndpoint();
      try {
        const A = device(ep, { copy: path() });
        const id = newId();
        await A.remember('minutes v1', { cellId: id });
        await lost(ep, A, 'minutes v2', id);
        refusedAs(await attempt(A, 'minutes v2', id), CHANGED + SERVICE_SAYS);
        assert.equal(await truth(ep, id), 'minutes v2', 'the first try was stored');
        // The version there is this process's own text, so an edit may start from it.
        const next = await measured(ep, () => attempt(A, 'minutes v3', id));
        assert.deepEqual([next.value, next.requests, next.writes], ['stored', [], [`${id}@3`]]);
      } finally {
        await ep.close();
      }
    });

    it(`copy ${kept}: an edit that names another version than the one there is refused, though that one is its own`, async () => {
      const ep = await copyEndpoint();
      try {
        const A = device(ep, { copy: path() });
        const { cellId: id } = await A.remember('minutes v1');
        await lost(ep, A, 'minutes v2', id);
        refusedAs(await attempt(A, 'from a version nobody saved', id, '5'), UNSHOWN);
        assert.equal(await truth(ep, id), 'minutes v2');
      } finally {
        await ep.close();
      }
    });

    it(`copy ${kept}: tried again after a keyword recall that left the memory out, it is stored, as before`, async () => {
      const ep = await copyEndpoint();
      try {
        const A = device(ep, { copy: path() });
        const id = newId();
        await A.remember('minutes v1', { cellId: id });
        await A.remember('a note about lunch');
        await lost(ep, A, 'minutes v2', id);
        assert.equal(text(await A.recall('lunch'), id), undefined);
        assert.equal(await attempt(A, 'minutes v2', id), 'stored');
        assert.deepEqual([await numberOf(ep, id), await truth(ep, id)], ['3', 'minutes v2']);
      } finally {
        await ep.close();
      }
    });

    it(`copy ${kept}: a new memory under a chosen id, tried again in this session: stored, as before; in a new one: read first`, async () => {
      const ep = await copyEndpoint();
      try {
        const copy = path();
        const A = device(ep, { copy });
        const id = newId();
        await lost(ep, A, 'agenda v1', id);
        assert.equal(await attempt(A, 'agenda v1', id), 'stored');
        assert.deepEqual([await numberOf(ep, id), await truth(ep, id)], ['2', 'agenda v1']);
        const other = newId();
        await lost(ep, A, 'roster v1', other);
        const next = device(ep, { copy });
        refusedAs(await attempt(next, 'roster v1', other), UNSHOWN, 'a new session does not know whose text it is');
        assert.equal((await next.recallOne(other))?.plaintext, 'roster v1', 'the read shows it was saved');
      } finally {
        await ep.close();
      }
    });

    it(`copy ${kept}: another device edited it since, so trying again never replaces that edit`, async () => {
      const ep = await copyEndpoint();
      try {
        const A = device(ep, { copy: path() });
        const id = newId();
        await A.remember('minutes v1', { cellId: id });
        await lost(ep, A, 'minutes v2', id);
        await editedOn(elsewhere(ep), id, 'minutes v2 + corrected on B');
        refusedAs(await attempt(A, 'minutes v2', id), CHANGED + SERVICE_SAYS);
        refusedAs(await attempt(A, 'minutes v2', id), UNSHOWN);
        assert.equal(await truth(ep, id), 'minutes v2 + corrected on B');
      } finally {
        await ep.close();
      }
    });
  }
});

describe('baseSeq: the version an edit starts from, named by its caller', () => {
  it('a program that starts a process for each edit: the number from the free listing, then the edit, one read each time', async () => {
    const ep = await copyEndpoint();
    try {
      const id = newId();
      await device(ep).remember('build status: v1', { cellId: id });
      for (let n = 2; n <= 4; n++) {
        const listed = await measured(ep, () => device(ep).listVersions());
        assert.deepEqual([listed.requests, listed.reads], [['list'], 0], 'the listing reads no memory');
        const seq = listed.value.cells.find((c) => c.cellId === id)?.seq;
        assert.equal(seq, String(n - 1));
        const r = await measured(ep, () => attempt(device(ep), `build status: v${n}`, id, seq!));
        assert.deepEqual([r.value, r.requests, r.writes], ['stored', [`one:${id}`], [`${id}@${n}`]], 'its own read checks the number');
      }
      assert.equal(await truth(ep, id), 'build status: v4');
    } finally {
      await ep.close();
    }
  });

  it('only the current version is accepted: an older number, or one no version has yet, is refused and nothing is written', async () => {
    const ep = await copyEndpoint();
    try {
      const { A, id } = await twoDevices(ep, newPath('copy')); // version 6 is there; A was shown version 5
      for (const n of ['5', '7', '18446744073709551614', '0']) {
        const r = await measured(ep, () => attempt(device(ep), 'from the wrong version', id, n));
        refusedAs(r.value, UNSHOWN, `a new process naming ${n}`);
        assert.deepEqual([r.reads, r.writes], [1, []]);
      }
      // A process that has seen version 6 for itself, and shown it to nobody, needs no read to answer.
      await A.recall('lunch');
      const older = await measured(ep, () => attempt(A, 'from version 5', id, '5'));
      refusedAs(older.value, UNSHOWN);
      assert.deepEqual([older.requests, older.writes], [[], []]);
      const named = await measured(ep, () => attempt(A, 'from version 6, which its caller read elsewhere', id, '6'));
      assert.deepEqual([named.value, named.requests, named.writes], ['stored', [], [`${id}@7`]]);
      // It is the version named that counts, also where this process has shown the current one: to another of its callers.
      await A.recallOne(id);
      refusedAs(await attempt(A, 'from version 6, by a caller that has not seen 7', id, '6'), UNSHOWN);
      assert.equal(await attempt(A, 'from version 7', id, '7'), 'stored');
    } finally {
      await ep.close();
    }
  });

  it('a number newer than any this process has seen: its own read checks it, and the edit is stored or refused by what is there', async () => {
    const ep = await copyEndpoint();
    try {
      const { A, B, id } = await twoDevices(ep, newPath('copy')); // A has seen version 5 alone; its caller found 6 in the listing
      const listed = (await A.listVersions()).cells.find((c) => c.cellId === id)!.seq!;
      const r = await measured(ep, () => attempt(A, 'from version 6, as listed', id, listed));
      assert.deepEqual([r.value, r.requests, r.writes], ['stored', [`one:${id}`], [`${id}@7`]]);
      await editedOn(B, id, 'rollout plan v8 from B');
      const late = await measured(ep, () => attempt(A, 'from version 9, which nobody has saved', id, '9'));
      refusedAs(late.value, UNSHOWN);
      assert.deepEqual([late.reads, late.writes], [1, []]);
    } finally {
      await ep.close();
    }
  });

  it('a version saved elsewhere while the edit is on its way: the service refuses it, and no second read is made', async () => {
    const ep = await copyEndpoint();
    try {
      const { B, id } = await twoDevices(ep, undefined);
      ep.holdOne = async () => {
        ep.holdOne = undefined;
        await B.remember('rollout plan v7 from B', { cellId: id }); // after the edit's own read was answered
      };
      const r = await measured(ep, () => attempt(device(ep), 'from version 6', id, '6'));
      refusedAs(r.value, CHANGED + SERVICE_SAYS);
      assert.deepEqual([r.requests, r.writes], [[`one:${id}`], [`${id}@7`]], "B's write alone is stored");
      assert.equal(await truth(ep, id), 'rollout plan v7 from B');
    } finally {
      await ep.close();
    }
  });

  it('a memory that is not there: refused, never saved again under its old id', async () => {
    const ep = await copyEndpoint();
    try {
      const marksFile = newPath('marks');
      const id = newId();
      await device(ep, { marks: marksFile }).remember('a note to erase', { cellId: id });
      await elsewhere(ep).forget(id);
      for (const [who, c, says] of [
        ['a device that saved it', device(ep, { marks: marksFile }), ERASED],
        ['a device that never read it', elsewhere(ep), NO_SUCH_BASE],
      ] as const) {
        const r = await measured(ep, () => attempt(c, 'a note to erase, edited', id, '1'));
        refusedAs(r.value, says, who);
        assert.deepEqual([r.reads, r.writes], [0, []], who);
      }
      assert.equal(await truth(ep, id), undefined);
    } finally {
      await ep.close();
    }
  });

  it('a number that is none, or one without a cellId, is refused before anything is asked', async () => {
    const ep = await copyEndpoint();
    try {
      const A = device(ep);
      const { cellId: id } = await A.remember('a note');
      const calls = ep.calls();
      const bad: RememberOpts[] = [...['', 'x', '-1', '1.5', '01', '1e3', '18446744073709551616', '9'.repeat(400)].map((baseSeq) => ({ cellId: id, baseSeq })), { baseSeq: '1' }];
      for (const o of bad) {
        const e = await A.remember('edited', o).then(() => 'stored', (x: unknown) => x);
        assert.ok(e instanceof SaihmEndpointError, `${JSON.stringify(o).slice(0, 80)}: ${String(e)}`);
        assert.deepEqual([e.status, e.code], [0, 'invalid_input']);
        assert.match(e.message, /^baseSeq is the seq of the version your edit starts from, .* goes with cellId\. Nothing was saved\.$/);
      }
      assert.equal(ep.calls(), calls);
      // A listing row may carry no number: passed on, it names no version, and the edit is judged as without it.
      const unknown = { cellId: id, baseSeq: null } as unknown as RememberOpts;
      assert.equal((await A.remember('edited from the version saved here', unknown)).seq, '2');
      await assert.rejects(device(ep).remember('edited blind', unknown), (e: unknown) => e instanceof SaihmEndpointError && e.message === UNSHOWN);
    } finally {
      await ep.close();
    }
  });
});

describe('what counts as shown is what the caller was given, when it was given it', () => {
  it('a version read while an edit is under way is not the one the edit was made from', async () => {
    const ep = await copyEndpoint();
    try {
      const { id } = await twoDevices(ep, undefined);
      const next = device(ep);
      const { arrived, release } = holdNext(ep, 'holdOne');
      const edit = attempt(next, 'rollout plan v5 + added on A', id); // sent together with a read, as a host may
      await arrived; // its own read is answered and on its way
      assert.equal((await next.recallOne(id))?.seq, '6', 'the read beside it is answered first');
      release();
      refusedAs(await edit, UNSHOWN);
      assert.equal(await numberOf(ep, id), '6', 'nothing was written');
      assert.equal(await attempt(next, 'rollout plan v6 + added on A', id), 'stored', 'an edit made after that read is stored');
    } finally {
      await ep.close();
    }
  });

  it('a newer version this process reads while the edit waits to be sent does not carry the edit past it', async () => {
    const ep = await copyEndpoint();
    try {
      const id = newId();
      // No plan is named, so the client asks the status for it before its first save: the edit waits there.
      const A = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), {});
      const B = elsewhere(ep);
      await B.remember('recipe v1, for soup', { cellId: id });
      await B.remember('a note about lunch');
      assert.equal(text(await A.recall(), id), 'recipe v1, for soup');
      await B.remember('recipe v2, for soup, corrected', { cellId: id });
      const { arrived, release } = holdNext(ep, 'holdStatus');
      const edit = attempt(A, 'recipe v1, for soup, with salt', id);
      await arrived;
      assert.equal((await A.recall('lunch')).length, 1, 'version 2 is read here meanwhile, and shown to nobody');
      release();
      refusedAs(await edit, CHANGED + SERVICE_SAYS);
      assert.equal(await truth(ep, id), 'recipe v2, for soup, corrected');
    } finally {
      await ep.close();
    }
  });

  it("a save answered after a newer version was read does not take that version's place: the next edit starts from the newer one", async () => {
    const ep = await copyEndpoint();
    try {
      const A = device(ep, { copy: newPath('copy') });
      const { cellId: id } = await A.remember('score v1');
      const { arrived, release } = holdNext(ep, 'holdWrite');
      const slow = attempt(A, 'score v2', id);
      await arrived; // stored, its answer on its way
      await editedOn(elsewhere(ep), id, 'score v3 from B');
      assert.equal((await A.recallOne(id))?.plaintext, 'score v3 from B');
      release();
      assert.equal(await slow, 'stored');
      const next = await measured(ep, () => attempt(A, 'score v3 from B + added on A', id));
      assert.deepEqual([next.value, next.requests, next.writes], ['stored', [], [`${id}@4`]]);
    } finally {
      await ep.close();
    }
  });

  it('two edits at once from one version: one is stored, the other refused', async () => {
    const ep = await copyEndpoint();
    try {
      const A = device(ep, { copy: newPath('copy') });
      const { cellId: id } = await A.remember('list v1');
      const both = await Promise.all([attempt(A, 'list v1 + apples', id), attempt(A, 'list v1 + pears', id)]);
      assert.equal(both.filter((r) => r === 'stored').length, 1, both.map(String).join(' | '));
      refusedAs(both.find((r) => r !== 'stored'), CHANGED + SERVICE_SAYS);
      assert.equal(await numberOf(ep, id), '2');
    } finally {
      await ep.close();
    }
  });

  it('a client that passes its answers on counts no recall as shown until told so; any other counts each, however long its answer', async () => {
    const ep = await copyEndpoint();
    try {
      const B = elsewhere(ep);
      const { cellId: id } = await B.remember(`minutes ${'a'.repeat(100_000)}`);
      const A = new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallsCountAsShown: false });
      const cells = await A.recall('minutes');
      refusedAs(await attempt(A, 'minutes, edited', id), UNSHOWN);
      A.countAsShown(cells);
      assert.equal(await attempt(A, `minutes, edited ${'a'.repeat(100_000)}`, id), 'stored');
      const next = device(ep);
      assert.equal((await next.recall('minutes')).length, 1);
      assert.equal(await attempt(next, 'minutes, edited again', id), 'stored', 'a caller of the library sees what it gets');
    } finally {
      await ep.close();
    }
  });

  for (const kept of ['on', 'off'] as const) {
    it(`copy ${kept}: a read whose caller stopped waiting shows it nothing; the same read again does`, async () => {
      const ep = await copyEndpoint();
      try {
        const gone = new AbortController();
        gone.abort();
        // A search ends with its caller's reason (0.18.0): before it asks for anything, or while its answer is on its way. What
        // that answer brings is kept where there is a copy, and is not shown either.
        for (const when of ['before it began', 'on its way'] as const) {
          const { A, id } = await twoDevices(ep, kept === 'on' ? newPath('copy') : undefined);
          const leaving = new AbortController();
          const reads = ep.reads();
          ep.holdMany = async () => {
            ep.holdMany = undefined;
            leaving.abort();
          };
          await assert.rejects(A.recallWithShared(undefined, { signal: when === 'on its way' ? leaving.signal : gone.signal }), { name: 'AbortError' });
          ep.holdMany = undefined;
          assert.equal(ep.reads() > reads, when === 'on its way', 'setup: it had asked, or not');
          const seen = (): string => String((A as unknown as { seq: { current: (id: string) => bigint | undefined } }).seq.current(id));
          for (let i = 0; i < (when === 'on its way' ? 1_000 : 20) && seen() !== '6'; i++) await new Promise((r) => setTimeout(r, 10));
          assert.equal(seen(), when === 'on its way' ? '6' : '5');
          refusedAs(await attempt(A, 'rollout plan v5 + added on A', id), when === 'on its way' ? UNSHOWN : CHANGED + SERVICE_SAYS, `a search cancelled ${when}`);
        }
        const { A, id } = await twoDevices(ep, kept === 'on' ? newPath('copy') : undefined);
        await A.recallOne(id, { signal: gone.signal });
        refusedAs(await attempt(A, 'rollout plan v5 + added on A', id), UNSHOWN, 'a read by id');
        assert.equal(await numberOf(ep, id), '6');
        await A.recallWithShared(undefined, { signal: new AbortController().signal });
        assert.equal(await attempt(A, 'rollout plan v6 + added on A', id), 'stored');
      } finally {
        await ep.close();
      }
    });
  }
});

it("another live session holds the copy's file: a refused edit never waits for it, a stored edit waits once, and no older text comes back", async () => {
  const ep = await copyEndpoint();
  const wait = Atomics.wait;
  try {
    const kept = { copy: newPath('copy'), marks: newPath('marks') };
    const A = device(ep, kept);
    const B = elsewhere(ep);
    const [id, erased, both] = [newId(), newId(), newId()];
    await A.remember('rota v1', { cellId: id });
    await A.remember('a note to erase', { cellId: erased });
    await A.remember('a note to edit, then erase', { cellId: both });
    await editedOn(B, id, 'rota v2 from B');
    await editedOn(B, both, 'a note edited on B');
    for (const gone of [erased, both]) await erasedOn(B, gone);
    // The wait stops this whole process, up to five seconds each time a save finds the file taken. Here each one ends at
    // once with the file still taken, and is counted.
    let waits = 0;
    writeFileSync(`${kept.copy}.lock`, `${process.pid} ${Date.now()} another`);
    Atomics.wait = (() => {
      waits++;
      throw new Error('still held');
    }) as unknown as typeof Atomics.wait;
    const waited = async (what: string, times: number, call: () => Promise<unknown>, answers: (r: unknown) => void): Promise<void> => {
      waits = 0;
      answers(await call());
      assert.equal(waits, times, what);
    };
    const next = device(ep, kept);
    await waited('an edit the service refused', 0, () => attempt(A, 'rota v1 + A', id), (r) => refusedAs(r, CHANGED + SERVICE_SAYS));
    await waited('one it refused of a memory erased since', 0, () => attempt(A, 'a note, edited', both), (r) => refusedAs(r, ERASED + SERVICE_SAYS));
    await waited('an edit refused by its own read', 0, () => attempt(next, 'rota v1 + A', id), (r) => refusedAs(r, UNSHOWN));
    await waited('an edit of an erased memory', 0, () => attempt(next, 'a note, edited', erased), (r) => refusedAs(r, ERASED));
    await waited('a read by its cellId, whose version the refused edit left here', 0, () => A.recallOne(id), (r) => assert.equal((r as RecalledCell).plaintext, 'rota v2 from B'));
    await waited('a stored edit', 1, () => attempt(A, 'rota v3', id), (r) => assert.equal(r, 'stored'));
    Atomics.wait = wait;
    rmSync(`${kept.copy}.lock`);
    for (const c of [A, next, device(ep, kept)]) {
      const cells = await c.recall();
      assert.deepEqual(cells.map((x) => x.plaintext), ['rota v3'], 'once the file is free, every session answers what is there');
    }
  } finally {
    Atomics.wait = wait;
    await ep.close();
  }
});

it('every refusal is whole on one line at its longest, and names what to do', () => {
  for (const [name, message] of Object.entries({ UNSHOWN, CHANGED, ERASED, ID_USED, NO_SUCH_BASE })) {
    assert.ok(message.length <= MAX_ERROR_MESSAGE_CHARS, `${name}: ${message.length} characters`);
    assert.equal(failText(new SaihmEndpointError(409, 'BLIND_STALE_SEQ', message)), `SAIHM error [BLIND_STALE_SEQ] (status 409): ${message}`);
  }
  // A host that starts a process for each call reads in one and edits in another, so the number is what carries the read over.
  for (const message of [UNSHOWN, CHANGED]) assert.match(message, /Read (this memory|it) by its cellId, then make your edit again, with baseSeq set to the seq you read\./);
});
