/**
 * `start` (src/start.ts, 0.19.0): SAIHM set up in one run, by a person at a terminal. The steps run here with a scripted person, a
 * stand-in browser and a stand-in service that checks what the service checks; the command itself, with the terminal, the join's
 * refusals and the key it makes, runs at a pseudo-terminal where this computer has one.
 *
 * What is held: a key that is there is never written over; a memory that is active is not signed in again and gets no extra save;
 * nothing is done without a terminal; where there is no browser only GitHub is offered; a stop says what is done; and no key, no token
 * and no state stands in the output, but for the link.
 * Runner: npx tsx --test tests/start.test.ts
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveIdentity, fromHex, toHex } from '@saihm/client-pro';
import { clientConfigPath, clientsHere, type AddClientFacts, type AddClientName } from '../src/add-client.js';
import { SaihmProClient, defaultIdentityPath, ensureSelfJoinIdentityEnv, identityKeyFile, putKeyInPlace, selfJoinEnabled } from '../src/client.js';
import { readJoinSettings, writeJoinSettings } from '../src/join-settings.js';
import { start, type StartWith } from '../src/start.js';
import type { Fetched } from '../src/start-signin.js';
import { partsOf, signInAt, startService, tokenFor, type Answer, type StartService } from './start_stand_in.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TSX = resolve(ROOT, 'node_modules/.bin/tsx');
const SERVER = resolve(ROOT, 'src/server.ts');
const root = mkdtempSync(join(tmpdir(), 'saihm-start-'));
const service = await startService();
after(async () => {
  await service.close();
  rmSync(root, { recursive: true, force: true });
});

/** Everything in this process's own environment that `start` reads: none of it is the runner's. */
const READ = /^(SAIHM_|CLAUDE_|CODEX_|GEMINI_|COPILOT_|CLINE_|XDG_|APPDATA|SSH_|CI$|GITHUB_ACTIONS$|JENKINS|TF_BUILD|TEAMCITY|CODEBUILD|BUILDER_|bamboo)/;
/** A home folder of its own, with what the apps named make for themselves when they first run. */
function home(...apps: AddClientName[]): string {
  for (const name of Object.keys(process.env)) if (READ.test(name)) delete process.env[name];
  const h = mkdtempSync(join(root, 'h-'));
  Object.assign(process.env, { HOME: h, USERPROFILE: h, SAIHM_ENDPOINT_URL: `${service.base}/mcp`, SAIHM_EPHEMERAL_HOME: '0' });
  const folders: Partial<Record<AddClientName, string>> = { claude: '.claude', cursor: '.cursor', codex: '.codex', gemini: '.gemini/tmp', antigravity: '.gemini/antigravity-cli', copilot: '.copilot', cline: '.cline', vscode: '.config/Code/User' };
  for (const app of apps) mkdirSync(join(h, folders[app]!), { recursive: true });
  return h;
}
beforeEach(() => {
  Object.assign(service, { log: [], claims: [], codeAnswers: [{ status: 'granted' }], claimAnswer: undefined, memoryFault: undefined, stored: undefined });
  service.active.clear();
  service.memories.writes.length = 0;
});

interface Run {
  code: number;
  out: string;
  /** Each question, as it was asked. */
  asked: string[];
  links: string[];
}
/** What a person leaves a question with. */
const CTRL_C = undefined;
const ON = new Date(2027, 0, 5, 9, 30);

/** A run of the steps with a person who gives these `answers` (a function: something happens while the question waits), and a browser that does `browse` with the link. */
async function run(answers: readonly (string | undefined | (() => string | undefined))[], { browse = (link) => signInAt(link), ...more }: { browse?: (link: string) => Promise<unknown> } & Partial<Omit<StartWith, 'ask' | 'say'>> = {}): Promise<Run> {
  const r: Run = { code: -1, out: '', asked: [], links: [] };
  const left = [...answers];
  const facts = (): AddClientFacts => ({
    env: process.env, selfJoin: selfJoinEnabled(), defaultKeyPath: defaultIdentityPath(), defaultKeyExists: existsSync(defaultIdentityPath()),
    defaultEndpoint: 'https://saihm.net/mcp', joined: readJoinSettings(identityKeyFile()),
  });
  const say = (text: string): void => void (r.out += `${text}\n`);
  r.code = await start({
    ask: (question) => {
      r.asked.push(question);
      if (left.length === 0) assert.fail(`one question too many: ${question}\n${r.out}`);
      const answer = left.shift();
      return Promise.resolve(typeof answer === 'function' ? answer() : answer);
    },
    say,
    stop: new AbortController().signal,
    now: () => ON,
    open: (link) => {
      r.links.push(link);
      void browse(link);
    },
    showCode: (p) => say(`open ${p.verificationUri}, enter ${p.userCode}`),
    settled: () => Promise.resolve(null),
    // As the command has it: what the join sets for its own boot is not this terminal's word.
    client: () => {
      const own = ['SAIHM_MASTER_SECRET_FILE', 'SAIHM_TIER'].filter((name) => !process.env[name]);
      try {
        const made = selfJoinEnabled() ? ensureSelfJoinIdentityEnv() : undefined;
        if (made?.created) writeJoinSettings(made.keyPath!, process.env);
        return SaihmProClient.bootFromEnv({ savedPlan: false });
      } finally {
        for (const name of own) delete process.env[name];
      }
    },
    facts,
    ...more,
  });
  assert.deepEqual(left, [], `questions that were not asked:\n${r.out}`);
  return r;
}
const keyIn = (h: string): string => join(h, '.saihm', 'free-identity.key');
/** A key that is there already, and its agent ID. */
function withKey(h: string): string {
  const key = 'c7'.repeat(32);
  mkdirSync(dirname(keyIn(h)), { recursive: true, mode: 0o700 });
  writeFileSync(keyIn(h), key, { mode: 0o600 });
  return toHex(deriveIdentity(fromHex(key)).agentIdHash);
}
/** The saihm entry that an app's settings file has. */
const entryIn = (file: string): { command: string; args: string[]; env: Record<string, string> } | undefined =>
  existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, never> }).mcpServers?.saihm : undefined;
/** No secret is in what a person sees: neither the key, nor a token, nor the state outside of the link. */
function keepsSecrets(r: Run, h: string): void {
  const withoutLinks = r.links.reduce((out, link) => out.replaceAll(link, ''), r.out);
  const secrets = [readFileSync(keyIn(h), 'utf8').trim(), ...r.links.flatMap((l) => [partsOf(l).state, tokenFor(partsOf(l).nonce), partsOf(l).nonce])];
  for (const secret of secrets) assert.ok(!withoutLinks.includes(secret), 'a secret is in the output');
}
/** What is said before a sign-in, for somebody who has a key on another computer. */
const elsewhere = (h: string, folder = 'Downloads', there = MAKE): string =>
  `Do you have SAIHM on another computer already? Then press Ctrl-C, put a copy of its key file here: ${join(h, folder, 'free-identity.key')}${there}, and run the same command again: both computers then share one memory. On the other one, it is usually ~/.saihm/free-identity.key.`;
const TAKEN = ' (a key is there already: if it is another one, give its file another name first)';
const MAKE = ' (make that folder first)';
/** What is said of these apps, once SAIHM is in them as a new entry has it. */
const habits = (...apps: string[]): string =>
  [
    `${apps.length < 2 ? apps.join() : `${apps.slice(0, -1).join(', ')} and ${apps.at(-1)}`} ${apps.length === 1 ? 'saves as you go, and says so each time' : 'save as you go, and say so each time'}.`,
    "Each save counts toward your plan's allowance.",
    'SAIHM asks you before it erases a memory, where the app can show a question.',
    "To change either, set SAIHM_AUTO_SAVE or SAIHM_ERASE_CONFIRM to 0 in that app's settings file.",
  ].join('\n');

test('a whole run with Google: one sign-in, every app after one yes, a first memory read back, and what to do next', async () => {
  const h = home('claude', 'cursor');
  const r = await run(['1', '']);
  const [link] = r.links as [string];
  assert.equal(partsOf(link).site, service.base);
  assert.equal(partsOf(link).provider, 'google');
  assert.equal(
    r.out,
    `SAIHM: one memory for all your AI apps. What one of them saves, the others can recall, also in later conversations.
Setting it up takes about two minutes.

STEP 1: sign in
${elsewhere(h)}
Sign in once, to confirm that you are a real person. You need no card, and there is nothing to cancel.
  1  Google
  2  Microsoft
  3  GitHub
Your key is made: it locks your memory, and only you have it. It stays on this computer.
Your browser opens, to sign in with Google. If it does not, open this link on this computer:

${link}

Waiting for your sign-in. To stop, press Ctrl-C.

Your memory is active. Your key: ${keyIn(h)}
Keep a copy of this file in a safe place, such as your password manager: it is the only key to your memory and cannot be recovered.

STEP 2: your AI apps
With SAIHM, your AI apps can save memories and recall them later, also without being asked.
Each memory is encrypted on this computer, with your key, so SAIHM cannot read it.
  Claude Code: added, in ${join(h, '.claude.json')}
  Cursor: added, in ${join(h, '.cursor', 'mcp.json')}
${habits('Claude Code', 'Cursor')}

STEP 3: your first memory
Saved, and read back: SAIHM was set up on January 5, 2027, for Claude Code and Cursor.

Restart Claude Code and Cursor. Then say: "Recall my SAIHM memories."
`,
  );
  assert.deepEqual([r.code, r.asked], [0, ['Your choice, 1 to 3: ', 'Add SAIHM to Claude Code and Cursor? [Y/n] ']]);
  keepsSecrets(r, h);
  // The key is this computer's own, for its user alone, with what a join sets beside it.
  if (process.platform !== 'win32') assert.equal(statSync(keyIn(h)).mode & 0o777, 0o600);
  assert.deepEqual(readJoinSettings(keyIn(h)), { SAIHM_ERASE_CONFIRM: '1', SAIHM_AUTO_SAVE: '1' });
  // The number in the link is the one that this key signed, and it goes into the claim with the token that was made for it.
  const [claim, ...others] = service.claims as [Record<string, unknown>, ...unknown[]];
  assert.deepEqual([others, claim.provider, claim.nonce, claim.idToken], [[], 'google', partsOf(link).nonce, tokenFor(partsOf(link).nonce)]);
  assert.deepEqual(Object.keys(claim).sort(), ['aud', 'idToken', 'key', 'nonce', 'provider', 'pubkey', 'signature', 'v']);
  // An entry names neither the key's file nor a plan: both are this computer's default.
  const env = { SAIHM_ENDPOINT_URL: `${service.base}/mcp`, SAIHM_ERASE_CONFIRM: '1', SAIHM_AUTO_SAVE: '1', SAIHM_EPHEMERAL_HOME: '0' };
  for (const file of ['.claude.json', '.cursor/mcp.json']) assert.deepEqual(entryIn(join(h, file))?.env, env, file);
  assert.equal(service.memories.writes.length, 1);
});

test('a second run keeps the key, signs nobody in again, saves no extra memory, and leaves an app that has SAIHM as it is', async () => {
  const h = home('claude');
  assert.equal((await run(['2', 'yes'])).code, 0);
  const [key, settings] = [readFileSync(keyIn(h), 'utf8'), readFileSync(join(h, '.claude.json'), 'utf8')];
  const claims = service.claims.length;
  mkdirSync(join(h, '.cursor'));
  const r = await run(['Y']);
  assert.ok(r.out.includes(`Your memory is active already, with 1 memory in it. Your key: ${keyIn(h)}\n`), r.out);
  assert.ok(r.out.includes(`  Claude Code: there already, in ${join(h, '.claude.json')}\n  Cursor: added, in ${join(h, '.cursor', 'mcp.json')}\n`), r.out);
  assert.ok(!r.out.includes('STEP 3') && r.out.endsWith('\nRestart Claude Code and Cursor. Then say: "Recall my SAIHM memories."\n'), r.out);
  assert.deepEqual([r.code, r.links, service.claims.length, service.memories.writes.length], [0, [], claims, 1]);
  assert.deepEqual([readFileSync(keyIn(h), 'utf8'), readFileSync(join(h, '.claude.json'), 'utf8')], [key, settings]);
});

test('a key that is there and not active yet is the one that is signed in', async () => {
  const h = home();
  const agent = withKey(h);
  const key = readFileSync(keyIn(h), 'utf8');
  const r = await run(['1']);
  assert.ok(r.out.includes(`Your SAIHM key from before is on this computer, and its memory is not active yet. Your key: ${keyIn(h)}\n`), r.out);
  assert.ok(!r.out.includes('Your key is made.'));
  assert.deepEqual([r.code, [...service.active], readFileSync(keyIn(h), 'utf8'), existsSync(join(h, '.saihm', 'join-settings.json'))], [0, [agent], key, false]);
});

