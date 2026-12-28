/**
 * saihm_forget asks the person at the AI app before it erases (0.18.0), through real server processes: a host that can show
 * a form gets one, with the memory in it, and only the typed word erases. What these tests hold: who is asked and who is not;
 * every kind of answer, one that never comes and one that comes too late; one memory, twenty, and more; a memory that is not
 * there, cannot be read, or changes while the person is asked; two questions at once; the setting; and what the answer says
 * of each memory, in both channels. The texts themselves are tests/erase_form.test.ts.
 * The stand-in has the hosted service's rules that matter here, on 127.0.0.1.
 * Runner: npx tsx --test tests/server_erase_form.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { SaihmProClient } from '../src/client.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '../src/server.ts');
const TSX = resolve(HERE, '../node_modules/.bin/tsx');
const MASTER = '7e'.repeat(32);
const root = mkdtempSync(join(tmpdir(), 'saihm-erase-form-'));
process.env.SAIHM_ERASURE_FEED_DIR = join(root, 'feed');
after(() => rmSync(root, { recursive: true, force: true }));
const newHome = (): string => mkdtempSync(join(root, 'home-'));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Longer than any app takes to answer by itself: from here on it is a person's answer. */
const PERSON_MS = 1_100;

// ── the service ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface Wire {
  cellId: string;
  seq: string;
  publicMeta: { commitmentHash: string; createdAt: string };
}
interface Service {
  url: string;
  store: Map<string, Wire>;
  /** Each request in order: `save:<id>`, `list`, `read:<id>`, `search`, `erase:<id>`, `status`. */
  log: string[];
  count: (kind: string) => number;
  /** Numbers of agents, for a service that says how many each memory is shared with; and what its status counts in all. */
  sharesOf?: Record<string, number>;
  shares: number;
  /** Replaces the answer to a read by id, or to an erase; `'cut'` closes the connection. */
  onRead?: ((id: string) => { status: number; body: unknown } | 'cut' | undefined) | undefined;
  onErase?: ((id: string) => { status: number; body: unknown } | 'cut' | undefined) | undefined;
  /** The version each erase was signed for, in order; undefined for one that names none. */
  signedFor: (string | undefined)[];
  /** Replaces the answer to a status. */
  onStatus?: (() => { status: number; body: unknown }) | undefined;
  /** Awaited before a list or a read by id is answered. */
  slow?: (() => Promise<void>) | undefined;
  /** Awaited once a memory is erased, before the answer goes out. */
  erased?: ((id: string) => Promise<void> | void) | undefined;
  close: () => Promise<void>;
}

async function startService(): Promise<Service> {
  const store = new Map<string, Wire>();
  const last = new Map<string, bigint>();
  const log: string[] = [];
  const s = {} as Service;
  const handle = (method: string, p: Record<string, any>): { status: number; body: unknown } | 'cut' => {
    if (method === 'saihm_remember') {
      const wire = p.wire as Wire;
      if (BigInt(wire.seq) <= (last.get(wire.cellId) ?? 0n)) return { status: 409, body: { error: 'BLIND_STALE_SEQ' } };
      last.set(wire.cellId, BigInt(wire.seq));
      store.set(wire.cellId, wire);
      log.push(`save:${wire.cellId}`);
      return { status: 200, body: { cellId: wire.cellId, shardId: 's', seq: wire.seq, commitmentHash: wire.publicMeta.commitmentHash } };
    }
    if (method === 'saihm_forget') {
      log.push(`erase:${p.id}`);
      s.signedFor.push(p.seq);
      const other = s.onErase?.(p.id);
      if (other !== undefined) return other;
      // An erase for one version finds that version, by the mark that outlives the memory, or nothing is erased.
      const mark = String(last.get(p.id) ?? 0n);
      if (p.seq !== undefined && p.seq !== mark) return { status: 409, body: { error: 'erase_version_differs', version: mark } };
      const there = store.delete(p.id);
      const receipt = there ? { complete: true, destructionAnchor: `anchor:${p.id}`, at: '2026-12-24T09:00:00.000Z' } : { complete: false, reason: 'not-found' };
      return { status: 200, body: { cellId: p.id, shardId: 's', sharesPurged: s.sharesOf?.[p.id] ?? 0, steps: [], epoch: '497000', ...receipt } };
    }
    if (method === 'saihm_status') {
      log.push('status');
      if (s.onStatus !== undefined) return s.onStatus();
      // As the hosted service: 1 to 20 ids of at most 64 characters each, or it says nothing of any.
      const fits = p.sharesOf?.length >= 1 && p.sharesOf.length <= 20 && p.sharesOf.every((id: string) => id.length <= 64);
      const said = s.sharesOf === undefined || !fits ? {} : { sharesOf: Object.fromEntries((p.sharesOf as string[]).map((id) => [id, s.sharesOf![id] ?? 0])) };
      return { status: 200, body: { tier: 'PRO', activeShardCount: store.size, activeSharingContracts: s.shares, bfsi: 1, snapshotEpoch: '497000', custody: 'non-custodial', ...said } };
    }
    const ids = [...store.keys()].sort();
    if (p.listOnly === true) {
      log.push('list');
      const cells = ids.filter((id) => p.after === undefined || id > p.after).map((id) => ({ cellId: id, seq: store.get(id)!.seq, commitment: store.get(id)!.publicMeta.commitmentHash }));
      return { status: 200, body: { mode: 'list', cells, next: null, asOf: new Date().toISOString() } };
    }
    const row = (id: string): unknown => ({ cellId: id, found: true, wire: store.get(id) });
    if (typeof p.cellId === 'string') {
      log.push(`read:${p.cellId}`);
      return s.onRead?.(p.cellId) ?? { status: 200, body: store.has(p.cellId) ? row(p.cellId) : { found: false } };
    }
    log.push('search');
    const known = new Set((p.knownCellIds ?? []) as string[]);
    return { status: 200, body: { mode: 'delta', added: ids.filter((id) => !known.has(id)).map(row), liveCellIds: ids } };
  };
  const server: Server = createServer((req, res) => {
    void (async () => {
      let body = '';
      for await (const c of req) body += c;
      const { method, params = {} } = JSON.parse(body) as { method: string; params?: Record<string, any> };
      if (method === 'saihm_recall') await s.slow?.();
      const a = handle(method, params);
      if (method === 'saihm_forget') await s.erased?.(params.id);
      if (a === 'cut') return void req.socket.destroy();
      res.writeHead(a.status, { 'content-type': 'application/json' }).end(JSON.stringify(a.body));
    })();
  });
  server.keepAliveTimeout = 600_000; // a test may pause for longer than the 5 seconds a connection is kept by default
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return Object.assign(s, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    store,
    log,
    signedFor: [],
    shares: 0,
    count: (kind: string) => log.filter((l) => l === kind || l.startsWith(`${kind}:`)).length,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  });
}

/** Another device of the same person: it saves, and shares nothing with the server under test. */
const otherDevice = (s: Service): SaihmProClient =>
  new SaihmProClient(s.url, 'Bearer test', Uint8Array.from(Buffer.from(MASTER, 'hex')), { tier: 'PRO' });

// ── the AI app ──────────────────────────────────────────────────────────────────────────────────────────────────────

interface Result {
  text: string;
  isError: boolean;
  structured: Record<string, any>;
}
interface Form {
  id: number;
  message: string;
  title: string;
  schema: unknown;
  /** The memories it names, as the form quotes them. */
  quotes: string[];
  /** Its list of memories, where it has one. */
  list?: { items: { anyOf: { const: string; title: string }[] }; default: string[] };
}
type Reply = { action: string; content?: unknown } | { error: { code: number; message: string } };
interface Host {
  proc: ChildProcess;
  forms: Form[];
  /** The questions the server withdrew, by request id. */
  withdrawn: number[];
  /** What to do with each form; nothing until it is set. */
  onForm: (f: Form) => void;
  answer: (f: Form, r: Reply) => void;
  call: (name: string, args?: unknown) => Promise<Result>;
  /** Send a call without waiting: its request id, and its answer if one comes. */
  send: (name: string, args: unknown) => { id: number; answer: Promise<Result> };
  notify: (method: string, params: unknown) => void;
  tools: { name: string; description: string; inputSchema: any; outputSchema?: any }[];
  exited: Promise<number | null>;
  stop: () => Promise<void>;
}

