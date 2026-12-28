// What this client signs with the agent's own key (0.18.0): a sign-in, a checkout and a free start, each for the address it
// calls, and the erase of one memory at one version. The service is a stand-in that checks both as the service does; the
// texts are held to the service's bytes by the vectors both sides share.
// Runner: npx tsx --test tests/client_signed_sign_in.test.ts
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { deriveIdentity, fromHex, toHex, utf8 } from '@saihm/client-pro';
import { SaihmEndpointError, SaihmProClient, addressNotTaken, defaultSessionTokenPath, type SaihmProClientOpts } from '../src/client.js';
import { MAX_ERROR_MESSAGE_CHARS, failText } from '../src/render_fence.js';
import { ERASE_CONTEXT, SIGN_IN_CONTEXT, eraseText, signInText } from '../src/signed-text.js';
import { NUMBER_ROUTE, signedHere } from './sign_in_stand_in.js';

const HOME = mkdtempSync(join(tmpdir(), 'saihm-signed-'));
process.env.SAIHM_HOME = HOME;
process.env.SAIHM_ERASURE_FEED_DIR = join(HOME, 'feed');
after(() => rmSync(HOME, { recursive: true, force: true }));
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const master = (n: number): Uint8Array => new Uint8Array(32).fill(n);

type Seen = { method: string; url: string; body: any; auth: string | undefined };
interface Service {
  /** Whether it offers the sign-in that names its address: yes, no such route, a number that does not say so, or this status. */
  offers: 'yes' | 'not-found' | 'old-number' | number;
  number: unknown;
  /** What its answer with a number says beside it. */
  says?: Record<string, unknown>;
  /** What an erase is answered, in turn; past the end: erased. */
  erase: Array<{ status: number; body: unknown } | 'cut'>;
  /** The next POST that is not an erase is answered this. */
  refuse?: { status: number; body: unknown };
  /** What a call of the memories that is no erase is answered. */
  next?: { status: number; body: unknown };
  seen: Seen[];
  base: string;
  erases: () => any[];
}
async function withService(run: (s: Service) => Promise<void>): Promise<void> {
  let last = '';
  const s: Service = { offers: 'yes', number: undefined, erase: [], seen: [], base: '', erases: () => s.seen.filter((x) => x.body.method === 'saihm_forget').map((x) => x.body.params) };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = req.url ?? '', body = raw === '' ? {} : JSON.parse(raw);
      s.seen.push({ method: req.method ?? '', url, body, auth: req.headers.authorization });
      const send = (status: number, b: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b));
      const number = (): unknown => (last = randomBytes(32).toString('hex'));
      if (url === '/api/onboard/challenge') return send(200, { nonce: s.number ?? number(), expiresAt: 'x' });
      if (url === NUMBER_ROUTE && typeof s.offers === 'number') return send(s.offers, { error: 'said_so' });
      if (url === NUMBER_ROUTE) return s.offers === 'not-found' ? send(404, { error: 'not_found', path: url }) : send(200, { nonce: s.number ?? number(), expiresAt: 'x', ...(s.offers === 'yes' ? { v: 2 } : {}), ...s.says });
      if (url === '/api/free-onboard/start') return send(200, { flowId: 'f', userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 1 });
      if (s.refuse !== undefined && url !== '/mcp') return send(s.refuse.status, s.refuse.body);
      const old = body.v === undefined && typeof body.signature === 'string' && ml_dsa65.verify(fromHex(body.signature), fromHex(body.nonce), fromHex(body.pubkey ?? body.mldsaPubKey));
      const good = (purpose: 'sign-in' | 'checkout' | 'free-start'): boolean => old || signedHere(body, req as IncomingMessage, purpose, last);
      if (url === '/api/free-onboard/claim') return good('free-start') ? send(200, { status: 'granted' }) : send(401, { error: 'verification_failed', reason: 'bad_signature' });
      if (url === '/api/stripe/checkout') return good('checkout') ? send(200, { url: 'https://checkout.example/x' }) : send(401, { error: 'verification_failed', reason: 'bad_signature' });
      if (url === '/api/onboard')
        return good('sign-in') ? send(201, { jwt: `${b64({ alg: 'EdDSA' })}.${b64({ sub: 'x', tier: body.tier, iat: 1, exp: 4102444800, n: randomBytes(4).toString('hex') })}.c2ln` }) : send(401, { error: 'verification_failed', reason: 'bad_signature' });
      if (url === '/mcp' && body.method === 'saihm_forget') {
        const next = s.erase.shift();
        if (next === 'cut') return void req.socket.destroy();
        return next === undefined ? send(200, { cellId: body.params.id, complete: true, destructionAnchor: 'ab'.repeat(32), sharesPurged: 0, epoch: '1' }) : send(next.status, next.body);
      }
      if (url === '/mcp') return s.next !== undefined ? send(s.next.status, s.next.body) : send(200, []);
      return send(404, { error: 'not_found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  s.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(s);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
const client = (s: Service, n: number, opts: Partial<SaihmProClientOpts> = {}, auth?: string): SaihmProClient => new SaihmProClient(`${s.base}/mcp`, auth, master(n), { tier: 'FREE', ...opts });
const refusalOf = async (p: Promise<unknown>): Promise<SaihmEndpointError> => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof SaihmEndpointError, String(e));
    return e;
  }
  return assert.fail('not refused');
};
/** Every place that signs a number, and what it sends the signature to. */
const PLACES: Array<[string, string, (c: SaihmProClient) => Promise<unknown>]> = [
  ['a sign-in', '/api/onboard', (c) => c.recall()],
  ['a checkout', '/api/stripe/checkout', (c) => c.requestUpgradeUrl('PRO')],
  ['a free start', '/api/free-onboard/claim', (c) => c.acquireFreeEntitlement({ pollIntervalMs: 5, onPrompt: () => {} })],
];

