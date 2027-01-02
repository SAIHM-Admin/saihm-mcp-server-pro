// CAPABILITIES.md lists the public surface of this version, and this gate keeps it complete. scripts/capabilities.mjs reads
// the surface from the code; the document's tables name it. Every public name needs a row of its kind, every row names
// something that is there, and the version is package.json's. An input or an output counts for the tool above it, so one
// that a second tool gains is missed by no name the document already holds. What stays out is in LEFT_OUT, with why.
import { test } from 'node:test';
import assert from 'node:assert';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { surface } from '../scripts/capabilities.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const DOC = readFileSync(join(ROOT, 'CAPABILITIES.md'), 'utf8');

/** Public names the document does not list, each with the reason. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  'saihm_status output bfsi': 'an internal score, not for decisions',
  'setting SAIHM_SWEEP_STALE_TEMPS': 'off until its cleanup of leftover temporary files is proven in the field',
  'setting SUDO_COMMAND': 'left in the environment by sudo; nobody sets it for SAIHM',
  'setting SUDO_UID': 'left in the environment by sudo; nobody sets it for SAIHM',
  'method planBeforeJoin': "a step of the join's own, before it starts the free activation",
  'method markUpgradePending': "a step of the upgrade command's own, after it prints the link",
};

/** What the document puts in code type that is a value, not a name of this package's. */
const VALUES = new Set([
  '0', '1', 'off', 'ask', 'put', 'latest', 'list', 'delete', 'first-lines', 'none', 'older', 'not-found', 'not-attested', 'PRO', 'PRO_FAST', '<id>',
  '~/.saihm', 'tenants', 'exports', 'warm-start', 'https://saihm.net/mcp', '@saihm/mcp-server-pro', 'npm install @saihm/mcp-server-pro',
  'SaihmProClient.bootFromEnv()', 'SAIHM error [code]',
]);

type Surface = Awaited<ReturnType<typeof surface>>;
const spans = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);

/** What the document has to list: a key for each public name, and for an input or output the names it holds inside. */
function wanted(s: Surface): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const structured = s.tools.filter((t) => t.returns.length > 0);
  const inEach = (f: string): boolean => structured.every((t) => t.returns.includes(f));
  const add = (owner: string, fields: readonly string[]): void => {
    for (const f of fields) {
      const [top, ...inner] = f.split('.') as [string, ...string[]];
      const key = owner.endsWith(' output') && inEach(top) ? `each output ${top}` : `${owner} ${top}`;
      const held = out.get(key) ?? new Set<string>();
      for (const i of inner) held.add(i);
      out.set(key, held);
    }
  };
  for (const t of s.tools) {
    out.set(`tool ${t.name}`, new Set());
    add(`${t.name} input`, t.takes);
    add(`${t.name} output`, t.returns);
  }
  const lists: [string, readonly string[]][] = [
    ['prompt', s.prompts], ['command', s.commands], ['client', s.clients], ['setting', s.settings], ['file', s.files], ['code', s.codes],
    ['method', s.methods.map((m) => m.name)], ['export', s.exports.map((e) => e.name)],
  ];
  for (const [kind, names] of lists) for (const n of names) out.set(`${kind} ${n}`, new Set());
  return out;
}

