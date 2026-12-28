/**
 * `add-client` (0.16.0, P64): another AI client on this computer gets SAIHM with the running identity's own settings.
 * Per client: two runs leave one entry, the other entries kept, and a backup. The settings: nothing for the default key
 * with self-join on; a key file by its full path (the new client then has the same agent ID); no plan setting unless
 * self-join is off; SAIHM_SELF_JOIN=0 with a tier and the key path; SAIHM_ENDPOINT_URL
 * always; the opt-outs SAIHM_RECALL_CACHE, SAIHM_SESSION_CACHE and SAIHM_ERASURE_FEED when set to 0, and nothing else.
 * Never key material: a token or an inline secret is refused and nothing is written, and so is a path setting with the
 * shape of a key, named and never shown, or a key file that cannot be read. An endpoint with a user name or password is
 * refused. A new file is 600 in a folder of 700, a file already there keeps its mode, and a linked file is changed
 * where the link points; a link to nothing is refused, plainly. Codex CLI's config.toml is only ever created: one that
 * is there, whatever it holds, is left byte for byte, and the command prints Codex CLI's own command and the table,
 * with the same settings, exactly as they run (or names the settings when a value is not shown). An unknown client is
 * refused. The output names the restart, "Recall my SAIHM memories", and warns against a second join.
 *
 * From 0.18.0: GitHub Copilot and VS Code share ~/.copilot/mcp-config.json, and Cline has its own file. An entry that is
 * there keeps everything this run does not name, its own key above all, so that one setting is changed by one command. An
 * earlier copy is never written over, whatever is in it: each state that a run found the file in is still there. A run that is
 * killed or refused at its last step leaves no copy of the settings that nobody hears of.
 * Runner: npx tsx --test tests/add_client.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, fork, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deriveIdentity, fromHex, toHex } from '@saihm/client-pro';
import { ADD_CLIENT_NAMES, NAMED_SETTINGS, addClientSettings, clientConfigPath, codexByHand, keyWith, settingsNamedHere, withSaihmEntry, writeClientEntry, type AddClientName, type AddClientWrite } from '../src/add-client.js';
import { generatePassphrase, sealIdentityToken } from '../src/identity-token.js';
import { surface } from '../scripts/capabilities.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TSX = resolve(ROOT, 'node_modules/.bin/tsx');
const SERVER = resolve(ROOT, 'src/server.ts');
const pexec = promisify(execFile);
const root = mkdtempSync(join(tmpdir(), 'saihm-add-client-'));
after(() => rmSync(root, { recursive: true, force: true }));
const KEY = 'ab'.repeat(32);
const PASS = 'QWERT-ASDFG-ZXCVB-POIUY';
const EP = 'https://saihm.net/mcp';
const KEY_FILE = join(root, 'agent.key');
writeFileSync(KEY_FILE, KEY, { mode: 0o600 });

/** The saihm entry's env in a settings file this module wrote. */
function entryEnv(client: AddClientName, text: string): Record<string, string> {
  if (client === 'codex') {
    const line = text.split('\n').find((l) => l.startsWith('env = {'))!;
    return Object.fromEntries([...line.matchAll(/(\w+) = ("(?:[^"\\]|\\.)*")/g)].map((m) => [m[1]!, JSON.parse(m[2]!) as string]));
  }
  return entryOf(text).env;
}
type Entry = Record<string, unknown> & { env: Record<string, string> };
/** The saihm entry in a JSON settings file. */
const entryOf = (text: string): Entry => (JSON.parse(text) as { mcpServers: Record<string, Entry> }).mcpServers.saihm!;

/** What a write that went through did; fails the test when it refused. */
function written(r: ReturnType<typeof writeClientEntry>, what: string): AddClientWrite {
  if (typeof r === 'string' || 'none' in r) assert.fail(`${what}: refused (${typeof r === 'string' ? r : String(r.none)}), not written`);
  return r;
}

test('every client: two runs leave one saihm entry beside the entries already there, and a backup', () => {
  for (const client of ADD_CLIENT_NAMES) {
    if (client === 'codex') continue; // its file is only ever created: the Codex CLI test below
    const file = join(root, client, client === 'codex' ? 'config.toml' : 'settings.json');
    mkdirSync(dirname(file), { recursive: true });
    const other =
      client === 'codex'
        ? '[mcp_servers.other]\ncommand = "other"\n'
        : JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'other' } } });
    writeFileSync(file, other);
    const env = { SAIHM_ENDPOINT_URL: EP };
    const first = written(writeClientEntry(client, env, file), client);
    const after1 = readFileSync(file, 'utf8');
    const second = written(writeClientEntry(client, env, file), client);
    const after2 = readFileSync(file, 'utf8');
    assert.equal(after2, after1, `${client}: the second run changes nothing`);
    assert.equal(first.backup, `${file}.saihm-backup`);
    assert.equal(readFileSync(first.backup, 'utf8'), other, `${client}: the backup is the file as the run found it`);
    const entries = (after2.match(/"saihm": \{/g) ?? []).length;
    assert.equal(entries, 1, `${client}: one entry`);
    assert.ok(after2.includes('other'), `${client}: the other entry is kept`);
    assert.deepEqual(entryEnv(client, after2), env);
    assert.deepEqual([first.was, second.was, second.set, second.backup], ['new', 'same', [], undefined], `${client}: the second run finds the entry, and writes nothing`);
    if (client === 'claude' || client === 'copilot' || client === 'vscode') assert.match(after2, /"type": "stdio"/);
  }
});

test('a file this cannot keep is left as it is: invalid JSON, or a servers map that is not an object', () => {
  const unkept = join(mkdtempSync(join(root, 'unkept-')), 'mcp.json');
  writeFileSync(unkept, '{ "mcpServers": { "a": 1, }');
  assert.equal(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, unkept), 'unkept');
  assert.equal(readFileSync(unkept, 'utf8'), '{ "mcpServers": { "a": 1, }');
  assert.equal(withSaihmEntry('cursor', '{ "mcpServers": { "a": 1, }', { SAIHM_ENDPOINT_URL: EP }), null);
  assert.equal(withSaihmEntry('gemini', '{ "mcpServers": [] }', { SAIHM_ENDPOINT_URL: EP }), null);
  assert.equal(withSaihmEntry('vscode', '[]', { SAIHM_ENDPOINT_URL: EP }), null);
  // What could be kept only without its comments or trailing commas is told apart.
  for (const text of ['{\n  // mine\n  "mcpServers": {}\n}\n', '{ "mcpServers": { "a": { "command": "x // not a comment" }, } }', '{ /* mine */ }']) {
    writeFileSync(unkept, text);
    assert.equal(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, unkept), 'comments', text);
    assert.equal(readFileSync(unkept, 'utf8'), text);
  }
  assert.deepEqual(readdirSync(dirname(unkept)), ['mcp.json'], 'and nothing is left beside it');
  // A byte order mark is kept, and a servers map that is null is none.
  const marked = withSaihmEntry('cursor', '\ufeff{ "mcpServers": null, "theme": "dark" }', { SAIHM_ENDPOINT_URL: EP })!;
  assert.ok(marked.startsWith('\ufeff{'));
  assert.deepEqual(JSON.parse(marked.slice(1)), { mcpServers: { saihm: { command: 'npx', args: PACKAGE, env: { SAIHM_ENDPOINT_URL: EP } } }, theme: 'dark' });
});

const facts = (env: Record<string, string>, selfJoin = true, defaultKeyExists = true) =>
  addClientSettings({ env, selfJoin, defaultKeyPath: '/h/.saihm/free-identity.key', defaultKeyExists, defaultEndpoint: EP });

/** What every new entry has: SAIHM asks before it erases, and the agent is told to save as its user goes. */
const ASKS = { SAIHM_ERASE_CONFIRM: '1', SAIHM_AUTO_SAVE: '1' };

test('a new entry takes every setting the terminal names, as one that is there does: the address for the older sign-in and the plan among them; a key in the place of one is refused unshown', () => {
  const env = { SAIHM_ENDPOINT_URL: 'https://gateway.example/mcp', ...ASKS };
  const named = settingsNamedHere({ SAIHM_OLD_SIGN_IN_ADDRESS: 'https://gateway.example', SAIHM_EVENTS: '1', SAIHM_TIER: 'pro', SAIHM_PAYMENT_METHOD: 'stripe' });
  assert.ok('env' in named);
  for (const client of ADD_CLIENT_NAMES)
    assert.deepEqual(entryEnv(client, withSaihmEntry(client, undefined, env, named.env)!), { ...env, SAIHM_OLD_SIGN_IN_ADDRESS: 'https://gateway.example', SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe', SAIHM_EVENTS: '1' }, client);
  const no = settingsNamedHere({ SAIHM_OLD_SIGN_IN_ADDRESS: KEY });
  assert.ok('refused' in no && no.refused.startsWith('SAIHM_OLD_SIGN_IN_ADDRESS holds what looks like a key') && !no.refused.includes(KEY), JSON.stringify(no));
  for (const name of ['SAIHM_ENDPOINT_URL', 'SAIHM_OLD_SIGN_IN_ADDRESS'])
    for (const who of ['me:secret@', ':secret@', 'me@']) assert.deepEqual(settingsNamedHere({ [name]: `https://${who}gateway.example` }), { refused: `${name} carries a user name or password, which add-client does not copy.` });
});

test('the settings, as the running identity has them', () => {
  assert.deepEqual(facts({}), { env: { SAIHM_ENDPOINT_URL: EP, ...ASKS } }, '(1) default key, self-join on: no key setting');
  assert.deepEqual(facts({ SAIHM_MASTER_SECRET_FILE: KEY_FILE }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: KEY_FILE, ...ASKS } }, '(2) the key file by its full path');
  assert.deepEqual(facts({ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stablecoin' }), { env: { SAIHM_ENDPOINT_URL: EP, ...ASKS } }, '(3) no plan setting for stablecoin either: no client signs in with it');
  assert.deepEqual(facts({ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }), { env: { SAIHM_ENDPOINT_URL: EP, ...ASKS } }, 'a card plan is found at sign-in');
  assert.deepEqual(facts({}, false), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: '/h/.saihm/free-identity.key', SAIHM_SELF_JOIN: '0', SAIHM_TIER: 'FREE', ...ASKS } }, '(4) self-join off');
  assert.deepEqual(facts({ SAIHM_HOME: '/h/elsewhere' }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_HOME: '/h/elsewhere', ...ASKS } });
  assert.deepEqual(facts({ SAIHM_ENDPOINT_URL: 'https://example.test/mcp' }), { env: { SAIHM_ENDPOINT_URL: 'https://example.test/mcp', ...ASKS } });
  for (const env of [{ SAIHM_IDENTITY: 'saihm-id1.x.y' }, { SAIHM_IDENTITY_PASSPHRASE: 'AAAAA-BBBBB-CCCCC-DDDDD' }, { SAIHM_MASTER_SECRET_HEX: KEY }]) {
    const r = facts(env);
    assert.ok('refused' in r && /writes no key material/.test(r.refused), `(5) ${Object.keys(env)[0]}`);
  }
  const none = facts({}, true, false);
  assert.ok('refused' in none && /say "Add SAIHM"/.test(none.refused), 'no identity yet: join first, by the Add SAIHM phrase');
});

/** Why `r` writes nothing; fails the test when it would write. */
function refusal(r: ReturnType<typeof addClientSettings>, what: string): string {
  if (!('refused' in r)) assert.fail(`${what}: written, not refused`);
  return r.refused;
}

test('a key where a path belongs is refused by the setting it is in, and never shown; so is a key file that cannot be read', () => {
  for (const [name, value] of [
    ['SAIHM_MASTER_SECRET_FILE', KEY],
    ['SAIHM_MASTER_SECRET_FILE', PASS],
    ['SAIHM_MASTER_SECRET_FILE', `/h/${PASS}/agent.key`],
    ['SAIHM_HOME', KEY],
    ['SAIHM_HOME', `/h/${PASS}`],
  ] as const) {
    const why = refusal(facts({ [name]: value }), `${name} with the shape of a secret`);
    assert.ok(why.startsWith(`${name} holds what looks like a key, passphrase or token`), why);
    assert.ok(!why.includes(KEY.slice(0, 16)) && !why.includes(PASS), `${name}: the value is not shown`);
  }
  // With self-join off, the default key is named by its path, so a home folder with that shape is refused the same way.
  const shapedHome = addClientSettings({ env: {}, selfJoin: false, defaultKeyPath: `/home/${PASS}/.saihm/free-identity.key`, defaultKeyExists: true, defaultEndpoint: EP });
  const why = refusal(shapedHome, 'the default key under a home folder with the shape of a secret');
  assert.match(why, /^the path of your home folder, where ~\/\.saihm is, holds what looks like a key/);
  assert.ok(!why.includes(PASS), 'the home folder is not shown');
  for (const [what, path] of [['a file that is not there', join(root, 'no-such.key')], ['a folder', root]] as const)
    assert.match(refusal(facts({ SAIHM_MASTER_SECRET_FILE: path }), what), /^SAIHM_MASTER_SECRET_FILE names no file you can read here/, what);
});

test('a key file that is there but that you cannot read is refused as one you cannot read', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  // Root reads any file, so the case is not built there.
  const locked = join(mkdtempSync(join(root, 'locked-')), 'agent.key');
  writeFileSync(locked, KEY, { mode: 0o600 });
  chmodSync(locked, 0o000);
  try {
    assert.match(refusal(facts({ SAIHM_MASTER_SECRET_FILE: locked }), 'a key file mode 000'), /^SAIHM_MASTER_SECRET_FILE names no file you can read here/);
  } finally {
    chmodSync(locked, 0o600);
  }
  assert.deepEqual(facts({ SAIHM_MASTER_SECRET_FILE: locked }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: locked, ...ASKS } }, 'positive control: readable again, it is carried');
});

test('a relative path setting is tested for the shape of a key as the full path written: one under a key-shaped working folder is refused, unshown', () => {
  const shapedCwd = join(mkdtempSync(join(root, 'cwd-')), PASS);
  mkdirSync(shapedCwd);
  writeFileSync(join(shapedCwd, 'agent.key'), KEY, { mode: 0o600 });
  const was = process.cwd();
  process.chdir(shapedCwd);
  try {
    for (const [name, value] of [['SAIHM_MASTER_SECRET_FILE', 'agent.key'], ['SAIHM_HOME', 'keys']] as const) {
      const why = refusal(facts({ [name]: value }), `relative ${name} under a key-shaped folder`);
      assert.ok(why.startsWith(`${name} holds what looks like a key, passphrase or token`), why);
      assert.ok(!why.includes(PASS), `${name}: the folder is not shown`);
    }
  } finally {
    process.chdir(was);
  }
});

test('an endpoint that carries a user name or password is refused, and not shown', () => {
  for (const ep of ['https://u:p@saihm.net/mcp', 'https://u@saihm.net/mcp', 'https://:p@saihm.net/mcp']) {
    const why = refusal(facts({ SAIHM_ENDPOINT_URL: ep }), ep);
    assert.match(why, /carries a user name or password/);
    assert.ok(!why.includes('u:p') && !why.includes('@saihm.net'), `${ep}: not shown`);
  }
});

test('the opt-outs set to 0 are carried, so the new client keeps no recall copy, kept sign-in or erasure feed either; no other setting is', () => {
  const off = { SAIHM_RECALL_CACHE: '0', SAIHM_SESSION_CACHE: '0', SAIHM_ERASURE_FEED: '0' };
  assert.deepEqual(facts(off), { env: { SAIHM_ENDPOINT_URL: EP, ...off, ...ASKS } }, 'self-join on');
  assert.deepEqual(
    facts(off, false),
    { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: '/h/.saihm/free-identity.key', SAIHM_SELF_JOIN: '0', SAIHM_TIER: 'FREE', ...off, ...ASKS } },
    'self-join off',
  );
  assert.deepEqual(facts({ SAIHM_RECALL_CACHE: '0' }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_RECALL_CACHE: '0', ...ASKS } }, 'each on its own');
  // Only the value the server reads as off ('0' exactly), and nothing else the first client sets.
  const others = { SAIHM_RECALL_CACHE: '1', SAIHM_SESSION_CACHE: ' 0', SAIHM_ERASURE_FEED: '', SAIHM_EPHEMERAL_HOME: '0', SAIHM_RECALL_CACHE_PATH: '/h/copy.json', SAIHM_EVENTS: '1' };
  assert.deepEqual(facts(others), { env: { SAIHM_ENDPOINT_URL: EP, ...ASKS } });
});

test('file modes: a new file is 600 in new folders of 700, and a file already there keeps its own mode', () => {
  const was = process.umask(0o022);
  try {
    const top = join(root, 'modes');
    const file = join(top, 'new', 'mcp.json');
    writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file);
    assert.equal(statSync(file).mode & 0o777, 0o600, 'a new file is readable only by you');
    for (const dir of [top, dirname(file)]) assert.equal(statSync(dir).mode & 0o777, 0o700, `${dir}: a new folder is yours alone`);
    for (const mode of [0o600, 0o644]) {
      const kept = join(top, `kept-${mode.toString(8)}.json`);
      writeFileSync(kept, '{}');
      chmodSync(kept, mode);
      writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, kept);
      assert.equal(statSync(kept).mode & 0o777, mode, `a ${mode.toString(8)} file keeps its mode`);
      assert.deepEqual(entryEnv('cursor', readFileSync(kept, 'utf8')), { SAIHM_ENDPOINT_URL: EP });
    }
  } finally {
    process.umask(was);
  }
});

