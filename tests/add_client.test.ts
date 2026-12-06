/**
 * `add-client` (0.16.0, P64): another AI client on this computer gets SAIHM with the running identity's own settings.
 * Per client: two runs leave one entry, the other entries kept, and a backup. The settings: nothing for the default key
 * with self-join on; a key file by its full path (the new client then has the same agent ID); SAIHM_TIER and
 * SAIHM_PAYMENT_METHOD for a stablecoin plan only; SAIHM_SELF_JOIN=0 with a tier and the key path; SAIHM_ENDPOINT_URL
 * always; the opt-outs SAIHM_RECALL_CACHE, SAIHM_SESSION_CACHE and SAIHM_ERASURE_FEED when set to 0, and nothing else.
 * Never key material: a token or an inline secret is refused and nothing is written, and so is a path setting with the
 * shape of a key, named and never shown, or a key file that cannot be read. An endpoint with a user name or password is
 * refused. A new file is 600 in a folder of 700, a file already there keeps its mode, and a linked file is changed
 * where the link points; a link to nothing is refused, plainly. Codex CLI's config.toml is only ever created: one that
 * is there, whatever it holds, is left byte for byte, and the command prints Codex CLI's own command and the table,
 * with the same settings, exactly as they run (or names the settings when a value is not shown). An unknown client is
 * refused. The output names the restart, "Recall my SAIHM memories", and warns against a second join.
 * Runner: npx tsx --test tests/add_client.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ADD_CLIENT_NAMES, addClientSettings, codexByHand, withSaihmEntry, writeClientEntry, type AddClientName, type AddClientWrite } from '../src/add-client.js';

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
  const root = JSON.parse(text) as Record<string, Record<string, { env: Record<string, string> }>>;
  return root[client === 'vscode' ? 'servers' : 'mcpServers']!.saihm!.env;
}

/** What a write that went through did; fails the test when it refused. */
function written(r: ReturnType<typeof writeClientEntry>, what: string): AddClientWrite {
  if (typeof r === 'string') assert.fail(`${what}: refused (${r}), not written`);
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
        : JSON.stringify({ theme: 'dark', [client === 'vscode' ? 'servers' : 'mcpServers']: { other: { command: 'other' } } });
    writeFileSync(file, other);
    const env = { SAIHM_ENDPOINT_URL: EP };
    const first = written(writeClientEntry(client, env, file), client);
    const after1 = readFileSync(file, 'utf8');
    const second = written(writeClientEntry(client, env, file), client);
    const after2 = readFileSync(file, 'utf8');
    assert.equal(after2, after1, `${client}: the second run changes nothing`);
    assert.equal(first.backup, `${file}.saihm-backup`);
    assert.equal(readFileSync(second.backup!, 'utf8'), after1, `${client}: the backup is the file as the run found it`);
    const entries = (after2.match(/"saihm": \{/g) ?? []).length;
    assert.equal(entries, 1, `${client}: one entry`);
    assert.ok(after2.includes('other'), `${client}: the other entry is kept`);
    assert.deepEqual(entryEnv(client, after2), env);
    if (client === 'claude' || client === 'vscode') assert.match(after2, /"type": "stdio"/);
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
});

const facts = (env: Record<string, string>, selfJoin = true, defaultKeyExists = true) =>
  addClientSettings({ env, selfJoin, defaultKeyPath: '/h/.saihm/free-identity.key', defaultKeyExists, defaultEndpoint: EP });