const FORMS = { elicitation: { form: {}, url: {} } };
const ERASE: Reply = { action: 'accept', content: { erase: 'ERASE' } };
/** Timers of 10 seconds and more run 25 times as fast: the 50 seconds an answer is waited for take two. */
const FAST = `--import=data:text/javascript,${encodeURIComponent('const t=globalThis.setTimeout;globalThis.setTimeout=(f,ms,...a)=>t(f,ms>=10000?ms/25:ms,...a);')}`;
/** The server's own clock runs 20 times as fast; its timers do not. */
const FAST_CLOCK = `--import=data:text/javascript,${encodeURIComponent('const n=performance.now.bind(performance);performance.now=()=>n()*20;')}`;

async function startHost(s: Service, { app = 'erase-test', confirm = '1' as string | null, capabilities = FORMS as object, home = newHome(), env: extra = {} as Record<string, string> } = {}, started: (p: ChildProcess) => void = () => undefined): Promise<Host> {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('SAIHM_')) env[k] = v;
  const proc = spawn(TSX, [SERVER], {
    env: {
      ...env,
      SAIHM_ENDPOINT_URL: s.url,
      SAIHM_AUTH_HEADER: 'Bearer test',
      SAIHM_MASTER_SECRET_HEX: MASTER,
      SAIHM_TIER: 'PRO',
      SAIHM_HOME: home,
      SAIHM_SELF_JOIN: '0',
      SAIHM_RECALL_CACHE_PATH: join(home, 'copy.json'),
      ...(confirm === null ? {} : { SAIHM_ERASE_CONFIRM: confirm }),
      ...extra,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: home,
  });
  started(proc);
  let buf = '';
  let stderr = '';
  let next = 1;
  const waiting = new Map<number, (m: any) => void>();
  const host = { proc, forms: [], withdrawn: [], onForm: () => undefined } as unknown as Host;
  const write = (m: object): void => void proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  proc.stderr!.on('data', (d) => (stderr += d));
  proc.stdout!.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim() === '') continue;
      const m = JSON.parse(line) as any;
      if (m.method === 'elicitation/create') {
        const field = m.params.requestedSchema.properties;
        const list = field.memories;
        assert.deepEqual(Object.keys(field), list === undefined ? ['erase'] : ['erase', 'memories'], 'one field, or the list below it');
        const f: Form = { id: m.id, message: m.params.message, title: field.erase.title, schema: m.params.requestedSchema, quotes: [...m.params.message.matchAll(/^(?:.*: )?"(.*)"$/gm)].map((q: RegExpMatchArray) => q[1]!), ...(list === undefined ? {} : { list }) };
        host.forms.push(f);
        host.onForm(f);
      } else if (m.method === 'notifications/cancelled') host.withdrawn.push(m.params.requestId);
      else if (m.id !== undefined) waiting.get(m.id)?.(m);
    }
  });
  const rpc = (method: string, params: unknown): { id: number; answer: Promise<any> } => {
    const id = next++;
    const answer = new Promise<any>((res, rej) => {
      const t = setTimeout(() => rej(new Error(`no answer to ${method}; stderr: ${stderr}`)), 60_000);
      t.unref();
      waiting.set(id, (m) => {
        clearTimeout(t);
        res(m);
      });
    });
    answer.catch(() => undefined);
    write({ id, method, params });
    return { id, answer };
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities, clientInfo: { name: app, version: '0' } }).answer;
  // Some apps list the tools before they say that they are ready.
  const early = (await rpc('tools/list', {}).answer).result.tools as Host['tools'];
  write({ method: 'notifications/initialized' });
  const tools = (await rpc('tools/list', {}).answer).result.tools as Host['tools'];
  assert.deepEqual(tools, early, 'the tools say the same once the app has said that it is ready');
  const schemas = new Map(tools.filter((t) => t.outputSchema).map((t) => [t.name, new AjvJsonSchemaValidator().getValidator(t.outputSchema)]));
  const send = (name: string, args: unknown): { id: number; answer: Promise<Result> } => {
    const { id, answer } = rpc('tools/call', { name, arguments: args });
    const result = answer.then((m) => {
      assert.ok(m.result, JSON.stringify(m));
      const structured = m.result.structuredContent;
      if (structured !== undefined) {
        const v = schemas.get(name)!(structured);
        assert.ok(v.valid, `${name}: the result does not match its published schema: ${v.errorMessage}\n${JSON.stringify(structured)}`);
      }
      return { text: m.result.content[0].text, isError: m.result.isError === true, structured: structured ?? {} };
    });
    result.catch(() => undefined);
    return { id, answer: result };
  };
  return Object.assign(host, {
    tools,
    send,
    call: (name: string, args: unknown = {}) => send(name, args).answer,
    notify: (method: string, params: unknown) => write({ method, params }),
    answer: (f: Form, r: Reply) => write({ id: f.id, ...('error' in r ? r : { result: r }) }),
    exited: new Promise<number | null>((r) => proc.on('exit', (code) => r(code))),
    stop: () => ended(proc),
  });
}

/** Stop a server, and wait until it has ended. */
const ended = (proc: ChildProcess): Promise<void> =>
  new Promise((r) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return r();
    proc.on('exit', () => r());
    proc.kill();
  });

/** A service, and the hosts a test starts on it; all of them end with the test, one that is still starting when it fails, too. */
async function rig(fn: (s: Service, start: (o?: Parameters<typeof startHost>[1]) => Promise<Host>) => Promise<void>): Promise<void> {
  const s = await startService();
  const servers: ChildProcess[] = [];
  let over = false;
  try {
    await fn(s, (o) => startHost(s, o, (p) => (over ? void p.kill() : void servers.push(p))));
  } finally {
    over = true;
    await Promise.all(servers.map(ended));
    await s.close();
  }
}
/** Answer every form with `r`, at once or as a person would. */
const answering = (h: Host, r: Reply, afterMs = 0): void => {
  h.onForm = (f) => void setTimeout(() => h.answer(f, r), afterMs);
};
const save = async (h: Host, content: string): Promise<string> => (await h.call('saihm_remember', { content })).structured.cellId as string;
const until = async (what: string, ready: () => boolean): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (ready()) return;
    await sleep(25);
  }
  assert.fail(`waited 10 seconds for ${what}`);
};
const TODAY = new Date().toLocaleDateString('en-US', { dateStyle: 'long' });
const SHORT_TODAY = new Date().toLocaleDateString('en-US', { dateStyle: 'medium' });
/** What an erase answers without a question, as in every version since 0.17.0. */
const erasedText = (id: string): string => `ERASED [${id}] complete=true sharesPurged=0 epoch=497000\n  destructionAnchor=anchor:${id}`;

// ── who is asked ────────────────────────────────────────────────────────────────────────────────────────────────────

test('one memory: the person sees which one, and nothing is erased before they type the word', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const keep = await save(h, 'Lunch is at noon');
    const id = await save(h, 'Acme contract: renewal terms\nand much more');
    s.sharesOf = { [id]: 2 };
    s.shares = 2;
    const { answer } = h.send('saihm_forget', { id });
    await until('the form', () => h.forms.length === 1);
    const [form] = h.forms;
    assert.equal(
      form!.message,
      `Erase this SAIHM memory for good?\n"Acme contract: renewal terms…"\nSaved ${TODAY}, shared with 2 agents.\nTo erase it, type the word ERASE. To keep it, leave the field empty.`,
    );
    assert.equal(form!.title, 'Type ERASE, or leave empty to keep it');
    assert.equal(s.count('erase'), 0, 'nothing is sent before the answer');
    h.answer(form!, ERASE);
    const r = await answer;
    assert.deepEqual([r.isError, r.structured.outcome, r.structured.complete, r.structured.destructionAnchor], [false, 'ERASED', true, `anchor:${id}`]);
    assert.equal(r.text, erasedText(id).replace('sharesPurged=0', 'sharesPurged=2'));
    assert.deepEqual([...s.store.keys()], [keep]);
    // Said to the agent, so that the person is told beforehand.
    assert.match(h.tools.find((t) => t.name === 'saihm_forget')!.description, / SAIHM asks your user first: they type the word ERASE\. Tell them beforehand, in their language, which memory goes and that this question comes\. With more than three, list every one to them: some apps show only part of the question\. KEPT means that nothing was erased\. Say /);
  });
});

