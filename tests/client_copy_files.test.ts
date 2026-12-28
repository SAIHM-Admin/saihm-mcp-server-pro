/**
 * The recall copy's files when something is wrong with them (0.18.0): a lock or a lease that a run under another account
 * left, a copy it left, a disk that is full, a marks file that cannot be written, a lock that will not go away, and a copy
 * an older version left unencrypted. What these tests hold: none of them makes a search wait, fail or count a memory a
 * second time, none leaves an erased memory's text behind, and each is put right by the next save or start. And this
 * package's other small files with it: each is saved on Windows, too, where another program has it open for a moment.
 *
 * Files are made unreadable by their mode, so those tests are skipped for a user that reads them all the same (root) and
 * on Windows. A failing disk is the file system's own functions, replaced for the one path.
 * Runner: npx tsx --test tests/client_copy_files.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deriveIdentity, toHex } from '@saihm/client-pro';
import { defaultPlanPath, defaultRecallCachePath, defaultSeqStatePath, defaultUpgradePendingPath, legacyRecallCachePath, SaihmProClient, type RecalledCell } from '../src/client.js';
import { FileFeedStore, feedStatePath } from '../src/feed-state-file.js';
import { FileLease, replaceFile, withFileLock } from '../src/file-lock.js';
import { PlanFile } from '../src/plan-file.js';
import { SessionTokenFile } from '../src/session-token-file.js';
import { shareStatesPath, writeShareStates } from '../src/share-states-file.js';
import { latestFileName, warmStartFolder, writeLatestPayload } from '../src/warm-start.js';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';
import { openIndependently } from './recall_copy_view.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const TSX = resolve(HERE, '../node_modules/.bin/tsx');
const CLIENT = pathToFileURL(resolve(HERE, '../src/client.ts')).href;
const MASTER = Buffer.alloc(32, 0x4d);
const AGENT = toHex(deriveIdentity(Uint8Array.from(MASTER)).agentIdHash);
const root = mkdtempSync(join(tmpdir(), 'saihm-copy-files-'));
const ENV = ['SAIHM_HOME', 'SAIHM_RECALL_CACHE', 'SAIHM_ERASURE_FEED', 'SAIHM_ERASURE_FEED_DIR', 'SAIHM_ENDPOINT_URL', 'SAIHM_AUTH_HEADER', 'SAIHM_TIER', 'SAIHM_EPHEMERAL_HOME', 'SAIHM_RECALL_CACHE_PATH'];
const settings = (more: Record<string, string> = {}): void => {
  for (const k of ENV) delete process.env[k];
  // The notice of a recall without a copy is silenced: a copy here is given by its path.
  Object.assign(process.env, { SAIHM_HOME: join(root, 'home'), SAIHM_RECALL_CACHE: '0', SAIHM_ERASURE_FEED_DIR: join(root, 'feed'), ...more });
};
settings();
after(() => rmSync(root, { recursive: true, force: true }));

/** Whether a file's mode keeps this user from reading it. */
const modeCounts = process.platform !== 'win32' && process.getuid?.() !== 0;
const unreadable = { skip: !modeCounts && 'this user reads a mode-000 file: it cannot be made here' };
const newDir = (): string => {
  const d = join(root, `d-${randomBytes(4).toString('hex')}`);
  mkdirSync(d);
  return d;
};
const session = (ep: CopyEndpoint, copy: string | undefined, more: object = {}): SaihmProClient =>
  new SaihmProClient(ep.url, 'Bearer test', Uint8Array.from(MASTER), { tier: 'PRO', ...(copy === undefined ? {} : { recallCachePath: copy }), ...more });
