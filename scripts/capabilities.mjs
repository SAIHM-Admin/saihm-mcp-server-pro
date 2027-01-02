#!/usr/bin/env node
// The public surface of @saihm/mcp-server-pro, read from the code and printed as JSON: what CAPABILITIES.md has to list.
//
//   node scripts/capabilities.mjs [ROOT]               the surface of the source tree at ROOT (default: this one)
//   node scripts/capabilities.mjs [ROOT] --since OLD   what the tree at ROOT adds to the one at OLD (+) and drops (-)
//
// Tools, their fields and prompts are asked of the server over stdio, with the join tool on and off; commands come from its
// --help and its own dispatch; the rest is read from the source with TypeScript's compiler. The server asked is compiled
// from ROOT/src into a temporary folder each time, so an old dist/ never answers, and nothing is written in ROOT.
//
// A name this script cannot classify is an ERROR that says where it is, never a name left out. tests/capabilities.test.ts
// holds CAPABILITIES.md to this list in both directions, and names what stays out of the document, and why.
//
// Not listed: what the exported types and the constructor's options hold. The JSON names their fields, so that --since
// reports a new one, and TypeScript shows them to a caller.

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/** Functions whose errors carry a code this client did not choose: the service's own, or the one of the failure behind it. */
const CODES_PASSED_ON = new Set(['withOpening', 'acquireFreeEntitlement', 'onboardFetch', 'doCall', 'warmStartRefusal', 'alone']);

/** File names in the source that are not files this version writes in its home. */
const OTHER_FILES = new Set([
  'package.json', // this package's own, read for its version
  'recall.<id>.json', // the copy versions before 0.16.0 wrote: this one only deletes it
  // The settings files of the AI clients add-client writes to.
  '.claude.json', '.config.json', 'claude_desktop_config.json', 'mcp.json', 'config.toml', 'settings.json', 'mcp_config.json', 'mcp-config.json', 'cline_mcp_settings.json',
  'user-dirs.dirs', // a Linux desktop's own, read for the name of its Downloads folder
  'installed_plugins.json', // Claude Code's own, read for SAIHM's plugin
  '.codex-global-state.json', '.codex-global-state.sqlite', // the ChatGPT desktop app's own, looked for to know that the app is here
]);

/** Folder names the source joins into a path. */
const FOLDERS = new Set([
  '..', '.saihm', 'exports', 'tenants', 'warm-start',
  '.claude', '.cline', '.codex', '.config', '.copilot', '.cursor', '.gemini', 'antigravity-cli', 'tmp', 'Downloads', 'AppData', 'Application Support', 'Claude', 'Code', 'Library', 'Roaming', 'User', 'config', 'data', 'plugins', 'settings',
]);

/** Endings of a file beside another one: there while that one is written or loaded, its earlier lines, or add-client's copy of a settings file. */
const BESIDE = new Set(['load', 'lock', 'tmp', 'saihm-lock', 'saihm-tmp', '1', 'saihm-backup']);

const FILE_NAME = /^\.?[A-Za-z][\w-]*(?:[.-](?:<[a-z]+>|[\w-]+))*\.(?:bin|env|json|key|lock|ndjson|pending|toml|dirs|txt)(?:\.\d)?$/;