describe('the texts', () => {
  it('are the bytes the service checks, in contexts of their own', () => {
    const vectors = JSON.parse(readFileSync(new URL('./signed_text_vectors.json', import.meta.url), 'utf8')) as Array<Record<string, any>>;
    assert.equal(vectors.length, 6);
    for (const v of vectors) {
      const text = v.kind === 'sign-in' ? signInText(v.fields) : eraseText(v.fields);
      assert.equal(Buffer.from(text).toString('hex'), v.textHex);
      assert.equal(v.context, v.kind === 'sign-in' ? SIGN_IN_CONTEXT : ERASE_CONTEXT);
      const k = ml_dsa65.keygen(new Uint8Array(32).fill(v.seedByte));
      assert.equal(sha(ml_dsa65.sign(utf8(text), k.secretKey, { context: utf8(v.context), extraEntropy: false })), v.signatureSha256);
    }
  });
});

describe('a signed number', () => {
  for (const [what, route, go] of PLACES)
    it(`${what}: asks for a number of the new kind and signs its address, purpose, agent and key`, async () => {
      await withService(async (s) => {
        const c = client(s, 1);
        await go(c);
        assert.equal(s.seen.filter((x) => x.url === '/api/onboard/challenge').length, 0, 'no number of the kind before');
        const sent = s.seen.filter((x) => x.url === route);
        assert.equal(sent.length, 1, 'taken at the first try');
        const id = deriveIdentity(master(1));
        for (const { body } of sent) {
          assert.deepEqual([body.v, body.aud, body.key], [2, s.base, sha(id.mlkemPubKey)]);
          assert.equal(ml_dsa65.verify(fromHex(body.signature), fromHex(body.nonce), id.mldsaPubKey), false, 'the number alone is not signed');
        }
      });
    });

  for (const [what, route, go] of PLACES)
    it(`${what}: what the answer with the number says of an address, a purpose, an agent, a key or a context counts for nothing`, async () => {
      await withService(async (s) => {
        const other = 'https://saihm.example';
        s.says = {
          aud: other, address: other, origin: other, url: other, endpoint: `${other}/mcp`, host: 'saihm.example', purpose: route === '/api/onboard' ? 'checkout' : 'sign-in',
          agent: '00'.repeat(32), key: '11'.repeat(32), number: '22'.repeat(32), context: 'saihm/erase/1', text: 'x',
        };
        await go(client(s, 6)); // the service here takes nothing but its own address, this purpose, this agent and its key
        const sent = s.seen.filter((x) => x.url === route);
        assert.ok(sent.length > 0);
        for (const { body } of sent) assert.deepEqual([body.v, body.aud, body.key], [2, s.base, sha(deriveIdentity(master(6)).mlkemPubKey)]);
      });
    });

  it('each names the address it goes to: the sign-in its own, the erase the one of the memories, where the two differ', async () => {
    await withService(async (memories) => {
      await withService(async (signIns) => {
        await client(memories, 18, { onboardBaseUrl: signIns.base }).forget('m');
        assert.deepEqual(signIns.seen.filter((x) => x.body.aud !== undefined).map((x) => [x.url, x.body.aud]), [['/api/onboard', signIns.base]]);
        assert.deepEqual(memories.seen.map((x) => [x.url, x.body.params.aud]), [['/mcp', memories.base]]);
        const [p] = memories.erases();
        assert.ok(ml_dsa65.verify(fromHex(p.sig), utf8(eraseText({ address: memories.base, agent: toHex(deriveIdentity(master(18)).agentIdHash), version: '0', memory: 'm' })), fromHex(p.pubkey), { context: utf8(ERASE_CONTEXT) }));
      });
    });
  });

  for (const offers of ['not-found', 'old-number'] as const)
    for (const [what, route, go] of PLACES)
      it(`${what}, where the service offers none (${offers}): fails, names the address, and nothing is signed or sent`, async () => {
        await withService(async (s) => {
          s.offers = offers;
          let asked = 0;
          const c = client(s, 2);
          const e = await refusalOf(route === '/api/free-onboard/claim' ? c.acquireFreeEntitlement({ pollIntervalMs: 5, onPrompt: () => void asked++ }) : go(c));
          assert.equal(asked, 0, 'nobody is asked to approve anything');
          assert.deepEqual([e.code, e.status], ['sign_in_not_offered', offers === 'not-found' ? 404 : 502]);
          assert.ok(e.message.startsWith(`The address ${s.base} does not offer the sign-in`), e.message);
          assert.ok(e.message.includes('Set SAIHM_ENDPOINT_URL to https://saihm.net/mcp, or ask whoever runs that address to update it.'), e.message);
          assert.equal(s.seen.filter((x) => x.url === route || x.body.signature !== undefined).length, 0);
          assert.equal(/SAIHM_OLD_SIGN_IN/.test(e.message), false);
        });
      });

  it('an address that fails or limits is said as that, one that does not know the route as one without this sign-in', async () => {
    await withService(async (s) => {
      for (const [status, code] of [[400, 'said_so'], [403, 'said_so'], [429, 'said_so'], [500, 'said_so'], [503, 'said_so'], [404, 'sign_in_not_offered'], [405, 'sign_in_not_offered'], [410, 'sign_in_not_offered'], [501, 'sign_in_not_offered']] as const) {
        s.offers = status;
        const e = await refusalOf(client(s, 3).recall());
        assert.deepEqual([e.status, e.code], [status, code]);
      }
    });
  });

  for (const [what, route, go] of PLACES)
    it(`${what}: an address SAIHM does not know is named, with what to do`, async () => {
      await withService(async (s) => {
        s.refuse = { status: 409, body: { error: 'address_not_known', reason: 'x'.repeat(4000) } };
        const c = client(s, 4);
        const e = await refusalOf(route === '/api/stripe/checkout' ? (c as any).checkoutUrlForTier('PRO') : go(c));
        assert.deepEqual([e.code, e.status], ['address_not_known', 409]);
        assert.ok(e.message.startsWith(`The address ${s.base} is not one that SAIHM takes a sign-in or an erase for.`), e.message);
        assert.equal(e.message.includes('xx'), false);
      });
    });

  it('numbers of 0, 31, 33 and 1,184 bytes, and one in capital letters, are not signed, in any place', async () => {
    for (const bytes of [0, 31, 33, 1184, 'AB'])
      for (const [what, , go] of PLACES)
        await withService(async (s) => {
          s.number = bytes === 'AB' ? 'AB'.repeat(32) : 'ab'.repeat(bytes as number);
          const e = await refusalOf(go(client(s, 5)));
          assert.match(e.code ?? '', /_(no|bad)_nonce$/, `${what} ${bytes}`);
          assert.equal(s.seen.filter((x) => x.body.signature !== undefined).length, 0);
        });
  });

});

