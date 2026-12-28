/**
 * The terminal command that saves every memory of a key to one file (0.18.0), as a real process against a local stand-in for
 * the service.
 * - It takes what this device holds, asks before it reads the rest from the plan's allowance, and stops where nobody answers.
 * - The file is new (never over one that is there), 0600, and whole or not there; it is JSON whose lines a person can read,
 *   and a program gets each text back exactly.
 * - A memory that could not be read is counted in words, named in the file, and an error code for a script.
 * - It reads with the library's public calls alone, whatever they do underneath: driven here with a client that gives what
 *   it has only when asked for a part.
 * Runner: npx tsx --test tests/server_export_memories.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveIdentity, fromHex, toHex } from '@saihm/client-pro';
import { SaihmEndpointError, SaihmProClient } from '../src/client.js';
import { findMemories, gatherMemories, memoryFileText, type MemoryReader } from '../src/memory-file.js';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = mkdtempSync(join(tmpdir(), 'saihm-export-'));
process.env.SAIHM_ERASURE_FEED_DIR = join(root, 'feed');
after(() => rmSync(root, { recursive: true, force: true }));
const KEY = '6b'.repeat(32);
const AGENT = toHex(deriveIdentity(fromHex(KEY)).agentIdHash);
const PLAIN = 'The file holds them as plain text, not encrypted: whoever can open it can read them.';

/** A home with the key in a file, so this device keeps a copy of what it reads. */
function newHome(key = KEY): string {
  const home = mkdtempSync(join(root, 'h-'));
  mkdirSync(join(home, '.saihm'));
  writeFileSync(join(home, '.saihm', 'free-identity.key'), key, { mode: 0o600 });
  return home;
}

interface Ran {
  code: number | null;
  out: string;
  err: string;
}
/**
 * The command in `home`; `typed` goes to its input, null closes the input, 'nobody' leaves a pipe that is never written to, and
 * 'answer' answers the question through a pipe that stays open, as some terminals on Windows have it.
 */
function run(ep: CopyEndpoint, home: string, args: string[], typed: string | null | { nobody: true } | { answer: string } = null, env: Record<string, string> = {}, shell = ''): Promise<Ran> {
  return new Promise((done) => {
    const words = [join(ROOT, 'node_modules/.bin/tsx'), join(ROOT, 'src/server.ts'), 'export-memories', ...args];
    const child = spawn('/bin/bash', ['-c', `${shell} exec "$0" "$@"`, ...words], {
      cwd: home,
      stdio: [typed === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH!, HOME: home, SAIHM_ENDPOINT_URL: ep.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_TIER: 'PRO', SAIHM_EPHEMERAL_HOME: '0', ...env },
    });
    let [out, err] = ['', ''];
    child.stdout!.on('data', (d) => (out += d));
    let asked = false;
    child.stderr!.on('data', (d) => {
      err += d;
      if (asked || typed === null || typeof typed === 'string' || !('answer' in typed) || !err.includes('[y/N]')) return;
      asked = true;
      child.stdin!.write(typed.answer);
    });
    if (typeof typed === 'string') child.stdin!.end(typed);
    const late = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', (code) => (clearTimeout(late), done({ code, out, err })));
  });
}

/** Memories that no line-by-line form keeps by luck: ends, blanks, other line breaks, quotes, letters in two parts. */
const TEXTS = [
  'Branches are called lk/398-mail-footer\nNo feature/ in front.',
  '  two spaces before, a tab\tinside, "quotes" and a \\ backslash\n\n\nthree breaks above, one at the end\n',
  'Windows\r\nlines, a \u2028 separator, Müller as Mu\u0308ller, \ud83d\ude80, a \u0007 bell',
];
async function stored(texts: readonly string[] = TEXTS): Promise<{ ep: CopyEndpoint; ids: string[] }> {
  const ep = await copyEndpoint();
  const c = new SaihmProClient(ep.url, 'Bearer test', fromHex(KEY), { tier: 'PRO' });
  const ids: string[] = [];
  for (const t of texts) ids.push((await c.remember(t)).cellId);
  return { ep, ids };
}
const texts = (file: string): Record<string, string> =>
  Object.fromEntries((JSON.parse(readFileSync(file, 'utf8')) as { memories: { cellId: string; text: string[] }[] }).memories.map((m) => [m.cellId, m.text.join('\n')]));

test('every memory in one new file: 0600, each text exactly, readable line by line; a device that holds them all is asked nothing and reads nothing', async () => {
  const { ep, ids } = await stored();
  try {
    const home = newHome();
    const began = Date.now();
    const first = await run(ep, home, ['--yes', 'all.json']);
    assert.deepEqual([first.code, first.err], [0, 'Reading 3 memories.\n'], first.out);
    assert.equal(ep.reads(), 3);
    const file = join(home, 'all.json');
    assert.ok(first.out.includes(`SAIHM memories written: ${file}\n  memories: 3, of the key here (agent ID ${AGENT}), as of ${JSON.parse(readFileSync(file, 'utf8')).exportedAt}\n`), first.out);
    assert.ok(first.out.trimEnd().endsWith(PLAIN), 'the last thing it says is that nothing in the file is encrypted');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(texts(file), Object.fromEntries(ids.map((id, i) => [id, TEXTS[i]!])));
    const raw = readFileSync(file, 'utf8');
    const saved = JSON.parse(raw);
    assert.deepEqual([saved.kind, saved.version, saved.agentIdHash, saved.count, saved.notRead], ['saihm-memories', 1, AGENT, 3, []]);
    assert.match(saved.about, /as plain text, not encrypted\./);
    for (const m of saved.memories) {
      assert.deepEqual(Object.keys(m), ['cellId', 'seq', 'savedAt', 'text']);
      assert.ok(Math.abs(Date.parse(m.savedAt) - began) < 600_000, `saved a moment ago: ${m.savedAt}`);
    }
    assert.ok(Math.abs(Date.parse(saved.exportedAt) - Date.now()) < 600_000);
    // A person sees each line of a text on a line of its own, as it was written.
    assert.ok(raw.includes('        "Branches are called lk/398-mail-footer",\n        "No feature/ in front."\n'), raw.slice(0, 900));
    assert.ok(!raw.includes(KEY) && !(first.out + first.err).includes(KEY), 'no key anywhere');
    // Again on this device: the copy holds them all.
    const again = await run(ep, home, ['again.json'], { nobody: true });
    assert.deepEqual([again.code, again.err, ep.reads()], [0, '', 3], 'no question, no read');
    assert.deepEqual({ ...JSON.parse(readFileSync(join(home, 'again.json'), 'utf8')), exportedAt: 0 }, { ...saved, exportedAt: 0 }, 'the days they were saved included');
    assert.deepEqual(readdirSync(home).sort(), ['.saihm', 'again.json', 'all.json'], 'nothing else is left behind');
  } finally {
    await ep.close();
  }
});