const sorted = (names) => [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Every property a JSON schema names, one inside another as `outer.inner`; the entries of a list go by the list's name. */
function fieldsOf(schema, what) {
  const out = [];
  const walk = (s, at) => {
    if (s === null || typeof s !== 'object') return;
    if (s.$ref !== undefined) throw new Error(`${what}: a schema reference (${s.$ref}) this script does not follow`);
    for (const [name, inner] of Object.entries(s.properties ?? {})) {
      out.push(at + name);
      walk(inner, `${at}${name}.`);
    }
    for (const inner of [...(s.anyOf ?? []), ...(s.oneOf ?? []), ...(s.allOf ?? [])]) walk(inner, at);
    walk(s.items, at);
  };
  walk(schema, '');
  return sorted(out);
}

/** The names the source of `program` gives away: exports, methods, settings, error codes, files and command words. */
function readSource(program, root) {
  const checker = program.getTypeChecker();
  const src = join(root, 'src');
  const files = program.getSourceFiles().filter((f) => !f.isDeclarationFile && !relative(src, f.fileName).startsWith('..'));
  const fail = (what, node) => {
    const f = node.getSourceFile();
    throw new Error(`${what}: ${relative(root, f.fileName)}:${f.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 120)}`);
  };
  const nodes = [];
  const collect = (n) => {
    nodes.push(n);
    ts.forEachChild(n, collect);
  };
  for (const f of files) collect(f);

  const bare = (n) => (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n) ? bare(n.expression) : n);
  const symbolOf = (n) => {
    const s = checker.getSymbolAtLocation(n);
    return s !== undefined && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  };
  /** The value a `const` was given, when `n` names one. */
  const constant = (n) => {
    const d = ts.isIdentifier(n) ? symbolOf(n)?.valueDeclaration : undefined;
    return d !== undefined && ts.isVariableDeclaration(d) && d.initializer !== undefined && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const
      ? bare(d.initializer)
      : undefined;
  };
  /** The entries of a list written out in the source. */
  const entries = (n) => {
    const list = bare(n);
    if (ts.isArrayLiteralExpression(list)) return list.elements;
    const given = constant(list);
    return given === undefined ? undefined : entries(given);
  };
  /** The function `n` is inside of, by name. */
  const functionAround = (n) => {
    for (let p = n.parent; p !== undefined; p = p.parent) {
      if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name !== undefined) return p.name.getText();
      if (ts.isVariableDeclaration(p) && p.initializer !== undefined && ts.isArrowFunction(p.initializer)) return p.name.getText();
    }
    return undefined;
  };

  /** Every string `n` can be: a literal, a type of literals, an entry of a written-out list, or what its function is called with. */
  const strings = (n) => {
    const e = bare(n);
    if (ts.isStringLiteralLike(e)) return [e.text];
    const type = checker.getTypeAtLocation(e);
    const parts = type.isUnion() ? type.types : [type];
    if (parts.every((t) => t.isStringLiteral())) return parts.map((t) => t.value);
    const each = (list) => (list === undefined ? undefined : all(list.map(strings)));
    const d = ts.isIdentifier(e) ? symbolOf(e)?.valueDeclaration : undefined;
    if (d === undefined) return undefined;
    if (ts.isBindingElement(d) && ts.isArrayBindingPattern(d.parent)) {
      // for (const [name, test] of LIST): the same place in each entry of LIST.
      const loop = d.parent.parent.parent.parent;
      const at = d.parent.elements.indexOf(d);
      const rows = ts.isForOfStatement(loop) ? entries(loop.expression)?.map(entries) : undefined;
      return rows === undefined || rows.some((r) => r?.[at] === undefined) ? undefined : each(rows.map((r) => r[at]));
    }
    if (ts.isVariableDeclaration(d)) {
      if (ts.isForOfStatement(d.parent.parent)) return each(entries(d.parent.parent.expression));
      const given = constant(e);
      return given === undefined ? undefined : strings(given);
    }
    if (ts.isParameter(d)) {
      const fn = d.parent;
      const at = fn.parameters.indexOf(d);
      // LIST.filter((name) => ...): each entry of LIST.
      if (ts.isCallExpression(fn.parent) && at === 0 && ts.isPropertyAccessExpression(fn.parent.expression)) return each(entries(fn.parent.expression.expression));
      const named = ts.isFunctionDeclaration(fn) ? fn.name : ts.isVariableDeclaration(fn.parent) ? fn.parent.name : undefined;
      const callee = named === undefined ? undefined : symbolOf(named);
      const calls = callee === undefined ? [] : nodes.filter((c) => ts.isCallExpression(c) && symbolOf(c.expression) === callee);
      return calls.length === 0 || calls.some((c) => c.arguments[at] === undefined) ? undefined : each(calls.map((c) => c.arguments[at]));
    }
    return undefined;
  };
  const all = (lists) => (lists.some((l) => l === undefined) ? undefined : lists.flat());

  // SETTINGS: every name read from the environment, wherever the environment object went.
  const settings = [];
  const isEnvironment = (t) => t !== undefined && checker.getNonNullableType(t).symbol?.name === 'ProcessEnv';
  for (const n of nodes) {
    if (!ts.isExpression(n) || ts.isPartOfTypeNode(n) || !isEnvironment(checker.getTypeAtLocation(n)) || n.parent.name === n) continue;
    const p = n.parent;
    if (ts.isPropertyAccessExpression(p) && p.expression === n) settings.push(p.name.text);
    else if (ts.isElementAccessExpression(p) && p.expression === n) settings.push(...(strings(p.argumentExpression) ?? fail('a setting whose name cannot be read', p)));
    else if (!isEnvironment(checker.getContextualType(n)) && !(ts.isParameter(p) && p.type !== undefined))
      fail('the environment is handed on whole, where its reads cannot be followed', p);
  }

  // ERROR CODES: the code of every error made here, and the ones an error with no code of its own is given.
  const codes = [];
  const codesOf = (n, at) => {
    const e = bare(n);
    if (ts.isConditionalExpression(e)) return [...codesOf(e.whenTrue, at), ...codesOf(e.whenFalse, at)];
    const known = strings(e);
    if (known !== undefined) return known;
    return CODES_PASSED_ON.has(functionAround(at)) ? [] : fail('an error code that cannot be read', at);
  };
  const CODE_ARGUMENT = { SaihmEndpointError: 1, WarmStartFileError: 0 };
  for (const n of nodes) {
    if (ts.isNewExpression(n) && Object.hasOwn(CODE_ARGUMENT, n.expression.getText())) codes.push(...codesOf(n.arguments[CODE_ARGUMENT[n.expression.getText()]], n));
    if (ts.isPropertyAssignment(n) && n.name.getText() === 'code' && ts.isStringLiteralLike(n.initializer) && functionAround(n) === 'failCode') codes.push(n.initializer.text);
  }
  if (!codes.includes('unknown')) throw new Error("failCode's own codes were not found: the function changed, and so must this script");

  // FILES: every name in the source that looks like a file's, and every name joined into a path.
  const written = [];
  const nameOf = (n) => {
    const e = bare(n);
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isTemplateExpression(e))
      return e.head.text + e.templateSpans.map((s) => (nameOf(s.expression) ?? (/agentIdHash/.test(s.expression.getText()) ? '<id>' : { token: '<token>', stamp: '<time>' }[s.expression.getText()] ?? '<?>')) + s.literal.text).join('');
    const given = constant(e);
    return given === undefined ? undefined : nameOf(given);
  };
  /** The endings of a name that starts with another file's: `<?>.<?>.tmp` has `tmp`. Undefined for any other name. */
  const endings = (name) => /^\.?<\?>((?:\.(?:<\?>|[a-z0-9-]+))+)$/.exec(name)?.[1].split('.').filter((w) => w !== '' && w !== '<?>');
  for (const n of nodes) {
    if ((ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && !ts.isImportDeclaration(n.parent) && !ts.isExportDeclaration(n.parent)) {
      const name = nameOf(n);
      const last = name.split('/').pop();
      if (FILE_NAME.test(last)) written.push(last);
      if (endings(name)?.some((w) => !BESIDE.has(w))) fail('a file name whose ending is not known', n);
    }
    if (ts.isCallExpression(n) && ['join', 'pathJoin'].includes(n.expression.getText()))
      for (const a of n.arguments) {
        const name = ts.isSpreadElement(a) ? undefined : nameOf(a);
        if (name !== undefined && !FILE_NAME.test(name) && !FOLDERS.has(name) && endings(name) === undefined)
          fail('a name in a path that is neither a file nor a folder known here', a);
      }
  }

  // COMMAND WORDS: what the program compares an argument with, in main()'s dispatch or anywhere by its position.
  const words = nodes
    .filter((n) => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isStringLiteralLike(n.right))
    .filter((n) => (n.left.getText() === 'verb' && functionAround(n) === 'main') || /^process\.argv\[\d+\]$/.test(n.left.getText()))
    .map((n) => n.right.text)
    .filter((w) => w !== '');

  // THE LIBRARY: what src/index.ts exports, and every public member of the client.
  const index = program.getSourceFile(join(src, 'index.ts'));
  const ours = (s) => s.declarations?.some((d) => files.includes(d.getSourceFile())) ?? false;
  const propertiesOf = (type) => checker.getPropertiesOfType(checker.getNonNullableType(type)).filter(ours).map((p) => p.name);
  const parametersOf = (signature) =>
    signature === undefined
      ? []
      : signature.getParameters().flatMap((p) => [p.name, ...propertiesOf(checker.getTypeOfSymbolAtLocation(p, index)).map((f) => `${p.name}.${f}`)]);
  const open = (s) => s.name !== 'prototype' && s.declarations.every((d) => !(ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)));
  const exported = [];
  const methods = [];
  for (const s of checker.getExportsOfModule(checker.getSymbolAtLocation(index))) {
    const target = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
    const isValue = (target.flags & ts.SymbolFlags.Value) !== 0;
    if (s.name === 'SaihmProClient') {
      const made = checker.getTypeOfSymbolAtLocation(target, index);
      exported.push({ name: s.name, kind: 'value', fields: parametersOf(made.getConstructSignatures()[0]) });
      for (const m of [...checker.getPropertiesOfType(made), ...checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(target))].filter(open))
        methods.push({ name: m.name, parameters: parametersOf(checker.getTypeOfSymbolAtLocation(m, index).getCallSignatures()[0]) });
      continue;
    }
    const type = checker.getDeclaredTypeOfSymbol(target);
    const literals = type.isUnion() && type.types.every((t) => t.isStringLiteral()) ? type.types.map((t) => t.value) : undefined;
    exported.push({ name: s.name, kind: isValue ? 'value' : 'type', fields: isValue ? [] : sorted(literals ?? propertiesOf(type)) });
  }
  if (methods.length === 0) throw new Error('src/index.ts does not export SaihmProClient');
  const byName = (a, b) => (a.name < b.name ? -1 : 1);
  return {
    exports: exported.sort(byName),
    methods: methods.sort(byName),
    settings: sorted(settings),
    codes: sorted(codes),
    files: sorted(written.filter((f) => !OTHER_FILES.has(f))),
    words: sorted(words),
  };
}

