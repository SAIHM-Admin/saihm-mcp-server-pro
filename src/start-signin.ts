/**
 * How a sign-in in the browser comes back to `start` (0.19.0). SAIHM's page signs the person in and then sends the browser to a
 * listener on this computer, with the provider's token behind the `#` of the address, the part that a browser sends to nobody.
 * The page that the listener answers with takes it out of the address and posts it here.
 *
 * WHO ELSE REACHES A LISTENER: every program on this computer, and every web page that is open in its browser. So it listens on
 * 127.0.0.1 alone, at a port the system chooses, and takes an answer only from its own page (by the Host and the Origin of the
 * request) and only with the `state` of its own link, 16 random bytes. Anything else is refused, and the wait goes on. The first
 * right answer ends it, and so do 15 minutes or a Ctrl-C. Nothing that comes in is printed.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { basename, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The longest a sign-in is waited for. */
const WAIT_MS = 15 * 60_000;
/** More than a token and its state take: nothing past it is kept. */
const MOST_BYTES = 16 * 1024;

/** What the page says; the words of an answer that came in are never among them. */
const SAYS = {
  taken: 'Your sign-in is done. You can close this tab and go back to your terminal.',
  cancelled: 'The sign-in was canceled. Go back to your terminal to choose again.',
  failed: 'The sign-in did not work. Go back to your terminal to choose again.',
  refused: 'Your terminal is not waiting for this sign-in. Open the link that it shows.',
  nothing: 'Open the link that your terminal shows.',
  gone: 'SAIHM is not waiting any more. Go back to your terminal and run the same command again.',
} as const;

const STYLE = ':root{color-scheme:light dark}body{font:18px/1.5 system-ui,sans-serif;max-width:32em;margin:20vh auto;padding:0 1em}';
const SCRIPT = [
  "const said = document.getElementById('said');",
  'const back = location.hash.slice(1);',
  "history.replaceState(null, '', '/');",
  `if (back === '') said.textContent = ${JSON.stringify(SAYS.nothing)};`,
  "else fetch('/t', { method: 'POST', body: back }).then((r) => r.text()).then(",
  '  (text) => { said.textContent = text; },',
  `  () => { said.textContent = ${JSON.stringify(SAYS.gone)}; },`,
  ');',
].join('\n');
const PAGE = [
  '<!doctype html>',
  '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>SAIHM</title>',
  `<style>${STYLE}</style></head>`,
  '<body><p id="said" role="status">One moment.</p>',
  '<noscript><p>This page needs JavaScript to hand over your sign-in. Turn it on here, then load the page again.</p></noscript>',
  `<script>${SCRIPT}</script></body></html>`,
].join('\n');

const sha256 = (text: string): Buffer => createHash('sha256').update(text).digest();
/** The page runs the one script and uses the one style above, talks to this listener alone, and is shown in no other page. */
const HEADERS = {
  'content-security-policy':
    `default-src 'none'; script-src 'sha256-${sha256(SCRIPT).toString('base64')}'; style-src 'sha256-${sha256(STYLE).toString('base64')}'; ` +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  connection: 'close',
} as const;

/** What came back: the provider's token, or how the sign-in ended without one. */
export type SignInBack = { readonly idToken: string } | { readonly ended: 'cancelled' | 'failed' | 'too-long' | 'stopped' };

export interface BrowserSignIn {
  /** The site whose page signs the person in, as `https://saihm.net`. */
  readonly site: string;
  /** The number the provider's token is to name. */
  readonly nonce: string;
  readonly provider: 'google' | 'microsoft';
  /** Called with the link to open, once this listens. */
  readonly ready: (link: string) => void;
  readonly stop: AbortSignal;
  readonly waitMs?: number | undefined;
}

/** Whether two texts are the same, in a time that says nothing of where they differ. */
const same = (a: string, b: string): boolean => timingSafeEqual(sha256(a), sha256(b));

/** The body of `req`; undefined when it is longer than any answer, or cut short. */
function bodyOf(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((done) => {
    const parts: Buffer[] = [];
    let bytes = 0;
    req.on('data', (part: Buffer) => {
      bytes += part.length;
      if (bytes > MOST_BYTES) done(undefined);
      else parts.push(part);
    });
    req.once('end', () => done(Buffer.concat(parts).toString('utf-8')));
    for (const cut of ['error', 'close']) req.once(cut, () => done(undefined));
  });
}