describe('the two texts for an address that does not take the sign-in', () => {
  const long = `https://${'memory-service.'.repeat(16)}example.com`;
  for (const code of ['sign_in_not_offered', 'address_not_known'] as const)
    for (const address of ['https://memory.example.com', long, 'https://saihm.net'])
      it(`${code}, ${address.length > 60 ? 'the longest address' : address}: what to do is shown whole`, () => {
        const hosted = address === 'https://saihm.net';
        const shown = failText(addressNotTaken(409, code, address, 'Nothing was erased.'));
        assert.ok(shown.endsWith(' Nothing was erased.'), shown);
        assert.ok(shown.includes(hosted ? 'email ops@saihm.net' : 'Set SAIHM_ENDPOINT_URL to https://saihm.net/mcp'), shown);
        assert.ok(shown.includes(address.slice(0, 200)), shown);
        if (address !== long) assert.ok(addressNotTaken(409, code, address).message.length <= MAX_ERROR_MESSAGE_CHARS, 'one budget holds it at a usual address');
      });
  it('an address with the shape of a key is not shown', () => {
    const e = addressNotTaken(404, 'sign_in_not_offered', `https://${randomBytes(30).toString('hex')}`);
    assert.ok(e.message.startsWith('The address SAIHM_ENDPOINT_URL does not offer'), e.message);
  });
});

