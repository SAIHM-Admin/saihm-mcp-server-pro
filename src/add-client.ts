/**
 * `add-client` (0.16.0): add SAIHM to another AI client on this computer, with the settings of the identity it runs
 * under, so the new client uses the same key and memory as the first one and never joins again.
 *
 * WHAT IT WRITES: that client's own user-level MCP settings entry named `saihm`, in the form the client's documentation
 * and this package's README give, idempotently (a second run leaves one entry), after copying the file it changes to
 * `<file>.saihm-backup`. A settings file that is a link is changed where the link points; a link to a file that is not
 * there is refused. A file it cannot read as that client's settings (JSON that does not parse or is not an object) is
 * left as it is and refused: the entry is never written over a file this cannot keep. CODEX CLI'S `config.toml` IS
 * ONLY EVER CREATED (0.16.0): one that is there is never read or changed, since this package carries no TOML
 * parser, and the scan that stood in for one wrote over files that do not parse. The CLI prints Codex CLI's own command
 * and the table instead ({@link codexByHand}), with the same settings.
 *
 * THE SETTINGS are the running identity's own, resolved as export-identity and identity-record resolve it (so it is run
 * with the SAIHM_* values the first client sets): SAIHM_ENDPOINT_URL, always, as every README block writes it;
 * SAIHM_MASTER_SECRET_FILE (as a full path, of a file this user can read) and SAIHM_HOME when they are set, and nothing
 * for the default key while self-join is on; SAIHM_TIER and SAIHM_PAYMENT_METHOD only for a plan the sign-in does not
 * find (stablecoin); with SAIHM_SELF_JOIN=0, that setting, SAIHM_TIER (FREE unless one is set: a card or Enterprise plan
 * is then found at sign-in) and the key's path; and each opt-out in {@link CARRIED_OPT_OUTS} that is set to `0`, as the
 * docs ask for it in every client. Nothing else. NEVER KEY MATERIAL: an identity given inline (SAIHM_MASTER_SECRET_HEX)
 * or as a token (SAIHM_IDENTITY and its passphrase) is refused, with the names of what the new client needs, and so is
 * a path setting with the shape of a key, passphrase or token (the test that withholds it from every message), unnamed.
 *
 * Nothing here talks to the network or prints a setting's value other than paths; the CLI in server.ts renders.
 */
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join as pathJoin, resolve as pathResolve } from 'node:path';
import { displayableKeyPath, nodeErrorCode } from './client.js';

/** The clients `add-client` knows, by the name it is given. */
export const ADD_CLIENT_NAMES = ['claude', 'claude-desktop', 'cursor', 'codex', 'gemini', 'antigravity', 'vscode'] as const;
export type AddClientName = (typeof ADD_CLIENT_NAMES)[number];

/** What each client is called in what `add-client` prints. */
export const ADD_CLIENT_TITLES: Readonly<Record<AddClientName, string>> = {
  claude: 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  codex: 'Codex CLI',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity CLI',
  vscode: 'VS Code',
};

/**
 * The opt-outs the new client's entry carries when the running identity has them set to `0`: each turns off a file SAIHM
 * otherwise keeps on this computer (the recall copy, the kept sign-in, the erasure feed), and the docs say to set it in
 * every AI client that uses the key. Carried exactly when the server reads it as off (the value `0`, untrimmed).
 */
const CARRIED_OPT_OUTS = ['SAIHM_RECALL_CACHE', 'SAIHM_SESSION_CACHE', 'SAIHM_ERASURE_FEED'] as const;

/** Whether `name` is a client `add-client` knows. */
export function isAddClientName(name: string): name is AddClientName {
  return (ADD_CLIENT_NAMES as readonly string[]).includes(name);
}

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
    case 'claude':
      return pathJoin(home, '.claude.json');
    case 'claude-desktop':
      return userConfig('Claude', 'claude_desktop_config.json');
    case 'cursor':
      return pathJoin(home, '.cursor', 'mcp.json');
    case 'codex':
      return pathJoin(env.CODEX_HOME || pathJoin(home, '.codex'), 'config.toml');
    case 'gemini':
      return pathJoin(home, '.gemini', 'settings.json');
    case 'antigravity':
      return pathJoin(home, '.gemini', 'config', 'mcp_config.json');
    case 'vscode':
      return userConfig('Code', 'User', 'mcp.json');
  }
}

/** What the running identity is, as `add-client` reads it: its settings and the two facts about the default key. */
export interface AddClientFacts {
  readonly env: NodeJS.ProcessEnv;
  readonly selfJoin: boolean;
  readonly defaultKeyPath: string;
  readonly defaultKeyExists: boolean;
  readonly defaultEndpoint: string;
}

