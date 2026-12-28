/**
 * The file that `export-memories` writes (0.18.0): every memory of one key, in plain text, for a person to read and for a
 * program to load. The memories are gathered with the client's public reads alone: however it reads many of them, this takes
 * what it gives, and says what is missing.
 *
 * A PICTURE OF ONE MOMENT, the one right before the list was asked for that the memories are read by. This asks for nothing once
 * they are read: what was saved later is nobody's to miss, and what the reading finds erased is left out.
 */
import { SaihmEndpointError, type RecalledCell, type RecallWithShared, type SaihmProClient, type Unsearched } from './client.js';

/** What this asks of a client: reads that every user of the library has. */
export type MemoryReader = Pick<SaihmProClient, 'firstLines' | 'listAllShares' | 'recallWithShared'>;

/** What is said of memories that only a newer version of this package reads (see {@link RecallWithShared.needNewer}), beside `others` or alone. */
export const needNewerSaid = (n: number, others = true): string =>
  `${n.toLocaleString('en-US')}${others ? ' more' : ''} of your memories ${n === 1 ? 'needs' : 'need'} a newer version of SAIHM: update ${n === 1 ? 'SAIHM to read it' : 'it to read them'}.`;

/** What there is to write to a file, before anything is read for it. */
export interface MemoriesFound {
  readonly total: number;
  /** How many this device does not hold in their current version: each of them is read from the plan's allowance. */
  readonly toRead: number;
  /** How many reads are left for that, where the endpoint says so and there is a limit. */
  readonly readsLeft?: number;
  /** What an endpoint that cannot list memories without reading them answered instead: every one, read, as of `at`. */
  readonly read?: { readonly all: RecallWithShared; readonly at: string };
  /** How many more only a newer version reads, where the endpoint says so; not in `total`. */
  readonly needNewer?: number;
}

/** How many memories there are, and how many of them would have to be read. The list costs no read. */
export async function findMemories(client: MemoryReader): Promise<MemoriesFound> {
  const at = new Date().toISOString();
  const page = await client.firstLines();
  return page.kind === 'list'
    ? { total: page.total, toRead: page.notLoaded, ...(typeof page.readsLeft === 'number' ? { readsLeft: page.readsLeft } : {}), ...(page.needNewer === undefined ? {} : { needNewer: page.needNewer }) }
    : { total: page.recall.cells.length, toRead: 0, read: { all: page.recall, at } };
}

/** Everything the file holds. */
export interface GatheredMemories {
  readonly cells: readonly RecalledCell[];
  /** The moment it is a picture of, by this device's clock: every memory there was then is in it, or named, or erased since. */
  readonly at: string;
  /** Which ones could not be read, each with why. */
  readonly notRead: ReadonlyArray<{ readonly cellId: string; readonly why: string }>;
  /** Those of them that came, and could not be taken: a later try reads them again. */
  readonly refused: NonNullable<RecallWithShared['refused']>;
  /** What kept the others from being read: its text says why, and the way on. */
  readonly why?: unknown;
  /** How many more only a newer version reads, where the endpoint says so; not in `notRead`. */
  readonly needNewer?: number;
  /** The memories other agents share with this key, as the endpoint lists them: whose, and which. Their texts are not read. */
  readonly shared: ReadonlyArray<{ readonly cellId: string; readonly sharer: string }>;
  readonly sharedComplete: boolean;
}

/** Why a memory is not in the file, for whoever reads the file. */
const WHY_NOT: Readonly<Partial<Record<Unsearched, string>>> = {
  allowance: 'no reads were left for it',
  unreadable: 'the service could not read it just then',
  failed: 'the reading stopped before it',
};
/** The same of one that came: not the newest version this device has seen, or not to be opened. */
const whyNotTaken = (e: unknown): string =>
  e instanceof SaihmEndpointError && e.code === 'stale_cell' ? 'the service did not send the newest version this device has seen of it' : 'it could not be opened with this key';