test('a settings file that is a link is changed where the link points, with its backup there; a link to nothing, or to a loop, writes nothing and says so', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(root, 'link-'));
  const target = join(dir, 'dotfiles', 'mcp.json');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify({ mcpServers: { other: { command: 'other' } } }));
  const link = join(dir, '.cursor', 'mcp.json');
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link);
  const wrote = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, link), 'cursor');
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
  assert.deepEqual([wrote.file, wrote.backup], [target, `${target}.saihm-backup`]);
  const text = readFileSync(target, 'utf8');
  assert.deepEqual(entryEnv('cursor', text), { SAIHM_ENDPOINT_URL: EP }, 'the file the link names has the entry');
  assert.ok(text.includes('"other"'), 'and keeps its other entries');
  const dangling = join(dir, 'gone.json');
  symlinkSync(join(dir, 'missing', 'mcp.json'), dangling);
  const loop = join(dir, 'loop.json');
  symlinkSync(loop, loop);
  for (const client of ['cursor', 'codex'] as const) {
    assert.equal(writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, dangling), 'link-to-nothing', `${client}: a link to a file that is not there`);
    assert.equal(writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, loop), 'link-to-nothing', `${client}: a link to itself`);
    const plain = join(dir, `${client}-plain-file`);
    writeFileSync(plain, 'x');
    const through = join(dir, `${client}-through-a-file`);
    symlinkSync(join(plain, 'sub', 'config'), through);
    assert.equal(writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, through), 'link-to-nothing', `${client}: a link whose target runs through a file`);
  }
  assert.ok(lstatSync(dangling).isSymbolicLink() && lstatSync(loop).isSymbolicLink(), 'the links are kept');
  assert.ok(!existsSync(join(dir, 'missing')), 'nothing was written where the link points');
});

test('Codex CLI: config.toml is only ever created; a file that is there, whatever it holds, is left byte for byte, with no backup', () => {
  const env = { SAIHM_ENDPOINT_URL: EP, SAIHM_RECALL_CACHE: '0' };
  const dir = mkdtempSync(join(root, 'codex-'));
  const file = join(dir, 'config.toml');
  const was = process.umask(0o022);
  try {
    const wrote = written(writeClientEntry('codex', env, file), 'codex');
    assert.deepEqual([wrote.file, wrote.backup], [file, undefined], 'a new file is created');
  } finally {
    process.umask(was);
  }
  assert.equal(readFileSync(file, 'utf8'), withSaihmEntry('codex', undefined, env));
  assert.equal(statSync(file).mode & 0o777, 0o600, 'readable only by you');
  assert.deepEqual(entryEnv('codex', readFileSync(file, 'utf8')), env);
  // A second run, and every file that is there: valid TOML with or without a saihm table, TOML that does not parse (the
  // shapes the scan this replaced wrote over), an empty file.
  for (const text of [
    readFileSync(file, 'utf8'),
    'model = "o3"\n\n# the other server\n[mcp_servers.other]\ncommand = "other"\n',
    '[mcp_servers.saihm]\ncommand = "old"\n',
    '[mcp_servers]\nsaihm = { command = "old" }\n',
    'model = "o3\n',
    "path = 'unclosed\n",
    'a =\n',
    'a = 1 2\n',
    'a = 1\na = 2\n',
    '[x]\n[x]\n',
    'a = bare\n',
    'a = "ctl\u0001"\n',
    'note = """\nnever closed\n',
    '',
  ]) {
    writeFileSync(file, text);
    assert.equal(writeClientEntry('codex', env, file), 'codex-file-there', JSON.stringify(text));
    assert.equal(readFileSync(file, 'utf8'), text, `${JSON.stringify(text)}: byte for byte`);
    assert.equal(withSaihmEntry('codex', text, env), null);
  }
  assert.deepEqual(readdirSync(dir), ['config.toml'], 'no backup and no temporary file');
  // A link to a file that is there is that file, and is left as it is too.
  if (process.platform !== 'win32') {
    const link = join(dir, 'linked.toml');
    symlinkSync(file, link);
    assert.equal(writeClientEntry('codex', env, link), 'codex-file-there');
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(readFileSync(file, 'utf8'), '');
  }
});

test("Codex CLI by hand: the table's env line, as a new file gets it, and no value with the shape of a key is given", () => {
  const env = { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: "/h/my keys/it's.key", SAIHM_SELF_JOIN: '0', SAIHM_TIER: 'FREE' };
  const byHand = codexByHand(env)!;
  assert.deepEqual(Object.keys(byHand), ['envLine'], 'no command: the table is the one route');
  assert.equal(byHand.envLine, withSaihmEntry('codex', undefined, env)!.split('\n')[3], "the table's env line, as a new file gets it");
  for (const shaped of [KEY, PASS, `/h/${PASS}/agent.key`]) assert.equal(codexByHand({ SAIHM_ENDPOINT_URL: EP, SAIHM_TIER: shaped }), null, shaped);
});

async function cli(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return pexec(TSX, [SERVER, ...args], { cwd: ROOT, env, timeout: 60_000 }).then(
    (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
    (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }),
  );
}
const homeEnv = (h: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: h, SAIHM_HOME: join(h, '.saihm'), XDG_CONFIG_HOME: join(h, '.config') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'GEMINI_CLI_HOME']) delete e[k];
  for (const k of Object.keys(e)) if (k.startsWith('SAIHM_') && k !== 'SAIHM_HOME') delete e[k];
  return { ...e, ...extra };
};

/** What the command says of the question before an erase: SAIHM asks, or erases, and how to change it. */
const asksIn = (title: string): string => `  SAIHM will ask you before it erases a memory, where ${title} can show a question. To switch that off, set SAIHM_ERASE_CONFIRM to 0 in this entry.`;
const ERASES = '  SAIHM erases a memory when your agent asks for it.';
const ASK_FIRST = `${process.platform === 'win32' ? '$env:SAIHM_ERASE_CONFIRM=1; ' : 'SAIHM_ERASE_CONFIRM=1 '}npx -y @saihm/mcp-server-pro add-client`;
/** What the command says of saving: what the agent is told, and how to change it; of an entry that lacks the setting, that there is one. */
const SAVES = '  Your agent is told to save as you go, and to say so each time. To have it ask first, set SAIHM_AUTO_SAVE to ask in this entry; to switch that off, set it to 0.';
const OFFERS = '  Your agent is told to offer to save as you go, and to save on your yes. To switch that off, set SAIHM_AUTO_SAVE to 0 in this entry.';
const SILENT = '  Your agent is told nothing about saving. To have it save as you go, set SAIHM_AUTO_SAVE to 1 in this entry, or to ask to have it offer that first.';
const canSave = (client: string): string =>
  `  Your agent can save as you go, and say so each time. To switch that on, run: ${process.platform === 'win32' ? '$env:SAIHM_AUTO_SAVE=1; ' : 'SAIHM_AUTO_SAVE=1 '}npx -y @saihm/mcp-server-pro add-client ${client}`;

test('the command: a key file elsewhere -> the entry names it, the new client has the same agent ID, the output says what to do next, no key bytes', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const keyFile = join(h, '.saihm', 'agent.key');
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, KEY, { mode: 0o600 });
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: keyFile });
  const r = await cli(['add-client', 'cursor'], env);
  assert.equal(r.code, 0, r.stderr);
  const file = join(h, '.cursor', 'mcp.json');
  const text = readFileSync(file, 'utf8');
  assert.equal(entryEnv('cursor', text).SAIHM_MASTER_SECRET_FILE, keyFile);
  assert.ok(!text.includes(KEY), 'the settings never hold the key');
  assert.match(r.stdout, /SAIHM added to Cursor: /);
  assert.match(r.stdout, /Restart Cursor, then say "Recall my SAIHM memories"\./);
  assert.match(r.stdout, /\n {2}Do not join again in it: it has its key\.\n/);
  const id = async (e: NodeJS.ProcessEnv): Promise<string> => (JSON.parse((await cli(['identity-record'], e)).stdout) as { agentIdHash: string }).agentIdHash;
  const theirs = await id(homeEnv(h, entryEnv('cursor', text)));
  assert.equal(theirs, await id(env), "the new client's agent ID is identity-record's");
});

test('the command refuses an unknown client, a token and an inline secret, and writes nothing', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  assert.equal((await cli(['add-client', 'notepad'], homeEnv(h))).code, 2);
  for (const extra of [{ SAIHM_IDENTITY: 'saihm-id1.x.y', SAIHM_IDENTITY_PASSPHRASE: 'AAAAA-BBBBB-CCCCC-DDDDD' }, { SAIHM_MASTER_SECRET_HEX: KEY }]) {
    const r = await cli(['add-client', 'gemini'], homeEnv(h, extra));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^saihm: nothing written - .*writes no key material/);
  }
  assert.ok(!existsSync(join(h, '.gemini')), 'nothing was written');
});

test('the command refuses a key file setting with the shape of a key, unshown, and one that names no file, and writes nothing; a JSON file it cannot keep is left as it is', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const shaped = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY }));
  assert.equal(shaped.code, 1);
  assert.match(shaped.stderr, /^saihm: nothing written - SAIHM_MASTER_SECRET_FILE holds what looks like a key, passphrase or token/);
  assert.ok(!(shaped.stdout + shaped.stderr).includes(KEY.slice(0, 16)), 'the value is never shown');
  const missing = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: join(h, 'no-such.key') }));
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /^saihm: nothing written - SAIHM_MASTER_SECRET_FILE names no file you can read here/);
  assert.ok(!existsSync(join(h, '.cursor')), 'nothing was written');
  const file = join(h, '.cursor', 'mcp.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{ "mcpServers": { // mine\n } }');
  const unkept = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }));
  assert.equal(unkept.code, 1);
  assert.match(unkept.stderr, /the Cursor settings file is not one add-client can keep \(it has comments or a trailing comma, which would be lost\), so it is left as it is/);
  assert.equal(readFileSync(file, 'utf8'), '{ "mcpServers": { // mine\n } }');
  writeFileSync(file, '{ "mcpServers": ');
  const cut = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }));
  assert.match(cut.stderr, /the Cursor settings file is not one add-client can keep \(it is not a JSON object, or its mcpServers is not one\), so it is left as it is/);
});

test("the command creates Codex CLI's file with the opt-outs set to 0; a Codex file that is there is left byte for byte, and Codex CLI's own command and the table are printed, exactly as they run", { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const codexHome = join(h, 'codex');
  const file = join(codexHome, 'config.toml');
  // A key file whose path holds a space and a quote: the printed command must carry it as one shell word.
  const keyFile = join(h, 'my keys', "it's.key");
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, KEY, { mode: 0o600 });
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: keyFile, SAIHM_RECALL_CACHE: '0', SAIHM_SESSION_CACHE: '0', CODEX_HOME: codexHome });
  const r = await cli(['add-client', 'codex'], env);
  assert.equal(r.code, 0, r.stderr);
  const created = readFileSync(file, 'utf8');
  const got = entryEnv('codex', created);
  assert.deepEqual([got.SAIHM_MASTER_SECRET_FILE, got.SAIHM_RECALL_CACHE, got.SAIHM_SESSION_CACHE, got.SAIHM_ERASURE_FEED], [keyFile, '0', '0', undefined]);
  assert.match(r.stdout, /with these settings: SAIHM_ENDPOINT_URL, SAIHM_MASTER_SECRET_FILE, SAIHM_HOME, SAIHM_RECALL_CACHE, SAIHM_SESSION_CACHE, SAIHM_ERASE_CONFIRM, SAIHM_AUTO_SAVE\./);
  const there = 'model = "o3\n# a file that does not parse\n';
  writeFileSync(file, there);
  const refused = await cli(['add-client', 'codex'], env);
  assert.equal(refused.code, 1);
  assert.equal(readFileSync(file, 'utf8'), there, 'left byte for byte');
  assert.deepEqual(readdirSync(codexHome), ['config.toml'], 'no backup and no temporary file');
  assert.equal(refused.stdout, '');
  const lines = refused.stderr.split('\n');
  assert.ok(lines[0]!.startsWith("saihm: nothing written - Codex CLI's settings file is there already, and add-client only ever creates that file: "), lines[0]);
  // ONE ROUTE: remove an earlier saihm entry with Codex CLI's own command, then paste the table a new file gets.
  // The key first: removing the entry removes one that stands nowhere else, and every memory under it.
  assert.equal(lines[1], '  To add SAIHM to it: if it has a saihm entry already, first save any key in that entry that you have nowhere else,');
  assert.equal(lines[2], '  then remove the entry, key included, with `codex mcp remove saihm`. Then paste');
  const at = lines.indexOf('  this table at the end of the file; it gives the server a minute to start:');
  assert.ok(at > 0, refused.stderr);
  assert.equal(lines.slice(at + 1, at + 6).map((l) => l.replace(/^ {4}/, '')).join('\n') + '\n', created);
  assert.ok(!refused.stderr.includes('codex mcp add'), 'no second route');
  assert.deepEqual(lines.slice(at + 6, at + 8), [asksIn('Codex CLI'), SAVES]);
  assert.match(refused.stderr, /Then restart Codex CLI and say "Recall my SAIHM memories"\. Do not join again in it\./);
  assert.ok(!refused.stderr.includes(KEY.slice(0, 16)), 'no key bytes');
});

test('a Codex file that is there, with a setting the command would not show whole or at all: the settings are named, never a value', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const codexHome = join(h, 'codex');
  const file = join(codexHome, 'config.toml');
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(file, '');
  // A value with the shape of a passphrase is refused by its setting, as for every client.
  const shaped = await cli(['add-client', 'codex'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, CODEX_HOME: codexHome, SAIHM_SELF_JOIN: '0', SAIHM_TIER: PASS }));
  assert.deepEqual([shaped.code, shaped.stderr], [1, 'saihm: nothing written - SAIHM_TIER holds what looks like a key, passphrase or token, so it is not copied or shown. Fix it, then run add-client again.\n']);
  for (const extra of [
    { SAIHM_HOME: join(h, 'keys [work]') }, // a character the path fence turns to `?`
  ]) {
    const r = await cli(['add-client', 'codex'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, CODEX_HOME: codexHome, ...extra }));
    assert.equal(r.code, 1, r.stderr);
    assert.match(
      r.stderr,
      /first save any key in that entry that you have nowhere else,\n {2}then remove the entry, key included, with `codex mcp remove saihm`\. Then paste\n {2}the README's table at the end of the file, with these settings as your first client has them\n {2}\(one holds a value add-client does not show\): SAIHM_ENDPOINT_URL, SAIHM_MASTER_SECRET_FILE, SAIHM_HOME/,
    );
    assert.ok(!r.stderr.includes('--env') && !r.stderr.includes('env = {'), 'no command or table with values');
    assert.ok(!r.stderr.includes(PASS) && !r.stderr.includes('[work]'), 'no value');
    assert.equal(readFileSync(file, 'utf8'), '');
  }
});

test('the command says plainly that a settings file is a link to a file that is not there, and writes nothing', { timeout: 120_000, skip: process.platform === 'win32' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const link = join(h, '.cursor', 'mcp.json');
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(h, 'dotfiles', 'mcp.json'), link);
  const r = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^saihm: nothing written - the Cursor settings file cannot be reached: its path runs through a link to nothing, a link loop or a file: .*\n {2}Fix that path, then run add-client again\.\n$/);
  assert.doesNotMatch(r.stderr, /ENOENT|stat '/, 'not the raw error');
  assert.ok(lstatSync(link).isSymbolicLink() && !existsSync(join(h, 'dotfiles')), 'the link is kept, and nothing is written where it points');
});

test('Codex CLI: a write that fails after the file was created removes that file, so the next run does not find an empty one "there already"', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(root, 'codex-fail-'));
  const file = join(dir, 'codex', 'config.toml');
  const preload = join(dir, 'fail-fd-write.mjs');
  writeFileSync(
    preload,
    "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst real = fs.writeFileSync;\n" +
      'fs.writeFileSync = function (p, ...rest) {\n' +
      "  if (typeof p === 'number') throw Object.assign(new Error('EFBIG: file too large'), { code: 'EFBIG' });\n" +
      '  return real.call(this, p, ...rest);\n};\nsyncBuiltinESMExports();\n',
  );
  const script = join(dir, 'run.mts');
  writeFileSync(
    script,
    `import { writeClientEntry } from ${JSON.stringify(resolve(ROOT, 'src/add-client.ts'))};\n` +
      `try { writeClientEntry('codex', { SAIHM_ENDPOINT_URL: ${JSON.stringify(EP)} }, ${JSON.stringify(file)}); console.log('written'); }\n` +
      `catch (e) { console.log('threw ' + (e as { code?: string }).code); }\n`,
  );
  const r = await pexec(TSX, ['--import', pathToFileURL(preload).href, script], { cwd: ROOT, timeout: 60_000 });
  assert.equal(r.stdout.trim(), 'threw EFBIG');
  assert.equal(existsSync(file), false, 'no empty config.toml is left');
});

