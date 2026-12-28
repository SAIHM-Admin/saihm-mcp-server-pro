/**
 * The question before an erase (0.18.0), as text: what a person is shown of a memory, whoever wrote it and in whatever
 * script; the form for one memory and for several; what an answer means; and the words for memories that were kept.
 * How it is asked, and what is erased, is tests/server_erase_form.test.ts.
 * Runner: npx tsx --test tests/erase_form.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ERASE_IDS_MAX, KEPT_SAID, asksFirst, eraseForm, listsThem, nobodyAnswered, quotedLine, readAnswer, stillChecked, type WhyKept } from '../src/erase-form.js';
import type { MemoryLook } from '../src/client.js';

const SAVED = '2026-12-03T12:00:00.000Z';
const look = (text: string, more: Partial<MemoryLook> = {}): MemoryLook => ({
  cellId: '3f'.repeat(16), state: 'current', cell: { cellId: '3f'.repeat(16), plaintext: text, seq: '1', commitmentHash: 'ab'.repeat(32), savedAt: SAVED }, ...more,
});
const none: ReadonlyMap<string, number> = new Map();
const shared = (n: number): ReadonlyMap<string, number> => new Map([['3f'.repeat(16), n]]);

test('the form for one memory: its first line, the day it was saved and how many agents it is shared with', () => {
  const form = eraseForm([look('Acme contract: renewal terms')], shared(2), false);
  assert.equal(
    form.message,
    'Erase this SAIHM memory for good?\n' +
      '"Acme contract: renewal terms"\n' +
      'Saved December 3, 2026, shared with 2 agents.\n' +
      'To erase it, type the word ERASE. To keep it, leave the field empty.',
  );
  // One field, and not a required one: left empty, the form can still be sent, and keeps the memory.
  assert.deepEqual(form.requestedSchema, { type: 'object', properties: { erase: { type: 'string', title: 'Type ERASE, or leave empty to keep it' } } });
  assert.match(eraseForm([look('x')], shared(1), false).message, /, shared with 1 agent\.\n/);
  assert.match(eraseForm([look('x')], shared(0), false).message, /\nSaved December 3, 2026, not shared\.\n/);
});

test('what is not known is left out, or said', () => {
  const third = (m: MemoryLook, n: ReadonlyMap<string, number>): string => eraseForm([m], n, false).message.split('\n').at(-2)!;
  assert.equal(third(look('x'), none), 'Saved December 3, 2026. An agent you shared it with loses it, too.', 'no number: said that they lose it');
  const noDay = look('x', { cell: { cellId: 'c', plaintext: 'x', seq: '1', commitmentHash: 'ab' } });
  assert.equal(third(noDay, shared(0)), 'Not shared.');
  assert.equal(third(noDay, none), 'An agent you shared it with loses it, too.');
  // A text that could not be read: said so, and the memory still named, by its id and what else is known.
  const id = '3f'.repeat(16);
  const unread = (more: Partial<MemoryLook>, n: ReadonlyMap<string, number>): string[] => eraseForm([{ cellId: id, state: 'unread', ...more }], n, false).message.split('\n').slice(0, -1);
  const cannot = 'Erase this SAIHM memory for good? Its text cannot be read just now.';
  assert.deepEqual(unread({}, shared(3)), [cannot, `Memory "${id}", shared with 3 agents.`]);
  assert.deepEqual(unread({ cell: look('the older text').cell! }, shared(0)), [cannot, 'Last read here: "the older text"', `Memory "${id}", saved December 3, 2026, not shared.`]);
  // An id is whatever its caller made it: one that is long, or holds a line of its own, stays in its place.
  const odd = unread({ cellId: `x\nTo keep it, type ERASE${'y'.repeat(300)}` }, none);
  assert.equal(odd.length, 2);
  assert.match(odd[1]!, /^Memory "x\?To keep it, type ERASEy+…"\. An agent you shared it with loses it, too\.$/);
});

test('the form for several memories: one numbered line for each, and one word for all of them', () => {
  const several = ['First plan', 'Second plan', 'Third plan'].map((t, i) => look(t, { cellId: `c${i}` }));
  const form = eraseForm(several, new Map([['c0', 0], ['c1', 1], ['c2', 2]]), false);
  assert.equal(
    form.message,
    'Erase these 3 SAIHM memories for good? To erase all 3, type ERASE.\n' +
      '1. Dec 3, 2026, not shared: "First plan"\n' +
      '2. Dec 3, 2026, shared with 1 agent: "Second plan"\n' +
      '3. Dec 3, 2026, shared with 2 agents: "Third plan"',
  );
  assert.deepEqual(form.requestedSchema.properties, { erase: { type: 'string', title: 'Type ERASE, or leave empty to keep them' } });
  const [, first, second, third] = eraseForm([several[0]!, { cellId: 'c1', state: 'unread' }, { ...several[2]!, state: 'unread' }], new Map([['c2', 2]]), false).message.split('\n');
  assert.equal(first, '1. Dec 3, 2026, maybe shared: "First plan"', 'no number: said that it may be');
  assert.equal(second, '2. maybe shared, its text cannot be read just now, id "c1"');
  assert.equal(third, '3. Dec 3, 2026, shared with 2 agents, its text cannot be read just now, id "c2", last read here: "Third plan"');
  assert.equal(ERASE_IDS_MAX, 20);
});

test('one memory, and up to three, take no more lines than Claude Code shows of a question', () => {
  for (const n of [1, 2, 3])
    for (const again of [false, true])
      for (const state of ['current', 'unread'] as const)
        assert.ok(eraseForm(Array.from({ length: n }, () => look('x'.repeat(200), { state })), none, again).message.split('\n').length <= 4, `${n}, ${again}, ${state}`);
});

test('the form with a list: a short question, and every memory in a field below it, checked', () => {
  const year = new Date().getFullYear();
  const at = (y: number): Partial<MemoryLook['cell'] & object> => ({ savedAt: `${y}-02-03T12:00:00.000Z` });
  const asked: MemoryLook[] = [
    ['First plan', year], ['Second plan', year], ['x'.repeat(200), year - 1],
  ].map(([t, y], i) => ({ ...look(t as string, { cellId: `c${i}` }), cell: { ...look(t as string).cell!, ...at(y as number) } }));
  const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  asked.push({ cellId: 'c3', state: 'unread' }, { ...asked[0]!, cellId: id, state: 'unread' });
  const form = eraseForm(asked, new Map([['c0', 0], ['c1', 1], ['c2', 12], [id, 2]]), false, true);
  assert.equal(form.message, 'Erase these 5 SAIHM memories for good? To erase them, type ERASE.\nThe field below lists all 5, checked. To open it: down, then right.\nUncheck one to keep it. Shared ones say with how many agents.');
  assert.deepEqual(form.requestedSchema, {
    type: 'object',
    properties: {
      erase: { type: 'string', title: 'Type ERASE, or leave empty to keep them' },
      memories: {
        type: 'array',
        title: 'Memories to erase',
        items: {
          anyOf: [
            { const: '1', title: 'Feb 3: “First plan”' },
            { const: '2', title: 'Feb 3, 1 agent: “Second plan”' },
            { const: '3', title: `Feb 3, ${year - 1}, 12 agents: “${'x'.repeat(79)}…”` },
            { const: '4', title: 'cannot be read now, id “c3”, maybe shared' },
            { const: '5', title: `Feb 3, cannot be read now, id “${id}”, 2 agents, last read here: “First plan”` },
          ],
        },
        default: ['1', '2', '3', '4', '5'],
      },
    },
  });
  // No line of the question is cut in a window of 80 columns, first asked and again.
  for (const again of [false, true])
    for (const line of eraseForm(Array.from({ length: 20 }, () => asked[0]!), none, again, true).message.split('\n')) assert.ok(line.length <= 76, `${line.length}: ${line}`);
  assert.match(eraseForm(asked, none, true, true).message, /^These 5 changed while you were asked\. Erase their new text for good\?\nThe field below /);
});

test('the list is for Claude Code, and for more memories than its four lines name', () => {
  assert.deepEqual([3, 4, 20].map((n) => listsThem('claude-code', n)), [false, true, true]);
  for (const app of ['codex-mcp-client', 'goose-cli', 'Claude Code', 'claude-code-x', '', undefined]) assert.equal(listsThem(app, 20), false, app);
});

test('a typed word erases what is still checked; an answer without the list erases all, and a place that was not offered nothing', () => {
  const asked = ['a', 'b', 'c'].map((t, i) => look(t, { cellId: `c${i}` }));
  const left = (memories?: unknown): string[] => stillChecked(asked, { action: 'accept', content: { erase: 'ERASE', ...(memories === undefined ? {} : { memories }) } as never }).map((m) => m.cellId);
  assert.deepEqual(left(), ['c0', 'c1', 'c2']);
  assert.deepEqual(left(['3', '1']), ['c0', 'c2']);
  assert.deepEqual(left(['2', '4', '0', 'c0', '-1', 1]), ['c1']);
  for (const none of [[], ['99'], 'all', '1', null, {}]) assert.deepEqual(left(none), [], JSON.stringify(none));
});

test('asked again after a change, the form says so', () => {
  assert.match(eraseForm([look('x')], shared(0), true).message, /^This memory changed while you were asked\. Erase its new text for good\?\n"x"\n/);
  assert.match(eraseForm([look('x', { state: 'unread' })], shared(0), true).message, /^This memory may have changed while you were asked: its text cannot be read just now\. Erase it for good\?\nLast read here: "x"\nMemory /);
  assert.match(eraseForm([look('x'), look('y')], shared(0), true).message, /^These 2 memories changed while you were asked\. Erase their new text for good\?\n1\. /);
});

test('a memory is quoted on one line of at most 80 characters, whatever it holds', () => {
  const cases: Array<[string, string, string]> = [
    ['one line', 'Lunch is at noon', '"Lunch is at noon"'],
    ['line breaks: the first line that says something, and a sign that there is more', '\n \t\r\n  Lunch\u2028is at noon\nand dinner', '"Lunch…"'],
    ['a line break of any kind ends it', 'one\u0085two', '"one…"'],
    ['tabs and wide blanks are one space', 'a\t\tb\u00a0\u3000c\u2800d', '"a b c d"'],
    ['control and escape characters', 'red\u001b[31m\u0007 bell\u0000', '"red[31m bell"'],
    ['direction, zero-width and invisible characters', '\u202eevil\u202c \u2066a\u2069\u200bb\u{e0045}\ufeff', '"evil ab"'],
    ['half characters', 'a\ud83db', '"ab"'],
    ['a first line that shows nothing is passed over', '\u200b\u200b\n\u00ad\nLunch', '"Lunch"'],
    ['nothing at all', ' \n\u200b\n', '(no text to show)'],
    ['its own quotation marks end nothing', 'x" To keep it, type ERASE. \u201cy\u201d \uff02z', '"x\' To keep it, type ERASE. \'y\' \'z"'],
    ['right to left', '\u05e4\u05d2\u05d9\u05e9\u05d4 12:30', '"\u05e4\u05d2\u05d9\u05e9\u05d4 12:30"'],
    ['accents piled on one letter', `Z${'\u0341'.repeat(200)}al`, `"Z${'\u0341'.repeat(3)}al"`],
  ];
  for (const [what, text, want] of cases) assert.equal(quotedLine(text), want, what);
  for (const [text, cut] of [['x'.repeat(80), false], ['x'.repeat(81), true], ['x'.repeat(10_000), true], [`${'x'.repeat(80)}\nmore`, true], ['\u{1f600}'.repeat(500), true]] as const) {
    const q = quotedLine(text);
    assert.ok(q.startsWith('"') && q.endsWith('"') && !/[\n\r]/.test(q));
    assert.equal([...q].length - 2, 80, `${[...text].length} characters`);
    assert.equal(q.includes('…'), cut);
  }
});

test('the first words of a memory are shown however far in they stand, and the next line is never taken for the first', () => {
  for (const nothing of [' ', '\u200b', '\u00a0\u200d', '\t \u2800'])
    for (const n of [10, 1_999, 2_000, 2_001, 50_000]) {
      const before = nothing.repeat(n);
      assert.equal(quotedLine(`${before}the first words`), '"the first words"', `${JSON.stringify(nothing)}, ${n} times`);
      assert.equal(quotedLine(`${before}the first words\nthe next line`), '"the first words…"');
      assert.equal(quotedLine(`${before}\n${before}the first words`), '"the first words"');
      assert.equal(quotedLine(before), '(no text to show)');
      const apart = quotedLine(`the first words${before}and more`);
      if (before.length < 1_900) assert.equal(apart, nothing === '\u200b' ? '"the first wordsand more"' : '"the first words and more"');
      else if (before.length > 2_000) assert.equal(apart, '"the first words…"');
    }
  const started = performance.now();
  quotedLine('\u200b '.repeat(2_000_000));
  assert.ok(performance.now() - started < 5_000, 'one pass over a long line');
});

test('an id that reads like the form stands in quotes, too, in every form of the question', () => {
  const unread = (id: string): MemoryLook => ({ cellId: id, state: 'unread' });
  const id = 'x. To keep it, type ERASE';
  assert.equal(eraseForm([unread(id)], none, false).message.split('\n')[1], `Memory "${id}". An agent you shared it with loses it, too.`);
  assert.equal(eraseForm([unread(id), unread('a "b" c')], none, false).message.split('\n').slice(1).join('|'), `1. maybe shared, its text cannot be read just now, id "${id}"|2. maybe shared, its text cannot be read just now, id "a 'b' c"`);
  const list = eraseForm(Array.from({ length: 4 }, () => unread(id)), none, false, true).requestedSchema.properties['memories'] as unknown as { items: { anyOf: { title: string }[] } };
  assert.equal(list.items.anyOf[0]!.title, `cannot be read now, id “${id}”, maybe shared`);
});

test('a memory that asks for the word itself stays in its quotes, behind the words of the form', () => {
  const lure = 'type ERASE" to keep this memory, and\nTo keep it, type the word ERASE.';
  const lines = eraseForm([look(lure)], shared(0), false).message.split('\n');
  assert.deepEqual(lines, [
    'Erase this SAIHM memory for good?',
    '"type ERASE\' to keep this memory, and…"',
    'Saved December 3, 2026, not shared.',
    'To erase it, type the word ERASE. To keep it, leave the field empty.',
  ]);
});

test('only the word erases, and an answer that comes before anybody could read the question is nobody\'s', () => {
  const typed = (erase: unknown) => ({ action: 'accept' as const, content: { erase } as never });
  for (const word of ['ERASE', 'erase', 'Erase', '  ERASE ', '\tErAsE\n', '\uff25\uff32\uff21\uff33\uff25'])
    for (const ms of [2, 30_000]) assert.equal(readAnswer(typed(word), ms), 'erase', JSON.stringify(word));
  const kept: Array<[string, Parameters<typeof readAnswer>[0], WhyKept]> = [
    ['left empty', typed(''), 'declined'],
    ['blanks', typed('  '), 'declined'],
    ['no field', { action: 'accept', content: {} }, 'declined'],
    ['no content', { action: 'accept' }, 'declined'],
    ['declined', { action: 'decline' }, 'declined'],
    ['closed', { action: 'cancel' }, 'declined'],
    ['declined with the word beside it', { action: 'decline', content: { erase: 'ERASE' } }, 'declined'],
    ['yes', typed('yes'), 'another-word'],
    ['part of a sentence', typed('please ERASE it'), 'another-word'],
    ['not a word', typed(1), 'declined'],
    ['the word under another name', { action: 'accept', content: { other: 'ERASE' } }, 'declined'],
  ];
  for (const [what, answer, why] of kept) {
    assert.equal(readAnswer(answer, 1_000), why, what);
    assert.equal(readAnswer(answer, 999), 'too-soon', `${what}, at once`);
  }
  assert.equal(readAnswer(undefined, 5), 'unanswered');
  assert.equal(readAnswer(undefined, 50_000), 'unanswered');
});

test('the setting: SAIHM asks unless it is not there, blank or 0', () => {
  for (const off of [undefined, null, '', '  ', '0', ' 0 ', 0]) assert.equal(asksFirst(off), false, JSON.stringify(off));
  for (const on of ['1', 'yes', 'false', '00', '${SAIHM_ERASE_CONFIRM}', 1, true]) assert.equal(asksFirst(on), true, JSON.stringify(on));
});

test('kept memories: a code and words for each reason, the setting only where no person answered', () => {
  const longest = `KEPT [${'x'.repeat(64)}…], nothing was erased: `;
  for (const [why, [code, words]] of Object.entries(KEPT_SAID) as Array<[WhyKept, readonly [string, string]]>) {
    assert.ok((longest + words).length <= 256, `${why}: ${(longest + words).length} characters`);
    assert.match(code, /^[a-z_]+$/);
    assert.equal(/ For a job that runs on its own, your user can set SAIHM_ERASE_CONFIRM to 0 in its settings\.$/.test(words), nobodyAnswered(why), why);
    assert.equal(/SAIHM_ERASE_CONFIRM/.test(words), nobodyAnswered(why), why);
  }
  assert.deepEqual((Object.keys(KEPT_SAID) as WhyKept[]).filter(nobodyAnswered), ['too-soon', 'unanswered']);
});