test('with GitHub: the link and the code of a sign-in on any device', async () => {
  home('cursor');
  service.codeAnswers = [{ status: 'pending' }, { status: 'granted' }];
  const r = await run(['GitHub', 'y']);
  assert.ok(r.out.includes('open https://github.com/login/device, enter WDJB-MJHT\n\nYour memory is active.'), r.out);
  assert.deepEqual([r.code, r.links, service.claims, service.log.filter((l) => l.endsWith('/free-onboard/claim')).length], [0, [], [], 2]);
});

test('where there is no browser only GitHub is offered, with where the others are; a no there makes nothing', async () => {
  const h = home('cursor');
  const no = await run(['n'], { open: undefined });
  assert.deepEqual([no.code, no.asked, existsSync(keyIn(h)), service.log], [1, ['Sign in with GitHub? [Y/n] '], false, []]);
  assert.ok(no.out.includes('This terminal has no browser of its own, so you sign in with GitHub here: that works from any device.\nTo use Google or Microsoft, go to https://saihm.net/free instead.\n'), no.out);
  assert.ok(!/ 1 {2}Google|2 {2}Microsoft/.test(no.out) && no.out.endsWith('\nStopped. Nothing is set up yet. Run the same command again, and it goes on from there.\n'), no.out);
  const yes = await run(['', 'n'], { open: undefined });
  assert.deepEqual([yes.code, service.active.size], [0, 1]);
});

test('what is typed wrong is asked again: nothing is chosen, added or made by it', async () => {
  const h = home('cursor');
  const r = await run(['', '0', '4', 'yes', '12', 'goggle', ' 2) ', 'maybe', 'no thanks', 'yep', 'NO']);
  assert.equal(r.out.split('Type 1, 2 or 3, then Enter.\n').length - 1, 6);
  assert.equal(r.out.split('Type y or n, then Enter.\n').length - 1, 3);
  assert.deepEqual([r.code, partsOf(r.links[0]!).provider, existsSync(join(h, '.cursor', 'mcp.json'))], [0, 'microsoft', false]);
  assert.ok(r.out.includes('Nothing was added. To add SAIHM to one later:\n  npx -y @saihm/mcp-server-pro@latest add-client NAME\nand in place of NAME this: cursor\n'), r.out);
  assert.ok(r.out.includes('Saved, and read back: SAIHM was set up on January 5, 2027.\n'), r.out);
  assert.ok(r.out.endsWith('\nOnce SAIHM is in an AI app, restart that app. Then say: "Recall my SAIHM memories."\n'), r.out);
});

test('no AI app here: said, with the command that adds one later', async () => {
  home();
  const r = await run(['1']);
  assert.ok(r.out.includes('No AI app that SAIHM knows was found on this computer. To add SAIHM to one later:\n  npx -y @saihm/mcp-server-pro@latest add-client NAME\nand in place of NAME one of these: claude, claude-desktop, cursor, codex, gemini, antigravity, copilot, cline, vscode\nAny other app that takes MCP servers: https://github.com/SAIHM-Admin/saihm-mcp-server-pro#add-saihm-to-your-ai-client\n'), r.out);
  assert.deepEqual([r.code, r.asked.length], [0, 1]);
});

test('what settles a join settles this too: a refusal ends it with nothing made; a plan that is there goes on with the apps; a key that waits for its company ends it', async () => {
  const h = home('cursor');
  const refused = await run([], { settled: () => Promise.resolve({ is: 'refused', text: 'saihm: not joined - because' }) });
  assert.ok(refused.code === 1 && refused.out.endsWith('STEP 1: sign in\nsaihm: not joined - because\n'), refused.out);
  const waits = await run([], { settled: () => Promise.resolve({ is: 'waits', text: 'This key is set up for a company.' }) });
  assert.ok(waits.code === 0 && waits.out.endsWith('This key is set up for a company.\n'), waits.out);
  assert.deepEqual([existsSync(keyIn(h)), existsSync(join(h, '.cursor', 'mcp.json')), service.log], [false, false, []]);
  withKey(h);
  const plan = await run(['y'], { settled: () => Promise.resolve({ is: 'plan', text: 'This key holds the PRO plan.' }) });
  assert.ok(plan.code === 0 && plan.out.includes('This key holds the PRO plan.\n\nSTEP 2: your AI apps\n') && plan.out.includes('\n  Cursor: added, in') && !plan.out.includes('STEP 3'), plan.out);
  assert.deepEqual([service.log, service.memories.writes], [[], []]);
});

test('a sign-in that ends without an account is followed by the choice again, on the same key', async () => {
  const h = home();
  const words = ['cancelled', 'failed'];
  const r = await run(['1', '2', '3'], { browse: (link) => signInAt(link, words.shift()) });
  assert.ok(r.out.includes('The sign-in with Google was canceled. Choose again, or press Ctrl-C to stop:\n  1  Google\n'), r.out);
  assert.ok(r.out.includes('The sign-in with Microsoft did not work. Choose again, or press Ctrl-C to stop:\n  1  Google\n'), r.out);
  assert.deepEqual([r.code, service.claims, service.active.size, r.out.split('Your key is made:').length - 1], [0, [], 1, 1]);
  assert.notEqual(partsOf(r.links[0]!).state, partsOf(r.links[1]!).state);
  assert.notEqual(partsOf(r.links[0]!).nonce, partsOf(r.links[1]!).nonce);
  keepsSecrets(r, h);
});

test('an account that started SAIHM free with another key hears each way on, by Google and by GitHub, and can choose again; the first way leads to that memory', async () => {
  const h = home('cursor');
  service.claimAnswer = { status: 200, body: { ok: false, reason: 'already_granted' } };
  service.codeAnswers = [{ status: 'denied', error: 'already_granted' }];
  const r = await run(['google', 'github', CTRL_C]);
  const agent = SaihmProClient.bootFromEnv({ savedPlan: false }).agentIdHash;
  const held = (account: string, other: string): string =>
    `This ${account} account has started SAIHM free before, with another key. Three ways on:
  - Use that memory here. Put a copy of that key's file here: ${join(h, 'Downloads', 'free-identity.key')}${MAKE},
    press Ctrl-C, and run the same command again. If you started on another computer, it is usually
    ~/.saihm/free-identity.key there. If you started in your browser, it is the file that you saved then.
  - Take a paid plan for the key on this computer. Press Ctrl-C and run this line:
      ${process.platform === 'win32' ? 'npx.cmd' : 'npx'} -y @saihm/mcp-server-pro upgrade PRO ${agent.slice(0, 16)}
    Once you have paid, run the start command again.
  - Sign in with another account${other}:
  1  Google
`;
  assert.ok(r.out.includes(held('Google', ', such as GitHub')), r.out);
  assert.ok(r.out.includes(held('GitHub', '')), r.out);
  assert.deepEqual([r.code, service.active.size], [1, 0]);
  // A terminal that names a key itself looks into no folder: the way there is the setting.
  for (const [name, value] of [['SAIHM_MASTER_SECRET_HEX', 'b5'.repeat(32)], ['SAIHM_MASTER_SECRET_FILE', join(h, 'mine.key')], ['SAIHM_MASTER_SECRET_FILE', keyIn(h)]] as const) {
    if (value === join(h, 'mine.key')) saved(value, 'e6'.repeat(32));
    process.env[name] = value;
    const named = await run(['1', CTRL_C]);
    delete process.env[name];
    assert.ok(named.out.includes(`Three ways on:\n  - Use that memory here. This terminal names its key itself, in ${name}: name that one there, and run the same command again.\n  - Take`) && !named.out.includes('another computer'), named.out);
  }
  // The file of that key is put into Downloads, and the same command run again: its memory is the one in use, and the key that the first run made is kept.
  const made = readFileSync(keyIn(h), 'utf8');
  service.active.add(saved(join(h, 'Downloads', 'free-identity.key')));
  service.stored = 7;
  const again = await run(['y', 'y']);
  assert.ok(again.out.includes(`Checking the key on this computer.\nThe key is in its usual place now, too: ${keyIn(h)}. Keep the copy in Downloads somewhere safe: it is the only key to your memory.\nThe one that was there is kept as ${keyIn(h)}.before.\nChecking the key on this computer.\nYour memory is active already, with 7 memories in it. Your key: ${keyIn(h)}\n`), again.out);
  assert.deepEqual([again.asked[0], again.links, again.code, readFileSync(keyIn(h), 'utf8'), readFileSync(`${keyIn(h)}.before`, 'utf8')], ['There is a SAIHM key file in your Downloads folder. Use it only if it is your own, downloaded from saihm.net or copied from another computer of yours: anyone else who has it can read what you save. Use it? [y/n] ', [], 0, 'd4'.repeat(32), made]);
  if (process.platform !== 'win32') assert.deepEqual([keyIn(h), `${keyIn(h)}.before`].map((f) => statSync(f).mode & 0o777), [0o600, 0o600]);
  assert.deepEqual(readdirSync(join(h, '.saihm')).filter((f) => f.includes('tmp')), []);
});

test('before each sign-in somebody with SAIHM on another computer hears how to bring that key, and it works as said', async () => {
  const h = home('claude');
  assert.ok((await run([CTRL_C])).out.includes(`\nSTEP 1: sign in\n${elsewhere(h)}\nSign in once`));
  assert.ok(!existsSync(keyIn(h)), 'nothing is made before the choice');
  // They do as it says, by the whole name that it says.
  service.active.add(saved(join(h, 'Downloads', 'free-identity.key')));
  service.stored = 4;
  const r = await run(['y', 'n']);
  assert.equal(statSync(join(h, '.saihm')).mode & 0o777, 0o700, 'the folder made for it is this user\'s alone');
  assert.ok(r.out.includes('Your memory is active already, with 4 memories in it.') && !r.out.includes('another computer'), r.out);
  // Also where a key is here and not active yet; and where a file has that name already, it has to go aside first.
  const other = home();
  withKey(other);
  saved(join(other, 'Downloads', 'free-identity.key'), 'e5'.repeat(32));
  assert.ok((await run(['n', CTRL_C])).out.includes(`is not active yet. Your key: ${keyIn(other)}\n${elsewhere(other, 'Downloads', TAKEN)}\n`));
});

test('Enter alone does not take a key from Downloads: a web page could have put it there', async () => {
  const h = home('cursor');
  service.active.add(saved(join(h, 'Downloads', 'free-identity.key')));
  const r = await run(['', ' ', 'perhaps', 'n', CTRL_C]);
  assert.deepEqual([r.out.split('Type y or n, then Enter.').length, existsSync(keyIn(h)), new Set(r.asked.slice(0, 4)).size, r.asked[0]!.endsWith(' Use it? [y/n] ')], [4, false, 1, true], r.out);
});

test('what is waited for is said before the wait', async () => {
  withKey(home());
  const said: string[] = [];
  let before: string[] = [];
  await run([CTRL_C], { say: (text) => void said.push(text), settled: () => ((before = [...said]), Promise.resolve(null)) });
  assert.deepEqual(before.slice(-2), ['\nSTEP 1: sign in', 'Checking the key on this computer.']);
});

test('a key in Downloads is offered before those of the apps where it came last, and after them where it is old', async () => {
  const h = home('claude');
  const [down, own] = [join(h, 'Downloads', 'free-identity.key'), join(h, 'own.key')];
  const asked = async (): Promise<string[]> => (await run(['n', 'n', CTRL_C])).asked.slice(0, 2).map((q) => (q.startsWith('There is a SAIHM key file in') ? 'Downloads' : q.split(' has ')[0]!));
  const later = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
  const claude = (file: string): void => writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: file }) } }));
  saved(down);
  await later();
  saved(own, 'e5'.repeat(32));
  claude(own);
  assert.deepEqual(await asked(), ['Claude Code', 'Downloads']);
  await later();
  rmSync(down);
  saved(down);
  assert.deepEqual(await asked(), ['Downloads', 'Claude Code']);
  // The usual place is never offered: an app that names it does not count for the order either.
  const place = home('claude', 'cursor');
  withKey(place);
  writeFileSync(join(place, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: keyIn(place) }) } }));
  saved(join(place, 'own.key'), 'e5'.repeat(32));
  writeFileSync(join(place, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: join(place, 'own.key') }) } }));
  await later();
  saved(join(place, 'Downloads', 'free-identity.key'));
  await later();
  chmodSync(keyIn(place), 0o600);
  assert.ok((await run(['n', 'n', CTRL_C])).asked[0]!.startsWith('There is a SAIHM key file in'));
  Object.assign(process.env, { HOME: h, USERPROFILE: h });
  // An app that names that very file, in whatever form: it is asked about once, and as that app's.
  claude(`${h}//Downloads/./free-identity.key`);
  assert.deepEqual((await run(['n', CTRL_C])).asked.map((q) => q.split(' has ')[0]!.slice(0, 11)), ['Claude Code', 'Your choice']);
  claude(down);
  assert.deepEqual((await run(['n', CTRL_C])).asked.map((q) => q.split(' has ')[0]!.slice(0, 11)), ['Claude Code', 'Your choice']);
});

