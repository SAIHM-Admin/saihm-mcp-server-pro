// A stand-in for the service of `start` (0.19.0), for tests/start.test.ts: the number a client signs, the free start by a
// provider's token and by a device code, and a sign-in that is refused until this key has its free memory. It checks what the
// service checks: that the number was sent and not used before, that this key signed it for a free start at this address, and that
// the token was made for that very number. Memories are kept by tests/copy_endpoint_mock.ts behind it. And a stand-in for the
// person's browser on SAIHM's page. Not a test file: the tests that use it import it.
import { createServer, request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { copyEndpoint, type CopyEndpoint } from './copy_endpoint_mock.js';
import { NUMBER_ROUTE, signedHere } from './sign_in_stand_in.js';

export interface StartService {
  base: string;
  /** The memories, and what was asked of them. */
  memories: CopyEndpoint;
  /** How many memories a status counts, when not those saved here. */
  stored?: number | undefined;
  /** The agents whose free memory is active. */
  active: Set<string>;
  /** Every request but those for memories, as `METHOD path`. */
  log: string[];
  /** What each claim by a provider's token sent. */
  claims: Array<Record<string, unknown>>;
  /** Replaces the answer to such a claim, once it was checked. */
  claimAnswer?: { status: number; body: unknown } | undefined;
  /** What the claim by a device code answers; `pending` for good when left out after that many. */
  codeAnswers: Array<Record<string, unknown>>;
  /** Replaces the answer to a request for memories. */
  memoryFault?: ((method: string) => { status: number; body: unknown } | undefined) | undefined;
  close: () => Promise<void>;
}

const b64url = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A provider's token for `nonce`, in the form of one. */
export const tokenFor = (nonce: string): string => `${b64url({ alg: 'RS256' })}.${b64url({ nonce })}.c2lnbmF0dXJl`;

export async function startService(): Promise<StartService> {
  const memories = await copyEndpoint();
  const s = { memories, active: new Set<string>(), log: [], claims: [], codeAnswers: [{ status: 'granted' }] } as unknown as StartService;
  const sent = new Set<string>();
  const agentOf = (b: Record<string, unknown>): string => createHash('sha256').update(Buffer.from(String(b.pubkey), 'hex')).digest('hex');
  const server = createServer((req, res) => {
    void (async () => {
      let raw = '';
      for await (const c of req) raw += c;
      const send = (status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/mcp') {
        const faulted = s.memoryFault?.((JSON.parse(raw) as { method: string }).method);
        if (faulted?.status === 0) return void req.socket.destroy(); // the connection is lost
        if (faulted !== undefined) return send(faulted.status, faulted.body);
        const r = await fetch(memories.url, { method: 'POST', body: raw });
        const answer = (await r.json()) as Record<string, unknown>;
        if ('activeShardCount' in answer) answer.activeShardCount = s.stored ?? memories.writes.length;
        return send(r.status, answer);
      }
      s.log.push(`${req.method} ${req.url}`);
      if (req.url === NUMBER_ROUTE) {
        const nonce = randomBytes(32).toString('hex');
        sent.add(nonce);
        return send(200, { v: 2, nonce });
      }
      const b = JSON.parse(raw) as Record<string, unknown>;
      /** Used up by a right claim alone, as a claim by code asks again and again with one number. */
      const signed = (used: boolean): boolean => signedHere(b, req, req.url === '/api/onboard' ? 'sign-in' : 'free-start') && (used ? sent.delete(String(b.nonce)) : sent.has(String(b.nonce)));
      if (req.url === '/api/free/claim') {
        s.claims.push(b);
        if (!signed(true)) return send(401, { ok: false, error: 'verification_failed', reason: 'bad_signature' });
        const made = JSON.parse(Buffer.from(String(b.idToken).split('.')[1]!, 'base64url').toString()) as { nonce: string };
        if (made.nonce !== b.nonce) return send(200, { ok: false, reason: 'nonce_mismatch' });
        if (s.claimAnswer !== undefined) return send(s.claimAnswer.status, s.claimAnswer.body);
        const alreadyEntitled = s.active.has(agentOf(b));
        s.active.add(agentOf(b));
        return send(200, { ok: true, agentIdHash: agentOf(b), alreadyEntitled });
      }
      if (req.url === '/api/free-onboard/start')
        return send(200, { flowId: 'flow-1', userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 1 });
      if (req.url === '/api/free-onboard/claim') {
        if (!signed(false)) return send(401, { error: 'verification_failed' });
        const answer = s.codeAnswers.shift() ?? { status: 'pending' };
        if (answer.status === 'granted') s.active.add(agentOf(b));
        return send(200, answer);
      }
      if (req.url === '/api/onboard') {
        if (!signed(true)) return send(401, { error: 'verification_failed', reason: 'bad_signature' });
        if (!s.active.has(agentOf(b))) return send(401, { error: 'verification_failed', reason: 'no_free_entitlement' });
        const iat = Math.floor(Date.now() / 1000);
        return send(201, { jwt: `${b64url({ alg: 'EdDSA' })}.${b64url({ tier: 'FREE', iat, exp: iat + 3600 })}.c2ln` });
      }
      return send(404, { error: 'not_found' });
    })();
  });
  server.keepAliveTimeout = 0;
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', () => ready()));
  s.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  s.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((closed) => server.close(() => closed()));
    await memories.close();
  };
  return s;
}

export interface Answer {
  status: number;
  headers: IncomingMessage['headers'];
  text: string;
}

/** One request to the listener at `port`, with the headers given and no others that a browser would add. */
export function askListener(port: number | string, { method = 'POST', path = '/t', headers = {}, body = '', host = '127.0.0.1' }: { method?: string; path?: string; headers?: Record<string, string>; body?: string; host?: string } = {}): Promise<Answer> {
  return new Promise((done, failed) => {
    const req = request({ host, port: Number(port), method, path, headers: { host: `127.0.0.1:${port}`, ...headers }, agent: false }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => done({ status: res.statusCode!, headers: res.headers, text }));
    });
    req.once('error', failed);
    req.end(body);
  });
}

/** The parts of the link that `start` opens; fails where it has another form. */
export function partsOf(link: string): { site: string; port: string; state: string; nonce: string; provider: string } {
  const m = /^(https?:\/\/[^/]+)\/free#t=(\d{1,5})\.([0-9a-f]{32})\.([0-9a-f]{64})\.(google|microsoft)$/.exec(link);
  if (m === null) throw new Error(`another form of link: ${link}`);
  return { site: m[1]!, port: m[2]!, state: m[3]!, nonce: m[4]!, provider: m[5]! };
}

/** What a browser does with that link: the person signs in, or `error` says why not, and SAIHM's page on this computer hands it on. */
export async function signInAt(link: string, error?: string): Promise<Answer> {
  const { port, state, nonce } = partsOf(link);
  return askListener(port, { headers: { origin: `http://127.0.0.1:${port}` }, body: `${error === undefined ? `id_token=${tokenFor(nonce)}` : `error=${error}`}&state=${state}` });
}