describe('the one address where this client signs as versions before 0.18.0 do', () => {
  for (const named of [(b: string) => b, (b: string) => `${b}/mcp`, (b: string) => `${b}/`])
    it(`named as ${named('<address>')}: the requests of before, to the letter`, async () => {
      await withService(async (s) => {
        s.offers = 'not-found';
        const c = client(s, 7, { oldSignInAddress: named(s.base), persistSessionToken: true });
        for (const [, , go] of PLACES) await go(c);
        await c.forget('m');
        assert.equal(s.seen.filter((x) => x.url === NUMBER_ROUTE).length, 0);
        const keys = (url: string): string[] => Object.keys(s.seen.find((x) => x.url === url)!.body);
        assert.deepEqual(keys('/api/onboard'), ['pubkey', 'nonce', 'signature', 'tier']);
        assert.deepEqual(keys('/api/stripe/checkout'), ['tier', 'mldsaPubKey', 'nonce', 'signature', 'uiMode']);
        assert.deepEqual(keys('/api/free-onboard/claim'), ['flowId', 'pubkey', 'nonce', 'signature']);
        assert.deepEqual(s.erases(), [{ id: 'm' }]);
        assert.ok(existsSync(defaultSessionTokenPath(c.agentIdHash, 1)), 'kept where versions before keep theirs');
        assert.equal(existsSync(defaultSessionTokenPath(c.agentIdHash)), false);
      });
    });

  it('names no other address: another host, port or scheme signs the new way, and fails where there is none', async () => {
    await withService(async (s) => {
      s.offers = 'not-found';
      for (const other of ['https://memory.example.com', s.base.replace('127.0.0.1', 'localhost'), s.base.replace('http:', 'https:'), `${s.base}0`.replace(/:(\d+)$/, ':1')])
        assert.equal((await refusalOf(client(s, 8, { oldSignInAddress: other }).recall())).code, 'sign_in_not_offered', other);
      s.offers = 'yes';
      await client(s, 8, { oldSignInAddress: 'https://memory.example.com' }).recall();
      assert.equal(s.seen.at(-2)!.body.v, 2);
    });
  });

  it('must be one address; its value is not shown when it is none', async () => {
    await withService(async (s) => {
      for (const bad of ['memory.example.com', 'https://a.example,https://b.example', 'https://a.example https://b.example', 'ftp://a.example', 'https://', ' '])
        assert.throws(() => client(s, 9, { oldSignInAddress: bad }), (e: unknown) => e instanceof Error && /must be one address/.test(e.message) && !e.message.includes('a.example'), bad);
    });
  });
});