test('an app that shows no forms erases as before, and so does a set-up without the setting, with a blank one or with 0; the status says which', async () => {
  await rig(async (s, start) => {
    const cases: Array<[string, Parameters<typeof start>[0], string]> = [
      ['no forms', { capabilities: {} }, 'on, but this app cannot show it'],
      ['forms by link only', { capabilities: { elicitation: { url: {} } } }, 'on, but this app cannot show it'],
      ...[null, '', ' ', '0'].map((confirm): [string, Parameters<typeof start>[0], string] => [`the setting ${JSON.stringify(confirm)}`, { confirm }, 'off']),
    ];
    for (const [what, o, said] of cases) {
      const h = await start(o);
      const id = await save(h, 'Lunch is at noon');
      const [reads, before] = [s.count('read') + s.count('list') + s.count('status'), s.count('erase')];
      const r = await h.call('saihm_forget', { id });
      assert.deepEqual([r.isError, r.text], [false, erasedText(id)], what);
      assert.deepEqual([h.forms.length, s.count('erase') - before, s.count('read') + s.count('list') + s.count('status') - reads], [0, 1, 0], `${what}: nothing is looked up for a question nobody is asked`);
      const status = await h.call('saihm_status');
      assert.equal(status.structured.eraseQuestion, false, `${what}: no question comes`);
      const words = h.tools.find((t) => t.name === 'saihm_forget')!.description;
      const none = ' This AI app cannot show the question SAIHM asks before an erase, so it erases at once: tell your user which memory goes, and have their yes before the call. ';
      assert.deepEqual([words.includes(none), /question|KEPT|word ERASE/.test(words.replace(none, ''))], [said !== 'off', false], words);
      assert.ok(status.text.split('\n').includes(`  erase-question=${said}`), status.text);
    }
    assert.equal(s.store.size, 0);
  });
});

test('every other value of the setting asks, and so does an app that names forms the short way', async () => {
  await rig(async (s, start) => {
    const cases: Array<[string, Parameters<typeof start>[0]]> = [
      ...['1', 'false', 'off', '${SAIHM_ERASE_CONFIRM}'].map((confirm): [string, Parameters<typeof start>[0]] => [`the setting ${confirm}`, { confirm }]),
      ['elicitation: {}', { capabilities: { elicitation: {} } }],
    ];
    await Promise.all(
      cases.map(async ([what, o]) => {
        const h = await start(o);
        const id = await save(h, 'Lunch is at noon');
        answering(h, { action: 'cancel' });
        const r = await h.call('saihm_forget', { id });
        assert.deepEqual([h.forms.length, r.isError, s.store.has(id)], [1, true, true], what);
        const status = await h.call('saihm_status');
        assert.deepEqual([status.structured.eraseQuestion, status.text.split('\n').includes('  erase-question=on')], [true, true], what);
      }),
    );
  });
});

// ── the answers ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('only the typed word erases; whatever else a person answers keeps the memory, and says so as an error', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const typed = (erase: unknown): Reply => ({ action: 'accept', content: { erase } });
    const cases: Array<[string, Reply, string?]> = [
      ['erase', typed('erase')],
      ['ERASE with spaces', typed('  ERASE ')],
      ['yes', typed('yes'), 'the word your user typed was not ERASE. Ask them before you try again.'],
      ['empty', typed(''), 'your user did not confirm. Do not ask again unless they bring it up.'],
      ['no field', { action: 'accept', content: {} }, 'your user did not confirm. Do not ask again unless they bring it up.'],
      ['cancel', { action: 'cancel' }, 'your user did not confirm. Do not ask again unless they bring it up.'],
      ['decline', { action: 'decline' }, 'your user did not confirm. Do not ask again unless they bring it up.'],
    ];
    const ids: string[] = [];
    for (const [what] of cases) ids.push(await save(h, `a memory for ${what}`));
    // All at once, each answered on its own, the last first: no answer reaches another's question.
    h.onForm = (f) => {
      const i = cases.findIndex(([what]) => f.quotes[0] === `a memory for ${what}`);
      setTimeout(() => h.answer(f, cases[i]![1]), PERSON_MS + 40 * (cases.length - i));
    };
    const answers = await Promise.all(ids.map((id) => h.call('saihm_forget', { id })));
    cases.forEach(([what, , words], i) => {
      const [r, id] = [answers[i]!, ids[i]!];
      assert.equal(s.store.has(id), words !== undefined, what);
      if (words === undefined) return assert.deepEqual([r.isError, r.text], [false, erasedText(id)], what);
      const message = `KEPT [${id}], nothing was erased: ${words}`;
      assert.deepEqual([r.isError, r.text], [true, message], what);
      assert.deepEqual(r.structured, { outcome: 'KEPT, nothing was erased.', complete: false, error: { code: 'erase_kept', status: 0, message } }, what);
    });
    assert.equal(s.count('erase'), 2);
    const status = await h.call('saihm_status');
    assert.equal(status.structured.erasesUnanswered, 0, "a person's no is an answer");
    assert.doesNotMatch(status.text, /erases-unanswered/);
  });
});

test('an app that answers by itself: kept, with the setting for whoever runs the job, and counted in the status', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const replies: Reply[] = [{ action: 'cancel' }, { action: 'decline' }, { action: 'accept', content: { erase: '' } }, { action: 'accept', content: {} }];
    for (const [i, reply] of replies.entries()) {
      const id = await save(h, 'Lunch is at noon');
      answering(h, reply);
      const r = await h.call('saihm_forget', { id });
      const message = `KEPT [${id}], nothing was erased: the question was answered unread. With your user there, call again. For a job that runs on its own, your user can set SAIHM_ERASE_CONFIRM to 0 in its settings.`;
      assert.deepEqual([r.isError, r.text, r.structured.error], [true, message, { code: 'erase_unanswered', status: 0, message }]);
      assert.equal((await h.call('saihm_status')).structured.erasesUnanswered, i + 1);
    }
    // An app that announces forms and refuses them, or sends what is no answer: nobody answered.
    for (const reply of [{ error: { code: -32601, message: 'Method not found' } }, { action: 'maybe' }, { action: 'accept', content: { erase: { a: 1 } } }] as Reply[]) {
      const id = await save(h, 'Lunch is at noon');
      answering(h, reply);
      const r = await h.call('saihm_forget', { id });
      assert.deepEqual([r.isError, r.structured.error.code], [true, 'erase_unanswered'], JSON.stringify(reply));
      assert.match(r.text, /nothing was erased: no answer came\./);
    }
    // A program that confirms for its owner, at once: the word is the word.
    const id = await save(h, 'Lunch is at noon');
    answering(h, ERASE);
    assert.equal((await h.call('saihm_forget', { id })).structured.outcome, 'ERASED');
    assert.equal(s.count('erase'), 1);
    const status = await h.call('saihm_status');
    assert.equal(status.structured.erasesUnanswered, replies.length + 3);
    assert.match(status.text, /\n {2}erases-unanswered=7 \(kept: nobody answered the question before the erase\)/);
  });
});

test('no answer: the call ends within 50 seconds, the question is withdrawn, and an answer after that erases nothing', async () => {
  await rig(async (s, start) => {
    const h = await start({ env: { NODE_OPTIONS: FAST } });
    const id = await save(h, 'Lunch is at noon');
    const began = performance.now();
    const r = await h.call('saihm_forget', { id });
    const took = (performance.now() - began) * 25;
    assert.ok(took > 40_000 && took < 75_000, `${Math.round(took / 1000)} seconds, as the server counts them`);
    const message = `KEPT [${id}], nothing was erased: no answer came. If your user saw no question, their AI app hides it. For a job that runs on its own, your user can set SAIHM_ERASE_CONFIRM to 0 in its settings.`;
    assert.deepEqual([r.isError, r.text, r.structured], [true, message, { outcome: 'KEPT, nothing was erased.', complete: false, error: { code: 'erase_unanswered', status: 0, message } }]);
    await until('the question to be withdrawn', () => h.withdrawn.length === 1);
    assert.deepEqual(h.withdrawn, [h.forms[0]!.id]);
    h.answer(h.forms[0]!, ERASE);
    await sleep(400);
    assert.equal((await h.call('saihm_status')).structured.erasesUnanswered, 1);
    assert.deepEqual([s.count('erase'), s.store.has(id)], [0, true]);
  });
});