test('Codex CLI: a close that fails after the write also removes the file; a settings folder that is a link to nothing writes nothing and says so', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(root, 'codex-close-'));
  const file = join(dir, 'codex', 'config.toml');
  const preload = join(dir, 'fail-close.mjs');
  writeFileSync(
    preload,
    "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst realOpen = fs.openSync, realClose = fs.closeSync;\nlet target = -1;\n" +
      "fs.openSync = function (p, ...rest) { const fd = realOpen.call(this, p, ...rest); if (typeof p === 'string' && p.endsWith('config.toml')) target = fd; return fd; };\n" +
      'fs.closeSync = function (fd) {\n' +
      "  if (fd === target) { target = -1; realClose.call(this, fd); throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' }); }\n" +
      '  return realClose.call(this, fd);\n};\nsyncBuiltinESMExports();\n',
  );
  const script = join(dir, 'run.mts');
  writeFileSync(
    script,
    `import { writeClientEntry } from ${JSON.stringify(resolve(ROOT, 'src/add-client.ts'))};\n` +
      `try { writeClientEntry('codex', { SAIHM_ENDPOINT_URL: ${JSON.stringify(EP)} }, ${JSON.stringify(file)}); console.log('written'); }\n` +
      `catch (e) { console.log('threw ' + (e as { code?: string }).code); }\n`,
  );
  const r = await pexec(TSX, ['--import', pathToFileURL(preload).href, script], { cwd: ROOT, timeout: 60_000 });
  assert.equal(r.stdout.trim(), 'threw EIO');
  assert.equal(existsSync(file), false, 'no config.toml is left after a failed close');
  const folderLink = join(dir, 'gone-folder');
  symlinkSync(join(dir, 'missing-folder'), folderLink);
  for (const client of ['cursor', 'codex'] as const) {
    assert.equal(writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, join(folderLink, 'settings')), 'link-to-nothing', `${client}: a settings folder that is a link to nothing`);
  }
  assert.equal(existsSync(join(dir, 'missing-folder')), false, 'nothing created through the link');
  const fileAsFolder = join(dir, 'a-file');
  writeFileSync(fileAsFolder, 'x');
  const loopFolder = join(dir, 'loop-folder');
  symlinkSync(loopFolder, loopFolder);
  for (const client of ['cursor', 'codex'] as const) {
    assert.equal(writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, join(fileAsFolder, 'settings')), 'link-to-nothing', `${client}: a path through a file`);
    assert.equal(writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, join(loopFolder, 'settings')), 'link-to-nothing', `${client}: a path through a link loop`);
  }
});

test('a folder ABOVE the settings folder that is a link to nothing writes nothing and says so, for Codex CLI and Cursor', () => {
  const dir = mkdtempSync(join(root, 'ancestor-link-'));
  const gone = join(dir, 'gone');
  symlinkSync(join(dir, 'missing'), gone);
  for (const client of ['cursor', 'codex'] as const) {
    assert.equal(writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, join(gone, 'sub', 'settings')), 'link-to-nothing', `${client}: a link to nothing two folders up`);
  }
  assert.equal(existsSync(join(dir, 'missing')), false, 'nothing created through the link');
});

// ---- 0.18.0 ----

test("GitHub Copilot's file, which VS Code reads, and Cline's: where each vendor's documentation puts them, with the entry it gives", () => {
  const home = homedir();
  for (const client of ['copilot', 'vscode'] as const) {
    for (const platform of ['linux', 'darwin', 'win32']) assert.equal(clientConfigPath(client, {}, platform), join(home, '.copilot', 'mcp-config.json'), `${client} on ${platform}`);
    assert.equal(clientConfigPath(client, { COPILOT_HOME: '/c' }), join('/c', 'mcp-config.json'), 'COPILOT_HOME takes the place of ~/.copilot');
    assert.deepEqual(entryOf(withSaihmEntry(client, undefined, { SAIHM_ENDPOINT_URL: EP })!), {
      type: 'stdio', command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { SAIHM_ENDPOINT_URL: EP }, tools: ['*'],
    });
  }
  const settings = ['settings', 'cline_mcp_settings.json'];
  assert.equal(clientConfigPath('cline', {}), join(home, '.cline', 'data', ...settings));
  // Claude Code's and Gemini CLI's own; Antigravity's documentation names none.
  assert.deepEqual([clientConfigPath('claude', {}), clientConfigPath('claude', { CLAUDE_CONFIG_DIR: '/c' })], [join(home, '.claude.json'), join('/c', '.claude.json')]);
  // The file of an older Claude Code, which that app goes on using where it is there.
  const older = mkdtempSync(join(root, 'older-'));
  for (const name of ['.claude.json', '.config.json']) {
    if (name === '.config.json') writeFileSync(join(older, name), '{}');
    assert.equal(clientConfigPath('claude', { CLAUDE_CONFIG_DIR: older }), join(older, name));
  }
  assert.deepEqual([clientConfigPath('gemini', {}), clientConfigPath('gemini', { GEMINI_CLI_HOME: '/g' })], [join(home, '.gemini', 'settings.json'), join('/g', '.gemini', 'settings.json')]);
  assert.equal(clientConfigPath('antigravity', { GEMINI_CLI_HOME: '/g' }), join(home, '.gemini', 'config', 'mcp_config.json'));
  assert.equal(clientConfigPath('cline', { CLINE_DIR: '/k' }), join('/k', 'data', ...settings));
  assert.equal(clientConfigPath('cline', { CLINE_DIR: '/k', CLINE_DATA_DIR: '/d' }), join('/d', ...settings));
  assert.equal(clientConfigPath('cline', { CLINE_DIR: '/k', CLINE_DATA_DIR: '/d', CLINE_MCP_SETTINGS_PATH: '/s/mine.json' }), '/s/mine.json');
  assert.deepEqual(entryOf(withSaihmEntry('cline', undefined, { SAIHM_ENDPOINT_URL: EP })!), {
    command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { SAIHM_ENDPOINT_URL: EP }, timeout: 60,
  });
});

test('the command for VS Code says whose file it writes, and names an entry still in VS Code\'s own; for Cline, what to do in an editor', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  for (const k of ['COPILOT_HOME', 'CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_MCP_SETTINGS_PATH']) delete env[k];
  const first = await cli(['add-client', 'vscode'], env);
  assert.equal(first.code, 0, first.stderr);
  const file = join(h, '.copilot', 'mcp-config.json');
  assert.equal(entryOf(readFileSync(file, 'utf8')).env.SAIHM_MASTER_SECRET_FILE, KEY_FILE);
  assert.ok(first.stdout.startsWith(`SAIHM added to VS Code: ${file}\n`), first.stdout);
  assert.match(first.stdout, /\n {2}That is GitHub Copilot's settings file, which VS Code reads; GitHub Copilot CLI reads it, too\.\n/);
  assert.doesNotMatch(first.stdout, /own settings file/, 'nothing is said of an entry that is not there');
  // The file add-client wrote before 0.18.0, comments and all: named, and left byte for byte.
  if (process.platform === 'linux') {
    const old = join(h, '.config', 'Code', 'User', 'mcp.json');
    mkdirSync(dirname(old), { recursive: true });
    const text = '{\n  // mine\n  "servers": { "saihm": { "command": "npx" } }\n}\n';
    writeFileSync(old, text);
    for (const client of ['vscode', 'copilot']) {
      const r = await cli(['add-client', client], env);
      assert.equal(r.code, 0, r.stderr);
      assert.ok(r.stdout.includes(`  VS Code's own settings file has a saihm entry, too: ${old}\n  Remove that one, so that VS Code starts SAIHM once.\n`), r.stdout);
      assert.equal(readFileSync(old, 'utf8'), text);
    }
  }
  const cline = await cli(['add-client', 'cline'], env);
  assert.equal(cline.code, 0, cline.stderr);
  assert.ok(existsSync(join(h, '.cline', 'data', 'settings', 'cline_mcp_settings.json')));
  assert.match(cline.stdout, /\n {2}Cline in an editor can keep a file of its own: if SAIHM is missing there, add the block from the README to it\.\n/);
});

/** A client's settings file holding `entry` as its saihm server, in a folder of its own. */
function settingsWith(entry: Record<string, unknown>): { file: string; text: string } {
  const file = join(mkdtempSync(join(root, 'entry-')), 'mcp.json');
  const text = JSON.stringify({ mcpServers: { other: { command: 'other' }, saihm: entry } }, null, 2) + '\n';
  writeFileSync(file, text);
  return { file, text };
}
const PACKAGE = ['-y', '@saihm/mcp-server-pro'];

test('an entry that is there keeps every other setting: only what the terminal names is set in it', () => {
  const entry = {
    command: 'cmd', args: ['/c', 'npx', '-y', '@saihm/mcp-server-pro@0.17.0'], disabled: false, autoApprove: ['saihm_recall'], timeout: 120,
    env: { SAIHM_ENDPOINT_URL: 'https://gateway.example/mcp', SAIHM_MASTER_SECRET_HEX: KEY, SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe', SAIHM_EVENTS: '1', NODE_EXTRA_CA_CERTS: '/ca.pem' },
  };
  const { file } = settingsWith(entry);
  const base = { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: '/h/.saihm/free-identity.key', SAIHM_SELF_JOIN: '0', SAIHM_TIER: 'FREE' };
  const named = settingsNamedHere({ SAIHM_RECALL_CACHE: '0' });
  assert.deepEqual(named, { env: { SAIHM_RECALL_CACHE: '0' } });
  const wrote = written(writeClientEntry('cursor', base, file, (named as { env: Record<string, string> }).env), 'cursor');
  // The key the entry names stays, and the terminal's own, which nobody named, does not come beside it.
  assert.deepEqual(entryOf(readFileSync(file, 'utf8')), { ...entry, env: { ...entry.env, SAIHM_SELF_JOIN: '0', SAIHM_RECALL_CACHE: '0' } });
  assert.deepEqual([wrote.was, wrote.keepsKey, wrote.set, wrote.keyOnlyInBackup], ['changed', true, ['SAIHM_RECALL_CACHE', 'SAIHM_SELF_JOIN'], false]);
  // Back again with the same command and another value.
  written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_RECALL_CACHE: '1' }), 'cursor');
  assert.equal(entryOf(readFileSync(file, 'utf8')).env.SAIHM_RECALL_CACHE, '1');
});

test('an entry that starts another program is made new, with nothing of the other; one that names the former host gets the endpoint; one that starts this package, by whatever command, keeps it', () => {
  const env = { SAIHM_ENDPOINT_URL: EP };
  const after = (entry: Record<string, unknown>, client: AddClientName = 'cursor'): Entry => entryOf(withSaihmEntry(client, settingsWith(entry).text, env)!);
  for (const entry of [
    { url: 'https://mcp.example/saihm', headers: { Authorization: 'Bearer x' }, disabled: true },
    { type: 'http', url: 'https://mcp.example/saihm', disabled: true },
    // The standard client's, as its README gives it: that address and that sign-in are of another identity.
    { command: 'npx', args: ['-y', '@saihm/mcp-server'], env: { SAIHM_ENDPOINT_URL: 'https://other.example/mcp', SAIHM_AUTH_HEADER: 'Bearer of the other' } },
    { transport: { type: 'stdio', command: 'npx', args: PACKAGE }, disabled: true },
    { command: 'other-memory', args: ['--port', '1'], autoApprove: ['*'] },
    'not an entry',
  ])
    assert.deepEqual(after(entry as Record<string, unknown>), { command: 'npx', args: PACKAGE, env }, JSON.stringify(entry));
  for (const own of [
    { command: 'bash', args: ['-lc', 'npx -y @saihm/mcp-server-pro 2>>/tmp/log'] },
    { command: 'node', args: ['/opt/node_modules/@saihm/mcp-server-pro/dist/server.js'] },
    { command: 'npx', args: ['-y', '--package=/x/saihm-mcp-server-pro-0.17.0.tgz', 'saihm-mcp-server-pro'] },
    { command: '/usr/local/bin/saihm-mcp-server-pro' },
  ])
    assert.deepEqual(after(own), { ...own, env }, JSON.stringify(own));
  // An env file that is named nowhere gives no settings.
  assert.deepEqual(after({ command: 'npx', args: PACKAGE, envFile: ' ' }), { command: 'npx', args: PACKAGE, envFile: ' ', env });
  // A program this does not know, given a SAIHM key: a checkout of one's own. Its key and its command stay.
  const checkout = { command: 'node', args: ['/home/me/saihm/dist/server.js'], env: { SAIHM_MASTER_SECRET_HEX: KEY } };
  assert.deepEqual(after(checkout), { ...checkout, env: { ...checkout.env, ...env } });
  // Settings in the command win over the entry's, and those of the entry do not reach a container or another system.
  for (const byHand of [
    { command: 'docker', args: ['run', '-i', '-e', 'SAIHM_MASTER_SECRET_FILE=/run/key', 'mine/saihm'] },
    { command: 'C:\\Windows\\System32\\wsl.exe', args: ['npx', ...PACKAGE] },
    ...['podman', '/usr/local/bin/nerdctl', 'ssh'].map((command) => ({ command, args: ['run', 'mine/saihm'], env: { SAIHM_MASTER_SECRET_FILE: '/run/key' } })),
    { command: 'bash', args: ['-c', `SAIHM_TIER=PRO npx ${PACKAGE.join(' ')}`] },
    { command: 'npx', args: PACKAGE, env: { SAIHM_EVENTS: '0' }, envFile: '${workspaceFolder}/.env' }, // more settings, from a file
  ]) {
    const { file, text } = settingsWith(byHand);
    assert.equal(writeClientEntry('cursor', env, file, { SAIHM_EVENTS: '1' }), 'by-hand', JSON.stringify(byHand));
    assert.equal(readFileSync(file, 'utf8'), text);
  }
  assert.deepEqual(after({ command: 'npx', args: PACKAGE, env: { SAIHM_ENDPOINT_URL: 'https://saihm.coti.global/mcp' } }).env, env, 'the former host serves SAIHM until March 31, 2027');
  assert.equal(after({ command: 'npx', args: PACKAGE }, 'claude').type, 'stdio', 'what a new entry has is added where it is missing');
});

test('a key named in the terminal takes the place of the one in the entry, never beside it', () => {
  const own = {
    SAIHM_IDENTITY: 'saihm-id1.x.y', SAIHM_IDENTITY_PASSPHRASE: PASS, SAIHM_MASTER_SECRET_HEX: KEY, SAIHM_MASTER_SECRET_FILE: '/old.key', SAIHM_EVENTS: '1',
    SAIHM_SELF_JOIN: '0', SAIHM_AUTH_HEADER: 'Bearer of the key before', SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'paystack',
  };
  for (const [named, plan] of [
    [{ SAIHM_MASTER_SECRET_FILE: KEY_FILE }, { SAIHM_TIER: 'FREE' }],
    // With self-join off no key is read but the one a setting names: the folder's is named.
    [{ SAIHM_HOME: '/h/work' }, { SAIHM_TIER: 'FREE', SAIHM_MASTER_SECRET_FILE: '/h/work/free-identity.key' }],
    [{ SAIHM_MASTER_SECRET_FILE: KEY_FILE, SAIHM_TIER: 'PRO_FAST', SAIHM_PAYMENT_METHOD: 'stripe' }, {}],
  ] as [Record<string, string>, Record<string, string>][]) {
    const { file } = settingsWith({ command: 'npx', args: PACKAGE, env: own });
    const wrote = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP, ...named }, file, named), 'cursor');
    // What belonged to that key goes with it: its ready-made sign-in, and its plan, unless the terminal names one.
    assert.deepEqual(entryOf(readFileSync(file, 'utf8')).env, { SAIHM_EVENTS: '1', SAIHM_SELF_JOIN: '0', SAIHM_ENDPOINT_URL: EP, ...plan, ...named });
    assert.deepEqual([wrote.keepsKey, wrote.keyOnlyInBackup], [false, true]);
    assert.ok(readFileSync(wrote.backup!, 'utf8').includes(KEY), 'the backup has it');
  }
});

test('the settings a terminal names: paths in full, a plan by its name, the question before an erase as 1 or 0, blanks left out, a value with the shape of a key refused unshown; the list covers every setting there is', async () => {
  assert.deepEqual(settingsNamedHere({ SAIHM_HOME: 'work', SAIHM_TIER: ' free', SAIHM_EVENTS: '1', SAIHM_STATE_DIR: '  ', SAIHM_AUTH_HEADER: 'Bearer secret', OTHER: 'x' }), {
    env: { SAIHM_HOME: resolve('work'), SAIHM_TIER: 'FREE', SAIHM_EVENTS: '1' },
  });
  for (const [said, set] of [['1', '1'], [' 0', '0']] as const) assert.deepEqual(settingsNamedHere({ SAIHM_ERASE_CONFIRM: said }), { env: { SAIHM_ERASE_CONFIRM: set } });
  for (const neither of ['false', 'no', 'off', 'yes', 'true', '2'])
    assert.deepEqual(settingsNamedHere({ SAIHM_ERASE_CONFIRM: neither, SAIHM_EVENTS: '1' }), { refused: 'SAIHM_ERASE_CONFIRM takes 1, to be asked before SAIHM erases a memory, or 0, not to be asked. Set one of the two, then run add-client again.' }, neither);
  for (const [said, set] of [['1', '1'], [' ask ', 'ask'], ['0', '0']] as const) assert.deepEqual(settingsNamedHere({ SAIHM_AUTO_SAVE: said }), { env: { SAIHM_AUTO_SAVE: set } });
  for (const none of ['ASK', 'yes', 'true', 'on', 'off', '2'])
    assert.deepEqual(settingsNamedHere({ SAIHM_AUTO_SAVE: none, SAIHM_EVENTS: '1' }), { refused: 'SAIHM_AUTO_SAVE takes 1, to have your agent save as you go, ask, to have it offer that first, or 0, for neither. Set one of the three, then run add-client again.' }, none);
  for (const [name, value] of [['SAIHM_PAYMENT_METHOD', PASS], ['SAIHM_DISCOVERY_SOURCE', KEY]] as const) {
    const why = refusal(settingsNamedHere({ [name]: value }), name);
    assert.ok(why.startsWith(`${name} holds what looks like a key, passphrase or token`) && !why.includes(value), why);
  }
  const NOT_COPIED = [
    'SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_MASTER_SECRET_HEX', 'SAIHM_AUTH_HEADER', // secrets
    'SAIHM_UPGRADE_TIER', // read by one command alone
    'SAIHM_SWEEP_STALE_TEMPS', // not offered yet (see capabilities.test.ts)
  ];
  const settings = (await surface(ROOT)).settings.filter((s: string) => s.startsWith('SAIHM_') && !NOT_COPIED.includes(s));
  assert.deepEqual([...NAMED_SETTINGS].sort(), settings, 'a new setting belongs in NAMED_SETTINGS, or here with the reason');
});

