/**
 * `start` (0.19.0): SAIHM set up in one run, by a person at a terminal. They sign in once, SAIHM is added to the AI apps found on
 * this computer, and a first memory is saved and read back, so that there is something to recall from the start.
 *
 * Every step is one that another command takes: what settles a join before a key is made, the key itself and the device code are
 * free-join's, and an app is added as add-client adds it. RUN AGAIN, IT GOES ON FROM WHERE IT WAS: a key that is there is never
 * written over, one whose memory is active is not signed in again, and gets a first memory only where it has none, and an entry
 * that an app has keeps its settings. A KEY FROM BEFORE that is not in its place, in the Downloads folder or named by an app alone,
 * is offered before another one is made: a second key has a second memory, and the person's own would look lost.
 *
 * What it needs of the world is handed in ({@link StartWith}): a test needs no terminal, no browser and no clock. Whatever comes
 * from outside is fenced where it goes into a line here. No key and no token is shown, and the state of a sign-in only in its link.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join as pathJoin, resolve as pathResolve } from 'node:path';
import {
  ADD_CLIENT_NAMES,
  ADD_CLIENT_TITLES,
  PASSES_NO_INSTRUCTIONS,
  SHOWS_NO_QUESTION,
  addClientSettings,
  addTo,
  clientConfigPath,
  clientsHere,
  codexByHand,
  codexSays,
  entrySettings,
  keysOfApp,
  pluginInClaude,
  settingsNamedHere,
  sharesKeyHere,
  tomlTable,
  type AddClientFacts,
  type AddClientName,
  type Added,
} from './add-client.js';
import {
  SaihmEndpointError,
  defaultIdentityPath,
  downloadedKeyFile,
  downloadsFolder,
  identityKeyFile,
  identityTokenSet,
  nodeErrorCode,
  putKeyInPlace,
  refusedForNoEntitlement,
  selfJoinEnabled,
  selfJoinWouldMint,
  shownPath,
  upgradeCommand,
  type FreeDevicePrompt,
  type SaihmProClient,
  type StatusSnapshot,
} from './client.js';
import { autoSave } from './join-settings.js';
import { MAX_PATH_FIELD_CHARS, MAX_URL_FIELD_CHARS, failText, safeField, safePathField, safeScalar } from './render_fence.js';
import { browserSignIn, type Fetched } from './start-signin.js';

/** What settles a join before a key is made: `refused`, as things are set here; `plan`, the key has one; `waits`, it is to get its company's. */
export interface JoinSettled {
  readonly is: 'refused' | 'plan' | 'waits';
  readonly text: string;
}

/** What `start` needs of the world. */
export interface StartWith {
  /** The answer to a question at the terminal; undefined where the person left it, with Ctrl-C or Ctrl-D. */
  readonly ask: (question: string) => Promise<string | undefined>;
  readonly say: (text: string) => void;
  /** A Ctrl-C while nothing is asked. */
  readonly stop: AbortSignal;
  readonly now: () => Date;
  /** Opens a link in this computer's browser; undefined where there is none. */
  readonly open: ((link: string) => void) | undefined;
  /** Shows the link and the code of a sign-in on any device. */
  readonly showCode: (prompt: FreeDevicePrompt) => void;
  /** What settles the join before a key is made; null to go on. */
  readonly settled: () => Promise<JoinSettled | null>;
  /** The client of this computer's key, which is made first where there is none. */
  readonly client: () => SaihmProClient;
  /** What an AI app's entry is made from. */
  readonly facts: () => AddClientFacts;
  /**
   * Gets the package under the name by which an app starts it; undefined where npx is not what runs this. An app waits only some
   * seconds for its first start, and the download for it takes longer: this command was fetched under another name.
   */
  readonly fetchForApps: (() => Promise<Fetched>) | undefined;
  /** How long a sign-in in the browser is waited for, when not its own 15 minutes. */
  readonly waitMs?: number;
}

const PROVIDERS = ['google', 'microsoft', 'github'] as const;
type Provider = (typeof PROVIDERS)[number];
const CALLED: Readonly<Record<Provider, string>> = { google: 'Google', microsoft: 'Microsoft', github: 'GitHub' };

/** npx as a person types it: PowerShell may refuse to run the script that plain `npx` is there. */
const npx = (): string => (process.platform === 'win32' ? 'npx.cmd' : 'npx');
/** `@latest`: npx alone starts a copy that is installed on this computer or in the folder it runs in, however old. */
const addClient = (app: string): string => `${npx()} -y @saihm/mcp-server-pro@latest add-client ${app}`;
/** What goes before that command, where this terminal names a key or its place: the command has to hear the same. */
const same = (): string => (['SAIHM_MASTER_SECRET_FILE', 'SAIHM_HOME'].some((k) => (process.env[k] ?? '').trim() !== '') ? ', with the same SAIHM settings as this command' : '');