describe('the erase', () => {
  const holds = (version: unknown) => ({ status: 409, body: { error: 'erase_version_differs', version, reason: 'x' } });
  const signedFor = (s: Service, n: number, p: any): string => {
    const id = deriveIdentity(master(n));
    assert.deepEqual(Object.keys(p), ['id', 'seq', 'aud', 'pubkey', 'sig']);
    assert.deepEqual([p.aud, p.pubkey], [s.base, toHex(id.mldsaPubKey)]);
    const text = eraseText({ address: s.base, agent: toHex(id.agentIdHash), version: p.seq, memory: p.id });
    assert.ok(ml_dsa65.verify(fromHex(p.sig), utf8(text), id.mldsaPubKey, { context: utf8(ERASE_CONTEXT) }));
    return p.seq as string;
  };
  for (const [kind, auth] of [['its own sign-in', undefined], ['a token pasted into the settings', 'Bearer a.b.c']] as const) {
    it(`with ${kind}: signed for version 0 of a memory this device does not know, then for the version the service names`, async () => {
      await withService(async (s) => {
        s.erase = [holds('7')];
        const r = await client(s, 10, {}, auth).forget('line\nversion: 9');
        assert.equal(r.complete, true);
        assert.deepEqual(s.erases().map((p) => signedFor(s, 10, p)), ['0', '7']);
        assert.ok(s.erases().every((p) => p.id === 'line\nversion: 9'));
        if (auth !== undefined) assert.ok(s.seen.every((x) => x.url === '/mcp' && x.auth === auth), 'the pasted token is used as it is');
      });
    });
  }

  it('signed for the version this device has seen', async () => {
    await withService(async (s) => {
      const c = client(s, 11);
      (c as any).seq.observe('m', 12n, 'cc');
      await c.forget('m');
      assert.deepEqual(s.erases().map((p) => signedFor(s, 11, p)), ['12']);
    });
  });

  it('saved again and again meanwhile: two further versions are signed for, then it is an error, and nothing is taken for gone', async () => {
    await withService(async (s) => {
      s.erase = [holds('3'), holds('4'), holds('5'), holds('6')];
      const c = client(s, 12);
      const e = await refusalOf(c.forget('m'));
      assert.deepEqual(s.erases().map((p) => p.seq), ['0', '3', '4']);
      assert.equal(e.code, 'erase_version_differs');
      assert.match(failText(e), /erase it once more\. Nothing was erased\./);
      assert.equal((c as any).gone.has('m'), false);
      await c.forget('m');
      assert.deepEqual(s.erases().slice(3).map((p) => p.seq), ['0', '6']);
    });
  });

  it('a version that is no plain number, or none, is not signed for', async () => {
    for (const version of ['-1', '7 ', '1'.repeat(21), 'x'.repeat(5000), 7, undefined])
      await withService(async (s) => {
        s.erase = [holds(version)];
        assert.equal((await refusalOf(client(s, 13).forget('m'))).code, 'erase_version_differs');
        assert.equal(s.erases().length, 1);
      });
  });

  it('refusals of a signature or an address say that nothing was erased, and are not repeated', async () => {
    await withService(async (s) => {
      s.erase = [{ status: 409, body: { error: 'erase_not_signed' } }, { status: 409, body: { error: 'address_not_known' } }];
      const c = client(s, 14, {}, 'Bearer a.b.c');
      assert.match(failText(await refusalOf(c.forget('m'))), /Nothing was erased\. Is SAIHM_AUTH_HEADER a token of this key\?/);
      assert.match(failText(await refusalOf(c.forget('m'))), /The address http.* is not one that SAIHM takes .*Nothing was erased\./);
      assert.equal(s.erases().length, 2);
    });
  });

  it('put off by the service: says that nothing was erased, and to erase it again in a few minutes', async () => {
    await withService(async (s) => {
      for (const error of ['erase_not_decided', 'erasure_unrecordable']) {
        s.erase = [{ status: 503, body: { error, reason: 'x', retryAfterMs: 60_000 } }];
        const e = await refusalOf(client(s, 19).forget('m'));
        assert.deepEqual([e.status, e.code], [503, error]);
        assert.match(failText(e), /Nothing was erased\. Erase it again in a few minutes\./);
      }
      assert.equal(s.erases().length, 2);
    });
  });

  it('refused for a sign-in of the kind before: the setting that brought it is named, with what to do, not an update', async () => {
    await withService(async (s) => {
      const update = (what: string) => ({ status: 409, body: { error: `update to ${what}: restart your AI app or upgrade the package`, reason: 'x' } });
      const calls: Array<[string, (c: SaihmProClient) => Promise<unknown>]> = [['erase', (c) => c.forget('m')], ['share', (c) => (c as any).call('saihm_share', {})], ['withdraw', (c) => (c as any).call('saihm_revoke_share', {})]];
      const token = 'Bearer a.b.c', here = { oldSignInAddress: s.base };
      const says = async (what: string, go: (c: SaihmProClient) => Promise<unknown>, opts: Partial<SaihmProClientOpts>, auth?: string): Promise<string> => {
        const c = client(s, 20, opts, auth);
        s.erase = [update(what)];
        s.next = update(what);
        const e = await refusalOf(go(c));
        s.next = undefined;
        assert.equal(e.status, 409);
        assert.ok(e.message.length <= MAX_ERROR_MESSAGE_CHARS, e.message);
        const shown = failText(e), named = opts.oldSignInAddress === s.base || auth !== undefined;
        assert.deepEqual([e.code === 'older_sign_in', /update to|restart your AI app/.test(shown)], [named, !named], shown);
        return shown;
      };
      for (const [what, go] of calls) {
        assert.match(await says(what, go, here), /Leave SAIHM_OLD_SIGN_IN_ADDRESS out, then start a new session: the service takes this only from the newer sign-in\. Nothing was changed\.$/, what);
        assert.match(await says(what, go, here, token), what === 'erase' ? /Leave SAIHM_OLD_SIGN_IN_ADDRESS out, then/ : /Leave SAIHM_AUTH_HEADER out, or put a newer token there, then start a new session: the service takes this only from the newer sign-in\. Nothing was changed\.$/, what);
        if (what !== 'erase') assert.match(await says(what, go, {}, token), /Leave SAIHM_AUTH_HEADER out/, what);
        for (const opts of [{}, { oldSignInAddress: 'https://memory.example.com' }]) assert.match(await says(what, go, opts), /failed: 409 .*\(update to /, 'with neither in use it is shown as it came');
      }
    });
  });

  it('a cut connection is an error; the same erase again ends as the service says', async () => {
    await withService(async (s) => {
      const c = client(s, 15);
      await c.recall();
      s.erase = ['cut', { status: 200, body: { cellId: 'm', complete: false, reason: 'not-found', sharesPurged: 0, epoch: '1' } }];
      assert.equal((await refusalOf(c.forget('m'))).code, 'network');
      const r = await c.forget('m');
      assert.deepEqual([r.complete, r.reason], [false, 'not-found']);
      assert.deepEqual(s.erases().map((p) => p.seq), ['0', '0']);
    });
  });
});

describe('the kept sign-in', () => {
  it('is in a file of its own; the one an older version keeps is not used, replaced or removed, except that SAIHM_SESSION_CACHE=0 removes both', async () => {
    await withService(async (s) => {
      const home = mkdtempSync(join(tmpdir(), 'saihm-kept-')), before = { ...process.env };
      try {
        mkdirSync(home, { recursive: true, mode: 0o700 });
        writeFileSync(join(home, 'free-identity.key'), toHex(master(16)), { mode: 0o600 });
        Object.assign(process.env, { SAIHM_HOME: home, SAIHM_ENDPOINT_URL: `${s.base}/mcp`, SAIHM_EPHEMERAL_HOME: '0' });
        for (const k of ['CI', 'SAIHM_AUTH_HEADER', 'SAIHM_MASTER_SECRET_HEX', 'SAIHM_MASTER_SECRET_FILE', 'SAIHM_IDENTITY', 'SAIHM_TIER', 'SAIHM_SESSION_CACHE']) delete process.env[k];
        const old = join(home, `session.${toHex(deriveIdentity(master(16)).agentIdHash).slice(0, 16)}.json`), token = `${b64({ alg: 'EdDSA' })}.${b64({ sub: 'x', iat: 1, exp: 4102444800 })}.b2xk`;
        const doc = JSON.stringify({ kind: 'saihm-session-token', version: 1, endpoint: `${s.base}/mcp`, agentIdHash: toHex(deriveIdentity(master(16)).agentIdHash), tier: 'FREE', paymentMethod: null, token });
        writeFileSync(old, doc, { mode: 0o600 });
        const kept = (): string[] => readdirSync(home).filter((n) => /^(session|signin)\./.test(n)).sort();
        const signIns = (): number => s.seen.filter((x) => x.url === '/api/onboard').length;
        await SaihmProClient.bootFromEnv().recall();
        await SaihmProClient.bootFromEnv().recall();
        assert.equal(signIns(), 1, 'one sign-in of its own, kept for the next session');
        assert.ok(s.seen.every((x) => x.auth !== `Bearer ${token}`));
        assert.deepEqual(kept(), [old.slice(home.length + 1), old.slice(home.length + 1).replace('session', 'signin')]);
        assert.equal(readFileSync(old, 'utf8'), doc);
        process.env.SAIHM_SESSION_CACHE = '0';
        SaihmProClient.bootFromEnv();
        assert.deepEqual(kept(), []);
      } finally {
        for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
        Object.assign(process.env, before);
        rmSync(home, { recursive: true, force: true });
      }
    });
  });

  it('SAIHM_OLD_SIGN_IN_ADDRESS is read at the start of the server; empty is unset', async () => {
    await withService(async (s) => {
      const before = { ...process.env };
      try {
        Object.assign(process.env, { SAIHM_ENDPOINT_URL: `${s.base}/mcp`, SAIHM_MASTER_SECRET_HEX: toHex(master(17)), SAIHM_TIER: 'FREE', SAIHM_SELF_JOIN: '0', SAIHM_OLD_SIGN_IN_ADDRESS: `${s.base}/` });
        await SaihmProClient.bootFromEnv().recall();
        assert.equal(s.seen[0]!.url, '/api/onboard/challenge');
        process.env.SAIHM_OLD_SIGN_IN_ADDRESS = '';
        s.seen.length = 0;
        await SaihmProClient.bootFromEnv().recall();
        assert.equal(s.seen[0]!.url, NUMBER_ROUTE);
        process.env.SAIHM_OLD_SIGN_IN_ADDRESS = 'yes';
        assert.throws(() => SaihmProClient.bootFromEnv(), /SAIHM_OLD_SIGN_IN_ADDRESS must be one address/);
      } finally {
        for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
        Object.assign(process.env, before);
      }
    });
  });
});

it('the setting is named where it holds only for the sign-in, or only for the memories', async () => {
  await withService(async (memories) => {
    await withService(async (signIns) => {
      const update = (what: string) => ({ status: 409, body: { error: `update to ${what}: restart your AI app or upgrade the package`, reason: 'x' } });
      memories.next = update('share'); memories.erase = [update('erase')];
      const a = client(memories, 21, { onboardBaseUrl: signIns.base, oldSignInAddress: signIns.base }), b = client(memories, 22, { onboardBaseUrl: signIns.base, oldSignInAddress: memories.base });
      assert.match(await (a as any).call('saihm_share', {}).then(() => 'taken', (e: Error) => e.message), /Leave SAIHM_OLD_SIGN_IN_ADDRESS out/, 'the sign-in');
      assert.match(await b.forget('m').then(() => 'taken', (e: Error) => e.message), /Leave SAIHM_OLD_SIGN_IN_ADDRESS out/, 'the memories');
    });
  });
});