test('it asks before it reads from the allowance, by the number of memories this device lacks; anything but yes, or nobody there, reads nothing and writes nothing', async () => {
  const { ep } = await stored();
  try {
    const home = newHome();
    const asked = 'This reads 3 memories from your allowance. Go on? [y/N] ';
    for (const [what, typed, said] of [
      ['no', 'n\n', 'saihm: no file written - nothing was read.\n'],
      ['enter alone', '\n', 'saihm: no file written - nothing was read.\n'],
      ['another word', 'yesterday\n', 'saihm: no file written - nothing was read.\n'],
      ['an input that is closed, as a job has it', null, 'saihm: no file written - nobody answered. Add --yes to go on without the question. Nothing was read.\n'],
      ['a pipe that nobody writes to', { nobody: true }, 'saihm: no file written - nobody answered. Add --yes to go on without the question. Nothing was read.\n'],
      ['no, through a pipe that stays open', { answer: 'n\n' }, 'saihm: no file written - nothing was read.\n'],
    ] as const) {
      const r = await run(ep, home, ['all.json'], typed);
      assert.deepEqual([r.code, r.out], [1, ''], what);
      assert.ok(r.err.startsWith(asked) && r.err.endsWith(said), `${what}: ${JSON.stringify(r.err)}`);
      assert.deepEqual([ep.reads(), existsSync(join(home, 'all.json'))], [0, false], what);
    }
    for (const [i, typed] of ['y\n', 'Yes\n', { answer: 'y\n' }].entries()) {
      const other = newHome();
      const r = await run(ep, other, ['all.json'], typed);
      assert.deepEqual([r.code, r.err, ep.reads()], [0, `${asked}Reading 3 memories.\n`, 3 * (i + 1)], JSON.stringify(typed));
    }
    // One of them is not on this device: only that one is read, and asked about.
    const device = newHome();
    await run(ep, device, ['--yes', 'all.json']);
    await new SaihmProClient(ep.url, 'Bearer test', fromHex(KEY), { tier: 'PRO' }).remember('saved elsewhere');
    const before = ep.reads();
    const r = await run(ep, device, ['later.json'], 'y\n');
    assert.deepEqual([r.code, r.err, ep.reads() - before], [0, 'This reads 1 memory from your allowance. Go on? [y/N] Reading 1 memory.\n', 1]);
  } finally {
    await ep.close();
  }
});

test('never over anything: a file, a link, a folder, a folder that is not there; a word too many, no name, a name shaped like a key: said before any request', async () => {
  const { ep } = await stored();
  try {
    const home = newHome();
    writeFileSync(join(home, 'mine.txt'), 'mine');
    symlinkSync(join(home, 'nowhere'), join(home, 'link'));
    mkdirSync(join(home, 'folder'));
    const before = ep.calls();
    const taken = 'saihm: no file written - a file or link by that name exists already, and export-memories never writes over one. Name a new file.\n';
    for (const [args, code, said] of [
      [['mine.txt'], 1, taken],
      [['link'], 1, taken],
      [['folder'], 1, taken],
      [['no/such/folder.json'], 1, 'saihm: no file written - that file could not be written: ENOENT. Name a new file in a folder that you can write in and that has room for it.\n'],
      [['n'.repeat(250)], 1, 'saihm: no file written - that file could not be written: ENAMETOOLONG. Name a new file in a folder that you can write in and that has room for it.\n'],
      [[KEY], 1, 'saihm: no file written - that file name has the shape of a key, passphrase or token, so it is not used. Name another file.\n'],
      [[], 2, 'saihm: export-memories takes the name of the file to write, and --yes to read what it needs without asking.\n'],
      [[''], 2, 'saihm: export-memories takes the name of the file to write, and --yes to read what it needs without asking.\n'],
      [['a.json', 'b.json'], 2, 'saihm: export-memories takes the name of the file to write, and --yes to read what it needs without asking.\n'],
      [['--help'], 2, 'saihm: export-memories takes the name of the file to write, and --yes to read what it needs without asking.\n'],
    ] as [string[], number, string][]) {
      const r = await run(ep, home, [...args, ...(code === 1 ? ['--yes'] : [])]);
      assert.deepEqual([r.code, r.out, r.err], [code, '', said], JSON.stringify(args));
    }
    assert.equal(ep.calls(), before, 'nothing was asked of the service');
    assert.equal(readFileSync(join(home, 'mine.txt'), 'utf8'), 'mine');
    assert.deepEqual(readdirSync(home).sort(), ['.saihm', 'folder', 'link', 'mine.txt']);
    // One that appears while the memories are being read.
    ep.holdMany = async () => writeFileSync(join(home, 'new.json'), 'theirs');
    const r = await run(ep, home, ['--yes', 'new.json']);
    assert.deepEqual([r.code, r.out, r.err], [1, '', `Reading 3 memories.\n${taken}`]);
    assert.equal(readFileSync(join(home, 'new.json'), 'utf8'), 'theirs');
  } finally {
    await ep.close();
  }
});