/** How SAIHM gets into an app that this does not know. */
const OTHER_APPS = 'https://github.com/SAIHM-Admin/saihm-mcp-server-pro#add-saihm-to-your-ai-client';
/** Where the settings that a command takes from its terminal are explained. */
const SETTINGS_SAID = 'https://github.com/SAIHM-Admin/saihm-mcp-server-pro/blob/main/REFERENCE.md#commands-you-run-in-a-terminal';
/** Why an account gets no free start, in words; `ends`: no other account changes it today. Any other reason is said as the service says it. */
const REFUSED: Readonly<Record<string, { readonly words: string; readonly ends?: true }>> = {
  access_denied: { words: 'The sign-in was canceled.' },
  github_too_new: { words: 'This GitHub account is too new for a free start.' },
  github_no_activity: { words: 'This GitHub account has nothing public on it yet, so it does not count for a free start.' },
  asn_velocity: { words: 'Too many free starts came from your network today. Run the same command again tomorrow, or from another network.', ends: true },
  daily_ceiling: { words: 'SAIHM takes no more free starts today. Run the same command again tomorrow.', ends: true },
};

const CHOOSE_AGAIN = 'Choose again, or press Ctrl-C to stop:';

/** Whether there is something in `file`. */
const hasText = (file: string): boolean => {
  try {
    const at = statSync(file);
    return at.isFile() && at.size > 0;
  } catch {
    return false;
  }
};

/** An error, for a person at their own computer: where SAIHM cannot be reached, they look at their connection first. */
const troubleSaid = (e: unknown): string =>
  e instanceof SaihmEndpointError && e.code === 'network' && /the SAIHM endpoint could not be reached\. |\. If hosted, allow that host/.test(e.message) // at the sign-in, and in a call
    ? "SAIHM could not be reached. Check this computer's internet connection, and whether its network lets you reach saihm.net."
    : failText(e);

/** The setting by which this terminal names its key. */
const keySetting = (): string => (identityKeyFile() !== null ? 'SAIHM_MASTER_SECRET_FILE' : identityTokenSet() ? 'SAIHM_IDENTITY and SAIHM_IDENTITY_PASSPHRASE' : 'SAIHM_MASTER_SECRET_HEX');

/** Whether `start` takes a key from the Downloads folder or an app: this terminal names none, and none is here but in the usual place. */
const takesKeys = (): boolean => selfJoinEnabled() && !process.env.SAIHM_MASTER_SECRET_FILE && (selfJoinWouldMint() || identityKeyFile() === defaultIdentityPath());

/** Where a key from before goes: by its whole name, since a copy made to a folder that is not there becomes a file of that name. */
const bringTo = (): string => {
  const folder = downloadsFolder();
  const first = downloadedKeyFile() !== undefined ? ' (a key is there already: if it is another one, give its file another name first)' : existsSync(folder) ? '' : ' (make that folder first)';
  return pathSaid(pathJoin(folder, 'free-identity.key'), 'free-identity.key in your Downloads folder') + first;
};

/** Enter alone does not answer this one: a web page can put a file into that folder, and who made a key can read what is saved with it. */
const DOWNLOADED =
  'There is a SAIHM key file in your Downloads folder. Use it only if it is your own, downloaded from saihm.net or copied from another computer of yours: anyone else who has it can read what you save. Use it?';

/** When a file came to where it is; 0 for none. A copy keeps the date of its words, which is not this one. */
const putThere = (file: string): number => {
  const at = statSync(file, { throwIfNoEntry: false });
  return at === undefined ? 0 : Math.max(at.ctimeMs, at.birthtimeMs);
};

/** The person left: at a question, or with a Ctrl-C while this waited. */
class Stopped extends Error {}

/** What `work` gives, unless the person leaves before that. */
async function unlessLeft<T>(stop: AbortSignal, work: Promise<T>): Promise<T> {
  let leave = (): void => undefined;
  const left = new Promise<never>((_, no) => {
    leave = () => no(new Stopped());
    if (stop.aborted) leave();
    else stop.addEventListener('abort', leave, { once: true });
  });
  try {
    return await Promise.race([work, left]);
  } finally {
    stop.removeEventListener('abort', leave);
  }
}