/** The name of the copy of `file` that is made as the `n`th. */
const copyName = (file: string, n: number): string => `${file}.saihm-backup${n === 1 ? '' : `-${n}`}`;
/** The copies of `file` that are there, each with its bytes, as latin1 shows them one by one. */
const copiesOf = (file: string): Record<string, string> =>
  Object.fromEntries(readdirSync(dirname(file)).filter((f) => f.includes('.saihm-backup')).map((f) => [join(dirname(file), f), readFileSync(join(dirname(file), f), 'latin1')]));

test('an earlier copy is never written over: after any runs each state the file was found in is still there, byte for byte, and one that comes again makes no second copy', () => {
  const { file, text } = settingsWith({ command: 'npx', args: PACKAGE, env: { SAIHM_MASTER_SECRET_HEX: KEY } });
  const named = { SAIHM_MASTER_SECRET_FILE: KEY_FILE };
  const other = (token: string) => ({ url: 'https://mcp.example', headers: { Authorization: `Bearer of ${token}` } });
  // As the last run left it (undefined), or as an app or a person has made it since.
  const states = [
    text,
    undefined,
    undefined,
    JSON.stringify({ mcpServers: { other: other('yesterday') } }),
    JSON.stringify({ mcpServers: { other: other('today') } }), // the same server, with another token
    '', // emptied by the app
    JSON.stringify({ numStartups: 1 }), // or made anew
    JSON.stringify({ projects: { '/work': { mcpServers: { other: other('one folder') } } } }),
    JSON.stringify({ mcpServers: { saihm: { command: 'another-program', env: { TOKEN: 'its own' } } } }),
    '{"theme":"\xfe"}', // two that read alike, and are not
    '{"theme":"\xff"}',
  ];
  const found: string[] = [];
  let n = 0;
  for (const state of [...states, ...states]) {
    if (state !== undefined) writeFileSync(file, state, 'latin1');
    const was = readFileSync(file, 'latin1');
    if (!found.includes(was)) found.push(was);
    const wrote = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP, ...named }, file, { ...named, SAIHM_EVENTS: String(++n) }), was);
    const copies = found.map((_, i) => copyName(file, i + 1));
    assert.deepEqual(copiesOf(file), Object.fromEntries(found.map((f, i) => [copies[i], f])), `run ${n}: every state, and nothing else`);
    const its = copyName(file, found.indexOf(was) + 1);
    assert.deepEqual([wrote.backup, [...wrote.earlier].sort()], [its, copies.filter((c) => c !== its).sort()], `run ${n}`);
  }
  assert.equal(found.length, states.length + 2, 'only what the runs themselves left is new when all of it comes a second time');
});

test('the copy takes the first free name: whatever has one is left as it is, and where a person has removed one, those behind it are counted, and found, all the same', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const run = (file: string, events: string): AddClientWrite => written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_EVENTS: events }), events);
  // A link to the settings file has their bytes, but only until the new ones are there. One copy cannot be read.
  const taken = settingsWith({ command: 'npx', args: PACKAGE, env: {} });
  symlinkSync(taken.file, copyName(taken.file, 1));
  mkdirSync(copyName(taken.file, 2));
  writeFileSync(copyName(taken.file, 3), taken.text, { mode: 0o000 });
  assert.equal(run(taken.file, '1').backup, copyName(taken.file, 4));
  assert.equal(readFileSync(copyName(taken.file, 4), 'utf8'), taken.text);
  assert.deepEqual([lstatSync(copyName(taken.file, 1)).isSymbolicLink(), statSync(copyName(taken.file, 2)).isDirectory(), statSync(copyName(taken.file, 3)).mode & 0o777], [true, true, 0]);
  const { file } = settingsWith({ command: 'npx', args: PACKAGE, env: {} });
  const names = (...n: number[]): string[] => n.map((i) => copyName(file, i));
  for (const events of ['1', '2', '3', '4']) run(file, events);
  // Named like a copy, or like another file's: neither is one of this file.
  for (const f of [`${copyName(file, 1)}.old`, join(dirname(file), 'other.json.saihm-backup')]) writeFileSync(f, 'x');
  rmSync(copyName(file, 2));
  const filled = run(file, '5');
  assert.deepEqual([filled.backup, [...filled.earlier].sort()], [copyName(file, 2), names(1, 3, 4)]);
  rmSync(copyName(file, 1));
  writeFileSync(file, readFileSync(copyName(file, 3)));
  const again = run(file, '6');
  assert.deepEqual([again.backup, [...again.earlier].sort(), existsSync(copyName(file, 1))], [copyName(file, 3), names(2, 4), false]);
  // In a folder that this account may write in but not list, none is written over either.
  const before = copiesOf(file);
  const was = readFileSync(file, 'latin1');
  chmodSync(dirname(file), 0o300);
  try {
    assert.equal(run(file, '7').backup, copyName(file, 1));
  } finally {
    chmodSync(dirname(file), 0o700);
  }
  assert.deepEqual(copiesOf(file), { ...before, [copyName(file, 1)]: was });
});

test('the command changes one setting of an entry that holds its own key, from a terminal that finds none, and says what it did; no key is shown', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = join(h, '.cursor', 'mcp.json');
  mkdirSync(dirname(file), { recursive: true });
  const own = 'cd'.repeat(32);
  const entry = { command: 'npx', args: PACKAGE, env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_HEX: own } };
  writeFileSync(file, JSON.stringify({ mcpServers: { saihm: entry } }));
  const env = homeEnv(h);
  delete env.SAIHM_HOME;
  const one = await cli(['add-client', 'cursor'], { ...env, SAIHM_RECALL_CACHE: '0' });
  assert.equal(one.code, 0, one.stderr);
  assert.deepEqual(entryOf(readFileSync(file, 'utf8')), { ...entry, env: { ...entry.env, SAIHM_RECALL_CACHE: '0' } });
  assert.ok(
    one.stdout.startsWith(
      `SAIHM updated in Cursor: ${file}\n  Set in its saihm entry: SAIHM_RECALL_CACHE. Its other settings stay.\n  It keeps the SAIHM key it names itself.\n${ERASES} To be asked first, run: ${ASK_FIRST} cursor\n${canSave('cursor')}\n` +
        `  The file as it was is saved as ${file}.saihm-backup\n  Restart Cursor, then say "Recall my SAIHM memories".\n  Do not join again in it: it has its key.\n`,
    ),
    one.stdout,
  );
  // The same once more: there is nothing to change, so nothing is written.
  const before = [readFileSync(file, 'utf8'), readFileSync(`${file}.saihm-backup`, 'utf8'), statSync(file).mtimeMs];
  const same = await cli(['add-client', 'cursor'], { ...env, SAIHM_RECALL_CACHE: '0' });
  assert.ok(same.stdout.startsWith(`SAIHM is set up already in Cursor: ${file}\n  Set in its saihm entry: SAIHM_RECALL_CACHE. Its other settings stay.\n  It keeps the SAIHM key it names itself.\n`), same.stdout);
  assert.doesNotMatch(same.stdout, /is saved as/);
  assert.deepEqual([readFileSync(file, 'utf8'), readFileSync(`${file}.saihm-backup`, 'utf8'), statSync(file).mtimeMs], before);
  // With another key, in a file: the entry's own goes, and the output says where it still is.
  const two = await cli(['add-client', 'cursor'], { ...env, SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  assert.equal(two.code, 0, two.stderr);
  assert.match(two.stdout, /\n {2}Set in its saihm entry: SAIHM_MASTER_SECRET_FILE\. Its other settings stay, but not the key, plan and sign-in it had\.\n/);
  assert.ok(
    two.stdout.includes(
      `\n  The file as it was is saved as ${file}.saihm-backup-2\n  That copy still names the SAIHM key or sign-in the entry used before: keep it, unless you have that elsewhere. Memories are lost with their key.\n` +
        `  An earlier copy stays beside it; keep it if it holds a key you have nowhere else: ${file}.saihm-backup\n`,
    ),
    two.stdout,
  );
  assert.match(two.stdout, /\n {2}Do not join again in it: it has its key\.\n$/);
  const three = await cli(['add-client', 'cursor'], { ...env, SAIHM_MASTER_SECRET_FILE: KEY_FILE, SAIHM_EVENTS: '1' });
  assert.ok(three.stdout.includes(`\n  The file as it was is saved as ${file}.saihm-backup-3\n  2 earlier copies stay beside it. Keep any that holds a key you have nowhere else.\n`), three.stdout);
  assert.match(three.stdout, /\n {2}It uses this terminal's SAIHM key\.\n/);
  assert.deepEqual(Object.values(copiesOf(file)).map((copy) => copy.includes(own)).sort(), [false, true, true]);
  for (const key of [KEY, own]) assert.ok(!(one.stdout + same.stdout + two.stdout + three.stdout).includes(key.slice(0, 16)), 'no key bytes');
  // With no entry there, a terminal that finds no key still adds none.
  rmSync(file);
  const none = await cli(['add-client', 'cursor'], env);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /^saihm: nothing written - there is no SAIHM identity on this computer yet\./);
});

const idOf = (secret: string): string => toHex(deriveIdentity(fromHex(secret)).agentIdHash);
const KEY2 = 'cd'.repeat(32);
/** A SAIHM folder with KEY2 in it, and one with nothing. */
const FOLDER = join(root, 'saihm-folder');
const EMPTY = join(root, 'empty-folder');
for (const f of [FOLDER, EMPTY]) mkdirSync(f);
writeFileSync(join(FOLDER, 'free-identity.key'), KEY2, { mode: 0o600 });

test('no entry is left without a key it can use, whatever it had and whatever the terminal names: it starts with the one meant, or nothing is written', () => {
  const mine = { ...process.env };
  const [one, two] = [idOf(KEY), idOf(KEY2)];
  const entries: [string, Record<string, string>, string | null][] = [
    ['a key in the entry', { SAIHM_MASTER_SECRET_HEX: KEY }, one],
    ['a key file', { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, one],
    ['a key file, self-join off', { SAIHM_SELF_JOIN: '0', SAIHM_MASTER_SECRET_FILE: KEY_FILE, SAIHM_TIER: 'FREE' }, one],
    ['a sign-in made for its key, self-join off', { SAIHM_SELF_JOIN: '0', SAIHM_MASTER_SECRET_FILE: KEY_FILE, SAIHM_AUTH_HEADER: 'Bearer x' }, one],
    ['a folder', { SAIHM_HOME: FOLDER }, two],
    ['a key file that is gone', { SAIHM_MASTER_SECRET_FILE: join(root, 'gone.key') }, null],
  ];
  const terminals: [Record<string, string>, string | null | undefined][] = [
    [{}, undefined],
    [{ SAIHM_SELF_JOIN: '0' }, undefined],
    [{ SAIHM_MASTER_SECRET_FILE: KEY_FILE }, one],
    [{ SAIHM_HOME: FOLDER }, two],
    [{ SAIHM_HOME: FOLDER, SAIHM_SELF_JOIN: '0' }, two],
    [{ SAIHM_HOME: EMPTY }, null],
  ];
  for (const [what, own, its] of entries)
    for (const [named, meant] of terminals) {
      const { file, text } = settingsWith({ command: 'npx', args: PACKAGE, env: own });
      const wrote = writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, named, keyWith);
      const want = meant === undefined ? its : meant;
      const says = `${what}, with ${JSON.stringify(named)}`;
      if (want === null) {
        assert.ok(typeof wrote === 'object' && 'none' in wrote, `${says}: ${JSON.stringify(wrote)}`);
        assert.deepEqual([readFileSync(file, 'utf8'), readdirSync(dirname(file))], [text, ['mcp.json']], `${says}: nothing is written`);
        continue;
      }
      assert.equal(written(wrote, says).agentIdHash, want, says);
      const after = entryOf(readFileSync(file, 'utf8')).env;
      assert.deepEqual(keyWith(after), { agentIdHash: want }, `${says}: what is in the file starts with it`);
      // A sign-in made for the key needs no plan beside it, and a plan would take its place.
      if (after.SAIHM_AUTH_HEADER !== undefined) assert.equal(after.SAIHM_TIER, undefined, says);
      if (after.SAIHM_SELF_JOIN === '0') assert.ok((after.SAIHM_TIER ?? after.SAIHM_AUTH_HEADER) !== undefined, `${says}: and has a way to sign in`);
    }
  // A setting that the AI app fills in cannot be looked at from here: the entry is changed as it was asked.
  const { file } = settingsWith({ command: 'npx', args: PACKAGE, env: { SAIHM_MASTER_SECRET_HEX: '${input:saihm-key}' } });
  assert.equal(written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_EVENTS: '1' }, keyWith), 'filled in').agentIdHash, undefined);
  // Nor can a path that counts from the folder the app starts the server in, or an app's own home folder; a key file named here can.
  for (const own of [{ SAIHM_MASTER_SECRET_FILE: 'keys/agent.key' }, { SAIHM_HOME: '.saihm' }, { HOME: '/elsewhere' }] as Record<string, string>[]) {
    assert.equal(keyWith(own), undefined, JSON.stringify(own));
    const at = settingsWith({ command: 'npx', args: PACKAGE, env: own, cwd: root }).file;
    assert.equal(written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, at, { SAIHM_EVENTS: '1' }, keyWith), JSON.stringify(own)).agentIdHash, undefined);
  }
  for (const besides of [{ HOME: '/elsewhere' }, { SAIHM_HOME: '.saihm' }]) assert.deepEqual(keyWith({ ...besides, SAIHM_MASTER_SECRET_FILE: KEY_FILE }), { agentIdHash: one }, 'the key file decides');
  for (const own of [{ SAIHM_MASTER_SECRET_HEX: '%SAIHM_KEY%' }, { USERPROFILE: 'D:\\elsewhere' }] as Record<string, string>[]) assert.equal(keyWith(own), undefined, JSON.stringify(own));
  // With no file there yet, not even its folder is made; Codex CLI's file is looked after the same way.
  for (const client of ['cursor', 'codex'] as const) {
    const nowhere = join(mkdtempSync(join(root, 'nowhere-')), 'app', 'settings');
    const wrote = writeClientEntry(client, { SAIHM_ENDPOINT_URL: EP }, nowhere, { SAIHM_HOME: EMPTY }, keyWith);
    assert.ok(typeof wrote === 'object' && 'none' in wrote && !existsSync(dirname(nowhere)), client);
  }
  for (const never of ['~/agent.key', KEY]) assert.ok('none' in (keyWith({ SAIHM_MASTER_SECRET_FILE: never }) ?? {}), 'one that no folder makes right is none');
  assert.deepEqual({ ...process.env }, mine, "this process's own settings are as they were");
});

test('where the entry uses the same key afterwards, by whatever name, nothing says that only the copy has it', () => {
  const another = mkdtempSync(join(root, 'another-'));
  writeFileSync(join(another, 'free-identity.key'), KEY, { mode: 0o600 });
  for (const [own, named, only] of [
    [{ SAIHM_MASTER_SECRET_HEX: KEY }, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, false],
    [{ SAIHM_HOME: FOLDER }, { SAIHM_MASTER_SECRET_FILE: join(FOLDER, 'free-identity.key') }, false],
    [{ SAIHM_MASTER_SECRET_HEX: KEY2 }, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, true],
    [{ SAIHM_HOME: FOLDER }, { SAIHM_HOME: another }, true],
    [{ SAIHM_MASTER_SECRET_FILE: join(root, 'gone.key') }, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, true], // whose it was cannot be told
    [{ SAIHM_AUTH_HEADER: 'Bearer of a key before' }, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, true],
    [{ SAIHM_MASTER_SECRET_HEX: KEY, SAIHM_AUTH_HEADER: 'Bearer of the same key' }, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, true],
  ] as [Record<string, string>, Record<string, string>, boolean][]) {
    const { file } = settingsWith({ command: 'npx', args: PACKAGE, env: own });
    assert.equal(written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, named, keyWith), 'cursor').keyOnlyInBackup, only, JSON.stringify(own));
  }
});