test('the file is a picture of the moment its list was made: what is saved later is nobody\'s to miss, what is erased before its turn is left out, and nothing is asked once the memories are read', async () => {
  const { ep, ids } = await stored();
  const other = new SaihmProClient(ep.url, 'Bearer test', fromHex(KEY), { tier: 'PRO' });
  try {
    const home = newHome();
    ep.stepRows = 1;
    let during = 0;
    let meanwhile: Promise<unknown> | undefined;
    ep.holdMany = () =>
      (meanwhile ??= (async () => {
        during = Date.now();
        await other.forget(ids[0]!);
        for (const id of ids.slice(1)) {
          await other.recallOne(id);
          await other.remember('the newer text', { cellId: id });
        }
        await other.remember('saved meanwhile');
      })());
    const before = Date.now();
    const r = await run(ep, home, ['--yes', 'all.json']);
    await meanwhile;
    assert.deepEqual([r.code, r.err], [0, 'Reading 3 memories.\n']);
    const saved = JSON.parse(readFileSync(join(home, 'all.json'), 'utf8'));
    assert.deepEqual([saved.count, saved.notRead, Object.keys(texts(join(home, 'all.json'))).sort()], [2, [], [ids[1], ids[2]].sort()]);
    const at = Date.parse(saved.exportedAt);
    assert.ok(before <= at && at <= during, `${saved.exportedAt}: before anything was read`);
    assert.ok(r.out.includes(`\n  memories: 2, of the key here (agent ID ${AGENT}), as of ${saved.exportedAt}\n`), r.out);
    assert.match(saved.about, /^Every memory that one SAIHM key had at exportedAt, as plain text, not encrypted\. One that was erased or changed while the file was being made can be missing here, or be in its newer text\. /);
    assert.ok(Object.values(texts(join(home, 'all.json'))).includes('the newer text'), 'and one is');
    // With nothing going on beside it: the shares first, then the list and the memories, and nothing after them.
    [ep.holdMany, ep.stepRows, ep.sharesPaged] = [undefined, undefined, true];
    const began = ep.asked.length;
    const log = ep.log.length;
    assert.equal((await run(ep, newHome(), ['--yes', 'all.json'])).code, 0);
    assert.deepEqual(ep.asked.slice(began).map((a) => a.cellIds.length).filter((n) => n > 0), [3]);
    assert.doesNotMatch(String(ep.log.slice(log).at(-1)), /^(list|shares)/, JSON.stringify(ep.log.slice(log)));
  } finally {
    await ep.close();
  }
});

test('why memories are missing, and the way on: no reads left, fewer than it needs, the storage, no network', async () => {
  const { ep, ids } = await stored();
  try {
    const none = 'SAIHM error [quota_hard_cap] (status 429): ';
    const more = "To read more of them, upgrade, or wait for a paid plan's next month.\n";
    ep.left = 0;
    const nothing = await run(ep, newHome(), ['all.json'], { nobody: true });
    assert.deepEqual([nothing.code, nothing.out, nothing.err], [1, '', `saihm: no file written - ${none}3 of your 3 memories are not loaded: no reads are left for them. ${more}`], 'no question about reads that are not there');
    ep.left = 1;
    const home = newHome();
    const some = await run(ep, home, ['some.json'], 'y\n');
    assert.equal(some.code, 1);
    assert.equal(
      some.err,
      'This needs 3 reads, more than the 1 you have left: the file will lack the rest. Go on? [y/N] Reading 1 memory.\n' +
        `saihm: the file lacks 2 of your 3 memories, and says which. ${none}2 of your 3 memories are not loaded: no reads are left for them. ${more}  Run this again when that has changed, with a new file name.\n`,
    );
    const saved = JSON.parse(readFileSync(join(home, 'some.json'), 'utf8'));
    const lacks = saved.notRead as { cellId: string; why: string }[];
    assert.deepEqual([saved.count, [...lacks.map((m) => m.cellId), saved.memories[0].cellId].sort(), lacks.map((m) => m.why)], [1, [...ids].sort(), Array(2).fill('no reads were left for it')]);
    ep.left = undefined;
    ep.unreadable = new Set([ids[1]!]);
    const storage = await run(ep, newHome(), ['--yes', 'all.json']);
    assert.ok(storage.err.endsWith('saihm: the file lacks 1 of your 3 memories, and says which. SAIHM error [memories_unreadable]: Try again later: SAIHM could not read 1 of your 3 memories just now.\n  Run this again when that has changed, with a new file name.\n'), storage.err);
    const [there] = readdirSync(root).filter((f) => existsSync(join(root, f, 'all.json')) && JSON.parse(readFileSync(join(root, f, 'all.json'), 'utf8')).notRead?.[0]?.cellId === ids[1]);
    assert.equal(JSON.parse(readFileSync(join(root, there!, 'all.json'), 'utf8')).notRead[0].why, 'the service could not read it just then');
    const gone = newHome();
    const closed = await run({ ...ep, url: 'http://127.0.0.1:9/mcp' }, gone, ['--yes', 'all.json']);
    assert.equal(closed.code, 1);
    assert.match(closed.err, /^saihm: no file written - SAIHM error \[network\]: /);
    assert.deepEqual(readdirSync(gone), ['.saihm']);
  } finally {
    await ep.close();
  }
});

