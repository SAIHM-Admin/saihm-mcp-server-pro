/**
 * `add-client` (0.16.0): add SAIHM to another AI client on this computer, with the settings of the identity it runs
 * under, so the new client uses the same key and memory as the first one and never joins again.
 *
 * WHAT IT WRITES: that client's own user-level MCP settings entry named `saihm`, in the form the client's documentation
 * and this package's README give, idempotently (a second run leaves one entry), after saving the file it changes as
 * `<file>.saihm-backup`, or under the next free name, never over an earlier copy (0.18.0; see {@link backupName}). One run at a
 * time writes a settings file (0.18.0). AN ENTRY THAT IS THERE KEEPS ITS OTHER SETTINGS
 * (0.18.0; see {@link mergedEntry}): it was replaced, so that changing one setting lost the rest, a key among them. NO ENTRY
 * IS LEFT WITHOUT A KEY (0.18.0): where the one to be written would find none, nothing is written ({@link keyWith}). A
 * settings file that is a link is changed where the link points; a link to a file that is not there is refused. A file it
 * cannot read as that client's settings (JSON that does not parse or is not an object) is
 * left as it is and refused: the entry is never written over a file this cannot keep. AN AI APP THAT RUNS WRITES THAT FILE,
 * TOO (0.18.0): it is looked at once more right before it is replaced, and read afresh when it is another one by then. Where
 * there is nothing to change, nothing is written. CODEX CLI'S `config.toml` IS
 * ONLY EVER CREATED (0.16.0): one that is there is never read or changed, since this package carries no TOML
 * parser, and the scan that stood in for one wrote over files that do not parse. The CLI prints Codex CLI's own command
 * and the table instead ({@link codexByHand}), with the same settings.
 *
 * THE SETTINGS are the running identity's own, resolved as export-identity and identity-record resolve it (so it is run
 * with the SAIHM_* values the first client sets): SAIHM_ENDPOINT_URL, always, as every README block writes it;
 * SAIHM_MASTER_SECRET_FILE (as a full path, of a file this user can read) and SAIHM_HOME when they are set, and nothing
 * for the default key while self-join is on; with SAIHM_SELF_JOIN=0, that setting, SAIHM_TIER (FREE unless one is set: a
 * card or Enterprise plan is then found at sign-in), SAIHM_PAYMENT_METHOD when it is set, and the key's path; and each
 * opt-out in {@link CARRIED_OPT_OUTS} that is set to `0`, as the docs ask for it in every client. On top of these, a new entry
 * takes every setting named in the terminal ({@link NAMED_SETTINGS}; 0.18.0), and an entry that is there takes only those:
 * that is how one of them is changed. NEVER KEY MATERIAL: an identity given inline (SAIHM_MASTER_SECRET_HEX)
 * or as a token (SAIHM_IDENTITY and its passphrase) is refused, with the names of what the new client needs, and so is
 * a path setting with the shape of a key, passphrase or token (the test that withholds it from every message), unnamed.
 *
 * WHETHER SAIHM ASKS BEFORE IT ERASES (SAIHM_ERASE_CONFIRM, 0.18.0) is set when an entry is made: `1`, or `0` where the
 * terminal says so. An entry that is there without it stays without it: nothing changes for its user until they say so. It
 * is switched off by a person's yes alone.
 *
 * WHETHER THE AGENT SAVES AS IT GOES (SAIHM_AUTO_SAVE, 0.18.0) is set the same way: `1` in a new entry, or `ask` or `0` where the
 * terminal says so, and never in an entry that is there, but for the value its user names.
 *
 * Nothing here talks to the network or prints a setting's value other than paths; the CLI in server.ts renders.
 */
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fchownSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join as pathJoin, resolve as pathResolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { deriveIdentity, toHex } from '@saihm/client-pro';
import { displayableKeyPath, nodeErrorCode, planSetting, resolveIdentityFromEnv } from './client.js';
import { asksFirst } from './erase-form.js';
import { LOCK_STALE_MS, processAlive, removeFile, withFileLock } from './file-lock.js';
import { looksLikeIdentitySecret } from './identity-token.js';
import { autoSave, readJoinSettings, type JoinSettings } from './join-settings.js';

/** The clients `add-client` knows, by the name it is given. */
export const ADD_CLIENT_NAMES = ['claude', 'claude-desktop', 'cursor', 'codex', 'gemini', 'antigravity', 'copilot', 'cline', 'vscode'] as const;
export type AddClientName = (typeof ADD_CLIENT_NAMES)[number];

/** What each client is called in what `add-client` prints. */
export const ADD_CLIENT_TITLES: Readonly<Record<AddClientName, string>> = {
  claude: 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  codex: 'Codex CLI',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity CLI',
  copilot: 'GitHub Copilot',
  cline: 'Cline',
  vscode: 'VS Code',
};

/** The clients that cannot show a question from a server yet (0.18.0): SAIHM cannot ask before an erase there, whatever is set. */
export const SHOWS_NO_QUESTION: readonly AddClientName[] = ['gemini', 'cline'];

/**
 * The clients that do not hand a server's instructions to their agent (0.18.0; Cline's source, read 2026-12-25): SAIHM cannot tell
 * it there to save as its user goes, whatever is set.
 */
export const PASSES_NO_INSTRUCTIONS: readonly AddClientName[] = ['cline'];

/**
 * The opt-outs the new client's entry carries when the running identity has them set to `0`: each turns off a file SAIHM
 * otherwise keeps on this computer (the recall copy, the kept sign-in, the erasure feed), and the docs say to set it in
 * every AI client that uses the key. Carried exactly when the server reads it as off (the value `0`, untrimmed).
 */
const CARRIED_OPT_OUTS = ['SAIHM_RECALL_CACHE', 'SAIHM_SESSION_CACHE', 'SAIHM_ERASURE_FEED'] as const;

/** The settings that hold a path: written as a full one, since a client starts the server in a folder of its own. */
const PATH_SETTINGS = ['SAIHM_MASTER_SECRET_FILE', 'SAIHM_HOME', 'SAIHM_RECALL_CACHE_PATH', 'SAIHM_SEQ_STATE_PATH', 'SAIHM_STATE_DIR', 'SAIHM_ERASURE_FEED_DIR'] as const;

/**
 * Every setting an entry takes from the terminal when it is named in it (0.18.0): all this package reads but the key itself
 * and a ready-made sign-in, which are secrets, and those of one command (a test holds the list complete).
 */
export const NAMED_SETTINGS = [
  ...PATH_SETTINGS,
  'SAIHM_ENDPOINT_URL', 'SAIHM_OLD_SIGN_IN_ADDRESS', 'SAIHM_ERASE_CONFIRM', 'SAIHM_AUTO_SAVE', 'SAIHM_SELF_JOIN', 'SAIHM_TIER', 'SAIHM_PAYMENT_METHOD', 'SAIHM_RECALL_CACHE', 'SAIHM_SESSION_CACHE',
  'SAIHM_ERASURE_FEED', 'SAIHM_EVENTS', 'SAIHM_SHARE_MAP_STORE', 'SAIHM_EPHEMERAL_HOME', 'SAIHM_DISCOVERY_SOURCE',
] as const;

/** The settings that name the key an entry uses; SAIHM_HOME, where the default key is, names one as well. */
const KEY_SETTINGS = ['SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_MASTER_SECRET_FILE', 'SAIHM_MASTER_SECRET_HEX'] as const;

/** SAIHM's host before saihm.net: an entry that still names it gets the current endpoint, as every entry did before 0.18.0. */
const FORMER_HOST = 'saihm.coti.global';

/** Whether `name` is a client `add-client` knows. */
export function isAddClientName(name: string): name is AddClientName {
  return (ADD_CLIENT_NAMES as readonly string[]).includes(name);
}

/** Whether `path` is a file with something in it. */
const holdsSomething = (path: string): boolean => {
  try {
    const at = statSync(path);
    return at.isFile() && at.size > 0;
  } catch {
    return false;
  }
};

