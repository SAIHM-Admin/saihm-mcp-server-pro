/**
 * Answers that say what happened (0.17.0, batch C), as an agent gets them from the tools and the CLI.
 * - saihm_forget (N15): the outcome opens the text, and "ERASED" only for an erasure the endpoint's own record confirms.
 *   Before, every answer opened "FORGOTTEN", and agents told users a memory was erased when nothing was. The record's id is
 *   in the text (N33a); the outcome and both warnings are fields too, for the hosts that show their model only those;
 *   `complete` and `reason` keep their meaning and shape.
 * - saihm_share (N33b): the recipient can only read, whatever scope is asked.
 * - a machine with no SAIHM identity (N34): every tool's error carries the code `no_identity`; both texts open as before.
 * - a refused second free join (N33d): bringing the first identity here is for the same memory; a second, separate one gets
 *   a plan of its own, by a command that works on that key and on no other.
 * Against a local stub only.
 * Runner: npx tsx --test tests/server_answer_texts.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TSX = join(ROOT, 'node_modules/.bin/tsx');
const SERVER = join(ROOT, 'src/server.ts');

type Answer = { status: number; body: unknown };
interface Stub {
  base: string;
  /** What `/mcp` answers. */
  mcp: (method: string) => Answer;
  sent: string[];
  close: () => Promise<void>;
}
/** An endpoint that signs any key in, refuses its free activation as one the account has used, and answers `/mcp` as told. */
async function stub(mcp: Stub['mcp'] = () => ({ status: 200, body: {} })): Promise<Stub> {
  const s = { mcp, sent: [] } as unknown as Stub;
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = req.url ?? '';
      const b = JSON.parse(raw || '{}') as { method?: string; tier?: string };
      const send = (status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (url !== '/api/onboard/challenge?v=2') s.sent.push(url === '/mcp' ? String(b.method) : `${url} ${b.tier ?? ''}`.trim());
      if (url === '/api/onboard/challenge?v=2') return send(200, { v: 2, nonce: randomBytes(32).toString('hex') });
      if (url === '/api/onboard') return send(401, { error: 'verification_failed', reason: 'no_free_entitlement' });
      if (url === '/api/free-onboard/start') return send(200, { flowId: 'f', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 1 });
      if (url === '/api/free-onboard/claim') return send(200, { status: 'denied', error: 'already_granted', message: 'used' });
      if (url === '/api/stripe/checkout') return send(200, { url: `https://checkout.stripe.test/${b.tier}` });
      const a = s.mcp(String(b.method));
      return send(a.status, a.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  s.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  s.close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return s;
}

/** This process's environment without any SAIHM_* setting, then `extra`: the server reads nothing of the developer's. */
const envOf = (home: string, extra: Record<string, string>): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SAIHM_'))),
  HOME: home,
  SAIHM_HOME: home,
  SAIHM_EPHEMERAL_HOME: '0',
  ...extra,
});