test('one memory that does not open holds up no other: the file has the rest and names it with why, the reads are those that were said, and a second try pays for that one alone', async () => {
  const { ep, ids } = await stored();
  try {
    const stranger = new SaihmProClient(ep.url, 'Bearer test', fromHex('9d'.repeat(32)), { tier: 'PRO' });
    const bad = (await stranger.remember('of another key')).cellId;
    const home = newHome();
    ep.left = 8; // the four are more than a search would read by itself
    const could = (n: number): string => `saihm: the file lacks ${n} of your 4 memories, and says which. SAIHM could not open one of them: ${bad}. If that stays so, email ops@saihm.net.\n`;
    const first = await run(ep, home, ['one.json'], 'y\n');
    assert.deepEqual([first.code, ep.counted()], [1, 4], first.err);
    assert.equal(first.err, `This reads 4 memories from your allowance. Go on? [y/N] Reading 4 memories.\n${could(1)}`);
    const file = JSON.parse(readFileSync(join(home, 'one.json'), 'utf8'));
    assert.deepEqual([file.count, Object.keys(texts(join(home, 'one.json'))).sort()], [3, [...ids].sort()]);
    assert.deepEqual(file.notRead, [{ cellId: bad, why: 'it could not be opened with this key' }]);
    const second = await run(ep, home, ['two.json'], 'y\n');
    assert.deepEqual([second.code, ep.counted()], [1, 5], 'the three that are on this device are read no more');
    assert.ok(second.err.startsWith('This reads 1 memory from your allowance. Go on? [y/N] '), second.err);
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'two.json'), 'utf8')).memories, file.memories);
    ep.left = undefined;
    // Beside one that the service cannot read just now: each with its own reason, in the file and at the terminal.
    ep.unreadable = new Set([ids[0]!]);
    const other = newHome();
    const both = await run(ep, other, ['--yes', 'both.json']);
    assert.ok(both.err.endsWith(`${could(2)}  SAIHM error [memories_unreadable]: Try again later: SAIHM could not read 1 of your 4 memories just now.\n  Run this again when that has changed, with a new file name.\n`), both.err);
    const why = Object.fromEntries((JSON.parse(readFileSync(join(other, 'both.json'), 'utf8')).notRead as { cellId: string; why: string }[]).map((m) => [m.cellId, m.why]));
    assert.deepEqual([Object.keys(why).sort(), why[ids[0]!]], [[bad, ids[0]!].sort(), 'the service could not read it just then']);
    // Nothing but memories of another key: no file, and the error says so.
    for (const id of ids) await new SaihmProClient(ep.url, 'Bearer test', fromHex(KEY), { tier: 'PRO' }).forget(id);
    ep.unreadable = undefined;
    const counted = ep.counted();
    const none = await run(ep, newHome(), ['--yes', 'none.json']);
    assert.deepEqual([none.code, none.out], [1, '']);
    assert.equal(none.err, `Reading 1 memory.\nsaihm: no file written - your one memory could not be read. SAIHM could not open it: ${bad}. If that stays so, email ops@saihm.net.\n`);
    assert.equal(ep.counted() - counted, 1, 'read once');
    // Two of another key, and one of this key that is erased right after it was listed.
    const bad2 = (await stranger.remember('of another key, too')).cellId;
    const two = await run(ep, newHome(), ['--yes', 'none.json']);
    assert.match(two.err, new RegExp(`\nsaihm: no file written - none of your 2 memories could be read\\. SAIHM could not open 2 of them: (${bad}, ${bad2}|${bad2}, ${bad})\\. `));
    const last = await stored(['the only one']);
    try {
      let lists = 0;
      last.ep.holdList = async () => {
        if (++lists === 1) await new SaihmProClient(last.ep.url, 'Bearer test', fromHex(KEY), { tier: 'PRO' }).forget(last.ids[0]!);
      };
      const gone = await run(last.ep, newHome(), ['--yes', 'gone.json']);
      assert.deepEqual([gone.code, gone.err], [1, 'Reading 1 memory.\nsaihm: no file written - your one memory could not be read just now. Run this again later.\n']);
    } finally {
      await last.ep.close();
    }
  } finally {
    await ep.close();
  }
});

test('memories that only a newer version reads: the file and the terminal say how many are not in it, and a script sees an error; a number that is none is ignored', async () => {
  const { ep } = await stored();
  try {
    const home = newHome();
    const said = '3 more of your memories need a newer version of SAIHM: update it to read them.';
    const plain = await run(ep, home, ['--yes', 'plain.json']);
    assert.equal(plain.code, 0, plain.err);
    const file = (name: string): Record<string, unknown> => ({ ...JSON.parse(readFileSync(join(home, name), 'utf8')), exportedAt: 0 });
    assert.ok(!('needNewer' in file('plain.json')));
    ep.needNewer = 3;
    const newer = await run(ep, home, ['--yes', 'newer.json']);
    assert.deepEqual([newer.code, newer.err], [1, `saihm: the file is not complete. ${said}\n`]);
    ep.needNewer = 1;
    const single = await run(ep, home, ['--yes', 'single.json']);
    assert.equal(single.err, 'saihm: the file is not complete. 1 more of your memories needs a newer version of SAIHM: update SAIHM to read it.\n');
    assert.match(newer.out, /\n {2}memories: 3, of the key here/);
    assert.deepEqual(file('newer.json'), { ...file('plain.json'), needNewer: { about: said, count: 3 } });
    ep.needNewer = '3';
    const none = await run(ep, home, ['--yes', 'none.json']);
    assert.deepEqual([none.code, none.err, none.out.replace('none.json', 'plain.json')], [0, '', plain.out.replace(/as of \S+/, /as of \S+/.exec(none.out)![0])]);
    assert.deepEqual(file('none.json'), file('plain.json'));
    // Nothing but such memories.
    const c = new SaihmProClient(ep.url, 'Bearer test', fromHex(KEY), { tier: 'PRO' });
    for (const m of await c.recall()) await c.forget(m.cellId);
    ep.needNewer = 3;
    const only = await run(ep, newHome(), ['--yes', 'only.json']);
    assert.deepEqual([only.code, only.err], [1, `saihm: no file written - this version reads none of the memories under the key here (agent ID ${AGENT}). 3 of your memories need a newer version of SAIHM: update it to read them.\n`]);
  } finally {
    await ep.close();
  }
});

