// The Enterprise rig (0.16.0, P56(a)): an offline stub of the onboarding bridge for a company Enterprise plan's agent,
// with no bridge code and no billing store (so no ENTERPRISE_STORE_PATH is read or written). States, as the bridge
// answers them: `pre-slot` - a key no slot holds yet: a FREE sign-in is refused 401 no_free_entitlement with no `paid`;
// `slot` - a usable slot: the FREE refusal names the plan (`paid`, the pool advisory) and a sign-in on ENTERPRISE gets
// a token with a `pool` claim; `retail` - a plan bought with the key: a FREE sign-in is refused naming PRO, and PRO
// signs in. It also answers /api/stripe/config (the billing portal address, settable) and /api/stripe/checkout (a 409
// of the shape set), counts every free device-flow request, and serves /mcp from the token it was given.
// Not a test file: the tests that use it import it.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';

export type RigState = 'pre-slot' | 'slot' | 'retail';
export type Checkout409 = 'retail' | 'assigned' | 'owner' | 'none';

export interface Rig {
  base: string;
  state: RigState;
  /** What /api/stripe/config names as portalLoginUrl; undefined omits it; 'fail' answers 500. */
  portal: string | undefined | 'fail';
  checkout409: Checkout409;
  /** How a plan bought with the key is paid (`retail`), as a FREE refusal and a 409 name it, and the 409's reason. */
  paidThrough: string;
  heldReason: string;
  /** The pool claim's period end, as the bridge writes it (epoch seconds). */
  periodEndS: number;
  /** Every request, as `METHOD path`. */
  log: string[];
  /** The tier of each POST /api/onboard, in order. */
  onboards: string[];
  /** What each POST /api/onboard sent besides its nonce and signature: the key, tier and payment method. */
  sent: string[];
  deviceFlow: () => number;
  close: () => Promise<void>;
}

const b64url = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

export async function enterpriseRig(state: RigState): Promise<Rig> {
  const r = { state, portal: undefined, checkout409: 'none', paidThrough: 'stripe', heldReason: 'This key already has a plan.', periodEndS: 1798761600, log: [], onboards: [], sent: [] } as unknown as Rig;
  const token = (tier: string, pool: boolean): string => {
    const iat = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = { tier, iat, exp: iat + 3600 };
    if (pool) claims.pool = { slotId: 'f'.repeat(32), periodStart: iat - 86400, periodEnd: r.periodEndS, quotaPpm: 500000 };
    return `${b64url({ alg: 'EdDSA' })}.${b64url(claims)}.${randomBytes(8).toString('base64url')}`;
  };
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '';
    r.log.push(`${req.method} ${url}`);
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let b: Record<string, unknown> = {};
      try {
        b = JSON.parse(raw || '{}') as Record<string, unknown>;
      } catch {
        /* not JSON */
      }
      if (url.startsWith('/api/free-onboard/')) return send(503, { error: 'not_in_this_rig' });
      if (req.method === 'GET' && url === '/api/onboard/challenge?v=2') return send(200, { v: 2, nonce: randomBytes(32).toString('hex') });
      if (req.method === 'POST' && url === '/api/onboard') {
        const tier = String(b.tier);
        r.onboards.push(tier);
        r.sent.push(JSON.stringify([b.pubkey, b.tier, b.paymentMethod ?? null]));
        const refuse = (reason: string, paid?: unknown): void =>
          send(401, { error: 'verification_failed', reason, ...(paid === undefined ? {} : { paid }) });
        if (tier === 'FREE') {
          if (r.state === 'pre-slot') return refuse('no_free_entitlement');
          if (r.state === 'slot') return refuse('no_free_entitlement', { tier: 'ENTERPRISE', paymentMethod: 'stripe' });
          return refuse('no_free_entitlement', { tier: 'PRO', paymentMethod: r.paidThrough });
        }
        if (r.state === 'slot' && tier === 'ENTERPRISE') return send(201, { jwt: token('ENTERPRISE', true) });
        if (r.state === 'retail' && tier === 'PRO') return send(201, { jwt: token('PRO', false) });
        return refuse('no_active_subscription');
      }
      if (req.method === 'GET' && url === '/api/stripe/config') {
        if (r.portal === 'fail') return send(500, { error: 'busy' });
        return send(200, { publishableKey: 'pk_rig', ...(r.portal === undefined ? {} : { portalLoginUrl: r.portal }) });
      }
      if (req.method === 'POST' && url === '/api/stripe/checkout') {
        if (r.checkout409 === 'retail') return send(409, { error: 'already_subscribed', reason: r.heldReason, tier: 'PRO', paymentMethod: r.paidThrough });
        if (r.checkout409 === 'assigned') return send(409, { error: 'already_subscribed', reason: 'This key is an agent in a company plan.' });
        if (r.checkout409 === 'owner') return send(409, { error: 'already_subscribed', reason: 'This key manages a company plan.' });
        return send(200, { url: `https://checkout.stripe.test/session/${String(b.tier)}` });
      }
      if (req.method === 'POST' && url === '/mcp') {
        const auth = String(req.headers.authorization ?? '');
        let tier = 'FREE';
        try {
          tier = (JSON.parse(Buffer.from(auth.slice(7).split('.')[1] ?? '', 'base64url').toString()) as { tier: string }).tier;
        } catch {
          /* not ours */
        }
        return send(200, { agentIdHashHex: 'x', tier, activeShardCount: 0, activeSharingContracts: 0, bfsi: 0.5, snapshotEpoch: '1', custody: 'SAIHM' });
      }
      return send(404, { error: 'not_found' });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  r.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  r.deviceFlow = () => r.log.filter((l) => l.includes('/api/free-onboard/')).length;
  r.close = () =>
    new Promise<void>((done) => {
      server.closeAllConnections?.();
      server.close(() => done());
    });
  return r;
}