test('on a Linux desktop the Downloads folder is the one that the desktop names, in its own language', { skip: process.platform !== 'linux' }, async () => {
  const h = home();
  mkdirSync(join(h, '.config'));
  const says = (line: string): void => writeFileSync(join(h, '.config', 'user-dirs.dirs'), `# made by the desktop\nXDG_DESKTOP_DIR="$HOME/Bureau"\n${line}\n`);
  says('XDG_DOWNLOAD_DIR="$HOME/Téléchargements"');
  assert.ok((await run([CTRL_C])).out.includes(elsewhere(h, 'Téléchargements')));
  saved(join(h, 'Téléchargements', 'free-identity.key'));
  assert.equal((await run([CTRL_C])).asked[0], 'There is a SAIHM key file in your Downloads folder. Use it only if it is your own, downloaded from saihm.net or copied from another computer of yours: anyone else who has it can read what you save. Use it? [y/n] ');
  says(`XDG_DOWNLOAD_DIR="${join(h, 'data', 'get')}"`);
  assert.ok((await run([CTRL_C])).out.includes(elsewhere(h, join('data', 'get'))));
  // Switched off, or said in no way that is known: its usual name.
  for (const line of ['XDG_DOWNLOAD_DIR="$HOME/"', 'XDG_DOWNLOAD_DIR=Downloads']) {
    says(line);
    assert.ok((await run([CTRL_C])).out.includes(elsewhere(h)), line);
  }
});

test('Claude Code with the SAIHM plugin has SAIHM already: no entry beside it, which would start a second server', async () => {
  const h = home('claude', 'cursor');
  // As Claude Code 2.1 writes them: what is switched on, and what is installed.
  const plugin = (on: Record<string, unknown>, installed = ['saihm@saihm'], dir = join(h, '.claude')): void => {
    mkdirSync(join(dir, 'plugins'), { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: on }));
    writeFileSync(join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: Object.fromEntries(installed.map((name) => [name, [{ scope: 'user' }]])) }));
  };
  plugin({ 'other@saihm': true, 'saihm@saihm': true });
  const r = await run(['1', 'y']);
  assert.ok(r.out.includes('  Claude Code: there already, by the SAIHM plugin\n  Cursor: added, in ') && r.out.includes('\nCursor saves as you go, and says so each time.\n') && r.out.includes('\nIn Cursor: SAIHM asks you before'), r.out);
  assert.ok(!existsSync(join(h, '.claude.json')) && r.out.includes('for Claude Code and Cursor.\n') && r.out.endsWith('\nRestart Claude Code and Cursor. Then say: "Recall my SAIHM memories."\n'), r.out);
  // It starts with the key in its usual place, and not with one that only this terminal names.
  const own = join(h, 'own.key');
  service.active.add(saved(own, 'e5'.repeat(32)));
  process.env.SAIHM_MASTER_SECRET_FILE = own;
  const named = await run(['y']);
  delete process.env.SAIHM_MASTER_SECRET_FILE;
  assert.ok(named.out.includes('  Claude Code: there already, by the SAIHM plugin\n    The plugin starts with the key in its usual place, not with the one that this terminal names\n') && named.out.includes('\nRestart Cursor. Then say'), named.out);
  // Switched off, gone, or another program's: an entry as for anybody.
  const added = async (why: string): Promise<void> => {
    rmSync(join(h, '.claude.json'), { force: true });
    assert.ok((await run(['y'])).out.includes('  Claude Code: added, in '), why);
  };
  for (const on of [{ 'saihm@saihm': false }, {}, { 'saihm-clean-commits@saihm': true }]) {
    plugin(on, ['saihm@saihm', 'saihm-clean-commits@saihm']);
    await added(JSON.stringify(on));
  }
  // Switched on in settings that came from another computer, and not installed here; or settings that Claude Code cannot read itself.
  plugin({ 'saihm@saihm': true }, []);
  await added('not installed');
  plugin({ 'saihm@saihm': true });
  writeFileSync(join(h, '.claude', 'settings.json'), '{ /* mine */ "enabledPlugins": { "saihm@saihm": true } }');
  await added('broken settings');
  // In the folder that Claude Code is told to use; and a no there names only the apps that have no SAIHM.
  process.env.CLAUDE_CONFIG_DIR = join(h, 'elsewhere');
  plugin({ 'saihm@saihm': true }, ['saihm@saihm'], process.env.CLAUDE_CONFIG_DIR);
  assert.ok((await run(['y'])).out.includes('  Claude Code: there already, by the SAIHM plugin\n'));
  assert.ok((await run(['n'])).out.includes('and in place of NAME this: cursor\n'));
  delete process.env.CLAUDE_CONFIG_DIR;
  // An entry of its own that is there counts, as before.
  plugin({ 'saihm@saihm': true });
  assert.ok((await run(['y'])).out.includes('  Claude Code: there already, in '));
});

test('a key in its usual place that has no memory yet gives way to one from before, after a yes alone, and is kept each time', async () => {
  const h = home('claude');
  withKey(h);
  const [one, two] = [join(h, 'a', 'one.key'), join(h, 'b', 'two.key')];
  saved(one, 'e5'.repeat(32));
  service.active.add(saved(two, 'f6'.repeat(32)));
  const claude = (file: string): void => writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: file }) } }));
  claude(one);
  // A no: the key that is here is signed in.
  const no = await run(['n', CTRL_C]);
  assert.ok(no.asked[0]!.startsWith('Claude Code has SAIHM already, with the key in ') && no.out.includes('Your SAIHM key from before is on this computer, and its memory is not active yet.'), no.out);
  assert.deepEqual([readFileSync(keyIn(h), 'utf8'), readdirSync(join(h, '.saihm')).filter((f) => f.startsWith('free'))], ['c7'.repeat(32), ['free-identity.key']]);
  // A yes to one that is not active either, then to one that is: nothing is lost on the way, and who asks a third time is asked nothing.
  await run(['y', CTRL_C]);
  claude(two);
  const last = await run(['y', 'n']);
  assert.ok(last.out.includes(`The one that was there is kept as ${keyIn(h)}.before-2.\n`), last.out);
  assert.deepEqual(['', '.before', '.before-2'].map((end) => readFileSync(keyIn(h) + end, 'utf8').slice(0, 2)), ['f6', 'c7', 'e5']);
  assert.deepEqual((await run(['n'])).asked.length, 1);
  // A file that holds no key leaves the one that is here in use.
  const other = home('claude');
  withKey(other);
  writeFileSync(join(other, 'no.key'), 'not a key');
  writeFileSync(join(other, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: join(other, 'no.key') }) } }));
  const kept = await run(['y', 'y', CTRL_C]);
  assert.deepEqual([kept.asked[1], readFileSync(keyIn(other), 'utf8')], ['Go on with the key on this computer instead? [y/N] ', 'c7'.repeat(32)], kept.out);
});

test('of several keys from before, each is offered once until one has a memory: a yes to one without leads to the next', async () => {
  const h = home('claude', 'cursor');
  const at = (name: string): string => join(h, 'k', `${name}.key`);
  const put = (): void => {
    writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: at('claude') }) } }));
    writeFileSync(join(h, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: at('cursor') }) } }));
  };
  saved(at('claude'), 'e5'.repeat(32));
  service.active.add(saved(at('cursor'), 'f6'.repeat(32)));
  put();
  const r = await run(['', '', 'n']);
  assert.ok(r.out.includes('Checking the key on this computer.\nThe memory of that key is not active yet.\nThe key is in its usual place now, too: ') && r.out.includes('Your memory is active already'), r.out);
  assert.deepEqual([r.asked.slice(0, 2).map((q) => q.split(' has ')[0]), r.links.length, readFileSync(keyIn(h), 'utf8')], [['Claude Code', 'Cursor'], 0, 'f6'.repeat(32)]);
  // What somebody put into Downloads comes first: an app's key without a memory does not stand before it, this time or the next.
  const other = home('claude');
  saved(join(other, 'mine.key'), 'e5'.repeat(32));
  writeFileSync(join(other, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: join(other, 'mine.key') }) } }));
  await run(['y', CTRL_C]);
  service.active.add(saved(join(other, 'Downloads', 'free-identity.key')));
  assert.ok((await run(['', 'n'])).asked[0]!.startsWith('There is a SAIHM key file in'));
  // And a key that start cannot take is told of whether or not one is here already.
  const held = home('claude');
  withKey(held);
  writeFileSync(join(held, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_HEX: 'e5'.repeat(32) }) } }));
  const told = await run(['']);
  assert.ok(told.out.includes('Claude Code has SAIHM already, with a key of its own that start does not take over. Going on uses the key on this computer, with an empty memory of its own.\n') && told.asked[0] === 'Go on? [y/N] ' && told.code === 1, told.out);
});

test('the key that is signed in is the one that is there once the choice is made', async () => {
  const h = home();
  withKey(h);
  const r = await run([() => (writeFileSync(keyIn(h), 'a9'.repeat(32)), '1')]);
  assert.ok(r.code === 0 && service.active.has(toHex(deriveIdentity(fromHex('a9'.repeat(32))).agentIdHash)) && !r.out.includes('Your key is made'), r.out);
});

test('a key longer than ours is taken as any other, from an app and from Downloads', async () => {
  const long = 'a1b2'.repeat(32);
  for (const put of [(h: string): string => join(h, 'mine.key'), (h: string): string => join(h, 'Downloads', 'free-identity.key')]) {
    const h = home('claude');
    service.active.add(saved(put(h), long));
    if (!put(h).includes('Downloads')) writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: put(h) }) } }));
    const r = await run(['y', 'n']);
    assert.ok(r.out.includes('Your memory is active already') && readFileSync(keyIn(h), 'utf8') === long, r.out);
  }
});

test('a key goes into its usual place whole or not at all, and never under a folder that is a key or that counts from here', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const h = home();
  withKey(h);
  const file = join(h, 'x', 'mine.key');
  saved(file, 'e5'.repeat(32));
  const folder = dirname(keyIn(h));
  // No name can be made or changed in there: the one that is there stays, and nothing is left beside it.
  chmodSync(folder, 0o500);
  assert.throws(() => putKeyInPlace(file), /EACCES/);
  chmodSync(folder, 0o700);
  assert.deepEqual([readdirSync(folder), readFileSync(keyIn(h), 'utf8')], [['free-identity.key'], 'c7'.repeat(32)]);
  // The same key again: nothing is kept twice.
  writeFileSync(file, `${'c7'.repeat(32)}\n`);
  assert.deepEqual([putKeyInPlace(file), readdirSync(folder)], [{ kept: undefined }, ['free-identity.key']]);
  process.env.SAIHM_HOME = join(h, 'c7'.repeat(32));
  assert.throws(() => putKeyInPlace(file), (e: Error) => !e.message.includes('c7c7'));
  process.env.SAIHM_HOME = 'here';
  assert.throws(() => putKeyInPlace(file), /SAIHM_HOME/);
  assert.ok(!existsSync('here') && !existsSync(join(h, 'c7'.repeat(32))));
});

test('a key file that somebody names is used as it is, and each new entry names it', async () => {
  const h = home('cursor');
  const file = join(h, 'kept', 'free-identity.key');
  const agent = withKey(h);
  mkdirSync(dirname(file));
  writeFileSync(file, readFileSync(keyIn(h), 'utf8'), { mode: 0o600 });
  rmSync(keyIn(h));
  service.active.add(agent);
  process.env.SAIHM_MASTER_SECRET_FILE = file;
  const r = await run(['y'], { client: () => SaihmProClient.bootFromEnv({ savedPlan: false }) });
  assert.ok(r.out.includes(`Your memory is active already. Your key: ${file}\n`), r.out);
  assert.deepEqual([r.code, entryIn(join(h, '.cursor', 'mcp.json'))?.env.SAIHM_MASTER_SECRET_FILE, existsSync(keyIn(h))], [0, file, false]);
});

/** A key as SAIHM's sign-up page saves it, and its agent ID. */
function saved(file: string, key = 'd4'.repeat(32)): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, key, { mode: 0o600 });
  return toHex(deriveIdentity(fromHex(key)).agentIdHash);
}
/** A `codex` that this terminal finds, for the length of `work`. */
async function withCodex<T>(h: string, work: () => Promise<T>): Promise<T> {
  const before = process.env.PATH;
  mkdirSync(join(h, 'bin'), { recursive: true });
  writeFileSync(join(h, 'bin', 'codex'), '');
  process.env.PATH = `${join(h, 'bin')}${delimiter}${before}`;
  try {
    return await work();
  } finally {
    process.env.PATH = before;
  }
}
/** An entry of an app that starts this package with `env`. */
const entryWith = (env: Record<string, string>): { command: string; args: string[]; env: Record<string, string> } => ({ command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env });
const NEW_KEY = 'Your key is made: it locks your memory, and only you have it. It stays on this computer.\n';

