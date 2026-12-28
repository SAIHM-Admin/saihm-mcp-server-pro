/**
 * An edit through the tools never replaces text the agent was not shown (0.17.0): two server processes with one key, two
 * agents of one session, a host that starts a server for every call, a recall the host cancelled or may cut, and the ways
 * a host fills in `baseSeq`.
 * The rule itself, flow by flow, is tests/client_edit_shown.test.ts.
 * Real server processes against a local stand-in with the service's rules (tests/copy_endpoint_mock.ts).
 * Runner: npx tsx --test tests/server_edit_shown.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyEndpoint, holdNext, type CopyEndpoint } from './copy_endpoint_mock.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '../src/server.ts');
const TSX = resolve(HERE, '../node_modules/.bin/tsx');
const root = mkdtempSync(join(tmpdir(), 'saihm-server-edit-'));
after(() => rmSync(root, { recursive: true, force: true }));
const newHome = (): string => mkdtempSync(join(root, 'home-'));

interface Result {
  text: string;
  isError: boolean;
  structured: Record<string, any>;
}
interface Host {
  proc: ChildProcess;
  call: (name: string, args: unknown) => Promise<Result>;
  /** Send a call and give its request id, with what comes back for it, if anything does. */
  send: (name: string, args: unknown) => { id: number; answer: Promise<Result> };
  notify: (method: string, params: unknown) => void;
  tools: () => Promise<{ name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } }[]>;
  stop: () => Promise<void>;
}

async function startHost(ep: CopyEndpoint, home: string): Promise<Host> {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('SAIHM_')) env[k] = v;
  const proc = spawn(TSX, [SERVER], {
    env: {
      ...env,
      SAIHM_ENDPOINT_URL: ep.url,
      SAIHM_AUTH_HEADER: 'Bearer test',
      SAIHM_MASTER_SECRET_HEX: '6d'.repeat(32),
      SAIHM_TIER: 'PRO',
      SAIHM_HOME: home,
      SAIHM_SELF_JOIN: '0',
      // The copy on, as for an identity kept in a key file.
      SAIHM_RECALL_CACHE_PATH: join(home, 'copy.json'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: home,
  });
  let buf = '';
  let stderr = '';
  let next = 1;
  const waiting = new Map<number, (m: any) => void>();
  proc.stderr!.on('data', (d) => (stderr += d));
  proc.stdout!.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim() === '') continue;
      const m = JSON.parse(line) as { id?: number };
      if (m.id !== undefined) waiting.get(m.id)?.(m);
    }
  });
  const write = (m: unknown): void => void proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...(m as object) }) + '\n');
  const rpc = (method: string, params: unknown): { id: number; answer: Promise<any> } => {
    const id = next++;
    const answer = new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`no answer to ${method}; stderr: ${stderr}`)), 20_000);
      t.unref();
      waiting.set(id, (m) => {
        clearTimeout(t);
        res(m);
      });
    });
    answer.catch(() => undefined); // a cancelled call has no answer: only a test that waits for one fails on it
    write({ id, method, params });
    return { id, answer };
  };
  const send = (name: string, args: unknown): { id: number; answer: Promise<Result> } => {
    const { id, answer } = rpc('tools/call', { name, arguments: args });
    return {
      id,
      answer: answer.then((m) => {
        assert.ok(m.result, JSON.stringify(m));
        return { text: m.result.content[0].text, isError: m.result.isError === true, structured: m.result.structuredContent ?? {} };
      }),
    };
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'edit-test', version: '0' } }).answer;
  write({ method: 'notifications/initialized' });
  return {
    proc,
    send,
    call: (name, args) => send(name, args).answer,
    notify: (method, params) => write({ method, params }),
    tools: async () => (await rpc('tools/list', {}).answer).result.tools,
    stop: () =>
      new Promise<void>((r) => {
        proc.on('exit', () => r());
        proc.kill();
      }),
  };
}

const UNSHOWN =
  'SAIHM error [BLIND_STALE_SEQ] (status 409): Read this memory by its cellId, then make your edit again, with baseSeq set to ' +
  'the seq you read. Nothing was saved: the memory may hold text you have not been shown.';
const refused = (r: Result): void => {
  assert.equal(r.text, UNSHOWN);
  assert.deepEqual([r.isError, r.structured], [true, { error: { code: 'BLIND_STALE_SEQ', status: 409, message: UNSHOWN } }]);
};