test('what the AI app writes into its file meanwhile is kept: the run starts over, twice at most, and then writes nothing; one run at a time, and nothing is left beside the file', () => {
  const named = { SAIHM_MASTER_SECRET_FILE: KEY_FILE };
  const env = { SAIHM_ENDPOINT_URL: EP };
  const saihm = { command: 'npx', args: PACKAGE, env: { SAIHM_MASTER_SECRET_HEX: KEY } };
  let held = false;
  /** The app writes `file` as often as this, each time after the run has read it and before it has the key of the new entry. */
  const writes = (file: string, times: number) => {
    let n = 0;
    return (settings: Readonly<Record<string, unknown>>): undefined => {
      if (!('SAIHM_MASTER_SECRET_FILE' in settings) || n >= times) return;
      held ||= existsSync(`${file}.saihm-lock`);
      writeFileSync(file, JSON.stringify({ theme: `the app's ${++n}`, mcpServers: { saihm, [`added ${n}`]: { command: 'x' } } }));
    };
  };
  for (const times of [1, 2]) {
    const { file } = settingsWith(saihm);
    const wrote = written(writeClientEntry('cursor', env, file, named, writes(file, times)), `${times}`);
    const [now, copy] = [file, wrote.backup!].map((f) => JSON.parse(readFileSync(f, 'utf8')));
    assert.deepEqual([now.theme, now.mcpServers[`added ${times}`], now.mcpServers.saihm.env], [`the app's ${times}`, { command: 'x' }, { ...env, ...named }]);
    assert.deepEqual([copy.theme, copy.mcpServers.saihm], [`the app's ${times}`, saihm], 'the copy is the file as the app left it');
    assert.deepEqual(readdirSync(dirname(file)).sort(), ['mcp.json', 'mcp.json.saihm-backup']);
  }
  assert.ok(held, 'another run waits meanwhile');
  const busy = settingsWith(saihm).file;
  assert.equal(writeClientEntry('cursor', env, busy, named, writes(busy, 9)), 'busy');
  assert.deepEqual([JSON.parse(readFileSync(busy, 'utf8')).theme, readdirSync(dirname(busy))], ["the app's 3", ['mcp.json']], 'nothing is written, no copy either');
  // A file that is not there when it is looked for, and has come by the last look, is not written over. The key is looked for
  // once before that.
  const late = join(mkdtempSync(join(root, 'late-')), 'mcp.json');
  let looks = 0;
  const comes = (): undefined => {
    if (++looks === 2) writeFileSync(late, JSON.stringify({ theme: 'new' }));
  };
  assert.equal(written(writeClientEntry('cursor', env, late, named, comes), 'late').backup, `${late}.saihm-backup`);
  assert.equal(JSON.parse(readFileSync(late, 'utf8')).theme, 'new');
  // A link that takes the file's place stays a link, and what it leads to is left as it is.
  const linked = settingsWith(saihm);
  const kept = join(dirname(linked.file), 'dotfiles.json');
  const links = (): undefined => {
    if (existsSync(kept)) return;
    renameSync(linked.file, kept);
    symlinkSync(kept, linked.file);
  };
  assert.equal(writeClientEntry('cursor', env, linked.file, named, links), 'busy');
  assert.deepEqual([lstatSync(linked.file).isSymbolicLink(), readFileSync(kept, 'utf8'), readdirSync(dirname(kept)).sort()], [true, linked.text, ['dotfiles.json', 'mcp.json']]);
  const { file, text } = settingsWith(saihm);
  written(writeClientEntry('cursor', env, file, named), 'first');
  // What a run that was stopped in the middle left there goes, once it is no other run's: one with the number of a process that
  // lives may be until it is old, and one with this very number is an earlier run's.
  const left = ['1', `${process.pid}.1`, `${process.ppid}`].map((n) => `${file}.saihm-tmp.${n}`);
  for (const f of left) writeFileSync(f, text);
  // The first in line cannot be removed: the others go all the same.
  mkdirSync(`${file}.saihm-tmp.0`);
  for (const f of [`${file}.saihm-tmp.0`, left[0]!]) utimesSync(f, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  written(writeClientEntry('cursor', env, file, { ...named, SAIHM_EVENTS: '1' }), 'again');
  assert.deepEqual(left.map((f) => existsSync(f)), [false, false, true]);
});

test('a settings file that another program is in the middle of writing is waited for, whatever time it says, and nothing in it is lost; one that stays empty holds no settings, and no key', { skip: process.platform === 'win32' }, async () => {
  const saihm = { command: 'npx', args: PACKAGE, env: { SAIHM_MASTER_SECRET_HEX: KEY } };
  const whole = JSON.stringify({ theme: "the app's", mcpServers: { saihm, other: { command: 'other' } } }, null, 2);
  for (const [what, meanwhile, behind] of [['emptied', '', 0], ['half of it', whole.slice(0, 90), 0], ['emptied in a folder whose clock is behind', '', 60_000]] as const) {
    const { file } = settingsWith(saihm);
    // The app has begun to write; the rest comes from another process, a moment after it sees the beginning.
    const save =
      'const fs = require("fs"); const [file, first, whole] = process.argv.slice(1); console.log("ready");' +
      ' const look = setInterval(() => { if (fs.readFileSync(file, "utf8") !== first) return; clearInterval(look); setTimeout(() => fs.writeFileSync(file, whole), 150); }, 10);';
    const app = spawn(process.execPath, ['-e', save, file, meanwhile, whole], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(app.stdout, 'data');
    writeFileSync(file, meanwhile);
    if (behind > 0) utimesSync(file, new Date(Date.now() - behind), new Date(Date.now() - behind));
    const wrote = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_EVENTS: '1' }), what);
    const now = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual([now.theme, now.mcpServers.other, now.mcpServers.saihm.env], ["the app's", { command: 'other' }, { ...saihm.env, SAIHM_ENDPOINT_URL: EP, SAIHM_EVENTS: '1' }], what);
    assert.equal(readFileSync(wrote.backup!, 'utf8'), whole, what);
  }
  const { file } = settingsWith({});
  writeFileSync(file, '');
  utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const began = Date.now();
  const first = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file), 'empty');
  assert.deepEqual([first.was, readFileSync(first.backup!, 'utf8'), Date.now() - began < 3_000], ['new', '', true], 'waited for a second, and no longer');
  const second = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_EVENTS: '1' }), 'again');
  assert.deepEqual([second.backup, second.earlier], [copyName(file, 2), [first.backup]], 'a copy of nothing stays, too');
});

test('a settings file that an app leaves empty or unfinished again and again is not taken for one that is left alone: nothing is written, as while any app writes its file', { skip: process.platform === 'win32' }, async () => {
  for (const text of ['', '{ "mcpServers": { "other": ']) {
    const { file } = settingsWith({});
    // The same text each time: only the file's time tells that it was written once more.
    const save = 'const [file, text] = process.argv.slice(1); const save = () => require("fs").writeFileSync(file, text); save(); console.log("ready"); setInterval(save, 300); setTimeout(() => process.exit(), 10_000);';
    const app = spawn(process.execPath, ['-e', save, file, text], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(app.stdout, 'data');
    try {
      assert.equal(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file), 'busy', text);
      assert.deepEqual([readFileSync(file, 'utf8').includes('saihm'), readdirSync(dirname(file))], [false, ['mcp.json']]);
    } finally {
      app.kill();
    }
  }
});

const OTHER_GROUP = process.getgroups?.().find((g) => g !== process.getgid?.());
test('a settings file keeps its group, and so does its copy', { skip: OTHER_GROUP === undefined }, () => {
  const { file } = settingsWith({ command: 'npx', args: PACKAGE, env: {} });
  chownSync(file, process.getuid!(), OTHER_GROUP!);
  chmodSync(file, 0o640);
  const wrote = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_EVENTS: '1' }), 'cursor');
  for (const f of [file, wrote.backup!]) assert.deepEqual([statSync(f).gid, statSync(f).mode & 0o777], [OTHER_GROUP, 0o640], f);
});

test('a settings file that is read-only is changed by every run, and stays read-only', { skip: process.platform === 'win32' }, () => {
  const { file } = settingsWith({ command: 'npx', args: PACKAGE, env: {} });
  chmodSync(file, 0o444);
  for (const events of ['1', '0', '1']) {
    const wrote = written(writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_EVENTS: events }), events);
    assert.equal(entryOf(readFileSync(file, 'utf8')).env.SAIHM_EVENTS, events);
    for (const f of [file, wrote.backup!]) assert.equal(statSync(f).mode & 0o777, 0o444, f);
  }
});

const ROUNDS = 200;
test(`${ROUNDS} rounds of two runs at once, and ${ROUNDS} of three, on one settings file: every run writes, the file stays whole, and the key that was in it is still somewhere`, { timeout: 300_000 }, async () => {
  const keyFiles = ['a', 'b', 'c'].map((n) => join(root, `run-${n}.key`));
  const clients: AddClientName[] = ['copilot', 'vscode', 'copilot'];
  const said = (p: ChildProcess): Promise<string> => once(p, 'message').then(([m]) => m as string);
  const runs = clients.map(() => fork(join(HERE, 'add_client_run.ts'), { execArgv: ['--import', 'tsx'], cwd: ROOT }));
  try {
    assert.deepEqual(await Promise.all(runs.map(said)), ['ready', 'ready', 'ready']);
    const entry = { type: 'stdio', command: 'npx', args: PACKAGE, env: { SAIHM_MASTER_SECRET_HEX: KEY }, tools: ['*'] };
    let lost = 0;
    for (const n of [2, 3])
      for (let round = 0; round < ROUNDS; round++) {
        const { file } = settingsWith(entry);
        const did = await Promise.all(
          runs.slice(0, n).map((p, i) => {
            const answer = said(p);
            p.send([clients[i], { SAIHM_ENDPOINT_URL: EP }, file, { SAIHM_MASTER_SECRET_FILE: keyFiles[i] }]);
            return answer;
          }),
        );
        assert.deepEqual(did, Array(n).fill('written'), `round ${round} of ${n}`);
        assert.ok(keyFiles.slice(0, n).includes(entryOf(readFileSync(file, 'utf8')).env.SAIHM_MASTER_SECRET_FILE!), 'the entry names one of the keys the runs named');
        const all = readdirSync(dirname(file)).map((f) => readFileSync(join(dirname(file), f), 'utf8'));
        if (!all.some((t) => t.includes(KEY))) lost++;
        assert.ok(all.every((t) => JSON.parse(t).mcpServers.other.command === 'other'), 'every file is whole, and nothing else is left there');
        rmSync(dirname(file), { recursive: true });
      }
    assert.equal(lost, 0, 'rounds after which the key was in no file');
  } finally {
    for (const p of runs) p.kill();
  }
});

test('the command: a folder with no key leaves the entry alone; the standard client\'s entry becomes a SAIHM entry whole; one that is switched off is named as such', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = cursorFile(h, { SAIHM_MASTER_SECRET_HEX: KEY });
  const before = readFileSync(file, 'utf8');
  const none = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_HOME: EMPTY }));
  assert.deepEqual([none.code, none.stdout], [1, '']);
  assert.equal(none.stderr, 'saihm: nothing written - the folder SAIHM_HOME names holds no SAIHM key. Set it to the folder your key is in, or leave it out, then run add-client again.\n');
  // Its own key is gone: said before anything is written, by the setting and the path.
  writeFileSync(file, before.replace('"SAIHM_MASTER_SECRET_HEX":"' + KEY, '"SAIHM_MASTER_SECRET_FILE":"/gone.key'));
  const gone = await cli(['add-client', 'cursor'], { ...homeEnv(h, { SAIHM_EVENTS: '1' }), SAIHM_HOME: '' });
  assert.equal(gone.code, 1);
  assert.ok(gone.stderr.startsWith('saihm: nothing written - Cursor would start SAIHM with no key it can use: SAIHM_MASTER_SECRET_FILE could not be read: /gone.key.'), gone.stderr);
  assert.ok(gone.stderr.endsWith('\n  Set SAIHM_MASTER_SECRET_FILE to your key file, or SAIHM_HOME to the folder it is in, then run add-client again.\n'), gone.stderr);
  // The standard client's entry, as its README gives it.
  writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: ['-y', '@saihm/mcp-server'], env: { SAIHM_ENDPOINT_URL: 'https://saihm.net/mcp', SAIHM_AUTH_HEADER: 'Bearer of the other' } } } }));
  const env = homeEnv(h, { SAIHM_HOME: FOLDER, SAIHM_EVENTS: '1' });
  const whole = await cli(['add-client', 'cursor'], env);
  assert.equal(whole.code, 0, whole.stderr);
  assert.deepEqual(entryOf(readFileSync(file, 'utf8')), { command: 'npx', args: PACKAGE, env: { SAIHM_ENDPOINT_URL: EP, SAIHM_HOME: FOLDER, ...ASKS, SAIHM_EVENTS: '1' } });
  assert.ok(
    whole.stdout.startsWith(
      `SAIHM updated in Cursor: ${file}\n  Its saihm entry started another program: this one took its place.\n` +
        "  It uses this computer's SAIHM identity, with these settings: SAIHM_ENDPOINT_URL, SAIHM_HOME, SAIHM_ERASE_CONFIRM, SAIHM_AUTO_SAVE, SAIHM_EVENTS.\n" +
        `${asksIn('Cursor')}\n${SAVES}\n`,
    ),
    whole.stdout,
  );
  assert.doesNotMatch(whole.stdout, /keeps its settings|switched off/);
  const off = JSON.parse(readFileSync(file, 'utf8'));
  off.mcpServers.saihm.disabled = true;
  writeFileSync(file, JSON.stringify(off));
  const still = await cli(['add-client', 'cursor'], env);
  assert.ok(still.stdout.includes('\n  The entry is switched off ("disabled": true), and stays so: switch it on in Cursor.\n'), still.stdout);
});

test("an entry in VS Code's own file that has a key: which key, and what to keep, before the word to remove it; never the key", { timeout: 300_000, skip: process.platform !== 'linux' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_HOME: FOLDER });
  const file = join(h, '.config', 'Code', 'User', 'mcp.json');
  mkdirSync(dirname(file), { recursive: true });
  const remove = 'so that VS Code starts SAIHM once.\n';
  const other = `  It has a SAIHM key of its own, of the agent ID ${idOf(KEY).slice(0, 16)}\u2026`;
  const passphrase = generatePassphrase();
  const token = { SAIHM_IDENTITY: sealIdentityToken({ secretHex: KEY }, idOf(KEY), passphrase), SAIHM_IDENTITY_PASSPHRASE: passphrase };
  const may = '  It may have a SAIHM key of its own, which add-client cannot look at. Make sure that you have it, or do not need it.\n  Then remove that entry, ';
  for (const [what, settings, said] of [
    ['the key itself', { SAIHM_MASTER_SECRET_HEX: KEY }, `${other}, in the entry itself. Save that key first, in a file only you can read, or its memories are lost.\n  Then remove that entry, ${remove}`],
    ['its file', { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, `${other}, by the path of its file or folder. Note that path first.\n  Then remove that entry, ${remove}`],
    ['the key in use here', { SAIHM_MASTER_SECRET_HEX: KEY2 }, `  It uses the same SAIHM key. Remove that one, ${remove}`],
    ['one that VS Code fills in', { SAIHM_MASTER_SECRET_HEX: '${input:key}' }, `  It has a SAIHM key of its own, which add-client cannot look at. Make sure that you have it, or do not need it.\n  Then remove that entry, ${remove}`],
    ['none', { SAIHM_ENDPOINT_URL: EP }, `  Remove that one, ${remove}`],
    ['a token', token, `${other}, in the entry itself. Save that key first, in a file only you can read, or its memories are lost.\n  Then remove that entry, ${remove}`],
    ['a sign-in', { SAIHM_AUTH_HEADER: 'Bearer x' }, `  It has a sign-in of its own, which add-client cannot look at. Make sure that you have it, or do not need it.\n  Then remove that entry, ${remove}`],
    // More of its settings are where this does not look, or the file cannot be made out at all.
    ['an env file', { SAIHM_MASTER_SECRET_HEX: KEY2, envFile: '.env' }, `${may}${remove}`],
    ['its command', { docker: '1' }, `${may}${remove}`],
    ['a file cut short', { short: '1' }, `${may}${remove}`],
    ['one in a comment', { comment: '1' }, ''],
  ] as [string, Record<string, string>, string][]) {
    const { envFile, docker, short, comment, ...its } = settings;
    const entry = `"command": ${docker ? '"docker", "args": ["run", "-e", "SAIHM_MASTER_SECRET_HEX=x", "mine"]' : '"npx"'}, "env": ${JSON.stringify(its)},${envFile ? ` "envFile": "${envFile}",` : ''}`;
    const text = comment ? '{ "servers": { /* "saihm": { "command": "npx" }, */ "other": { "command": "other" } } }' : short ? '{ "servers": { "saihm": { "command": "npx", ' : `{\n  // my servers\n  "servers": { "saihm": { ${entry} }, },\n}\n`;
    writeFileSync(file, text);
    const r = await cli(['add-client', 'vscode'], env);
    assert.equal(r.code, 0, r.stderr);
    if (comment) assert.doesNotMatch(r.stdout, /own settings file/, what);
    else assert.ok(r.stdout.includes(`  VS Code's own settings file has a saihm entry, too: ${file}\n${said}`), `${what}: ${r.stdout}`);
    assert.ok(!r.stdout.includes(KEY.slice(0, 20)) && !r.stdout.includes(KEY2.slice(0, 20)), what);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
});

