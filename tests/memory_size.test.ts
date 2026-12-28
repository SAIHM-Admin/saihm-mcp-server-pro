/**
 * A memory too long for the hosted service is refused here, before anything is read or sent (0.17.0).
 *
 * THE FAULT. The service drops a request over its limit without saying why, so saving a long text failed as "unknown",
 * HTTP 502, however often it was tried. A memory travels encrypted, two characters for each byte of its text, beside
 * fields that do not grow with it, so the limit was reached at about half that size.
 *
 * THE LIMIT here is on the text: one byte per plain English character. A request also grows a little on its way through
 * the service (GROWS_BY below, measured), so the stand-in drops what the service would drop. Another endpoint may allow
 * more, or less: there a memory is sent as before, and the endpoint's own answer stands.
 *
 * Local stand-ins only. The one test that names the hosted address reaches it through a local proxy, with every other name
 * lookup refused.
 * Runner: npx tsx --test tests/memory_size.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect, type AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ENDPOINT, MAX_MEMORY_TEXT_BYTES, SaihmEndpointError, SaihmProClient, isHostedService } from '../src/client.js';
import { MAX_ERROR_MESSAGE_CHARS, failText } from '../src/render_fence.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '../src/server.ts');
const TSX = resolve(HERE, '../node_modules/.bin/tsx');
const root = mkdtempSync(join(tmpdir(), 'saihm-size-'));
process.env.SAIHM_RECALL_CACHE = '0';
after(() => rmSync(root, { recursive: true, force: true }));

const SERVICE_LIMIT = 1_048_576;
const GROWS_BY = 234;

interface Stand {
  /** Each request that reached it: its method and its size in bytes. */
  seen: { method: string; bytes: number }[];
  /** The memories it stored. */
  stored: number;
  answer: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void;
}
/** The service's rule: a request that is over the limit once it has grown on its way is dropped with no answer. */
function standIn(limit = SERVICE_LIMIT - GROWS_BY): Stand {
  const store = new Map<string, unknown>();
  const s: Stand = {
    seen: [],
    stored: 0,
    answer: (req, res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      req.on('error', () => undefined);
      req.on('data', (c: Buffer) => {
        bytes += c.length;
        if (bytes <= limit) chunks.push(c);
      });
      req.on('end', () => {
        if (bytes > limit) {
          s.seen.push({ method: 'dropped', bytes });
          return void req.socket.destroy();
        }
        const { method, params } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { method: string; params: Record<string, any> };
        s.seen.push({ method, bytes });
        let body: unknown = {};
        if (method === 'saihm_remember') {
          s.stored++;
          store.set(params.wire.cellId, params.wire);
          body = { cellId: params.wire.cellId, shardId: 's', seq: params.wire.seq };
        } else if (method === 'saihm_recall') body = store.has(params.cellId) ? { found: true, wire: store.get(params.cellId) } : { found: false };
        else if (method === 'saihm_status')
          body = { agentIdHashHex: 'x', tier: 'PRO', activeShardCount: 0, activeSharingContracts: 0, bfsi: 1, bfsi_R: '0', bfsi_M: '0', snapshotEpoch: '1', custody: 'non-custodial' };
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
    },
  };
  return s;
}
async function listening(server: Server): Promise<{ port: number; close: () => Promise<void> }> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((r) => (server.closeAllConnections?.(), server.close(() => r()))),
  };
}
/** A client of the stand-in, holding to the hosted service's limit as one of the hosted address does. */
function hostedAt(port: number, tier: string | null = 'PRO'): SaihmProClient {
  const c = new SaihmProClient(`http://127.0.0.1:${port}/mcp`, 'Bearer test', new Uint8Array(32).fill(5), tier === null ? {} : { tier });
  assert.equal(c.maxMemoryBytes, null, 'another endpoint has no limit known here');
  (c as unknown as { maxMemoryBytes: number }).maxMemoryBytes = MAX_MEMORY_TEXT_BYTES;
  return c;
}
/** Texts of exactly `n` bytes, as different scripts reach them: one, three and four bytes a character, and escaped ones. */
const texts = (n: number): Record<string, string> => {
  const filled = (unit: string): string => {
    const size = Buffer.byteLength(unit);
    return unit.repeat(Math.floor(n / size)) + 'a'.repeat(n % size);
  };
  return { 'plain English': filled('a'), Chinese: filled('漢'), emoji: filled('😀'), 'line breaks and quotes': filled('\n"\\') };
};
const outcome = (c: SaihmProClient, content: string, opts = {}): Promise<unknown> => c.remember(content, opts).then(() => 'stored', (e: unknown) => e);
const TOO_LONG = (bytes: string): string =>
  `Split this memory into smaller ones and save each. Nothing was saved: its text is ${bytes} bytes, and one memory holds up to ` +
  '518,000: that many characters of plain English, fewer with accents, emoji or other scripts.';