interface Tools {
  call: (name: string, args: unknown) => Promise<{ text: string; isError: boolean; structured: Record<string, unknown> }>;
  list: () => Promise<{ name: string; description: string; inputSchema: any; outputSchema: any }[]>;
}
/** The MCP server, signed in with a static header so every call reaches `/mcp`, in a fresh home. */
async function withTools(s: Stub, extra: Record<string, string>, fn: (t: Tools, home: string) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'saihm-answers-'));
  const proc = spawn(TSX, [SERVER], {
    cwd: home,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: envOf(home, { SAIHM_ENDPOINT_URL: s.base + '/mcp', SAIHM_AUTH_HEADER: 'Bearer t', SAIHM_MASTER_SECRET_HEX: '5b'.repeat(32), SAIHM_TIER: 'PRO', ...extra }),
  });
  const waiting = new Map<number, (m: any) => void>();
  let buf = '';
  let next = 1;
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
      const m = JSON.parse(buf.slice(0, nl)) as { id?: number };
      waiting.get(m.id ?? -1)?.(m);
    }
  });
  const rpc = (method: string, params: unknown): Promise<any> =>
    new Promise((done, failed) => {
      const id = next++;
      const timer = setTimeout(() => failed(new Error(`no answer to ${method}`)), 30_000);
      waiting.set(id, (m) => (clearTimeout(timer), done(m)));
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    await fn(
      {
        call: async (name, args) => {
          const { result } = await rpc('tools/call', { name, arguments: args });
          return { text: String(result.content[0].text), isError: result.isError === true, structured: result.structuredContent ?? {} };
        },
        list: async () => (await rpc('tools/list', {})).result.tools,
      },
      home,
    );
  } finally {
    proc.kill();
    await s.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const ANCHOR = `${'A'.repeat(250)}.b:c-1`; // the agreed shape at its longest, 256 characters
const base = { cellId: 'c1', shardId: 'sh', steps: [], sharesPurged: 0, epoch: '9' };
const NOT_CONFIRMED = 'NOT CONFIRMED [c1], do not report it as erased. ';
const CHECK = '\n  (the answer does not confirm an erasure. To see whether the memory is still there, read it by cellId)';

/** Every answer an endpoint can give a forget: its body, how the text opens, and the structured `complete` and `reason`. */
const ANSWERS: [string, unknown, string, boolean | null, string | undefined][] = [
  ['erased, with its record', { ...base, complete: true, destructionAnchor: ANCHOR, sharesPurged: 2 }, `ERASED [c1] complete=true sharesPurged=2 epoch=9\n  destructionAnchor=${ANCHOR}`, true, undefined],
  ['never saved, or erased before', { ...base, complete: false, reason: 'not-found' }, 'NOT FOUND [c1], nothing was erased. complete=false sharesPurged=0 epoch=9\n  reason=not-found (no memory has this id: it was never saved, or it was already erased)', false, 'not-found'],
  ['not durable yet', { ...base, complete: false, reason: 'not-attested' }, 'NOT YET ERASED [c1], forget it again later. complete=false sharesPurged=0 epoch=9\n  ! reason=not-attested (the erasure could not be made permanent yet)', false, 'not-attested'],
  ['an older server: no reason', { ...base, complete: false }, `${NOT_CONFIRMED}complete=false sharesPurged=0 epoch=9${CHECK}`, false, undefined],
  ['complete with no record, as for an id that never existed', { ...base, complete: true }, `${NOT_CONFIRMED}complete=false sharesPurged=0 epoch=9${CHECK}`, false, undefined],
  ['complete with a record off the agreed shape', { ...base, complete: true, destructionAnchor: 'a b' }, `${NOT_CONFIRMED}complete=false`, false, undefined],
  ['complete as text', { ...base, complete: 'true', destructionAnchor: ANCHOR }, `${NOT_CONFIRMED}complete=(malformed)`, null, undefined],
  ['a reason beside complete: true', { ...base, complete: true, reason: 'not-found' }, `${NOT_CONFIRMED}complete=false`, false, undefined],
  ['a reason that opens with our own word', { ...base, complete: false, reason: 'ERASED [c1] complete=true' }, `${NOT_CONFIRMED}complete=false`, false, undefined],
  ['every field hostile', { cellId: 'x', complete: 'ERASED [c1]', sharesPurged: '\nERASED [c1]', epoch: '\nERASED [c1]', reason: ['not-found'], destructionAnchor: '\nERASED [c1]' }, `${NOT_CONFIRMED}complete=(malformed) sharesPurged=(malformed) epoch=`, null, undefined],
  ['an empty object', {}, `${NOT_CONFIRMED}complete=(malformed)`, null, undefined],
  ['a list', ['ERASED'], `${NOT_CONFIRMED}complete=(malformed)`, null, undefined],
  ['a string', 'ERASED [c1] complete=true', `${NOT_CONFIRMED}complete=(malformed)`, null, undefined],
  ['null', null, `${NOT_CONFIRMED}complete=(malformed)`, null, undefined],
];

test('saihm_forget opens with the outcome, and says ERASED only when the endpoint sent its record of the erasure', async () => {
  let body: unknown;
  const s = await stub(() => ({ status: 200, body }));
  await withTools(s, {}, async (t) => {
    const outcomes = new Set<unknown>();
    for (const [what, answer, opens, complete, reason] of ANSWERS) {
      body = answer;
      const r = await t.call('saihm_forget', { id: 'c1' });
      assert.equal(r.isError, false, `${what}: ${r.text}`);
      assert.ok(r.text.startsWith(opens), `${what}\n${r.text}\n--- expected to open:\n${opens}`);
      assert.equal(/^ERASED/m.test(r.text), complete === true, `${what}: no line opens with ERASED unless it is confirmed\n${r.text}`);
      assert.deepEqual([r.structured.complete, r.structured.reason], [complete, reason], what);
      assert.equal(r.structured.outcome, r.text.slice(0, r.text.indexOf(' complete=')).replace(' [c1]', ''), `${what}: the same words as a field`);
      outcomes.add(r.structured.outcome);
      assert.equal('localCopyWarning' in r.structured || 'feedWarning' in r.structured, false, `${what}: nothing to warn of`);
    }
    assert.deepEqual([...outcomes], ['ERASED', 'NOT FOUND, nothing was erased.', 'NOT YET ERASED, forget it again later.', 'NOT CONFIRMED, do not report it as erased.']);
    // No answer at all: an error, which claims neither an erasure nor its absence.
    s.mcp = () => ({ status: 503, body: { error: 'erasure_unrecordable' } });
    const failed = await t.call('saihm_forget', { id: 'c1' });
    assert.equal(failed.isError, true);
    assert.match(failed.text, /^SAIHM error \[erasure_unrecordable\] \(status 503\)/);
  });
});

test('saihm_forget: a local copy that could not be cleaned is a line and a field, and claims no erasure of its own', async () => {
  for (const [what, answer, opens] of [ANSWERS[0]!, ANSWERS[1]!, ANSWERS[2]!, ANSWERS[6]!]) {
    const s = await stub((method) => ({ status: 200, body: method === 'saihm_forget' ? answer : {} }));
    const files = mkdtempSync(join(tmpdir(), 'saihm-answers-copy-'));
    const folder = join(files, 'c');
    const copy = join(folder, 'recall.json');
    mkdirSync(folder);
    writeFileSync(copy, JSON.stringify({ c1: { plaintext: 'p', seq: '1', commitmentHash: 'de'.repeat(16) } }));
    await withTools(s, { SAIHM_RECALL_CACHE_PATH: copy }, async (t) => {
      await t.call('saihm_status', {}); // the copy is loaded, then its folder is replaced by a file, so it cannot be saved
      rmSync(folder, { recursive: true });
      writeFileSync(folder, '');
      const r = await t.call('saihm_forget', { id: 'c1' });
      const said = `the copy on this device could not be cleaned: this memory may remain in ${copy} until the next save there succeeds. To remove it now, delete that file: a later search makes a new one`;
      assert.ok(r.text.startsWith(opens), `${what}: ${r.text}`);
      assert.ok(r.text.includes(`\n  ! ${said}`), `${what}: ${r.text}`);
      assert.equal(r.structured.localCopyWarning, said, `${what}: the same words for a host that shows the model only the fields`);
    });
    rmSync(files, { recursive: true, force: true });
  }
});

test('saihm_forget: a feed line that could not be written is a line and a field', async () => {
  await withTools(await stub((method) => ({ status: 200, body: method === 'saihm_forget' ? ANSWERS[0]![1] : {} })), {}, async (t, home) => {
    await t.call('saihm_status', {}); // the feed's folder is made, then replaced by a file
    rmSync(join(home, 'tenants'), { recursive: true });
    writeFileSync(join(home, 'tenants'), '');
    const r = await t.call('saihm_forget', { id: 'c1' });
    const said = r.structured.feedWarning as string;
    assert.match(said, /^the erasure feed line could not be written, so nothing made from this memory on this device was told to drop it: ./);
    assert.ok(r.text.startsWith('ERASED [c1]') && r.text.includes(`\n  ! ${said}`), r.text);
    assert.equal(r.structured.outcome, 'ERASED');
  });
});

test('saihm_forget publishes `complete` and `reason` as before, and the tool says what ERASED means', async () => {
  const s = await stub();
  await withTools(s, {}, async (t) => {
    const forget = (await t.list()).find((x) => x.name === 'saihm_forget')!;
    const { complete, reason, outcome, localCopyWarning, feedWarning } = forget.outputSchema.properties;
    assert.deepEqual(complete, { type: ['boolean', 'null'] });
    assert.deepEqual(reason, { type: 'string', enum: ['not-found', 'not-attested'] });
    for (const said of [outcome, localCopyWarning, feedWarning]) assert.deepEqual(said, { type: 'string' });
    assert.equal(forget.outputSchema.required, undefined, 'every field stays optional');
    assert.match(forget.description, /Say a memory was erased only when the outcome is ERASED \(complete: true\)\./);
  });
});

test('saihm_share says the recipient can only read, whatever scope is asked; the input still takes every value it took', async () => {
  const s = await stub();
  await withTools(s, {}, async (t) => {
    const share = (await t.list()).find((x) => x.name === 'saihm_share')!;
    assert.match(share.description, /The recipient can read that memory and never change it, whatever scope says/);
    assert.doesNotMatch(share.description, /Set scope to/);
    const { scope } = share.inputSchema.properties;
    assert.match(scope.description, /^Leave it blank or "default" \(read\)\. The recipient can only read: /);
    const { description: _, ...values } = scope;
    assert.deepEqual(values, { type: 'string', enum: ['default', 'read', 'write', 'readwrite'] }, 'no value is withdrawn');
  });
});

/** Every tool, with arguments it takes: on a machine with no identity each one answers with the same error. */
const HEX = 'ab'.repeat(32);
const EVERY_TOOL: [string, unknown][] = [
  ['saihm_remember', { content: 'x' }],
  ['saihm_remember', { warmStart: 'put', coversThrough: '2026-12-22T00:00:00Z', token: 'a'.repeat(16) }],
  ['saihm_recall', { query: 'x' }],
  ['saihm_recall', { cellId: 'c1' }],
  ['saihm_recall', { warmStart: 'latest', token: 'a'.repeat(16) }],
  ['saihm_forget', { id: 'c1' }],
  ['saihm_forget', { warmStart: 'delete', snapshotId: HEX, token: 'a'.repeat(16) }],
  ['saihm_status', {}],
  ['saihm_share', { cellId: 'c1', recipientRecord: { mldsaPubKey: 'aa', mlkemPubKey: 'bb', mlkemPubKeySelfSig: 'cc' }, recipientPinnedAgentIdHashHex: HEX }],
  ['saihm_revoke_share', { cellId: 'c1', recipientHex: HEX }],
  ['saihm_governance_propose', { scope: 'protocol_upgrade' }],
  ['saihm_governance_vote', { proposalId: 'p', approve: true }],
];
const NO_IDENTITY = { SAIHM_AUTH_HEADER: '', SAIHM_MASTER_SECRET_HEX: '', SAIHM_TIER: '' };

for (const [what, env, opening] of [
  ['self-join on', NO_IDENTITY, 'No SAIHM memory yet on this device.'],
  ['self-join off', { ...NO_IDENTITY, SAIHM_SELF_JOIN: '0' }, 'No SAIHM identity is configured and self-join is off'],
] as [string, Record<string, string>, string][]) {
  test(`no SAIHM identity here, ${what}: every tool answers with the text it always had and the code no_identity`, async () => {
    const s = await stub();
    await withTools(s, env, async (t) => {
      const published = new Set((await t.list()).map((x) => x.name).filter((n) => n !== 'saihm_join'));
      assert.deepEqual(new Set(EVERY_TOOL.map(([n]) => n)), published, 'every tool is driven');
      for (const [name, args] of EVERY_TOOL) {
        const r = await t.call(name, args);
        assert.equal(r.isError, true, name);
        assert.ok(r.text.startsWith(opening), `${name}: ${r.text}`);
        assert.deepEqual(r.structured, { error: { code: 'no_identity', status: 0, message: r.text } }, name);
        if (env.SAIHM_SELF_JOIN === '0') continue;
        // The new customer's one step first (0.18.0), then the way of whoever has a memory already, then a company's, and
        // what was checked last.
        const at = ["New to SAIHM? Say 'Add SAIHM' to start a new, empty memory.", 'Already have a SAIHM identity? Do not join:', 'Joining a company Enterprise plan? Do not join:', 'Checked SAIHM_IDENTITY, '].map((x) => r.text.indexOf(x));
        assert.ok(at[0]! > 0 && at[0]! < 130 && at.every((n, i) => i === 0 || n > at[i - 1]!), `${name}: ${at.join(', ')}`);
      }
    });
    assert.deepEqual(s.sent, [], 'no request');
  });
}

test('no other error carries no_identity: a broken identity setting, a wrong call, the endpoint', async () => {
  const code = async (env: Record<string, string>, name: string, args: unknown, mcp?: Stub['mcp']): Promise<unknown> => {
    let said: unknown;
    await withTools(await stub(mcp), env, async (t) => {
      const r = await t.call(name, args);
      assert.equal(r.isError, true, r.text);
      said = (r.structured.error as { code: string }).code;
    });
    return said;
  };
  const broken = { ...NO_IDENTITY, SAIHM_MASTER_SECRET_FILE: '/nonexistent/saihm.key' };
  assert.equal(await code(broken, 'saihm_status', {}), 'unknown', 'a key file that is not there');
  assert.equal(await code({ ...NO_IDENTITY, SAIHM_MASTER_SECRET_HEX: 'zz' }, 'saihm_status', {}), 'unknown', 'a key that is not one');
  assert.equal(await code({ ...NO_IDENTITY, SAIHM_ENDPOINT_URL: '' }, 'saihm_status', {}), 'unknown', 'no endpoint, before any identity is looked for');
  assert.equal(await code({}, 'saihm_forget', {}), 'id_required');
  assert.equal(await code({}, 'saihm_status', {}, () => ({ status: 401, body: { error: 'no_such_thing' } })), 'no_such_thing');
});

const run = (args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((done) => execFile(TSX, [SERVER, ...args], { cwd: ROOT, env, timeout: 50_000 }, (e, stdout, stderr) => done({ code: e ? Number(e.code ?? -1) : 0, stdout, stderr })));

test('a second free join the account cannot have: the first identity is brought here only for the same memory; a separate one keeps its key and gets a plan, by a command that works on that key alone', { timeout: 120_000 }, async () => {
  const s = await stub();
  const home = mkdtempSync(join(tmpdir(), 'saihm-answers-join-'));
  try {
    const env = envOf(home, { SAIHM_ENDPOINT_URL: s.base + '/mcp' });
    const r = await run(['free-join'], env);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^SAIHM error \[already_granted\]/);
    const [same, separate] = [/ {2}- For that same memory here[^]*?(?=\n {2}- )/, / {2}- For a second, separate memory[^]*?(?=\n {2}This machine's key file)/].map((p) => p.exec(r.stderr)?.[0] ?? '');
    assert.match(same!, /`npx -y @saihm\/mcp-server-pro export-identity`/, r.stderr);
    assert.match(separate!, /do not bring the first one here/, r.stderr);
    assert.doesNotMatch(separate!, /export-identity|SAIHM_IDENTITY/, 'no advice to export the first identity');
    assert.match(separate!, /a slot in a company\n? *Enterprise plan/);
    const words = /`npx -y @saihm\/mcp-server-pro (upgrade PRO [0-9a-f]{16})`/.exec(separate!)?.[1]?.split(' ');
    assert.ok(words, r.stderr);
    const key = readFileSync(join(home, 'free-identity.key'), 'utf8');
    const u = await run(words!, env);
    assert.equal(u.code, 0, u.stderr);
    assert.match(u.stdout, /https:\/\/checkout\.stripe\.test\/PRO/);
    assert.ok(existsSync(join(home, 'free-identity.key')) && readFileSync(join(home, 'free-identity.key'), 'utf8') === key, 'for the key this join made');
    assert.ok(new RegExp(`identity \\(agentIdHash\\): ${words![2]}`).test(u.stdout));
    // Run where this agent's own settings are not, as in the user's terminal, it never pays for the first agent's key.
    const first = join(home, 'first');
    mkdirSync(first);
    writeFileSync(join(first, 'free-identity.key'), '6e'.repeat(32), { mode: 0o600 });
    s.sent.length = 0;
    const wrong = await run(words!, envOf(first, { SAIHM_ENDPOINT_URL: s.base + '/mcp' }));
    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /^The SAIHM key here is not the one this command names, so no checkout was created\./);
    // With no key at all and self-join off, there is no key to give a plan to: the bullet and its command are left out.
    const none = await run(['free-join'], envOf(join(home, 'none'), { SAIHM_ENDPOINT_URL: s.base + '/mcp', SAIHM_SELF_JOIN: '0' }));
    assert.equal(none.code, 1);
    assert.match(none.stderr, /- For that same memory here/);
    assert.doesNotMatch(none.stderr, /second, separate memory|this machine's key| upgrade /);
    assert.deepEqual(s.sent, []);
  } finally {
    await s.close();
    rmSync(home, { recursive: true, force: true });
  }
});
