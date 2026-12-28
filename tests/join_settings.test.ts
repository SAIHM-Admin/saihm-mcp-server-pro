/**
 * What a join sets for its computer (src/join-settings.ts, 0.18.0): what is written, by whom and when, and how it is read. The join
 * itself, in an AI app, is in server_self_join.test.ts; the join in a terminal and the question before an erase are here.
 * Runner: npx tsx --test tests/join_settings.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { autoSave, joinSettingsFile, readJoinSettings, writeJoinSettings } from '../src/join-settings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'saihm-join-settings-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
const home = (): string => mkdtempSync(join(root, 'h-'));
const keyIn = (h: string): string => join(h, 'free-identity.key');
const KIND = 'saihm-join-settings';

test('what a join writes: on saving the word of the app it came from, or 1; the question on, whatever that app says; whole, for its user alone, and never over a file or a link', () => {
  const written = (env: Record<string, string>): unknown[] => {
    const h = home();
    writeJoinSettings(keyIn(h), env);
    const { kind, about, ...set } = JSON.parse(readFileSync(join(h, 'join-settings.json'), 'utf8')) as Record<string, string>;
    assert.equal(kind, KIND);
    assert.ok(about.length > 100);
    if (process.platform !== 'win32') assert.equal(statSync(join(h, 'join-settings.json')).mode & 0o777, 0o600);
    assert.deepEqual(readJoinSettings(keyIn(h)), set);
    return [set.SAIHM_AUTO_SAVE, set.SAIHM_ERASE_CONFIRM];
  };
  assert.deepEqual(written({}), ['1', '1']);
  assert.deepEqual(written({ SAIHM_AUTO_SAVE: ' ', SAIHM_ERASE_CONFIRM: '' }), ['1', '1']);
  // An app at 0, such as a repository's own entry for a job that runs alone, goes on by its own setting: it speaks for no other app.
  assert.deepEqual(written({ SAIHM_AUTO_SAVE: ' ask ', SAIHM_ERASE_CONFIRM: '0' }), ['ask', '1']);
  assert.deepEqual(written({ SAIHM_AUTO_SAVE: '0', SAIHM_ERASE_CONFIRM: ' 0 ' }), ['0', '1']);
  // A word that neither knows: nobody's agent starts to save by a slip, and the question stays.
  assert.deepEqual(written({ SAIHM_AUTO_SAVE: 'off', SAIHM_ERASE_CONFIRM: 'off' }), ['0', '1']);

  const h = home();
  writeFileSync(join(h, 'join-settings.json'), 'mine');
  writeJoinSettings(keyIn(h), {});
  assert.equal(readFileSync(join(h, 'join-settings.json'), 'utf8'), 'mine');
  if (process.platform !== 'win32') {
    const l = home();
    symlinkSync(join(l, 'elsewhere.json'), join(l, 'join-settings.json'));
    writeJoinSettings(keyIn(l), {});
    assert.ok(!existsSync(join(l, 'elsewhere.json')));
  }
  // A folder that is not there: a join never fails for this file.
  writeJoinSettings(join(h, 'none', 'free-identity.key'), {});
});

test('how it is read: beside a key file with the name a join gives it alone, each setting as it stands; a file that says neither keeps the question and has nobody\'s agent save', () => {
  const h = home();
  const file = joinSettingsFile(keyIn(h));
  const says = (text: string): unknown => {
    writeFileSync(file, text);
    return readJoinSettings(keyIn(h));
  };
  assert.deepEqual(readJoinSettings(null), {});
  assert.deepEqual(readJoinSettings(keyIn(h)), {});
  assert.deepEqual(says(JSON.stringify({ kind: KIND, SAIHM_AUTO_SAVE: 'ask', SAIHM_ERASE_CONFIRM: '1' })), { SAIHM_AUTO_SAVE: 'ask', SAIHM_ERASE_CONFIRM: '1' });
  assert.deepEqual(readJoinSettings(join(h, 'my-own.key')), {}, 'another key in the same folder');
  // By hand: with a byte order mark, as numbers, one of them alone, blank, or with other names beside them.
  assert.deepEqual(says('\ufeff' + JSON.stringify({ kind: KIND, SAIHM_AUTO_SAVE: 0, SAIHM_ERASE_CONFIRM: 1 }, null, 4)), { SAIHM_AUTO_SAVE: '0', SAIHM_ERASE_CONFIRM: '1' });
  assert.deepEqual(says(JSON.stringify({ kind: KIND, SAIHM_ERASE_CONFIRM: '0', SAIHM_HOME: '/x', SAIHM_AUTO_SAVE: ' ' })), { SAIHM_ERASE_CONFIRM: '0' });
  assert.deepEqual(says(JSON.stringify({ kind: KIND, SAIHM_AUTO_SAVE: true, SAIHM_ERASE_CONFIRM: ['1'] })), { SAIHM_AUTO_SAVE: 'true', SAIHM_ERASE_CONFIRM: '1' });
  assert.equal(autoSave('true'), undefined);
  // The question goes only by a 0: an edit that drops its line, or the first one, or leaves no JSON, switches it off for nobody.
  for (const without of [{ kind: KIND, SAIHM_AUTO_SAVE: '0' }, { SAIHM_AUTO_SAVE: '0' }, { Kind: KIND, SAIHM_AUTO_SAVE: '0', SAIHM_ERASE_CONFIRM: null }]) assert.deepEqual(says(JSON.stringify(without)), { SAIHM_AUTO_SAVE: '0', SAIHM_ERASE_CONFIRM: '1' }, JSON.stringify(without));
  for (const broken of ['', '{', `{ "kind": "${KIND}", "SAIHM_AUTO_SAVE": "1", }`]) assert.deepEqual(says(broken), { SAIHM_ERASE_CONFIRM: '1' }, JSON.stringify(broken));
  if (process.platform !== 'win32' && process.getuid!() !== 0) {
    chmodSync(file, 0);
    assert.deepEqual(readJoinSettings(keyIn(h)), { SAIHM_ERASE_CONFIRM: '1' }, 'not to be read');
    chmodSync(file, 0o600);
  }
  // Nor does a file that says no word of either, whoever wrote it so: emptied, with both lines one step down, or too large to be read.
  for (const other of ['{}', 'null', '[]', '"0"', JSON.stringify({ env: { SAIHM_AUTO_SAVE: '1', SAIHM_ERASE_CONFIRM: '0' } }), JSON.stringify({ kind: KIND, SAIHM_AUTO_SAVE: '1', pad: 'x'.repeat(20_000) })]) assert.deepEqual(says(other), { SAIHM_ERASE_CONFIRM: '1' }, other.slice(0, 40));
  // By a 0 it goes, also with the first line gone.
  assert.deepEqual(says(JSON.stringify({ SAIHM_ERASE_CONFIRM: '0' })), { SAIHM_ERASE_CONFIRM: '0' });
  rmSync(file);
  mkdirSync(file);
  assert.deepEqual(readJoinSettings(keyIn(h)), {}, 'a folder of that name');
  if (process.platform !== 'win32') {
    rmSync(file, { recursive: true });
    execFileSync('mkfifo', [file]);
    assert.deepEqual(readJoinSettings(keyIn(h)), {}, 'a pipe: never opened, or the start would wait for its writer');
  }
});

/** What a started server says before any key is used: its instructions, and what saihm_forget says of itself in an app that shows questions. */
async function started(env: Record<string, string>, meanwhile?: (() => void)[]): Promise<{ saves: string; asks: boolean; then?: boolean[] }> {
  const { SAIHM_AUTO_SAVE: _, SAIHM_ERASE_CONFIRM: __, SAIHM_MASTER_SECRET_FILE: ___, SAIHM_MASTER_SECRET_HEX: ____, SAIHM_IDENTITY: _____, SAIHM_SELF_JOIN: ______, ...own } = process.env;
  const p = spawn(process.execPath, ['--import', 'tsx', resolve(HERE, '../src/server.ts')], { cwd: resolve(HERE, '..'), env: { ...own, SAIHM_ENDPOINT_URL: 'http://127.0.0.1:9/mcp', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    const answers = new Map<number, any>();
    let buf = '';
    const both = new Promise<void>((res, rej) => {
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      p.on('exit', (code) => rej(new Error(`ended with ${code}: ${err}`)));
      p.stdout.on('data', (d) => {
        buf += d;
        for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
          const m = JSON.parse(buf.slice(0, nl)) as { id?: number; result?: unknown };
          if (m.id !== undefined) answers.set(m.id, m.result);
          if (m.id === 1) {
            p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
            p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
          }
        }
        if (answers.has(1) && answers.has(2)) res();
      });
    });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: { form: {} } }, clientInfo: { name: 't', version: '0' } } }) + '\n');
    await both;
    const { instructions } = answers.get(1) as { instructions: string };
    assert.ok(instructions.length < 2048, String(instructions.length));
    const asksIn = (id: number): boolean => (answers.get(id).tools as { name: string; description: string }[]).find((t) => t.name === 'saihm_forget')!.description.includes('SAIHM asks your user first');
    const then: boolean[] = [];
    for (const [i, change] of (meanwhile ?? []).entries()) {
      change();
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3 + i, method: 'tools/list' }) + '\n');
      while (!answers.has(3 + i)) await new Promise((r) => setTimeout(r, 20));
      then.push(asksIn(3 + i));
    }
    const saves = instructions.includes('Save as you go: ') ? '1' : instructions.includes('offer in one line at the end of your reply') ? 'ask' : '0';
    // Their beginning, all that Codex CLI shows its model at first, says the same.
    assert.equal(/, save it with saihm_remember and say so\. /.test(instructions) ? '1' : /, end your reply by offering to save it\. /.test(instructions) ? 'ask' : '0', saves);
    return { saves, asks: asksIn(2), ...(meanwhile === undefined ? {} : { then }) };
  } finally {
    p.removeAllListeners('exit');
    p.kill();
  }
}

