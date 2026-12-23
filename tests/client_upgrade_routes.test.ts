/**
 * The routes to a plan (0.16.0). `upgrade` buys PRO or PRO_FAST only: ENTERPRISE and ENTERPRISE_FAST are plans a
 * company's plan owner adds an agent to, which the service never sells at a checkout, so they are refused before any
 * request, while a plan of either name is still followed when the server reports it. `join` on the FREE plan (with
 * SAIHM_TIER unset the self-join default makes it FREE) sent a checkout for FREE and got 400 bad_tier; it now answers
 * before any request with the command for each route. Against a local stub only.
 * Runner: npx tsx --test tests/client_upgrade_routes.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SaihmProClient, SaihmEndpointError } from '../src/client.js';
import { failText, MAX_ERROR_MESSAGE_CHARS } from '../src/render_fence.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TSX = resolve(ROOT, 'node_modules/.bin/tsx');
const SERVER = resolve(ROOT, 'src/server.ts');
const pexec = promisify(execFile);
const b64url = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

interface Stub {
  base: string;
  /** Every request, as `METHOD path`. */
  requests: string[];
  /** The tier of each checkout requested. */
  checkouts: string[];
  /** Sent as `paid` on FREE sign-in answers when set. */
  paid?: { tier: string; paymentMethod: string };
  close: () => Promise<void>;
}

async function stub(): Promise<Stub> {
  const s = { requests: [], checkouts: [] } as unknown as Stub;
  const server: Server = createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0]!;
    s.requests.push(`${req.method} ${url}`);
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
      if (req.method === 'GET' && url === '/api/onboard/challenge') return send(200, { nonce: randomBytes(32).toString('hex') });
      if (req.method === 'POST' && url === '/api/stripe/checkout') {
        s.checkouts.push(String(b.tier));
        if (b.tier !== 'PRO' && b.tier !== 'PRO_FAST') return send(400, { error: 'bad_tier' });
        return send(200, { url: `https://checkout.stripe.test/session/${String(b.tier)}` });
      }
      if (req.method === 'POST' && url === '/api/onboard') {
        const tier = String(b.tier);
        const jwt = `${b64url({ alg: 'EdDSA' })}.${b64url({ tier, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
        if (tier === 'FREE') return send(201, { jwt, ...(s.paid ? { paid: s.paid } : {}) });
        if (s.paid?.tier === tier) return send(201, { jwt });
        return send(401, { error: 'verification_failed', reason: 'no_active_subscription' });
      }
      if (req.method === 'POST' && url === '/mcp') {
        return send(200, { agentIdHashHex: 'x', tier: 'x', activeShardCount: 0, activeSharingContracts: 0, bfsi: 0.5, snapshotEpoch: '1', custody: 'SAIHM' });
      }
      return send(404, { error: 'not_found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  s.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  s.close = () => new Promise<void>((r) => server.close(() => r()));
  return s;
}

const master = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

for (const target of ['ENTERPRISE', 'ENTERPRISE_FAST'] as const) {
  test(`upgrade ${target}: refused before any request; the error lists PRO and PRO_FAST only and names the Enterprise route`, async () => {
    const s = await stub();
    try {
      const c = new SaihmProClient(s.base + '/mcp', undefined, master(41), { tier: 'FREE' });
      const e = await c.requestUpgradeUrl(target).then(() => undefined, (x: unknown) => x);
      assert.ok(e instanceof SaihmEndpointError && e.code === 'bad_upgrade_tier', String(e));
      assert.deepEqual(s.requests, [], 'zero requests');
      const shown = failText(e);
      assert.match(shown, /\(PRO, PRO_FAST\)/);
      assert.ok(!/ENTERPRISE_FAST[,)]|ENTERPRISE,/.test(shown.split('; got')[0]!), 'no Enterprise plan is offered as a target');
      assert.match(shown, /A company Enterprise plan needs no join: its owner adds your agent ID to a slot\.$/);
    } finally {
      await s.close();
    }
  });
}

test('upgrade PRO and PRO_FAST still reach a checkout', async () => {
  for (const target of ['PRO', 'PRO_FAST']) {
    const s = await stub();
    try {
      const c = new SaihmProClient(s.base + '/mcp', undefined, master(42), { tier: 'FREE' });
      assert.equal(await c.requestUpgradeUrl(target), `https://checkout.stripe.test/session/${target}`);
      assert.deepEqual(s.checkouts, [target]);
    } finally {
      await s.close();
    }
  }
});

