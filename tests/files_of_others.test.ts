import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeClientEntry } from '../src/add-client.js';

/** What `add-client` and `export-memories` leave as it is, and where their own files stand beside those of others. */
const root = mkdtempSync(join(tmpdir(), 'saihm-others-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('for a settings file that is a link, the lock stands beside the file it leads to, and what a stopped run left there goes', () => {
  const [dots, app] = ['dots', 'app'].map((d) => join(root, d));
  for (const d of [dots!, app!]) mkdirSync(d);
  const [file, link, text] = [join(dots!, 'mcp.json'), join(app!, 'mcp.json'), '{"theme":"dark"}'];
  writeFileSync(file, text);
  symlinkSync(file, link);
  const left = `${file}.saihm-tmp.${process.pid}.1`;
  writeFileSync(left, text);
  let during: string[][] = [];
  const wrote = writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: 'https://saihm.net/mcp' }, link, {}, () => {
    during = [readdirSync(dots!), readdirSync(app!)];
    return undefined;
  });
  assert.ok(typeof wrote === 'object' && 'file' in wrote);
  assert.deepEqual(during, [['mcp.json', 'mcp.json.saihm-lock'], ['mcp.json']], 'while it is written');
  assert.deepEqual([readdirSync(dots!), readdirSync(app!), existsSync(left)], [['mcp.json', 'mcp.json.saihm-backup'], ['mcp.json'], false]);
  assert.equal(readFileSync(`${file}.saihm-backup`, 'utf8'), text);
});

test('what is there and is no file is not called an empty one, to be deleted', { skip: process.platform === 'win32' }, () => {
  const home = join(root, 'h');
  mkdirSync(join(home, '.saihm'), { recursive: true });
  writeFileSync(join(home, '.saihm', 'free-identity.key'), '6b'.repeat(32), { mode: 0o600 });
  const at = resolve(import.meta.dirname, '..');
  const pipe = join(home, 'all.json');
  assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
  const r = spawnSync(join(at, 'node_modules/.bin/tsx'), [join(at, 'src/server.ts'), 'export-memories', '--yes', pipe], { cwd: home, encoding: 'utf8', env: { PATH: process.env.PATH!, HOME: home, TMPDIR: home, SAIHM_ENDPOINT_URL: 'http://127.0.0.1:9' } });
  assert.deepEqual([r.status, r.stderr], [1, 'saihm: no file written - a file or link by that name exists already, and export-memories never writes over one. Name a new file.\n']);
});

test('a link to nothing by the name of a copy is passed by, and stays', { skip: process.platform === 'win32' }, () => {
  const at = join(root, 'dangling');
  mkdirSync(at);
  const file = join(at, 'mcp.json');
  writeFileSync(file, '{"theme":"dark"}');
  symlinkSync('nowhere', `${file}.saihm-backup`);
  const wrote = writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: 'https://saihm.net/mcp' }, file);
  assert.ok(typeof wrote === 'object' && 'file' in wrote, String(wrote));
  assert.deepEqual([wrote.backup, lstatSync(`${file}.saihm-backup`).isSymbolicLink()], [`${file}.saihm-backup-2`, true]);
});

test('a settings file that the app removes meanwhile is not written back: the entry stands alone in a new one', () => {
  const at = join(root, 'removed');
  mkdirSync(at);
  const file = join(at, 'mcp.json');
  writeFileSync(file, '{"theme":"dark"}');
  let looked = 0;
  const wrote = writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: 'https://saihm.net/mcp' }, file, {}, () => {
    if (++looked === 1) rmSync(file); // after it was read, and before it is replaced
    return undefined;
  });
  assert.ok(typeof wrote === 'object' && 'file' in wrote, String(wrote));
  assert.deepEqual([Object.keys(JSON.parse(readFileSync(file, 'utf8')) as object), readdirSync(at), wrote.backup], [['mcpServers'], ['mcp.json'], undefined]);
});