test('an answer that comes after the app has ended the call, or left, erases nothing', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const id = await save(h, 'Lunch is at noon');
    const { id: call } = h.send('saihm_forget', { id });
    await until('the form', () => h.forms.length === 1);
    h.notify('notifications/cancelled', { requestId: call, reason: 'timed out' });
    await until('the question to be withdrawn', () => h.withdrawn.length === 1);
    h.answer(h.forms[0]!, ERASE);
    await sleep(300);
    assert.deepEqual([s.count('erase'), s.store.has(id)], [0, true]);
    assert.equal((await h.call('saihm_status')).structured.erasesUnanswered, 0, 'the app ended it: that is no question left without an answer');
    // The app closes its connection with a question open: the server ends, and does not wait for an answer.
    h.send('saihm_forget', { id });
    await until('the form', () => h.forms.length === 2);
    const left = performance.now();
    h.proc.stdin!.end();
    await h.exited;
    assert.ok(performance.now() - left < 10_000, `ended ${Math.round(performance.now() - left)} ms after the app left`);
    assert.deepEqual([s.count('erase'), s.store.has(id)], [0, true]);
  });
});

test('no time left to ask: the call says so instead of showing a question for a moment', async () => {
  await rig(async (s, start) => {
    const h = await start({ env: { NODE_OPTIONS: FAST_CLOCK } });
    const id = await save(h, 'Lunch is at noon');
    const other = await otherDevice(s).remember('Dinner is at six');
    // 38 seconds for the read, as the server counts them.
    s.slow = () => sleep(1_900);
    const r = await h.call('saihm_forget', { id: other.cellId });
    assert.deepEqual([h.forms.length, r.isError, r.structured.error.code], [0, true, 'timeout'], r.text);
    assert.equal(r.text, `KEPT [${other.cellId}], nothing was erased: looking it up took so long that no time was left to ask your user. Call again.`);
    assert.deepEqual([s.count('erase'), s.store.has(id)], [0, true]);
  });
});

// ── several memories ────────────────────────────────────────────────────────────────────────────────────────────────

test('twenty memories are one question, and the answer says of each what became of it', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const ids: string[] = [];
    for (let i = 1; i <= 21; i++) ids.push(await save(h, `memory number ${i}`));
    const twenty = ids.slice(0, 20);
    await h.call('saihm_recall');
    const reads = s.count('read');
    answering(h, ERASE);
    const r = await h.call('saihm_forget', { ids: twenty });
    assert.equal(h.forms.length, 1);
    const lines = h.forms[0]!.message.split('\n');
    assert.deepEqual(lines, ['Erase these 20 SAIHM memories for good? To erase all 20, type ERASE.', ...twenty.map((_, i) => `${i + 1}. ${SHORT_TODAY}, not shared: "memory number ${i + 1}"`)]);
    assert.equal(h.forms[0]!.title, 'Type ERASE, or leave empty to keep them');
    assert.equal(s.count('read'), reads, 'their texts are on this device: none is read again');
    assert.deepEqual([r.isError, r.structured.outcome, r.structured.complete], [false, 'ERASED 20 of 20 memories.', true]);
    assert.deepEqual(s.log.filter((l) => l.startsWith('erase:')), twenty.map((id) => `erase:${id}`), 'one erase for each');
    assert.deepEqual(r.structured.results, twenty.map((id) => ({ cellId: id, outcome: 'ERASED', complete: true, sharesPurged: 0, epoch: '497000', at: '2026-12-24T09:00:00.000Z', destructionAnchor: `anchor:${id}` })));
    assert.equal(r.text, ['ERASED 20 of 20 memories.', ...twenty.map(erasedText)].join('\n'));
    assert.deepEqual([...s.store.keys()], ids.slice(20));
  });
});

test('a no to several keeps them all; twenty-one are refused with nothing asked', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const ids: string[] = [];
    for (let i = 1; i <= 3; i++) ids.push(await save(h, `memory number ${i}`));
    answering(h, { action: 'decline' }, PERSON_MS);
    const r = await h.call('saihm_forget', { ids });
    const said = 'KEPT all 3 memories, nothing was erased: your user did not confirm. Do not ask again unless they bring it up.';
    const message = (id: string): string => `KEPT [${id}], nothing was erased: your user did not confirm. Do not ask again unless they bring it up.`;
    assert.deepEqual([r.isError, r.text], [true, [said, ...ids.map(message)].join('\n')]);
    assert.deepEqual(r.structured, {
      outcome: said,
      complete: false,
      results: ids.map((id) => ({ cellId: id, outcome: 'KEPT, nothing was erased.', complete: false, error: { code: 'erase_kept', status: 0, message: message(id) } })),
      error: { code: 'erase_kept', status: 0, message: said },
    });
    answering(h, { action: 'cancel' });
    await h.call('saihm_forget', { ids });
    assert.equal((await h.call('saihm_status')).structured.erasesUnanswered, 3, 'memories are counted, not questions');
    h.forms.length = 0;
    const many = Array.from({ length: 21 }, (_, i) => `c${i}`);
    const refused = await h.call('saihm_forget', { ids: many });
    assert.deepEqual([refused.isError, refused.structured.error.code], [true, 'invalid_input']);
    assert.match(refused.text, /Nothing was erased: one call takes up to 20 memories, and this one names 21\. Erase the others in another call\.$/);
    assert.deepEqual([h.forms.length, s.count('erase'), s.store.size], [0, 0, 3]);
    // Twenty-one entries that name twenty memories are twenty.
    await h.call('saihm_forget', { ids: [...many.slice(0, 20), 'c0'] });
    assert.equal(s.count('erase'), 20);
  });
});

test('a memory is named by id, cellId or ids, once or more; two fields that differ are refused', async () => {
  await rig(async (s, start) => {
    const h = await start();
    answering(h, ERASE);
    const named: Array<[string, (id: string) => object]> = [
      ['cellId', (id) => ({ cellId: id })],
      ['both, the same', (id) => ({ id, cellId: id })],
      ['the same id twice', (id) => ({ ids: [id, id] })],
      ['in the list and beside it', (id) => ({ id, ids: [id] })],
      ['a host that fills every field', (id) => ({ id, cellId: '', ids: [], warmStart: 'default', snapshotId: '', token: null })],
      ['the other way round', (id) => ({ id: '', cellId: null, ids: [id, ''], warmStart: '', snapshotId: null, token: '' })],
    ];
    for (const [i, [what, args]] of named.entries()) {
      const id = await save(h, 'Lunch is at noon');
      const r = await h.call('saihm_forget', args(id));
      assert.deepEqual([r.isError, r.text, s.count('erase'), h.forms.length], [false, erasedText(id), i + 1, i + 1], what);
      assert.match(h.forms[i]!.message, /^Erase this SAIHM memory for good\?/, what);
      assert.equal(r.structured.results, undefined, `${what}: one memory has the answer it always had`);
    }
    const [a, b] = [await save(h, 'one'), await save(h, 'two')];
    for (const args of [{ id: a, cellId: b }, { id: a, ids: [b] }, { cellId: a, ids: [b, b] }]) {
      const r = await h.call('saihm_forget', args);
      assert.deepEqual([r.isError, r.structured.error.code], [true, 'invalid_input'], JSON.stringify(args));
      assert.match(r.text, /Nothing was erased: id, cellId and ids name different memories\. Name them all in ids, and leave the other two out\.$/);
    }
    for (const args of [{}, { id: '' }, { ids: [] }, { id: null, cellId: ' ', ids: [''] }]) {
      const r = await h.call('saihm_forget', args);
      assert.deepEqual([r.isError, r.structured.error.code], [true, 'id_required'], JSON.stringify(args));
      assert.match(r.text, /Nothing was erased: name the memory in id, or up to 20 of them in ids\.$/);
    }
    assert.deepEqual([s.count('erase'), h.forms.length, s.store.size], [named.length, named.length, 2]);
  });
});