/** Sign a person in on SAIHM's page, in a browser on this computer, and wait for what comes back. */
export function browserSignIn({ site, nonce, provider, ready, stop, waitMs = WAIT_MS }: BrowserSignIn): Promise<SignInBack> {
  return new Promise((done) => {
    const state = randomBytes(16).toString('hex');
    let here = '';
    const server = createServer((req, res) => void answer(req, res));
    /** The first one counts: after it nobody new is let in, and a second says nothing to who waits. */
    const end = (how: SignInBack): void => {
      clearTimeout(late);
      stop.removeEventListener('abort', left);
      server.close();
      done(how);
    };
    /** With nobody left to answer, what is still connected goes at once: it would keep this process running. */
    const give = (ended: 'too-long' | 'stopped'): void => {
      end({ ended });
      server.closeAllConnections();
    };
    const late = setTimeout(() => give('too-long'), waitMs);
    const left = (): void => give('stopped');
    const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const say = (status: number, text: string): void => void res.writeHead(status, { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' }).end(text);
      if (req.headers.host !== here) return say(404, 'Not found.');
      if (req.method === 'GET' && req.url === '/') return void res.writeHead(200, { ...HEADERS, 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
      if (req.method !== 'POST' || req.url !== '/t') return say(404, 'Not found.');
      if (req.headers.origin !== `http://${here}`) return say(403, SAYS.refused);
      const body = await bodyOf(req);
      if (body === undefined) return say(413, SAYS.failed);
      const back = new URLSearchParams(body);
      if (!same(back.get('state') ?? '', state)) return say(403, SAYS.refused);
      // From here on it is the answer to this run's link, whatever it holds.
      const idToken = back.get('id_token') ?? '';
      const ended = back.get('error') === 'cancelled' ? 'cancelled' : 'failed';
      const how: SignInBack = !back.has('error') && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(idToken) ? { idToken } : { ended };
      res.once('close', () => server.closeAllConnections()); // the page has its words by then
      say(200, 'idToken' in how ? SAYS.taken : SAYS[ended]);
      end(how);
    };
    stop.addEventListener('abort', left, { once: true });
    server.once('error', () => end({ ended: 'failed' })); // no port to listen at: another way to sign in is asked for
    server.listen(0, '127.0.0.1', () => {
      here = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (stop.aborted) left();
      else ready(`${site}/free#t=${here.slice(here.indexOf(':') + 1)}.${state}.${nonce}.${provider}`);
    });
  });
}

/**
 * Whether the person at this terminal has a browser on this computer: not one who is here over SSH, and not on a Linux that
 * shows nothing, where WSL alone hands a link on to Windows.
 */
export const browserHere = (env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): boolean =>
  !env.SSH_CONNECTION && !env.SSH_TTY && (platform === 'darwin' || platform === 'win32' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY || env.WSL_DISTRO_NAME));

/**
 * The program that opens `link`, and its words. By its full path where the system has it at one place: Windows looks in the folder
 * it is called from first, and that can be anybody's project.
 */
export function openerOf(link: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): readonly [string, ...string[]] {
  if (platform === 'darwin') return ['/usr/bin/open', link];
  if (platform === 'win32') return [`${env.SystemRoot || 'C:\\Windows'}\\System32\\rundll32.exe`, 'url.dll,FileProtocolHandler', link];
  return ['xdg-open', link];
}

/** What another program gets of this terminal's settings, a browser for as long as it runs: none that holds a key, opens one or signs in. */
export const browserEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({
  ...env,
  SAIHM_MASTER_SECRET_HEX: undefined,
  SAIHM_IDENTITY: undefined,
  SAIHM_IDENTITY_PASSPHRASE: undefined,
  SAIHM_AUTH_HEADER: undefined,
});

/** Open `link` in this computer's browser, with no shell. Where that fails, nothing is said: the link is in the terminal, too. */
export function openLink(link: string): void {
  const [program, ...words] = openerOf(link);
  try {
    // A group of its own: a Ctrl-C in the terminal would else close the browser that this started.
    const browser = spawn(program, words, { stdio: 'ignore', detached: true, env: browserEnv() });
    browser.once('error', () => undefined);
    browser.unref();
  } catch {
    // Some refusals come at once, such as that of a company's rule on a program.
  }
}

/** What came of fetching the package for the apps: it is `there`, npm `failed`, or it was not done in time. */
export type Fetched = 'there' | 'failed' | 'late';

/**
 * What gets the package under the name that an app's entry starts, by the npm that runs this; undefined where none does. `helper` does
 * the work on its own (start-fetch.ts says why), whether it is waited for or not.
 */
export function fetchForApps(
  env: NodeJS.ProcessEnv = process.env,
  waitMs = 90_000, // half a minute is usual on a slow computer with Windows
  helper = fileURLToPath(new URL('./start-fetch.js', import.meta.url)),
): (() => Promise<Fetched>) | undefined {
  const npm = env.npm_execpath ?? '';
  if (!isAbsolute(npm) || !/^np[mx]-cli\.js$/.test(basename(npm))) return undefined;
  const [npx, cli] = ['npx', 'npm'].map((name) => npm.replace(/np[mx]-cli\.js$/, `${name}-cli.js`)) as [string, string];
  return () =>
    new Promise((done) => {
      const late = setTimeout(done, waitMs, 'late');
      const end = (got: Fetched): void => (clearTimeout(late), done(got));
      try {
        const getting = spawn(process.execPath, [helper, npx, cli], { cwd: homedir(), stdio: 'ignore', detached: true, windowsHide: true, env: browserEnv(env) });
        getting.once('error', () => end('failed'));
        getting.once('close', (code) => end(code === 0 ? 'there' : 'failed'));
        getting.unref();
      } catch {
        end('failed');
      }
    });
}
