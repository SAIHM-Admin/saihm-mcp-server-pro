// Docs pins (0.16.0): what the README, REFERENCE and llms-install tell a reader to run or do, checked against the
// CLI's own usage text and against the wording this release fixed, so a later edit cannot drift from the package.
//
// (a) The Enterprise key command in each document uses the verb and flags of the usage entry for a company Enterprise
//     plan, as `--help` prints it. (b) The README's Cline step says to create cline_mcp_settings.json when the Cline CLI
//     has none. (c) llms-install says not to set SAIHM_TIER to a plan paid by card.
import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = 'npx -y @saihm/mcp-server-pro';
/** The package command as a pattern, then the words after it up to a backtick or the end of the line's words. */
const COMMAND = new RegExp(PKG.replace(/[.*+?^$()|[\]\\/{}]/g, '\\$&') + '((?: [^\\s`]+)*)');
const read = (name: string): string => readFileSync(join(ROOT, name), 'utf8');
/** One space for every run of white space, so a sentence or command wrapped across lines still matches. */
const flat = (s: string): string => s.replace(/\s+/g, ' ');

/** `text` from the first line holding `marker` to the next heading, skipping fenced code (a `#` there is no heading). */
function sectionFrom(text: string, marker: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.includes(marker));
  assert.ok(start >= 0, `the document must still hold ${JSON.stringify(marker)}`);
  let fenced = false;
  let end = start + 1;
  for (; end < lines.length; end++) {
    if (/^\s*```/.test(lines[end]!)) fenced = !fenced;
    else if (!fenced && /^#{1,6} \S/.test(lines[end]!)) break;
  }
  return lines.slice(start, end).join('\n');
}

/** The CLI's usage text, as `--help` prints it: HOME is a fresh folder and the endpoint a closed port. */
function usageText(): string {
  const home = mkdtempSync(join(tmpdir(), 'saihm-docs-'));
  try {
    const r = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, 'src/server.ts'), '--help'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, HOME: home, SAIHM_STATE_DIR: join(home, 'state'), SAIHM_ENDPOINT_URL: 'http://127.0.0.1:9/mcp' },
    });
    assert.equal(r.status, 0, `--help must exit 0: ${r.stderr}`);
    return r.stdout;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

interface Command {
  readonly verb: string | undefined;
  readonly flags: readonly string[];
}

/** The verb (the first word after the package) and the flags (words starting with `-`) of a command line. */
function commandOf(rest: string): Command {
  const words = rest.trim().split(' ').filter((w) => w !== '');
  return { verb: words[0], flags: words.filter((w) => w.startsWith('-')) };
}

/** Each usage entry: its synopsis as a command, and its description (the rest of its line and its continuation lines). */
function usageEntries(usage: string): { command: Command; synopsis: string; description: string }[] {
  const out: { command: Command; synopsis: string; description: string }[] = [];
  for (const line of usage.split('\n')) {
    if (line.startsWith(`  ${PKG}`)) {
      // One space after the package, then the synopsis (none for the default entry) and, after two or more spaces, the description.
      const [synopsis = '', ...desc] = line.slice(2 + PKG.length).replace(/^ /, '').split(/ {2,}/);
      out.push({ command: commandOf(synopsis), synopsis, description: desc.join(' ') });
    } else if (out.length > 0 && /^ {10,}\S/.test(line)) {
      out[out.length - 1]!.description += ' ' + line.trim();
    } else if (line.trim() === '' && out.length > 0) {
      break; // the entries end at the first blank line after them
    }
  }
  return out;
}

const USAGE = usageText();
const ENTERPRISE_ENTRIES = usageEntries(USAGE).filter((e) => /Enterprise plan/.test(flat(e.description)));

test('docs (a): the CLI usage has exactly one entry for a company Enterprise plan, with a verb', () => {
  assert.equal(ENTERPRISE_ENTRIES.length, 1, `one usage entry must name the Enterprise plan:\n${USAGE}`);
  assert.ok(ENTERPRISE_ENTRIES[0]!.command.verb, 'and it must name a verb');
});

for (const [doc, marker] of [
  ['README.md', '## Connect an agent to a company Enterprise plan'],
  ['REFERENCE.md', '**An agent in a company Enterprise plan does not join.**'],
  ['llms-install.md', '## A company Enterprise plan'],
] as const) {
  test(`docs (a): ${doc} gives the Enterprise key command with the verb and flags the CLI accepts`, () => {
    const section = flat(sectionFrom(read(doc), marker));
    const m = COMMAND.exec(section);
    assert.ok(m, `${doc}: the Enterprise section must give a "${PKG} ..." command`);
    const entry = ENTERPRISE_ENTRIES[0];
    assert.ok(entry, 'the CLI usage must have an Enterprise entry to check against');
    const said = commandOf(m[1]!);
    assert.equal(said.verb, entry.command.verb, `${doc}: "${m[0]}" must use the verb of the usage entry "${entry.synopsis}"`);
    assert.deepEqual(said.flags, entry.command.flags, `${doc}: "${m[0]}" must use the flags of the usage entry "${entry.synopsis}"`);
  });
}

test('docs (b): the README Cline step says to create cline_mcp_settings.json, and its folder, when it is missing', () => {
  const cline = flat(sectionFrom(read('README.md'), '### Cline'));
  assert.match(cline, /`~\/\.cline\/data\/settings\/cline_mcp_settings\.json`/, 'the step must name the file the Cline CLI reads');
  assert.match(cline, /If that file does not exist yet, create it, and its folder if needed/, 'and say to create it when it is missing');
});

test('docs (c): llms-install says not to set SAIHM_TIER to a plan paid by card', () => {
  assert.ok(
    flat(read('llms-install.md')).includes('Do not set `SAIHM_TIER` to a plan paid by card'),
    'llms-install must say "Do not set `SAIHM_TIER` to a plan paid by card"',
  );
});