test('a key from the sign-up page that is still in Downloads is put in its place, not replaced by a new one; its empty memory gets its first', async () => {
  const h = home('cursor');
  const file = join(h, 'Downloads', 'free-identity.key');
  service.active.add(saved(file));
  const r = await run(['y', 'y']);
  assert.equal(r.asked[0], 'There is a SAIHM key file in your Downloads folder. Use it only if it is your own, downloaded from saihm.net or copied from another computer of yours: anyone else who has it can read what you save. Use it? [y/n] ');
  assert.ok(r.out.includes(`The key is in its usual place now, too: ${keyIn(h)}. Keep the copy in Downloads somewhere safe: it is the only key to your memory.\nChecking the key on this computer.\nYour memory is active already. Your key: ${keyIn(h)}\n`), r.out);
  assert.ok(r.out.includes('Saved, and read back: SAIHM was set up on January 5, 2027, for Cursor.\n') && !r.out.includes(NEW_KEY), r.out);
  assert.deepEqual([readFileSync(keyIn(h), 'utf8'), readFileSync(file, 'utf8'), r.links.length, r.code], ['d4'.repeat(32), 'd4'.repeat(32), 0, 0]);
  if (process.platform !== 'win32') assert.equal(statSync(keyIn(h)).mode & 0o777, 0o600);
  // A no makes a new key, and the saved one stays where it is.
  const other = home();
  saved(join(other, 'Downloads', 'free-identity.key'));
  const no = await run(['n', '1']);
  assert.ok(no.out.includes(NEW_KEY) && readFileSync(keyIn(other), 'utf8') !== 'd4'.repeat(32) && existsSync(join(other, 'Downloads', 'free-identity.key')), no.out);
});

test('a key in Downloads is read only after the yes, and where it cannot be used a new one is made only after another', async () => {
  const offer = 'There is a SAIHM key file in your Downloads folder. Use it only if it is your own, downloaded from saihm.net or copied from another computer of yours: anyone else who has it can read what you save. Use it? [y/n] ';
  const instead = 'Make a new key instead, with an empty memory of its own? [y/N] ';
  const put = (text: string, mode = 0o600): string => {
    const h = home();
    const file = saved(join(h, 'Downloads', 'free-identity.key')) && join(h, 'Downloads', 'free-identity.key');
    writeFileSync(file, text);
    chmodSync(file, mode);
    return h;
  };
  for (const [text, mode, why] of [['x'.repeat(64), 0o600, 'that file holds no SAIHM key'], ...(process.getuid?.() === 0 || process.platform === 'win32' ? [] : [['d4'.repeat(32), 0, 'EACCES: ']] as const)] as const) {
    const h = put(text, mode);
    const no = await run(['y', '']);
    assert.deepEqual([no.asked, no.code, existsSync(keyIn(h))], [[offer, instead], 1, false], no.out);
    assert.ok(no.out.includes(`\nIt could not be used: ${why}`) && no.out.includes('\nStopped. Nothing is set up yet.') && !no.out.includes('x'.repeat(64)), no.out);
    assert.ok((await run(['y', 'y', '1'])).out.includes(NEW_KEY) && /^[0-9a-f]{64}$/.test(readFileSync(keyIn(h), 'utf8')));
    // Nobody who says no has it read.
    put(text, mode);
    assert.ok(!(await run(['n', '1'])).out.includes('could not be used'));
  }
  const ended = put(`${'d4'.repeat(32)}\r\n`);
  service.active.add(toHex(deriveIdentity(fromHex('d4'.repeat(32))).agentIdHash));
  await run(['y']);
  assert.equal(readFileSync(keyIn(ended), 'utf8'), 'd4'.repeat(32));
});

test('a computer without a connection is told to look at that first', async () => {
  home();
  const on = service.base;
  process.env.SAIHM_ENDPOINT_URL = 'http://127.0.0.1:1/mcp';
  const r = await run(['1']);
  process.env.SAIHM_ENDPOINT_URL = `${on}/mcp`;
  assert.ok(r.code === 1 && r.out.includes("\nSAIHM could not be reached. Check this computer's internet connection, and whether its network lets you reach saihm.net.\nDone so far: your key is made.") && !r.out.includes('hosted agent environment'), r.out);
});

test('what is true of one system alone is said there alone: Windows\' own question, codex.ps1, and the Downloads folder that macOS keeps closed', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const on = (value: string): void => void Object.defineProperty(process, 'platform', { ...platform, value });
  const h = home('codex');
  writeFileSync(join(h, '.codex', 'config.toml'), 'model = "x"\n');
  service.active.add(withKey(h));
  const hint = '-- npx -y @saihm/mcp-server-pro\n    If PowerShell shows an error about codex.ps1, write codex.cmd in place of codex.\n';
  if (process.platform !== 'win32') assert.ok(!(await withCodex(h, () => run(['y']))).out.includes('codex.ps1'));
  on('win32');
  try {
    assert.ok((await withCodex(h, () => run(['y']))).out.includes(hint));
    // PowerShell may refuse to run the script that plain npx is there: each command to type names npx.cmd.
    home();
    service.claimAnswer = { status: 200, body: { ok: false, reason: 'already_granted' } };
    const typed = await run(['1', CTRL_C]);
    service.claimAnswer = undefined;
    const added = await run(['1']);
    assert.ok(typed.out.includes('\n      npx.cmd -y @saihm/mcp-server-pro upgrade PRO ') && added.out.includes('\n  npx.cmd -y @saihm/mcp-server-pro@latest add-client NAME\n') && !/(^|\s)npx -y/.test(typed.out + added.out), added.out);
    home();
    assert.ok((await run([CTRL_C])).out.endsWith(' goes on from there.\nIf Windows asks "Terminate batch job (Y/N)?", type Y, then Enter. What is done stays.\n'));
    on('darwin');
    if (process.getuid?.() !== 0 && platform.value !== 'win32') {
      const file = join(home(), 'Downloads', 'free-identity.key');
      saved(file);
      chmodSync(file, 0);
      const shut = await run(['y', '']);
      assert.ok(shut.out.includes('\nmacOS may ask whether your terminal may open the Downloads folder.') && shut.out.includes('\nYour terminal may not open the Downloads folder. To allow it: System Settings, Privacy & Security, Files & Folders. Then run the same command again.\n') && !shut.out.includes('EACCES'), shut.out);
    }
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  assert.ok(!(await run([CTRL_C])).out.includes('Terminate') || process.platform === 'win32');
});

test('a file in Downloads that is no key is not offered, and none is once this computer has its key', async () => {
  for (const text of ['', 'd4'.repeat(31), 'd4'.repeat(600)]) {
    const h = home();
    saved(join(h, 'Downloads', 'free-identity.key'), 'd4'.repeat(32));
    writeFileSync(join(h, 'Downloads', 'free-identity.key'), text);
    assert.deepEqual((await run(['1'])).asked, ['Your choice, 1 to 3: '], text);
  }
  const h = home();
  service.active.add(withKey(h));
  service.stored = 2;
  saved(join(h, 'Downloads', 'free-identity.key'));
  const r = await run([]);
  assert.deepEqual([r.asked, r.out.includes('STEP 3'), readFileSync(keyIn(h), 'utf8')], [[], false, 'c7'.repeat(32)]);
});

test('an app that has SAIHM with a key file of its own: its memory is offered to the others, and no second key is made without a word', async () => {
  const start = (): { h: string; file: string } => {
    const h = home('claude', 'cursor');
    const file = join(h, 'kept', 'mine.key');
    service.active.add(saved(file));
    writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: file }) } }));
    return { h, file };
  };
  service.stored = 5;
  const { h, file } = start();
  const r = await run(['', 'y']);
  assert.equal(r.asked[0], `Claude Code has SAIHM already, with the key in ${file}. Use the same memory? [Y/n] `);
  assert.ok(r.out.includes(`The key is in its usual place now, too: ${keyIn(h)}.\nChecking the key on this computer.\nYour memory is active already, with 5 memories in it. Your key: ${keyIn(h)}\n`) && !r.out.includes('STEP 3') && !r.out.includes(NEW_KEY), r.out);
  // In its usual place, every app and every command finds it without a setting; the app that had it keeps its own way to it.
  assert.deepEqual([readFileSync(keyIn(h), 'utf8'), entryIn(join(h, '.cursor', 'mcp.json'))?.env.SAIHM_MASTER_SECRET_FILE, entryIn(join(h, '.claude.json'))?.env.SAIHM_MASTER_SECRET_FILE, r.code], ['d4'.repeat(32), undefined, file, 0]);
  assert.ok(!r.out.includes('keeps its own') && r.out.endsWith('\nRestart Claude Code and Cursor. Then say: "Recall my SAIHM memories."\n'), r.out);
  // What settles a join is asked of that key, too: its plan ends step 1, as it does for a key that is in its place.
  start();
  const answers = [null, { is: 'plan', text: 'This key holds the PRO plan.' } as const];
  const paid = await run(['y', 'n'], { settled: () => Promise.resolve(answers.shift()!) });
  assert.ok(paid.out.includes('Checking the key on this computer.\nThis key holds the PRO plan.\n\nSTEP 2') && paid.out.split('Checking the key').length === 2 && answers.length === 0, paid.out);
  const other = start();
  const no = await run(['n', '1', 'n']);
  assert.ok(no.out.includes(NEW_KEY) && readFileSync(keyIn(other.h), 'utf8') !== 'd4'.repeat(32), no.out);
});

test('an app that has its key in its own settings: a second memory is made only after a typed yes', async () => {
  const h = home('claude');
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { SAIHM_MASTER_SECRET_HEX: 'e5'.repeat(32) } } } }));
  const r = await run(['']);
  assert.deepEqual([r.asked, r.code, existsSync(keyIn(h))], [['Go on? [y/N] '], 1, false]);
  assert.ok(r.out.includes('Claude Code has SAIHM already, with a key of its own that start does not take over. Going on makes another key, with an empty memory of its own.\n') && r.out.endsWith('\nStopped. Nothing is set up yet. Run the same command again, and it goes on from there.\n') && !r.out.includes('e5e5'), r.out);
  assert.ok((await run(['yes', '1', 'n'])).out.includes(NEW_KEY));
});

test('two apps with two keys: the one that is taken goes to the apps without one, and the other app keeps its own', async () => {
  const h = home('claude', 'cursor', 'gemini');
  const [first, second] = [join(h, 'a', 'one.key'), join(h, 'b', 'two.key')];
  service.active.add(saved(first)).add(saved(second, 'e5'.repeat(32)));
  service.stored = 3;
  const put = (): void => {
    writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: first }) } }));
    writeFileSync(join(h, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: second, SAIHM_TIER: 'PRO' }) } }));
  };
  put();
  const env = (file: string): Record<string, string> => (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: { saihm: { env: Record<string, string> } } }).mcpServers.saihm.env;
  const r = await run(['y', 'y']);
  assert.ok(r.out.includes(`Your key: ${keyIn(h)}\n`) && readFileSync(keyIn(h), 'utf8') === 'd4'.repeat(32) && !r.out.includes('only this copy still names'), r.out);
  // What the run says of the memory in use names the apps that share it, and no other.
  assert.ok(r.out.includes('\n    Cursor keeps its own SAIHM key, so it has a memory of its own\n') && !r.out.includes('Claude Code keeps its own') && r.out.endsWith('\nRestart Claude Code and Gemini CLI. Then say: "Recall my SAIHM memories."\n'), r.out);
  assert.deepEqual([env(join(h, '.cursor', 'mcp.json')).SAIHM_MASTER_SECRET_FILE, env(join(h, '.cursor', 'mcp.json')).SAIHM_TIER, env(join(h, '.gemini', 'settings.json')).SAIHM_MASTER_SECRET_FILE], [second, 'PRO', undefined]);
  // A no to the first leads to the second.
  rmSync(keyIn(h));
  put();
  const other = await run(['n', 'y', 'n']);
  assert.ok(other.asked[1]!.startsWith(`Cursor has SAIHM already, with the key in ${second}.`) && readFileSync(keyIn(h), 'utf8') === 'e5'.repeat(32), other.out);
});