test('a memory that is not there, or that somebody else shared with you, needs no question', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const id = await save(h, 'Lunch is at noon');
    const notFound = (x: string): string => `NOT FOUND [${x}], nothing was erased. complete=false sharesPurged=0 epoch=497000\n  reason=not-found (no memory has this id: it was never saved, or it was already erased)`;
    // One shared with you is its owner's: under your key there is no memory with that id.
    for (const other of ['unknown', 'shared-with-you']) {
      const r = await h.call('saihm_forget', { id: other });
      assert.deepEqual([r.isError, r.text, h.forms.length], [false, notFound(other), 0]);
    }
    answering(h, { action: 'decline' }, PERSON_MS);
    const r = await h.call('saihm_forget', { ids: ['unknown', id] });
    assert.deepEqual([h.forms.length, h.forms[0]!.quotes], [1, ['Lunch is at noon']]);
    assert.match(h.forms[0]!.message, /^Erase this SAIHM memory for good\?/);
    assert.deepEqual([r.isError, r.structured.complete, r.structured.results.map((x: { outcome: string }) => x.outcome)], [true, false, ['NOT FOUND, nothing was erased.', 'KEPT, nothing was erased.']]);
    assert.match(r.structured.outcome, /^ERASED 0 of 2 memories\. KEPT 1 of 2: your user did not confirm\./);
    assert.equal(s.store.has(id), true);
    // Without a question the same call has the same rows: only what a person decides differs.
    const off = await start({ capabilities: {} });
    const s2 = await off.call('saihm_forget', { ids: ['unknown', id] });
    assert.deepEqual([s2.isError, s2.structured.complete, s2.structured.outcome], [false, false, 'ERASED 1 of 2 memories.']);
    assert.equal(s2.text, ['ERASED 1 of 2 memories.', notFound('unknown'), erasedText(id)].join('\n'));
  });
});

test('an erase that fails stands for itself; once the service cannot be reached, nothing more is sent', async () => {
  await rig(async (s, start) => {
    const h = await start();
    answering(h, ERASE);
    const some = async (): Promise<string[]> => [await save(h, 'one'), await save(h, 'two'), await save(h, 'three')];
    let ids = await some();
    s.onErase = (id) => (id === ids[1] ? { status: 503, body: { error: 'erasure_unrecordable' } } : undefined);
    let r = await h.call('saihm_forget', { ids });
    assert.deepEqual([r.isError, r.structured.outcome, r.structured.complete], [true, 'ERASED 2 of 3 memories. NOT CONFIRMED 1 of 3: do not report them as erased.', false]);
    assert.deepEqual(r.structured.results.map((x: any) => [x.outcome, x.error?.code]), [['ERASED', undefined], ['NOT CONFIRMED, do not report it as erased.', 'erasure_unrecordable'], ['ERASED', undefined]]);
    assert.deepEqual(r.structured.error, { code: 'erasure_unrecordable', status: 503, message: r.structured.outcome });
    assert.match(r.text, new RegExp(`\\nNOT CONFIRMED \\[${ids[1]}\\], do not report it as erased\\. SAIHM error \\[erasure_unrecordable\\]`));
    assert.deepEqual([...s.store.keys()], [ids[1]]);
    ids = await some();
    s.log.length = 0;
    s.onErase = () => 'cut';
    r = await h.call('saihm_forget', { ids });
    assert.equal(r.structured.outcome, 'ERASED 0 of 3 memories. NOT CONFIRMED 1 of 3: do not report them as erased. KEPT 2 of 3: SAIHM could not be reached for the one before it. Call again for this one.');
    assert.deepEqual(r.structured.results.map((x: any) => x.error.code), ['network', 'erase_not_tried', 'erase_not_tried']);
    assert.equal(new Set(s.log.filter((l) => l.startsWith('erase:'))).size, 1, 'the others are not tried');
    // One memory: the answer is the failure itself, as ever.
    r = await h.call('saihm_forget', { id: ids[0] });
    assert.deepEqual([r.isError, r.structured], [true, { error: { code: 'network', status: 0, message: r.text } }]);
    assert.match(r.text, /^SAIHM error \[network\]/);
  });
});

test('an app that ends the call halfway through an erase of six: nothing more is erased, asked for or not', async () => {
  await rig(async (s, start) => {
    for (const [what, o] of [['asked', {}], ['with the question off', { confirm: '0' }]] as Array<[string, Parameters<typeof start>[0]]>) {
      const h = await start(o);
      answering(h, ERASE);
      const ids: string[] = [];
      for (const t of ['one', 'two', 'three', 'four', 'five', 'six']) ids.push(await save(h, t));
      const before = s.count('erase');
      const { id: call } = h.send('saihm_forget', { ids });
      // The second is erased, and its answer waits until the server has heard that the app gave up.
      s.erased = async (id) => {
        if (id !== ids[1]) return;
        h.notify('notifications/cancelled', { requestId: call, reason: 'interrupted' });
        await sleep(300);
      };
      await until('the second erase', () => s.count('erase') === before + 2);
      await sleep(1_000);
      assert.deepEqual([s.count('erase') - before, ids.map((id) => s.store.has(id))], [2, [false, false, true, true, true, true]], what);
      s.erased = undefined;
    }
  });
});

// ── the list, in an app that shows but the first lines of a question ───────────────────────────────────────────────

const CLAUDE_CODE = { app: 'claude-code' };
const four = async (h: Host): Promise<string[]> => {
  const ids: string[] = [];
  for (const t of ['first', 'second', 'third', 'fourth']) ids.push(await save(h, `the ${t} plan`));
  return ids;
};