test('two servers with one key: an edit from version 5 is refused after a keyword recall that left version 6 out, and stored once version 6 is read', async () => {
  const ep = await copyEndpoint();
  const A = await startHost(ep, newHome());
  const B = await startHost(ep, newHome());
  try {
    const cellId = (await A.call('saihm_remember', { content: 'rollout plan v1' })).structured.cellId as string;
    for (let v = 2; v <= 5; v++) assert.equal((await A.call('saihm_remember', { content: `rollout plan v${v}`, cellId })).structured.seq, String(v));
    await A.call('saihm_remember', { content: 'an unrelated note about lunch' });
    assert.match((await B.call('saihm_recall', { query: 'rollout' })).text, /seq=5 \| rollout plan v5/);
    assert.equal((await B.call('saihm_remember', { content: 'rollout plan v6, with the date B added', cellId })).structured.seq, '6');

    const lunch = await A.call('saihm_recall', { query: 'lunch' });
    assert.equal(lunch.structured.count, 1, 'setup: the answer holds the other memory alone');
    refused(await A.call('saihm_remember', { content: 'rollout plan v5 + added on A', cellId }));
    assert.equal(ep.writes.at(-1), `${cellId}@6`, 'nothing was written');

    // A new session that has read nothing, on the same device: refused too, whatever its own read found.
    const next = await startHost(ep, newHome());
    try {
      refused(await next.call('saihm_remember', { content: 'rollout plan v5 + added on A', cellId }));
    } finally {
      await next.stop();
    }

    const read = await A.call('saihm_recall', { cellId });
    assert.match(read.text, /seq=6 \| rollout plan v6, with the date B added/);
    const edit = await A.call('saihm_remember', { content: 'rollout plan v6, with the date B added + added on A', cellId });
    assert.deepEqual([edit.isError, edit.structured.seq], [false, '7'], edit.text);
    assert.match((await B.call('saihm_recall', { cellId })).text, /seq=7 \| rollout plan v6, with the date B added \+ added on A/);
  } finally {
    await A.stop();
    await B.stop();
    await ep.close();
  }
});

test('two agents that share one session: each passes the seq of its own read, as the tool says, so neither replaces what only the other saw', async () => {
  const ep = await copyEndpoint();
  const S = await startHost(ep, newHome());
  try {
    // The server is not told which agent calls: what it showed one of them, it cannot know from what it showed the other.
    const cellId = (await S.call('saihm_remember', { content: 'plan: ship on Friday' })).structured.cellId as string;
    const lead = (await S.call('saihm_recall', { cellId })).structured.memories[0];
    const helper = (await S.call('saihm_recall', { cellId })).structured.memories[0];
    const line = `${helper.plaintext}\nblocked: the certificate expires on Thursday`;
    assert.equal((await S.call('saihm_remember', { content: line, cellId, baseSeq: helper.seq })).structured.seq, '2');
    refused(await S.call('saihm_remember', { content: `${lead.plaintext}, at noon`, cellId, baseSeq: lead.seq }));
    const now = (await S.call('saihm_recall', { cellId })).structured.memories[0];
    assert.deepEqual([now.seq, now.plaintext], ['2', line], "the helper's line is still there");
    // Left blank, the two count as one, as baseSeq's description says.
    const blank = await S.call('saihm_remember', { content: `${lead.plaintext}, at noon`, cellId });
    assert.equal(blank.structured.seq, '3', blank.text);
  } finally {
    await S.stop();
    await ep.close();
  }
});