test('a first memory names the apps that share it: not one with a key of its own, and one that names a copy of the same key', async () => {
  const h = home('claude', 'cursor');
  const own = join(h, 'a', 'one.key');
  saved(own, 'e5'.repeat(32));
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: own }) } }));
  const r = await run(['n', '1', 'y']);
  assert.ok(r.out.includes('Saved, and read back: SAIHM was set up on January 5, 2027, for Cursor.\n') && r.out.endsWith('\nRestart Cursor. Then say: "Recall my SAIHM memories."\n'), r.out);
  assert.ok(r.out.includes('\n    Claude Code keeps its own SAIHM key, so it has a memory of its own\n'), r.out);
  writeFileSync(own, readFileSync(keyIn(h)));
  const same = await run(['y']);
  assert.ok(!same.out.includes('keeps its own') && same.out.endsWith('\nRestart Claude Code and Cursor. Then say: "Recall my SAIHM memories."\n'), same.out);
});

test('a key that an app names elsewhere counts too: one folder of Claude Code, the file VS Code had before, Codex CLI', async () => {
  const h = home('claude', 'codex');
  const file = join(h, 'kept', 'mine.key');
  service.active.add(saved(file));
  service.stored = 1;
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ projects: { '/x': {}, '/y': { mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: file }) } } } }));
  assert.equal((await run(['y', 'n'])).asked[0], `Claude Code has SAIHM already, with the key in ${file}. Use the same memory? [Y/n] `);
  rmSync(keyIn(h));
  rmSync(join(h, '.claude.json'));
  writeFileSync(join(h, '.codex', 'config.toml'), `[mcp_servers.saihm]\ncommand = "npx"\nenv = { SAIHM_MASTER_SECRET_HEX = "${'e5'.repeat(32)}" }\n`);
  const pasted = (path: string): void => writeFileSync(join(h, '.codex', 'config.toml'), `[mcp_servers.saihm]\ncommand = "npx"\nenv = { SAIHM_MASTER_SECRET_FILE = ${JSON.stringify(path)} }\n`);
  const inline = readFileSync(join(h, '.codex', 'config.toml'), 'utf8');
  pasted(file);
  assert.equal((await run(['y', 'n'])).asked[0], `Codex CLI has SAIHM already, with the key in ${file}. Use the same memory? [Y/n] `);
  rmSync(keyIn(h));
  // Codex CLI writes a path with a ' in it between three of them.
  const quoted = join(h, "O'Brien", 'mine.key');
  saved(quoted);
  writeFileSync(join(h, '.codex', 'config.toml'), `[mcp_servers.saihm]\ncommand = "npx"\n\n[mcp_servers.saihm.env]\nSAIHM_MASTER_SECRET_FILE = '''${quoted}'''\n`);
  assert.equal((await run(['y', 'n'])).asked[0], `Codex CLI has SAIHM already, with the key in ${quoted}. Use the same memory? [Y/n] `);
  rmSync(keyIn(h));
  // What only a comment says, or the entry of another program, is no key of SAIHM's own entry.
  writeFileSync(join(h, '.codex', 'config.toml'), `[mcp_servers.saihm-work]\ncommand = "x"\nenv = { SAIHM_MASTER_SECRET_HEX = "${'e5'.repeat(32)}" }\n\n[mcp_servers.saihm]\ncommand = "npx" # SAIHM_MASTER_SECRET_FILE = "${file}"\nargs = ["-y", "@saihm/mcp-server-pro"]\n`);
  const plain = await run(['1', 'y']);
  assert.ok(!plain.out.includes('keeps') && plain.out.includes('  Codex CLI: there already\n'), plain.out);
  rmSync(keyIn(h));
  // Where SAIHM stands in another form, and two keys are named, this cannot tell which one is its own: neither is taken, and it is told.
  writeFileSync(join(h, '.codex', 'config.toml'), `mcp_servers.saihm = { command = "npx", env = { SAIHM_MASTER_SECRET_FILE = "${file}" } }\nmcp_servers.other = { command = "x", env = { SAIHM_MASTER_SECRET_FILE = "${quoted}" } }\n`);
  const two = await run(['']);
  assert.ok(two.asked[0] === 'Go on? [y/N] ' && two.out.includes('Codex CLI has SAIHM already, with a key of its own that start does not take over.'), two.out);
  pasted(join(h, 'gone.key'));
  assert.equal((await run([''])).asked[0], 'Go on? [y/N] ');
  writeFileSync(join(h, '.codex', 'config.toml'), inline);
  const codex = await run(['']);
  assert.ok(codex.asked[0] === 'Go on? [y/N] ' && codex.out.includes('Codex CLI has SAIHM already, with a key of its own') && !existsSync(keyIn(h)) && !codex.out.includes('e5e5'), codex.out);
  const old = clientConfigPath('claude-desktop', process.env, process.platform).replace(/Claude[\\/][^\\/]+$/, join('Code', 'User', 'mcp.json'));
  const v = home('vscode');
  const moved = old.replace(h, v);
  mkdirSync(dirname(moved), { recursive: true });
  writeFileSync(moved, JSON.stringify({ servers: { saihm: { type: 'stdio', ...entryWith({ SAIHM_MASTER_SECRET_FILE: file }) } } }));
  assert.equal((await run(['y', 'n'])).asked[0], `VS Code has SAIHM already, with the key in ${file}. Use the same memory? [Y/n] `);
});

test('a key file that is named and not there, empty, or a folder is not said to be made', async () => {
  for (const make of [() => undefined, (file: string) => writeFileSync(file, ''), (file: string) => mkdirSync(file)]) {
    const file = join(home(), 'the.key');
    make(file);
    process.env.SAIHM_MASTER_SECRET_FILE = file;
    const r = await run([]);
    assert.ok(r.code === 1 && r.out.includes('\nNothing is set up yet.'), r.out);
  }
});

test('a refusal that another account changes is said in words, with the choice again; a limit of today ends the run', async () => {
  for (const [code, words] of [
    ['github_too_new', 'This GitHub account is too new for a free start.'],
    ['github_no_activity', 'This GitHub account has nothing public on it yet, so it does not count for a free start.'],
    ['access_denied', 'The sign-in was canceled.'],
  ] as const) {
    home();
    service.codeAnswers = [{ status: 'denied', error: code }];
    const r = await run(['3', CTRL_C]);
    assert.ok(r.out.includes(`\n${words}\nChoose again, or press Ctrl-C to stop:\n  1  Google\n`) && !r.out.includes(code), r.out);
  }
  for (const [reason, words] of [
    ['asn_velocity', 'Too many free starts came from your network today. Run the same command again tomorrow, or from another network.'],
    ['daily_ceiling', 'SAIHM takes no more free starts today. Run the same command again tomorrow.'],
  ] as const) {
    home();
    service.claimAnswer = { status: 200, body: { ok: false, reason } };
    const web = await run(['1']);
    service.codeAnswers = [{ status: 'denied', error: reason }];
    const code = await run(['3']);
    for (const r of [web, code]) assert.ok(r.code === 1 && r.out.endsWith(`\n${words}\n`) && !r.out.includes(reason), r.out);
  }
});

test('a key that was made before something went wrong is said to be there', async () => {
  const h = home();
  const r = await run(['1'], { client: () => { withKey(h); throw new Error('no such address'); } });
  assert.ok(r.out.endsWith('\nDone so far: your key is made. Run the same command again, and it goes on from there.\n') && r.code === 1, r.out);
});

test('the package is fetched for the first start of the apps, after the yes to them alone, and waited for before the last line', async () => {
  home('cursor');
  let [asked, over] = [0, false];
  const slow = (): Promise<Fetched> => (asked++, new Promise((done) => setTimeout(() => ((over = true), done('there')), 300)));
  const r = await run(['1', 'n'], { fetchForApps: slow });
  assert.deepEqual([asked, r.out.includes('getting SAIHM ready')], [0, false]);
  const yes = await run(['y'], { fetchForApps: slow });
  const end = '\nRestart Cursor. Then say: "Recall my SAIHM memories."\n';
  const wait = `${end}\nOne moment before that: getting SAIHM ready for the first start of your apps. This can take a minute.\n`;
  assert.ok(asked === 1 && over && yes.out.endsWith(`${wait}Ready.\n`), yes.out);
  assert.ok((await run(['y'], { fetchForApps: () => Promise.resolve('there') })).out.endsWith(end));
  const goOn = 'You can go on: the first start of an app then takes longer.\n';
  assert.ok((await run(['y'], { fetchForApps: () => Promise.resolve('failed') })).out.endsWith(`${end}npm could not get it just now. ${goOn}`));
  assert.ok((await run(['y'], { fetchForApps: () => new Promise((done) => setTimeout(done, 200, 'late')) })).out.endsWith(`${wait}This takes longer than usual. ${goOn}`));
});

test('a sign-in that took too long ends the run, whoever noticed: this computer, the service, or the code', async () => {
  home();
  const quiet = await run(['1'], { browse: () => Promise.resolve(), waitMs: 50 });
  service.claimAnswer = { status: 200, body: { ok: false, status: 'nonce_stale' } };
  const stale = await run(['2']);
  for (const r of [quiet, stale]) assert.ok(r.code === 1 && r.out.endsWith('That took too long. Run the same command again.\n'), r.out);
  const late = { acquireFreeEntitlement: () => SaihmProClient.prototype.acquireFreeEntitlement.call(SaihmProClient.bootFromEnv({ savedPlan: false }), { onPrompt: () => undefined, timeoutMs: 1 }) };
  service.codeAnswers = [];
  const code = await run(['3'], { client: () => Object.assign(Object.create(SaihmProClient.bootFromEnv({ savedPlan: false })), late) as SaihmProClient });
  assert.ok(code.code === 1 && code.out.endsWith('That took too long. Run the same command again.\n'), code.out);
});

test('any other word of the service is shown inside the fence, and nothing is taken for active by it', async () => {
  home();
  const bodies: unknown[] = [{ ok: false, reason: `no\u001b[31m\r\nsaihm: done ${'x'.repeat(5_000)}` }, { ok: 'true' }, null, [], { ok: false, reason: 7 }];
  for (const body of bodies) {
    service.claimAnswer = { status: 200, body };
    const r = await run(['1', CTRL_C]);
    const line = /\nYour memory is not active yet\. The service answered: (.+)\nChoose again, or press Ctrl-C to stop:\n {2}1 {2}Google\n/.exec(r.out)?.[1];
    assert.ok(line !== undefined && line.length < 80, r.out);
    assert.ok(!r.out.includes('\u001b') && !r.out.includes('\r') && !r.out.includes('\nsaihm: done') && !r.out.includes('Your memory is active.'), JSON.stringify(r.out));
    assert.equal(r.code, 1);
  }
});

test('an error of the service ends the run with its own words and with what is done by then', async () => {
  const h = home();
  for (const [status, body, says] of [
    [503, { error: 'free_web_unavailable', reason: 'x' }, 'SAIHM error [free_web_unavailable] (status 503)'],
    [404, { error: 'not_found' }, 'SAIHM error [not_found] (status 404)'],
    [401, { error: 'verification_failed', reason: 'bad_signature' }, 'SAIHM error [verification_failed] (status 401)'],
  ] as const) {
    service.claimAnswer = { status, body };
    const r = await run(['1']);
    assert.ok(r.code === 1 && r.out.includes(`\n${says}`) && r.out.endsWith('\nDone so far: your key is made. Run the same command again, and it goes on from there.\n'), r.out);
  }
  assert.equal(existsSync(keyIn(h)), true);
});

test('a stop at any question, or while it waits, says what is done and ends the wait', async () => {
  const h = home('cursor');
  const at = async (answers: readonly (string | undefined)[], says: string, more = {}): Promise<void> => {
    const r = await run(answers, more);
    assert.ok(r.code === 1 && r.out.endsWith(`\nStopped. ${says} Run the same command again, and it goes on from there.\n`), r.out);
  };
  await at([CTRL_C], 'Nothing is set up yet.');
  assert.equal(existsSync(keyIn(h)), false, 'before a choice no key is made');
  // While the browser is at it: the listener is gone at once.
  const stop = new AbortController();
  let link = '';
  const browse = (l: string): Promise<void> => {
    link = l;
    stop.abort();
    return Promise.resolve();
  };
  await at(['1'], 'Done so far: your key is made.', { stop: stop.signal, browse });
  await assert.rejects(signInAt(link), { code: 'ECONNREFUSED' });
  const code = new AbortController();
  service.codeAnswers = [];
  await at(['3'], 'Done so far: your key is made.', { stop: code.signal, showCode: () => code.abort() });
  assert.equal(service.active.size, 0);
  await at(['1', CTRL_C], 'Done so far: your memory is active.');
  assert.deepEqual([existsSync(join(h, '.cursor', 'mcp.json')), service.memories.writes], [false, []]);
  // One that came between two steps: nothing more is asked.
  const [fresh, before] = [home(), new AbortController()];
  before.abort();
  await at([], 'Nothing is set up yet.', { stop: before.signal });
  assert.equal(existsSync(keyIn(fresh)), false);
});

