// The question a person is asked before a memory is erased (0.18.0), and what an answer to it means.
//
// An erase cannot be taken back, and an agent can mistake one id for another. So where the AI app can show a form (an MCP
// client that announces elicitation), saihm_forget asks the person first, and shows which memory it is. They type a word
// instead of picking a choice: in Codex CLI one stray key picked "Yes", so sentences typed as the form came up erased a
// memory in 3 of 4 tries, and in none with the typed word (measured 2026-12-22).
//
// Only the texts and the reading of an answer are here. server.ts looks the memories up, sends the form and erases.
import type { ElicitRequestFormParams, ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { LINE_TERMINATORS, type MemoryLook } from './client.js';
import { BLANK_SYMBOLS, safeScalar } from './render_fence.js';

/** What SAIHM_ERASE_CONFIRM says: SAIHM asks before it erases, unless the setting is not there, blank or 0. */
export const asksFirst = (setting: unknown): boolean => !['', '0'].includes(String(setting ?? '').trim());

/** The most memories one call erases: as many as one form can name. */
export const ERASE_IDS_MAX = 20;
/** The most characters of a memory's text the form shows. */
const LINE_MAX_CHARS = 80;
/** How much of one line of a memory is looked at for them, from the first that shows anything: what shows nothing does not count. */
const LINE_LOOKED_AT = 2_000;
/**
 * Nobody reads a question sooner than this: an answer before it is the AI app's own (1 to 14 ms, measured), or a key that was
 * pressed as the form came up (Codex CLI sent an empty form 0.7 s after it, measured).
 */
const READ_NO_SOONER_MS = 1_000;

/** Blanks of every kind and width, each run of them one space. */
const BLANKS = new RegExp(`[\\s${BLANK_SYMBOLS}]+`, 'gu');
/** What shows nothing, or moves what stands beside it: control, format and direction characters, and half characters. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu;
/** A character that shows something. */
const SHOWS = new RegExp(`[^\\s${BLANK_SYMBOLS}\\p{Cc}\\p{Cf}\\p{Cs}\\p{Default_Ignorable_Code_Point}]`, 'u');
/** Accents beyond the third on one letter, which would run over the lines above and below. */
const PILED_UP = /(\p{M}{3})\p{M}+/gu;
/** Every double quotation mark. The form's own are the only ones, so where the memory's words end is plain. */
const DOUBLE_QUOTES = /["\u201c-\u201f\u2033\u2036\u301d-\u301f\uff02]/gu;

/**
 * The first line of a memory that shows anything, as the form quotes it: on one line, at most {@link LINE_MAX_CHARS}
 * characters, and "…" at the end when the memory has more. The words are whoever's the memory is made of, and may ask for the
 * very word that erases: so they stand in quotes, behind the form's own, and none of them ends the quote or leaves its line.
 */
export function quotedLine(text: string, [open, close]: readonly [string, string] = ['"', '"']): string {
  let shown: string[] = [];
  let more = false;
  for (const line of text.split(LINE_TERMINATORS)) {
    const from = line.search(SHOWS);
    if (from < 0) continue;
    more = shown.length > 0 || line.length - from > LINE_LOOKED_AT;
    if (shown.length > 0) break;
    shown = [...line.slice(from, from + LINE_LOOKED_AT).replace(BLANKS, ' ').replace(UNSEEN, '').replace(/ {2,}/g, ' ').replace(PILED_UP, '$1').trim().replace(DOUBLE_QUOTES, "'")];
    if (more) break;
  }
  if (more || shown.length > LINE_MAX_CHARS) shown = [...shown.slice(0, LINE_MAX_CHARS - 1), '…'];
  return shown.length === 0 ? '(no text to show)' : `${open}${shown.join('')}${close}`;
}

/** The day a version was saved, where this computer is: in full, short, or in a list without this year's number. */
const day = (savedAt: string, how: 'full' | 'short' | 'list'): string => {
  const at = new Date(savedAt);
  if (how === 'full') return at.toLocaleDateString('en-US', { dateStyle: 'long' });
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(how === 'list' && at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};
const agents = (n: number): string => `${n} ${n === 1 ? 'agent' : 'agents'}`;
const shares = (n: number): string => (n === 0 ? 'not shared' : `shared with ${agents(n)}`);

/** The quotes of a list's lines (see {@link choice}). */
const IN_A_LIST = ['\u201c', '\u201d'] as const;

/**
 * The question about one memory: its words, what else is known of it, and what to do. One that cannot be read is named by its
 * id, in quotes as well: whoever saved it may have chosen that id, words and all.
 */
function aboutOne({ cellId, state, cell }: MemoryLook, sharedWith: number | undefined, again: boolean): string[] {
  const read = state !== 'unread';
  const facts = [
    ...(read ? [] : [`memory ${quotedLine(safeScalar(cellId))}`]),
    ...(cell?.savedAt === undefined ? [] : [`saved ${day(cell.savedAt, 'full')}`]),
    ...(sharedWith === undefined ? [] : [shares(sharedWith)]),
  ].join(', ');
  return [
    again
      ? `This memory ${read ? 'changed while you were asked. Erase its new text' : 'may have changed while you were asked: its text cannot be read just now. Erase it'} for good?`
      : `Erase this SAIHM memory for good?${read ? '' : ' Its text cannot be read just now.'}`,
    ...(cell === undefined ? [] : [`${read ? '' : 'Last read here: '}${quotedLine(cell.plaintext)}`]),
    [...(facts === '' ? [] : [`${facts[0]!.toUpperCase()}${facts.slice(1)}.`]), ...(sharedWith === undefined ? ['An agent you shared it with loses it, too.'] : [])].join(' '),
    'To erase it, type the word ERASE. To keep it, leave the field empty.',
  ];
}

/** One memory among several, on one line: its words come last, since an app cuts a long line at its end. */
function aboutOneOf({ cellId, state, cell }: MemoryLook, sharedWith: number | undefined): string {
  const facts = [
    ...(cell?.savedAt === undefined ? [] : [day(cell.savedAt, 'short')]),
    sharedWith === undefined ? 'maybe shared' : shares(sharedWith),
    ...(state === 'unread' ? ['its text cannot be read just now', `id ${quotedLine(safeScalar(cellId))}`] : []),
    ...(state === 'unread' && cell !== undefined ? ['last read here'] : []),
  ].join(', ');
  return cell === undefined ? facts : `${facts}: ${quotedLine(cell.plaintext)}`;
}

/**
 * One memory as a choice in a list. Claude Code 2.1.355 shows the first 48 characters of a choice, 44 in a window of 80 columns,
 * so nothing stands before the memory's words that can do without: one that says nothing of agents is not shared, as the
 * question says. Of one that cannot be read the id comes early. A choice that ends in a plain double quote is shown there as a
 * JSON string, hence the typographic ones.
 */
function choice({ cellId, state, cell }: MemoryLook, sharedWith: number | undefined): string {
  const unread = state === 'unread';
  const facts = [
    ...(cell?.savedAt === undefined ? [] : [day(cell.savedAt, 'list')]),
    ...(unread ? ['cannot be read now', `id ${quotedLine(safeScalar(cellId), IN_A_LIST)}`] : []),
    ...(sharedWith === 0 ? [] : [sharedWith === undefined ? 'maybe shared' : agents(sharedWith)]),
    ...(unread && cell !== undefined ? ['last read here'] : []),
  ].join(', ');
  return [facts, cell === undefined ? '' : quotedLine(cell.plaintext, IN_A_LIST)].filter((s) => s !== '').join(': ');
}

/** The most memories a question names where the app shows but its first lines. */
const NAMED_IN_FOUR_LINES = 3;
/**
 * Whether this app, by the name it gives of itself, is asked with the memories in a list of their own. Claude Code 2.1.355 shows
 * four lines of a question, or three of a longer one and how many more there are, with no way to the rest; a list it opens,
 * every line of it. Codex CLI and goose show the whole question.
 */
export const listsThem = (app: string | undefined, memories: number): boolean => app === 'claude-code' && memories > NAMED_IN_FOUR_LINES;

/**
 * The form that asks for these memories, each with the number of agents it is shared with, where that is known. NO LINE MORE
 * THAN IT NEEDS (see {@link listsThem}). With `listed`, the memories stand in a second field, all of them checked: whoever
 * wants to keep one unchecks it. The word in the first field is the only thing that erases, in both forms.
 */
export function eraseForm(asked: readonly MemoryLook[], sharedWith: ReadonlyMap<string, number>, again: boolean, listed = false): ElicitRequestFormParams {
  const n = asked.length;
  const [one] = asked;
  const lines =
    n === 1
      ? aboutOne(one!, sharedWith.get(one!.cellId), again)
      : [
          again
            ? `These ${n}${listed ? '' : ' memories'} changed while you were asked. Erase their new text for good?`
            : `Erase these ${n} SAIHM memories for good? To erase ${listed ? 'them' : `all ${n}`}, type ERASE.`,
          ...(listed
            ? [`The field below lists all ${n}, checked. To open it: down, then right.`, 'Uncheck one to keep it. Shared ones say with how many agents.']
            : asked.map((m, i) => `${i + 1}. ${aboutOneOf(m, sharedWith.get(m.cellId))}`)),
        ];
  const erase = { type: 'string' as const, title: `Type ERASE, or leave empty to keep ${n === 1 ? 'it' : 'them'}` };
  const places = asked.map((_, i) => String(i + 1));
  const memories = {
    type: 'array' as const,
    title: 'Memories to erase',
    items: { anyOf: asked.map((m, i) => ({ const: places[i]!, title: choice(m, sharedWith.get(m.cellId)) })) },
    default: places,
  };
  return { message: lines.join('\n'), requestedSchema: { type: 'object', properties: listed ? { erase, memories } : { erase } } };
}

/** Which memories of a question with the list a typed word erases: those still checked, or all when the answer leaves the list out. */
export function stillChecked(asked: readonly MemoryLook[], answer: ElicitResult | undefined): readonly MemoryLook[] {
  const list = answer?.content?.['memories'];
  return list === undefined ? asked : asked.filter((_, i) => Array.isArray(list) && list.includes(String(i + 1)));
}

/**
 * Why memories were kept: a person said no, or typed another word, or unchecked them in the list; an answer came before anybody
 * could read the question, or none came; they changed while the person was asked; no time was left to ask; or an erase before
 * theirs failed, so theirs was not sent.
 */
export type WhyKept = 'declined' | 'another-word' | 'unchecked' | 'too-soon' | 'unanswered' | 'changed' | 'late' | 'not-tried';

/** What came back for the form after `ms`: whether to erase, or why not. `undefined` stands for no answer. */
export function readAnswer(answer: ElicitResult | undefined, ms: number): 'erase' | WhyKept {
  if (answer === undefined) return 'unanswered';
  const typed = answer.action === 'accept' ? answer.content?.['erase'] : undefined;
  // NFKC: an input method for Chinese or Japanese writes the letters in their wide forms.
  const word = typeof typed === 'string' ? typed.normalize('NFKC').trim() : '';
  if (word.toUpperCase() === 'ERASE') return 'erase';
  if (ms < READ_NO_SOONER_MS) return 'too-soon';
  return word === '' ? 'declined' : 'another-word';
}

/** Whether no person answered: `saihm_status` counts these, and only they name the setting (see {@link KEPT_SAID}). */
export const nobodyAnswered = (why: WhyKept): boolean => why === 'too-soon' || why === 'unanswered';

/**
 * The code and the words for memories that were kept, after "KEPT [...], nothing was erased: ". The setting that stops the
 * question is named only where no person answered, for whoever runs jobs that erase alone: after a person's no it would tell
 * an agent the way round them. With an id at its longest, each stays within the 256 characters of an error's text (a test
 * holds it there).
 */
export const KEPT_SAID = {
  declined: ['erase_kept', 'your user did not confirm. Do not ask again unless they bring it up.'],
  'another-word': ['erase_kept', 'the word your user typed was not ERASE. Ask them before you try again.'],
  unchecked: ['erase_kept', 'unchecked by your user in the list. Do not ask again unless they bring it up.'],
  'too-soon': [
    'erase_unanswered',
    'the question was answered unread. With your user there, call again. For a job that runs on its own, your user can set SAIHM_ERASE_CONFIRM to 0 in its settings.',
  ],
  unanswered: [
    'erase_unanswered',
    'no answer came. If your user saw no question, their AI app hides it. For a job that runs on its own, your user can set SAIHM_ERASE_CONFIRM to 0 in its settings.',
  ],
  changed: ['erase_changed', 'the text changed while your user was asked. Call again to ask them about the new one.'],
  late: ['timeout', 'looking it up took so long that no time was left to ask your user. Call again.'],
  'not-tried': ['erase_not_tried', 'SAIHM could not be reached for the one before it. Call again for this one.'],
} as const satisfies Record<WhyKept, readonly [code: string, words: string]>;