describe('a memory at the limit fits the service, and one byte more is refused before anything is asked', () => {
  it('every script, with the longest cell id, number and plan name: at most 1 MiB once grown', async () => {
    const s = standIn();
    const { port, close } = await listening(createServer(s.answer));
    try {
      // The longest id the service keeps is 64 characters, each of these written as six in a request; the longest number has 20.
      const cellId = '\u0001'.repeat(64);
      let largest = 0;
      for (const [script, text] of Object.entries(texts(MAX_MEMORY_TEXT_BYTES))) {
        const c = hostedAt(port, 'ENTERPRISE_FAST');
        (c as unknown as { shown: Map<string, bigint> }).shown.set(cellId, 10n ** 19n);
        (c as unknown as { seq: { observe: (id: string, n: bigint) => void } }).seq.observe(cellId, 10n ** 19n);
        assert.equal(await outcome(c, text, { cellId }), 'stored', script);
        assert.equal(await outcome(c, text), 'stored', `${script}, a new memory`);
        largest = Math.max(largest, ...s.seen.map((r) => r.bytes));
        assert.ok(s.seen.every((r) => r.method === 'saihm_remember'), JSON.stringify(s.seen));
      }
      assert.ok(largest + GROWS_BY <= SERVICE_LIMIT, `${largest} bytes, before it grows`);
      assert.ok(largest > SERVICE_LIMIT - 2_000, `and the limit is not needlessly low: ${largest} bytes`);
    } finally {
      await close();
    }
  });

  it('one byte over: a new memory, an edit, a memory this process never read, a named version, no plan given: nothing is asked', async () => {
    const s = standIn();
    const { port, close } = await listening(createServer(s.answer));
    try {
      const c = hostedAt(port);
      const { cellId } = await c.remember('a short note');
      const asked = s.seen.length;
      for (const [script, text] of Object.entries(texts(MAX_MEMORY_TEXT_BYTES + 1))) {
        for (const [who, client, opts] of [
          ['new', c, {}],
          ['an edit', c, { cellId }],
          ['never read here', hostedAt(port), { cellId }],
          ['named version', hostedAt(port), { cellId, baseSeq: '1' }],
          ['no plan given', hostedAt(port, null), {}],
        ] as const) {
          const e = await outcome(client, text, opts);
          assert.ok(e instanceof SaihmEndpointError, `${script}, ${who}: ${String(e).slice(0, 80)}`);
          assert.deepEqual([e.status, e.code, e.message], [413, 'memory_too_large', TOO_LONG('518,001')], `${script}, ${who}`);
        }
      }
      assert.equal(s.seen.length, asked);
      assert.equal((await c.recallOne(cellId))?.plaintext, 'a short note', 'the memory is as it was');
    } finally {
      await close();
    }
  });

  it('the refusal is whole at any length a text can have, and holds none of the text', async () => {
    const longest = TOO_LONG('999,999,999,999');
    assert.ok(longest.length <= MAX_ERROR_MESSAGE_CHARS, `${longest.length} characters`);
    const e = await outcome(hostedAt(1), 'SECRET '.repeat(100_000));
    assert.equal(failText(e), `SAIHM error [memory_too_large] (status 413): ${TOO_LONG('700,000')}`);
  });
});

describe('which endpoint the limit is for', () => {
  it('the hosted service alone, by its host', () => {
    for (const url of [DEFAULT_ENDPOINT, 'https://SAIHM.net/mcp', 'https://saihm.net:443/other'])
      assert.equal(isHostedService(url), true, url);
    for (const url of ['http://127.0.0.1:8080/mcp', 'https://saihm.net.example/mcp', 'https://memory.example/saihm.net/mcp', 'https://notsaihm.net/mcp'])
      assert.equal(isHostedService(url), false, url);
    assert.equal(new SaihmProClient(DEFAULT_ENDPOINT, 'Bearer test', new Uint8Array(32).fill(5), { tier: 'PRO' }).maxMemoryBytes, 518_000);
  });

  it('another endpoint: the memory is sent as before, stored where the endpoint allows more, its own failure where it does not', async () => {
    const roomy = standIn(8 * SERVICE_LIMIT);
    const tight = standIn(100_000);
    const [a, b] = [await listening(createServer(roomy.answer)), await listening(createServer(tight.answer))];
    try {
      const at = (port: number) => new SaihmProClient(`http://127.0.0.1:${port}/mcp`, 'Bearer test', new Uint8Array(32).fill(5), { tier: 'PRO' });
      assert.equal(await outcome(at(a.port), 'a'.repeat(2 * MAX_MEMORY_TEXT_BYTES)), 'stored');
      const e = await outcome(at(b.port), 'a'.repeat(200_000));
      assert.ok(e instanceof SaihmEndpointError && e.code === 'network', String(e));
      assert.deepEqual(tight.seen.map((r) => r.method), ['dropped']);
    } finally {
      await a.close();
      await b.close();
    }
  });
});

// ── the server as installed: the hosted address, here behind a local proxy ───────────────────────────────────────────────