const TERMINAL = process.platform === 'linux' && /util-linux/.test(spawnSync('script', ['--version'], { encoding: 'utf8' }).stdout ?? '');
test('a Ctrl-C at the question, or while the memories are read: an error for a script, no file, and what was read is not paid for again', { skip: !TERMINAL }, async () => {
  const { ep } = await stored();
  try {
    const home = newHome();
    const env = { PATH: process.env.PATH!, HOME: home, SAIHM_ENDPOINT_URL: ep.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_TIER: 'PRO', SAIHM_EPHEMERAL_HOME: '0' };
    /** The command at a terminal, with a Ctrl-C once it has said `at`, and `then` is there. */
    const pressed = async (args: string[], at: string, then?: Promise<void>): Promise<{ code: number; out: string }> => {
      const words = [join(ROOT, 'node_modules/.bin/tsx'), join(ROOT, 'src/server.ts'), 'export-memories', ...args];
      const p = spawn('script', ['-qec', words.map((w) => `'${w}'`).join(' '), '/dev/null'], { cwd: home, env });
      let [out, done] = ['', false];
      p.stdout.on('data', (d) => {
        out += d;
        if (done || !out.includes(at)) return;
        done = true;
        void Promise.resolve(then).then(() => p.stdin.write('\u0003'));
      });
      const code = await new Promise<number>((r) => p.on('close', (c) => r(c ?? -1)));
      return { code, out: out.replace(/\r|\u001b\[[\d;]*[A-Za-z]/g, '') };
    };
    const asked = await pressed(['all.json'], 'Go on? [y/N]');
    assert.deepEqual([asked.code, ep.reads(), readdirSync(home)], [1, 0, ['.saihm']], asked.out);
    assert.ok(asked.out.endsWith('Go on? [y/N] \nsaihm: no file written - stopped at the question. Nothing was read.\n'), JSON.stringify(asked.out));
    // The first step has brought two memories, which are saved before the next one is asked for; that one never ends.
    ep.stepRows = 2;
    let steps = 0;
    let next = (): void => undefined;
    const askedFor = new Promise<void>((r) => (next = r));
    ep.holdMany = () => (++steps === 1 ? Promise.resolve() : (next(), new Promise(() => undefined)));
    const reading = await pressed(['all.json', '--yes'], 'Reading 3 memories.', askedFor);
    assert.ok(reading.code !== 0, reading.out);
    assert.deepEqual(readdirSync(home), ['.saihm']);
    ep.holdMany = undefined;
    const again = await run(ep, home, ['--yes', 'all.json']);
    assert.deepEqual([again.code, again.err], [0, 'Reading 1 memory.\n']);
  } finally {
    await ep.close();
  }
});

test('a Ctrl-C, or another word to end, while the file is written waits for its end: a whole file, never a part of one', { skip: process.platform === 'win32' }, async () => {
  const { ep, ids } = await stored();
  try {
    // The first piece that goes into the file brings the word.
    const press = join(root, 'press.mjs');
    writeFileSync(
      press,
      "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst write = fs.writeFileSync;\nfs.writeFileSync = (to, what, ...how) => {\n" +
        "  if (typeof to === 'number' && String(what).includes('saihm-memories')) process.kill(process.pid, process.env.WORD);\n  return write(to, what, ...how);\n};\nsyncBuiltinESMExports();\n",
    );
    for (const WORD of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const home = newHome();
      const r = await run(ep, home, ['--yes', 'all.json'], null, { NODE_OPTIONS: `--import=${press}`, WORD });
      assert.equal(r.code, 0, `${WORD}: ${r.err}`);
      assert.deepEqual(Object.keys(texts(join(home, 'all.json'))).sort(), [...ids].sort());
    }
  } finally {
    await ep.close();
  }
});

test('an export that is killed before its file has its name leaves nothing by that name; the next one into that folder removes what was left there, and says so, and nothing that a running process writes or that is not named as its own; outputs that nobody reads to their end break nothing', { skip: process.platform === 'win32' }, async () => {
  const { ep, ids } = await stored();
  const removed = 'Temporary files that an earlier run left in the folder of your new file have been removed.\n';
  try {
    const kill = join(root, 'kill.mjs');
    writeFileSync(
      kill,
      "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nimport { isMainThread } from 'node:worker_threads';\nconst { AT, HOME } = process.env;\nconst { writeFileSync: write, unlinkSync: unlink } = fs;\nfs.writeFileSync = (to, what, ...how) => {\n" +
        "  if (AT !== 'writing' || typeof to !== 'number' || !String(what).includes('saihm-memories')) return write(to, what, ...how);\n  write(to, String(what).slice(0, 100));\n  process.kill(process.pid, 'SIGKILL');\n};\n" +
        "fs.unlinkSync = (name) => (AT === 'trying' && String(name).includes('all.json') ? process.kill(process.pid, 'SIGKILL') : unlink(name));\nsyncBuiltinESMExports();\n" +
        "if (AT === 'numbered' && isMainThread) write(`${HOME}/all.json.saihm-tmp.${process.pid}`, 'of an earlier process');\n",
    );
    // One with the number of a process that is there stays, and is named: that may be the run that writes it, or another by now.
    const mayBeWritten = 'A temporary file of a SAIHM command lies in the folder of your new file. If no such command is running, delete it, since it can hold memories or a key in plain text: ';
    const stay = [`mine.json.saihm-tmp.${process.pid}`, 'all.json.saihm-tmp.9999999a', 'notes.saihm-tmp.txt'];
    for (const [AT, next, said] of [['writing', 'other.json', removed], ['trying', 'all.json', `${removed}Reading 3 memories.\n`]] as const) {
      const home = newHome();
      const killed = await run(ep, home, ['--yes', 'all.json'], null, { NODE_OPTIONS: `--import=${kill}`, AT });
      assert.notEqual(killed.code, 0);
      const [left, ...more] = readdirSync(home).filter((f) => f !== '.saihm');
      assert.ok(left?.startsWith('all.json.saihm-tmp.') && more.length === 0, `${AT}: what it had made stands under another name`);
      for (const f of stay) writeFileSync(join(home, f), 'theirs');
      writeFileSync(join(home, `${left}.1`), 'the second file of an add-client that was killed, too');
      const again = await run(ep, home, ['--yes', next]);
      assert.deepEqual([again.code, again.err], [0, said.replace(removed, `${removed}${mayBeWritten}${join(home, stay[0]!)}\n`)], AT);
      assert.deepEqual([Object.keys(texts(join(home, next))).sort(), readdirSync(home).sort()], [[...ids].sort(), ['.saihm', next, ...stay].sort()], AT);
    }
    // In a container the numbers come again: one was left with this very number, and one with that of tsx, which still runs.
    const home = newHome();
    const numbered = await run(ep, home, ['--yes', 'all.json'], null, { NODE_OPTIONS: `--import=${kill}`, AT: 'numbered' });
    const running = readdirSync(home).find((f) => f.startsWith('all.json.saihm-tmp.'));
    assert.deepEqual([numbered.code, numbered.err, readdirSync(home).length], [0, `${removed}${mayBeWritten}${join(home, running!)}\nReading 3 memories.\n`, 3]);
    // `2>&1 | head` closes both outputs, the first time with something to say on each.
    const place = newHome();
    for (const [name, both] of [['both.json', true], ['closed.json', false]] as const) {
      const p = spawn(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, 'src/server.ts'), 'export-memories', '--yes', name], { cwd: place, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH!, HOME: place, SAIHM_ENDPOINT_URL: ep.url, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_TIER: 'PRO', SAIHM_EPHEMERAL_HOME: '0' } });
      p.stdout.destroy();
      if (both) p.stderr.destroy();
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      const code = await new Promise((r) => p.on('close', r));
      assert.deepEqual([code, err, existsSync(join(place, name)) && Object.keys(texts(join(place, name))).length], [0, '', 3], name);
    }
  } finally {
    await ep.close();
  }
});