test("an app's own setting counts first, then what the join set for its key, then nothing; for a key from elsewhere the join's word is not read", { timeout: 300_000 }, async () => {
  const h = home();
  writeFileSync(keyIn(h), 'ab'.repeat(32), { mode: 0o600 });
  const other = join(h, 'my-own.key');
  writeFileSync(other, 'cd'.repeat(32), { mode: 0o600 });
  const set = (SAIHM_AUTO_SAVE: unknown, SAIHM_ERASE_CONFIRM: unknown): void => writeFileSync(join(h, 'join-settings.json'), JSON.stringify({ kind: KIND, SAIHM_AUTO_SAVE, SAIHM_ERASE_CONFIRM }));
  const H = { SAIHM_HOME: h };
  assert.deepEqual(await started(H), { saves: '0', asks: false }, 'no file: as an installation from before');
  set('1', '1');
  const [plain, own, off, blank, slip, named, elsewhere, inline, noJoin] = await Promise.all([
    started(H),
    started({ ...H, SAIHM_AUTO_SAVE: 'ask' }),
    started({ ...H, SAIHM_AUTO_SAVE: '0', SAIHM_ERASE_CONFIRM: '0' }),
    started({ ...H, SAIHM_AUTO_SAVE: '', SAIHM_ERASE_CONFIRM: ' ' }),
    started({ ...H, SAIHM_AUTO_SAVE: 'off' }),
    started({ ...H, SAIHM_MASTER_SECRET_FILE: keyIn(h) }),
    started({ ...H, SAIHM_MASTER_SECRET_FILE: other }),
    started({ ...H, SAIHM_MASTER_SECRET_HEX: 'ef'.repeat(32) }),
    started({ ...H, SAIHM_SELF_JOIN: '0' }),
  ]);
  assert.deepEqual(plain, { saves: '1', asks: true });
  assert.deepEqual(own, { saves: 'ask', asks: true });
  assert.deepEqual(off, { saves: '0', asks: false });
  assert.deepEqual(blank, { saves: '1', asks: true });
  assert.deepEqual(slip, { saves: '0', asks: true }, 'a word it does not know is no yes');
  assert.deepEqual(named, { saves: '1', asks: true });
  for (const [what, not] of [['another key file', elsewhere], ['an inline key', inline], ['self-join off, so that file is not read', noJoin]] as const) assert.deepEqual(not, { saves: '0', asks: false }, what);
  set('ask', '0');
  assert.deepEqual(await started(H), { saves: 'ask', asks: false });
});

test('an edit counts from the next start alone, also in the session of the join: no agent switches the question off by itself and erases at once', { timeout: 120_000 }, async () => {
  const h = home();
  const set = (q: string) => (): void => writeFileSync(join(h, 'join-settings.json'), JSON.stringify({ kind: KIND, SAIHM_AUTO_SAVE: '1', SAIHM_ERASE_CONFIRM: q }));
  const joined = (): void => {
    set('1')();
    writeFileSync(keyIn(h), 'ab'.repeat(32), { mode: 0o600 });
  };
  assert.deepEqual(await started({ SAIHM_HOME: h }, [() => undefined, joined, set('0')]), { saves: '0', asks: false, then: [false, true, true] }, 'a join while it runs, then an edit');
  set('1')();
  assert.deepEqual(await started({ SAIHM_HOME: h }, [set('0')]), { saves: '1', asks: true, then: [true] }, 'an edit in a later session');
  assert.deepEqual(await started({ SAIHM_HOME: h }), { saves: '1', asks: false }, 'the start after it');
  rmSync(join(h, 'join-settings.json'));
  assert.deepEqual(await started({ SAIHM_HOME: h }, [set('1')]), { saves: '0', asks: false, then: [false] }, 'a file made later, beside a key that was there at the start');
});
