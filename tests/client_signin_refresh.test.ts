/**
 * Sign-in refresh timed by the token's own life (0.16.0). A fresh sign-in is refreshed shortly before `exp - iat` has
 * passed on this computer's clock, so a clock that is wrong by up to an hour either way neither signs in on every call
 * (a fast clock timed by `exp` alone refreshed at once) nor keeps using an expired token (a slow one). A pooled token
 * shorter than an hour is refreshed before it expires the same way.
 *
 * THE RIG simulates the clocks: the stub bridge keeps the server's time and the client reads `Date.now()`, set to the
 * server's time plus a skew. One memory call a minute for 180 minutes, at every skew from -60 to +60 minutes in steps
 * of 5; the bridge issues tokens carrying `iat` and `exp`, refuses an expired one at /mcp (401), and applies the edge's
 * sign-in limit as measured on 2026-11-28 (1,200 requests an hour per address over /api/onboard*, a sliding hour, a
 * refusal not counted). Scenario 3 reproduces 0.15.0's R4 measurement of this design ("rel"): a server that names a
 * plan and refuses it at every sign-in costs 4 FREE onboards and 4 refused paid ones per 3 hours, [2,1,1] by hour, at
 * every skew. Against a local stub only.
 * Runner: npx tsx --test tests/client_signin_refresh.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { SaihmProClient } from '../src/client.js';

const EDGE_LIMIT_PER_HOUR = 1200;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);
const SKEWS = Array.from({ length: 25 }, (_, i) => (i - 12) * 5);
const b64url = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

interface Rig {
  base: string;
  /** The server's clock (ms). */
  now: number;
  ttlS: number;
  /** FREE answers name this paid plan, and a paid sign-in on it is refused. */
  namesRefusedPlan: boolean;
  /** Each POST /api/onboard: the tier and the server's minute. */
  onboards: Array<{ tier: string; minute: number; refused: boolean }>;
  /** Server times of every /api/onboard* request the edge counted. */
  edge: number[];
  /** 401s for an expired token at /mcp. */
  expired: number;
  limited: number;
  close: () => Promise<void>;
}

async function rig(ttlS: number, namesRefusedPlan: boolean): Promise<Rig> {
  const r = { now: T0, ttlS, namesRefusedPlan, onboards: [], edge: [], expired: 0, limited: 0 } as unknown as Rig;
  const server: Server = createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0]!;
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}): void => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (url.startsWith('/api/onboard')) {
        const recent = r.edge.filter((t) => t > r.now - HOUR);
        if (recent.length >= EDGE_LIMIT_PER_HOUR) {
          r.limited++;
          return send(429, undefined, { 'retry-after': '60' });
        }
        r.edge.push(r.now);
      }
      if (req.method === 'GET' && url === '/api/onboard/challenge') return send(200, { nonce: randomBytes(32).toString('hex') });
      if (req.method === 'POST' && url === '/api/onboard') {
        const tier = String((JSON.parse(raw || '{}') as { tier?: unknown }).tier);
        const minute = Math.round((r.now - T0) / 60_000);
        const iat = Math.floor(r.now / 1000);
        const jwt = `${b64url({ alg: 'EdDSA' })}.${b64url({ tier, iat, exp: iat + r.ttlS })}.${randomBytes(8).toString('base64url')}`;
        if (tier === 'FREE') {
          r.onboards.push({ tier, minute, refused: false });
          return send(201, { jwt, ...(r.namesRefusedPlan ? { paid: { tier: 'PRO', paymentMethod: 'stripe' } } : {}) });
        }
        r.onboards.push({ tier, minute, refused: true });
        return send(401, { error: 'verification_failed', reason: 'no_active_subscription' });
      }
      if (req.method === 'POST' && url === '/mcp') {
        const auth = String(req.headers.authorization ?? '');
        let exp = 0;
        try {
          exp = (JSON.parse(Buffer.from(auth.slice(7).split('.')[1] ?? '', 'base64url').toString()) as { exp: number }).exp;
        } catch {
          /* not a token */
        }
        if (exp * 1000 <= r.now) {
          r.expired++;
          return send(401, { error: 'invalid_token' });
        }
        return send(200, { agentIdHashHex: 'x', tier: 'FREE', activeShardCount: 0, activeSharingContracts: 0, bfsi: 0.5, snapshotEpoch: '1', custody: 'SAIHM' });
      }
      return send(404, { error: 'not_found' });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  r.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  r.close = () => new Promise<void>((done) => server.close(() => done()));
  return r;
}