test('an ENTERPRISE_FAST plan the server reports is still detected and followed', async () => {
  const s = await stub();
  s.paid = { tier: 'ENTERPRISE_FAST', paymentMethod: 'stripe' };
  try {
    const c = new SaihmProClient(s.base + '/mcp', undefined, master(43), { tier: 'FREE', detectPlan: true });
    await c.status();
    assert.deepEqual({ tier: c.plan?.tier, from: c.plan?.source }, { tier: 'ENTERPRISE_FAST', from: 'server' });
    assert.ok(s.requests.filter((r) => r === 'POST /api/onboard').length >= 2, 'a FREE sign-in, then one on the plan it named');
  } finally {
    await s.close();
  }
});

test('join on the FREE plan: answered before any request, with the command for each route, whole within the error budget', async () => {
  const s = await stub();
  try {
    const c = new SaihmProClient(s.base + '/mcp', undefined, master(44), { tier: 'FREE' });
    const e = await c.requestCheckoutUrl().then(() => undefined, (x: unknown) => x);
    assert.ok(e instanceof SaihmEndpointError && e.code === 'not_paid_tier', String(e));
    assert.deepEqual(s.requests, [], 'zero requests: no checkout for FREE');
    const msg = (e as SaihmEndpointError).message;
    for (const route of ['free-join', 'upgrade PRO', 'Stablecoin: email ops@saihm.net', 'Enterprise plan']) {
      assert.ok(msg.includes(route), `names ${route}`);
    }
    assert.ok(!msg.includes('SAIHM_PAYMENT_METHOD'), 'no setting signs this client in on a stablecoin plan (0.17.0)');
    assert.ok(msg.length <= MAX_ERROR_MESSAGE_CHARS, `${msg.length} characters`);
    assert.ok(failText(e).endsWith(msg), 'rendered whole, never cut');
  } finally {
    await s.close();
  }
});

test('join with SAIHM_TIER=PRO by card still requests its checkout', async () => {
  const s = await stub();
  try {
    const c = new SaihmProClient(s.base + '/mcp', undefined, master(45), { tier: 'PRO', paymentMethod: 'stripe' });
    assert.equal(await c.requestCheckoutUrl(), 'https://checkout.stripe.test/session/PRO');
    assert.deepEqual(s.checkouts, ['PRO']);
  } finally {
    await s.close();
  }
});

test('the `join` command with SAIHM_TIER unset (the self-join default makes it FREE) exits 1 with the routes and sends no checkout', { timeout: 60_000 }, async () => {
  const s = await stub();
  const home = mkdtempSync(join(tmpdir(), 'saihm-join-free-'));
  try {
    writeFileSync(join(home, 'free-identity.key'), Buffer.from(master(46)).toString('hex'), { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SAIHM_HOME: home, SAIHM_ENDPOINT_URL: s.base + '/mcp', SAIHM_EPHEMERAL_HOME: '0' };
    for (const k of ['SAIHM_TIER', 'SAIHM_PAYMENT_METHOD', 'SAIHM_MASTER_SECRET_HEX', 'SAIHM_MASTER_SECRET_FILE', 'SAIHM_IDENTITY', 'SAIHM_IDENTITY_PASSPHRASE', 'SAIHM_SELF_JOIN', 'SAIHM_AUTH_HEADER']) delete env[k];
    const r = await pexec(TSX, [SERVER, 'join'], { cwd: ROOT, env, timeout: 50_000 }).then(
      () => ({ code: 0, stderr: '' }),
      (x: { code?: number; stderr?: string }) => ({ code: x.code ?? -1, stderr: x.stderr ?? '' }),
    );
    assert.equal(r.code, 1);
    assert.match(r.stderr, /SAIHM error \[not_paid_tier\]/);
    assert.match(r.stderr, /free-join/);
    assert.deepEqual(s.checkouts, [], 'no checkout was requested');
  } finally {
    await s.close();
    rmSync(home, { recursive: true, force: true });
  }
});