/** Every memory, or what there is of them. A call that fails is made once more: what it had read by then is not read again. */
async function everyMemory(client: MemoryReader): Promise<RecallWithShared> {
  const read = (): Promise<RecallWithShared> => client.recallWithShared(undefined, { parts: true, readAll: true });
  try {
    return await read();
  } catch (why) {
    return read().catch(() => {
      throw why;
    });
  }
}

/**
 * Reads what `found` counted, however many reads that takes, and says what could not be read. What was read is kept, whatever
 * fails after it, and whatever one memory has: a file with 4,998 of 5,000 memories, and the ids of the other two, is worth more
 * than none.
 */
export async function gatherMemories(client: MemoryReader, found: MemoriesFound): Promise<GatheredMemories> {
  const listed = await client.listAllShares(); // never throws
  const at = found.read?.at ?? new Date().toISOString();
  const all = found.read?.all ?? (await everyMemory(client));
  const refused = all.refused ?? [];
  const whyNot = WHY_NOT[all.reason ?? 'loading'] ?? 'the service did not send it';
  // The whole list of what is shared with this key where the endpoint pages it; what came beside the memories otherwise.
  const [rows, sharedComplete] = listed.complete ? [listed.entries, true] : [all.announcements, !all.announcementsTruncated && !all.announcementsSkipped];
  return {
    cells: all.cells,
    at,
    notRead: [...refused.map(({ cellId, why }) => ({ cellId, why: whyNotTaken(why) })), ...(all.notRead ?? []).map((cellId) => ({ cellId, why: whyNot }))],
    refused,
    ...(all.failure === undefined ? {} : { why: all.failure }),
    ...(all.needNewer === undefined ? {} : { needNewer: all.needNewer }),
    shared: rows.map(({ cellId, sharer }) => ({ cellId, sharer })),
    sharedComplete,
  };
}

/** What the file says of itself, and of the memories in it that are not this key's own. */
const ABOUT_FILE =
  'Every memory that one SAIHM key had at exportedAt, as plain text, not encrypted. One that was erased or changed while the file was being made can be missing here, or be in its newer text. Each text is the list of its lines: joined with line breaks, they are the memory exactly. savedAt is null where it is not known. notRead names the memories that could not be read, each with why.';
const ABOUT_SHARED =
  'Memories other agents share with this key, by their id and the agent ID of the one who shares it, as the endpoint lists them. Their texts are not in this file.';

/**
 * The file's text, a piece at a time: JSON, one field a line. A memory's text is the list of its lines, so an editor shows it
 * as it was written, and a program needs no rules but JSON's.
 */
export function* memoryFileText(m: GatheredMemories, agentIdHash: string): Generator<string> {
  const field = (name: string, value: unknown): string => `  ${JSON.stringify(name)}: ${JSON.stringify(value, null, 2).replaceAll('\n', '\n  ')}`;
  yield [
    '{',
    `${field('kind', 'saihm-memories')},`,
    `${field('version', 1)},`,
    `${field('about', ABOUT_FILE)},`,
    `${field('agentIdHash', agentIdHash)},`,
    `${field('exportedAt', m.at)},`,
    `${field('count', m.cells.length)},`,
    '  "memories": [',
  ].join('\n');
  let first = true;
  for (const c of m.cells) {
    const row = { cellId: c.cellId, seq: c.seq, savedAt: c.savedAt ?? null, text: c.plaintext.split('\n') };
    yield `${first ? '' : ','}\n    ${JSON.stringify(row, null, 2).replaceAll('\n', '\n    ')}`;
    first = false;
  }
  yield [
    first ? '],' : '\n  ],',
    `${field('notRead', m.notRead)},`,
    ...(m.needNewer === undefined ? [] : [`${field('needNewer', { about: needNewerSaid(m.needNewer), count: m.needNewer })},`]),
    field('sharedWithThisKey', { about: ABOUT_SHARED, count: m.shared.length, complete: m.sharedComplete, memories: m.shared }),
    '}',
    '',
  ].join('\n');
}