const haveOpenssl = ((): boolean => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** Run the server with `env`, send each call, and give what came back. */
async function serverSays(env: Record<string, string>, calls: [string, unknown][]): Promise<{ text: string; structured: Record<string, any> }[]> {
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^SAIHM_|_proxy$/i.test(k)) clean[k] = v;
  const home = mkdtempSync(join(root, 'home-'));
  const proc = spawn(TSX, [SERVER], {
    env: { ...clean, SAIHM_AUTH_HEADER: 'Bearer test', SAIHM_MASTER_SECRET_HEX: '6e'.repeat(32), SAIHM_TIER: 'PRO', SAIHM_HOME: home, SAIHM_SELF_JOIN: '0', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: home,
  });
  const out: { text: string; structured: Record<string, any> }[] = [];
  let buf = '';
  let stderr = '';
  proc.stderr!.on('data', (d) => (stderr += d));
  const messages = new Map<number, (m: any) => void>();
  proc.stdout!.on('data', (d) => {
    buf += d;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const m = JSON.parse(buf.slice(0, nl)) as { id?: number };
      buf = buf.slice(nl + 1);
      if (m.id !== undefined) messages.get(m.id)?.(m);
    }
  });
  const rpc = (id: number, method: string, params: unknown): Promise<any> =>
    new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`no answer to ${method}: ${stderr}`)), 25_000);
      messages.set(id, (m) => (clearTimeout(t), res(m)));
      proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  try {
    await rpc(0, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'size-test', version: '0' } });
    proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    for (const [i, [name, args]] of calls.entries()) {
      const r = (await rpc(i + 1, 'tools/call', { name, arguments: args })).result;
      out.push({ text: r.content[0].text, structured: r.structuredContent ?? {} });
    }
  } finally {
    proc.kill();
  }
  return out;
}

it('the server at the hosted address: the status states the limit, a memory at it is stored, one over it never leaves', { skip: !haveOpenssl && 'openssl not available' }, async () => {
  const dir = mkdtempSync(join(root, 'tls-'));
  const run = (args: string[]): void => void execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
  run(['req', '-x509', ...key, '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=saihm-test-ca', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign']);
  run(['req', ...key, '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=saihm.net']);
  writeFileSync(join(dir, 'ext.cnf'), 'subjectAltName=DNS:saihm.net\n');
  run(['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'leaf.pem', '-days', '2', '-extfile', 'ext.cnf']);
  // No name is looked up in this test: the proxy is an address, and anything else would be the live service.
  writeFileSync(
    join(dir, 'no-lookups.mjs'),
    "import dns from 'node:dns';\n" +
      "dns.lookup = (host, opts, cb) => { const done = typeof opts === 'function' ? opts : cb; process.nextTick(() => done(Object.assign(new Error('no lookups in this test: ' + host), { code: 'ENOTFOUND' }))); };\n",
  );
  const s = standIn();
  const hosted = await listening(createHttpsServer({ key: readFileSync(join(dir, 'leaf.key')), cert: readFileSync(join(dir, 'leaf.pem')) }, s.answer) as unknown as Server);
  const asked: string[] = [];
  const tunnels = new Set<import('node:stream').Duplex>();
  const proxyServer = createServer((_req, res) => res.writeHead(405).end());
  proxyServer.on('connect', (req, socket, head) => {
    asked.push(req.url ?? '');
    tunnels.add(socket);
    const up = connect(hosted.port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  const proxy = await listening(proxyServer);
  try {
    const env = { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`, NODE_EXTRA_CA_CERTS: join(dir, 'ca.pem'), NODE_OPTIONS: `--import=${join(dir, 'no-lookups.mjs')}` };
    const [over] = await serverSays(env, [['saihm_remember', { content: 'a'.repeat(MAX_MEMORY_TEXT_BYTES + 1) }]]);
    assert.equal(over!.text, `SAIHM error [memory_too_large] (status 413): ${TOO_LONG('518,001')}`);
    assert.deepEqual(over!.structured, { error: { code: 'memory_too_large', status: 413, message: over!.text } });
    assert.deepEqual([asked, s.seen], [[], []], 'not even a connection was made');
    const [status, at] = await serverSays(env, [['saihm_status', {}], ['saihm_remember', { content: '漢'.repeat(172_666) + 'aa' }]]);
    assert.match(status!.text, /\n {2}longest-memory=518000 bytes: one for each character of plain English, more for others(\n|$)/);
    assert.equal(status!.structured.maxMemoryBytes, 518_000);
    assert.match(at!.text, /^REMEMBERED \[/);
    assert.equal(s.stored, 1);
    assert.ok(asked.length > 0 && asked.every((a) => a === 'saihm.net:443'), `setup: the server used the hosted address: ${asked.join()}`);
  } finally {
    for (const t of tunnels) t.destroy();
    await proxy.close();
    await hosted.close();
  }
});

it('the server at another endpoint: the status states no limit', async () => {
  const s = standIn();
  const { port, close } = await listening(createServer(s.answer));
  try {
    const [status] = await serverSays({ SAIHM_ENDPOINT_URL: `http://127.0.0.1:${port}/mcp` }, [['saihm_status', {}]]);
    assert.doesNotMatch(status!.text, /longest-memory/);
    assert.equal(status!.structured.maxMemoryBytes, null);
  } finally {
    await close();
  }
});