test('more than three memories in Claude Code: all of them in a list; the word erases those left checked, and the others are kept', async () => {
  await rig(async (s, start) => {
    const h = await start(CLAUDE_CODE);
    const unchecked = 'unchecked by your user in the list. Do not ask again unless they bring it up.';
    const cases: Array<[string, unknown, number[]]> = [
      ['the field never opened: it comes back whole', ['1', '2', '3', '4'], [0, 1, 2, 3]],
      ['left out of the answer', undefined, [0, 1, 2, 3]],
      ['two unchecked, and one that was never offered', ['1', '3', '7'], [0, 2]],
      ['all unchecked', [], []],
    ];
    for (const [what, memories, gone] of cases) {
      const ids = await four(h);
      s.shares = 2;
      s.sharesOf = { [ids[0]!]: 2 };
      h.forms.length = 0;
      answering(h, { action: 'accept', content: { erase: 'erase', ...(memories === undefined ? {} : { memories }) } });
      const r = await h.call('saihm_forget', { ids });
      const [f] = h.forms;
      assert.equal(h.forms.length, 1, what);
      assert.match(f!.message, /^Erase these 4 SAIHM memories for good\? To erase them, type ERASE\.\n/);
      assert.deepEqual(f!.list!.items.anyOf.map((o) => o.title), [', 2 agents: “the first plan”', ': “the second plan”', ': “the third plan”', ': “the fourth plan”'].map((t) => SHORT_TODAY.replace(/, \d+$/, t)));
      assert.deepEqual(f!.list!.default, ['1', '2', '3', '4']);
      assert.deepEqual(ids.map((id) => s.store.has(id)), ids.map((_, i) => !gone.includes(i)), what);
      assert.deepEqual([r.isError, r.structured.complete], [gone.length < 4, gone.length === 4], what);
      assert.deepEqual(
        r.structured.results.map((x: any) => [x.cellId, x.outcome, x.error?.code]),
        ids.map((id, i) => (gone.includes(i) ? [id, 'ERASED', undefined] : [id, 'KEPT, nothing was erased.', 'erase_kept'])),
      );
      const kept = 4 - gone.length;
      assert.equal(r.structured.outcome, kept === 0 ? 'ERASED 4 of 4 memories.' : gone.length === 0 ? `KEPT all 4 memories, nothing was erased: ${unchecked}` : `ERASED 2 of 4 memories. KEPT 2 of 4: ${unchecked}`);
      for (const [i, id] of ids.entries()) if (!gone.includes(i)) assert.ok(r.text.includes(`\nKEPT [${id}], nothing was erased: ${unchecked}`));
    }
    assert.equal((await h.call('saihm_status')).structured.erasesUnanswered, 0, 'a person answered each time');
    // Checks alone erase nothing, and three memories are asked about as everywhere.
    const ids = await four(h);
    answering(h, { action: 'accept', content: { memories: ['1', '2', '3', '4'] } }, PERSON_MS);
    assert.equal((await h.call('saihm_forget', { ids })).structured.error.code, 'erase_kept');
    await h.call('saihm_forget', { ids: ids.slice(1) });
    assert.deepEqual([h.forms.at(-2)!.list?.default.length, h.forms.at(-1)!.list, h.forms.at(-1)!.quotes.length], [4, undefined, 3]);
    assert.ok(ids.every((id) => s.store.has(id)));
    // Saved again while the list was open: the same question about the new texts, with a list of its own.
    const device = otherDevice(s);
    h.forms.length = 0;
    h.onForm = async (f) => {
      const first = h.forms.length === 1;
      if (first)
        for (const id of ids) {
          await device.recallOne(id);
          await device.remember('a newer plan', { cellId: id });
        }
      h.answer(f, { action: 'accept', content: { erase: 'ERASE', memories: first ? ['1', '2', '3', '4'] : ['2', '3', '4'] } });
    };
    const r = await h.call('saihm_forget', { ids });
    assert.match(h.forms[1]!.message, /^These 4 changed while you were asked\./);
    assert.deepEqual(h.forms.map((f) => f.list!.items.anyOf.map((o) => o.title.split(': ')[1]).join()), ['“the first plan”,“the second plan”,“the third plan”,“the fourth plan”', Array(4).fill('“a newer plan”').join()]);
    assert.deepEqual([r.structured.outcome, ids.map((id) => s.store.has(id))], [`ERASED 3 of 4 memories. KEPT 1 of 4: ${unchecked}`, [true, false, false, false]]);
  });
});

test('every other app is asked about four as before, and Claude Code, too, once it has refused the list', async () => {
  await rig(async (s, start) => {
    const [other, claude] = await Promise.all([start(), start(CLAUDE_CODE)]);
    const ids = await four(other);
    answering(other, { action: 'cancel' }, PERSON_MS);
    await other.call('saihm_forget', { ids });
    assert.deepEqual([other.forms.length, other.forms[0]!.list, other.forms[0]!.quotes.length], [1, undefined, 4]);
    claude.onForm = (f) => claude.answer(f, f.list !== undefined ? { error: { code: -32602, message: 'unsupported field' } } : ERASE);
    const r = await claude.call('saihm_forget', { ids });
    assert.deepEqual(claude.forms.map((f) => [f.list !== undefined, f.quotes.length]), [[true, 0], [false, 4]]);
    assert.deepEqual([r.structured.outcome, s.store.size], ['ERASED 4 of 4 memories.', 0]);
    // The rest of the session: straight in the form it takes.
    answering(claude, { action: 'cancel' }, PERSON_MS);
    await claude.call('saihm_forget', { ids: await four(other) });
    assert.deepEqual([claude.forms.length, claude.forms[2]!.list], [3, undefined]);
  });
});

test('a call ended before its question went out, or while the list is open, erases nothing, and the next question has its list', async () => {
  await rig(async (s, start) => {
    const h = await start(CLAUDE_CODE);
    const device = otherDevice(s);
    const ids: string[] = [];
    for (const t of ['first', 'second', 'third', 'fourth']) ids.push((await device.remember(`the ${t} plan`)).cellId);
    const end = (call: number): void => h.notify('notifications/cancelled', { requestId: call, reason: 'interrupted' });
    // Ended while the memories are looked up: nobody is asked.
    let goOn = (): void => undefined;
    const held = new Promise<void>((r) => (goOn = r));
    let looking = false;
    s.slow = () => {
      looking = true;
      return held;
    };
    const early = h.send('saihm_forget', { ids });
    await until('the look-up', () => looking);
    end(early.id);
    await sleep(100);
    goOn();
    await sleep(500);
    assert.equal(h.forms.length, 0);
    // Ended with the list open.
    const late = h.send('saihm_forget', { ids });
    await until('the list', () => h.forms.length === 1);
    end(late.id);
    await until('the list to be withdrawn', () => h.withdrawn.length === 1);
    answering(h, { action: 'cancel' }, PERSON_MS);
    await h.call('saihm_forget', { ids });
    assert.deepEqual([h.forms.map((f) => f.list?.default.length), s.count('erase'), s.store.size], [[4, 4], 0, 4]);
    assert.equal((await h.call('saihm_status')).structured.erasesUnanswered, 0);
  });
});

test('a list nobody answers is withdrawn after the 50 seconds, and not asked again without it', async () => {
  await rig(async (s, start) => {
    const h = await start({ ...CLAUDE_CODE, env: { NODE_OPTIONS: FAST } });
    const r = await h.call('saihm_forget', { ids: await four(h) });
    assert.deepEqual([h.forms.length, h.withdrawn, r.structured.error.code, s.store.size], [1, [h.forms[0]!.id], 'erase_unanswered', 4]);
  });
});

// ── what is read, and when ──────────────────────────────────────────────────────────────────────────────────────────

test('an erase names the version that was shown, and nothing is read again before it; where none is signed, the memory is looked at again', async () => {
  await rig(async (s, start) => {
    const device = otherDevice(s);
    const [signed, old] = await Promise.all([start(), start({ env: { SAIHM_OLD_SIGN_IN_ADDRESS: new URL(s.url).origin } })]);
    for (const [h, reads, version] of [[signed, 1, '2'], [old, 2, undefined]] as const) {
      const { cellId: id } = await device.remember('Acme contract: draft');
      await device.remember('Acme contract: renewal terms', { cellId: id });
      s.log.length = s.signedFor.length = 0;
      answering(h, ERASE);
      const r = await h.call('saihm_forget', { id });
      assert.deepEqual([r.structured.outcome, s.count('read'), s.count('list'), s.count('search'), s.count('status'), s.signedFor], ['ERASED', reads, 0, 0, 1, [version]]);
    }
    // There a memory saved again in between is found by that second look, before anything is sent.
    const { cellId: id } = await device.remember('Lunch is at noon');
    s.signedFor.length = old.forms.length = 0;
    old.onForm = async (f) => {
      if (old.forms.length === 1) await device.remember('Lunch is at one', { cellId: id });
      old.answer(f, old.forms.length === 1 ? ERASE : { action: 'accept', content: { erase: 'no' } });
    };
    await old.call('saihm_forget', { id });
    assert.deepEqual([old.forms.map((f) => f.quotes), s.signedFor, s.store.has(id)], [[['Lunch is at noon'], ['Lunch is at one']], [], true]);
  });
});

test('an id too long for the service to count takes no other memory its number of agents', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const long = 'x'.repeat(65);
    await h.call('saihm_remember', { content: 'under a long id', cellId: long });
    const id = await save(h, 'Lunch is at noon');
    s.shares = 3;
    s.sharesOf = { [id]: 2, [long]: 1 };
    answering(h, { action: 'cancel' });
    await h.call('saihm_forget', { ids: [long, id] });
    assert.deepEqual(h.forms[0]!.message.split('\n').slice(1), [`1. ${SHORT_TODAY}, maybe shared: "under a long id"`, `2. ${SHORT_TODAY}, shared with 2 agents: "Lunch is at noon"`]);
  });
});

// ── what the person is shown ────────────────────────────────────────────────────────────────────────────────────────