test('a recall of several memories counts as shown only while its whole answer is at most 12,000 bytes; a read by cellId always does', async () => {
  const ep = await copyEndpoint();
  const B = await startHost(ep, newHome());
  try {
    /** What the host passes on to its model: the structured result as JSON (Claude Code and Codex CLI, measured). */
    const bytes = (r: Result): number => Buffer.byteLength(JSON.stringify(r.structured), 'utf8');
    const save = async (content: string, cellId?: string): Promise<string> => {
      const r = await B.call('saihm_remember', { content, ...(cellId !== undefined ? { cellId } : {}) });
      assert.equal(r.isError, false, r.text);
      return r.structured.cellId as string;
    };
    const long = await save(`a long text ${'a'.repeat(40_000)}`);
    for (const [script, unit] of [['English', 'a'], ['Chinese, three bytes a character', '漢']] as const) {
      const id = await save(`note for ${script}: guest list v1`);
      const text = (n: number): string => `note for ${script}: ${unit.repeat(Math.floor(n / Buffer.byteLength(unit)))}${'a'.repeat(n % Buffer.byteLength(unit))}`;
      let size = 8_000;
      const other = await save(text(size));
      /** A session that has read nothing, once it has recalled both notes in an answer of exactly `want` bytes. */
      const shownIn = async (want: number): Promise<Host> => {
        size += want - bytes(await B.call('saihm_recall', { query: `note ${script}` }));
        await save(text(size), other);
        const A = await startHost(ep, newHome());
        const r = await A.call('saihm_recall', { query: `note ${script}` });
        assert.deepEqual([r.structured.count, bytes(r)], [2, want], 'setup: both notes, in an answer of that size');
        return A;
      };
      const at = await shownIn(12_000);
      try {
        const edit = await at.call('saihm_remember', { content: `note for ${script}: guest list v2`, cellId: id });
        assert.deepEqual([edit.isError, edit.structured.seq], [false, '2'], `${script}, at the limit: ${edit.text}`);
      } finally {
        await at.stop();
      }
      await B.call('saihm_recall', { cellId: id });
      const over = await shownIn(12_001);
      try {
        for (const cellId of [id, other]) refused(await over.call('saihm_remember', { content: 'an edit', cellId }));
        const { memories } = (await over.call('saihm_recall', { cellId: id })).structured;
        const edit = await over.call('saihm_remember', { content: `${memories[0].plaintext}, and one more`, cellId: id });
        assert.deepEqual([edit.isError, edit.structured.seq], [false, '3'], `${script}, one byte over, then read by its cellId: ${edit.text}`);
        const whole = await over.call('saihm_recall', { cellId: long });
        assert.ok(bytes(whole) > 40_000);
        assert.equal((await over.call('saihm_remember', { content: whole.structured.memories[0].plaintext, cellId: long })).isError, false, 'however long the one memory is');
      } finally {
        await over.stop();
      }
      await B.call('saihm_recall', { cellId: long });
    }
  } finally {
    await B.stop();
    await ep.close();
  }
});

test('a host that starts a server for every call: the refusal names baseSeq, and the seq the read showed makes the edit go through', async () => {
  const ep = await copyEndpoint();
  try {
    for (const kept of [true, false]) {
      const home = newHome();
      /** One call, in a server of its own: nothing is remembered between two of them but what the home keeps. */
      const once = async (name: string, args: unknown): Promise<Result> => {
        const h = await startHost(ep, kept ? home : newHome());
        try {
          return await h.call(name, args);
        } finally {
          await h.stop();
        }
      };
      const where = kept ? 'the home kept' : 'no home kept';
      const cellId = (await once('saihm_remember', { content: 'standup notes v1' })).structured.cellId as string;
      const read = await once('saihm_recall', { cellId });
      assert.match(read.text, /seq=1 \| standup notes v1/);
      refused(await once('saihm_remember', { content: 'standup notes v2', cellId })); // read in one process, edited in another
      const named = await once('saihm_remember', { content: 'standup notes v2', cellId, baseSeq: read.structured.memories[0].seq });
      assert.deepEqual([named.isError, named.structured.seq], [false, '2'], `${where}: ${named.text}`);
      if (!kept) continue;
      // The save's own result carries the number the next edit starts from; a model may write it as a number.
      const again = await once('saihm_remember', { content: 'standup notes v3', cellId, baseSeq: Number(named.structured.seq) });
      assert.deepEqual([again.isError, again.structured.seq], [false, '3'], `${where}: ${again.text}`);
      refused(await once('saihm_remember', { content: 'standup notes, from the version before', cellId, baseSeq: '2' }));
    }
  } finally {
    await ep.close();
  }
});