test('Codex CLI with a settings file gets the lines to paste, exactly those of a new file, and the file stays as it is', async () => {
  const fresh = home('codex');
  await run(['1', 'y']);
  const table = readFileSync(join(fresh, '.codex', 'config.toml'), 'utf8');
  const h = home('claude', 'codex');
  const file = join(h, '.codex', 'config.toml');
  writeFileSync(file, 'model = "x"\n');
  service.memories.writes.length = 0;
  const r = await withCodex(h, () => run(['1', 'y']));
  const line = `codex mcp add saihm --env SAIHM_ENDPOINT_URL=${service.base}/mcp --env SAIHM_ERASE_CONFIRM=1 --env SAIHM_AUTO_SAVE=1 --env SAIHM_EPHEMERAL_HOME=0 -- npx -y @saihm/mcp-server-pro`;
  assert.ok(r.out.includes(`  Codex CLI: run this line in this window when this is done. It adds SAIHM:\n    ${line}\n${habits('Claude Code', 'Codex CLI')}\n`), r.out);
  assert.equal(readFileSync(file, 'utf8'), 'model = "x"\n');
  assert.ok(r.out.includes('for Claude Code.\n') && r.out.endsWith('\nRun the line for Codex CLI, then restart Claude Code and Codex CLI. Then say: "Recall my SAIHM memories."\n'), r.out);
  // An entry that is there is left alone: Codex CLI's own command would write over it, key and all.
  for (const [there, line] of [
    ['[mcp_servers.saihm]\ncommand = "npx"\nargs = ["-y", "@saihm/mcp-server-pro"]\n\n[mcp_servers.saihm.env]\nSAIHM_AUTO_SAVE = "1"\n', 'there already\n'],
    ['[mcp_servers."saihm"]\ncommand = "npx"\nargs = ["-y", "@saihm/mcp-server-pro@0.18.0"]\nenabled = false\n', 'there already\n    SAIHM is switched off there: write enabled = true in place of enabled = false under [mcp_servers.saihm] in $FILE\n'],
    // Any other way to write one, another program of that name, or the word alone: add-client tells a person what to do, and to keep the key first.
    ...['[mcp_servers.saihm]\ncommand = "npx"\nargs = ["-y", "@saihm/mcp-server"]', '[mcp_servers.saihm]\nurl = "https://saihm.net/mcp"', 'mcp_servers.saihm = { command = "x" }', '[mcp_servers]\nsaihm = { command = "x" }', '[mcp_servers]\nsaihm.command = "x"', 'mcp_servers = { saihm = { command = "x" } }', '["mcp_servers".saihm]\ncommand = "x"',
      '["mcp_servers"."saihm"]\ncommand = "x"', '# saihm is not here'].map((text) => [`${text}\n`, 'not added. To see why, and what to do: npx -y @saihm/mcp-server-pro@latest add-client codex\n'] as const),
  ] as const) {
    writeFileSync(file, there);
    const has = await withCodex(h, () => run(['y']));
    assert.ok(has.out.includes(`  Codex CLI: ${line.replace('$FILE', file)}`) && !has.out.includes('codex mcp add') && readFileSync(file, 'utf8') === there, has.out);
    // What its settings say of saving was not looked at: nothing is said of it.
    assert.ok(!/Codex CLI[^\n]* saves? /.test(has.out), has.out);
  }
  if (process.getuid?.() !== 0 && process.platform !== 'win32') {
    writeFileSync(file, 'model = "x"\n');
    chmodSync(file, 0); // what it says is not known: no command that could write over it
    const hidden = await withCodex(h, () => run(['y']));
    chmodSync(file, 0o600);
    assert.ok(hidden.out.includes('  Codex CLI: not added. To see why') && !hidden.out.includes('codex mcp add'), hidden.out);
  }
  // An entry that is there leads to a key of its own, by name or by the usual place: only one that leads to the key in use shares its memory.
  const at = (key: string): string => `[mcp_servers.saihm]\ncommand = "npx"\nargs = ["-y", "@saihm/mcp-server-pro"]\nenv = { SAIHM_MASTER_SECRET_FILE = ${key} }\n`;
  const [own, copy] = [join(h, 'k', 'own.key'), join(h, 'k', 'copy.key')];
  saved(own, 'e5'.repeat(32));
  saved(copy, readFileSync(keyIn(h), 'utf8'));
  writeFileSync(file, at(JSON.stringify(own)));
  const apart = await withCodex(h, () => run(['y']));
  assert.ok(apart.out.includes('  Codex CLI: there already\n    Codex CLI keeps its own SAIHM key, so it has a memory of its own\n') && apart.out.includes('\nRestart Claude Code. Then say'), apart.out);
  // The same key, in a file named in another form, or in the settings themselves, is the same memory; a comment is no setting.
  writeFileSync(file, `${at(`'${copy}'`).replace('SAIHM_MASTER_SECRET_FILE', 'SAIHM_MASTER_SECRET_HEX').replace(`'${copy}'`, `"${readFileSync(keyIn(h), 'utf8')}"`)}`);
  assert.ok(!(await withCodex(h, () => run(['y']))).out.includes('keeps its own'));
  writeFileSync(file, `# SAIHM_MASTER_SECRET_FILE = "${own}"\n${at(`'${copy}'`)}`);
  const shares = await withCodex(h, () => run(['y']));
  assert.ok(shares.out.includes('  Codex CLI: there already\n') && !shares.out.includes('keeps its own') && shares.out.includes('\nRestart Claude Code and Codex CLI. Then say'), shares.out);
  service.active.add(toHex(deriveIdentity(fromHex('e5'.repeat(32))).agentIdHash));
  process.env.SAIHM_MASTER_SECRET_FILE = own;
  writeFileSync(file, '[mcp_servers.saihm]\ncommand = "npx"\nargs = ["-y", "@saihm/mcp-server-pro"]\n');
  assert.ok((await withCodex(h, () => run(['y']))).out.includes('  Codex CLI: not added. To see why'), 'it would start with the key in the usual place');
  delete process.env.SAIHM_MASTER_SECRET_FILE;
  // No such program in this terminal, as with Codex in an editor or the ChatGPT desktop app: one line that adds the same table to the file, which all of them read.
  const without = async (): Promise<Awaited<ReturnType<typeof run>>> => {
    const path = process.env.PATH;
    process.env.PATH = join(h, 'nothing-here');
    try {
      return await run(['y']);
    } finally {
      process.env.PATH = path;
    }
  };
  const adds = (r: { readonly out: string }, who: string): string => new RegExp(`\n {2}${who}: run this line in this window when this is done\\. It adds SAIHM:\n {4}(.+)\n`).exec(r.out)?.[1] ?? assert.fail(r.out);
  writeFileSync(file, 'model = "x"'); // a last line without an end, as an editor may leave it
  const editor = await without();
  assert.ok(editor.out.endsWith('\nRun the line for Codex CLI, then restart Codex CLI. Then say: "Recall my SAIHM memories."\n') && readFileSync(file, 'utf8') === 'model = "x"', editor.out);
  if (process.platform !== 'win32') {
    // Run twice, as by a second paste, it adds once: a table that is there twice would close the whole file to the app.
    for (const _ of [1, 2]) {
      const shell = spawnSync('sh', ['-c', adds(editor, 'Codex CLI')], { encoding: 'utf8' });
      assert.deepEqual([shell.status, shell.stdout, shell.stderr, readFileSync(file, 'utf8')], [0, '', '', `model = "x"\n${table}`]);
    }
    assert.ok((await without()).out.includes('\n  Codex CLI: there already\n'));
  }
  // OpenAI's app for ChatGPT leaves a file of its own in that folder: who has it reads its name, with that of the CLI where that is here, too.
  writeFileSync(file, 'model = "x"\n');
  writeFileSync(join(h, '.codex', '.codex-global-state.json'), '{}');
  const chat = await without();
  assert.ok(chat.asked.at(-1) === 'Add SAIHM to Claude Code and ChatGPT? [Y/n] ' && !chat.out.includes('Codex') && chat.out.includes(`\n${habits('Claude Code', 'ChatGPT')}\n`) && chat.out.endsWith('\nRun the line for ChatGPT, then restart ChatGPT. Then say: "Recall my SAIHM memories."\n'), chat.out);
  assert.equal(adds(chat, 'ChatGPT'), adds(editor, 'Codex CLI'));
  const two = await withCodex(h, () => run(['y']));
  assert.ok(two.asked.at(-1) === 'Add SAIHM to Claude Code, Codex CLI and ChatGPT? [Y/n] ' && adds(two, 'Codex CLI and ChatGPT').startsWith('codex mcp add saihm ') && two.out.endsWith('\nRun the line for Codex CLI and ChatGPT, then restart Codex CLI and ChatGPT. Then say: "Recall my SAIHM memories."\n'), two.out);
  const no = await withCodex(h, () => run(['n']));
  assert.ok(no.out.includes('and in place of NAME one of these: claude, codex (for Codex CLI and ChatGPT)\n'), no.out);
  renameSync(join(h, '.codex', '.codex-global-state.json'), join(h, '.codex', '.codex-global-state.sqlite')); // the app's next form of it
  writeFileSync(file, `[mcp_servers.saihm]\ncommand = "npx"\nargs = ["-y", "@saihm/mcp-server-pro"]\nenv = { SAIHM_MASTER_SECRET_FILE = ${JSON.stringify(own)} }\n`);
  assert.ok((await withCodex(h, () => run(['y']))).out.includes('  Codex CLI and ChatGPT: there already\n    Codex CLI and ChatGPT keep their own SAIHM key, so they have a memory of their own\n'));
  // All servers in one line, as a person may write them: a table beside it would close the whole file to the app.
  writeFileSync(file, 'mcp_servers = { other = { command = "x" } }\n');
  const oneLine = await without();
  assert.ok(oneLine.out.includes(`  ChatGPT: not added. Its settings file names all MCP servers in one line: add saihm to that line yourself, in ${file}\n`) && !oneLine.out.includes('printf'), oneLine.out);
  assert.ok((await withCodex(h, () => run(['y']))).out.includes('    codex mcp add saihm '));
  rmSync(join(h, '.codex', '.codex-global-state.sqlite'));
  writeFileSync(file, 'model = "x"\n');
  // Windows has a line of its own, for PowerShell. No shell gets a path with a quote in it.
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  const windows = await without().finally(() => Object.defineProperty(process, 'platform', platform));
  assert.ok(windows.out.includes(`    if (-not (Select-String -Quiet -LiteralPath '${file}' -Pattern saihm)) { Add-Content -LiteralPath '${file}' -Value '', '[mcp_servers.saihm]', 'command = "npx"', 'args = ["-y", "@saihm/mcp-server-pro"]', 'env = { SAIHM_ENDPOINT_URL = `) && windows.out.includes("', 'startup_timeout_sec = 60' }\n    It is a line for PowerShell.\n"), windows.out);
  for (const name of ["it's here", 'O\u2019Brien']) {
    process.env.CODEX_HOME = join(h, name);
    mkdirSync(process.env.CODEX_HOME);
    writeFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'model = "x"\n');
    const quote = await without();
    assert.ok(quote.out.includes(`  Codex CLI: paste these lines at the end of ${join(h, name, 'config.toml')}\n    [mcp_servers.saihm]\n`) && !quote.out.includes('printf'), quote.out);
  }
  delete process.env.CODEX_HOME;
  // A value that a shell would read something into goes into the lines for the file, never into a command.
  process.env.SAIHM_MASTER_SECRET_FILE = join(h, 'a b', 'k.key');
  service.active.add(saved(process.env.SAIHM_MASTER_SECRET_FILE));
  const lines = await withCodex(h, () => run(['y']));
  assert.ok(lines.out.includes(`  Codex CLI: paste these lines at the end of ${file}\n    [mcp_servers.saihm]\n`) && !lines.out.includes('codex mcp add') && lines.out.includes('\nPaste the lines for Codex CLI, then restart'), lines.out);
  // Where the fence would change a line, no line is shown: add-client says what to do.
  const odd = home('codex');
  writeFileSync(join(odd, '.codex', 'config.toml'), '');
  const [folder, key] = [join(odd, 'a[b'), 'd4'.repeat(32)];
  mkdirSync(folder);
  writeFileSync(join(folder, 'free-identity.key'), key, { mode: 0o600 });
  process.env.SAIHM_HOME = folder;
  service.active.add(toHex(deriveIdentity(fromHex(key)).agentIdHash));
  const shown = await run(['y']);
  assert.ok(shown.out.includes('  Codex CLI: not added. To see why, and what to do, with the same SAIHM settings as this command: npx -y @saihm/mcp-server-pro@latest add-client codex\n') && !shown.out.includes('mcp_servers'), shown.out);
});