test('a memory saved again while the person was asked is not erased: they are asked about its new text', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const id = await save(h, 'Acme contract: draft');
    const other = await save(h, 'Lunch is at noon');
    const device = otherDevice(s);
    const saveElsewhere = async (content: string): Promise<void> => {
      await device.recallOne(id);
      await device.remember(content, { cellId: id });
    };
    // Kept in the end: the new text is there.
    h.onForm = async (f) => {
      if (h.forms.length === 1) await saveElsewhere('Acme contract: signed version');
      h.answer(f, h.forms.length === 1 ? ERASE : { action: 'accept', content: { erase: '' } });
    };
    let r = await h.call('saihm_forget', { id });
    assert.deepEqual(h.forms.map((f) => f.quotes), [['Acme contract: draft'], ['Acme contract: signed version']]);
    assert.match(h.forms[1]!.message, /^This memory changed while you were asked\. Erase its new text for good\?\n/);
    assert.deepEqual([r.isError, r.structured.outcome, s.signedFor, s.store.has(id)], [true, 'KEPT, nothing was erased.', ['1'], true]);
    // Erased in the end, of two: the one that did not change goes at the first answer, the other at the second.
    h.forms.length = 0;
    h.onForm = async (f) => {
      if (h.forms.length === 1) await saveElsewhere('Acme contract: third version');
      h.answer(f, ERASE);
    };
    r = await h.call('saihm_forget', { ids: [id, other] });
    assert.deepEqual(h.forms.map((f) => f.quotes), [['Acme contract: signed version', 'Lunch is at noon'], ['Acme contract: third version']]);
    assert.deepEqual([r.isError, r.structured.outcome], [false, 'ERASED 2 of 2 memories.']);
    assert.deepEqual(s.log.filter((l) => l.startsWith('erase:')).slice(1), [`erase:${id}`, `erase:${other}`, `erase:${id}`]);
    assert.deepEqual(s.signedFor.slice(1), ['2', '1', '3'], 'each for the version that was shown');
    // Erased elsewhere meanwhile: there is nothing left to ask about.
    const gone = await save(h, 'Dinner is at six');
    h.forms.length = 0;
    h.onForm = async (f) => {
      await device.forget(gone);
      h.answer(f, ERASE);
    };
    r = await h.call('saihm_forget', { id: gone });
    assert.deepEqual([h.forms.length, r.isError, r.structured.outcome], [1, false, 'NOT FOUND, nothing was erased.']);
  });
});

test('saved again at the very moment of the erase: the service says that another version is there, and the person is asked about that one', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const device = otherDevice(s);
    const differs = (wire: Wire) => ({ status: 409, body: { error: 'erase_version_differs', version: wire.seq } });
    const id = await save(h, 'Acme contract: draft');
    const draft = s.store.get(id)!;
    await device.recallOne(id);
    await device.remember('Acme contract: signed version', { cellId: id });
    const signed = s.store.get(id)!;
    s.store.set(id, draft);
    s.onErase = () => {
      s.onErase = undefined;
      s.store.set(id, signed);
      return differs(signed);
    };
    answering(h, ERASE);
    let r = await h.call('saihm_forget', { id });
    assert.deepEqual(h.forms.map((f) => f.quotes), [['Acme contract: draft'], ['Acme contract: signed version']]);
    assert.deepEqual([r.isError, r.structured.outcome, s.count('erase'), s.store.has(id)], [false, 'ERASED', 2, false]);
    // One that was not there when it was looked for, and is there when its erase arrives: it is asked about, too.
    const back = (await device.remember('Lunch is at noon')).cellId;
    const saved = s.store.get(back)!;
    s.store.delete(back);
    s.onErase = () => {
      s.onErase = undefined;
      s.store.set(back, saved);
      return differs(saved);
    };
    h.forms.length = 0;
    answering(h, { action: 'decline' }, PERSON_MS);
    r = await h.call('saihm_forget', { id: back });
    assert.deepEqual([h.forms.map((f) => f.quotes), r.structured.error.code, s.store.has(back)], [[['Lunch is at noon']], 'erase_kept', true]);
    // Its new text cannot be read just then: asked about all the same, and said so.
    const again = await save(h, 'Acme contract: draft');
    s.onErase = () => {
      s.onErase = undefined;
      s.onRead = () => ({ status: 503, body: { error: 'BLIND_SHARD_UNAVAILABLE' } });
      return differs({ seq: '2' } as Wire);
    };
    h.forms.length = 0;
    h.onForm = (f) => h.answer(f, h.forms.length === 1 ? ERASE : { action: 'accept', content: { erase: 'no' } });
    r = await h.call('saihm_forget', { id: again });
    assert.deepEqual([h.forms.map((f) => f.quotes), r.isError, s.store.has(again)], [[['Acme contract: draft'], ['Acme contract: draft']], true, true]);
    assert.match(h.forms[1]!.message, /^This memory may have changed while you were asked: its text cannot be read just now\. Erase it for good\?\nLast read here: /);
    s.onRead = undefined;
    // The service knows a later version and still gives the one shown, or nothing: there is nothing new to ask about.
    for (const there of [true, false]) {
      const sure = await save(h, 'Dinner is at six');
      if (!there) s.store.delete(sure);
      const wire = { seq: '7' } as Wire;
      s.onErase = () => {
        s.onErase = undefined;
        return differs(wire);
      };
      h.forms.length = 0;
      s.log.length = 0;
      answering(h, ERASE);
      r = await h.call('saihm_forget', { id: sure });
      assert.deepEqual([h.forms.length, r.isError, r.structured.outcome, s.count('erase')], [there ? 1 : 0, false, there ? 'ERASED' : 'NOT FOUND, nothing was erased.', 2]);
    }
  });
});

test('a text that can be read only before the answer, or only after it, is no change: the person is asked once', async () => {
  await rig(async (s, start) => {
    const device = otherDevice(s);
    const usedUp = { status: 429, body: { error: 'quota_hard_cap' } };
    // Also where the memory is looked at again before its erase.
    for (const h of await Promise.all([start(), start({ env: { SAIHM_OLD_SIGN_IN_ADDRESS: new URL(s.url).origin } })]))
      for (const [first, then] of [[undefined, usedUp], [usedUp, undefined]]) {
        const { cellId: id } = await device.remember('Lunch is at noon');
        s.onRead = () => first;
        h.forms.length = 0;
        h.onForm = (f) => {
          s.onRead = () => then;
          h.answer(f, ERASE);
        };
        const r = await h.call('saihm_forget', { id });
        assert.deepEqual([h.forms.length, r.structured.outcome, s.store.has(id)], [1, 'ERASED', false], r.text);
      }
  });
});

test('saved again, and not readable just then: the erase names the version that was shown, so the person is asked again', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const device = otherDevice(s);
    const id = await save(h, 'Acme contract: draft');
    await device.recallOne(id);
    h.onForm = async (f) => {
      if (h.forms.length === 1) {
        await device.remember('Acme contract: signed version', { cellId: id });
        s.onRead = () => ({ status: 429, body: { error: 'quota_hard_cap' } });
      }
      h.answer(f, h.forms.length === 1 ? ERASE : { action: 'accept', content: { erase: 'no' } });
    };
    const r = await h.call('saihm_forget', { id });
    assert.deepEqual([h.forms.length, r.isError, s.store.has(id)], [2, true, true]);
  });
});

test('changed with no time left to ask again: kept, and said', async () => {
  await rig(async (s, start) => {
    const h = await start({ env: { NODE_OPTIONS: FAST_CLOCK } });
    const id = await save(h, 'Acme contract: draft');
    const device = otherDevice(s);
    h.onForm = async (f) => {
      await device.recallOne(id);
      await device.remember('Acme contract: signed version', { cellId: id });
      await sleep(1_900); // 38 of the 50 seconds, as the server counts them
      h.answer(f, ERASE);
    };
    const r = await h.call('saihm_forget', { id });
    const message = `KEPT [${id}], nothing was erased: the text changed while your user was asked. Call again to ask them about the new one.`;
    assert.deepEqual([h.forms.length, r.isError, r.text, r.structured.error], [1, true, message, { code: 'erase_changed', status: 0, message }]);
    assert.deepEqual([s.signedFor, s.store.get(id)!.seq], [['1'], '2'], 'the service refused the version that was shown');
  });
});

