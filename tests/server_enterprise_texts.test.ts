/**
 * Agent-facing texts that sent an Enterprise agent to a free join (0.16.0, P61, src only; docs follow in their own
 * batch): each now carries the Enterprise branch (create the key with `identity-record --create`, give the full agent
 * ID to the plan owner, no join) and, where it names the activation phrase, says "Add SAIHM", never "Join SAIHM". The
 * join tool still answers both phrases (its description names both).
 * Runner: npx tsx --test tests/server_enterprise_texts.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SaihmProClient, ENTERPRISE_KEY_STEP } from '../src/client.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TSX = resolve(ROOT, 'node_modules/.bin/tsx');
const SERVER = resolve(ROOT, 'src/server.ts');
const pexec = promisify(execFile);
const VERB = 'identity-record --create';

const bare = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const h = mkdtempSync(join(tmpdir(), 'saihm-ent-text-'));
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: h, SAIHM_HOME: h, SAIHM_ENDPOINT_URL: 'http://127.0.0.1:9/mcp', SAIHM_EPHEMERAL_HOME: '0' };
  for (const k of ['SAIHM_MASTER_SECRET_HEX', 'SAIHM_MASTER_SECRET_FILE', 'SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_TIER', 'SAIHM_SELF_JOIN', 'SAIHM_AUTH_HEADER']) delete e[k];
  return { ...e, ...extra };
};

/** initialize, then one saihm_join call, over stdio. */
async function server(env: NodeJS.ProcessEnv): Promise<{ instructions: string; join: string; joinDescription: string }> {
  const proc = spawn(TSX, [SERVER], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const got = new Map<number, (m: unknown) => void>();
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        const m = JSON.parse(line) as { id?: number };
        if (typeof m.id === 'number') got.get(m.id)?.(m);
      } catch {
        /* not a message */
      }
    }
  });
  const rpc = (id: number, method: string, params: unknown): Promise<any> =>
    new Promise((r) => {
      got.set(id, r);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const tools = (await rpc(2, 'tools/list', {})).result.tools as Array<{ name: string; description: string }>;
    const join = (await rpc(3, 'tools/call', { name: 'saihm_join', arguments: {} })).result.content[0].text as string;
    return { instructions: init.result.instructions as string, join, joinDescription: tools.find((t) => t.name === 'saihm_join')!.description };
  } finally {
    proc.kill();
    rmSync(env.SAIHM_HOME!, { recursive: true, force: true });
  }
}

const addNotJoin = (text: string, where: string): void => {
  assert.ok(text.includes('Add SAIHM') || !/Join SAIHM|Add SAIHM/.test(text), `${where}: names "Add SAIHM" where it names a phrase`);
  assert.doesNotMatch(text, /say[^.]{0,20}'Join SAIHM'|say[^.]{0,20}"Join SAIHM"|ask me to "Join SAIHM"/, `${where}: never tells anyone to say "Join SAIHM"`);
};

test('P61: the initialize instructions, the join question and the join description carry the Enterprise branch', async () => {
  const s = await server(bare());
  assert.ok(s.instructions.includes(ENTERPRISE_KEY_STEP), 'instructions');
  assert.match(s.instructions, /Say 'Add SAIHM' to start a new, empty memory\./);
  addNotJoin(s.instructions, 'instructions');
  assert.match(s.join, /If this agent joins a company Enterprise plan: do not join\. Run\n {2}npx -y @saihm\/mcp-server-pro identity-record --create\n/, 'join question');
  assert.match(s.joinDescription, /"Join SAIHM" or "Add SAIHM"/, 'the tool still takes both phrases');
  assert.match(s.joinDescription, /Joining a company Enterprise plan\? Do not join: the plan owner adds the agent ID from identity-record --create\.$/);
  assert.ok(s.joinDescription.length <= 1000, `${s.joinDescription.length}`);
});

test('P61: the temporary-home refusal and the paid-SAIHM_TIER refusal carry the Enterprise branch', async () => {
  const temp = await server(bare({ SAIHM_EPHEMERAL_HOME: '1' }));
  assert.match(temp.join, /Joining a company Enterprise plan\? Do not join: create the key where a home is kept\n {4}\(`npx -y @saihm\/mcp-server-pro identity-record --create`\)/);
  const tier = await server(bare({ SAIHM_TIER: 'ENTERPRISE' }));
  assert.ok(tier.join.includes(ENTERPRISE_KEY_STEP), 'mintTierRefusal');
  assert.match(tier.join, /Leave SAIHM_TIER unset for it\.$/);
});

test('P61: the no-memory error and the setup hint (both self-join settings) carry it; the self-join-off hint names no activation phrase', () => {
  const saved = { ...process.env };
  const restore = (): void => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  };
  const boot = (extra: Record<string, string>): string => {
    for (const k of Object.keys(process.env)) if (k.startsWith('SAIHM_')) delete process.env[k];
    Object.assign(process.env, bare(extra));
    try {
      SaihmProClient.bootFromEnv();
      return '';
    } catch (e) {
      return (e as Error).message;
    } finally {
      restore();
    }
  };
  const none = boot({});
  assert.ok(none.includes(ENTERPRISE_KEY_STEP), 'no-memory error');
  assert.match(none, /New to SAIHM\? Say 'Add SAIHM' to start a new, empty memory\./);
  addNotJoin(none, 'no-memory error');
  const emptyEndpoint = boot({ SAIHM_ENDPOINT_URL: '' });
  assert.ok(emptyEndpoint.includes(ENTERPRISE_KEY_STEP), 'setup hint, self-join on');
  assert.match(emptyEndpoint, /ask me to "Add SAIHM" \(the saihm_join tool\)/);
  const off = boot({ SAIHM_ENDPOINT_URL: '', SAIHM_SELF_JOIN: '0' });
  if (off !== '') {
    assert.doesNotMatch(off, /Add SAIHM|Join SAIHM|saihm_join/, 'self-join off: no activation phrase');
  }
});

test(`P61 + P03: identity-record with no identity names ${VERB}`, async () => {
  const env = bare();
  const r = await pexec(TSX, [SERVER, 'identity-record'], { cwd: ROOT, env, timeout: 60_000 }).then(
    () => '',
    (e: { stderr?: string }) => e.stderr ?? '',
  );
  assert.match(r, /For an agent joining a company Enterprise plan, create its key with\nidentity-record --create, which also prints this record\./);
  rmSync(env.SAIHM_HOME!, { recursive: true, force: true });
});