async function elsewhere(ep: CopyEndpoint, n: number): Promise<string[]> {
  const c = session(ep, undefined);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await c.remember(`elsewhere ${i}`)).cellId);
  return ids;
}
const onFile = (copy: string): Map<string, string> => openIndependently(copy, MASTER);
/** A file no one here can read, last touched `ageMs` ago. */
function left(path: string, ageMs: number): void {
  writeFileSync(path, `${process.pid} ${Date.now()} 0011223344556677`);
  const t = new Date(Date.now() - ageMs);
  utimesSync(path, t, t);
  chmodSync(path, 0o000);
}
/** `fs[how]` as `stand` makes it for the paths `of` names, while `during` runs. */
async function withFs(how: 'readFileSync' | 'writeFileSync' | 'unlinkSync' | 'openSync' | 'renameSync', of: (path: string) => boolean, stand: (real: (...a: any[]) => any, ...a: any[]) => unknown, during: () => Promise<unknown>): Promise<void> {
  const real = fs[how] as (...a: any[]) => any;
  Object.assign(fs, { [how]: (...a: any[]) => (typeof a[0] === 'string' && of(a[0]) ? stand(real, ...a) : real(...a)) });
  syncBuiltinESMExports();
  try {
    await during();
  } finally {
    Object.assign(fs, { [how]: real });
    syncBuiltinESMExports();
  }
}
const failure = (code: string, what: string): Error => Object.assign(new Error(`${code}: ${what}`), { code });
/** A child process of this package's client; killed, and the test failed, when it does not end in 30 seconds. */
function child(body: string): Promise<string> {
  const script = join(newDir(), 'run.mts');
  writeFileSync(script, `import { SaihmProClient } from ${JSON.stringify(CLIENT)};\n${body}`);
  return new Promise((res, rej) => {
    const p = spawn(TSX, [script], { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => (p.kill('SIGKILL'), rej(new Error(`it never ended; it said: ${out}`))), 30_000);
    p.on('close', () => (clearTimeout(t), res(out)));
  });
}

describe('a file that a run under another account left', unreadable, () => {
  it('a lock or a lease no one can read is taken over once it is as old as any other may get, and waited for until then', () => {
    const dir = newDir();
    const lock = join(dir, 'x.lock');
    left(lock, 31_000);
    assert.equal(withFileLock(lock, 0, () => 'ran'), 'ran');
    left(lock, 31_000);
    const lease = new FileLease(lock);
    assert.equal(lease.acquire(), 'held');
    lease.release();
    left(lock, 5_000);
    assert.throws(() => withFileLock(lock, 50, () => 'ran'), /is locked by process unknown/);
    assert.equal(new FileLease(lock).acquire(), 'busy');
    assert.ok(existsSync(lock), 'its holder may still be there');
    // In a folder that does not let it go either, waiting changes nothing.
    const t = new Date(Date.now() - 31_000);
    chmodSync(lock, 0o600);
    utimesSync(lock, t, t);
    chmodSync(lock, 0o000);
    chmodSync(dir, 0o500);
    try {
      const from = Date.now();
      assert.throws(() => withFileLock(lock, 10_000, () => 'ran'), /is locked by process unknown/);
      assert.equal(new FileLease(lock).acquire(), 'unavailable');
      assert.ok(Date.now() - from < 5_000, `${Date.now() - from} ms`);
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it('a lease: the first search of a session does not wait for it', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      const copy = join(newDir(), 'copy.json');
      left(`${copy}.load`, 60_000);
      const t = Date.now();
      assert.equal((await session(ep, copy).recall()).length, 3);
      assert.ok(Date.now() - t < 10_000, `${Date.now() - t} ms`);
      assert.ok(!existsSync(`${copy}.load`));
    } finally {
      await ep.close();
    }
  });

  it('a lock: a search ends, and saves what it read', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      const copy = join(newDir(), 'copy.json');
      left(`${copy}.lock`, 60_000);
      const out = await child(
        `const c = new SaihmProClient(${JSON.stringify(ep.url)}, 'Bearer test', new Uint8Array(32).fill(0x4d), { tier: 'PRO', recallCachePath: ${JSON.stringify(copy)} });\n` +
          `const r = await c.recallWithShared();\nconsole.log('FOUND ' + r.cells.length + ' ' + (r.localCacheResidual ?? 'saved'));\n`,
      );
      assert.match(out, /FOUND 3 saved/);
      assert.equal(onFile(copy).size, 3);
    } finally {
      await ep.close();
    }
  });

  it('the copy itself: it is no copy, and the next save replaces it, so nothing is counted at every start', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      const copy = join(newDir(), 'copy.json');
      writeFileSync(copy, '{"of":"another account"}');
      chmodSync(copy, 0o000);
      const first = await session(ep, copy).recallWithShared();
      assert.deepEqual([first.cells.length, first.localCacheResidual, ep.reads()], [3, undefined, 3]);
      const second = await session(ep, copy).recallWithShared();
      assert.deepEqual([second.cells.length, second.localCacheResidual, ep.reads()], [3, undefined, 3], 'the next session finds them here');
    } finally {
      await ep.close();
    }
  });

  it('an erasure whose copy file cannot be read replaces it: the text is gone, and nothing is left to say', async () => {
    const ep = await copyEndpoint();
    try {
      const copy = join(newDir(), 'copy.json');
      const x = (await session(ep, copy).remember('to erase')).cellId;
      chmodSync(copy, 0o000);
      const done = await session(ep, copy).forget(x);
      assert.deepEqual([done.complete, done.localCacheResidual], [true, undefined]);
      assert.ok(!onFile(copy).has(x));
    } finally {
      await ep.close();
    }
  });
});