/** Where `client` keeps its user-level MCP settings, as its documentation and the README name the file. */
export function clientConfigPath(client: AddClientName, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  const home = homedir();
  const appData = env.APPDATA || pathJoin(home, 'AppData', 'Roaming');
  const xdg = env.XDG_CONFIG_HOME || pathJoin(home, '.config');
  const userConfig = (...parts: string[]): string =>
    platform === 'darwin'
      ? pathJoin(home, 'Library', 'Application Support', ...parts)
      : platform === 'win32'
        ? pathJoin(appData, ...parts)
        : pathJoin(xdg, ...parts);
  switch (client) {
    // Claude Code and Gemini CLI look where a variable of their own says (0.18.0; their documentation, read 2026-12-23).
    case 'claude': {
      // The file of an older Claude Code, which that app goes on using where it is there and not empty.
      const older = pathJoin(env.CLAUDE_CONFIG_DIR || pathJoin(home, '.claude'), '.config.json');
      return holdsSomething(older) ? older : pathJoin(env.CLAUDE_CONFIG_DIR || home, '.claude.json');
    }
    case 'claude-desktop':
      return userConfig('Claude', 'claude_desktop_config.json');
    case 'cursor':
      return pathJoin(home, '.cursor', 'mcp.json');
    case 'codex':
      return pathJoin(env.CODEX_HOME || pathJoin(home, '.codex'), 'config.toml');
    case 'gemini':
      return pathJoin(env.GEMINI_CLI_HOME || home, '.gemini', 'settings.json');
    case 'antigravity':
      return pathJoin(home, '.gemini', 'config', 'mcp_config.json');
    // ONE FILE FOR GITHUB COPILOT AND VS CODE (0.18.0): VS Code's own mcp.json is read by its Local harness alone, which it
    // removes in February 2027, and its documentation names this file for new setups (page of 2026-12-15, read 2026-12-23).
    case 'copilot':
    case 'vscode':
      return pathJoin(env.COPILOT_HOME || pathJoin(home, '.copilot'), 'mcp-config.json');
    case 'cline':
      return (
        env.CLINE_MCP_SETTINGS_PATH ||
        pathJoin(env.CLINE_DATA_DIR || pathJoin(env.CLINE_DIR || pathJoin(home, '.cline'), 'data'), 'settings', 'cline_mcp_settings.json')
      );
  }
}

/** Whether `path` is a folder. */
const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The clients on this computer (0.19.0), by the folders they make for themselves when they first run; nothing in one is read.
 * Gemini CLI and Antigravity CLI share `~/.gemini`, and each is known there by a folder that the other does not make. GitHub
 * Copilot and VS Code share one settings file, so they are one client here, VS Code where it is there.
 */
export function clientsHere(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): AddClientName[] {
  const home = homedir();
  const folderOf = (client: AddClientName): string => dirname(clientConfigPath(client, env, platform));
  const desktop = folderOf('claude-desktop');
  const folders: Readonly<Record<AddClientName, readonly string[]>> = {
    claude: [env.CLAUDE_CONFIG_DIR || pathJoin(home, '.claude')],
    'claude-desktop': [desktop],
    cursor: [folderOf('cursor')],
    codex: [folderOf('codex')],
    gemini: [pathJoin(folderOf('gemini'), 'tmp')],
    antigravity: [pathJoin(home, '.gemini', 'antigravity-cli'), folderOf('antigravity')],
    copilot: [folderOf('copilot')],
    cline: [env.CLINE_DIR || pathJoin(home, '.cline'), ...(env.CLINE_DATA_DIR || env.CLINE_MCP_SETTINGS_PATH ? [folderOf('cline')] : [])],
    vscode: [pathJoin(dirname(desktop), 'Code', 'User')],
  };
  const here = ADD_CLIENT_NAMES.filter((client) => folders[client].some(isFolder));
  return here.filter((client) => client !== 'copilot' || !here.includes('vscode'));
}

/** `text` as JSON, with or without a byte order mark; throws when it is not JSON. */
const parsed = (text: string): unknown => JSON.parse(text.replace(/^\ufeff/, ''));

/** `text` as JSON that may hold comments and trailing commas too, as VS Code reads its own; undefined when it is not even that. */
function looselyParsed(text: string): unknown {
  try {
    return parsed(text); // nearly each one is: the search below takes longer, and no very long text
  } catch {
    /* with comments, unfinished, or something else */
  }
  try {
    const bare = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[^]*?\*\//g, (_, words?: string) => words ?? ' ');
    return parsed(bare.replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_, words?: string, end?: string) => words ?? end ?? ''));
  } catch {
    return undefined;
  }
}

/**
 * VS Code's own settings file, where `add-client vscode` wrote before 0.18.0, when a `saihm` entry is still in it: beside the
 * entry in GitHub Copilot's file it would start SAIHM twice. With that entry's settings, which can name a key that is
 * nowhere else (undefined for them where the file cannot be made out); whether some of them can be `elsewhere`, where this does
 * not look ({@link outOfReach}); and whether it starts this package, as far as can be told. Undefined when there is none, or
 * it cannot be read.
 */
export function oldVsCodeEntry(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): { readonly file: string; readonly settings: Readonly<Record<string, unknown>> | undefined; readonly elsewhere: boolean; readonly ours: boolean } | undefined {
  const parts = ['Code', 'User', 'mcp.json'] as const;
  const file =
    platform === 'darwin'
      ? pathJoin(homedir(), 'Library', 'Application Support', ...parts)
      : platform === 'win32'
        ? pathJoin(env.APPDATA || pathJoin(homedir(), 'AppData', 'Roaming'), ...parts)
        : pathJoin(env.XDG_CONFIG_HOME || pathJoin(homedir(), '.config'), ...parts);
  let text: string;
  try {
    text = readFileSync(file, 'utf-8');
  } catch {
    return undefined;
  }
  if (!/"saihm"\s*:/.test(text)) return undefined;
  const root = looselyParsed(text);
  const servers = isObject(root) ? root.servers : undefined;
  const entry = isObject(servers) ? servers.saihm : undefined;
  if (root !== undefined && entry === undefined) return undefined; // the word stands in a comment, or in another place
  return isObject(entry)
    ? { file, settings: settingsIn(entry), elsewhere: outOfReach(entry), ours: startsThisPackage(entry) }
    : { file, settings: undefined, elsewhere: true, ours: true };
}

/** What the running identity is, as `add-client` reads it: its settings and the two facts about the default key. */
export interface AddClientFacts {
  readonly env: NodeJS.ProcessEnv;
  readonly selfJoin: boolean;
  readonly defaultKeyPath: string;
  readonly defaultKeyExists: boolean;
  readonly defaultEndpoint: string;
  /** What a join set for this computer (0.18.0; see join-settings.ts), where its key is the terminal's. */
  readonly joined?: JoinSettings;
}

/**
 * The settings the new client's entry carries, or why none are written. `noKey`: only because this terminal finds no key,
 * which an entry that names its own does not need (0.18.0; see {@link entryNamesKey}).
 */
export type AddClientSettings = { readonly env: Readonly<Record<string, string>> } | { readonly refused: string; readonly noKey?: true };

/** Whether a path setting has the shape of a key, passphrase or token, as given or once resolved to the full path written. */
function keyShaped(p: string): boolean {
  return displayableKeyPath(p) === null || displayableKeyPath(pathResolve(p)) === null;
}