interface Run {
  skew: number;
  freeOnboards: number;
  paidByHour: number[];
  expired: number;
  failed: number;
  limited: number;
  /** The most /api/onboard* requests the edge counted in any hour. */
  edgePeakPerHour: number;
}

/** One call a minute for 180 minutes with this client's clock `skew` minutes off the server's. */
async function run(skew: number, ttlS: number, namesRefusedPlan: boolean): Promise<Run> {
  const r = await rig(ttlS, namesRefusedPlan);
  const realNow = Date.now;
  Date.now = () => r.now + skew * 60_000;
  let failed = 0;
  try {
    const c = new SaihmProClient(r.base + '/mcp', undefined, new Uint8Array(32).fill(0x2b), { tier: 'FREE', detectPlan: true });
    for (let m = 0; m < 180; m++) {
      r.now = T0 + m * 60_000;
      await c.status().catch(() => failed++);
    }
  } finally {
    Date.now = realNow;
    await r.close();
  }
  const edgePeakPerHour = Math.max(0, ...r.edge.map((t) => r.edge.filter((u) => u >= t && u < t + HOUR).length));
  const paid = r.onboards.filter((o) => o.tier !== 'FREE');
  return {
    skew,
    freeOnboards: r.onboards.filter((o) => o.tier === 'FREE').length,
    paidByHour: [0, 1, 2].map((h) => paid.filter((o) => o.minute >= h * 60 && o.minute < (h + 1) * 60).length),
    expired: r.expired,
    failed,
    limited: r.limited,
    edgePeakPerHour,
  };
}

test('an hour\'s token, clocks -60..+60 minutes off: one sign-in an hour, never an expired token, far under the edge limit', { timeout: 600_000 }, async () => {
  const runs: Run[] = [];
  for (const skew of SKEWS) runs.push(await run(skew, 3600, false));
  const off = runs.filter((x) => x.freeOnboards !== 4 || x.expired !== 0 || x.failed !== 0 || x.edgePeakPerHour > 4);
  assert.deepEqual(off, [], `per skew (minutes): ${JSON.stringify(runs.map((x) => [x.skew, x.freeOnboards, x.expired, x.edgePeakPerHour]))}`);
  assert.ok(Math.max(...runs.map((x) => x.edgePeakPerHour)) * 300 <= EDGE_LIMIT_PER_HOUR, 'room for 300 such agents behind one address');
});

test('a pooled token shorter than an hour (10 minutes) is refreshed before it expires, whatever the clock', { timeout: 600_000 }, async () => {
  const runs: Run[] = [];
  for (const skew of SKEWS) runs.push(await run(skew, 600, false));
  // Refreshed 60 seconds before each 10-minute life ends: every 9 minutes, 20 sign-ins in 180 minutes.
  const off = runs.filter((x) => x.expired !== 0 || x.failed !== 0 || x.freeOnboards !== 20);
  assert.deepEqual(off, [], `per skew (minutes): ${JSON.stringify(runs.map((x) => [x.skew, x.freeOnboards, x.expired, x.failed]))}`);
});

test('0.15.0 R4 "rel" reproduces: a plan named and refused at every sign-in costs 4 FREE and 4 paid onboards per 3 hours, [2,1,1], at every skew', { timeout: 600_000 }, async () => {
  const runs: Run[] = [];
  for (const skew of SKEWS) runs.push(await run(skew, 3600, true));
  const off = runs.filter((x) => x.freeOnboards !== 4 || x.paidByHour.join() !== '2,1,1' || x.failed !== 0 || x.expired !== 0);
  assert.deepEqual(off, [], `per skew (minutes): ${JSON.stringify(runs.map((x) => [x.skew, x.freeOnboards, x.paidByHour.join('/'), x.failed]))}`);
});