/** Cursor's settings file under the home `h`, with `env` in its saihm entry, or none there yet. */
function cursorFile(h: string, env?: Record<string, string>): string {
  const file = join(h, '.cursor', 'mcp.json');
  mkdirSync(dirname(file), { recursive: true });
  if (env === undefined) rmSync(file, { force: true });
  else writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: PACKAGE, env } } }));
  return file;
}
const eraseSetting = (file: string): string | undefined => entryOf(readFileSync(file, 'utf8')).env.SAIHM_ERASE_CONFIRM;

test('the command names the copy of the file as it was, and what stays beside it: nothing, one earlier copy by its name, or how many; whoever repairs a file that an app left empty reads where all they had is', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  const [file, whole] = [cursorFile(h), JSON.stringify({ mcpServers: { other: { url: 'https://mcp.example', headers: { Authorization: 'Bearer of the other' } } } })];
  const [one, two] = [`  An earlier copy stays beside it; keep it if it holds a key you have nowhere else: ${copyName(file, 1)}\n`, '  2 earlier copies stay beside it. Keep any that holds a key you have nowhere else.\n'];
  for (const [what, state, more, n, beside] of [
    ['none', whole, {}, 1, ''],
    ['emptied by the app', '', {}, 2, one],
    ['and once more', '', {}, 2, one],
    ['a setting changed', undefined, { SAIHM_EVENTS: '1' }, 3, two],
    ['as it was at first', whole, {}, 1, two],
  ] as [string, string | undefined, Record<string, string>, number, string][]) {
    if (state !== undefined) writeFileSync(file, state);
    const r = await cli(['add-client', 'cursor'], { ...env, ...more });
    assert.ok(r.stdout.startsWith(`SAIHM ${state === undefined ? 'updated in' : 'added to'} Cursor: ${file}\n`), `${what}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.includes(`\n  The file as it was is saved as ${copyName(file, n)}\n${beside}  Restart Cursor`), `${what}: ${r.stdout}`);
  }
  const copies = copiesOf(file);
  assert.deepEqual([copies[copyName(file, 1)], copies[copyName(file, 2)], Object.keys(copies).length], [whole, '', 3]);
});

/**
 * A run that is `killed` at its first rename, or whose last one, of the new settings into their place, is `refused`, `done` and
 * called refused, or refused with the file `gone` by then; or whose copy finds its name `taken`, by one that has come since it
 * was looked for; or whose earlier copy is `removed` after that, or whose app `saves` into its empty file from then on. HELD: nothing that it made can be removed.
 */
function lastStep(h: string, LAST: string, HELD = '0'): ReturnType<typeof cli> {
  const fault = join(h, 'fault.mjs');
  writeFileSync(
    fault,
    "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst { renameSync: rename, unlinkSync: unlink, fsyncSync: flush } = fs;\nconst { LAST, HELD, HOME } = process.env;\n" +
      'const refuse = (code, why) => {\n  throw Object.assign(new Error(`${code}: ${why}`), { code });\n};\n' +
      "fs.renameSync = (from, to) => {\n  if (LAST === 'killed' && String(to).includes('/mcp.json')) process.kill(process.pid, 'SIGKILL');\n  if (['taken', 'removed', 'saves'].includes(LAST) || !String(to).endsWith('/mcp.json')) return rename(from, to);\n  if (LAST === 'done') rename(from, to);\n  if (LAST === 'gone') unlink(to);\n  refuse('EPERM', 'operation not permitted, rename');\n};\n" +
      'let n = 0;\nfs.fsyncSync = (fd) => {\n  flush(fd);\n  if (LAST === \'taken\' && ++n === 1) fs.writeFileSync(`${HOME}/.cursor/mcp.json.saihm-backup`, \'theirs\');\n  if (LAST === \'removed\' && ++n === 1) unlink(`${HOME}/.cursor/mcp.json.saihm-backup`);\n  if (LAST === \'saves\' && ++n === 1) app = fs.openSync(`${HOME}/.cursor/mcp.json`, \'w\');\n};\n' +
      'let app, pauses = 0;\nconst wait = Atomics.wait;\nAtomics.wait = (...how) => {\n  if (app !== undefined && ++pauses === 2) fs.writeSync(app, \'{"mcpServers":{"theirs":{"command":"theirs"}}}\');\n  return wait(...how);\n};\n' +
      "fs.unlinkSync = (name) => (HELD === '1' && String(name).includes('/mcp.json.saihm-') && !String(name).endsWith('-lock') && fs.existsSync(name) ? refuse('EBUSY', 'resource busy or locked, unlink') : unlink(name));\nsyncBuiltinESMExports();\n",
  );
  return cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, NODE_OPTIONS: `--import=${pathToFileURL(fault)}`, LAST, HELD }));
}

test('a run that is killed before its last step leaves two files with the settings beside theirs: the next one removes them, however soon it comes', { timeout: 120_000, skip: process.platform === 'win32' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = cursorFile(h, { SAIHM_MASTER_SECRET_HEX: KEY });
  const text = readFileSync(file, 'utf8');
  const killed = await lastStep(h, 'killed');
  assert.notEqual(killed.code, 0);
  assert.deepEqual([readFileSync(file, 'utf8'), readdirSync(dirname(file)).map((f) => f.replace(/\d{2,}/, 'n')).sort()], [text, ['mcp.json', 'mcp.json.saihm-lock', 'mcp.json.saihm-tmp.n', 'mcp.json.saihm-tmp.n.1']]);
  const next = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }));
  assert.deepEqual([next.code, readdirSync(dirname(file)).sort(), readFileSync(`${file}.saihm-backup`, 'utf8')], [0, ['mcp.json', 'mcp.json.saihm-backup'], text], next.stderr);
});

test('a last step that is refused: nothing is written, no new copy stays, and none that was there is touched; a new one that is the last of the old settings, or that cannot be removed, stays and is named', { timeout: 120_000, skip: process.platform === 'win32' }, async () => {
  const refused = 'saihm: nothing written - EPERM: operation not permitted, rename\n  This account may not read or write it there, or another program has it open. Change that, then run add-client again.\n';
  const same = 'the file as it is';
  for (const [last, held, earlier, stays] of [
    ['refused', '0', [], false],
    ['refused', '0', ['{}'], false],
    ['refused', '0', ['{}', same], false],
    ['done', '0', ['{}'], true],
    ['gone', '0', [], true],
    ['refused', '1', [], true],
  ] as [string, string, string[], boolean][]) {
    const what = `${last}, held ${held}, earlier copies: ${earlier}`;
    const h = mkdtempSync(join(root, 'h-'));
    const file = cursorFile(h, { SAIHM_MASTER_SECRET_HEX: KEY });
    const text = readFileSync(file, 'utf8');
    const copies = Object.fromEntries(earlier.map((copy, i) => [copyName(file, i + 1), copy === same ? text : copy]));
    for (const name in copies) writeFileSync(name, copies[name]!);
    const made = copyName(file, earlier.length + 1);
    const r = await lastStep(h, last, held);
    assert.deepEqual([r.code, r.stdout, r.stderr], [1, '', `${refused}${stays ? `  The file as it was is saved as ${made}\n` : ''}`], what);
    assert.deepEqual(copiesOf(file), stays ? { ...copies, [made]: text } : copies, what);
    const beside = readdirSync(dirname(file)).filter((f) => !f.includes('.saihm-backup')).map((f) => f.replace(/\d+$/, ''));
    assert.deepEqual(beside.sort(), [...(last === 'gone' ? [] : ['mcp.json']), ...(held === '1' ? ['mcp.json.saihm-tmp.'] : [])], what);
    if (last !== 'gone') assert.equal(readFileSync(file, 'utf8') === text, last === 'refused', what);
    if (held === '0') continue;
    const next = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }));
    assert.deepEqual([next.code, readdirSync(dirname(file)).sort()], [0, ['mcp.json', 'mcp.json.saihm-backup']], next.stderr);
  }
});

test('a copy that comes by the name after it was looked for is not written over either: the run starts over, and takes the next one', { timeout: 120_000, skip: process.platform === 'win32' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = cursorFile(h, { SAIHM_MASTER_SECRET_HEX: KEY });
  const text = readFileSync(file, 'utf8');
  const r = await lastStep(h, 'taken');
  assert.deepEqual([r.code, copiesOf(file)], [0, { [copyName(file, 1)]: 'theirs', [copyName(file, 2)]: text }], r.stderr);
  assert.ok(r.stdout.includes(`\n  An earlier copy stays beside it; keep it if it holds a key you have nowhere else: ${copyName(file, 1)}\n`), r.stdout);
});

test('an earlier copy that is to serve is looked at once more: removed meanwhile, the run starts over and makes one', { timeout: 120_000, skip: process.platform === 'win32' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = cursorFile(h, { SAIHM_MASTER_SECRET_HEX: KEY });
  const text = readFileSync(file, 'utf8');
  writeFileSync(copyName(file, 1), text);
  const r = await lastStep(h, 'removed');
  assert.deepEqual([r.code, copiesOf(file)], [0, { [copyName(file, 1)]: text }], r.stderr);
});

test('an app that begins to save in place into a file that was left empty is waited for: an empty file shows that by its time alone', { timeout: 120_000, skip: process.platform === 'win32' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = cursorFile(h, { SAIHM_MASTER_SECRET_HEX: KEY });
  writeFileSync(file, '');
  utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const r = await lastStep(h, 'saves');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: object }).mcpServers).sort(), ['saihm', 'theirs']);
});

test('a new entry has SAIHM ask before it erases, or not where the terminal says 0, and the command says which in one line', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  for (const [named, set, line] of [
    [{}, '1', asksIn('Cursor')],
    [{ SAIHM_ERASE_CONFIRM: '1' }, '1', asksIn('Cursor')],
    [{ SAIHM_ERASE_CONFIRM: '0' }, '0', `${ERASES} To be asked first, set SAIHM_ERASE_CONFIRM to 1 in this entry.`],
  ] as [Record<string, string>, string, string][]) {
    const file = cursorFile(h);
    const r = await cli(['add-client', 'cursor'], { ...env, ...named });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(eraseSetting(file), set);
    assert.deepEqual(r.stdout.split('\n').filter((l) => /erase/.test(l)), [line]);
  }
  // Codex CLI's file, created or by hand, is a new entry each time.
  const codex = { ...env, CODEX_HOME: join(h, 'codex') };
  for (const said of ['0', '1']) {
    rmSync(codex.CODEX_HOME, { recursive: true, force: true });
    const created = await cli(['add-client', 'codex'], { ...codex, SAIHM_ERASE_CONFIRM: said });
    assert.equal(entryEnv('codex', readFileSync(join(codex.CODEX_HOME, 'config.toml'), 'utf8')).SAIHM_ERASE_CONFIRM, said);
    const byHand = await cli(['add-client', 'codex'], { ...codex, SAIHM_ERASE_CONFIRM: said });
    assert.ok(byHand.stderr.includes(`SAIHM_ERASE_CONFIRM = "${said}"`), byHand.stderr);
    for (const out of [created.stdout, byHand.stderr]) assert.ok(out.includes(said === '1' ? asksIn('Codex CLI') : ERASES), out);
  }
});

test('an entry that is there keeps what it has: without the setting it stays without it, and the command that switches it on is named', { timeout: 300_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  const run = async (file: string, named: Record<string, string> = {}): Promise<[string | undefined, string[]]> => {
    const r = await cli(['add-client', 'cursor'], { ...env, ...named });
    assert.equal(r.code, 0, r.stderr);
    return [eraseSetting(file), r.stdout.split('\n').filter((l) => / erase/.test(l))];
  };
  const toSwitchOn = [`${ERASES} To be asked first, run: ${ASK_FIRST} cursor`];
  assert.deepEqual(await run(cursorFile(h, { SAIHM_ENDPOINT_URL: EP })), [undefined, toSwitchOn]);
  assert.deepEqual(await run(cursorFile(h, { SAIHM_ERASE_CONFIRM: '' })), ['', toSwitchOn]);
  // That command, and any run after it.
  const file = cursorFile(h, { SAIHM_ENDPOINT_URL: EP });
  assert.deepEqual(await run(file, { SAIHM_ERASE_CONFIRM: '1' }), ['1', [asksIn('Cursor')]]);
  assert.deepEqual(await run(file, { SAIHM_RECALL_CACHE: '0' }), ['1', []]);
  // Not set, or 0 already: 0 changes nothing for anybody, so nobody is asked.
  for (const was of [{}, { SAIHM_ERASE_CONFIRM: '0' }]) assert.deepEqual(await run(cursorFile(h, was), { SAIHM_ERASE_CONFIRM: '0' }), ['0', [`${ERASES} To be asked first, set SAIHM_ERASE_CONFIRM to 1 in this entry.`]]);
  assert.deepEqual(await run(cursorFile(h, { SAIHM_ERASE_CONFIRM: '0' })), ['0', []]);
});

test('whether the agent is told to save: 1 in a new entry, or as the terminal says; an entry that is there never gets it by itself, and one line says that there is such a setting', { timeout: 300_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  const about = (out: string): string[] => out.split('\n').filter((l) => / save as you go| about saving/.test(l));
  const run = async (file: string, named: Record<string, string> = {}): Promise<[string | undefined, string[]]> => {
    const r = await cli(['add-client', 'cursor'], { ...env, ...named });
    assert.equal(r.code, 0, r.stderr);
    return [entryOf(readFileSync(file, 'utf8')).env.SAIHM_AUTO_SAVE, about(r.stdout)];
  };
  const set = (SAIHM_AUTO_SAVE: string): Record<string, string> => ({ SAIHM_AUTO_SAVE });
  for (const [named, is, line] of [[{}, '1', SAVES], [set('1'), '1', SAVES], [set('ask'), 'ask', OFFERS], [set('0'), '0', SILENT]] as [Record<string, string>, string, string][])
    assert.deepEqual(await run(cursorFile(h), named), [is, [line]], `a new entry, ${JSON.stringify(named)}`);
  // Without the setting, or with one that counts as none: it stays so, whatever else is set.
  for (const [was, named] of [[{}, {}], [{}, { SAIHM_EVENTS: '1' }], [set(''), {}], [set('yes'), {}]] as Record<string, string>[][])
    assert.deepEqual(await run(cursorFile(h, was), named), [was!.SAIHM_AUTO_SAVE, [canSave('cursor')]], JSON.stringify([was, named]));
  // The command that the line names, one that sets something else after it, and every change by hand from the terminal.
  const file = cursorFile(h, {});
  assert.deepEqual(await run(file, set('1')), ['1', [SAVES]]);
  assert.deepEqual(await run(file, { SAIHM_EVENTS: '1' }), ['1', []]);
  assert.deepEqual(await run(file, set('ask')), ['ask', [OFFERS]]);
  assert.deepEqual(await run(file, set('0')), ['0', [SILENT]]);
  assert.deepEqual(await run(file), ['0', []]);
  const text = readFileSync(file, 'utf8');
  const no = await cli(['add-client', 'cursor'], { ...env, SAIHM_AUTO_SAVE: 'yes' });
  assert.deepEqual([no.code, no.stdout, readFileSync(file, 'utf8')], [1, '', text]);
  assert.match(no.stderr, /^saihm: nothing written - SAIHM_AUTO_SAVE takes 1, .*, ask, .*, or 0, .*\n$/);
  // A version from before 0.18.0 does not know the setting, and of a program on this computer it is not known.
  const [one, pinned] = ['@saihm/mcp-server-pro', '  This entry starts SAIHM 0.17.0, which does not know SAIHM_AUTO_SAVE. To have your agent save as you go, take @0.17.0 out of it'];
  for (const [args, was, named, line] of [
    [['-y', `${one}@0.17.0`], {}, {}, `${pinned} and set SAIHM_AUTO_SAVE to 1 in it.`],
    [['-y', `${one}@0.17.0`], {}, set('1'), `${pinned}.`],
    [['-y', `${one}@0.17.0`], set('ask'), {}, `${pinned}.`], // it reads as if the agent were told
    [['-y', `${one}@0.17.0`], set('0'), {}, undefined],
    [['-y', `${one}@0.18.0`], {}, set('1'), SAVES],
    [['-y', `${one}@<0.18.0`], {}, set('1'), SAVES.replace('Your', 'From version 0.18.0 on, your')],
    [['-y', `${one}@<0.18.0`], {}, set('ask'), OFFERS.replace('Your', 'From version 0.18.0 on, your')],
  ] as [string[], Record<string, string>, Record<string, string>, string | undefined][]) {
    const at = cursorFile(h, was);
    writeFileSync(at, JSON.stringify({ mcpServers: { saihm: { command: 'npx', args, env: was } } }));
    assert.deepEqual(await run(at, named), [named.SAIHM_AUTO_SAVE ?? was.SAIHM_AUTO_SAVE, line === undefined ? [] : [line]], JSON.stringify([args, was, named]));
  }
  // Codex CLI's file, created or by hand, is a new entry each time.
  const codex = { ...env, CODEX_HOME: join(h, 'codex') };
  for (const [named, is, line] of [[{}, '1', SAVES], [set('ask'), 'ask', OFFERS]] as [Record<string, string>, string, string][]) {
    rmSync(codex.CODEX_HOME, { recursive: true, force: true });
    const created = await cli(['add-client', 'codex'], { ...codex, ...named });
    assert.deepEqual([entryEnv('codex', readFileSync(join(codex.CODEX_HOME, 'config.toml'), 'utf8')).SAIHM_AUTO_SAVE, about(created.stdout)], [is, [line]]);
    const byHand = await cli(['add-client', 'codex'], { ...codex, ...named });
    assert.ok(byHand.stderr.includes(`SAIHM_AUTO_SAVE = "${is}"`), byHand.stderr);
    assert.deepEqual(about(byHand.stderr), [line]);
  }
});

test("Cline does not hand a server's instructions to its agent: the command says so, in every state of the setting, and promises no saving", { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = join(h, '.cline', 'data', 'settings', 'cline_mcp_settings.json');
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  for (const k of ['CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_MCP_SETTINGS_PATH']) delete env[k];
  const says = "  Cline does not pass SAIHM's instructions on to your agent yet, so it saves when you ask it to.";
  const later = ' Once it does, SAIHM_AUTO_SAVE counts there, too. To switch that off, set it to 0 in this entry.';
  for (const [named, line] of [[undefined, says + later], ['1', says + later], ['ask', says + later], ['0', says]] as const) {
    rmSync(join(h, '.cline'), { recursive: true, force: true });
    const r = await cli(['add-client', 'cline'], { ...env, ...(named === undefined ? {} : { SAIHM_AUTO_SAVE: named }) });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(entryOf(readFileSync(file, 'utf8')).env.SAIHM_AUTO_SAVE, named ?? '1');
    assert.deepEqual(r.stdout.split('\n').filter((l) => /\bsaves? (?:as|when)|about saving/.test(l)), [line], String(named));
  }
});

test("who has SAIHM in VS Code's own file keeps what it says of saving in the new entry, and none where it says nothing: a move is no new set-up", { timeout: 120_000, skip: process.platform !== 'linux' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  delete env.COPILOT_HOME;
  const [own, file] = [join(h, '.config', 'Code', 'User', 'mcp.json'), join(h, '.copilot', 'mcp-config.json')];
  mkdirSync(dirname(own), { recursive: true });
  for (const [args, was, named, is, line] of [
    [PACKAGE, undefined, undefined, undefined, canSave('vscode')], // as 0.17.0 wrote it
    [PACKAGE, 'yes', undefined, undefined, canSave('vscode')],
    [PACKAGE, '1', undefined, '1', SAVES],
    [PACKAGE, 'ask', undefined, 'ask', OFFERS],
    [PACKAGE, '0', undefined, '0', SILENT],
    [PACKAGE, undefined, '1', '1', SAVES],
    [['-y', '@saihm/mcp-server'], undefined, undefined, '1', SAVES], // another program's entry: this is a first set-up
  ] as [string[], string | undefined, string | undefined, string | undefined, string][]) {
    rmSync(dirname(file), { recursive: true, force: true });
    writeFileSync(own, JSON.stringify({ servers: { saihm: { type: 'stdio', command: 'npx', args, env: { SAIHM_ENDPOINT_URL: EP, SAIHM_AUTO_SAVE: was } } } }));
    const r = await cli(['add-client', 'vscode'], { ...env, ...(named === undefined ? {} : { SAIHM_AUTO_SAVE: named }) });
    const what = JSON.stringify([args, was, named]);
    assert.equal(r.code, 0, `${what}: ${r.stderr}`);
    assert.equal(entryOf(readFileSync(file, 'utf8')).env.SAIHM_AUTO_SAVE, is, what);
    assert.deepEqual(r.stdout.split('\n').filter((l) => / save as you go| about saving/.test(l)), [line], what);
  }
});

test('Gemini CLI and Cline cannot show a question yet: the command says that, in every state of the setting, and promises none', { timeout: 300_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  for (const k of ['CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_MCP_SETTINGS_PATH']) delete env[k];
  for (const [client, title, at] of [['gemini', 'Gemini CLI', ['.gemini', 'settings.json']], ['cline', 'Cline', ['.cline', 'data', 'settings', 'cline_mcp_settings.json']]] as const) {
    const file = join(h, ...at);
    const cannot = `  ${title} cannot show a question yet, so SAIHM erases a memory when your agent asks for it.`;
    const later = `${cannot} Once it can, SAIHM asks you first. To switch that off, set SAIHM_ERASE_CONFIRM to 0 in this entry.`;
    const run = async (named: Record<string, string> = {}): Promise<[string | undefined, string[]]> => {
      const r = await cli(['add-client', client], { ...env, ...named });
      assert.equal(r.code, 0, r.stderr);
      return [eraseSetting(file), r.stdout.split('\n').filter((l) => / erase/.test(l))];
    };
    assert.deepEqual(await run(), ['1', [later]], `${title}: a new entry`);
    assert.deepEqual(await run({ SAIHM_ERASE_CONFIRM: '0' }), ['1', [later]], 'nobody at a terminal: it stays on');
    assert.deepEqual(await run({ SAIHM_EVENTS: '1' }), ['1', [later]], 'another setting');
    writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: PACKAGE, env: {} } } }));
    assert.deepEqual(await run(), [undefined, [cannot]], 'an entry without the setting');
    assert.deepEqual(await run({ SAIHM_ERASE_CONFIRM: '0' }), ['0', [cannot]]);
  }
  const no = await cli(['add-client', 'gemini'], { ...env, SAIHM_ERASE_CONFIRM: 'off' });
  assert.deepEqual([no.code, no.stdout], [1, '']);
  assert.match(no.stderr, /^saihm: nothing written - SAIHM_ERASE_CONFIRM takes 1, .*, or 0, .*\n$/);
});

test('an entry that starts another version than the newest: from before 0.18.0, what that one does and how to be asked; of a program on this computer, from which version on', { timeout: 300_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  const one = '@saihm/mcp-server-pro';
  const older = (pin: string, too = ''): string => `  This entry starts SAIHM ${pin}, which erases a memory when your agent asks for it. To be asked first, take @${pin} out of it${too}.`;
  const program = '  From version 0.18.0 on, SAIHM asks you before it erases a memory, where Cursor can show a question. To switch that off, set SAIHM_ERASE_CONFIRM to 0 in this entry.';
  const [on, off] = [{ SAIHM_ERASE_CONFIRM: '1' }, { SAIHM_ERASE_CONFIRM: '0' }];
  for (const [command, args, was, named, line] of [
    ['npx', ['-y', `${one}@0.17.0`], {}, on, older('0.17.0')],
    ['npx', ['-y', `${one}@0.17.0`], {}, {}, older('0.17.0', ' and set SAIHM_ERASE_CONFIRM to 1 in it')],
    ['npx', ['-y', `${one}@0.17.0`], on, {}, older('0.17.0')], // it reads as if one were asked
    ['npx', ['-y', `${one}@0.17.0`], on, off, older('0.17.0')], // nobody at a terminal: 1 stays
    ['npx', ['-y', `${one}@0.17.0`], off, {}, undefined],
    ['cmd', ['/c', 'npx', '-y', `${one}@^0.16.2`], {}, on, older('^0.16.2')],
    ['npx', ['-y', `--package=${one}@0.9`, 'saihm-mcp-server-pro'], {}, on, older('0.9')],
    ...['0.18.0', '0.18', '0', 'latest', '>=0.17.0'].map((v) => ['npx', ['-y', `${one}@${v}`], {}, on, asksIn('Cursor')]),
    ...['<0.18.0', '<=0.17.0', '0.17.*', '0.16.0 || 0.17.0'].map((v) => ['npx', ['-y', `${one}@${v}`], {}, on, program]), // a range that this does not work out
    ['node', [`/opt/node_modules/${one}/dist/server.js`], {}, on, program],
    ['node', [`/opt/node_modules/${one}/dist/server.js`], on, off, program],
  ] as [string, string[], Record<string, string>, Record<string, string>, string | undefined][]) {
    const file = cursorFile(h, was);
    writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { command, args, env: was } } }));
    const r = await cli(['add-client', 'cursor'], { ...env, ...named });
    const says = `${args.join(' ')}, ${JSON.stringify(was)}, ${JSON.stringify(named)}`;
    assert.equal(r.code, 0, `${says}: ${r.stderr}`);
    assert.deepEqual(r.stdout.split('\n').filter((l) => / erase/.test(l)), line === undefined ? [] : [line], says);
    assert.deepEqual(entryOf(readFileSync(file, 'utf8')).args, args, 'what it starts stays');
  }
  // Gemini CLI shows no question, so its next version is no promise to an entry that pins this one.
  mkdirSync(join(h, '.gemini'));
  writeFileSync(join(h, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: ['-y', `${one}@0.17.0`], env: on } } }));
  const gemini = await cli(['add-client', 'gemini'], env);
  assert.deepEqual(gemini.stdout.split('\n').filter((l) => / erase/.test(l)), ['  Gemini CLI cannot show a question yet, so SAIHM erases a memory when your agent asks for it.']);
});

test('the question before an erase is switched off by a yes alone, looked for in the file as it is written', () => {
  const [env, off] = [{ SAIHM_ENDPOINT_URL: EP, ...ASKS }, { SAIHM_ERASE_CONFIRM: '0', SAIHM_EVENTS: '1' }];
  const at = (own: Record<string, string>): string => settingsWith({ command: 'npx', args: PACKAGE, env: own }).file;
  for (const [own, asked] of [[{ SAIHM_ERASE_CONFIRM: '1' }, true], [{ SAIHM_ERASE_CONFIRM: 'yes' }, true], [{ SAIHM_ERASE_CONFIRM: '0' }, false], [{ SAIHM_ERASE_CONFIRM: ' ' }, false], [{}, false]] as [Record<string, string>, boolean][]) {
    const file = at(own);
    const text = readFileSync(file, 'utf8');
    const first = writeClientEntry('cursor', env, file, off, undefined, 'ask');
    if (!asked) {
      assert.deepEqual([written(first, 'at once').asks, eraseSetting(file)], [false, '0'], JSON.stringify(own));
      continue;
    }
    assert.deepEqual([first, readFileSync(file, 'utf8'), readdirSync(dirname(file))], ['asks-now', text, ['mcp.json']], JSON.stringify(own));
    const kept = written(writeClientEntry('cursor', env, file, off, undefined, 'keep'), 'kept');
    assert.deepEqual([kept.asks, kept.stillAsks, eraseSetting(file), entryOf(readFileSync(file, 'utf8')).env.SAIHM_EVENTS], [true, true, own.SAIHM_ERASE_CONFIRM, '1']);
    const allowed = written(writeClientEntry('cursor', env, file, off, undefined, 'allow'), 'allowed');
    assert.deepEqual([allowed.asks, allowed.stillAsks, eraseSetting(file)], [false, false, '0']);
  }
  // A new entry that takes over from an old one, which asks (`env` says so), is asked about as well.
  const none = join(mkdtempSync(join(root, 'none-')), 'app', 'mcp.json');
  assert.equal(writeClientEntry('copilot', env, none, off, undefined, 'ask'), 'asks-now');
  assert.equal(existsSync(dirname(none)), false, 'no folder is made before the answer');
  assert.equal(written(writeClientEntry('copilot', env, none, off, undefined, 'keep'), 'kept').asks, true);
});

test('what stands in the way of a settings file is said with what to do', { timeout: 120_000, skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  const file = cursorFile(h, {});
  const ends = async (what: string, end: string, more: Record<string, string> = {}): Promise<void> => {
    const r = await cli(['add-client', 'cursor'], { ...env, ...more });
    assert.deepEqual([r.code, r.stdout], [1, ''], what);
    assert.ok(r.stderr.startsWith('saihm: nothing written - ') && r.stderr.endsWith(end), `${what}: ${r.stderr}`);
  };
  writeFileSync(file, '{ "mcpServers": [] }');
  await ends('a list of servers', '(it is not a JSON object, or its mcpServers is not one), so it is left as it is. Add the block from the README by hand.\n');
  writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: PACKAGE, envFile: '.env' } } }));
  await ends('an env file', `the saihm entry of Cursor takes settings from its command or an env file, or starts SAIHM in a container or on another system, so the ones add-client writes may not count there. Set SAIHM_MASTER_SECRET_FILE, SAIHM_HOME by hand, where its other SAIHM settings are: ${file}\n`);
  writeFileSync(file, '{ "theme": "kept" }');
  const busy = join(h, 'busy.mjs');
  writeFileSync(busy, "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nfs.renameSync = () => { throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' }); };\nsyncBuiltinESMExports();\n");
  const open = '\n  Another program has it open, or it is mounted there by itself, as into a container. Change that, then run add-client again.\n';
  await ends('a file that cannot be replaced', open, { NODE_OPTIONS: `--import=${pathToFileURL(busy)}` });
  chmodSync(dirname(file), 0o500);
  try {
    await ends('a folder that is read-only', '\n  This account may not read or write it there, or another program has it open. Change that, then run add-client again.\n');
    chmodSync(dirname(file), 0o700);
    writeFileSync(`${file}.saihm-lock`, '1 1 old');
    utimesSync(`${file}.saihm-lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    chmodSync(dirname(file), 0o500);
    await ends('a lock that nobody can remove', '\n  Another run may be writing it. Run add-client again in a moment; if it stays so, remove the file beside it that ends in .saihm-lock.\n');
  } finally {
    chmodSync(dirname(file), 0o700);
  }
  rmSync(`${file}.saihm-lock`);
  // The app writes its file each time this has its own text ready.
  const meanwhile = join(h, 'meanwhile.mjs');
  writeFileSync(meanwhile, `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst sync = fs.fsyncSync;\nlet n = 0;\nfs.fsyncSync = (fd) => (sync(fd), fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ n: ++n })));\nsyncBuiltinESMExports();\n`);
  writeFileSync(file, '{}');
  const full = join(h, 'full.mjs');
  writeFileSync(full, `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nfs.fsyncSync = () => { throw Object.assign(new Error('ENOSPC: no space left on device, fsync'), { code: 'ENOSPC' }); };\nsyncBuiltinESMExports();\n`);
  await ends('a full disk', '\n  The disk is full. Make room, then run add-client again.\n', { NODE_OPTIONS: `--import=${pathToFileURL(full)}` });
  assert.deepEqual(readdirSync(dirname(file)), ['mcp.json']);
  await ends('an app that writes it, too', 'Cursor is writing its settings file, too. Close Cursor, or wait a moment, then run add-client again.\n', { NODE_OPTIONS: `--import=${pathToFileURL(meanwhile)}` });
  assert.deepEqual([Object.keys(JSON.parse(readFileSync(file, 'utf8'))), readdirSync(dirname(file))], [['n'], ['mcp.json']]);
  rmSync(file);
  mkdirSync(file);
  await ends('a folder by that name', '\n  A folder has that name. Move it away, then run add-client again.\n');
  // With no home folder, every path would count from the folder this runs in.
  const here = mkdtempSync(join(root, 'cwd-'));
  const homeless = spawnSync(TSX, [SERVER, 'add-client', 'claude'], { cwd: here, env: { ...env, HOME: '' }, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual([homeless.status, homeless.stderr, readdirSync(here)], [1, 'saihm: nothing written - this terminal names no home folder: its HOME is empty. Set it, then run add-client again.\n', []]);
});

test('from a terminal: the file that Claude Code or Gemini CLI reads, where it was moved; an entry of its own home folder; the address from before; a key that comes through a pipe', { timeout: 300_000, skip: process.platform === 'win32' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const [claude, gemini] = [join(h, 'claude-work'), join(h, 'gemini-work')];
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, CLAUDE_CONFIG_DIR: claude, GEMINI_CLI_HOME: gemini });
  for (const [client, file] of [['claude', join(claude, '.claude.json')], ['gemini', join(gemini, '.gemini', 'settings.json')]] as const) {
    const r = await cli(['add-client', client], env);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(entryOf(readFileSync(file, 'utf8')).env.SAIHM_MASTER_SECRET_FILE, KEY_FILE);
  }
  assert.deepEqual([existsSync(join(h, '.claude.json')), existsSync(join(h, '.gemini'))], [false, false]);
  // The command to copy names what was set for this one alone.
  const lacking = JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: PACKAGE, env: {} } } });
  const [folder, place] = [join(h, 'copilot-work'), { claude: 'CLAUDE_CONFIG_DIR', copilot: 'COPILOT_HOME', vscode: 'COPILOT_HOME' }];
  mkdirSync(folder);
  for (const [client, file] of [['claude', join(claude, '.claude.json')], ['copilot', join(folder, 'mcp-config.json')], ['vscode', join(folder, 'mcp-config.json')]] as const) {
    writeFileSync(file, lacking);
    const r = await cli(['add-client', client], { ...env, COPILOT_HOME: folder });
    assert.ok(r.stdout.includes(`\n${ERASES} To be asked first, run, with ${place[client]} as it is set here: ${ASK_FIRST} ${client}\n`), r.stdout + r.stderr);
  }
  const bare = { ...homeEnv(h, { SAIHM_EVENTS: '1' }), SAIHM_HOME: '' };
  delete bare.COPILOT_HOME;
  // Without the variable, the older file of Claude Code is in its own folder.
  mkdirSync(join(h, '.claude'));
  writeFileSync(join(h, '.claude', '.config.json'), JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: PACKAGE, env: { SAIHM_MASTER_SECRET_FILE: KEY_FILE } } } }));
  const old = await cli(['add-client', 'claude'], bare);
  assert.ok(old.stdout.startsWith(`SAIHM updated in Claude Code: ${join(h, '.claude', '.config.json')}\n`), old.stdout + old.stderr);
  // An entry that is changed by hand, with nothing named to change.
  writeFileSync(cursorFile(h), JSON.stringify({ mcpServers: { saihm: { command: 'docker', args: ['run', '-e', 'SAIHM_MASTER_SECRET_FILE=/run/key', 'mine'] } } }));
  const byHand = await cli(['add-client', 'cursor'], { ...bare, SAIHM_EVENTS: '', SAIHM_MASTER_SECRET_FILE: '', HOME: h, ...(mkdirSync(join(h, '.saihm')), writeFileSync(join(h, '.saihm', 'free-identity.key'), KEY, { mode: 0o600 }), {}) });
  assert.ok(byHand.stderr.endsWith(` may not count there. To change it, do so by hand: ${join(h, '.cursor', 'mcp.json')}\n`), byHand.stderr);
  rmSync(join(h, '.saihm'), { recursive: true });
  // The app gives the server another home folder: whose key is there is not known here.
  cursorFile(h, { HOME: '/elsewhere' });
  mkdirSync(join(h, '.saihm'));
  writeFileSync(join(h, '.saihm', 'free-identity.key'), KEY, { mode: 0o600 });
  const other = await cli(['add-client', 'cursor'], bare);
  assert.ok(other.stdout.includes('\n  Which SAIHM key it uses depends on its other settings, such as a home folder of its own.\n'), other.stdout + other.stderr);
  assert.doesNotMatch(other.stdout, /Do not join|this terminal's/);
  rmSync(join(h, '.saihm'), { recursive: true });
  // The address from before 0.18.0, from a terminal that finds no key: the present one takes its place, and is named.
  const file = cursorFile(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, SAIHM_ENDPOINT_URL: 'https://saihm.coti.global/mcp' });
  const moved = await cli(['add-client', 'cursor'], bare);
  assert.equal(entryOf(readFileSync(file, 'utf8')).env.SAIHM_ENDPOINT_URL, EP, moved.stderr);
  assert.match(moved.stdout, /\n {2}Set in its saihm entry: SAIHM_EVENTS, SAIHM_ENDPOINT_URL\. Its other settings stay\.\n/);
  // A pipe gives a key to the server alone, once: it is left to it.
  const pipe = join(h, 'key-pipe');
  spawnSync('mkfifo', [pipe]);
  cursorFile(h, { SAIHM_MASTER_SECRET_FILE: pipe });
  const piped = spawnSync(TSX, [SERVER, 'add-client', 'cursor'], { cwd: ROOT, env: bare, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' });
  spawnSync('bash', ['-c', 'exec 3<>"$0"', pipe]); // one that waits at the pipe all the same is let go
  assert.equal(piped.status, 0, piped.stderr);
  assert.match(piped.stdout, /\n {2}It keeps the SAIHM key it names itself\.\n/);
});

