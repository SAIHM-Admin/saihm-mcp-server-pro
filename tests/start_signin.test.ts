/**
 * How a sign-in in the browser comes back to `start` (src/start-signin.ts, 0.19.0): who can reach the listener, what it takes and
 * from whom, when it ends, what its page does, and which program opens the link. A request that is refused never ends the wait.
 * Runner: npx tsx --test tests/start_signin.test.ts
 */
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { browserHere, browserSignIn, fetchForApps, openLink, openerOf, type Fetched, type SignInBack } from '../src/start-signin.js';
import { askListener, partsOf, signInAt, tokenFor } from './start_stand_in.js';

const NONCE = '5a'.repeat(32);
const root = mkdtempSync(join(tmpdir(), 'saihm-start-signin-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** Every wait that a test began: none of them outlives it, whatever came of it. */
const waits: AbortController[] = [];
afterEach(() => waits.splice(0).forEach((w) => w.abort()));
/** A wait for a sign-in with Google: its link, once it listens, and what came back. */
async function waiting({ waitMs, stop = new AbortController() }: { waitMs?: number; stop?: AbortController } = {}): Promise<{ link: string; port: string; state: string; back: Promise<SignInBack>; stop: AbortController }> {
  waits.push(stop);
  let back!: Promise<SignInBack>;
  const link = await new Promise<string>((ready) => {
    back = browserSignIn({ site: 'https://saihm.net', nonce: NONCE, provider: 'google', ready, stop: stop.signal, waitMs });
  });
  return { link, ...partsOf(link), back, stop };
}
const own = (port: string): Record<string, string> => ({ origin: `http://127.0.0.1:${port}` });
/** Whether nobody listens at `port` any more. */
const closed = (port: string, host = '127.0.0.1'): Promise<boolean> => askListener(port, { method: 'GET', path: '/', host }).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ECONNREFUSED');
const within = <T>(ms: number, work: Promise<T>): Promise<T | 'still waiting'> => Promise.race([work, new Promise<'still waiting'>((r) => setTimeout(() => r('still waiting'), ms))]);

test('the link names the port, a state of its own, the number and the provider, and the listener is at 127.0.0.1 alone', async () => {
  const [a, b] = [await waiting(), await waiting()];
  assert.deepEqual([partsOf(a.link).site, partsOf(a.link).nonce, partsOf(a.link).provider], ['https://saihm.net', NONCE, 'google']);
  assert.notEqual(a.state, b.state);
  assert.equal(await closed(a.port), false);
  if (process.platform === 'linux') assert.equal(await closed(a.port, '127.0.0.2'), true, 'another address of this computer');
});

test('only its own page is taken, and only with the right state: each other request is refused, and the wait goes on to the right one', async () => {
  const { port, state, link, back } = await waiting();
  const right = `id_token=${tokenFor(NONCE)}&state=${state}`;
  const no = async (what: string, status: number, ask: Parameters<typeof askListener>[1]): Promise<void> => {
    const r = await askListener(port, ask);
    assert.equal(r.status, status, what);
    assert.ok(!r.text.includes(state) && !r.text.includes('eyJ'), `${what}: nothing of what came in is said`);
  };
  for (const host of [`localhost:${port}`, 'evil.example', `evil.example:${port}`, `127.0.0.1:${Number(port) + 1}`, '127.0.0.1']) {
    await no(`a name for this computer that is another page's: ${host}`, 404, { headers: { ...own(port), host }, body: right });
    await no(`the page, asked for by ${host}`, 404, { method: 'GET', path: '/', headers: { host } });
  }
  for (const origin of ['https://evil.example', 'https://saihm.net', 'null', `http://localhost:${port}`, `https://127.0.0.1:${port}`, `http://127.0.0.1:${port}.evil.example`])
    await no(`a page of ${origin}`, 403, { headers: { origin }, body: right });
  await no('a program that names no page', 403, { body: right });
  for (const other of ['', 'f'.repeat(32), state.slice(0, 31), `${state}0`, state.toUpperCase() === state ? 'f' : state.toUpperCase()])
    await no(`the state ${other.length} long`, 403, { headers: own(port), body: `id_token=${tokenFor(NONCE)}&state=${other}` });
  await no('no state at all', 403, { headers: own(port), body: `id_token=${tokenFor(NONCE)}` });
  await no('nothing at all', 403, { headers: own(port) });
  await no('a body over 16 KiB, with the right state first', 413, { headers: own(port), body: `state=${state}&id_token=${'a'.repeat(16 * 1024)}` });
  for (const [method, path] of [['GET', '/t'], ['POST', '/'], ['PUT', '/t'], ['HEAD', '/'], ['GET', '/?state=x'], ['POST', '/t?x'], ['GET', '/favicon.ico'], ['OPTIONS', '/t']] as const)
    await no(`${method} ${path}`, 404, { method, path, headers: own(port), ...(method === 'POST' || method === 'PUT' ? { body: right } : {}) });
  assert.equal(await within(100, back), 'still waiting');

  const taken = await signInAt(link);
  assert.deepEqual([taken.status, taken.text], [200, 'Your sign-in is done. You can close this tab and go back to your terminal.']);
  assert.deepEqual(await back, { idToken: tokenFor(NONCE) });
  assert.equal(await closed(port), true, 'and nobody listens any more');
});

test('a sign-in that ended without a token says so, in words of this package: cancelled, or anything else', async () => {
  for (const [body, ended, words] of [
    ['error=cancelled', 'cancelled', 'The sign-in was canceled. Go back to your terminal to choose again.'],
    ['error=failed', 'failed', 'The sign-in did not work. Go back to your terminal to choose again.'],
    ['error=%1B%5B31mRun+this', 'failed', 'The sign-in did not work. Go back to your terminal to choose again.'],
    [`error=failed&id_token=${tokenFor(NONCE)}`, 'failed', 'The sign-in did not work. Go back to your terminal to choose again.'],
    ['id_token=no+token', 'failed', 'The sign-in did not work. Go back to your terminal to choose again.'],
    ['', 'failed', 'The sign-in did not work. Go back to your terminal to choose again.'],
  ] as const) {
    const { port, state, back } = await waiting();
    const r = await askListener(port, { headers: own(port), body: `${body}&state=${state}` });
    assert.deepEqual([r.status, r.text, await back], [200, words, { ended }], body);
  }
});

test('the wait ends by itself and with a Ctrl-C, whoever is still connected; with one before it began, no link is given', async () => {
  const late = await waiting({ waitMs: 60 });
  assert.deepEqual([await late.back, await closed(late.port)], [{ ended: 'too-long' }, true]);
  const left = await waiting();
  const half = askListener(left.port, { headers: { ...own(left.port), 'content-length': '900' }, body: 'state=' }).catch(() => 'cut off');
  await new Promise((r) => setTimeout(r, 50));
  left.stop.abort();
  assert.deepEqual([await left.back, await half, await closed(left.port)], [{ ended: 'stopped' }, 'cut off', true]);
  const before = new AbortController();
  before.abort();
  assert.deepEqual(await browserSignIn({ site: 'https://saihm.net', nonce: NONCE, provider: 'google', ready: () => assert.fail('a link, after a Ctrl-C'), stop: before.signal }), { ended: 'stopped' });
});

test('the page runs one script and talks to this listener alone; it takes the sign-in out of the address, hands it on and shows the answer', async () => {
  const { port, state, back } = await waiting();
  const page = await askListener(port, { method: 'GET', path: '/' });
  const inPage = (tag: string): string => new RegExp(`<${tag}>([^]*?)</${tag}>`).exec(page.text)![1]!;
  const hash = (text: string): string => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  const policy = Object.fromEntries(String(page.headers['content-security-policy']).split('; ').map((p) => [p.split(' ')[0], p.split(' ').slice(1).join(' ')]));
  assert.deepEqual(policy, {
    'default-src': "'none'", 'script-src': hash(inPage('script')), 'style-src': hash(inPage('style')), 'connect-src': "'self'", 'base-uri': "'none'", 'form-action': "'none'", 'frame-ancestors': "'none'",
  });
  assert.deepEqual([page.status, page.headers['cache-control'], page.headers['referrer-policy'], page.headers['x-content-type-options'], page.headers['content-type']], [200, 'no-store', 'no-referrer', 'nosniff', 'text/html; charset=utf-8']);
  assert.ok(!page.text.includes(state) && (page.text.match(/<script/g) ?? []).length === 1);

  /** The page's script with `address` behind the #, in a browser that answers its request with `answer`. */
  const shown = async (address: string, answer: (url: string, init: { method: string; body: string }) => Promise<unknown>): Promise<{ said: string; address: string }> => {
    const said = { textContent: 'One moment.' };
    const at = { hash: address, path: '' };
    const world = { location: at, history: { replaceState: (_: unknown, __: string, url: string) => void (at.hash = '', at.path = url) }, document: { getElementById: () => said }, fetch: answer };
    runInContext(inPage('script'), createContext(world));
    await new Promise((r) => setTimeout(r, 50));
    return { said: said.textContent, address: at.path + at.hash };
  };
  const asked: unknown[] = [];
  const real = async (url: string, init: { method: string; body: string }): Promise<unknown> => {
    asked.push([url, init.method]);
    const r = await askListener(port, { method: init.method, path: url, headers: own(port), body: init.body });
    return { text: () => Promise.resolve(r.text) };
  };
  assert.deepEqual(await shown('', real), { said: 'Open the link that your terminal shows.', address: '/' });
  assert.deepEqual(asked, []);
  assert.deepEqual(await shown('#id_token=a.b.c&state=other', real), { said: 'Your terminal is not waiting for this sign-in. Open the link that it shows.', address: '/' });
  assert.deepEqual(await shown(`#id_token=${tokenFor(NONCE)}&state=${state}`, real), { said: 'Your sign-in is done. You can close this tab and go back to your terminal.', address: '/' });
  assert.deepEqual([asked, await back], [[['/t', 'POST'], ['/t', 'POST']], { idToken: tokenFor(NONCE) }]);
  assert.deepEqual(await shown(`#id_token=a.b.c&state=${state}`, real), { said: 'SAIHM is not waiting any more. Go back to your terminal and run the same command again.', address: '/' });
});

test('a browser is there on macOS and Windows, and on a Linux with a screen or in WSL; never over SSH', () => {
  for (const [env, platform, is] of [
    [{}, 'darwin', true], [{}, 'win32', true], [{}, 'linux', false], [{}, 'freebsd', false],
    [{ DISPLAY: ':0' }, 'linux', true], [{ WAYLAND_DISPLAY: 'wayland-0' }, 'linux', true], [{ WSL_DISTRO_NAME: 'Ubuntu' }, 'linux', true], [{ DISPLAY: '' }, 'linux', false],
    [{ SSH_CONNECTION: '10.0.0.1 5 10.0.0.2 22' }, 'darwin', false], [{ SSH_TTY: '/dev/pts/1', DISPLAY: 'localhost:10.0' }, 'linux', false], [{ SSH_CONNECTION: 'x' }, 'win32', false],
  ] as const)
    assert.equal(browserHere(env, platform), is, `${platform} ${JSON.stringify(env)}`);
});

test('the link is opened with no shell, by a program at its full path where there is one', () => {
  const link = 'https://saihm.net/free#t=1.a.b.google';
  assert.deepEqual(openerOf(link, {}, 'darwin'), ['/usr/bin/open', link]);
  assert.deepEqual(openerOf(link, { SystemRoot: 'D:\\Win' }, 'win32'), ['D:\\Win\\System32\\rundll32.exe', 'url.dll,FileProtocolHandler', link]);
  assert.deepEqual(openerOf(link, {}, 'win32')[0], 'C:\\Windows\\System32\\rundll32.exe');
  assert.deepEqual(openerOf(link, {}, 'linux'), ['xdg-open', link]);
});

test('a link is one word to that program, whatever is in it, and no key goes with it; a computer without the program is no error', { skip: process.platform !== 'linux' }, async () => {
  const [path, got, keys] = [process.env.PATH, join(root, 'got'), ['SAIHM_MASTER_SECRET_HEX', 'SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_AUTH_HEADER']];
  const before = keys.map((name) => process.env[name]);
  const program = join(root, 'xdg-open');
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$#" "$1" "$(env | grep -c 'a key of a test')" "$HOME" "$([ "$(ps -o pgid= -p $$ | tr -d ' ')" = $$ ] && echo 'a group of its own')" > '${got}.part' && mv '${got}.part' '${got}'\n`);
  chmodSync(program, 0o700);
  const link = `https://saihm.net/free#t=1;touch ${join(root, 'ran')}&$(touch ${join(root, 'ran')})`;
  try {
    process.env.PATH = `${root}:${path}`;
    for (const name of keys) process.env[name] = 'a key of a test'; // a browser keeps what it is given for as long as it runs
    openLink(link);
    for (let i = 0; i < 100 && !existsSync(got); i++) await new Promise((r) => setTimeout(r, 50));
    process.env.PATH = join(root, 'nothing-here');
    openLink(link);
    await new Promise((r) => setTimeout(r, 100));
    // Nor is one that the system refuses at once: a name that leads to itself does that here, a company's rule elsewhere.
    mkdirSync(join(root, 'round'));
    symlinkSync('xdg-open', join(root, 'round', 'xdg-open'));
    process.env.PATH = join(root, 'round');
    openLink(link);
  } finally {
    process.env.PATH = path;
    keys.forEach((name, i) => (before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i])));
  }
  assert.deepEqual([readFileSync(got, 'utf8'), existsSync(join(root, 'ran'))], [`1\n${link}\n0\n${process.env.HOME}\na group of its own\n`, false]);
});