/** Everything wrong between the document and the surface; empty when each says what the other does. */
function problems(doc: string, s: Surface, version: string): string[] {
  const out: string[] = [];
  const said = /`@saihm\/mcp-server-pro` (\d+\.\d+\.\d+)/.exec(doc)?.[1];
  if (said !== version) out.push(`the document describes ${said}, and package.json is at ${version}`);

  const want = wanted(s);
  const listed = new Map<string, Set<string>>();
  const known = new Set([
    ...VALUES,
    ...[...want].flatMap(([key, held]) => [key.slice(key.indexOf(' ') + 1), key.split(' ').pop()!, ...held]),
    ...s.exports.flatMap((e) => e.fields),
    ...s.methods.flatMap((m) => m.parameters.flatMap((p) => p.split('.'))),
  ]);
  let kind = '';
  let tool = '';
  for (const line of doc.split('\n')) {
    const cells = line.startsWith('|') ? line.split('|').slice(1, -1).map((c) => c.trim()) : [];
    if (cells.length === 0 || /^-+$/.test(cells[0]!)) {
      if (cells.length === 0) [kind, tool] = ['', ''];
    } else if (cells[0] === 'Kind' || cells[0] === 'Code') {
      kind = cells[0];
      continue;
    } else {
      const rowKind = kind === 'Code' ? 'code' : cells[0]!;
      const nameCell = kind === 'Code' ? cells[0]! : cells[1]!;
      if (nameCell.replace(/`[^`]+`/g, '').replace(/[, ]/g, '') !== '' || cells.length !== (kind === 'Code' ? 2 : 3)) out.push(`a row this test cannot read: ${line}`);
      if (rowKind === 'tool') tool = spans(nameCell)[0]!;
      for (const n of spans(nameCell)) {
        const key = rowKind === 'input' || rowKind === 'output' ? `${tool} ${rowKind} ${n}` : `${rowKind} ${n}`;
        listed.set(key, new Set([...(listed.get(key) ?? []), ...spans(cells.at(-1)!)]));
      }
    }
    for (const span of spans(line)) {
      const setting = /^([A-Z_]+)=\S+$/.exec(span)?.[1];
      if (!known.has(setting ?? span)) out.push(`the document names ${span}, which is not there`);
    }
  }
  for (const [key, held] of want) {
    if (LEFT_OUT[key] !== undefined) continue;
    const row = listed.get(key);
    if (row === undefined) out.push(`no row for ${key}`);
    else for (const inner of held) if (!row.has(inner)) out.push(`the row for ${key} leaves out ${inner}`);
  }
  for (const key of listed.keys()) {
    if (!want.has(key)) out.push(`a row for ${key}, which is not there`);
    if (LEFT_OUT[key] !== undefined) out.push(`a row for ${key}, which is left out as ${LEFT_OUT[key]}`);
  }
  for (const key of Object.keys(LEFT_OUT)) if (!want.has(key)) out.push(`${key} is left out, and is not there`);
  for (const v of VALUES) if (!spans(doc).includes(v)) out.push(`${v} is allowed as a value, and the document does not use it`);
  return out;
}

const NOW = await surface(ROOT);

test('CAPABILITIES.md lists every public name of this version, and nothing else', () => {
  assert.deepEqual(problems(DOC, NOW, VERSION), []);
});

test('the gate sees a wrong version, and in every kind of row a name left out or a name that is not there', () => {
  assert.deepEqual(problems(DOC, NOW, '0.0.1'), [`the document describes ${VERSION}, and package.json is at 0.0.1`]);
  const kinds = new Set<string>();
  for (const line of DOC.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    const kind = cells.length === 5 ? cells[1]! : cells.length === 4 ? 'code' : '';
    const name = spans(kind === 'code' ? (cells[1] ?? '') : (cells[2] ?? ''))[0];
    // One row of each kind; a tool's own row carries the rows under it, so it is changed on its last use alone below.
    if (kind === '' || kind === 'tool' || name === undefined || kinds.has(kind)) continue;
    kinds.add(kind);
    const found = problems(DOC.replace(line, line.replace(`\`${name}\``, '`not_there`')), NOW, VERSION);
    assert.ok(found.some((p) => p.startsWith('no row for ') && p.endsWith(` ${name}`)), `${kind}: ${name} left out must be seen: ${found.join('; ')}`);
    assert.ok(found.some((p) => p.startsWith('a row for ') && p.includes('not_there')), `${kind}: a row for nothing must be seen: ${found.join('; ')}`);
  }
  assert.deepEqual([...kinds].sort(), ['client', 'code', 'command', 'each output', 'export', 'file', 'input', 'method', 'output', 'prompt', 'setting']);
  assert.ok(problems(DOC.replace('| tool | `saihm_join` |', '| tool | `saihm_status` |'), NOW, VERSION).includes('no row for tool saihm_join'));
  assert.ok(problems(DOC.replace(', `endedAt`', ''), NOW, VERSION).includes('the row for saihm_recall output shareStates leaves out endedAt'));
  assert.ok(problems(DOC.replace('Your agent ID |', 'Your `agentId` |'), NOW, VERSION).includes('the document names agentId, which is not there'));
});