/** The settings the new client's entry carries, or why none are written. */
export type AddClientSettings = { readonly env: Readonly<Record<string, string>> } | { readonly refused: string };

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
    return { env: out };
  };
  if (!facts.selfJoin) {
    if (!keyFile) {
      if (!facts.defaultKeyExists)
        return { refused: 'no SAIHM key is configured here. Run add-client with the SAIHM_* settings the first client uses.' };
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
    out.SAIHM_TIER = v('SAIHM_TIER') || 'FREE';
    if (v('SAIHM_PAYMENT_METHOD')) out.SAIHM_PAYMENT_METHOD = v('SAIHM_PAYMENT_METHOD');
    return optOuts();
  }
  if (!keyFile && !facts.defaultKeyExists)
    return {
      refused:
        'there is no SAIHM identity on this computer yet. Join in one client first (say "Add SAIHM"), then add the ' +
        'others: they use the same key, with no second join.',
    };
  if (v('SAIHM_PAYMENT_METHOD').toLowerCase() === 'stablecoin' && v('SAIHM_TIER')) {
    out.SAIHM_TIER = v('SAIHM_TIER');
    out.SAIHM_PAYMENT_METHOD = v('SAIHM_PAYMENT_METHOD');
  }
  return optOuts();
}

/** The `saihm` entry in a JSON settings file, in the client's documented form. */
function jsonEntry(client: AddClientName, env: Readonly<Record<string, string>>): Record<string, unknown> {
  const entry: Record<string, unknown> = { command: 'npx', args: ['-y', '@saihm/mcp-server-pro'], env: { ...env } };
  return client === 'claude' || client === 'vscode' ? { type: 'stdio', ...entry } : entry;
}

/** The `env` line of the `[mcp_servers.saihm]` table for Codex CLI, each value a TOML basic string. */
function codexEnvLine(env: Readonly<Record<string, string>>): string {
  return `env = { ${Object.entries(env).map(([k, val]) => `${k} = ${JSON.stringify(val)}`).join(', ')} }`;
}

/** The `[mcp_servers.saihm]` table for Codex CLI. */
function tomlTable(env: Readonly<Record<string, string>>): string {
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

/**
 * `text` (a client's settings file as it is, or undefined when there is none) with the `saihm` entry set to `env`, or
 * null when the file is not one this can keep: JSON that does not parse or is not an object, or for Codex CLI, any file
 * at all, since Codex CLI's file is only ever created (see the module note).
 */
export function withSaihmEntry(client: AddClientName, text: string | undefined, env: Readonly<Record<string, string>>): string | null {
  if (client === 'codex') return text === undefined ? tomlTable(env) : null;
  let root: unknown = {};
  if (text !== undefined && text.trim() !== '') {
    try {
      root = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (root === null || typeof root !== 'object' || Array.isArray(root)) return null;
  const key = client === 'vscode' ? 'servers' : 'mcpServers';
  const obj = root as Record<string, unknown>;
  const servers = obj[key];
  if (servers !== undefined && (servers === null || typeof servers !== 'object' || Array.isArray(servers))) return null;
  obj[key] = { ...(servers as Record<string, unknown> | undefined), saihm: jsonEntry(client, env) };
  return JSON.stringify(obj, null, 2) + '\n';
}

/** What writing an entry did: the file, and the backup made of the file as it was (undefined when there was none). */
export interface AddClientWrite {
  readonly file: string;
  readonly backup: string | undefined;
}

/**
 * Why nothing was written: `unkept`, a file {@link withSaihmEntry} cannot keep; `codex-file-there`, a Codex CLI
 * `config.toml` that is there already, which is never changed; `link-to-nothing`, a settings file that cannot be
 * reached: its path runs through a link to nothing, a link loop or a file.
 */
export type AddClientRefusal = 'unkept' | 'codex-file-there' | 'link-to-nothing';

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

/**
 * Write `client`'s settings with the `saihm` entry for `env`: the file as it was is copied to `<file>.saihm-backup`
 * first, and the new content goes in by a temporary file and a rename, with the file's own mode (600 for a new file).
 * A settings file that is a link (kept with dotfiles, say) is written where the link points, and so is its backup: a
 * rename over the link would replace it with a copy, and leave the file the client reads as it was. Codex CLI's file is
 * only created, `wx` and 600: never over a file or a link there, whether it was there before this ran or appeared since.
 * Nothing is written when it refuses ({@link AddClientRefusal}).
 */
export function writeClientEntry(client: AddClientName, env: Readonly<Record<string, string>>, path: string = clientConfigPath(client)): AddClientWrite | AddClientRefusal {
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
  if (client === 'codex') {
    if (!makeSettingsFolder(file)) return 'link-to-nothing';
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
      writeFileSync(fd, tomlTable(env));
      closeSync(fd);
    } catch (e) {
      // A failed write OR close (0.16.0) removes the file this call created.
      try { closeSync(fd); } catch { /* already closed, or the close is what failed */ }
      try { unlinkSync(file); } catch { /* the original error is the one to report */ }
      throw e;
    }
    return { file, backup: undefined };
  }
  const before = existsSync(file) ? readFileSync(file, 'utf-8') : undefined;
  const next = withSaihmEntry(client, before, env);
  if (next === null) return 'unkept';
  if (!makeSettingsFolder(file)) return 'link-to-nothing';
  let backup: string | undefined;
  let mode = 0o600;
  if (before !== undefined) {
    backup = `${file}.saihm-backup`;
    copyFileSync(file, backup);
    mode = statSync(file).mode & 0o777;
  }
  const tmp = `${file}.saihm-tmp.${process.pid}`;
  writeFileSync(tmp, next, { mode, flag: 'w' });
  try {
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* never created, or already gone */
    }
    throw e;
  }
  return { file, backup };
}