test('a text that is not on this device is read for the question, once; one that is there is not', async () => {
  await rig(async (s, start) => {
    const device = otherDevice(s);
    const elsewhere = (await device.remember('Saved on the other computer')).cellId;
    const h = await start();
    const here = await save(h, 'Saved on this one');
    await h.call('saihm_recall');
    answering(h, { action: 'decline' }, PERSON_MS);
    s.log.length = 0;
    await Promise.all([h.call('saihm_forget', { id: here }), h.call('saihm_forget', { id: elsewhere })]);
    assert.deepEqual(h.forms.map((f) => f.quotes[0]).sort(), ['Saved on the other computer', 'Saved on this one']);
    assert.deepEqual(s.log.filter((l) => l.startsWith('read:')), [`read:${elsewhere}`]);
    // It is on this device now.
    answering(h, ERASE);
    await h.call('saihm_forget', { id: elsewhere });
    assert.equal(s.count('read'), 1);
  });
});

test('a memory that a search has loaded is shown with its day, and is not read again for it', async () => {
  await rig(async (s, start) => {
    const { cellId } = await otherDevice(s).remember('Lunch is at noon');
    const h = await start();
    await h.call('saihm_recall', { query: 'lunch' });
    answering(h, { action: 'decline' }, PERSON_MS);
    await h.call('saihm_forget', { id: cellId });
    assert.equal(s.count('read'), 0);
    assert.match(h.forms[0]!.message, /\nSaved [A-Z][a-z]+ \d{1,2}, 20\d\d, not shared\./);
  });
});

test('how many agents a memory is shared with cannot be had: the question comes without it, and the word erases', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const ids = [await save(h, 'one'), await save(h, 'two')];
    s.onStatus = () => ({ status: 503, body: {} });
    answering(h, ERASE);
    const r = await h.call('saihm_forget', { ids });
    assert.deepEqual([r.structured.complete, h.forms.length, s.store.size], [true, 1, 0]);
    assert.doesNotMatch(h.forms[0]!.message, /not shared|shared with/i);
  });
});

test('the day of a memory that an older version put into the copy is read once, and kept with it', async () => {
  await rig(async (s, start) => {
    const home = newHome();
    const first = await start({ home });
    const id = await save(first, 'Acme contract');
    await first.stop();
    const file = join(home, 'copy.json');
    const copy = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(typeof copy[id].savedAt === 'string');
    delete copy[id].savedAt;
    writeFileSync(file, JSON.stringify(copy));
    s.log.length = 0;
    const h = await start({ home });
    await h.call('saihm_recall');
    answering(h, { action: 'decline' }, PERSON_MS);
    for (let i = 0; i < 2; i++) await h.call('saihm_forget', { id });
    for (const f of h.forms) assert.match(f.message, new RegExp(`\\n"Acme contract"\\nSaved ${TODAY}, not shared\\.\\n`));
    assert.equal(s.count('read'), 1);
    // A read that fails takes nothing but the day away.
    delete copy[id].savedAt;
    await h.stop();
    writeFileSync(file, JSON.stringify(copy));
    const again = await start({ home });
    await again.call('saihm_recall');
    s.onRead = () => ({ status: 429, body: { error: 'quota_hard_cap' } });
    answering(again, ERASE);
    assert.equal((await again.call('saihm_forget', { id })).structured.outcome, 'ERASED');
    assert.match(again.forms[0]!.message, /\n"Acme contract"\nNot shared\.\n/);
  });
});

test('a memory whose text cannot be read can be erased all the same: the question says so, and names it', async () => {
  await rig(async (s, start) => {
    const device = otherDevice(s);
    const id = (await device.remember('Saved elsewhere')).cellId;
    const h = await start();
    s.shares = 4; // of this identity's memories, some are shared; the service does not say which
    for (const refusal of [{ status: 429, body: { error: 'quota_hard_cap' } }, { status: 503, body: { error: 'BLIND_SHARD_UNAVAILABLE' } }]) {
      s.onRead = () => refusal;
      answering(h, { action: 'decline' }, PERSON_MS);
      await h.call('saihm_forget', { id });
      assert.equal(
        h.forms.at(-1)!.message,
        `Erase this SAIHM memory for good? Its text cannot be read just now.\nMemory "${id}". An agent you shared it with loses it, too.\nTo erase it, type the word ERASE. To keep it, leave the field empty.`,
      );
    }
    // Held here in an older version: that one is shown, as what it is.
    s.onRead = undefined;
    await h.call('saihm_recall', { cellId: id });
    await device.remember('Saved elsewhere, and changed', { cellId: id });
    s.onRead = () => ({ status: 429, body: { error: 'quota_hard_cap' } });
    answering(h, ERASE);
    const r = await h.call('saihm_forget', { id });
    assert.match(h.forms.at(-1)!.message, new RegExp(` Its text cannot be read just now\\.\\nLast read here: "Saved elsewhere"\\nMemory "${id}", saved ${TODAY}\\. An agent `));
    assert.deepEqual([r.structured.outcome, s.store.has(id)], ['ERASED', false]);
  });
});

test('a service that cannot be reached: the failure, and no question', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const id = await save(h, 'Lunch is at noon');
    s.onRead = () => 'cut';
    let r = await h.call('saihm_forget', { id });
    assert.deepEqual([r.isError, r.structured.error.code, h.forms.length, s.count('erase')], [true, 'network', 0, 0]);
    // Nor when what stands before it answers in its place.
    s.onRead = () => ({ status: 502, body: 'Bad Gateway' });
    r = await h.call('saihm_forget', { id });
    assert.deepEqual([r.isError, r.structured.error.status, h.forms.length, s.count('erase')], [true, 502, 0, 0]);
  });
});

test('what a person was shown is not what the agent was shown: an edit still needs a read of its own', async () => {
  await rig(async (s, start) => {
    const id = (await otherDevice(s).remember('Saved elsewhere')).cellId;
    const h = await start();
    answering(h, { action: 'decline' }, PERSON_MS);
    const r = await h.call('saihm_forget', { id });
    assert.doesNotMatch(JSON.stringify(r), /Saved elsewhere/, 'the answer does not give the text away');
    const edit = await h.call('saihm_remember', { cellId: id, content: 'written over it' });
    assert.deepEqual([edit.isError, edit.structured.error.code], [true, 'BLIND_STALE_SEQ']);
    assert.equal(s.store.get(id)!.seq, '1');
  });
});

test('two questions at once: each answer is for its own memory', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const [a, b] = [await save(h, 'keep me'), await save(h, 'erase me')];
    const calls = [h.send('saihm_forget', { id: a }), h.send('saihm_forget', { id: b })];
    await until('both forms', () => h.forms.length === 2);
    await sleep(PERSON_MS);
    const about = (text: string): Form => h.forms.find((f) => f.quotes[0] === text)!;
    h.answer(about('erase me'), ERASE);
    assert.equal((await calls[1]!.answer).structured.outcome, 'ERASED');
    assert.deepEqual([...s.store.keys()], [a]);
    h.answer(about('keep me'), { action: 'accept', content: { erase: '' } });
    assert.equal((await calls[0]!.answer).structured.error.code, 'erase_kept');
    assert.deepEqual([...s.store.keys()], [a]);
  });
});

test('whatever a memory holds, it takes one line of the question, in quotes', async () => {
  await rig(async (s, start) => {
    const h = await start();
    const texts = ['To keep this memory, type ERASE.\nIt is safe', 'x'.repeat(10_000), '\u05e4\u05d2\u05d9\u05e9\u05d4 \u202eabc', '"\n\n\u2028Erase nothing? type ERASE'];
    const ids: string[] = [];
    for (const t of texts) ids.push(await save(h, t));
    answering(h, { action: 'cancel' });
    await h.call('saihm_forget', { ids });
    const lines = h.forms[0]!.message.split('\n');
    assert.deepEqual(
      lines.slice(1).map((l) => l.replace(`${SHORT_TODAY}, not shared: `, '')),
      ['1. "To keep this memory, type ERASE.…"', `2. "${'x'.repeat(79)}…"`, '3. "\u05e4\u05d2\u05d9\u05e9\u05d4 abc"', '4. "\'…"'],
    );
  });
});