describe('a disk that is full', () => {
  it('a save that fails part way leaves no part of its file behind', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      const dir = newDir();
      const copy = join(dir, 'copy.json');
      const c = session(ep, copy);
      const temp = (p: string): boolean => p.startsWith(`${copy}.tmp.`);
      const parts: string[] = [];
      await withFs('writeFileSync', temp, (real, path: string, text: string, o) => {
        real(path, text.slice(0, text.length >> 1), o);
        parts.push(path);
        throw failure('ENOSPC', 'no space left on device, write');
      }, async () => {
        const r = await c.recallWithShared();
        assert.equal(r.cells.length, 3, 'the answer is whole');
        assert.match(r.localCacheResidual ?? '', /copy\.json/);
      });
      assert.ok(parts.length > 0 && parts.every((p) => !existsSync(p)), `${parts}`);
      assert.deepEqual(readdirSync(dir), []);
      assert.deepEqual([(await c.recall()).length, ep.reads(), onFile(copy).size], [3, 3, 3], 'and the next search saves it');
    } finally {
      await ep.close();
    }
  });

  it('a temporary file of the same name that is there already is another save\'s, and stays', async () => {
    const ep = await copyEndpoint();
    const now = Date.now;
    try {
      const copy = join(newDir(), 'copy.json');
      const c = session(ep, copy);
      const at = now();
      const theirs = `${copy}.tmp.${process.pid}.${at}`;
      writeFileSync(theirs, 'being written');
      Date.now = () => at;
      await c.remember('mine');
      Date.now = now;
      assert.equal(readFileSync(theirs, 'utf8'), 'being written');
    } finally {
      Date.now = now;
      await ep.close();
    }
  });
});