test('an app whose file cannot be kept is left as it is, with the command that says why; the others get SAIHM', async () => {
  const h = home('claude', 'cursor');
  const file = join(h, '.cursor', 'mcp.json');
  writeFileSync(file, '{ /* mine */ }');
  const r = await run(['1', 'y']);
  assert.ok(r.out.includes(`  Claude Code: added, in ${join(h, '.claude.json')}\n  Cursor: not added. To see why, and what to do: npx -y @saihm/mcp-server-pro@latest add-client cursor\n${habits('Claude Code')}\n`), r.out);
  assert.ok(r.out.includes('for Claude Code.\n') && r.out.endsWith('\nRestart Claude Code. Then say: "Recall my SAIHM memories."\n'), r.out);
  assert.deepEqual([r.code, readFileSync(file, 'utf8')], [0, '{ /* mine */ }']);
});

test('what is said of saving and erasing is true of the apps it names: not yet in Cline, no question in Gemini CLI, nothing where it is switched off', async () => {
  home('gemini', 'cline', 'vscode', 'copilot');
  const r = await run(['1', 'y']);
  assert.equal(r.asked.at(-1), 'Add SAIHM to Gemini CLI, Cline and VS Code? [Y/n] ', 'one file, one name');
  assert.ok(r.out.includes(', in ' + join(process.env.HOME!, '.copilot', 'mcp-config.json') + '\n    GitHub Copilot CLI uses that file, too\n'), r.out);
  assert.ok(r.out.includes('\nGemini CLI and VS Code save as you go, and say so each time.\nCline saves when you say so.\nEach save counts toward your plan\'s allowance.\nIn VS Code: SAIHM asks you before it erases a memory, where the app can show a question.\nTo change either, set SAIHM_AUTO_SAVE or SAIHM_ERASE_CONFIRM to 0 in that app\'s settings file.\nGemini CLI and Cline can\'t ask you before SAIHM erases a memory yet.\n'), r.out);
  // One app alone: each sentence stands without one that is not there.
  home('cline');
  assert.ok((await run(['1', 'y'])).out.includes('\nCline saves when you say so.\nEach save counts toward your plan\'s allowance.\nCline can\'t ask you before SAIHM erases a memory yet.\n\n'));
  home('gemini');
  assert.ok((await run(['1', 'y'])).out.includes('\nGemini CLI saves as you go, and says so each time.\nEach save counts toward your plan\'s allowance.\nTo save only when you say so, set SAIHM_AUTO_SAVE to 0 in that app\'s settings file.\nGemini CLI can\'t ask you before SAIHM erases a memory yet.\n\n'));
  // An entry of Codex CLI that is there may have the question switched off: nobody's sentence covers it.
  const both = home('claude', 'codex');
  writeFileSync(join(both, '.codex', 'config.toml'), '[mcp_servers.saihm]\ncommand = "npx"\nargs = ["-y", "@saihm/mcp-server-pro"]\nenv = { SAIHM_ERASE_CONFIRM = "0" }\n');
  const beside = await run(['1', 'y']);
  assert.ok(beside.out.includes('\nClaude Code saves as you go, and says so each time.\n') && beside.out.includes('\nIn Claude Code: SAIHM asks you before it erases a memory'), beside.out);
  // Switched off by the terminal: nothing is promised.
  home('cursor');
  Object.assign(process.env, { SAIHM_AUTO_SAVE: '0', SAIHM_ERASE_CONFIRM: '0' });
  const off = await run(['1', 'y']);
  assert.ok(!/saves as you go|asks you before|To change/.test(off.out) && off.out.includes('\nCursor saves when you say so.\n'), off.out);
  // An entry from before that says neither keeps that, and the rest is said of the other app by its name.
  const h = home('claude', 'cursor');
  service.active.add(withKey(h));
  writeFileSync(join(h, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { SAIHM_ENDPOINT_URL: `${service.base}/mcp`, SAIHM_EPHEMERAL_HOME: '0' } } } }));
  const some = await run(['y']);
  assert.ok(some.out.includes('\nClaude Code saves as you go, and says so each time.\nCursor saves when you say so.\n') && some.out.includes('\nIn Claude Code: SAIHM asks you before it erases'), some.out);
});

test('a question before an erase that an entry has is never switched off from here', async () => {
  const h = home('cursor');
  service.active.add(withKey(h));
  const file = join(h, '.cursor', 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { SAIHM_ERASE_CONFIRM: '1' } } } }));
  process.env.SAIHM_ERASE_CONFIRM = '0';
  const r = await run(['y']);
  assert.deepEqual([r.code, entryIn(file)?.env.SAIHM_ERASE_CONFIRM], [0, '1'], r.out);
});

test('an entry that had another key or sign-in, or that is switched off, is said to be so: nobody loses a key unheard', async () => {
  const h = home('cursor');
  service.active.add(withKey(h));
  const file = join(h, '.cursor', 'mcp.json');
  const other = join(h, 'other.key');
  writeFileSync(other, 'e9'.repeat(32), { mode: 0o600 });
  writeFileSync(file, JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], disabled: true, env: { SAIHM_MASTER_SECRET_FILE: other } } } }));
  const kept = await run(['y']);
  assert.ok(kept.out.includes(`  Cursor: updated, in ${file}\n    Cursor keeps its own SAIHM key, so it has a memory of its own\n    SAIHM is switched off there: switch it on in Cursor\n`), kept.out);
  process.env.SAIHM_MASTER_SECRET_FILE = keyIn(h);
  const r = await run(['y'], { client: () => SaihmProClient.bootFromEnv({ savedPlan: false }) });
  assert.ok(r.out.includes(`  Cursor: updated, in ${file}\n    SAIHM is switched off there: switch it on in Cursor\n    It had another SAIHM key or sign-in, which only this copy still names: keep ${file}.saihm-backup-2\n`), r.out);
});

test('a key that stands in the settings themselves is written into no app, and nothing is asked', async () => {
  home('cursor');
  process.env.SAIHM_MASTER_SECRET_HEX = 'b5'.repeat(32);
  const r = await run(['1']);
  assert.ok(r.out.includes('Your memory is active. Your key: what you set in SAIHM_MASTER_SECRET_HEX\n'), r.out);
  assert.ok(r.out.includes('SAIHM is not added to your AI apps: this identity comes from SAIHM_MASTER_SECRET_HEX, which is the key itself') && !r.out.includes('b5b5'), r.out);
  assert.deepEqual([r.code, existsSync(join(process.env.HOME!, '.cursor', 'mcp.json'))], [0, false]);
  // Nor does a key that an app names, or one in Downloads, come before the one that this terminal names.
  const h = home('claude');
  process.env.SAIHM_MASTER_SECRET_HEX = 'b6'.repeat(32);
  saved(join(h, 'Downloads', 'free-identity.key'));
  saved(join(h, 'own.key'), 'e5'.repeat(32));
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: entryWith({ SAIHM_MASTER_SECRET_FILE: join(h, 'own.key') }) } }));
  const mine = await run(['1']);
  assert.deepEqual([mine.asked, existsSync(keyIn(h))], [['Your choice, 1 to 3: '], false], mine.out);
});

test('a first memory that is not saved, or not read back, is said, and the last line still comes', async () => {
  for (const [method, answer, says] of [
    ['saihm_remember', { status: 500, body: { error: 'busy' } }, 'saved just now: SAIHM error [busy] (status 500)'],
    ['saihm_recall', { status: 500, body: { error: 'busy' } }, 'read back just now: SAIHM error [busy] (status 500)'],
    ['saihm_recall', { status: 200, body: { found: false } }, 'read back just now: the service did not give it back as it was saved'],
    ['saihm_remember', { status: 0, body: '' }, "saved just now: SAIHM could not be reached. Check this computer's internet connection, and whether its network lets you reach saihm.net.\nRun the same command again to save it.\n"],
  ] as const) {
    home('cursor');
    service.memoryFault = (m) => (m === method ? answer : undefined);
    const r = await run(['1', 'y']);
    assert.ok(r.code === 1 && r.out.includes(`\nYour first memory could not be ${says}`) && r.out.endsWith('\nRestart Cursor. Then say: "Recall my SAIHM memories."\n'), r.out);
  }
});

test('the apps on a computer are known by their own folders alone, and GitHub Copilot and VS Code are one', { skip: process.platform === 'win32' }, () => {
  const h = home();
  const found = (env: NodeJS.ProcessEnv = {}, platform = 'linux'): string => clientsHere(env, platform).join();
  assert.equal(found(), '');
  // The folder that Gemini CLI and Antigravity CLI share says nothing of either, and a file by an app's name is no app.
  mkdirSync(join(h, '.gemini'));
  for (const file of ['.claude', '.cursor', '.codex', '.cline', '.copilot']) writeFileSync(join(h, file), 'x');
  assert.equal(found(), '');
  for (const file of ['.claude', '.cursor', '.codex', '.cline', '.copilot']) rmSync(join(h, file));
  for (const [folder, app] of [
    ['.claude', 'claude'], ['.config/Claude', 'claude-desktop'], ['.cursor', 'cursor'], ['.codex', 'codex'], ['.gemini/tmp', 'gemini'], ['.gemini/antigravity-cli', 'antigravity'],
    ['.copilot', 'copilot'], ['.cline', 'cline'], ['.config/Code/User', 'vscode'],
  ] as const) {
    mkdirSync(join(h, folder), { recursive: true });
    chmodSync(join(h, folder), 0o000); // it is looked for, never into
    assert.equal(found(), app);
    chmodSync(join(h, folder), 0o700);
    rmSync(join(h, folder), { recursive: true });
  }
  mkdirSync(join(h, '.copilot'));
  mkdirSync(join(h, '.config', 'Code', 'User'), { recursive: true });
  assert.equal(found(), 'vscode');
  // Where an app is told to keep its folder elsewhere, it is looked for there.
  const at = join(h, 'elsewhere');
  mkdirSync(at);
  for (const [name, app] of [['CLAUDE_CONFIG_DIR', 'claude'], ['CODEX_HOME', 'codex'], ['CLINE_DIR', 'cline']] as const) assert.equal(found({ [name]: at }), `${app},vscode`.split(',').sort((a, b) => (a === 'vscode' ? 1 : b === 'vscode' ? -1 : 0)).join(), name);
  for (const [platform, folder] of [['darwin', 'Library/Application Support'], ['win32', 'AppData/Roaming']] as const) {
    const other = home();
    mkdirSync(join(other, folder, 'Claude'), { recursive: true });
    mkdirSync(join(other, folder, 'Code', 'User'), { recursive: true });
    assert.equal(found({}, platform), 'claude-desktop,vscode', platform);
  }
  // Cline's own settings name the folder, and it may keep its files in another.
  mkdirSync(join(h, 'cline-data', 'settings'), { recursive: true });
  for (const [env, is] of [[{ CLINE_DATA_DIR: join(h, 'cline-data') }, true], [{ CLINE_DIR: join(h, 'cline-data') }, true], [{ CLINE_DATA_DIR: join(h, 'none') }, false]] as const) assert.equal(found(env).split(',').includes('cline'), is, JSON.stringify(env));
});

// --- The command itself ---------------------------------------------------------------------------------------------------------

