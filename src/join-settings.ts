/**
 * WHAT A JOIN SETS FOR ITS COMPUTER (0.18.0): `join-settings.json`, beside the key file that the join made. A new installation starts
 * with an agent that saves as its user goes, and with a question before an erase, whichever way SAIHM came into the AI app: the
 * README's blocks name both settings, while a short command, a plugin or a directory's entry names neither. A join is the one
 * step that every new user takes, and nobody who has SAIHM. An app's own setting always counts first: this file speaks only
 * where that says nothing.
 *
 * WRITTEN ONCE, by the join that made the key, and never over a file. No start, no update and no add-client writes it, so whoever
 * had a key before keeps what they have. Read only beside a key file of the name a join gives it, where that is the key in use.
 * It holds no secret, and it is its user's to edit. Nothing here throws: a join and a start never fail for it.
 */
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, join as pathJoin } from 'node:path';

const JOINED_KEY = 'free-identity.key';
const KIND = 'saihm-join-settings';
/** Above this it is not the file a join wrote: not read. */
const MAX_BYTES = 16 * 1024;
const NAMES = ['SAIHM_AUTO_SAVE', 'SAIHM_ERASE_CONFIRM'] as const;
export type JoinSetting = (typeof NAMES)[number];
export type JoinSettings = Readonly<Partial<Record<JoinSetting, string>>>;

/**
 * What SAIHM_AUTO_SAVE says (0.18.0): `1`, the agent is told to save as it goes; `ask`, to offer it first; `0`, nothing of saving.
 * Undefined where it is not there, blank or anything else: a slip never has somebody's agent start to save.
 */
export const autoSave = (setting: unknown): '1' | 'ask' | '0' | undefined => (['1', 'ask', '0'] as const).find((v) => v === String(setting ?? '').trim());

export const joinSettingsFile = (keyFile: string): string => pathJoin(dirname(keyFile), 'join-settings.json');

/**
 * What the join that made `keyFile` set, as it stands there now; empty where no file is there. THE QUESTION BEFORE AN ERASE GOES
 * ONLY BY A 0: a file that cannot be read, is no JSON any more, or says no word of it, as after an edit, still has SAIHM ask, and
 * has nobody's agent start to save. Whose file it is, is not asked: one emptied to `{}` says that no more.
 */
export function readJoinSettings(keyFile: string | null): JoinSettings {
  if (keyFile === null || basename(keyFile) !== JOINED_KEY) return {};
  const file = joinSettingsFile(keyFile);
  let kept: unknown;
  try {
    const at = statSync(file, { throwIfNoEntry: false });
    if (at === undefined || !at.isFile()) return {};
    if (at.size <= MAX_BYTES) kept = JSON.parse(readFileSync(file, 'utf-8').replace(/^\ufeff/, ''));
  } catch {
    return { SAIHM_ERASE_CONFIRM: '1' };
  }
  const said: Partial<Record<JoinSetting, string>> = { SAIHM_ERASE_CONFIRM: '1' };
  for (const name of NAMES) {
    const v = (kept as Record<string, unknown> | null | undefined)?.[name];
    if (['string', 'number', 'boolean'].includes(typeof v) && String(v).trim() !== '') said[name] = String(v).trim();
  }
  return said;
}

/**
 * Called by the join that just made `keyFile`, and by nothing else. What the AI app's own settings `env` say of saving is kept as
 * this computer's word, and where they say nothing it is on. The question before an erase is on whatever they say: an app at 0
 * goes on by its own setting, and it can be a repository's for a job that runs alone, which speaks for no other app.
 */
export function writeJoinSettings(keyFile: string, env: NodeJS.ProcessEnv): void {
  const saves = (env.SAIHM_AUTO_SAVE ?? '').trim();
  const text = JSON.stringify(
    {
      kind: KIND,
      about:
        'For every AI app on this computer that uses the key beside this file and does not set these itself. SAIHM_AUTO_SAVE: 1, your agent saves as ' +
        'you go and says so; ask, it offers that first; 0, neither. SAIHM_ERASE_CONFIRM: 1, SAIHM asks you before it erases a memory, where the app can show ' +
        'a question; 0, it does not. ' +
        'Restart the app after a change.',
      SAIHM_AUTO_SAVE: saves === '' ? '1' : (autoSave(saves) ?? '0'),
      SAIHM_ERASE_CONFIRM: '1',
    },
    null,
    2,
  );
  const file = joinSettingsFile(keyFile);
  let fd: number;
  try {
    fd = openSync(file, 'wx', 0o600);
  } catch {
    return; // one is there, its user's word, or none can be made here
  }
  let whole = false;
  try {
    whole = writeSync(fd, `${text}\n`) === Buffer.byteLength(text) + 1;
  } catch {
    /* removed below */
  }
  try {
    closeSync(fd);
    if (!whole) unlinkSync(file);
  } catch {
    /* read as a file that is not JSON: the question stays, and nobody's agent starts to save */
  }
}