test("who has SAIHM in VS Code's own file keeps the state of the question in the new entry: without the setting there, without it here, and the command that switches it on is named", { timeout: 300_000, skip: process.platform !== 'linux' }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE });
  delete env.COPILOT_HOME;
  const [own, file] = [join(h, '.config', 'Code', 'User', 'mcp.json'), join(h, '.copilot', 'mcp-config.json')];
  mkdirSync(dirname(own), { recursive: true });
  const other = { command: 'npx', args: ['-y', '@saihm/mcp-server'] };
  const saihm = (settings: Record<string, string>): object => ({ type: 'stdio', command: 'npx', args: PACKAGE, env: { SAIHM_ENDPOINT_URL: EP, ...settings } });
  const toSwitchOn = (client: string): string => `${ERASES} To be asked first, run: ${ASK_FIRST} ${client}`;
  const off = `${ERASES} To be asked first, set SAIHM_ERASE_CONFIRM to 1 in this entry.`;
  for (const [client, before, named, set, line] of [
    ['vscode', saihm({}), {}, undefined, toSwitchOn('vscode')], // as 0.17.0 wrote it
    ['copilot', saihm({}), {}, undefined, toSwitchOn('copilot')],
    ['vscode', saihm({ SAIHM_ERASE_CONFIRM: '0' }), {}, '0', off],
    ['vscode', saihm({ SAIHM_ERASE_CONFIRM: '1' }), {}, '1', asksIn('VS Code')],
    ['vscode', saihm({}), { SAIHM_ERASE_CONFIRM: '1' }, '1', asksIn('VS Code')],
    ['vscode', saihm({}), { SAIHM_ERASE_CONFIRM: '0' }, '0', off],
    ['vscode', saihm({ SAIHM_ERASE_CONFIRM: '1' }), { SAIHM_ERASE_CONFIRM: '0' }, '1', STILL], // nobody at a terminal
    ['vscode', other, {}, '1', asksIn('VS Code')], // another program's entry: this is a first set-up
  ] as [string, object, Record<string, string>, string | undefined, string][]) {
    rmSync(dirname(file), { recursive: true, force: true });
    writeFileSync(own, JSON.stringify({ servers: { saihm: before } }));
    const what = `${client}, ${JSON.stringify(before)}, ${JSON.stringify(named)}`;
    const r = await cli(['add-client', client], { ...env, ...named });
    assert.equal(r.code, 0, `${what}: ${r.stderr}`);
    assert.equal(eraseSetting(file), set, what);
    assert.deepEqual(r.stdout.split('\n').filter((l) => / erase/.test(l)), [line], what);
  }
  // Another program's entry in GitHub Copilot's file says nothing of this person's SAIHM: the one in VS Code's own file does.
  writeFileSync(own, JSON.stringify({ servers: { saihm: saihm({}) } }));
  writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { ...other, env: { SAIHM_ERASE_CONFIRM: '1' } } } }));
  const r = await cli(['add-client', 'vscode'], env);
  assert.equal(eraseSetting(file), undefined, r.stdout);
  assert.ok(r.stdout.includes(`${toSwitchOn('vscode')}\n`), r.stdout);
});

