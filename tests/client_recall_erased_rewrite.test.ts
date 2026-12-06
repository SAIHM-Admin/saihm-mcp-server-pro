/**
 * A memory saved again elsewhere under an erased id is recalled on this device (0.16.0; the CHANGELOG 0.13.0 "Known
 * limitations" promise). Before, a device whose recall copy was on dropped every version of an id its erasure feed
 * named, for as long as the feed named it, so a memory another device wrote under that id later never appeared in its
 * recalls. Now the copy orders the two by the endpoint: a version the endpoint served or listed after the erasure line
 * was in the feed is newer than the erasure and is kept; any other version of the id is still dropped, so nothing erased
 * is written back. Two devices of one key against a local stub endpoint that keeps a cell's high-water sequence after a
 * forget (tests/copy_endpoint_mock.ts).
 * Runner: npx tsx --test tests/client_recall_erased_rewrite.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SaihmProClient, type RecalledCell } from '../src/client.js';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';

const MASTER = Buffer.alloc(32, 0x71);
const root = mkdtempSync(join(tmpdir(), 'saihm-erased-rewrite-'));
// Device A's erasure feed (one process plays both devices; device B reads no feed, as a device elsewhere does not).
process.env.SAIHM_ERASURE_FEED_DIR = join(root, 'feed');
process.env.SAIHM_HOME = join(root, 'home');
delete process.env.SAIHM_ERASURE_FEED;
after(() => rmSync(root, { recursive: true, force: true }));

const text = (cells: RecalledCell[], id: string): string | undefined => cells.find((c) => c.cellId === id)?.plaintext;
const deviceA = (ep: CopyEndpoint, copy: string): SaihmProClient =>
  new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', recallCachePath: copy });
/** Device B, elsewhere: no copy, and no feed of this device's erasures. */
function deviceB(ep: CopyEndpoint): SaihmProClient {
  process.env.SAIHM_ERASURE_FEED = '0';
  try {
    return new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO' });
  } finally {
    delete process.env.SAIHM_ERASURE_FEED;
  }
}

test('erased on A, written again on B: A\'s recall returns B\'s newer version, after a restart too, and never the erased one', async () => {
  const ep = await copyEndpoint();
  const copy = join(root, `copyA-${randomBytes(4).toString('hex')}.json`);
  try {
    const A = deviceA(ep, copy);
    const B = deviceB(ep);
    const id = randomBytes(16).toString('hex');
    await A.remember('NOVEMBER v1, erased later', { cellId: id });
    assert.equal(text(await A.recall(), id), 'NOVEMBER v1, erased later', 'setup: A holds v1');
    assert.equal(text(await B.recall(), id), 'NOVEMBER v1, erased later', 'setup: B read v1');
    const copyWithV1 = readFileSync(copy, 'utf8');
    await A.forget(id);
    assert.equal(text(await A.recall(), id), undefined, 'setup: erased on A');
    await B.remember('NOVEMBER v2, written again on B', { cellId: id });

    assert.equal(text(await A.recall(), id), 'NOVEMBER v2, written again on B', "A recalls B's newer version");
    // A restart reads the copy: the version stays, and a warm recall reads it from the copy, not the endpoint.
    const A2 = deviceA(ep, copy);
    const r0 = ep.reads();
    assert.equal(text(await A2.recall(), id), 'NOVEMBER v2, written again on B', 'after a restart too');
    assert.equal(ep.reads() - r0, 0, 'served from the copy');
    // The erased version, put back in the copy file, is never recalled: it predates the erasure.
    writeFileSync(copy, copyWithV1, { mode: 0o600 });
    const A3 = deviceA(ep, copy);
    const seen = await A3.recall();
    assert.equal(text(seen, id), 'NOVEMBER v2, written again on B', 'the old version left, the newer one was read again');
    assert.ok(!seen.some((c) => c.plaintext.startsWith('NOVEMBER v1')), 'the erased text is not recalled');
  } finally {
    await ep.close();
  }
});

test('a second erasure drops the id again until a newer version is written; an id forgotten before any memory had it works the same', async () => {
  const ep = await copyEndpoint();
  const copy = join(root, `copyA-${randomBytes(4).toString('hex')}.json`);
  try {
    const A = deviceA(ep, copy);
    const B = deviceB(ep);
    const id = randomBytes(16).toString('hex');
    await A.remember('OSCAR v1', { cellId: id });
    await A.recall();
    await B.recall();
    await A.forget(id);
    await B.remember('OSCAR v2', { cellId: id });
    assert.equal(text(await A.recall(), id), 'OSCAR v2');
    await A.forget(id);
    assert.equal(text(await A.recall(), id), undefined, 'erased again: gone');
    await B.recall();
    await B.remember('OSCAR v3', { cellId: id });
    assert.equal(text(await A.recall(), id), 'OSCAR v3', 'written again after the second erasure: recalled');

    // Forgotten while no memory had it (the feed names it all the same), then used on B.
    const unused = randomBytes(16).toString('hex');
    await A.forget(unused);
    await B.remember('PAPA under a once-forgotten id', { cellId: unused });
    assert.equal(text(await A.recall(), unused), 'PAPA under a once-forgotten id');
  } finally {
    await ep.close();
  }
});