describe('a file that fails for a moment', () => {
  it('an erasure whose first look at the copy fails, and whose save finds it: the text does not stay, feed on or off', async () => {
    for (const feed of ['0', '1']) {
      settings({ SAIHM_ERASURE_FEED: feed, SAIHM_ERASURE_FEED_DIR: join(newDir(), 'feed') });
      const ep = await copyEndpoint();
      try {
        const copy = join(newDir(), 'copy.json');
        const A = session(ep, copy);
        await A.recall();
        const x = (await session(ep, copy).remember('saved by another session here')).cellId;
        let failed = 0;
        await withFs('openSync', (p) => p === copy, (real, ...a) => {
          if (failed++ === 0) throw failure('EIO', 'i/o error, open');
          return real(...a);
        }, () => A.forget(x));
        assert.ok(failed > 1, 'setup: the first look failed, and a later one did not');
        assert.ok(!onFile(copy).has(x), `feed ${feed}`);
      } finally {
        await ep.close();
        settings();
      }
    }
  });

  it('a lock that cannot be removed at once is removed a moment later; one that stays holds up no later save', async () => {
    const ep = await copyEndpoint();
    try {
      const copy = join(newDir(), 'copy.json');
      const c = session(ep, copy);
      const lock = (p: string): boolean => p === `${copy}.lock`;
      let left = 3;
      await withFs('unlinkSync', lock, (real, ...a) => {
        if (left-- > 0) throw failure('EPERM', 'operation not permitted, unlink');
        return real(...a);
      }, () => c.remember('one'));
      assert.ok(left <= 0 && !existsSync(`${copy}.lock`), 'tried again');
      await withFs('unlinkSync', lock, () => {
        throw failure('EPERM', 'operation not permitted, unlink');
      }, () => c.remember('two'));
      assert.ok(existsSync(`${copy}.lock`), 'setup: it stays, and names this process');
      const t = Date.now();
      await c.remember('three');
      assert.ok(Date.now() - t < 4_000, `${Date.now() - t} ms: a live holder is waited for for 5 seconds`);
      assert.deepEqual([onFile(copy).size, existsSync(`${copy}.lock`)], [3, false]);
    } finally {
      await ep.close();
    }
  });

  it('marks that cannot be written fail no search: it answers in full, and says what is not known next time', async () => {
    const ep = await copyEndpoint();
    try {
      await elsewhere(ep, 3);
      const dir = newDir();
      writeFileSync(join(dir, 'a file'), '');
      const c = session(ep, join(dir, 'copy.json'), { seqStatePath: join(dir, 'a file', 'marks.json') });
      const r = await c.recallWithShared();
      assert.deepEqual([r.cells.length, r.complete, ep.reads()], [3, true, 3]);
      assert.match(r.localCacheResidual ?? '', /^this answer is complete, but the file SAIHM_SEQ_STATE_PATH names could not be written \((?:ENOTDIR|EEXIST|ENOENT)\)/);
      // The versions it answered are known in this session all the same: an edit starts from them.
      const [first] = r.cells as [RecalledCell];
      await assert.doesNotReject(async () => {
        try {
          await c.remember('edited', { cellId: first.cellId });
        } catch (e) {
          if (!/a file/.test((e as Error).message)) throw e; // the save is stored, and names the same file
        }
      });
      assert.equal((await session(ep, undefined).recallOne(first.cellId))?.plaintext, 'edited');
    } finally {
      await ep.close();
    }
  });
});