/** The surface of a copy of this tree with `edits` made in its source: [file, text there now, text instead]. */
async function changed(edits: readonly (readonly [string, string, string])[]): Promise<Surface> {
  const at = mkdtempSync(join(tmpdir(), 'saihm-capabilities-test-'));
  try {
    for (const f of ['src', 'package.json', 'tsconfig.json']) cpSync(join(ROOT, f), join(at, f), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules'), join(at, 'node_modules'), 'junction');
    for (const [file, from, to] of edits) {
      const text = readFileSync(join(at, 'src', file), 'utf8');
      assert.ok(text.includes(from), `src/${file} must still hold ${from}`);
      writeFileSync(join(at, 'src', file), text.replace(from, () => to));
    }
    return await surface(at);
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

test('a new name of every kind in the code has no row until the document has one', async () => {
  const s = await changed([
    ['server.ts', 'inputSchema: {', 'inputSchema: { newInput: z.string().optional(),'],
    ['server.ts', 'outputSchema: structuredResult({', 'outputSchema: structuredResult({ newOutput: z.object({ inside: z.string() }),'],
    ['server.ts', "server.registerPrompt(\n", "server.registerTool('saihm_new', { inputSchema: {} }, async () => ok(''));\nserver.registerPrompt('saihm_new_prompt', {}, () => ({ messages: [] }));\nserver.registerPrompt(\n"],
    ['server.ts', "if (verb === 'join') {", "if (verb === 'new-command') return;\n  if (verb === 'join') {"],
    ['server.ts', "const to = pathJoin(dir, 'checkout-url.txt');", "const to = pathJoin(dir, 'checkout-url.txt');\n    pathJoin(dir, 'new-file.json');"],
    ['add-client.ts', "'vscode'] as const", "'vscode', 'new-client'] as const"],
    ['client.ts', "process.env.SAIHM_SELF_JOIN !== '0'", "process.env.SAIHM_SELF_JOIN !== '0' && process.env.SAIHM_NEW !== '1'"],
    ['client.ts', "'cell_not_found',", "grant.scope === undefined ? 'new_code' : 'cell_not_found',"],
    ['client.ts', '  async status(): Promise<StatusSnapshot> {', '  newMethod(): void {}\n  async status(): Promise<StatusSnapshot> {'],
    ['index.ts', 'export type { WarmStartSnapshot }', 'export const NEW_EXPORT = 1;\nexport type { WarmStartSnapshot }'],
  ]);
  assert.deepEqual(problems(DOC, s, VERSION).sort(), [
    'no row for client new-client', 'no row for code new_code', 'no row for command new-command', 'no row for export NEW_EXPORT', 'no row for file new-file.json',
    'no row for method newMethod', 'no row for prompt saihm_new_prompt', 'no row for saihm_remember input newInput', 'no row for saihm_remember output newOutput',
    'no row for setting SAIHM_NEW', 'no row for tool saihm_new',
  ]);
});

test('a name the script cannot read is an error that says where it is, never a name left out', async () => {
  await assert.rejects(
    changed([['client.ts', "process.env.SAIHM_SELF_JOIN !== '0'", "process.env[homedir()] !== '0'"]]),
    /a setting whose name cannot be read: src\/client\.ts:\d+: process\.env\[homedir\(\)\]/,
  );
});