/** Whether `p` is a regular file this user can read: a key file the new client could open. */
function readableFile(p: string): boolean {
  try {
    accessSync(p, fsConstants.R_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Whether an address has a user name or a password in it. */
function carriesSignIn(address: string): boolean {
  try {
    const { username, password } = new URL(address);
    return username !== '' || password !== '';
  } catch {
    return false; // not an address: the server says so when it starts
  }
}

/** The settings of the identity `facts` describe, for another client on this computer (see the module note). */
export function addClientSettings(facts: AddClientFacts): AddClientSettings {
  const v = (k: string): string => (facts.env[k] ?? '').trim();
  if (v('SAIHM_IDENTITY') || v('SAIHM_IDENTITY_PASSPHRASE'))
    return {
      refused:
        'this identity comes from SAIHM_IDENTITY and SAIHM_IDENTITY_PASSPHRASE, which carry the key itself, and add-client ' +
        "writes no key material. Set those two in the new client's settings yourself (its environment or secrets, never " +
        'a file in a repository).',
    };
  if (v('SAIHM_MASTER_SECRET_HEX'))
    return {
      refused:
        'this identity comes from SAIHM_MASTER_SECRET_HEX, which is the key itself, and add-client writes no key material. ' +
        "Keep the key in a file only you can read and set SAIHM_MASTER_SECRET_FILE to it, in both clients' settings.",
    };
  // A KEY WHERE A PATH BELONGS is refused before anything else is read, and named by its setting alone: a key,
  // passphrase or token pasted into a path field would otherwise be written into a second file, in a client whose
  // settings are often synced or shared.
  const keyFile = v('SAIHM_MASTER_SECRET_FILE');
  const home = v('SAIHM_HOME');
  if (keyFile && keyShaped(keyFile))
    return {
      refused:
        'SAIHM_MASTER_SECRET_FILE holds what looks like a key, passphrase or token rather than a path, so it is not copied ' +
        "or shown. Keep the key in a file only you can read, set SAIHM_MASTER_SECRET_FILE to that file's full path, then " +
        'run add-client again.',
    };
  if (home && keyShaped(home))
    return {
      refused:
        'SAIHM_HOME holds what looks like a key, passphrase or token rather than a directory, so it is not copied or shown. ' +
        'Set SAIHM_HOME to the full path of the folder your key is in, then run add-client again.',
    };
  const endpoint = v('SAIHM_ENDPOINT_URL') || facts.defaultEndpoint;
  try {
    const u = new URL(endpoint);
    if (u.username || u.password) return { refused: 'SAIHM_ENDPOINT_URL carries a user name or password, which add-client does not copy.' };
  } catch {
    return { refused: 'SAIHM_ENDPOINT_URL is not a URL. Fix it where the first client sets it, then run add-client again.' };
  }
  const out: Record<string, string> = { SAIHM_ENDPOINT_URL: endpoint };
  if (keyFile) {
    out.SAIHM_MASTER_SECRET_FILE = pathResolve(keyFile);
    // A KEY FILE THAT IS NOT THERE would start the new client on a setting it cannot use.
    if (!readableFile(out.SAIHM_MASTER_SECRET_FILE))
      return {
        refused:
          'SAIHM_MASTER_SECRET_FILE names no file you can read here, so the new client could not use it. Set it to the ' +
          'full path of the key file your first client uses, then run add-client again.',
      };
  }
  if (home) out.SAIHM_HOME = pathResolve(home);
  const optOuts = (): AddClientSettings => {
    for (const name of CARRIED_OPT_OUTS) if (facts.env[name] === '0') out[name] = '0';
    // What a join set for this computer counts where the terminal says nothing: a new entry says the same.
    out.SAIHM_ERASE_CONFIRM = (v('SAIHM_ERASE_CONFIRM') || facts.joined?.SAIHM_ERASE_CONFIRM) === '0' ? '0' : '1';
    const joinSaves = facts.joined?.SAIHM_AUTO_SAVE;
    out.SAIHM_AUTO_SAVE = autoSave(facts.env.SAIHM_AUTO_SAVE) ?? (joinSaves === undefined ? '1' : (autoSave(joinSaves) ?? '0'));
    return { env: out };
  };
  if (!facts.selfJoin) {
    if (!keyFile) {
      if (!facts.defaultKeyExists)
        return { refused: 'no SAIHM key is configured here. Run add-client with the SAIHM_* settings the first client uses.', noKey: true };
      // SAIHM_HOME passed the test above, so only the home folder's own path can give the default key this shape.
      if (displayableKeyPath(facts.defaultKeyPath) === null)
        return {
          refused:
            'the path of your home folder, where ~/.saihm is, holds what looks like a key, passphrase or token, so ' +
            "add-client does not write it into another client's settings. Keep your key in a folder whose path does not, " +
            "set SAIHM_HOME to that folder in both clients' settings, then run add-client again.",
        };
      out.SAIHM_MASTER_SECRET_FILE = facts.defaultKeyPath;
    }
    out.SAIHM_SELF_JOIN = '0';
    out.SAIHM_TIER = planSetting(facts.env.SAIHM_TIER)?.trim() ?? 'FREE';
    if (v('SAIHM_PAYMENT_METHOD')) out.SAIHM_PAYMENT_METHOD = v('SAIHM_PAYMENT_METHOD');
    return optOuts();
  }
  if (!keyFile && !facts.defaultKeyExists)
    return {
      refused: home
        ? 'the folder SAIHM_HOME names holds no SAIHM key. Set it to the folder your key is in, or leave it out, then run add-client again.'
        : 'there is no SAIHM identity on this computer yet. Join in one client first (say "Add SAIHM"), then add the ' +
          'others: they use the same key, with no second join.',
      noKey: true,
    };
  return optOuts();
}

/**
 * The settings named in the terminal, for a new entry and one that is there alike (0.18.0), or why none are written. Blank
 * counts as not named, as everywhere. A path is written in full, a plan by its name; a value with the shape of a key,
 * passphrase or token is refused, unshown, and so are an address with a user name or password in it, an answer to the
 * question before an erase that is neither 1 nor 0: `off` would switch it on; and a word on saving that this does not know.
 */
export function settingsNamedHere(env: NodeJS.ProcessEnv): AddClientSettings {
  const out: Record<string, string> = {};
  for (const name of NAMED_SETTINGS) {
    const value = (env[name] ?? '').trim();
    if (value === '') continue;
    if (keyShaped(value))
      return { refused: `${name} holds what looks like a key, passphrase or token, so it is not copied or shown. Fix it, then run add-client again.` };
    if ((name === 'SAIHM_ENDPOINT_URL' || name === 'SAIHM_OLD_SIGN_IN_ADDRESS') && carriesSignIn(value))
      return { refused: `${name} carries a user name or password, which add-client does not copy.` };
    if (name === 'SAIHM_ERASE_CONFIRM' && value !== '1' && value !== '0')
      return { refused: 'SAIHM_ERASE_CONFIRM takes 1, to be asked before SAIHM erases a memory, or 0, not to be asked. Set one of the two, then run add-client again.' };
    if (name === 'SAIHM_AUTO_SAVE' && autoSave(value) === undefined)
      return { refused: 'SAIHM_AUTO_SAVE takes 1, to have your agent save as you go, ask, to have it offer that first, or 0, for neither. Set one of the three, then run add-client again.' };
    out[name] = (PATH_SETTINGS as readonly string[]).includes(name) ? pathResolve(value) : name === 'SAIHM_TIER' ? (planSetting(value) ?? value) : value;
  }
  return { env: out };
}

/** The `saihm` entry in a JSON settings file, in the client's documented form. */
function jsonEntry(client: AddClientName, env: Readonly<Record<string, string>>): Record<string, unknown> {
  const entry: Record<string, unknown> = { command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { ...env } };
  // Cline counts a start-up time in seconds, and gives a server only a few of them without one.
  if (client === 'cline') return { ...entry, timeout: 60 };
  if (client === 'copilot' || client === 'vscode') return { type: 'stdio', ...entry, tools: ['*'] };
  return client === 'claude' ? { type: 'stdio', ...entry } : entry;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/** Whether these settings name the key to use: the key, the file it is in, or the folder where the default one is. */
export const namesKey = (settings: Readonly<Record<string, unknown>>): boolean => [...KEY_SETTINGS, 'SAIHM_HOME'].some((k) => filled(settings[k]));

/** The settings an entry holds itself; none where it has no `env`. */
const settingsIn = (entry: Record<string, unknown>): Record<string, unknown> => (isObject(entry.env) ? { ...entry.env } : {});

/** The words an entry starts its server with; none where it has no command. */
const wordsOf = (entry: Record<string, unknown>): string[] =>
  typeof entry.command === 'string' ? [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter((w): w is string => typeof w === 'string') : [];

/**
 * Whether an entry starts this package, by whatever command: a pinned version, `cmd /c npx`, a line for a shell, a path to
 * its program; or a program this does not know that is given a SAIHM key, such as a checkout of one's own. The standard
 * client is another program: its sign-in is made for it, and it uses no key.
 */
function startsThisPackage(entry: Record<string, unknown>): boolean {
  const words = wordsOf(entry);
  if (words.some((w) => /@saihm[\\/]mcp-server-pro(?![\w-])|saihm-mcp-server-pro/.test(w))) return true;
  return words.length > 0 && !words.some((w) => /@saihm[\\/]mcp-server(?![\w-])/.test(w)) && (namesKey(settingsIn(entry)) || words.some((w) => w.includes('SAIHM_')));
}

/**
 * Whether what this writes may not reach the server an entry starts: its command hands SAIHM settings over itself, which win,
 * or starts it in a container or on another system, where the entry's settings do not arrive; or it takes more of them from a
 * file, `envFile`, as Cursor and VS Code have it, and nothing says which of the two counts.
 */
const outOfReach = (entry: Record<string, unknown>): boolean =>
  filled(entry.envFile) ||
  /(?:^|[\\/])(?:docker|podman|nerdctl|wsl|ssh)(?:\.exe)?$/i.test(wordsOf(entry)[0] ?? '') || wordsOf(entry).some((w) => /SAIHM_[A-Z_]+=/.test(w));

/**
 * The version of this package that an entry pins, where it is one from before 0.18.0, which erases without a question whatever
 * the entry says; null where its command does not say which: a program on this computer, or a range that this does not work
 * out; undefined where npx takes a later one: with no version, a tag, or a range that has no end.
 */
function olderVersion(entry: Record<string, unknown>): string | null | undefined {
  const named = /(?:^|[\s"'=])@saihm\/mcp-server-pro(?:@([^\s"']+))?(?![^\s"'])/.exec(wordsOf(entry).join(' '));
  if (named === null) return null;
  if (/@saihm\/mcp-server-pro@[^"']*[<*|]/.test(wordsOf(entry).join(' '))) return null;
  return /^[~^=v]{0,3}0\.(?:\d|1[0-7])(?:\.[\w.+-]{1,40})?$/.test(named[1] ?? '') ? named[1] : undefined;
}

/** Whether a path counts from the folder a program is started in. One that starts with `~` does as well, but is never meant so. */
const relative = (p: string): boolean => !isAbsolute(p) && !p.startsWith('~') && !keyShaped(p);

/** Whether something is at `p` that is neither a file nor a folder: a pipe gives its text once, and keeps its reader waiting. */
function isPipe(p: string): boolean {
  try {
    const at = statSync(p);
    return !at.isFile() && !at.isDirectory();
  } catch {
    return false;
  }
}

/** Every setting that decides which key a server takes, and whether it takes the one in its folder. */
const DECIDES_THE_KEY = [...KEY_SETTINGS, 'SAIHM_HOME', 'SAIHM_SELF_JOIN', 'SAIHM_TIER', 'SAIHM_PAYMENT_METHOD'] as const;

/**
 * The key a server started with `settings` uses, found as that server finds it (0.18.0): its agent ID, or why there is none.
 * Undefined where this cannot tell: the AI app fills a setting in as it starts the server (`${input:key}`), or gives it another
 * home folder; a path in it counts from the folder the app starts it in; or its key comes through a pipe. Writes nothing, keeps
 * nothing of the key, and leaves this process's own settings as they were.
 */
export function keyWith(settings: Readonly<Record<string, unknown>>): { readonly agentIdHash: string } | { readonly none: unknown } | undefined {
  if (
    DECIDES_THE_KEY.some((k) => /\$|%\w+%/.test(String(settings[k] ?? ''))) ||
    (!namesKey(settings) && (filled(settings.HOME) || filled(settings.USERPROFILE))) ||
    (KEY_SETTINGS.some((k) => filled(settings[k])) ? ['SAIHM_MASTER_SECRET_FILE'] : ['SAIHM_HOME']).some((k) => filled(settings[k]) && relative(String(settings[k]))) ||
    isPipe(String(settings.SAIHM_MASTER_SECRET_FILE ?? ''))
  )
    return undefined;
  const own = new Map<string, string | undefined>();
  try {
    for (const k of DECIDES_THE_KEY) {
      own.set(k, process.env[k]);
      if (settings[k] === undefined || settings[k] === null) delete process.env[k];
      else process.env[k] = String(settings[k]);
    }
    const { master } = resolveIdentityFromEnv();
    try {
      return { agentIdHash: toHex(deriveIdentity(master).agentIdHash) };
    } finally {
      master.fill(0);
    }
  } catch (none) {
    return { none };
  } finally {
    for (const k of DECIDES_THE_KEY) {
      const v = own.get(k);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** The settings in the entry of `client`'s file that starts this package (0.18.0); undefined when it has none, or is not one this reads. */
export function entrySettings(client: AddClientName, path: string = clientConfigPath(client)): Readonly<Record<string, unknown>> | undefined {
  if (client === 'codex') return undefined;
  try {
    const servers = (parsed(readFileSync(path, 'utf-8')) as Record<string, unknown> | null)?.mcpServers;
    const old = isObject(servers) ? servers.saihm : undefined;
    return isObject(old) && startsThisPackage(old) ? settingsIn(old) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether that entry names its own key (0.18.0): a setting of it can then be changed from a terminal that finds no key, as
 * where the key is in that entry alone.
 */
export const entryNamesKey = (client: AddClientName, path?: string): boolean => namesKey(entrySettings(client, path) ?? {});

/** The entries that start this package in Claude Code for one folder alone, and in the file that VS Code had before 0.18.0. */
function otherEntries(client: AddClientName): Array<Readonly<Record<string, unknown>>> {
  if (client === 'vscode') return [oldVsCodeEntry()].flatMap((old) => (old?.ours === true && old.settings !== undefined ? [old.settings] : []));
  if (client !== 'claude') return [];
  try {
    const folders = (parsed(readFileSync(clientConfigPath('claude'), 'utf-8')) as Record<string, unknown> | null)?.projects;
    return Object.values(isObject(folders) ? folders : {}).flatMap((folder) => {
      const entry = isObject(folder) && isObject(folder.mcpServers) ? folder.mcpServers.saihm : undefined;
      return isObject(entry) && startsThisPackage(entry) ? [settingsIn(entry)] : [];
    });
  } catch {
    return [];
  }
}

/**
 * Whether Claude Code has SAIHM by its plugin (0.19.0), installed and switched on for all its projects. The plugin brings a server of
 * its own: an entry beside it would start a second one, with the same tools. It names no key, so it starts with the one in its usual place.
 */
export function pluginInClaude(env: NodeJS.ProcessEnv = process.env): boolean {
  const named = (file: string, list: string): Record<string, unknown> => {
    try {
      const said = parsed(readFileSync(pathJoin(env.CLAUDE_CONFIG_DIR || pathJoin(homedir(), '.claude'), file), 'utf-8'));
      return isObject(said) && isObject(said[list]) ? said[list] : {};
    } catch {
      return {}; // not there, or not as Claude Code writes it
    }
  };
  const [on, installed] = [named('settings.json', 'enabledPlugins'), named(pathJoin('plugins', 'installed_plugins.json'), 'plugins')];
  return Object.keys(on).some((name) => name.startsWith('saihm@') && on[name] === true && name in installed);
}

/**
 * The keys that an app names itself (0.19.0), for whoever would start a second memory beside them: the `files` that this user can
 * read, and whether there is one that is `closed`, not to be taken from there, as a key in the settings themselves.
 */
export function keysOfApp(client: AddClientName): { readonly files: readonly string[]; readonly closed: boolean } {
  const files: string[] = [];
  let closed = false;
  for (const settings of client === 'codex' ? [codexSays().settings] : [entrySettings(client), ...otherEntries(client)]) {
    if (settings === undefined || !namesKey(settings)) continue;
    const inline = ['SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_MASTER_SECRET_HEX'].some((k) => filled(settings[k]));
    const file = filled(settings.SAIHM_MASTER_SECRET_FILE) ? String(settings.SAIHM_MASTER_SECRET_FILE) : joinedKeyIn(settings);
    if (!inline && isAbsolute(file) && readableFile(file) && !keyShaped(file)) files.push(file);
    else closed = true;
  }
  return { files, closed };
}

/**
 * Whether the server in an app's entry starts with the key that is in use here (0.19.0): one that the entry names, or else the one
 * in its usual place. Undefined where this cannot tell, as of a setting that the app fills in.
 */
export function sharesKeyHere(client: AddClientName): boolean | undefined {
  const here = keyWith(Object.fromEntries(DECIDES_THE_KEY.map((k) => [k, process.env[k]])));
  const its = keyWith(client === 'codex' ? codexSays().settings : (entrySettings(client) ?? {}));
  if (its === undefined || here === undefined || !('agentIdHash' in here)) return undefined;
  return 'agentIdHash' in its && its.agentIdHash === here.agentIdHash;
}

/** The key file that a join makes, in the folder `settings` name for it. */
const joinedKeyIn = (settings: Readonly<Record<string, unknown>>): string =>
  pathJoin(filled(settings.SAIHM_HOME) ? String(settings.SAIHM_HOME) : pathJoin(homedir(), '.saihm'), 'free-identity.key');

/**
 * `settings` of an entry as a server started with them goes by them (0.18.0): where they say nothing of saving or of the question
 * before an erase, what the join that made their key set (see join-settings.ts).
 */
function asRead(settings: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const inline = ['SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_MASTER_SECRET_HEX'].some((k) => filled(settings[k]));
  const keyFile = filled(settings.SAIHM_MASTER_SECRET_FILE) ? String(settings.SAIHM_MASTER_SECRET_FILE) : inline || String(settings.SAIHM_SELF_JOIN) === '0' ? null : joinedKeyIn(settings);
  return { ...readJoinSettings(keyFile), ...Object.fromEntries(Object.entries(settings).filter(([, v]) => String(v ?? '').trim() !== '')) };
}

/**
 * `settings` with what a server cannot start without while self-join is off (0.18.0): it then reads no key but the one a
 * setting names, so the key file in the entry's folder is named, and a plan, which FREE finds.
 */
function complete<T extends Record<string, unknown>>(settings: T): T {
  if (String(settings.SAIHM_SELF_JOIN) !== '0') return settings;
  const more: Record<string, string> = {};
  if (!KEY_SETTINGS.some((k) => filled(settings[k])))
    more.SAIHM_MASTER_SECRET_FILE = joinedKeyIn(settings);
  if (!['SAIHM_TIER', 'SAIHM_AUTH_HEADER', 'SAIHM_IDENTITY'].some((k) => filled(settings[k]))) more.SAIHM_TIER = 'FREE';
  return { ...settings, ...more };
}

/** A new entry: the settings the terminal's identity needs, and every one named in it. */
const newEntry = (client: AddClientName, env: Readonly<Record<string, string>>, named: Readonly<Record<string, string>>): Record<string, unknown> =>
  jsonEntry(client, complete({ ...env, ...named }));

/**
 * The entry `old`, which is there already and starts this package, with what this run sets (0.18.0): every setting NAMED in
 * the terminal takes its value from there, what a new entry has and this one lacks is added (but for the question before an
 * erase and the word on saving), and everything else in it stays: other settings and variables, a pinned version, what the
 * client itself keeps in it.
 *
 * THE KEY IS CHANGED ONLY WHEN THE TERMINAL NAMES ONE (SAIHM_MASTER_SECRET_FILE or SAIHM_HOME): then the entry's own goes,
 * since two would refuse to start or open another memory than the one meant, and with it what belongs to it: a ready-made
 * sign-in, and the plan, which FREE finds for any key. Named by nobody, it stays, `keepsKey`.
 */
function mergedEntry(
  client: AddClientName,
  old: Record<string, unknown>,
  env: Readonly<Record<string, string>>,
  named: Readonly<Record<string, string>>,
): { readonly entry: Record<string, unknown>; readonly keepsKey: boolean } {
  const settings = settingsIn(old);
  const takesKey = namesKey(named);
  const keepsKey = !takesKey && namesKey(settings);
  if (takesKey) {
    for (const k of [...KEY_SETTINGS, 'SAIHM_AUTH_HEADER', 'SAIHM_PAYMENT_METHOD']) delete settings[k];
    if (filled(settings.SAIHM_TIER)) settings.SAIHM_TIER = 'FREE';
  }
  try {
    if (new URL(String(settings.SAIHM_ENDPOINT_URL)).hostname === FORMER_HOST) delete settings.SAIHM_ENDPOINT_URL;
  } catch {
    /* none there, or not a URL: the server says so when it starts */
  }
  for (const [k, v] of Object.entries(env)) if (!(k in settings) && !['SAIHM_ERASE_CONFIRM', 'SAIHM_AUTO_SAVE'].includes(k) && !(k === 'SAIHM_MASTER_SECRET_FILE' && keepsKey)) settings[k] = v;
  Object.assign(settings, named);
  const fresh = jsonEntry(client, {});
  // How it is started is its own, whole: a program named by its path takes none of the words that npx needs.
  if (!('args' in old)) delete fresh.args;
  return { entry: { ...fresh, ...old, env: complete(settings) }, keepsKey };
}

/** The `env` line of the `[mcp_servers.saihm]` table for Codex CLI, each value a TOML basic string. */
function codexEnvLine(env: Readonly<Record<string, string>>): string {
  return `env = { ${Object.entries(env).map(([k, val]) => `${k} = ${JSON.stringify(val)}`).join(', ')} }`;
}

/** The `[mcp_servers.saihm]` table for Codex CLI. */
export function tomlTable(env: Readonly<Record<string, string>>): string {
  return ['[mcp_servers.saihm]', 'command = "npx"', 'args = ["-y", "@saihm/mcp-server-pro"]', codexEnvLine(env), 'startup_timeout_sec = 60', ''].join('\n');
}

/**
 * The `env` line of the table `add-client` writes to a new Codex CLI `config.toml`, for pasting into one that is there
 * already (the table's other lines are fixed). Null when a value has the shape of a key, passphrase or token, so that no
 * value is shown.
 */
export function codexByHand(env: Readonly<Record<string, string>>): { readonly envLine: string } | null {
  if (Object.values(env).some((val) => displayableKeyPath(val) === null)) return null;
  return { envLine: codexEnvLine(env) };
}

/** A text in TOML, in each of its four forms. */
const TOML_TEXT = /("""[^]*?"""|'''[^]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')/.source;

/**
 * What Codex CLI's own file says of SAIHM (0.19.0). Its own command writes over an entry without a word, key and all, and TOML has
 * many ways to write one. So only a file without the word itself is `free`; `entry`: one of this package is there, in the form that
 * Codex CLI and this client write; `unsure`: the word stands there in another way, or for another program. And the SAIHM settings in
 * it, wherever they stand, and whether that entry is switched `off`.
 */
export function codexSays(path: string = clientConfigPath('codex')): {
  readonly saihm: 'free' | 'entry' | 'unsure';
  readonly settings: Readonly<Record<string, string>>;
  readonly off: boolean;
} {
  const settings: Record<string, string> = {};
  let text: string;
  try {
    text = readFileSync(path, 'utf-8');
  } catch (e) {
    return { saihm: nodeErrorCode(e) === 'ENOENT' ? 'free' : 'unsure', settings, off: false };
  }
  if (!/saihm/i.test(text)) return { saihm: 'free', settings, off: false };
  const bare = text.replace(new RegExp(`${TOML_TEXT}|#[^\\n]*`, 'g'), (_, words?: string) => words ?? ''); // without what is only a comment
  let inside = false;
  const own = bare
    .split('\n')
    .filter((line) => (/^\s*\[/.test(line) ? (inside = /^\s*\[\s*mcp_servers\s*\.\s*["']?saihm["']?\s*[\].]/.test(line)) : inside))
    .join('\n');
  const ours = /@saihm[\\/]+mcp-server-pro(?![\w-])|saihm-mcp-server-pro|SAIHM_(?:MASTER_SECRET|IDENTITY|HOME)/.test(own);
  // Of its own entry where there is one; else of the whole file, in which one may stand in another form.
  for (const [, name, value] of (ours ? own : bare).matchAll(new RegExp(`(SAIHM_[A-Z_]+)["']?\\s*=\\s*${TOML_TEXT}`, 'g'))) {
    let said = '$'; // as a value that an app fills in: what it is, this cannot tell
    try {
      const one = /^(?:"""|''')/.test(value!) ? value!.slice(2, -2) : value!; // Codex CLI writes a path with a ' in it between three
      said = one.startsWith("'") ? one.slice(1, -1) : String(JSON.parse(one));
    } catch {
      // an escape that JSON does not have
    }
    settings[name!] = (settings[name!] ?? said) === said ? said : '$';
  }
  return { saihm: ours ? 'entry' : 'unsure', settings, off: /^\s*enabled\s*=\s*false\b/m.test(own) };
}

/** Whether the question before an erase may be switched off (0.18.0): `ask` a person first, `keep` it, or `allow` it. */
export type SwitchOff = 'ask' | 'keep' | 'allow';

/**
 * What the entry becomes: the file's new text; whether it is `new`, an entry that was there `changed` or the `same`, or one that
 * started another program `replaced`; whether it keeps a key of its own; the settings it has then, those it had when they
 * named a key, and the names of those that this run set; whether the client has it switched off; what it says of saving then
 * ({@link autoSave}); and, of the question before an erase, the older version it pins ({@link olderVersion}), whether it is to be
 * asked by the entry as it is then (undefined: not set), and whether it was kept though the terminal says 0.
 */
interface EntryPlan {
  readonly text: string;
  readonly was: 'new' | 'changed' | 'same' | 'replaced';
  readonly keepsKey: boolean;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly had: Readonly<Record<string, unknown>> | undefined;
  readonly set: readonly string[];
  readonly switchedOff: boolean;
  readonly saves: ReturnType<typeof autoSave>;
  readonly olderVersion: string | null | undefined;
  readonly asks: boolean | undefined;
  readonly stillAsks: boolean;
}

/** Whether settings have SAIHM ask before an erase; undefined where they do not say. */
const asksBy = ({ SAIHM_ERASE_CONFIRM: set }: Readonly<Record<string, unknown>>): boolean | undefined => (String(set ?? '').trim() === '' ? undefined : asksFirst(set));

/**
 * `text` (a client's settings file as it is, or undefined when there is none) with the `saihm` entry set to `env` and what is
 * `named` in the terminal, or, where one is there that starts this package, changed by what is named ({@link mergedEntry});
 * null when the file is not one this can keep: JSON that does not parse or is not an object, or for Codex CLI, any file at
 * all, since Codex CLI's file is only ever created (see the module note); null, too, for an entry this cannot change.
 */
export function withSaihmEntry(client: AddClientName, text: string | undefined, env: Readonly<Record<string, string>>, named: Readonly<Record<string, string>> = {}): string | null {
  const plan = entryPlan(client, text, env, named);
  return typeof plan === 'string' ? null : plan.text;
}

/**
 * {@link withSaihmEntry}, with all that a run says of it. THE QUESTION BEFORE AN ERASE (0.18.0) is switched off as `switchOff`
 * says: it is looked for here, in the text to be changed, so that no other run can switch it on between the look and the write.
 */
function entryPlan(
  client: AddClientName,
  text: string | undefined,
  env: Readonly<Record<string, string>>,
  given: Readonly<Record<string, string>>,
  switchOff: SwitchOff = 'allow',
): EntryPlan | 'unkept' | 'comments' | 'by-hand' | 'asks-now' {
  if (client === 'codex') {
    const settings = complete({ ...env, ...given });
    return text === undefined
      ? { text: tomlTable(settings), was: 'new', keepsKey: false, settings, had: undefined, set: Object.keys(settings), switchedOff: false, saves: autoSave(settings.SAIHM_AUTO_SAVE), olderVersion: undefined, asks: asksBy(settings), stillAsks: false }
      : 'unkept';
  }
  let root: unknown = {};
  if (text !== undefined && text.trim() !== '') {
    try {
      root = parsed(text);
    } catch {
      return looselyParsed(text) === undefined ? 'unkept' : 'comments';
    }
  }
  if (!isObject(root)) return 'unkept';
  const servers = root.mcpServers ?? undefined;
  if (servers !== undefined && !isObject(servers)) return 'unkept';
  const old = servers?.saihm;
  const ours = isObject(old) && startsThisPackage(old);
  if (ours && outOfReach(old)) return 'by-hand';
  const before = ours ? settingsIn(old) : {};
  const { SAIHM_ERASE_CONFIRM: wanted, ...others } = given;
  const asksNow = wanted === '0' && asksBy(asRead(ours ? before : env)) === true;
  if (asksNow && switchOff === 'ask') return 'asks-now';
  const stillAsks = asksNow && switchOff === 'keep';
  const named = stillAsks ? others : given;
  const { entry, keepsKey } = ours ? mergedEntry(client, old, env, named) : { entry: newEntry(client, env, named), keepsKey: false };
  // The question that a join alone switched on goes with the entry to another key: it is never lost by the way.
  if (ours && asksBy(asRead(before)) === true && asksBy(asRead(settingsIn(entry))) === undefined) entry.env = { ...settingsIn(entry), SAIHM_ERASE_CONFIRM: '1' };
  const settings = settingsIn(entry);
  root.mcpServers = { ...servers, saihm: entry };
  return {
    text: (text?.startsWith('\ufeff') ? '\ufeff' : '') + JSON.stringify(root, null, 2) + '\n',
    was: ours ? (isDeepStrictEqual(entry, old) ? 'same' : 'changed') : old === undefined ? 'new' : 'replaced',
    keepsKey,
    settings,
    had: namesKey(before) ? before : undefined,
    // Those named in the terminal first, then what else is another value than before.
    set: [...new Set([...(ours ? Object.keys(named) : []), ...Object.keys(settings).filter((k) => settings[k] !== before[k])])],
    switchedOff: entry.disabled === true,
    saves: autoSave(asRead(settings).SAIHM_AUTO_SAVE),
    olderVersion: olderVersion(entry),
    asks: asksBy(asRead(settings)),
    stillAsks,
  };
}

/**
 * What a settings file says of keys: every value in it with the shape of a key, passphrase or token, every key file and SAIHM
 * folder it names, and every sign-in made for SAIHM; none in an empty file. `text` is JSON or blank: anything else throws.
 */
function keysIn(text: string): ReadonlySet<string> {
  const found = new Set<string>();
  if (text.trim() === '') return found;
  JSON.parse(text.replace(/^\ufeff/, ''), (k, v: unknown) => {
    if (typeof v === 'string' && (looksLikeIdentitySecret(v) || (['SAIHM_MASTER_SECRET_FILE', 'SAIHM_HOME', 'SAIHM_AUTH_HEADER'].includes(k) && filled(v)))) found.add(v);
    if (k === 'saihm' && isObject(v) && isObject(v.headers) && filled(v.headers.Authorization)) found.add(String(v.headers.Authorization));
    return v;
  });
  return found;
}

/** Whether `file` is seen to have exactly the bytes of `read`, and is no link: what that leads to may be what is replaced next. */
function hasExactly(file: string, read: Buffer): boolean {
  try {
    const at = lstatSync(file);
    return at.isFile() && at.size === read.length && readFileSync(file).equals(read);
  } catch {
    return false;
  }
}

/**
 * Where the copy of `file` as it was `read` goes (0.18.0): the first free name of `<file>.saihm-backup`, `-2`, `-3` and so on. An
 * earlier copy is never written over, whatever is in it: that can be nowhere else. Where one has these very bytes, it is the
 * copy, and none is made. `earlier`: the others that are there, also behind a name that a person has made free again.
 */
function backupName(file: string, read: Buffer): { readonly name: string; readonly isNew: boolean; readonly earlier: readonly string[] } {
  const first = `${file}.saihm-backup`;
  let names: string[] = [];
  try { names = readdirSync(dirname(file)); } catch { /* not this account's to list: they stay all the same */ }
  const there = names.filter((name) => name.replace(/-\d+$/, '') === basename(first)).map((name) => pathJoin(dirname(file), name));
  const same = there.find((name) => hasExactly(name, read));
  let name = same ?? first;
  // Each turn passes a name that is taken, so this ends; one that cannot be asked for throws, and nothing is written.
  for (let n = 2; same === undefined && lstatSync(name, { throwIfNoEntry: false }) !== undefined; n++) name = `${first}-${n}`;
  return { name, isNew: same === undefined, earlier: there.filter((other) => other !== name) };
}

/**
 * What writing an entry did: the file; the copy of the file as it was (undefined when there was none), and the earlier ones
 * beside it ({@link backupName}); what became of the entry ({@link EntryPlan}); the agent ID of the key it starts with, where
 * this computer can tell; and whether another key than that one, or a sign-in, is now named by the copy, and by the entry no more.
 */
export interface AddClientWrite extends Omit<EntryPlan, 'text' | 'settings' | 'had'> {
  readonly file: string;
  readonly backup: string | undefined;
  readonly earlier: readonly string[];
  readonly agentIdHash: string | undefined;
  readonly keyOnlyInBackup: boolean;
}

/**
 * Why nothing was written: `unkept`, a file {@link withSaihmEntry} cannot keep, and `comments`, one it could not keep the
 * comments or trailing commas of; `by-hand`, an entry whose settings do not come from its `env` ({@link outOfReach});
 * `codex-file-there`, a Codex CLI `config.toml` that is there already, which is never changed; `link-to-nothing`, a settings
 * file that cannot be reached: its path runs through a link to nothing, a link loop or a file; `asks-now`, an entry that has
 * SAIHM ask before an erase, which this run would switch off ({@link SwitchOff}); `busy`, a file that another program keeps
 * writing: never finished while this waited, or another one each time it was to be replaced; `none`, why the entry would start
 * with no key.
 */
export type AddClientRefusal = 'unkept' | 'comments' | 'by-hand' | 'codex-file-there' | 'link-to-nothing' | 'asks-now' | 'busy' | { readonly none: unknown };

/** True when `folder`, or a folder above it, cannot be reached: a link that does not resolve or loops, or a file where a folder should be (0.16.0). */
function throughBrokenLink(folder: string): boolean {
  for (let at = folder; ; at = dirname(at)) {
    try {
      if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) realpathSync(at);
    } catch {
      return true;
    }
    if (dirname(at) === at) return false;
  }
}

/**
 * The settings file's folder, made 700 when it is not there. False when that folder, or one above it, is a link to
 * nothing, a link loop or a file (0.16.0), said as plainly as a settings file that is: nothing is
 * written. Any other failure throws.
 */
function makeSettingsFolder(file: string): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    return true;
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(nodeErrorCode(e)) && throughBrokenLink(dirname(file))) return false;
    throw e;
  }
}

/** The longest a run waits for another one that is writing the same settings file. */
const LOCK_WAIT_MS = 10_000;
/** How often a run starts over because the settings file, or a copy beside it, is another one by then. */
const STARTS_OVER = 2;

/**
 * A new file `tmp` with `content` and `mode`, whole and on the disk: renamed over another one, it takes its place at once. It
 * gets the owner and the group of the one it is `like`, where this account may give them: who runs this is not always whose app
 * reads it.
 */
function writeWhole(tmp: string, content: string | Buffer, mode: number, like: { readonly uid: number; readonly gid: number } | undefined): void {
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, content);
    try {
      if (like !== undefined) fchownSync(fd, like.uid, like.gid);
    } catch {
      /* not this account's to give */
    }
    try {
      fchmodSync(fd, mode);
    } catch {
      // A network share whose files are another account's gives them rights of its own. Where it keeps the 600 this one was made with,
      // nobody here could read the settings any more: that throws, and they stay as they were.
      accessSync(tmp, fsConstants.R_OK);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** `tmp` in the place of `target`, or gone where that fails. */
function putInPlace(tmp: string, target: string): void {
  try {
    renameSync(tmp, target);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* gone already */
    }
    throw e;
  }
}

/** What is in `file`; undefined when it is not there. */
function contentOf(file: string): Buffer | undefined {
  try {
    return readFileSync(file);
  } catch (e) {
    if (nodeErrorCode(e) !== 'ENOENT') throw e;
    return undefined;
  }
}

/** When `file` was last written, as its folder says; undefined when it is not there. */
const lastWritten = (file: string): bigint | undefined => statSync(file, { bigint: true, throwIfNoEntry: false })?.mtimeNs;

const PAUSE = new Int32Array(new SharedArrayBuffer(4));

/**
 * What is in `file` once no other program is in the middle of writing it (0.18.0): one that saves in place empties it first, and
 * taken for no settings, everything in it was lost. Empty or unfinished, it is waited for until nobody has written it for a
 * second, and is then as it is, with the `time` it was last written; `busy` where that takes more than 3. The seconds are counted
 * here: the time a file says is its folder's, and any clock can be set.
 */
function settled(file: string): { readonly read: Buffer | undefined; readonly time?: bigint } | 'busy' {
  const began = performance.now();
  for (let [was, since] = ['', began]; ; ) {
    const read = contentOf(file);
    const text = read?.toString('utf-8') ?? '{}';
    if (text.trim() !== '' && looselyParsed(text) !== undefined) return { read };
    // With its time, which is only compared with itself: the same text can have been written once more.
    const time = lastWritten(file);
    const [is, now] = [`${time} ${text}`, performance.now()];
    if (is !== was) [was, since] = [is, now];
    if (now - since > 1_000) return time === undefined ? { read } : { read, time };
    if (now - began > 3_000) return 'busy';
    Atomics.wait(PAUSE, 0, 0, 100);
  }
}

/**
 * Remove what a run that was stopped in the middle left beside `file`: a part or a copy of it, with whatever is in that. At any
 * age where its process is gone, or has this one's number, for this one has written nothing yet; else once it is old.
 */
function removeLeftovers(file: string): void {
  const start = `${basename(file)}.saihm-tmp.`;
  let names: string[] = [];
  try { names = readdirSync(dirname(file)); } catch { /* not there, or not this account's to list */ }
  for (const name of names) {
    if (!name.startsWith(start)) continue;
    const left = `${dirname(file)}/${name}`;
    const pid = Number(name.slice(start.length).split('.')[0]);
    try {
      if (pid === process.pid || !processAlive(pid) || Date.now() - statSync(left).mtimeMs > LOCK_STALE_MS) unlinkSync(left);
    } catch {
      /* gone meanwhile, or not this account's to remove: the others still go */
    }
  }
}

/**
 * Write `client`'s settings with the `saihm` entry for `env`, or with the entry there changed by what is `named`: the file
 * as it was read is saved as a backup first ({@link backupName}), and the new content goes in by a temporary file and a
 * rename, with the file's own mode (600 for a new file). ONE RUN AT A TIME (0.18.0), since copilot and vscode write one file:
 * two at once each took a copy of what the other had made of it by then, and a key could end up in neither. `findKey` says
 * what key the entry would start with ({@link keyWith}): where there is none, nothing is written. The AI app takes no turn: a
 * file that is another one after all that takes time is read afresh, twice at most, so that nothing it wrote is lost.
 * A settings file that is a link (kept with dotfiles, say) is written where the link points, and so is its backup: a
 * rename over the link would replace it with a copy, and leave the file the client reads as it was. Codex CLI's file is
 * only created, `wx` and 600: never over a file or a link there, whether it was there before this ran or appeared since.
 * Nothing is written when it refuses ({@link AddClientRefusal}). Any other failure throws; a new backup that stays all the same
 * is then the error's `copyLeft`.
 */
export function writeClientEntry(
  client: AddClientName,
  env: Readonly<Record<string, string>>,
  path: string = clientConfigPath(client),
  named: Readonly<Record<string, string>> = {},
  findKey: (settings: Readonly<Record<string, unknown>>) => ReturnType<typeof keyWith> = () => undefined,
  switchOff: SwitchOff = 'allow',
): AddClientWrite | AddClientRefusal {
  let file = path;
  let entry: ReturnType<typeof lstatSync> | undefined;
  try {
    entry = lstatSync(path, { throwIfNoEntry: false });
  } catch (e) {
    // A FOLDER on the way that loops, is a file, or is a link to nothing (0.16.0): said plainly.
    if (['ELOOP', 'ENOTDIR'].includes(nodeErrorCode(e))) return 'link-to-nothing';
    throw e;
  }
  if (entry?.isSymbolicLink()) {
    try {
      file = realpathSync(path);
    } catch (e) {
      // A LINK TO NOTHING (0.16.0) is said plainly, where Node's own error was printed. Nothing is written.
      if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(nodeErrorCode(e))) return 'link-to-nothing';
      throw e;
    }
  }
  // With no file there, the question and the key come before a folder is made for one.
  if (entry === undefined && entryPlan(client, undefined, env, named, switchOff) === 'asks-now') return 'asks-now';
  const settings = complete({ ...env, ...named });
  const key = entry === undefined ? findKey(settings) : undefined;
  if (key !== undefined && 'none' in key) return key;
  if (!makeSettingsFolder(file)) return 'link-to-nothing';
  if (client === 'codex') {
    let fd: number;
    try {
      fd = openSync(file, 'wx', 0o600);
    } catch (e) {
      if (nodeErrorCode(e) === 'EEXIST') return 'codex-file-there';
      throw e;
    }
    // Written through the file this call created, which is removed when the write fails (0.16.0): an empty file
    // left behind would read as "there already" on the next run.
    try {
      writeFileSync(fd, tomlTable(settings));
      closeSync(fd);
    } catch (e) {
      // A failed write OR close (0.16.0) removes the file this call created.
      try { closeSync(fd); } catch { /* already closed, or the close is what failed */ }
      try { unlinkSync(file); } catch { /* the original error is the one to report */ }
      throw e;
    }
    return {
      file, backup: undefined, earlier: [], was: 'new', keepsKey: false, set: Object.keys(settings), switchedOff: false,
      saves: autoSave(settings.SAIHM_AUTO_SAVE), olderVersion: undefined, asks: asksBy(settings), stillAsks: false, agentIdHash: key?.agentIdHash, keyOnlyInBackup: false,
    };
  }
  const write = (): AddClientWrite | AddClientRefusal => {
    removeLeftovers(file);
    for (let again = 0; again <= STARTS_OVER; again++) {
      const seen = settled(file);
      if (seen === 'busy') return seen;
      const { read, time } = seen;
      const before = read?.toString('utf-8');
      const plan = entryPlan(client, before, env, named, switchOff);
      if (typeof plan === 'string') return plan;
      const { text, settings: its, had, ...did } = plan;
      const uses = findKey(its);
      if (uses !== undefined && 'none' in uses) return uses;
      if (did.was === 'same') return { ...did, file, backup: undefined, earlier: [], agentIdHash: uses?.agentIdHash, keyOnlyInBackup: false };
      // A key the file named and its new text does not is no loss where the entry uses that very key by another name.
      const left = keysIn(text);
      const gone = before !== undefined && [...keysIn(before)].some((k) => !left.has(k));
      const used = gone && had !== undefined ? findKey(had) : undefined;
      const signInGone = had !== undefined && filled(had.SAIHM_AUTH_HEADER) && !left.has(String(had.SAIHM_AUTH_HEADER));
      const keyOnlyInBackup = gone && (signInGone || !(used !== undefined && 'agentIdHash' in used && used.agentIdHash === uses?.agentIdHash));
      const at = statSync(file, { throwIfNoEntry: false });
      const mode = (at?.mode ?? 0o600) & 0o777;
      const backup = read === undefined ? undefined : backupName(file, read);
      const [tmp, copy] = [`${file}.saihm-tmp.${process.pid}`, `${file}.saihm-tmp.${process.pid}.1`];
      try {
        if (read !== undefined && backup?.isNew) writeWhole(copy, read, mode, at); // what was read, whatever is in the file by now
        writeWhole(tmp, text, mode, at);
        // The last look, after everything that takes time, and with nothing written yet.
        if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true) continue; // a link by now, which a rename would replace
        const now = contentOf(file);
        if (read === undefined || now === undefined ? now !== read : !now.equals(read)) continue;
        if (time !== undefined && lastWritten(file) !== time) continue; // an app that saves in place empties it first: an empty file shows that by its time alone
        if (backup?.isNew && lstatSync(backup.name, { throwIfNoEntry: false }) !== undefined) continue; // nor over a copy that has come by its name
        if (read !== undefined && backup?.isNew === false && !hasExactly(backup.name, read)) continue; // nor without the earlier copy that was to serve
        if (backup?.isNew) putInPlace(copy, backup.name);
        try {
          putInPlace(tmp, file);
        } catch (e) {
          if (read === undefined || !backup?.isNew) throw e;
          // The new copy goes again, but only where the file is seen to be as it was: the app can be writing it just then, and a
          // network drive can call a rename failed that it has done. That copy is then the last one.
          throw hasExactly(file, read) && removeFile(backup.name) ? e : Object.assign(e as Error, { copyLeft: backup.name });
        }
      } finally {
        for (const f of [tmp, copy]) removeFile(f); // never throws: what went wrong is said, not this
      }
      return { ...did, file, backup: backup?.name, earlier: backup?.earlier ?? [], agentIdHash: uses?.agentIdHash, keyOnlyInBackup };
    }
    return 'busy';
  };
  return withFileLock(`${file}.saihm-lock`, LOCK_WAIT_MS, write, 'that settings file');
}

/**
 * What adding SAIHM to a client came to (0.19.0), for whoever says it: `add-client` says all of it, and `start` one line. `refused`:
 * the terminal's settings are not ones that this copies, and why; `failed`: a file that could not be read or written; `stopped`:
 * the person left at the question; else what {@link writeClientEntry} did, with the settings of a new entry, those named in the
 * terminal, and the entry that VS Code's own file has from before 0.18.0, if any.
 */
export type Added =
  | { readonly refused: string }
  | { readonly failed: unknown }
  | { readonly stopped: true }
  | {
      readonly wrote: AddClientWrite | AddClientRefusal;
      readonly env: Readonly<Record<string, string>>;
      readonly named: Readonly<Record<string, string>>;
      readonly oldEntry: ReturnType<typeof oldVsCodeEntry>;
    };

/**
 * Add SAIHM to `name` with the identity that `facts` describe, or change the entry it has. `mayErase` asks the person, and only
 * where this run would switch off the question before an erase: undefined where they leave it unanswered.
 */
export async function addTo(name: AddClientName, facts: AddClientFacts, mayErase: () => Promise<boolean | undefined>): Promise<Added> {
  const settings = addClientSettings(facts);
  const named = settingsNamedHere(facts.env);
  // AN ENTRY THAT NAMES ITS OWN KEY needs none here (0.18.0): one of its settings can be changed from any terminal, but not its
  // key, for one the terminal names and that is not there.
  if ('refused' in settings && !(settings.noKey === true && entryNamesKey(name) && !('env' in named && namesKey(named.env)))) return { refused: settings.refused };
  if ('refused' in named) return { refused: named.refused };
  // SOMEBODY WHO HAS SAIHM IN VS CODE'S OWN FILE, where an entry went before 0.18.0, gets a new one in GitHub Copilot's: what the
  // old one says of the question before an erase, and of saving, goes with it, not what a new set-up has. An update changes
  // nothing for them.
  const oldEntry = name === 'vscode' || name === 'copilot' ? oldVsCodeEntry() : undefined;
  const there = entrySettings(name);
  const moved = there === undefined && oldEntry?.ours === true;
  const here = moved ? (oldEntry.settings ?? {}) : there;
  const saidThere = String(here?.SAIHM_ERASE_CONFIRM ?? '').trim();
  // From a terminal that finds no key, the entry's own settings stay, with the address it lacks or has from before.
  const fresh: Readonly<Record<string, string>> = 'refused' in settings ? { SAIHM_ENDPOINT_URL: facts.defaultEndpoint } : settings.env;
  const { SAIHM_ERASE_CONFIRM: _, SAIHM_AUTO_SAVE: __, ...unasked } = fresh;
  const savesThere = autoSave(here?.SAIHM_AUTO_SAVE);
  const env: Readonly<Record<string, string>> = !moved
    ? fresh
    : { ...unasked, ...(saidThere === '' ? {} : { SAIHM_ERASE_CONFIRM: asksFirst(saidThere) ? '1' : '0' }), ...(savesThere === undefined ? {} : { SAIHM_AUTO_SAVE: savesThere }) };
  const write = (switchOff: SwitchOff): ReturnType<typeof writeClientEntry> => writeClientEntry(name, env, clientConfigPath(name), named.env, keyWith, switchOff);
  try {
    let wrote = write('ask');
    if (wrote === 'asks-now') {
      const may = await mayErase();
      if (may === undefined) return { stopped: true };
      wrote = write(may ? 'allow' : 'keep');
    }
    return { wrote, env, named: named.env, oldEntry };
  } catch (failed) {
    return { failed };
  }
}