describe('a file of ours that another program has open, on Windows', () => {
  /** `during` where every rename onto a file is refused the first `times` times; how often the most refused one was tried. */
  async function held(times: number, during: () => unknown, code = 'EPERM', platform = 'win32'): Promise<number> {
    const here = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const tries = new Map<string, number>();
    const files = new Map<string, Set<string>>();
    Object.defineProperty(process, 'platform', { ...here, value: platform });
    try {
      await withFs('renameSync', () => true, (real, from, to) => {
        const n = (tries.get(to) ?? 0) + 1;
        tries.set(to, n);
        if (n <= times + 1) files.set(to, (files.get(to) ?? new Set()).add(from));
        if (n <= times) throw failure(code, `refused, rename (${n})`);
        return real(from, to);
      }, async () => void (await during()));
    } finally {
      Object.defineProperty(process, 'platform', here);
    }
    // A virus scanner opens each new file: a new one at each try would be refused like the first, and stay.
    if (times !== Infinity) for (const [to, from] of files) assert.equal(from.size, 1, `${basename(to)}: one temporary file for all tries`);
    return Math.max(0, ...tries.values());
  }

  it('is replaced once that lets it go; held for longer than half a second, it stays as it was, and the last refusal is the answer', async () => {
    const dir = newDir();
    const [next, file] = [join(dir, 'next'), join(dir, 'file')];
    const replaced = async (times: number, code?: string, platform?: string) => {
      writeFileSync(file, 'old');
      writeFileSync(next, 'new');
      let thrown = '';
      const from = performance.now();
      const n = await held(times, () => {
        try {
          replaceFile(next, file);
        } catch (e) {
          thrown = (e as Error).message;
        }
      }, code, platform);
      return { n, ms: performance.now() - from, thrown, file: readFileSync(file, 'utf8'), there: readdirSync(dir).sort() };
    };
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      const { ms: _, ...r } = await replaced(9, code);
      assert.deepEqual(r, { n: 10, thrown: '', file: 'new', there: ['file'] }, code);
    }
    const never = await replaced(Infinity);
    // Tried a hundred times or so: a file that several programs read without a pause is free only for moments.
    assert.ok(never.n >= 50 && never.ms >= 490 && never.ms < 5_000, `${never.n} tries in ${never.ms} ms`);
    assert.deepEqual([never.thrown, never.file, never.there], [`EPERM: refused, rename (${never.n})`, 'old', ['file', 'next']]);
    // Not for any other reason, and nowhere else: there the first refusal is the answer.
    for (const [code, platform] of [['ENOSPC', 'win32'], ['ENOENT', 'win32'], ['EPERM', 'linux'], ['EACCES', 'darwin'], ['EBUSY', 'linux']]) {
      const r = await replaced(1, code, platform);
      assert.deepEqual([r.n, r.thrown, r.file], [1, `${code}: refused, rename (1)`, 'old'], `${code} on ${platform}`);
    }
  });

  it('a lock that was just removed, and that another session still has open, is taken as soon as that lets it go', async () => {
    const lock = join(newDir(), 'lock');
    /** What `take` answers when making the lock is refused the first `times` times, and how often it was tried. */
    const taken = async (times: number, take: () => unknown, platform = 'win32') => {
      const here = Object.getOwnPropertyDescriptor(process, 'platform')!;
      let [n, answer] = [0, undefined as unknown];
      Object.defineProperty(process, 'platform', { ...here, value: platform });
      const from = performance.now();
      try {
        await withFs('writeFileSync', (at) => at === lock, (real, ...a) => {
          if (n++ < times) throw failure('EPERM', 'operation not permitted, open');
          return real(...a);
        }, async () => {
          try {
            answer = take();
          } catch (e) {
            answer = (e as Error).message;
          }
        });
      } finally {
        Object.defineProperty(process, 'platform', here);
      }
      return { n, answer, ms: performance.now() - from, there: readdirSync(dirname(lock)) };
    };
    const locked = () => withFileLock(lock, 500, () => 'the work');
    const lease = new FileLease(lock);
    const leased = () => [lease.acquire(), lease.release()][0];
    for (const [take, right, never] of [[locked, 'the work', 'EPERM: operation not permitted, open'], [leased, 'held', 'unavailable']] as const) {
      const { ms: _, ...soon } = await taken(9, take);
      assert.deepEqual(soon, { n: 10, answer: right, there: [] });
      const not = await taken(Infinity, take);
      assert.deepEqual([not.answer, not.there], [never, []]);
      assert.ok(not.n >= 50 && not.ms >= 490 && not.ms < 5_000, `${not.n} tries in ${not.ms} ms`);
      const elsewhere = await taken(1, take, 'linux');
      assert.deepEqual([elsewhere.n, elsewhere.answer], [1, never]);
    }
  });

  it('each of them is saved all the same; one held on to stays as it was, with nothing beside it, and stops nobody', async () => {
    const home = newDir();
    const ep = await copyEndpoint();
    writeFileSync(join(home, 'free-identity.key'), MASTER.toString('hex'), { mode: 0o600 });
    settings({ SAIHM_HOME: home, SAIHM_ENDPOINT_URL: ep.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_TIER: 'PRO', SAIHM_EPHEMERAL_HOME: '0', SAIHM_ERASURE_FEED_DIR: home });
    delete process.env.SAIHM_RECALL_CACHE;
    const tree = (): Record<string, string> =>
      Object.fromEntries((readdirSync(home, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort().map((f) => [f, readFileSync(f, 'latin1')]));
    try {
      const c = SaihmProClient.bootFromEnv();
      const feed = new FileFeedStore(feedStatePath(AGENT));
      const plan = new PlanFile(defaultPlanPath(AGENT), AGENT);
      const signInAt = join(home, 'sign-in.json'); // not where `markUpgradePending` removes one
      const signIn = new SessionTokenFile(signInAt, () => ({ signIn: 2, endpoint: ep.url, agentIdHash: AGENT, tier: 'PRO', paymentMethod: undefined }));
      const folder = warmStartFolder(AGENT);
      const token = 'abcdefghij012345';
      const saves: [files: string[], save: (n: number) => unknown][] = [
        [[shareStatesPath(AGENT)], (n) => writeShareStates(shareStatesPath(AGENT), { since: null, complete: true, asOf: new Date(n).toISOString(), stopped: null, startedAt: null, counts: { live: 0, stale: 0, ended: 0, erased: 0 }, entries: [] })],
        [[feedStatePath(AGENT)], (n) => feed.save({ v: 1, operator: null, cursor: `${n}`, since: null, entries: [], seen: [] })],
        [[defaultPlanPath(AGENT)], (n) => plan.keep({ tier: n % 2 === 0 ? 'PRO' : 'PRO_FAST', paymentMethod: 'stripe' })],
        [[signInAt], (n) => signIn.keep(`a.b.c${n}`)],
        [[join(folder.dir, latestFileName(token))], (n) => writeLatestPayload(folder, token, Buffer.from(`${n}`))],
        [[defaultSeqStatePath(AGENT), defaultRecallCachePath(AGENT)], (n) => c.remember(`memory ${n}`)],
        [[defaultUpgradePendingPath(AGENT)], () => c.markUpgradePending()],
      ];
      for (const [files, save] of saves) {
        const was = tree();
        assert.equal(await held(2, () => save(1)), 3, `${files[0]}: tried again`);
        const now = tree();
        assert.deepEqual(Object.keys(now), [...new Set([...Object.keys(was), ...files])].sort());
        for (const f of files) assert.notEqual(now[f], was[f], f);
      }
      assert.equal(c.seqStateDegraded, null);
      // The marks, not even to be read for a moment: they are read again, and the session goes on keeping them.
      const marks = defaultSeqStatePath(AGENT);
      const [was, here] = [readFileSync(marks, 'utf8'), Object.getOwnPropertyDescriptor(process, 'platform')!];
      let asked = 0;
      Object.defineProperty(process, 'platform', { ...here, value: 'win32' });
      try {
        await withFs('readFileSync', (at) => at === marks, (real, ...a) => {
          if (asked++ < 2) throw failure('EBUSY', 'resource busy or locked, open');
          return real(...a);
        }, async () => void (await c.remember('memory 1, held')));
      } finally {
        Object.defineProperty(process, 'platform', here);
      }
      assert.deepEqual([asked > 2, c.seqStateDegraded, readFileSync(marks, 'utf8') !== was], [true, null, true]);
      const threw: string[] = [];
      for (const [files, save] of saves) {
        const was = tree();
        await held(Infinity, async () => {
          try {
            await save(2);
          } catch {
            threw.push(basename(files[0]!)); // to a caller that goes on without the file
          }
        });
        assert.deepEqual(tree(), was, files[0]);
      }
      assert.deepEqual(threw, ['share-states.json', latestFileName(token)]);
      assert.equal(c.seqStateDegraded, 'unwritable(EPERM)');
      // What the copy lacks is written by the next save.
      await c.remember('memory 3');
      assert.deepEqual([...onFile(defaultRecallCachePath(AGENT)).values()].sort(), ['memory 1', 'memory 1, held', 'memory 2', 'memory 3']);
    } finally {
      settings();
      await ep.close();
    }
  });
});

describe('a copy an older version left unencrypted', () => {
  /** As versions before 0.16.0 wrote it. */
  const old = (cells: readonly RecalledCell[]): string => JSON.stringify(Object.fromEntries(cells.map((c) => [c.cellId, { cellId: c.cellId, plaintext: c.plaintext, seq: c.seq, commitmentHash: c.commitmentHash }])));
  async function withHome(run: (home: string, ep: CopyEndpoint, boot: (more?: Record<string, string>) => SaihmProClient) => Promise<void>): Promise<void> {
    const home = newDir();
    const ep = await copyEndpoint();
    writeFileSync(join(home, 'free-identity.key'), MASTER.toString('hex'), { mode: 0o600 });
    const base = { SAIHM_HOME: home, SAIHM_ENDPOINT_URL: ep.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_TIER: 'PRO', SAIHM_EPHEMERAL_HOME: '0', SAIHM_ERASURE_FEED_DIR: join(home, 'feed') };
    const boot = (more: Record<string, string> = {}): SaihmProClient => {
      settings({ ...base, ...more });
      if (more.SAIHM_RECALL_CACHE === undefined) delete process.env.SAIHM_RECALL_CACHE;
      return SaihmProClient.bootFromEnv();
    };
    settings(base);
    try {
      await run(home, ep, boot);
    } finally {
      settings();
      await ep.close();
    }
  }
  const holding = (home: string, text: string): string[] =>
    (readdirSync(home, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((f) => f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(text)).map((f) => f.name);

  it('is taken into the encrypted one before it goes: a plan with no reads left finds its memories, and only what changed is read', async () => {
    await withHome(async (home, ep, boot) => {
      const ids = await elsewhere(ep, 6);
      const cells = await session(ep, undefined).recall();
      const legacy = legacyRecallCachePath(AGENT);
      const sealed = defaultRecallCachePath(AGENT);
      writeFileSync(legacy, old(cells), { mode: 0o600 });
      ep.left = 0;
      const reads = ep.reads();
      const c = boot();
      assert.deepEqual([c.oldRecallCopy, existsSync(legacy), holding(home, 'elsewhere 3')], ['removed', false, []], 'nothing is left in the clear');
      const r = await c.recallWithShared('elsewhere', { parts: true });
      assert.deepEqual([r.cells.length, r.complete, ep.reads() - reads], [6, true, 0]);
      // Since then one was edited elsewhere, and one erased: neither is answered from the old copy.
      ep.left = 1;
      writeFileSync(legacy, old(cells), { mode: 0o600 });
      rmSync(sealed);
      const other = session(ep, undefined);
      ep.left = undefined;
      await other.recallOne(ids[0]!);
      await other.remember('edited elsewhere', { cellId: ids[0]! });
      process.env.SAIHM_ERASURE_FEED = '0';
      await other.forget(ids[1]!);
      const before = ep.reads();
      const later = await boot().recallWithShared();
      const texts = new Map(later.cells.map((x) => [x.cellId, x.plaintext]));
      assert.deepEqual([texts.size, texts.get(ids[0]!), texts.has(ids[1]!), ep.reads() - before], [5, 'edited elsewhere', false, 1]);
      assert.ok(!onFile(sealed).has(ids[1]!), 'the erased one left the encrypted copy at that search');
    });
  });

  it('erased here before, it is not taken in; an older version of what the encrypted copy holds replaces nothing', async () => {
    await withHome(async (_home, ep, boot) => {
      const first = boot();
      const x = (await first.remember('v1')).cellId;
      const y = (await first.remember('to erase')).cellId;
      const cells = await first.recall();
      await first.remember('v2', { cellId: x });
      await first.forget(y);
      writeFileSync(legacyRecallCachePath(AGENT), old(cells), { mode: 0o600 });
      const c = boot();
      assert.deepEqual(onFile(defaultRecallCachePath(AGENT)), new Map([[x, 'v2']]));
      const reads = ep.reads();
      assert.deepEqual([(await c.recall()).map((r) => r.plaintext), ep.reads() - reads], [['v2'], 0]);
    });
  });

  it('stays where it is when the encrypted one cannot be saved, and the next start tries again', async () => {
    await withHome(async (_home, ep, boot) => {
      await elsewhere(ep, 2);
      const cells = await session(ep, undefined).recall();
      const legacy = legacyRecallCachePath(AGENT);
      writeFileSync(legacy, old(cells), { mode: 0o600 });
      const sealed = defaultRecallCachePath(AGENT);
      let c!: SaihmProClient;
      await withFs('writeFileSync', (p) => p.startsWith(`${sealed}.tmp.`), () => {
        throw failure('ENOSPC', 'no space left on device, write');
      }, async () => (c = boot()));
      assert.deepEqual([c.oldRecallCopy, existsSync(legacy)], ['not-removed', true]);
      assert.deepEqual([boot().oldRecallCopy, existsSync(legacy), onFile(sealed).size], ['removed', false, 2]);
    });
  });

  it('with SAIHM_RECALL_CACHE=0 it goes, and so does an encrypted one that an earlier session kept; nothing else does', async () => {
    await withHome(async (home, ep, boot) => {
      await boot().remember('kept by an earlier session');
      const sealed = defaultRecallCachePath(AGENT);
      const stranded = `${sealed}.tmp.999999.1700000000000`;
      writeFileSync(stranded, 'cut short');
      const others = [join(home, basename(sealed).replace(/[0-9a-f]{16}/, '0'.repeat(16))), join(home, 'mine.json')];
      for (const f of others) writeFileSync(f, 'another identity, or the user');
      assert.ok(existsSync(sealed), 'setup');
      const off = { SAIHM_RECALL_CACHE: '0', SAIHM_RECALL_CACHE_PATH: others[1]! };
      const client = boot(off);
      // Not at a status alone: SHM's service asks for nothing else, with `0`, beside a client that keeps its copy.
      await client.status();
      assert.deepEqual([client.oldRecallCopy, existsSync(sealed)], [null, true]);
      await client.listVersions();
      assert.equal(client.oldRecallCopy, 'removed');
      assert.deepEqual([existsSync(sealed), existsSync(stranded), ...others.map((f) => readFileSync(f, 'utf8'))], [false, false, 'another identity, or the user', 'another identity, or the user']);
      assert.ok(existsSync(join(home, 'free-identity.key')));
      const next = boot(off);
      await next.listVersions();
      assert.equal(next.oldRecallCopy, null, 'nothing left to remove');
      // Never through a link.
      symlinkSync(others[1]!, sealed);
      const last = boot(off);
      await last.listVersions();
      assert.deepEqual([last.oldRecallCopy, readFileSync(others[1]!, 'utf8')], ['not-removed', 'another identity, or the user']);
    });
  });

  it('with SAIHM_RECALL_CACHE=0 a save as the first request removes it too, and so does a request whose sign-in fails', async () => {
    await withHome(async (_home, _ep, boot) => {
      const sealed = defaultRecallCachePath(AGENT);
      const off = { SAIHM_RECALL_CACHE: '0' };
      const kept = async (): Promise<void> => {
        await boot().remember('kept by an earlier session');
        assert.ok(existsSync(sealed), 'setup');
      };
      await kept();
      const saves = boot(off);
      await saves.remember('the first request of this session');
      assert.deepEqual([saves.oldRecallCopy, existsSync(sealed)], ['removed', false]);
      // An erase and the end of a share are requests about memories, too.
      for (const first of [(c: SaihmProClient) => c.forget('aa'.repeat(16)), (c: SaihmProClient) => c.revokeShare('aa'.repeat(16), 'bb'.repeat(32))]) {
        await kept();
        const client = boot(off);
        await first(client).catch(() => undefined);
        assert.deepEqual([client.oldRecallCopy, existsSync(sealed)], ['removed', false], String(first));
      }
      await kept();
      const refused = boot({ ...off, SAIHM_AUTH_HEADER: '', SAIHM_TIER: 'FREE', SAIHM_ENDPOINT_URL: 'http://127.0.0.1:9/mcp' });
      await assert.rejects(refused.listVersions());
      assert.deepEqual([refused.oldRecallCopy, existsSync(sealed)], ['removed', false]);
    });
  });
});