test('a link that stands where the file is tried or written first is not followed: no memory goes where it leads', { skip: process.platform === 'win32' }, async () => {
  const { ep } = await stored(['mine']);
  try {
    const trap = join(root, 'trap.mjs');
    writeFileSync(trap, "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst open = fs.openSync;\nlet n = 0;\nfs.openSync = (name, ...how) => {\n  if (String(name).includes('.saihm-tmp.') && ++n === Number(process.env.AT)) fs.symlinkSync(`${process.env.HOME}/elsewhere`, name);\n  return open(name, ...how);\n};\nsyncBuiltinESMExports();\n");
    for (const AT of ['1', '2']) {
      const home = newHome();
      const r = await run(ep, home, ['--yes', 'all.json'], null, { NODE_OPTIONS: `--import=${trap}`, AT });
      assert.deepEqual([r.code, existsSync(join(home, 'elsewhere')), existsSync(join(home, 'all.json'))], [1, false, false], `${AT}: ${r.err}`);
    }
  } finally {
    await ep.close();
  }
});

test('on a disk without hard links an empty file takes the name, and the whole one, on the disk by then, its place: nothing stays beside it, nothing at all where that is refused, and nothing is written over; killed between the two, it leaves the empty one', { skip: process.platform === 'win32' }, async () => {
  const { ep, ids } = await stored();
  try {
    const stick = join(root, 'stick.mjs');
    writeFileSync(
      stick,
      "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst { openSync: open, fsyncSync: flush, renameSync: rename } = fs;\nconst { AT, HOME } = process.env;\nconst file = `${HOME}/all.json`;\nconst fail = (code) => {\n  throw Object.assign(new Error(code), { code });\n};\nconst names = new Map();\n" +
        "fs.linkSync = () => {\n  if (AT === 'taken') fs.writeFileSync(file, 'theirs');\n  fail('EPERM');\n};\nfs.openSync = (name, ...how) => {\n  const fd = open(name, ...how);\n  names.set(fd, String(name));\n  return fd;\n};\n" +
        "fs.fsyncSync = (fd) => {\n  flush(fd);\n  if (AT === 'done' && String(names.get(fd)).startsWith(file)) fs.copyFileSync(names.get(fd), `${HOME}/flushed ${fs.existsSync(file) ? 'after' : 'before'}`);\n};\n" +
        "fs.renameSync = (from, to) => {\n  if (to !== file) return rename(from, to);\n  if (AT === 'killed') process.kill(process.pid, 'SIGKILL');\n  if (AT === 'refused') fail('EBUSY');\n  rename(from, to);\n};\nsyncBuiltinESMExports();\n",
    );
    const went = async (AT: string): Promise<Ran & { home: string; there: string[] }> => {
      const home = newHome();
      const r = await run(ep, home, ['--yes', 'all.json'], null, { NODE_OPTIONS: `--import=${stick}`, AT });
      return { ...r, home, there: readdirSync(home).filter((f) => f !== '.saihm').sort() };
    };
    const exists = 'saihm: no file written - a file or link by that name exists already, and export-memories never writes over one. Name a new file.\n';
    const done = await went('done');
    assert.deepEqual([done.code, done.err, done.there], [0, 'Reading 3 memories.\n', ['all.json', 'flushed before']]);
    assert.equal(readFileSync(join(done.home, 'flushed before'), 'utf8'), readFileSync(join(done.home, 'all.json'), 'utf8'), 'all of it was on the disk before it had its name');
    assert.deepEqual(Object.keys(texts(join(done.home, 'all.json'))).sort(), [...ids].sort());
    const refused = await went('refused');
    assert.deepEqual([refused.code, refused.out, refused.there], [1, '', []], refused.err);
    assert.match(refused.err, /\nsaihm: no file written - that file could not be written: EBUSY\. /);
    const taken = await went('taken');
    assert.deepEqual([taken.code, taken.err, taken.there, readFileSync(join(taken.home, 'all.json'), 'utf8')], [1, `Reading 3 memories.\n${exists}`, ['all.json'], 'theirs']);
    const killed = await went('killed');
    assert.notEqual(killed.code, 0);
    assert.deepEqual([killed.there.length, statSync(join(killed.home, 'all.json')).size, Object.keys(texts(join(killed.home, killed.there[1]!))).length], [2, 0, 3], 'an empty file by the name, never a part, and the whole one beside it');
    const next = await run(ep, killed.home, ['--yes', 'all.json']);
    assert.deepEqual([next.code, next.err], [1, 'Temporary files that an earlier run left in the folder of your new file have been removed.\nsaihm: no file written - an empty file by that name exists already, maybe from a run that was cut short. Delete it, or name a new file.\n']);
    assert.deepEqual([readdirSync(killed.home).sort(), statSync(join(killed.home, 'all.json')).size], [['.saihm', 'all.json'], 0]);
  } finally {
    await ep.close();
  }
});