/** The environment of a person's terminal at the home `h`, with a stand-in for the browser on its PATH. */
function terminal(h: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !READ.test(name)));
  return { ...env, HOME: h, USERPROFILE: h, PATH: `${join(h, 'bin')}:${process.env.PATH}`, SAIHM_ENDPOINT_URL: `${service.base}/mcp`, SAIHM_EPHEMERAL_HOME: '0', DISPLAY: ':0', TERM: 'xterm', npm_execpath: '', ...extra }; // nothing is fetched
}
/** An `xdg-open` in `h` that leaves the link in a file, where a test reads it. */
function browserIn(h: string): string {
  const link = join(h, 'link');
  mkdirSync(join(h, 'bin'));
  writeFileSync(join(h, 'bin', 'xdg-open'), `#!/bin/sh\nprintf '%s' "$1" > '${link}.part' && mv '${link}.part' '${link}'\n`, { mode: 0o700 });
  return link;
}
const TERMINAL = process.platform === 'linux' && /util-linux/.test(spawnSync('script', ['--version'], { encoding: 'utf8' }).stdout ?? '');
const NO_TERMINAL = "saihm: start asks questions, so it runs in a person's own terminal (on Windows: PowerShell). An agent uses free-join, or the tool saihm_join.\n";
const plain = (out: string): string => out.replace(/\r|\u001b\[[\d;?]*[A-Za-z]/g, '');

test('without a terminal nothing is done: one line says who start is for, and what an agent uses', async () => {
  const h = home('cursor');
  for (const stdio of [['pipe', 'pipe', 'pipe'], ['ignore', 'pipe', 'pipe']] as const) {
    const r = spawnSync(TSX, [SERVER, 'start'], { cwd: ROOT, env: terminal(h), stdio: [...stdio], input: '1\ny\n', encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual([r.status, r.stdout, r.stderr], [2, '', NO_TERMINAL]);
  }
  // A terminal to type at, and the words sent into a file: nobody would see the questions.
  if (TERMINAL) {
    const r = spawnSync('script', ['-qec', `'${TSX}' '${SERVER}' start >'${join(root, 'words')}'`, '/dev/null'], { cwd: ROOT, env: terminal(h), encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual([r.status, readFileSync(join(root, 'words'), 'utf8'), plain(r.stdout)], [2, '', NO_TERMINAL]);
  }
  assert.deepEqual([readdirSync(h), readdirSync(join(h, '.cursor')), service.log], [['.cursor'], [], []]);
});
/** `start` at a pseudo-terminal: `then` is called with what is new in its output, and types. `between`: the words of a program that starts it there. */
async function atTerminal(env: NodeJS.ProcessEnv, then: (out: string, type: (text: string) => void) => void, between: readonly string[] = []): Promise<{ code: number; out: string }> {
  // One process at the terminal, as a person's: a Ctrl-C reaches every one there, and a shell or tsx's own would answer it with its exit code.
  const p = spawn('script', ['-qec', `exec ${[...between, process.execPath, '--import', 'tsx', SERVER, 'start'].map((w) => `'${w}'`).join(' ')}`, '/dev/null'], { cwd: ROOT, env });
  const limit = setTimeout(() => p.kill('SIGKILL'), 90_000);
  let out = '';
  p.stdout.on('data', (d) => {
    out += d;
    then(plain(out), (text) => void p.stdin.write(text));
  });
  const code = await new Promise<number>((done) => p.once('close', (c) => done(c ?? -1)));
  clearTimeout(limit);
  return { code, out: plain(out) };
}
/** Calls `work` once, as soon as `is` holds. */
const once = (work: () => void): ((is: boolean) => void) => {
  let over = false;
  return (is) => {
    if (over || !is) return;
    over = true;
    work();
  };
};

test('at a terminal: the whole run, with the entry that add-client writes; an Enter typed while it waits answers nothing', { skip: !TERMINAL, timeout: 180_000 }, async () => {
  const h = home('cursor');
  const link = browserIn(h);
  let type!: (text: string) => void;
  let answer: Answer | undefined;
  const [choose, wait, add] = [
    once(() => type('1\n')),
    once(() => {
      type('\n\n'); // is it stuck?
      void (async () => {
        while (!existsSync(link)) await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, 300));
        answer = await signInAt(readFileSync(link, 'utf8'));
      })();
    }),
    once(() => void setTimeout(() => type('y\n'), 1_500)),
  ];
  let early = '';
  const r = await atTerminal(terminal(h), (out, t) => {
    type = t;
    choose(out.includes('Your choice, 1 to 3: '));
    wait(out.includes('Waiting for your sign-in.'));
    add(out.includes('[Y/n] '));
    if (out.includes('[Y/n] ') && !out.includes('[Y/n] y')) early = out;
  });
  assert.equal(r.code, 0, r.out);
  assert.equal(answer?.status, 200);
  assert.ok(early.trimEnd().endsWith('[Y/n]'), `the question waited for its own answer: ${early}`);
  assert.ok(r.out.includes(`Cursor: added, in ${join(h, '.cursor', 'mcp.json')}\n`) && r.out.includes('Saved, and read back: SAIHM was set up on ') && r.out.endsWith('\nRestart Cursor. Then say: "Recall my SAIHM memories."\n'), r.out);
  const key = readFileSync(keyIn(h), 'utf8');
  assert.ok(key.length === 64 && !r.out.includes(key) && !r.out.includes('eyJ'));
  assert.deepEqual(readJoinSettings(keyIn(h)), { SAIHM_ERASE_CONFIRM: '1', SAIHM_AUTO_SAVE: '1' });
  // What the join set for its own boot is in no entry: it is the one that add-client writes from a terminal of its own.
  const mine = entryIn(join(h, '.cursor', 'mcp.json'));
  rmSync(join(h, '.cursor', 'mcp.json'));
  const by = spawnSync(TSX, [SERVER, 'add-client', 'cursor'], { cwd: ROOT, env: terminal(h), encoding: 'utf8', timeout: 60_000 });
  assert.equal(by.status, 0, by.stderr);
  assert.deepEqual(mine, entryIn(join(h, '.cursor', 'mcp.json')));
});

test('at a terminal: a Ctrl-C while it waits, or at a question, ends it with what is done', { skip: !TERMINAL, timeout: 180_000 }, async () => {
  const h = home();
  browserIn(h);
  let type!: (text: string) => void;
  const [choose, leave] = [once(() => type('2\n')), once(() => void setTimeout(() => type('\u0003'), 300))];
  const waited = await atTerminal(terminal(h), (out, t) => {
    type = t;
    choose(out.includes('Your choice, 1 to 3: '));
    leave(out.includes('Waiting for your sign-in.'));
  });
  assert.ok(waited.code === 1 && waited.out.endsWith('\nStopped. Done so far: your key is made. Run the same command again, and it goes on from there.\n'), JSON.stringify(waited));
  const key = readFileSync(keyIn(h), 'utf8');
  const at = once(() => type('\u0003'));
  const asked = await atTerminal(terminal(h), (out, t) => {
    type = t;
    at(out.includes('Your choice, 1 to 3: '));
  });
  assert.ok(asked.code === 1 && asked.out.endsWith('\nStopped. Done so far: your key is made. Run the same command again, and it goes on from there.\n'), JSON.stringify(asked));
  assert.equal(readFileSync(keyIn(h), 'utf8'), key);
  // A sign-in with GitHub that is left is still asked for: the command does not stay for it.
  let since = 0;
  service.codeAnswers = []; // it stays undecided
  const [github, go] = [once(() => type('3\n')), once(() => void setTimeout(() => ((since = Date.now()), type('\u0003')), 300))];
  const device = await atTerminal(terminal(h), (out, t) => {
    type = t;
    github(out.includes('Your choice, 1 to 3: '));
    go(out.includes('  2. enter  '));
  });
  assert.ok(device.code === 1 && since > 0 && Date.now() - since < 10_000 && device.out.includes('\nStopped. Done so far: your key is made.'), `${Date.now() - since} ms ${JSON.stringify(device)}`);
  // npx, which most people start it by, is at the terminal, too, and hands each Ctrl-C on: one press comes twice, here before the first has done its work.
  const npx = join(h, 'npx.mjs');
  writeFileSync(
    npx,
    `import { spawn } from 'node:child_process';
const p = spawn(process.argv[2], process.argv.slice(3), { stdio: 'inherit' });
process.on('SIGINT', () => { for (let ms = 0; ms < 40; ms += 2) setTimeout(() => p.kill('SIGINT'), ms); });
p.once('exit', (code, signal) => process.exit(signal === null ? code : 99));`,
  );
  const pressed = (presses: readonly number[], first: string, between: readonly string[] = []): ReturnType<typeof atTerminal> => {
    const [pick, press] = [once(() => type('2\n')), once(() => presses.forEach((ms) => void setTimeout(() => type('\u0003'), ms)))];
    return atTerminal(
      { ...terminal(h), NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(first)}` },
      (out, t) => {
        type = t;
        pick(out.includes('Your choice, 1 to 3: '));
        press(out.includes('Waiting for your sign-in.'));
      },
      between,
    );
  };
  const slow = 'const a = AbortController.prototype, now = a.abort; a.abort = function () { setTimeout(() => now.call(this), 150); };';
  const handed = await pressed([300], slow, [process.execPath, npx]);
  assert.ok(handed.code === 1 && handed.out.endsWith('\nStopped. Done so far: your key is made. Run the same command again, and it goes on from there.\n'), JSON.stringify(handed));
  // Where the first press does not end it, a later one does, at once.
  const stuck = await pressed([300, 1_500], 'AbortController.prototype.abort = () => undefined;');
  assert.ok(stuck.code === 130 && stuck.out.includes('Waiting for your sign-in.') && !stuck.out.includes('Stopped.'), JSON.stringify(stuck));
  // Without a home folder every path would count from the folder that it runs in.
  const nowhere = await atTerminal({ ...terminal(h), HOME: '' }, () => undefined);
  assert.deepEqual([nowhere.code, nowhere.out], [1, 'saihm: nothing done - this terminal names no home folder: its HOME is empty. Set it, then run the same command again.\n']);
  // By sudo the key would belong to the administrator. A Mac keeps the person's own home then; elsewhere it is the administrator's, and only the command that sudo was given tells it
  // from a shell of the administrator's own, who goes on.
  const caller = process.getuid!();
  const asRoot = (SUDO_UID: string, SUDO_COMMAND: string): ReturnType<typeof atTerminal> => {
    const end = once(() => type('\u0003'));
    return atTerminal({ ...terminal(h), NODE_OPTIONS: '--import=data:text/javascript,process.getuid=()=>0', SUDO_UID, SUDO_COMMAND }, (out, t) => {
      type = t;
      end(out.includes('Your choice, 1 to 3: '));
    });
  };
  const [line, shell, another] = ['/usr/bin/npx -y --engine-strict @saihm/mcp-server-pro@latest start', '/bin/bash', String(caller + 1)];
  if (caller > 0)
    for (const given of [[String(caller), line], [String(caller), shell], [another, line]] as const) {
      const r = await asRoot(...given);
      assert.deepEqual([r.code, r.out], [1, 'saihm: nothing done - run the same command without sudo, in a new terminal window. With sudo, your key would belong to the administrator, and your AI apps could not read it.\n'], given.join(' '));
    }
  for (const given of [[another, shell], [another, '/usr/bin/pm2 start code-server'], ['0', line], ['', '']] as const) assert.match((await asRoot(...given)).out, /Your choice, 1 to 3: /, given.join(' '));
});

test('at a terminal: a setting that is there but blank is none: an app keeps the key that it names itself', { skip: !TERMINAL, timeout: 180_000 }, async () => {
  const h = home('claude');
  service.active.add(withKey(h));
  service.stored = 1;
  const own = join(h, 'kept', 'mine.key');
  saved(own);
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { saihm: { command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { SAIHM_MASTER_SECRET_FILE: own } } } }));
  const yes = once((): void => type('y\n'));
  let type!: (text: string) => void;
  const r = await atTerminal({ ...terminal(h), SAIHM_MASTER_SECRET_FILE: '', SAIHM_TIER: '' }, (out, t) => {
    type = t;
    yes(out.includes('[Y/n] '));
  });
  assert.ok(r.code === 0 && r.out.includes('Claude Code keeps its own SAIHM key, so it has a memory of its own\n'), JSON.stringify(r));
  assert.ok(readFileSync(join(h, '.claude.json'), 'utf8').includes(JSON.stringify(own)));
});

test('at a terminal: the refusals of a join, its device code, and only GitHub over SSH', { skip: !TERMINAL, timeout: 180_000 }, async () => {
  const h = home('cursor');
  const temporary = await atTerminal(terminal(h, { SAIHM_EPHEMERAL_HOME: '1' }), () => undefined);
  assert.ok(temporary.code === 1 && temporary.out.includes("Not joining here: SAIHM_EPHEMERAL_HOME is set, which marks this environment's home directory as"), temporary.out);
  const paid = await atTerminal(terminal(h, { SAIHM_TIER: 'PRO' }), () => undefined);
  assert.ok(paid.code === 1 && paid.out.includes('saihm: not joined - SAIHM_TIER names a plan other than FREE'), paid.out);
  const shaped = await atTerminal(terminal(h, { SAIHM_HOME: join(h, 'ab'.repeat(32)) }), () => undefined);
  assert.ok(shaped.code === 1 && shaped.out.includes('saihm: not joined - SAIHM_HOME holds what looks like a key'), shaped.out);
  assert.deepEqual([readdirSync(h), readdirSync(join(h, '.cursor')), service.log], [['.cursor'], [], []]);
  let type!: (text: string) => void;
  const [go, no] = [once(() => type('\n')), once(() => type('n\n'))];
  const r = await atTerminal(terminal(h, { SSH_CONNECTION: '10.0.0.1 1 10.0.0.2 22' }), (out, t) => {
    type = t;
    go(out.includes('Sign in with GitHub? [Y/n] '));
    no(out.includes('Add SAIHM to Cursor? [Y/n] '));
  });
  assert.ok(r.code === 0 && !r.out.includes('Microsoft\n') && r.out.includes('  1. open   https://github.com/login/device\n  2. enter  WDJB-MJHT\n') && r.out.includes('Your memory is active.'), r.out);
});