test('the settings, as the running identity has them', () => {
  assert.deepEqual(facts({}), { env: { SAIHM_ENDPOINT_URL: EP } }, '(1) default key, self-join on: no key setting');
  assert.deepEqual(facts({ SAIHM_MASTER_SECRET_FILE: KEY_FILE }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: KEY_FILE } }, '(2) the key file by its full path');
  assert.deepEqual(facts({ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stablecoin' }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stablecoin' } }, '(3) stablecoin');
  assert.deepEqual(facts({ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }), { env: { SAIHM_ENDPOINT_URL: EP } }, 'a card plan is found at sign-in');
  assert.deepEqual(facts({}, false), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: '/h/.saihm/free-identity.key', SAIHM_SELF_JOIN: '0', SAIHM_TIER: 'FREE' } }, '(4) self-join off');
  assert.deepEqual(facts({ SAIHM_HOME: '/h/elsewhere' }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_HOME: '/h/elsewhere' } });
  assert.deepEqual(facts({ SAIHM_ENDPOINT_URL: 'https://example.test/mcp' }), { env: { SAIHM_ENDPOINT_URL: 'https://example.test/mcp' } });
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
  assert.deepEqual(facts({ SAIHM_MASTER_SECRET_FILE: locked }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: locked } }, 'positive control: readable again, it is carried');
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
  assert.deepEqual(facts(off), { env: { SAIHM_ENDPOINT_URL: EP, ...off } }, 'self-join on');
  assert.deepEqual(
    facts(off, false),
    { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_MASTER_SECRET_FILE: '/h/.saihm/free-identity.key', SAIHM_SELF_JOIN: '0', SAIHM_TIER: 'FREE', ...off } },
    'self-join off',
  );
  assert.deepEqual(facts({ SAIHM_RECALL_CACHE: '0' }), { env: { SAIHM_ENDPOINT_URL: EP, SAIHM_RECALL_CACHE: '0' } }, 'each on its own');
  // Only the value the server reads as off ('0' exactly), and nothing else the first client sets.
  const others = { SAIHM_RECALL_CACHE: '1', SAIHM_SESSION_CACHE: ' 0', SAIHM_ERASURE_FEED: '', SAIHM_EPHEMERAL_HOME: '0', SAIHM_RECALL_CACHE_PATH: '/h/copy.json', SAIHM_EVENTS: '1' };
  assert.deepEqual(facts(others), { env: { SAIHM_ENDPOINT_URL: EP } });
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
  const wrote = writeClientEntry('cursor', { SAIHM_ENDPOINT_URL: EP }, link);
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link is still a link');
  assert.deepEqual(wrote, { file: target, backup: `${target}.saihm-backup` });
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
    assert.deepEqual(writeClientEntry('codex', env, file), { file, backup: undefined }, 'a new file is created');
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
  for (const k of Object.keys(e)) if (k.startsWith('SAIHM_') && k !== 'SAIHM_HOME') delete e[k];
  return { ...e, ...extra };
};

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
  assert.match(r.stdout, /Do not join again in it/);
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
  assert.match(unkept.stderr, /the Cursor settings file is not one add-client can keep \(it is not a JSON object\), so it is left as it is/);
  assert.equal(readFileSync(file, 'utf8'), '{ "mcpServers": { // mine\n } }');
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
  assert.match(r.stdout, /with these settings: SAIHM_ENDPOINT_URL, SAIHM_MASTER_SECRET_FILE, SAIHM_HOME, SAIHM_RECALL_CACHE, SAIHM_SESSION_CACHE\./);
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
  assert.equal(lines[1], "  To add SAIHM to it: if it has a saihm entry already, remove it first with `codex mcp remove saihm`. Then paste");
  const at = lines.indexOf('  this table at the end of the file; it gives the server a minute to start:');
  assert.ok(at > 0, refused.stderr);
  assert.equal(lines.slice(at + 1, at + 6).map((l) => l.replace(/^ {4}/, '')).join('\n') + '\n', created);
  assert.ok(!refused.stderr.includes('codex mcp add'), 'no second route');
  assert.match(refused.stderr, /Then restart Codex CLI and say "Recall my SAIHM memories"\. Do not join again in it\./);
  assert.ok(!refused.stderr.includes(KEY.slice(0, 16)), 'no key bytes');
});

test('a Codex file that is there, with a setting the command would not show whole or at all: the settings are named, never a value', { timeout: 120_000 }, async () => {
  const h = mkdtempSync(join(root, 'h-'));
  const codexHome = join(h, 'codex');
  const file = join(codexHome, 'config.toml');
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(file, '');
  for (const extra of [
    { SAIHM_HOME: join(h, 'keys [work]') }, // a character the path fence turns to `?`
    { SAIHM_SELF_JOIN: '0', SAIHM_TIER: PASS }, // a value with the shape of a passphrase
  ]) {
    const r = await cli(['add-client', 'codex'], homeEnv(h, { SAIHM_MASTER_SECRET_FILE: KEY_FILE, CODEX_HOME: codexHome, ...extra }));
    assert.equal(r.code, 1, r.stderr);
    assert.match(
      r.stderr,
      /remove it first with `codex mcp remove saihm`\. Then paste\n {2}the README's table at the end of the file, with these settings as your first client has them\n {2}\(one holds a value add-client does not show\): SAIHM_ENDPOINT_URL, SAIHM_MASTER_SECRET_FILE, SAIHM_HOME/,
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