test('what the file was written by is removed, also where another program holds it for a moment; where it stays, or a stick was pulled out with it, the command says so and names it, and the file is whole all the same', { skip: process.platform === 'win32' }, async () => {
  const { ep, ids } = await stored();
  try {
    const held = join(root, 'held.mjs');
    writeFileSync(
      held,
      "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst { openSync: open, unlinkSync: unlink, linkSync: link } = fs;\nconst { TIMES, READ_ONLY, PULLED } = process.env;\nconst fail = (code) => {\n  throw Object.assign(new Error(code), { code });\n};\nconst own = (name) => String(name).includes('/all.json.saihm-tmp.');\n" +
        "// The first of each is that of the trial, before anything is read.\nlet [opened, removed] = [0, 0];\nfs.openSync = (name, ...how) => (own(name) && ++opened === 2 && READ_ONLY === '1' ? fail('EROFS') : open(name, ...how));\n" +
        "fs.unlinkSync = (name) => (own(name) && ++removed > 1 && removed <= 1 + Number(TIMES) ? fail('EBUSY') : unlink(name));\n" +
        'fs.linkSync = (from, to) => {\n  if (!PULLED) return link(from, to);\n  fs.renameSync(PULLED, `${PULLED} pulled out`);\n  link(from, to);\n};\nsyncBuiltinESMExports();\n',
    );
    const went = async (TIMES: string, READ_ONLY = '0'): Promise<Ran & { home: string; there: string[] }> => {
      const home = newHome();
      const r = await run(ep, home, ['--yes', 'all.json'], null, { NODE_OPTIONS: `--import=${held}`, TIMES, READ_ONLY });
      return { ...r, home, there: readdirSync(home).filter((f) => f !== '.saihm').sort() };
    };
    const twice = await went('2');
    assert.deepEqual([twice.code, twice.err, twice.there], [0, 'Reading 3 memories.\n', ['all.json']]);
    const always = await went('Infinity');
    const [file, copy] = always.there.map((f) => join(always.home, f));
    assert.deepEqual([always.code, always.err, always.there.length], [0, `Reading 3 memories.\nsaihm: a temporary copy that this command made could not be removed. It holds your memories in plain text, so delete it yourself: ${copy}\n`, 2]);
    assert.ok(always.out.includes(`SAIHM memories written: ${file}\n`), always.out);
    for (const f of [file!, copy!]) assert.deepEqual(Object.keys(texts(f)).sort(), [...ids].sort());
    // Where none was made, nothing is said of one.
    const none = await went('Infinity', '1');
    assert.deepEqual([none.code, none.err, none.there], [1, 'Reading 3 memories.\nsaihm: no file written - that file could not be written: EROFS. Name a new file in a folder that you can write in and that has room for it.\n', []]);
    // A stick that is pulled out meanwhile takes it along: it is not found any more, and named all the same.
    const home = newHome();
    const drive = join(home, 'stick');
    mkdirSync(drive);
    const pulled = await run(ep, home, ['--yes', 'stick/all.json'], null, { NODE_OPTIONS: `--import=${held}`, TIMES: '0', PULLED: drive });
    const [left, ...more] = readdirSync(`${drive} pulled out`);
    assert.deepEqual([pulled.code, more, Object.keys(texts(join(`${drive} pulled out`, left!))).sort()], [1, [], [...ids].sort()], pulled.err);
    assert.equal(
      pulled.err,
      `Reading 3 memories.\nsaihm: a temporary copy that this command made could not be removed. It holds your memories in plain text, so delete it yourself: ${join(drive, left!)}\n` +
        'saihm: no file written - that file could not be written: ENOENT. Name a new file in a folder that you can write in and that has room for it.\n',
    );
  } finally {
    await ep.close();
  }
});

test('memories shared with this key stand apart, by their ids and whose they are, all of them where the service lists them by pages', async () => {
  const { ep } = await stored(['mine']);
  ep.shares = Array.from({ length: 300 }, (_, i) => ({ sharer: 'ab'.repeat(32), cellId: `theirs-${String(i).padStart(3, '0')}`, scope: 'read', expiryEpoch: null }));
  try {
    const home = newHome();
    for (const [name, paged, n, line] of [
      ['paged.json', true, 300, "  shared with this key: 300, by their ids alone: their texts are other agents'"],
      ['unpaged.json', undefined, 256, "  shared with this key: 256 or more, by their ids alone: their texts are other agents'"],
    ] as const) {
      ep.sharesPaged = paged;
      const r = await run(ep, home, ['--yes', name]);
      assert.equal(r.code, 0, r.err);
      assert.ok(r.out.split('\n').includes(line), r.out);
      const saved = JSON.parse(readFileSync(join(home, name), 'utf8'));
      assert.deepEqual([saved.count, saved.memories.length], [1, 1], 'they are not counted as this key\'s');
      assert.deepEqual([saved.sharedWithThisKey.count, saved.sharedWithThisKey.complete, saved.sharedWithThisKey.memories.length], [n, paged === true, n]);
      assert.deepEqual(saved.sharedWithThisKey.memories[7], { cellId: 'theirs-007', sharer: 'ab'.repeat(32) });
      assert.match(saved.sharedWithThisKey.about, /Their texts are not in this file\.$/);
    }
  } finally {
    await ep.close();
  }
});

test('no key here, or a key with no memories: an error that says what to do, no file, and no key made', async () => {
  const ep = await copyEndpoint();
  try {
    const bare = mkdtempSync(join(root, 'h-'));
    const none = await run(ep, bare, ['--yes', 'all.json']);
    assert.deepEqual([none.code, none.out, ep.calls()], [1, '', 0]);
    assert.match(none.err, /^saihm: no file written - no SAIHM identity is configured here\. Run export-memories where your memory lives, with the same SAIHM_\* values your MCP client gives the server there\./);
    assert.deepEqual(readdirSync(bare), [], 'no key is made, and no folder');
    const empty = await run(ep, newHome(), ['--yes', 'all.json']);
    assert.deepEqual([empty.code, empty.err], [1, `saihm: no file written - no memory is stored under the key here (agent ID ${AGENT}). Is it another one? Use the SAIHM_* values of your MCP client.\n`]);
    // Another key on this computer than the one the settings name.
    const two = newHome('7c'.repeat(32));
    const other = await run(ep, two, ['--yes', 'all.json'], null, { SAIHM_MASTER_SECRET_HEX: KEY });
    assert.equal(other.err, `saihm: no file written - no memory is stored under the key here (agent ID ${AGENT}). ~/.saihm holds another SAIHM key than the one used here, which the setting SAIHM_MASTER_SECRET_HEX names: memories saved with that key are not shown.\n`);
    assert.ok(!existsSync(join(two, 'all.json')));
  } finally {
    await ep.close();
  }
});

test('a file that cannot be written to its end is not left behind', { skip: process.platform !== 'linux' }, async () => {
  const { ep } = await stored(Array.from({ length: 4 }, (_, i) => `${i} ${'x'.repeat(100_000)}`));
  try {
    const home = newHome();
    // No file of this process may pass 64 KB, as on a disk that is full; with no copy, the export is the only large one.
    const r = await run(ep, home, ['--yes', 'all.json'], null, { SAIHM_RECALL_CACHE: '0', TSX_DISABLE_CACHE: '1' }, 'ulimit -f 64;');
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /saihm: no file written - that file could not be written: EFBIG\. Name a new file in a folder that you can write in and that has room for it\.\n$/);
    assert.deepEqual(readdirSync(home), ['.saihm']);
  } finally {
    await ep.close();
  }
});