/** The tools and prompts the server at `script` lists over stdio, in an empty home and with an endpoint nothing answers. */
async function ask(script, env) {
  const client = new Client({ name: 'capabilities', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [script], env, stderr: 'inherit' }));
  try {
    const extra = Object.keys(client.getServerCapabilities() ?? {}).filter((c) => c !== 'tools' && c !== 'prompts');
    if (extra.length > 0) throw new Error(`the server offers ${extra.join(', ')}, which this script does not read`);
    const [t, p] = [await client.listTools(), await client.listPrompts()];
    if (t.nextCursor !== undefined || p.nextCursor !== undefined) throw new Error('the server lists its tools or prompts in pages, which this script does not follow');
    return { tools: t.tools, prompts: p.prompts };
  } finally {
    await client.close();
  }
}

/** The public surface of the source tree at `root`. */
export async function surface(root) {
  const at = resolve(root);
  const pkg = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
  if (Object.keys(pkg.exports).join() !== '.' || Object.keys(pkg.bin).length !== 1) throw new Error('package.json gives out more than one entry point or program, and this script reads one of each');
  const work = mkdtempSync(join(tmpdir(), 'saihm-capabilities-'));
  try {
    const home = join(work, 'home');
    mkdirSync(home);
    const config = ts.parseJsonConfigFileContent(ts.readConfigFile(join(at, 'tsconfig.json'), ts.sys.readFile).config, ts.sys, at);
    const program = ts.createProgram(config.fileNames, { ...config.options, outDir: join(work, 'dist'), declaration: false });
    if (program.emit().emitSkipped) throw new Error('the source could not be compiled');
    copyFileSync(join(at, 'package.json'), join(work, 'package.json'));
    symlinkSync(join(at, 'node_modules'), join(work, 'node_modules'), 'junction');
    const script = join(work, 'dist', 'server.js');
    const env = { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, SAIHM_ENDPOINT_URL: 'http://127.0.0.1:9/mcp' };
    const { words, ...source } = readSource(program, at);

    const on = await ask(script, env);
    const off = await ask(script, { ...env, SAIHM_SELF_JOIN: '0' });
    const named = (list) => list.map((x) => x.name);
    if (!named(off.tools).every((t) => named(on.tools).includes(t)) || named(off.prompts).join() !== named(on.prompts).join())
      throw new Error('turning the join tool off adds a tool or changes the prompts, which this script does not expect');
    const tools = on.tools.map((t) => ({
      name: t.name,
      ...(named(off.tools).includes(t.name) ? {} : { selfJoinOnly: true }),
      takes: fieldsOf(t.inputSchema, t.name),
      returns: fieldsOf(t.outputSchema, t.name),
    }));

    const run = (...args) => spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: 30_000 });
    const help = run('--help').stdout.split('\n');
    const start = `  npx -y ${pkg.name} `;
    const synopses = help.filter((l) => l.startsWith(start)).map((l) => l.slice(start.length).split(/ {2,}/)[0].trim());
    const options = help.flatMap((l) => /^ {2}(-\S+(?:, -\S+)*) {2,}\S/.exec(l)?.[1].split(', ') ?? []);
    // A command by its words, without the arguments its synopsis shows in capitals or brackets: `identity-record --create`.
    const commands = sorted([...synopses.map((s) => s.split(' ').filter((w) => /^-{0,2}[a-z]/.test(w)).join(' ')).filter((c) => c !== ''), ...options]);
    const told = new Set(commands.flatMap((c) => c.split(' ')));
    const untaken = [...told].filter((w) => !words.includes(w));
    if (untaken.length > 0 || synopses.length === 0) throw new Error(`the help names commands the program does not take: ${untaken.join(', ')}`);
    const clients = /one client name: (.+)\.$/m.exec(run('add-client').stderr)?.[1].split(', ');
    if (clients === undefined) throw new Error('add-client did not list its clients');

    return {
      name: pkg.name,
      version: pkg.version,
      tools,
      prompts: sorted(named(on.prompts)),
      // A word the program takes and its help leaves out is public all the same.
      commands: sorted([...commands, ...words.filter((w) => !told.has(w))]),
      clients,
      ...source,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** One line for each thing a surface holds, for a comparison of two. */
const linesOf = (s) => [
  ...s.tools.flatMap((t) => [`tool ${t.name}`, ...t.takes.map((f) => `tool ${t.name} takes ${f}`), ...t.returns.map((f) => `tool ${t.name} returns ${f}`)]),
  ...s.prompts.map((p) => `prompt ${p}`),
  ...s.commands.map((c) => `command ${c}`),
  ...s.clients.map((c) => `command add-client ${c}`),
  ...s.settings.map((n) => `setting ${n}`),
  ...s.files.map((f) => `file ${f}`),
  ...s.codes.map((c) => `error code ${c}`),
  ...s.exports.flatMap((e) => [`export ${e.name}`, ...e.fields.map((f) => `export ${e.name}: ${f}`)]),
  ...s.methods.flatMap((m) => [`client.${m.name}`, ...m.parameters.map((p) => `client.${m.name} takes ${p}`)]),
];

async function main(args) {
  const since = args.indexOf('--since');
  const older = since < 0 ? undefined : args.splice(since, 2)[1];
  if (args.length > 1 || (since >= 0 && older === undefined)) throw new Error('usage: node scripts/capabilities.mjs [ROOT] [--since OLD]');
  const now = await surface(args[0] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  if (older === undefined) return JSON.stringify(now, null, 2);
  const [a, b] = [linesOf(await surface(older)), linesOf(now)];
  return [...b.filter((l) => !a.includes(l)).map((l) => `+ ${l}`), ...a.filter((l) => !b.includes(l)).map((l) => `- ${l}`)].join('\n');
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  process.stdout.write((await main(process.argv.slice(2))) + '\n');