test('a program of its own that the package starts is there, under the name it is started by', () => {
  const src = new URL('../src/', import.meta.url);
  const named = readdirSync(src).flatMap((file) => [...readFileSync(new URL(file, src), 'utf8').matchAll(/new URL\('\.\/([\w-]+)\.js', import\.meta\.url\)/g)].map((m) => m[1]!));
  assert.deepEqual(named, ['start-fetch']);
  for (const name of named) assert.ok(existsSync(new URL(`${name}.ts`, src)), name);
});

test('the package is fetched for the apps by the npm that runs this, and by no other program', async () => {
  for (const npm of [undefined, '', 'npx-cli.js', '/usr/lib/node_modules/pnpm/bin/pnpm.cjs', '/x/yarn.js']) assert.equal(fetchForApps({ npm_execpath: npm }), undefined, String(npm));
  const [bin, helper] = [mkdtempSync(join(tmpdir(), 'npm-')), fileURLToPath(new URL('../src/start-fetch.ts', import.meta.url))];
  const at = (name: string): string => JSON.stringify(join(bin, name));
  const made = (npx: string, npm: string): void => {
    rmSync(join(bin, 'ran'), { force: true });
    for (const [name, code] of [['npx', npx], ['npm', npm]] as const)
      writeFileSync(join(bin, `${name}-cli.js`), `const fs = require('node:fs'); fs.appendFileSync(${at('ran')}, ['${name}', ...process.argv.slice(2), process.env.SAIHM_MASTER_SECRET_HEX ?? 'no key', 'in', process.cwd()].join(' ') + '\\n'); ${code}`);
  };
  /** What comes of it with this npx and this npm, and what each of them was asked, in order. */
  const fetched = async (npx: string, npm = '', waitMs?: number): Promise<[Fetched, ...string[]]> => {
    made(npx, npm);
    const got = await fetchForApps({ ...process.env, npm_execpath: join(bin, 'npm-cli.js'), SAIHM_MASTER_SECRET_HEX: 'a key of a test' }, waitMs, helper)!();
    return [got, ...readFileSync(join(bin, 'ran'), 'utf8').trim().split('\n')];
  };
  const [ask, mend] = ['npx -y @saihm/mcp-server-pro --version', 'npm cache npx rm 242c57648dc7f3e6'].map((asked) => `${asked} no key in ${realpathSync(homedir())}`) as [string, string];
  assert.deepEqual(await fetched('process.exit(0)'), ['there', ask]);
  // npm says what is wrong: its folder is left alone.
  assert.deepEqual(await fetched("console.error('npm error code ENOTFOUND'); process.exit(1)"), ['failed', ask]);
  // npm has nothing to say, and the package does not start: an npx that was stopped halfway left its folder so. It goes, and comes again.
  const halfway = `if (!fs.existsSync(${at('mended')})) { console.error('Error [ERR_MODULE_NOT_FOUND]: Cannot find module'); process.exit(1); }`;
  assert.deepEqual(await fetched(halfway, `fs.writeFileSync(${at('mended')}, '')`), ['there', ask, mend, ask]);
  assert.deepEqual(await fetched('process.exit(1)', 'process.exit(1)'), ['failed', ask, mend, ask], 'once, not for good');
  // Late is late for this command alone: the work goes on, also once the command is gone, and no Ctrl-C at its terminal reaches it.
  assert.deepEqual(await fetched(`setTimeout(() => fs.writeFileSync(${at('whole')}, ''), 2500)`, '', 2000), ['late', ask]);
  if (process.platform !== 'win32') {
    made(`setTimeout(() => fs.writeFileSync(${at('outlived')}, require('node:child_process').execFileSync('ps', ['-o', 'sid=', '-p', String(process.pid)]).toString().trim()), 900);`, '');
    const command = spawn(process.execPath, ['--import', 'tsx', '-e', `import(${JSON.stringify(new URL('../src/start-signin.ts', import.meta.url).href)}).then((m) => m.fetchForApps({ ...process.env, npm_execpath: ${at('npm-cli.js')} }, 90000, ${JSON.stringify(helper)})())`], { stdio: 'ignore', detached: true });
    for (let i = 0; i < 200 && !existsSync(join(bin, 'ran')); i++) await new Promise((r) => setTimeout(r, 50));
    process.kill(-command.pid!, 'SIGKILL');
    for (let i = 0; i < 100 && !existsSync(join(bin, 'outlived')); i++) await new Promise((r) => setTimeout(r, 50));
    assert.notEqual(readFileSync(join(bin, 'outlived'), 'utf8'), String(command.pid), 'a session of its own');
  }
  assert.ok(existsSync(join(bin, 'whole')));
  rmSync(bin, { recursive: true, force: true });
});