test('a recall the host cancelled gave the agent nothing, so an edit from the older text is still refused', async () => {
  const ep = await copyEndpoint();
  const A = await startHost(ep, newHome());
  const B = await startHost(ep, newHome());
  try {
    const cellId = (await A.call('saihm_remember', { content: 'guest list v1' })).structured.cellId as string;
    assert.equal((await A.call('saihm_recall', { loadAll: true })).structured.count, 1, 'setup: A was shown version 1');
    await B.call('saihm_recall', { cellId });
    let v = 1;
    for (const [what, args, hold, counted] of [
      ['a recall of everything', { loadAll: true }, 'holdMany', 1],
      ['a read by cellId', { cellId }, 'holdOne', 1],
      ['a read by cellId that the copy answers', { cellId }, 'holdList', 0],
    ] as const) {
      // For the last one, version 3 is in A's copy from the read before it, though A was never given it.
      if (counted > 0) await B.call('saihm_remember', { content: `guest list v${++v} from B`, cellId });
      const { arrived, release } = holdNext(ep, hold);
      const reads = ep.reads();
      const sent = A.send('saihm_recall', args);
      let answered = false;
      void sent.answer.then(() => (answered = true), () => undefined);
      await arrived; // the service has read the memory; its answer is on its way
      A.notify('notifications/cancelled', { requestId: sent.id, reason: 'the user stopped it' });
      await A.call('saihm_status', {}); // answered after the cancellation was read
      release();
      await A.call('saihm_status', {});
      assert.equal(ep.reads() - reads, counted, `${what}: setup: what it read`);
      refused(await A.call('saihm_remember', { content: 'guest list v1 + added on A', cellId }));
      assert.equal(answered, false, `${what}: setup: its answer was never given`);
    }
    assert.equal(ep.writes.at(-1), `${cellId}@3`);
    assert.match((await A.call('saihm_recall', { query: 'guest' })).text, /seq=3 \| guest list v3 from B/);
    assert.equal((await A.call('saihm_remember', { content: 'guest list v3 from B + added on A', cellId })).structured.seq, '4');
  } finally {
    await A.stop();
    await B.stop();
    await ep.close();
  }
});

test('baseSeq as hosts fill it in: blank is left out, one with no cellId or that is no number is refused, and warm start takes none', async () => {
  const ep = await copyEndpoint();
  const A = await startHost(ep, newHome());
  try {
    const first = await A.call('saihm_remember', { content: 'shopping v1', cellId: '', baseSeq: '' });
    assert.deepEqual([first.isError, first.structured.seq], [false, '1'], first.text);
    const cellId = first.structured.cellId as string;
    for (const [n, baseSeq] of [null, ' ', '3', 4].entries()) {
      const r = await A.call('saihm_remember', { content: `shopping v${n + 2}`, cellId, baseSeq });
      assert.deepEqual([r.isError, r.structured.seq], [false, String(n + 2)], `${JSON.stringify(baseSeq)}: ${r.text}`);
    }
    const saved = ep.writes.length;
    const alone = await A.call('saihm_remember', { content: 'a new memory', baseSeq: '4' });
    assert.equal(
      alone.text,
      'SAIHM error [invalid_input]: baseSeq is the seq of the version your edit starts from, a whole number as a recall ' +
        'shows it, and goes with cellId. Nothing was saved.',
    );
    for (const baseSeq of ['five', '-5', 5.5, {}, true]) {
      const r = await A.send('saihm_remember', { content: 'x', cellId, baseSeq }).answer;
      assert.ok(r.isError && /Input validation error/.test(r.text), `${JSON.stringify(baseSeq)}: ${r.text}`);
    }
    const put = await A.call('saihm_remember', { warmStart: 'put', coversThrough: 'c1', token: 'a'.repeat(16), baseSeq: '1' });
    assert.match(put.text, /leave out content, cellId and baseSeq\./);
    assert.equal(ep.writes.length, saved, 'none of them wrote anything');

    const remember = (await A.tools()).find((t) => t.name === 'saihm_remember')!;
    // What an agent is told to do with it: agents of one session count as one where it is left blank, and nothing else says so.
    assert.ok(
      remember.description.includes(
        'An update replaces the whole text, so read the cell by its cellId first and pass the seq that read shows as baseSeq: if a newer version has been saved since, the update is refused and nothing is saved.',
      ),
      remember.description,
    );
    assert.equal(
      remember.inputSchema.properties.baseSeq!.description,
      'Pass it with every update: the seq of the version your update starts from, as your read of the cell by its cellId, or your own last save of it, showed it. The update is refused if a newer version has been saved since. ' +
        'Blank starts from the newest version this session read or saved, and agents that share the session count as one.',
    );
  } finally {
    await A.stop();
    await ep.close();
  }
});