const QUESTION = 'Let SAIHM erase memories without asking you first? [y/N]';
const STILL = '  SAIHM still asks you before it erases a memory. To switch that off yourself, set SAIHM_ERASE_CONFIRM to 0 in this entry.';

test('with nobody at a terminal the question stays switched on, and everything else is done', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, SAIHM_ERASE_CONFIRM: '0', SAIHM_RECALL_CACHE: '0' });
  for (const input of ['y\n', '']) {
    const file = cursorFile(h, { SAIHM_ERASE_CONFIRM: '1' });
    const r = spawnSync(TSX, [SERVER, 'add-client', 'cursor'], { cwd: ROOT, env, input, encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual([r.status, r.stderr], [0, ''], 'done at once, with no question');
    assert.deepEqual([eraseSetting(file), entryOf(readFileSync(file, 'utf8')).env.SAIHM_RECALL_CACHE], ['1', '0']);
    assert.match(r.stdout, /\n {2}Set in its saihm entry: SAIHM_MASTER_SECRET_FILE, SAIHM_HOME, SAIHM_RECALL_CACHE, SAIHM_ENDPOINT_URL\./, 'those named, then the address it lacked');
    assert.deepEqual(r.stdout.split('\n').filter((l) => / erase/.test(l)), [STILL]);
  }
});

test("what a join set for this computer counts here, too: a new entry says the same, an entry without the settings is spoken of as it runs, and its question is not switched off with nobody at the terminal", { timeout: 300_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  mkdirSync(join(h, '.saihm'));
  writeFileSync(join(h, '.saihm', 'free-identity.key'), KEY, { mode: 0o600 });
  const joined = (SAIHM_AUTO_SAVE: string, SAIHM_ERASE_CONFIRM: string): void =>
    writeFileSync(join(h, '.saihm', 'join-settings.json'), JSON.stringify({ kind: 'saihm-join-settings', SAIHM_AUTO_SAVE, SAIHM_ERASE_CONFIRM }));
  const run = (was: Record<string, string> | undefined, named: Record<string, string> = {}): unknown[] => {
    const file = cursorFile(h, was);
    const { SAIHM_HOME: _, ...env } = homeEnv(h, named); // the folder in the home, unnamed: a key folder named in the terminal takes the place of an entry's own key
    const r = spawnSync(TSX, [SERVER, 'add-client', 'cursor'], { cwd: ROOT, env, input: '', encoding: 'utf8', timeout: 120_000 });
    assert.deepEqual([r.status, r.stderr], [0, ''], JSON.stringify([was, named]));
    const has = entryOf(readFileSync(file, 'utf8')).env;
    return [has.SAIHM_AUTO_SAVE, has.SAIHM_ERASE_CONFIRM, r.stdout.split('\n').filter((l) => / save as you go| about saving| erase/.test(l))];
  };
  const eraseNoMore = `${ERASES} To be asked first, set SAIHM_ERASE_CONFIRM to 1 in this entry.`;
  assert.deepEqual(run(undefined), ['1', '1', [asksIn('Cursor'), SAVES]], 'a key that no join of this version made');
  assert.ok(!existsSync(join(h, '.saihm', 'join-settings.json')), 'add-client writes no such file');
  joined('ask', '0');
  assert.deepEqual(run(undefined), ['ask', '0', [eraseNoMore, OFFERS]], 'a new entry');
  assert.deepEqual(run(undefined, { SAIHM_AUTO_SAVE: '1', SAIHM_ERASE_CONFIRM: '1' }), ['1', '1', [asksIn('Cursor'), SAVES]], 'the terminal counts first');
  joined('1', '1');
  // An entry of a short command, that names neither: as it is, SAIHM asks there and its agent saves, so nothing is to be switched on.
  assert.deepEqual(run({}), [undefined, undefined, []]);
  assert.deepEqual(run({}, { SAIHM_ERASE_CONFIRM: '0' }), [undefined, undefined, [STILL]], 'nobody answered: the question stays');
  assert.deepEqual(run({}, { SAIHM_AUTO_SAVE: '0' }), ['0', undefined, [SILENT]]);
  // Another key named for that entry: the question does not go by the way, with nobody asked. A word that nobody knows is no yes.
  for (const was of [{}, { SAIHM_ERASE_CONFIRM: '' }]) assert.deepEqual(run(was, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }), [undefined, '1', [asksIn('Cursor'), canSave('cursor')]], JSON.stringify(was));
  joined('1', '0');
  assert.deepEqual(run({}, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }), [undefined, undefined, [`${ERASES} To be asked first, run: ${ASK_FIRST} cursor`, canSave('cursor')]], 'their own 0 switches nothing on');
  joined('off', '1');
  assert.deepEqual(run(undefined), ['0', '1', [asksIn('Cursor'), SILENT]]);
  joined('1', '1');
  // A key from elsewhere: no join set anything for it.
  for (const own of [{ SAIHM_MASTER_SECRET_FILE: KEY_FILE }, { SAIHM_MASTER_SECRET_HEX: KEY }]) assert.deepEqual(run(own), [undefined, undefined, [`${ERASES} To be asked first, run: ${ASK_FIRST} cursor`, canSave('cursor')]], Object.keys(own)[0]);
});

test('whoever reads the output may stop reading it: the entry is written, and nothing breaks', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const file = cursorFile(h);
  const p = spawn(TSX, [SERVER, 'add-client', 'cursor'], { cwd: ROOT, env: homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }), stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.destroy();
  let err = '';
  p.stderr.on('data', (d) => (err += d));
  const [code] = (await once(p, 'close')) as [number];
  assert.deepEqual([code, err, eraseSetting(file)], [0, '', '1']);
});

const TERMINAL = process.platform === 'linux' && /util-linux/.test(spawnSync('script', ['--version'], { encoding: 'utf8' }).stdout ?? '');
test('a person at the terminal switches it off with a yes, and with nothing else', { timeout: 120_000, skip: !TERMINAL }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const env = homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, SAIHM_ERASE_CONFIRM: '0', SAIHM_RECALL_CACHE: '0' });
  // With its words sent elsewhere, the question would not be seen: it is not asked, and the setting stays.
  const [unseen, words] = [cursorFile(h, { SAIHM_ERASE_CONFIRM: '1' }), join(h, 'words')];
  const quiet = spawnSync('script', ['-qec', `${[TSX, SERVER, 'add-client', 'cursor'].map((w) => `'${w}'`).join(' ')} 2>'${words}'`, '/dev/null'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual([quiet.status, readFileSync(words, 'utf8'), eraseSetting(unseen)], [0, '', '1'], quiet.stdout);
  // A Ctrl-C or a Ctrl-D there is neither: nothing at all is written.
  for (const [typed, set] of [['y\n', '0'], ['Yes\n', '0'], ['\n', '1'], ['n\n', '1'], ['0\n', '1'], ['\u0003', undefined], ['\u0004', undefined]] as const) {
    const file = cursorFile(h, { SAIHM_ERASE_CONFIRM: '1' });
    const before = readFileSync(file, 'utf8');
    rmSync(`${file}.saihm-backup`, { force: true });
    const p = spawn('script', ['-qec', [TSX, SERVER, 'add-client', 'cursor'].map((w) => `'${w}'`).join(' '), '/dev/null'], { cwd: ROOT, env });
    let out = '';
    let answered = false;
    p.stdout.on('data', (d) => {
      out += d;
      if (answered || !out.includes(QUESTION)) return;
      answered = true;
      p.stdin.write(typed);
    });
    const [code] = (await once(p, 'close')) as [number];
    if (set === undefined) {
      assert.ok(code !== 0 && answered, `${JSON.stringify(typed)}: ${code} ${out}`);
      assert.ok(out.replace(/\r|\u001b\[[\d;]*[A-Za-z]/g, '').endsWith(`${QUESTION} \nsaihm: nothing written - stopped at the question. Run add-client again to go on.\n`), JSON.stringify(out));
      assert.deepEqual([readFileSync(file, 'utf8'), readdirSync(dirname(file))], [before, ['mcp.json']]);
      continue;
    }
    assert.deepEqual([code, answered, eraseSetting(file), entryOf(readFileSync(file, 'utf8')).env.SAIHM_RECALL_CACHE], [0, true, set, '0'], `${JSON.stringify(typed)}: ${out}`);
    assert.ok(out.includes(set === '0' ? `${ERASES} To be asked first, set SAIHM_ERASE_CONFIRM to 1 in this entry.` : STILL), out);
  }
});

test('an older settings file of Claude Code with nothing in it, or a folder by its name, is passed by, as that app does', () => {
  const at = mkdtempSync(join(root, 'older-'));
  const older = join(at, '.config.json');
  writeFileSync(older, '');
  assert.equal(clientConfigPath('claude', { CLAUDE_CONFIG_DIR: at }), join(at, '.claude.json'));
  rmSync(older);
  mkdirSync(older);
  assert.equal(clientConfigPath('claude', { CLAUDE_CONFIG_DIR: at }), join(at, '.claude.json'));
});

test('the wait for a settings file that nobody finishes has an end, also where its time lies ahead', () => {
  const h = mkdtempSync(join(root, 'h-'));
  const [file, ahead] = [cursorFile(h), new Date(Date.now() + 86_400_000)];
  writeFileSync(file, '{ "mcpServers": { "other": ');
  utimesSync(file, ahead, ahead);
  const r = spawnSync(TSX, [SERVER, 'add-client', 'cursor'], { cwd: ROOT, env: homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE }), encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
  assert.deepEqual([r.status, /it is not a JSON object/.test(r.stderr)], [1, true], r.stderr);
});

test('a settings file whose owner and rights this account cannot keep, as on some network shares, is written all the same', async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const [file, no] = [cursorFile(h), join(h, 'no.mjs')];
  writeFileSync(file, '{ "theme": "kept" }');
  writeFileSync(no, "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nfor (const f of ['fchownSync', 'fchmodSync']) fs[f] = () => { throw Object.assign(new Error(`EPERM: operation not permitted, ${f}`), { code: 'EPERM' }); };\nsyncBuiltinESMExports();\n");
  const r = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, NODE_OPTIONS: `--import=${pathToFileURL(no)}` }));
  const text = readFileSync(file, 'utf8');
  assert.deepEqual([r.code, JSON.parse(text).theme, JSON.parse(text).mcpServers?.saihm.env.SAIHM_MASTER_SECRET_FILE], [0, 'kept', KEY_FILE], r.stderr);
});

test('where a share keeps the new file closed to this account, nothing is written, and the settings stay as they were', async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const [file, no] = [cursorFile(h), join(h, 'no.mjs')];
  writeFileSync(file, '{ "theme": "kept" }');
  writeFileSync(no, "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst look = fs.accessSync;\nconst no = (code, what) => { throw Object.assign(new Error(`${code}: ${what}`), { code }); };\nfs.fchmodSync = () => no('EPERM', 'operation not permitted, fchmod');\nfs.accessSync = (at, ...how) => (String(at).includes('.saihm-tmp.') ? no('EACCES', 'permission denied, access') : look(at, ...how));\nsyncBuiltinESMExports();\n");
  const r = await cli(['add-client', 'cursor'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, NODE_OPTIONS: `--import=${pathToFileURL(no)}` }));
  assert.deepEqual([r.code, r.stderr.startsWith('saihm: nothing written - EACCES: permission denied'), readFileSync(file, 'utf8'), readdirSync(dirname(file))], [1, true, '{ "theme": "kept" }', ['mcp.json']], r.stderr);
});

test('a settings file with one very long text in it is read like any other', () => {
  const { file } = settingsWith({ command: 'npx', args: PACKAGE });
  const long = 'x'.repeat(10_000_000);
  writeFileSync(file, JSON.stringify({ long, mcpServers: {} }));
  written(writeClientEntry('cursor', { SAIHM_MASTER_SECRET_FILE: KEY_FILE }, file), 'long');
  assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { long: string }).long, long);
});