/** `a`, `a and b`, `a, b and c`. */
const listed = (words: readonly string[]): string => (words.length < 2 ? words.join() : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const pathSaid = (path: string, what: string): string => safePathField(shownPath(path, what), MAX_PATH_FIELD_CHARS);

/** An app after this run: whether SAIHM is `in` it, will be once its owner has run a line or pasted some, or is `not`; and what is true there then. */
interface AppNow {
  readonly app: AddClientName;
  /** What a person calls it: two names where two apps share its settings. */
  readonly names: readonly string[];
  readonly is: 'in' | 'run' | 'paste' | 'not';
  readonly line: string;
  /** Undefined where its settings are not looked at: nothing is said of saving there. */
  readonly saves: boolean | undefined;
  readonly asks: boolean;
  /** Whether it keeps another key than the one in use here, or one that cannot be compared with it: nothing is promised of this memory there. */
  readonly apart: boolean;
}

/** Whether this terminal finds a program of that name: Codex in an editor shares its file with Codex CLI, and has no command. */
const onPath = (program: string): boolean =>
  (process.env.PATH ?? '').split(delimiter).some((d) => d !== '' && ['', '.cmd', '.exe'].some((ending) => existsSync(pathJoin(d, program + ending))));

/**
 * What a person calls `app`. OpenAI's desktop app for ChatGPT reads Codex CLI's settings, and keeps a file of its own beside them from its
 * first start on: who has it without the CLI knows it by no other name (0.19.1).
 */
function namesOf(app: AddClientName): readonly [string, ...string[]] {
  const title = ADD_CLIENT_TITLES[app];
  if (app !== 'codex' || !['.codex-global-state.json', '.codex-global-state.sqlite'].some((f) => existsSync(pathJoin(dirname(clientConfigPath(app)), f)))) return [title];
  return onPath('codex') ? [title, 'ChatGPT'] : ['ChatGPT'];
}

/**
 * One line for this person's shell that puts `table` at the end of `file` (0.19.1); undefined where a shell could read something into
 * either. In single quotes none does, and no value has one (PowerShell takes the curly ones for the same). An empty line goes first: the last one of the file may have no end. Run
 * twice, it adds once: with that table in it a second time, the app would read nothing of its file.
 */
function lineToAdd(file: string, table: string): string | undefined {
  const lines = ['', ...table.trimEnd().split('\n')];
  if (safePathField(file, MAX_PATH_FIELD_CHARS) !== file || [file, ...lines].some((l) => /['\u2018-\u201b]/.test(l))) return undefined;
  const quoted = lines.map((l) => `'${l}'`);
  return process.platform === 'win32'
    ? `if (-not (Select-String -Quiet -LiteralPath '${file}' -Pattern saihm)) { Add-Content -LiteralPath '${file}' -Value ${quoted.join(', ')} }`
    : `grep -qi saihm '${file}' || printf '%s\\n' ${quoted.join(' ')} >> '${file}'`;
}

/** Whether Codex CLI's settings file has its servers as `mcp_servers = { ... }`, as only a person writes it. */
function serversInOneLine(): boolean {
  try {
    return /^[ \t]*(["']?)mcp_servers\1[ \t]*=/m.test(readFileSync(clientConfigPath('codex'), 'utf8'));
  } catch {
    return false; // there is no such file, or what it says was not known before either
  }
}

/** What adding SAIHM to `app` came to, as one line; `add-client` says why not, and what to do then. */
function appNow(app: AddClientName, did: Added): AppNow {
  const names = namesOf(app);
  const [[title], all] = [names, names.join(' and ')];
  const at = { app, names, saves: false, asks: false, apart: false } as const;
  const not: AppNow = { ...at, is: 'not', line: `${all}: not added. To see why, and what to do${same()}: ${addClient(app)}` };
  /** What is said of an app that keeps the key it names, and whether its memory is another one. */
  const kept = (shares: boolean | undefined): { readonly apart: boolean; readonly said: string[] } => ({
    apart: shares !== true,
    said:
      shares === true
        ? []
        : names.length > 1
          ? [shares === false ? `${all} keep their own SAIHM key, so they have a memory of their own` : `${all} keep the SAIHM key that they name themselves`]
          : [shares === false ? `${title} keeps its own SAIHM key, so it has a memory of its own` : `${title} keeps the SAIHM key that it names itself`],
  });
  if (!('wrote' in did)) return not;
  const { wrote, oldEntry } = did;
  if (wrote === 'codex-file-there') {
    const { saihm, off } = codexSays();
    const { files, closed } = keysOfApp(app);
    const shares = saihm === 'entry' ? sharesKeyHere(app) : undefined;
    // An entry that names no key starts with the one in its usual place: where that is not the one in use here, it is not done.
    if (saihm === 'unsure' || (saihm === 'entry' && shares !== true && files.length === 0 && !closed)) return not;
    if (saihm === 'entry') {
      const { apart, said } = kept(shares);
      return { ...at, saves: undefined, is: 'in', line: [`${all}: there already`, ...said, ...(off ? [`SAIHM is switched off there: write enabled = true in place of enabled = false under [mcp_servers.saihm] in ${pathSaid(clientConfigPath(app), 'its settings file')}`] : [])].join('\n    '), apart };
    }
    // Shown only where the fence leaves the line with the settings as it is: what is pasted has to be exactly what runs.
    const settings = { ...did.env, ...did.named };
    const envLine = codexByHand(settings)?.envLine;
    if (envLine === undefined || safePathField(envLine, MAX_PATH_FIELD_CHARS) !== envLine) return not;
    // Codex CLI's own command, where this terminal knows it, else a line that adds to the file; where a shell could read anything into a
    // value, the lines for the file.
    const [words, table] = [Object.entries(settings).map(([name, value]) => `${name}=${value}`), tomlTable(settings)];
    const [cli, plain] = [onPath('codex'), words.every((w) => /^[\w=:,./@+-]+$/.test(w))];
    // One line that names all servers takes no table beside it: with one, the app would read nothing of its file. Codex CLI's own command knows that form.
    if (!(cli && plain) && serversInOneLine()) return { ...at, is: 'not', line: `${all}: not added. Its settings file names all MCP servers in one line: add saihm to that line yourself, in ${pathSaid(clientConfigPath(app), 'its settings file')}` };
    const run = !plain ? undefined : cli ? `codex mcp add saihm ${words.map((w) => `--env ${w}`).join(' ')} -- npx -y @saihm/mcp-server-pro` : lineToAdd(clientConfigPath(app), table);
    return {
      ...at,
      is: run === undefined ? 'paste' : 'run',
      line: [
        run === undefined
          ? `${all}: paste these lines at the end of ${pathSaid(clientConfigPath(app), 'its settings file')}`
          : `${all}: run this line in this window when this is done. It adds SAIHM:`,
        ...(run === undefined ? table.trimEnd().split('\n') : [run]).map((l) => `    ${l}`),
        // There, npm gives a program a script for PowerShell, too, which PowerShell may refuse to run; and the other line is none for cmd.exe.
        ...(run !== undefined && process.platform === 'win32' ? [cli ? '    If PowerShell shows an error about codex.ps1, write codex.cmd in place of codex.' : '    It is a line for PowerShell.'] : []),
      ].join('\n'),
      saves: autoSave(settings.SAIHM_AUTO_SAVE) === '1',
      asks: settings.SAIHM_ERASE_CONFIRM !== '0',
    };
  }
  if (typeof wrote === 'string' || !('file' in wrote)) return not;
  const current = typeof wrote.olderVersion !== 'string'; // one that the entry pins from before 0.18.0 knows neither setting
  const { apart, said } = wrote.keepsKey ? kept(sharesKeyHere(app)) : { apart: false, said: [] };
  return {
    ...at,
    is: 'in',
    line: [
      `${all}: ${{ new: 'added', replaced: 'added', changed: 'updated', same: 'there already' }[wrote.was]}, in ${pathSaid(wrote.file, 'its settings file')}`,
      ...(app === 'vscode' ? ['GitHub Copilot CLI uses that file, too'] : []),
      ...said,
      ...(wrote.switchedOff ? [`SAIHM is switched off there: switch it on in ${title}`] : []),
      ...(wrote.keyOnlyInBackup && wrote.backup !== undefined
        ? [`It had another SAIHM key or sign-in, which only this copy still names: keep ${pathSaid(wrote.backup, 'its backup')}`]
        : wrote.backup === undefined
          ? []
          : [`The file as it was: ${pathSaid(wrote.backup, 'its backup')}`]),
      ...(oldEntry === undefined ? [] : [`VS Code has an older SAIHM entry, too. To see what to do with it${same()}: ${addClient('vscode')}`]),
    ].join('\n    '),
    saves: current && wrote.saves === '1',
    asks: current && wrote.asks === true,
    apart,
  };
}

/** Claude Code with SAIHM's plugin, which brings the server itself: an entry beside it would start a second one. */
function byPlugin(): AppNow {
  const title = ADD_CLIENT_TITLES.claude;
  const shares = sharesKeyHere('claude') === true;
  const line = `${title}: there already, by the SAIHM plugin${shares ? '' : '\n    The plugin starts with the key in its usual place, not with the one that this terminal names'}`;
  return { app: 'claude', names: [title], is: 'in', line, saves: undefined, asks: false, apart: !shares };
}

/** What the apps do with SAIHM, once for all that have it: each sentence only of those that it is true of. */
function habitsSaid(apps: readonly AppNow[]): string[] {
  const known = apps.filter((a) => a.saves !== undefined);
  const saving = known.filter((a) => a.saves === true && !PASSES_NO_INSTRUCTIONS.includes(a.app));
  const others = known.filter((a) => !saving.includes(a));
  const [asking, blind] = [false, true].map((no) => known.filter((a) => a.asks && SHOWS_NO_QUESTION.includes(a.app) === no)) as [AppNow[], AppNow[]];
  const named = (some: readonly AppNow[]): string[] => some.flatMap((a) => a.names);
  const who = (some: readonly AppNow[], one: string, many: string): string => `${listed(named(some))} ${named(some).length === 1 ? one : many}`;
  const off = (how: string, names: string): string => `To ${how}, set ${names} to 0 in that app's settings file.`;
  return [
    ...(saving.length > 0 ? [`${who(saving, 'saves as you go, and says so each time', 'save as you go, and say so each time')}.`] : []),
    ...(others.length > 0 ? [`${who(others, 'saves', 'save')} when you say so.`] : []),
    ...(apps.length > 0 ? ["Each save counts toward your plan's allowance."] : []),
    // Of all of them only where all have that question: an entry that start did not look into may have it switched off.
    ...(asking.length > 0 ? [`${asking.length === apps.length ? '' : `In ${listed(named(asking))}: `}SAIHM asks you before it erases a memory, where the app can show a question.`] : []),
    ...(saving.length > 0 && asking.length > 0 ? [off('change either', 'SAIHM_AUTO_SAVE or SAIHM_ERASE_CONFIRM')] : []),
    ...(saving.length > 0 && asking.length === 0 ? [off('save only when you say so', 'SAIHM_AUTO_SAVE')] : []),
    ...(saving.length === 0 && asking.length > 0 ? [off('change that', 'SAIHM_ERASE_CONFIRM')] : []),
    ...(blind.length > 0 ? [`${listed(named(blind))} can't ask you before SAIHM erases a memory yet.`] : []),
  ];
}

/** Set SAIHM up with the person at the terminal; the exit code. */
export async function start(w: StartWith): Promise<number> {
  const { say, stop } = w;
  /** What is done by now, for somebody who leaves or meets an error. */
  let done: string[] = [];

  const ask = async (question: string): Promise<string> => {
    const answer = stop.aborted ? undefined : await w.ask(question);
    if (answer === undefined) throw new Stopped();
    return answer.trim().toLowerCase();
  };
  /** A question that Enter alone answers with yes; or, with `typed`, not at all: a yes to it is the person's own word. */
  const yes = async (question: string, typed = false): Promise<boolean> => {
    for (;;) {
      const answer = await ask(`${question} [${typed ? 'y' : 'Y'}/n] `);
      if (['y', 'yes', ...(typed ? [] : [''])].includes(answer)) return true;
      if (['n', 'no'].includes(answer)) return false;
      say('Type y or n, then Enter.');
    }
  };
  /** A question that only a typed yes answers with yes. */
  const sure = async (question: string): Promise<boolean> => ['y', 'yes'].includes(await ask(`${question} [y/N] `));
  const choose = async (): Promise<Provider> => {
    if (w.open === undefined) {
      say('This terminal has no browser of its own, so you sign in with GitHub here: that works from any device.');
      say('To use Google or Microsoft, go to https://saihm.net/free instead.');
      if (await yes('Sign in with GitHub?')) return 'github';
      throw new Stopped();
    }
    say(PROVIDERS.map((p, i) => `  ${i + 1}  ${CALLED[p]}`).join('\n'));
    for (;;) {
      const answer = (await ask('Your choice, 1 to 3: ')).replace(/[^a-z0-9]/g, '');
      const chosen = PROVIDERS.find((p, i) => answer === p || answer === String(i + 1));
      if (chosen !== undefined) return chosen;
      say('Type 1, 2 or 3, then Enter.');
    }
  };

  /** An account whose free start went to another key: every way on from there. */
  const heldElsewhere = (provider: Provider, c: SaihmProClient): string =>
    [
      `This ${CALLED[provider]} account has started SAIHM free before, with another key. Three ways on:`,
      ...(takesKeys()
        ? [`  - Use that memory here. Put a copy of that key's file here: ${bringTo()},`, '    press Ctrl-C, and run the same command again. If you started on another computer, it is usually', '    ~/.saihm/free-identity.key there. If you started in your browser, it is the file that you saved then.']
        : [`  - Use that memory here. This terminal names its key itself, in ${keySetting()}: name that one there, and run the same command again.`]),
      '  - Take a paid plan for the key on this computer. Press Ctrl-C and run this line:',
      `      ${upgradeCommand('PRO', c.agentIdHash).replace(/^npx /, `${npx()} `)}`,
      '    Once you have paid, run the start command again.',
      `  - Sign in with another account${provider === 'github' ? '' : ', such as GitHub'}:`,
    ].join('\n');

  type SignedIn = 'active' | { readonly again: string } | { readonly ends: string };
  const tooLong: SignedIn = { ends: 'That took too long. Run the same command again.' };
  /** What follows a refusal by the service that it gives `why` for. */
  const refused = (provider: Provider, c: SaihmProClient, why: string): SignedIn => {
    if (why === 'already_granted') return { again: heldElsewhere(provider, c) };
    const known = Object.hasOwn(REFUSED, why) ? REFUSED[why] : undefined;
    if (known?.ends === true) return { ends: known.words };
    return { again: `${known?.words ?? `Your memory is not active yet. The service answered: ${safeScalar(why)}`}\n${CHOOSE_AGAIN}` };
  };
  const byBrowser = async (c: SaihmProClient, provider: 'google' | 'microsoft'): Promise<SignedIn> => {
    let ended = '';
    const claim = await unlessLeft(
      stop,
      c.claimFreeEntitlement(provider, async ({ site, nonce }) => {
        const ready = (link: string): void => {
          say(`Your browser opens, to sign in with ${CALLED[provider]}. If it does not, open this link on this computer:\n\n${safeField(link, MAX_URL_FIELD_CHARS)}\n\nWaiting for your sign-in. To stop, press Ctrl-C.`);
          w.open?.(link);
        };
        const back = await browserSignIn({ site, nonce, provider, ready, stop, waitMs: w.waitMs });
        if ('idToken' in back) return back.idToken;
        ended = back.ended;
        return undefined;
      }),
    );
    if (claim?.active === true) return 'active';
    if (claim === undefined) return ended === 'too-long' ? tooLong : { again: `The sign-in with ${CALLED[provider]} ${ended === 'cancelled' ? 'was canceled' : 'did not work'}. ${CHOOSE_AGAIN}` };
    return claim.why === 'nonce_stale' ? tooLong : refused(provider, c, claim.why);
  };
  const byCode = async (c: SaihmProClient): Promise<SignedIn> => {
    try {
      await unlessLeft(stop, c.acquireFreeEntitlement({ onPrompt: w.showCode }));
      return 'active';
    } catch (e) {
      const code = e instanceof SaihmEndpointError ? e.code : undefined;
      if (code === 'free_onboard_timeout') return tooLong;
      if (code === 'already_granted' || (code !== undefined && Object.hasOwn(REFUSED, code))) return refused('github', c, code);
      throw e;
    }
  };

  const keySaid = (): string => {
    const file = identityKeyFile();
    return `Your key: ${file === null ? `what you set in ${keySetting()}` : pathSaid(file, 'the key file')}`;
  };
  /** STEP 1, on the key `there` or on one made now: its client, once its memory is active; undefined where the sign-in took too long. */
  const signIn = async (there: SaihmProClient | undefined): Promise<SaihmProClient | undefined> => {
    if (there !== undefined) say(`Your SAIHM key from before is on this computer, and its memory is not active yet. ${keySaid()}`);
    if (takesKeys()) say(`Do you have SAIHM on another computer already? Then press Ctrl-C, put a copy of its key file here: ${bringTo()}, and run the same command again: both computers then share one memory. On the other one, it is usually ~/.saihm/free-identity.key.`);
    say('Sign in once, to confirm that you are a real person. You need no card, and there is nothing to cancel.');
    let client: SaihmProClient | undefined;
    for (;;) {
      const provider = await choose();
      if (client === undefined) {
        client = w.client(); // of the key that stands there now: the question may have waited for long
        done = ['your key is made'];
        if (there === undefined) say('Your key is made: it locks your memory, and only you have it. It stays on this computer.');
      }
      const how = provider === 'github' ? await byCode(client) : await byBrowser(client, provider);
      if (how === 'active') {
        say(`\nYour memory is active. ${keySaid()}\nKeep a copy of ${identityKeyFile() === null ? 'it' : 'this file'} in a safe place, such as your password manager: it is the only key to your memory and cannot be recovered.`);
        if (process.platform === 'darwin' && identityKeyFile() === pathJoin(homedir(), '.saihm', 'free-identity.key')) say('To see its folder in the Finder, run: open ~/.saihm');
        return client;
      }
      if ('ends' in how) {
        say(how.ends);
        return undefined;
      }
      say(`\n${how.again}`);
    }
  };
  /** The memory of `c`; undefined where it is not active yet. */
  const memoryOf = async (c: SaihmProClient): Promise<StatusSnapshot | undefined> => {
    try {
      return await unlessLeft(stop, c.status());
    } catch (e) {
      if (refusedForNoEntitlement(e)) return undefined;
      throw e;
    }
  };
  /**
   * Where no key is here, or the one in its usual place has no memory yet: whether the person has one from before, and it is in that
   * place now. Each file that an app names or that lies in Downloads is offered, once in a run; of a key that this does not take, it
   * is told. `one`: a key is here.
   */
  const asked = new Set<string>([pathResolve(defaultIdentityPath())]);
  const fromBefore = async (one: boolean, again: boolean): Promise<boolean> => {
    const place = defaultIdentityPath();
    const saved = downloadedKeyFile();
    // By the resolved path: on Windows a settings file may have it with / and not with \\.
    const offers = clientsHere()
      .flatMap((app) => keysOfApp(app).files.map((named) => ({ file: pathResolve(named), question: `${namesOf(app)[0]} has SAIHM already, with the key in ${pathSaid(named, 'its key file')}. Use the same memory?` })))
      .filter((o) => !asked.has(o.file));
    // The one in Downloads goes first where it came last: somebody has just put it there. An old one comes after those that apps use.
    if (saved !== undefined && !offers.some((o) => o.file === saved))
      offers[offers.every((o) => putThere(saved) >= putThere(o.file)) ? 'unshift' : 'push']({ file: saved, question: DOWNLOADED });
    let failed = false;
    for (const { file, question } of offers) {
      if (asked.has(file)) continue;
      asked.add(file);
      if (again) say('The memory of that key is not active yet.');
      again = false;
      if (!(await yes(question, question === DOWNLOADED))) continue;
      if (file === saved && process.platform === 'darwin') say('macOS may ask whether your terminal may open the Downloads folder. That is for this one file.');
      try {
        const { kept } = putKeyInPlace(file);
        say(`The key is in its usual place now, too: ${pathSaid(place, 'the key file')}.${file === saved ? ' Keep the copy in Downloads somewhere safe: it is the only key to your memory.' : ''}`);
        if (kept !== undefined) say(`The one that was there is kept as ${pathSaid(kept, 'the file beside it')}.`);
        return true;
      } catch (e) {
        // macOS asks only once: after a no there, the same command meets the same refusal.
        const shut = file === saved && process.platform === 'darwin' && ['EPERM', 'EACCES'].includes(nodeErrorCode(e));
        say(shut ? 'Your terminal may not open the Downloads folder. To allow it: System Settings, Privacy & Security, Files & Folders. Then run the same command again.' : `It could not be used: ${failText(e)}`);
        failed = true;
      }
    }
    if (failed && !(await sure(one ? 'Go on with the key on this computer instead?' : 'Make a new key instead, with an empty memory of its own?'))) throw new Stopped();
    for (const app of clientsHere()) {
      if (!keysOfApp(app).closed) continue;
      const [title] = namesOf(app);
      say(`${title} has SAIHM already, with a key of its own that start does not take over. Going on ${one ? 'uses the key on this computer' : 'makes another key'}, with an empty memory of its own.`);
      say(`To use the memory of ${title} in your other apps, give this terminal the same SAIHM settings first: ${SETTINGS_SAID}`);
      if (!(await sure('Go on?'))) throw new Stopped();
    }
    return false;
  };

  try {
    say('SAIHM: one memory for all your AI apps. What one of them saves, the others can recall, also in later conversations.');
    say('Setting it up takes about two minutes.');
    say('\nSTEP 1: sign in');
    /** What the service knows of the key that is here. */
    const settledNow = (): Promise<JoinSettled | null> => {
      if (!(selfJoinEnabled() && selfJoinWouldMint())) say('Checking the key on this computer.'); // a service that does not answer takes its time
      return unlessLeft(stop, w.settled());
    };
    let settled = await settledNow();
    /** The client of the key that is here, or of one from before, and its memory once that is active. */
    let there: SaihmProClient | undefined;
    let memory: StatusSnapshot | undefined;
    if (settled === null && !(selfJoinEnabled() && selfJoinWouldMint())) memory = await memoryOf((there = w.client()));
    for (let again = false; settled === null && memory === undefined && takesKeys() && (await fromBefore(there !== undefined, again)); again = true) {
      settled = await settledNow(); // now of that key
      if (settled === null) memory = await memoryOf((there = w.client()));
    }
    if (settled !== null) say(settled.text);
    if (settled !== null && settled.is !== 'plan') return settled.is === 'refused' ? 1 : 0;
    /** The client of a memory that gets its first one in this run. */
    let begun: SaihmProClient | undefined;
    if (settled === null) {
      if (there !== undefined) done = ['your key is made'];
      if (memory !== undefined) {
        const n = memory.activeShardCount;
        say(`Your memory is active already${n > 0 ? `, with ${n} ${n === 1 ? 'memory' : 'memories'} in it` : ''}. ${keySaid()}`);
        if (n === 0) begun = there; // stopped before its first one
      } else if ((begun = await signIn(there)) === undefined) return 1;
    }
    done = ['your memory is active'];

    say('\nSTEP 2: your AI apps');
    const facts = w.facts();
    const [here, own, named] = [clientsHere(facts.env), addClientSettings(facts), settingsNamedHere(facts.env)];
    const cannot = 'refused' in own ? own.refused : 'refused' in named ? named.refused : undefined;
    const later = (names: readonly string[]): string => `To add SAIHM to one later${same()}:\n  ${addClient('NAME')}\nand in place of NAME ${names.length > 1 ? 'one of these' : 'this'}: ${names.join(', ')}`;
    const apps: AppNow[] = [];
    let fetched: Promise<Fetched> | undefined;
    if (cannot !== undefined) say(`SAIHM is not added to your AI apps: ${cannot}`);
    else if (here.length === 0) say(`No AI app that SAIHM knows was found on this computer. ${later(ADD_CLIENT_NAMES)}\nAny other app that takes MCP servers: ${OTHER_APPS}`);
    else {
      say('With SAIHM, your AI apps can save memories and recall them later, also without being asked.');
      say('Each memory is encrypted on this computer, with your key, so SAIHM cannot read it.');
      if (await yes(`Add SAIHM to ${listed(here.flatMap(namesOf))}?`)) {
        fetched = w.fetchForApps?.();
        for (const app of here) {
          // The question before an erase is switched off by add-client alone, which asks for that.
          const now = app === 'claude' && entrySettings(app) === undefined && pluginInClaude(facts.env) ? byPlugin() : appNow(app, await addTo(app, facts, async () => false));
          apps.push(now);
          say(`  ${now.line}`);
        }
        for (const line of habitsSaid(apps.filter((a) => a.is !== 'not'))) say(line);
      } else {
        const without = here.filter((a) => a !== 'claude' || !pluginInClaude(facts.env));
        say(`Nothing was added.${without.length === 0 ? '' : ` ${later(without.map((a) => (namesOf(a).includes('ChatGPT') ? `${a} (for ${namesOf(a).join(' and ')})` : a)))}`}`);
      }
    }
    if (apps.some((a) => a.is === 'in')) done.push(`SAIHM is in ${listed(apps.filter((a) => a.is === 'in').flatMap((a) => a.names))}`);
    /** The apps that share the memory of this run, by what is to be done yet. */
    const titles = (is: readonly AppNow['is'][]): string[] => apps.filter((a) => is.includes(a.is) && !a.apart).flatMap((a) => a.names);
    const added = titles(['in']);

    let code = 0;
    if (begun !== undefined) {
      say('\nSTEP 3: your first memory');
      const on = w.now().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
      const first = `SAIHM was set up on ${on}${added.length === 0 ? '' : `, for ${listed(added)}`}.`;
      let saved = false;
      try {
        const { cellId } = await unlessLeft(stop, begun.remember(first));
        saved = true;
        const back = await unlessLeft(stop, begun.recallOne(cellId));
        if (back?.plaintext !== first) throw new Error('the service did not give it back as it was saved');
        say(`Saved, and read back: ${first}`);
      } catch (e) {
        if (e instanceof Stopped) throw e;
        say(`Your first memory could not be ${saved ? 'read back' : 'saved'} just now: ${troubleSaid(e)}${saved ? '' : '\nRun the same command again to save it.'}`);
        code = 1;
      }
    }

    const [ready, paste, runs] = [titles(['in', 'run', 'paste']), titles(['paste']), titles(['run'])];
    const first = paste.length > 0 ? `Paste the lines for ${listed(paste)}, then restart` : runs.length > 0 ? `Run the line for ${listed(runs)}, then restart` : 'Restart';
    const fetching = fetched !== undefined && (await Promise.race([fetched.then(() => false), new Promise<true>((r) => setImmediate(r, true))]));
    // Before the wait: whoever leaves it knows what to do next.
    say(
      `\n${ready.length === 0 ? 'Once SAIHM is in an AI app, restart that app.' : `${first} ${listed(ready)}.`}` +
        ' Then say: "Recall my SAIHM memories."',
    );
    if (fetching) say('\nOne moment before that: getting SAIHM ready for the first start of your apps. This can take a minute.');
    const got = fetched === undefined ? 'there' : await unlessLeft(stop, fetched);
    if (got !== 'there') say(`${got === 'late' ? 'This takes longer than usual.' : 'npm could not get it just now.'} You can go on: the first start of an app then takes longer.`);
    else if (fetching) say('Ready.');
    return code;
  } catch (e) {
    const file = identityKeyFile();
    if (done.length === 0 && (file === null ? !selfJoinWouldMint() : hasText(file))) done = ['your key is made']; // it is there, whatever went wrong after that
    const sofar = done.length === 0 ? 'Nothing is set up yet.' : `Done so far: ${listed(done)}.`;
    say(`\n${e instanceof Stopped ? 'Stopped. ' : `${troubleSaid(e)}\n`}${sofar} Run the same command again, and it goes on from there.`);
    if (e instanceof Stopped && process.platform === 'win32') say('If Windows asks "Terminate batch job (Y/N)?", type Y, then Enter. What is done stays.');
    return 1;
  }
}