test('the reads are the public ones: the shares first, then every memory, asked for once; a part is taken, a call that fails is made once more, and a failure of both is the first one; an endpoint that lists by reading is read once', async () => {
  const cell = (id: string) => ({ cellId: id, plaintext: `${id} text`, seq: '1', commitmentHash: '00'.repeat(32) });
  const part = { cells: [cell('a'), cell('b')], searched: 2, complete: true, missing: 0, announcements: [], announcementsTruncated: false, announcementsSkipped: false };
  const unreadable = new SaihmEndpointError(0, 'memories_unreadable', 'Try again later: SAIHM could not read 1 of your 3 memories just now.');
  const calls: string[] = [];
  const reader = (over: Partial<MemoryReader>): MemoryReader =>
    ({
      firstLines: async () => (calls.push('list'), { kind: 'list', rows: [], total: 3, notLoaded: 1, next: null, linesFollow: false, unnamed: 0 }),
      listAllShares: async () => (calls.push('shares'), { complete: false, entries: [], pages: 0, startedAt: 0, incomplete: 'unsupported' }),
      recallWithShared: async (_q?: string, opts?: object) => {
        calls.push(`read ${JSON.stringify(opts ?? null)}`);
        return { ...part, complete: false, missing: 1, reason: 'unreadable', notRead: ['c'], failure: unreadable };
      },
      ...over,
    }) as MemoryReader;
  const c = reader({});
  const found = await findMemories(c);
  assert.deepEqual(found, { total: 3, toRead: 1 });
  // A plan without a limit says null for the reads that are left: no number is made of it.
  assert.deepEqual(await findMemories(reader({ firstLines: async () => ({ kind: 'list', rows: [], total: 3, notLoaded: 1, readsLeft: null, next: null, linesFollow: false, unnamed: 0 }) })), found);
  const before = new Date().toISOString();
  const all = await gatherMemories(c, found);
  assert.deepEqual([all.cells.map((x) => x.cellId), all.notRead, all.refused, all.shared, all.sharedComplete, all.why], [['a', 'b'], [{ cellId: 'c', why: 'the service could not read it just then' }], [], [], true, unreadable]);
  assert.ok(before <= all.at && all.at <= new Date().toISOString());
  assert.deepEqual(calls.splice(0), ['list', 'shares', 'read {"parts":true,"readAll":true}'], 'and nothing after it');
  let tries = 0;
  await assert.rejects(() => gatherMemories(reader({ recallWithShared: async () => Promise.reject(++tries === 1 ? unreadable : new Error('the second')) }), found), unreadable);
  assert.equal(tries, 2);
  const later = await gatherMemories(reader({ recallWithShared: async () => (++tries === 3 ? Promise.reject(unreadable) : { ...part, cells: [...part.cells, cell('c')] }) }), found);
  assert.deepEqual([later.cells.length, later.notRead, later.why, tries], [3, [], undefined, 4]);
  // An endpoint that lists by reading: that answer is taken, and the moment is that of the call before it.
  calls.length = 0;
  const reads = reader({ firstLines: async () => ({ kind: 'recall', recall: part }) as never });
  const everyOne = await findMemories(reads);
  assert.deepEqual([everyOne.total, everyOne.toRead], [2, 0]);
  await new Promise((r) => setTimeout(r, 5));
  const taken = await gatherMemories(reads, everyOne);
  assert.deepEqual([taken.notRead, calls, taken.at === everyOne.read!.at], [[], ['shares'], true]);
  // Why each is not there: no reads left, the reading stopped, or it came and could not be taken.
  const stale = new SaihmEndpointError(502, 'stale_cell', 'an older one');
  for (const [reason, why] of [['allowance', 'no reads were left for it'], ['failed', 'the reading stopped before it'], ['loading', 'the service did not send it']] as const) {
    const refused = [{ cellId: 'x', why: new SaihmEndpointError(502, 'foreign_envelope', 'theirs') }, { cellId: 'y', why: stale }];
    const kept = await gatherMemories(reader({ recallWithShared: async () => ({ ...part, complete: false, missing: 3, refused, reason, notRead: ['c'], failure: unreadable }) }), found);
    assert.deepEqual(kept.notRead, [{ cellId: 'x', why: 'it could not be opened with this key' }, { cellId: 'y', why: 'the service did not send the newest version this device has seen of it' }, { cellId: 'c', why }]);
    assert.equal(kept.refused, refused);
  }
  // The file of no memories, of one, and of one whose day is not known: JSON each time.
  for (const n of [0, 1, 2]) {
    const file = JSON.parse([...memoryFileText({ cells: part.cells.slice(0, n), at: 'now', notRead: [], refused: [], shared: [], sharedComplete: true }, AGENT)].join(''));
    assert.deepEqual([file.exportedAt, file.count, file.memories.length, file.memories.map((m: { savedAt: unknown }) => m.savedAt)], ['now', n, n, Array(n).fill(null)]);
  }
});

test('a name that is taken is said to be, also where the file by it cannot be looked at a second time', async () => {
  const { ep } = await stored(['mine']);
  try {
    const [home, once] = [newHome(), join(root, 'once.mjs')];
    writeFileSync(join(home, 'taken.json'), 'theirs');
    writeFileSync(
      once,
      "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst look = fs.lstatSync;\nlet n = 0;\n" +
        "fs.lstatSync = (at, ...how) => {\n  if (String(at).endsWith('taken.json') && ++n > 1) throw Object.assign(new Error('EACCES: permission denied, lstat'), { code: 'EACCES' });\n  return look(at, ...how);\n};\nsyncBuiltinESMExports();\n",
    );
    const r = await run(ep, home, ['--yes', 'taken.json'], null, { NODE_OPTIONS: `--import=${once}` });
    assert.deepEqual([r.code, r.err], [1, 'saihm: no file written - a file or link by that name exists already, and export-memories never writes over one. Name a new file.\n']);
    assert.equal(readFileSync(join(home, 'taken.json'), 'utf8'), 'theirs');
  } finally {
    await ep.close();
  }
});
