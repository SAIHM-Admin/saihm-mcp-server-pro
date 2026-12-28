/**
 * A plan that ended, and how it is renewed (0.17.0, N31). Every text that says a plan ended names a way to renew it that
 * works: `upgrade <PLAN>` prints a card checkout link for the same key, whatever SAIHM_TIER is set to, or
 * ops@saihm.net; a company Enterprise plan is its owner's to renew, never a checkout. Before 0.17.0, `upgrade` was
 * refused wherever the settings named a paid plan, as the settings the join page gives do. An active plan is still
 * never bought twice, and what a client on the FREE plan sends is unchanged.
 *
 * The command names the key it is for, and refuses in a terminal that holds another one or none; "ended" is said only
 * after an answer that names no plan; the plan that ended is kept on this device and said until a plan is found; and a
 * key known to have had a plan is asked about a renewal before it is given a link.
 *
 * The stub answers as the hosted service does: a FREE sign-in names an active card, PayPal or Paystack plan (`paid`), never
 * a stablecoin one; a plan that ended is refused `no_active_subscription`; a stablecoin sign-in without a payment hash,
 * which this client never sends, is refused `bad_tx_format`; a checkout for a key that holds a plan answers 409.
 * Runner: npx tsx --test tests/client_renewal.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SaihmProClient, SaihmEndpointError, writeEnterpriseMark, type SaihmProClientOpts } from '../src/client.js';
import { PlanFile } from '../src/plan-file.js';
import { generatePassphrase, sealIdentityToken } from '../src/identity-token.js';
import { failText, labelSafe, safeField, MAX_ERROR_MESSAGE_CHARS, MAX_JOIN_FIELD_CHARS } from '../src/render_fence.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TSX = join(ROOT, 'node_modules/.bin/tsx');
const SERVER = join(ROOT, 'src/server.ts');
const PORTAL = 'https://billing.stripe.com/p/login/test_1';
const b64url = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

interface Plan {
  tier: string;
  paymentMethod: string;
}
interface Service {
  base: string;
  /** The plans the key holds now. */
  active: Plan[];
  freeEntitled: boolean;
  /** The next answers to a sign-in on this tier: an HTTP status, 'cut' for a dropped connection, or the reason of a refusal. */
  fail: { tier: string; how: number | string } | undefined;
  /** The service names the active plan and refuses to sign in on it. */
  refusing: boolean;
  /** A memory call is refused, 429 with this error: true, the free allowance is used up. */
  usedUp: boolean | string;
  /** A slot in a company Enterprise plan: its sign-ins (with a plan's name, those on it) carry the slot, and a checkout for its key is refused. */
  slot: boolean | string;
  /** Every request but the challenges, as what the service acts on: `onboard TIER/method` or `checkout TIER`. */
  sent: string[];
  /** The keys each checkout body carried. */
  checkoutKeys: string[][];
  close: () => Promise<void>;
}

async function service(init: Partial<Service> = {}): Promise<Service> {
  const s = { active: [], freeEntitled: true, slot: false, refusing: false, usedUp: false, sent: [], checkoutKeys: [], ...init } as unknown as Service;
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '';
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const b = JSON.parse(raw || '{}') as Record<string, string>;
      const refuse = (reason: string, extra = {}): void => send(401, { error: 'verification_failed', reason, ...extra });
      const paid = s.active[0];
      if (url === '/api/onboard/challenge?v=2') return send(200, { v: 2, nonce: randomBytes(32).toString('hex') });
      if (url === '/api/onboard') {
        s.sent.push(`onboard ${b.tier}/${b.paymentMethod ?? '-'}`);
        const how = s.fail?.tier === b.tier ? s.fail.how : undefined;
        if (how === 'cut') return void req.socket.destroy();
        if (typeof how === 'string') return refuse(how, paid ? { paid } : {});
        if (how !== undefined) return send(how, { error: 'busy' });
        const iat = Math.floor(Date.now() / 1000);
        const jwt = `${b64url({ alg: 'EdDSA' })}.${b64url({ tier: b.tier, iat, exp: iat + 3600, ...((s.slot === true && b.tier !== 'FREE') || s.slot === b.tier ? { pool: { periodEnd: iat + 9e5 } } : {}) })}.s`;
        if (b.tier === 'FREE') return s.freeEntitled ? send(201, { jwt, ...(paid ? { paid } : {}) }) : refuse('no_free_entitlement', paid ? { paid } : {});
        if (b.paymentMethod === 'stablecoin') return refuse('bad_tx_format');
        return !s.refusing && s.active.some((p) => p.tier === b.tier && p.paymentMethod === b.paymentMethod) ? send(201, { jwt }) : refuse('no_active_subscription');
      }
      if (url === '/api/stripe/config') return send(200, { portalLoginUrl: PORTAL });
      if (url === '/api/stripe/checkout') {
        s.sent.push(`checkout ${b.tier}`);
        s.checkoutKeys.push(Object.keys(b).sort());
        if (s.slot) return send(409, { error: 'already_subscribed', reason: 'This key is in an Enterprise plan; ask its plan owner.' });
        if (paid) return send(409, { error: 'already_subscribed', reason: 'This key already has a plan.', ...paid });
        return send(200, { url: `https://checkout.stripe.test/${b.tier}` });
      }
      if (url === '/mcp' && s.usedUp) return send(429, { error: s.usedUp === true ? 'quota_hard_cap' : s.usedUp });
      if (url === '/mcp') return send(200, { agentIdHashHex: 'x', tier: 'x', activeShardCount: 0, activeSharingContracts: 0, bfsi: 0.5, snapshotEpoch: '1', custody: 'SAIHM' });
      return send(404, { error: 'not_found' });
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

const SETTINGS = 'HOME SAIHM_HOME SAIHM_ENDPOINT_URL SAIHM_EPHEMERAL_HOME SAIHM_MASTER_SECRET_HEX SAIHM_MASTER_SECRET_FILE SAIHM_TIER SAIHM_PAYMENT_METHOD SAIHM_SELF_JOIN SAIHM_IDENTITY SAIHM_IDENTITY_PASSPHRASE SAIHM_AUTH_HEADER SAIHM_STATE_DIR SAIHM_UPGRADE_TIER'.split(' ');
const KEY = 'a7'.repeat(32);
const ID = new SaihmProClient('https://saihm.net/mcp', undefined, Buffer.from(KEY, 'hex'), { tier: 'FREE' }).agentIdHash;
/** Run `fn` in a fresh home that holds {@link KEY}, with only these SAIHM_* settings; the environment is restored after. */
async function at(s: Service, env: Record<string, string>, fn: (home: string) => Promise<void>): Promise<void> {
  const saved = SETTINGS.map((k) => [k, process.env[k]] as const);
  const home = mkdtempSync(join(tmpdir(), 'saihm-renew-'));
  for (const k of SETTINGS) delete process.env[k];
  Object.assign(process.env, { HOME: home, SAIHM_HOME: home, SAIHM_ENDPOINT_URL: s.base + '/mcp', SAIHM_EPHEMERAL_HOME: '0', ...env });
  writeFileSync(join(home, 'free-identity.key'), KEY, { mode: 0o600 });
  try {
    await fn(home);
  } finally {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(home, { recursive: true, force: true });
    await s.close();
  }
}
const refusal = async (p: Promise<unknown>): Promise<SaihmEndpointError> => {
  const e = await p.then(() => undefined, (x: unknown) => x);
  assert.ok(e instanceof SaihmEndpointError, `a refusal was expected: ${String(e)}`);
  return e;
};
/** The CLI, with the environment `at` set. */
const run = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((done) => execFile(TSX, [SERVER, ...args], { cwd: ROOT, env: process.env, timeout: 50_000 }, (e, stdout, stderr) => done({ code: e ? Number(e.code ?? -1) : 0, stdout, stderr })));
/** The `upgrade` client: the one the command builds. */
const upgrader = (): SaihmProClient => SaihmProClient.bootFromEnv({ savedPlan: false });
const planFile = (home: string): PlanFile => new PlanFile(join(home, `plan.${ID.slice(0, 16)}.json`), ID);
/** Save `tier` as the plan found from the server, as an earlier session would have. */
const savePlan = (home: string, tier: string, paymentMethod = 'stripe'): void => assert.ok(planFile(home).keep({ tier, paymentMethod }));
/** `fn` with this process's clock `minutes` ahead: a sign-in, or an answer kept for an hour, is then out of date. */
async function later<T>(minutes: number, fn: () => Promise<T>): Promise<T> {
  const now = Date.now;
  Date.now = () => now() + minutes * 60_000;
  try {
    return await fn();
  } finally {
    Date.now = now;
  }
}
/** The settings an identity token gives, carrying `plan`. */
const tokenOf = (tier: string, paymentMethod?: string): Record<string, string> => {
  const passphrase = generatePassphrase();
  return { SAIHM_IDENTITY: sealIdentityToken({ secretHex: KEY, tier, ...(paymentMethod ? { paymentMethod } : {}) }, ID, passphrase), SAIHM_IDENTITY_PASSPHRASE: passphrase };
};

const COMMAND = (plan: string): string => `npx -y @saihm/mcp-server-pro upgrade ${plan} ${ID.slice(0, 16)}`;
const RENEW = (plan: string): string =>
  `this key's ${plan} plan ended or was not found. To renew, run ${COMMAND(plan)} for a checkout link, or email ops@saihm.net. Enterprise plan: ask its owner.`;
const OWNER = "this key's company Enterprise plan ended or was not found. Its owner renews it: ask them, or email ops@saihm.net.";
const NOT_KNOWN =
  'SAIHM cannot sign in (no_active_subscription): the plan set here was refused, and which plan this key has could not be checked. Try again in a few minutes. If it goes on, check SAIHM_TIER and SAIHM_PAYMENT_METHOD, or email ops@saihm.net.';
const whole = (e: SaihmEndpointError): void => assert.equal(failText(e), `SAIHM error [${e.code}] (status ${e.status}): ${e.message}`, `nothing cut: ${e.message.length} characters`);

// ---- the command ----

const PAID_SETTINGS: [string, Record<string, string>, string][] = [
  ['PRO by card', { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, 'PRO/stripe'],
  ['PRO by Paystack', { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'paystack' }, 'PRO/paystack'],
  ['PRO_FAST by PayPal', { SAIHM_TIER: 'PRO_FAST', SAIHM_PAYMENT_METHOD: 'paypal' }, 'PRO_FAST/paypal'],
];

for (const freeEntitled of [true, false]) {
  test(`upgrade renews a plan that ended with a paid plan named in the settings (${freeEntitled ? 'with' : 'no'} free plan): one sign-in on it, one FREE, one checkout`, async () => {
    for (const [what, env, own] of PAID_SETTINGS) {
      const s = await service({ freeEntitled });
      await at(s, env, async () => {
        assert.equal(await upgrader().requestUpgradeUrl('PRO'), 'https://checkout.stripe.test/PRO', what);
        assert.deepEqual(s.sent, [`onboard ${own}`, 'onboard FREE/-', 'checkout PRO'], what);
        assert.deepEqual(s.checkoutKeys, [['aud', 'key', 'mldsaPubKey', 'nonce', 'signature', 'tier', 'uiMode', 'v']], `${what}: the same checkout request as ever`);
      });
    }
  });
}

test('upgrade renews a plan carried by an identity token', async () => {
  const s = await service();
  await at(s, tokenOf('PRO', 'stripe'), async () => {
    assert.equal(await upgrader().requestUpgradeUrl('PRO'), 'https://checkout.stripe.test/PRO');
    assert.deepEqual(s.sent, ['onboard PRO/stripe', 'onboard FREE/-', 'checkout PRO']);
  });
});

test('a plan carried by an identity token, renewed by another payment method: the command, and then every refusal, say what to set, and that works', { timeout: 60_000 }, async () => {
  const s = await service();
  await at(s, tokenOf('PRO', 'paystack'), async () => {
    const r = await run(['upgrade', 'PRO']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, / {2}Your SAIHM_IDENTITY carries a plan too: set SAIHM_TIER to FREE beside it\.\n/);
    s.active = [{ tier: 'PRO', paymentMethod: 'stripe' }]; // paid with the card link
    s.sent.length = 0;
    const c = SaihmProClient.bootFromEnv();
    for (const which of ['the first refusal', 'the next, inside the hour']) {
      const e = await refusal(c.status());
      assert.equal(e.message, "SAIHM could not sign in (verification_failed: no_active_subscription). This key's plan is PRO by stripe, not the one SAIHM_IDENTITY carries. Set SAIHM_TIER=FREE beside it, and SAIHM finds the plan.", which);
      assert.ok(e.message.length + 'ENTERPRISE_FASTpaystack'.length - 'PROstripe'.length <= MAX_ERROR_MESSAGE_CHARS, 'whole at the longest names');
    }
    assert.deepEqual(s.sent, ['onboard PRO/paystack', 'onboard FREE/-', 'onboard PRO/paystack'], 'asked once an hour');
    process.env.SAIHM_TIER = 'FREE';
    const next = SaihmProClient.bootFromEnv();
    await next.status();
    assert.deepEqual([next.plan?.tier, next.plan?.source], ['PRO', 'server'], 'as both say, the plan is found');
  });
  // Said only there: without a token's paid plan the settings are what to change.
  for (const env of [{ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'paystack' }, tokenOf('FREE')] as Record<string, string>[])
    await at(await service(), env, async () => {
      const r = await run(['upgrade', 'PRO']);
      assert.equal(r.code, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /SAIHM_IDENTITY/);
    });
});

test('on the FREE plan, set or by default, upgrade sends what it always sent: one FREE sign-in, one checkout', async () => {
  for (const env of [{}, { SAIHM_TIER: 'FREE' }] as Record<string, string>[]) {
    for (const freeEntitled of [true, false]) {
      const s = await service({ freeEntitled });
      await at(s, env, async (home) => {
        savePlan(home, 'PRO'); // what an earlier session saved never changes it
        assert.equal(await upgrader().requestUpgradeUrl('PRO'), 'https://checkout.stripe.test/PRO');
        assert.deepEqual(s.sent, ['onboard FREE/-', 'checkout PRO']);
      });
    }
  }
});

test('an active plan is never bought twice: the plan in the settings, another plan on the key, or one only the checkout knows', async () => {
  // The settings' own plan is active: its sign-in says so, and nothing else is asked.
  for (const [what, env, own] of PAID_SETTINGS) {
    const [tier, paymentMethod] = own.split('/') as [string, string];
    const s = await service({ active: [{ tier, paymentMethod }] });
    await at(s, env, async () => {
      const e = await refusal(upgrader().requestUpgradeUrl('PRO'));
      assert.deepEqual([e.code, e.status], ['already_subscribed', 409], what);
      // The billing portal is Stripe's (0.18.0): a plan paid another way is changed by email.
      const where = paymentMethod === 'stripe' ? `at ${PORTAL}, or email ops@saihm.net` : 'by email to ops@saihm.net';
      assert.equal(e.message, `This key already has ${tier}, so no checkout was created. Bought with this key: change it ${where}. Company plan: ask its owner.`);
      assert.deepEqual(s.sent, [`onboard ${own}`], `${what}: no checkout`);
    });
  }
  // A plan this client does not know by name is never shown: SAIHM_TIER is typed by hand.
  await at(await service({ active: [{ tier: 'GOLD', paymentMethod: 'stripe' }] }), { SAIHM_TIER: 'GOLD', SAIHM_PAYMENT_METHOD: 'stripe' }, async () => {
    assert.match((await refusal(upgrader().requestUpgradeUrl('PRO'))).message, /^This key already has a paid plan, so no checkout was created\./);
  });
  // Renewed by card already, with the old plan still in the settings: the FREE answer names the new one.
  const renewed = await service({ active: [{ tier: 'PRO_FAST', paymentMethod: 'stripe' }], freeEntitled: false });
  await at(renewed, { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'paystack' }, async () => {
    const e = await refusal(upgrader().requestUpgradeUrl('PRO'));
    assert.equal(e.code, 'already_subscribed');
    assert.match(e.message, /^This key already has PRO_FAST, so no checkout was created\./);
    assert.deepEqual(renewed.sent, ['onboard PRO/paystack', 'onboard FREE/-'], 'no checkout');
  });
  // A slot that is suspended reads as no plan until the checkout: refused there, and sent to the owner.
  const slot = await service({ slot: true, freeEntitled: false });
  await at(slot, { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, async () => {
    const e = await refusal(upgrader().requestUpgradeUrl('PRO'));
    assert.equal(e.code, 'already_subscribed');
    assert.match(e.message, /^This key belongs to a company Enterprise plan, so no checkout was created/);
  });
});

test('a paid plan that cannot be checked is not taken for one that ended: the failure is the answer, and no checkout is created', async () => {
  for (const tier of ['PRO', 'FREE']) {
    // A refusal for any reason but the one that settles it is a failure too: `bad_signature` says nothing of a plan.
    for (const how of [503, 429, 401, 'cut', 'bad_signature', 'nonce_stale'] as const) {
      const s = await service({ fail: { tier, how } });
      await at(s, { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, async () => {
        const e = await refusal(upgrader().requestUpgradeUrl('PRO'));
        assert.equal(e.status, how === 'cut' ? 0 : typeof how === 'string' ? 401 : how, `${tier} ${how}: ${e.message}`);
        assert.ok(!s.sent.some((r) => r.startsWith('checkout')), `${tier} ${how}: no checkout`);
      });
    }
  }
});

test('a plan paid in stablecoin cannot be checked here: no request, and the way on it names works', async () => {
  for (const method of ['stablecoin', ' Stablecoin ']) {
    const s = await service();
    await at(s, { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: method }, async () => {
      const e = await refusal(upgrader().requestUpgradeUrl('PRO'));
      assert.deepEqual([e.code, e.status], ['plan_not_checked', 0]);
      assert.equal(
        e.message,
        'If your stablecoin plan has ended, run this again with SAIHM_TIER=FREE to get a card checkout link for the same key, or email ops@saihm.net. No checkout was created: a plan paid in stablecoin cannot be checked from here, so it may still be active.',
      );
      assert.ok(e.message.length <= MAX_ERROR_MESSAGE_CHARS && failText(e).endsWith(e.message), 'rendered whole');
      assert.deepEqual(s.sent, [], 'no request');
      process.env.SAIHM_TIER = 'FREE';
      assert.equal(await upgrader().requestUpgradeUrl('PRO'), 'https://checkout.stripe.test/PRO', 'as the text says');
    });
  }
});

test('with a static auth header, or with no plan at all, there is no plan to ask about: refused before any request, as before', async () => {
  const s = await service();
  for (const opts of [{ tier: 'PRO' }, {}] as SaihmProClientOpts[]) {
    const c = new SaihmProClient(s.base + '/mcp', 'Bearer static', new Uint8Array(32).fill(9), opts);
    assert.equal((await refusal(c.requestUpgradeUrl('PRO'))).code, 'not_free_tier');
  }
  assert.deepEqual(s.sent, []);
  await s.close();
});

// ---- the texts ----

interface LapseTexts {
  settings: SaihmEndpointError;
  noFree: SaihmEndpointError;
  note: string;
  usedUp: SaihmEndpointError;
}
/** Each text that says a plan ended, at `plan`: what a memory call answers, the status note, and a call the used-up free allowance refuses. */
async function lapseTexts(plan: string, paymentMethod = 'stripe', before: (home: string) => void = () => {}): Promise<LapseTexts> {
  const out: Partial<LapseTexts> = {};
  await at(await service(), { SAIHM_TIER: plan, SAIHM_PAYMENT_METHOD: paymentMethod }, async (home) => {
    before(home);
    out.settings = await refusal(SaihmProClient.bootFromEnv().status());
  });
  await at(await service({ freeEntitled: false }), {}, async (home) => {
    before(home);
    savePlan(home, plan, paymentMethod);
    const c = SaihmProClient.bootFromEnv();
    out.noFree = await refusal(c.status());
    assert.equal(c.plan?.note, out.noFree.message, 'the note and the error say the same');
  });
  const s = await service();
  await at(s, {}, async (home) => {
    before(home);
    savePlan(home, plan, paymentMethod);
    const c = SaihmProClient.bootFromEnv();
    await c.status();
    out.note = c.plan?.note ?? '';
    s.usedUp = true;
    out.usedUp = await refusal(c.status());
  });
  return out as LapseTexts;
}
const USED_UP = 'SAIHM endpoint saihm_status failed: 429 Too Many Requests (quota_hard_cap)';

test('every text that says a plan ended names the plan and the command that renews it on this key, whole at the longest plan name', async () => {
  for (const plan of ['PRO', 'PRO_FAST']) {
    const t = await lapseTexts(plan, 'paystack');
    assert.equal(t.settings.message, `SAIHM cannot sign in (no_active_subscription): ${RENEW(plan)}`);
    assert.deepEqual([t.settings.code, t.settings.status], ['verification_failed', 401]);
    assert.equal(t.noFree.message, `SAIHM cannot sign in: ${RENEW(plan)} Just renewed? Restart.`);
    assert.deepEqual([t.noFree.code, t.noFree.status], ['plan_inactive', 401]);
    assert.equal(t.note, `SAIHM uses the free plan: ${RENEW(plan)} Renewed? Wait an hour.`);
    assert.equal(t.usedUp.message, `${USED_UP} This key's ${plan} plan was not found. Renew: ${COMMAND(plan)}. Enterprise plan: ask its owner. Renewed? Wait an hour.`);
    assert.ok(t.usedUp.message.length + 'governance_propose'.length - 'status'.length <= MAX_ERROR_MESSAGE_CHARS, `whole for the longest tool name: ${t.usedUp.message.length}`);
    for (const e of [t.settings, t.noFree, t.usedUp]) whole(e);
    for (const note of [t.note, t.noFree.message]) assert.equal(labelSafe(safeField(note, MAX_JOIN_FIELD_CHARS)), note, 'the status shows it whole');
  }
});

test("a company Enterprise plan is its owner's to renew: no command and no checkout named, by plan name or by the last sign-in", async () => {
  const said = (t: LapseTexts): void => {
    assert.equal(t.settings.message, `SAIHM cannot sign in (no_active_subscription): ${OWNER}`);
    assert.equal(t.noFree.message, `SAIHM cannot sign in: ${OWNER} Just renewed? Restart.`);
    assert.equal(t.note, `SAIHM uses the free plan: ${OWNER} Renewed? Wait an hour.`);
    assert.equal(t.usedUp.message, `${USED_UP} T${OWNER.slice(1)} Renewed? Wait an hour.`);
  };
  said(await lapseTexts('ENTERPRISE'));
  said(await lapseTexts('ENTERPRISE_FAST'));
  // A slot reads as PRO by card: only its token says it is one. The service then ends it while the client runs, and the
  // session after, which never held that token, still sends the agent to the owner.
  const s = await service({ slot: true, active: [{ tier: 'PRO', paymentMethod: 'stripe' }], freeEntitled: false });
  await at(s, {}, async () => {
    const c = SaihmProClient.bootFromEnv();
    await c.status();
    assert.notEqual(c.enterprisePlan, null, 'signed in on the slot');
    s.active = [];
    const ended = `SAIHM cannot sign in: ${OWNER} Just renewed? Restart.`;
    assert.equal((await later(61, () => refusal(c.status()))).message, ended);
    assert.equal((await refusal(SaihmProClient.bootFromEnv().status())).message, ended, 'the session after');
  });
  // The same key, out of its slot and on a plan of its own, renews that one itself.
  const own = await service({ slot: true, active: [{ tier: 'PRO', paymentMethod: 'stripe' }], freeEntitled: false });
  await at(own, {}, async () => {
    const c = SaihmProClient.bootFromEnv();
    await c.status();
    own.slot = false;
    await later(61, () => c.status());
    own.active = [];
    assert.equal((await later(130, () => refusal(c.status()))).message, `SAIHM cannot sign in: ${RENEW('PRO')} Just renewed? Restart.`);
  });
});

test("a key made for a company, where no sign-in tells a slot from a plan its holder bought: both ways named, the owner first, whole at the longest plan name", async () => {
  // The mark `identity-record --create` leaves stays on the key, and the service signs a slot in as PRO or PRO_FAST.
  for (const plan of ['PRO', 'PRO_FAST']) {
    const BOTH = `this key's ${plan} plan ended or was not found. Enterprise plan: ask its owner. Your own plan: run ${COMMAND(plan)}, or email ops@saihm.net.`;
    const t = await lapseTexts(plan, 'stripe', () => writeEnterpriseMark(ID));
    assert.equal(t.settings.message, `SAIHM cannot sign in (no_active_subscription): ${BOTH}`);
    assert.equal(t.noFree.message, `SAIHM cannot sign in: ${BOTH} Just renewed? Restart.`);
    assert.equal(t.note, `SAIHM uses the free plan: ${BOTH} Renewed? Wait an hour.`);
    assert.equal(t.usedUp.message, `${USED_UP} This key's ${plan} plan was not found. Enterprise plan: ask its owner. Your own: ${COMMAND(plan)}. Renewed? Wait an hour.`);
    assert.ok(t.usedUp.message.length + 'governance_propose'.length - 'status'.length <= MAX_ERROR_MESSAGE_CHARS, `${t.usedUp.message.length}`);
    for (const e of [t.settings, t.noFree, t.usedUp]) whole(e);
    assert.equal(labelSafe(safeField(t.note, MAX_JOIN_FIELD_CHARS)), t.note, 'the status shows it whole');
  }
});

test("a slot whose company plan ends while no session runs: the next session sends the agent to the owner, with a mark on the key or without", async () => {
  for (const marked of [true, false])
    for (const freeEntitled of [false, true]) {
      const s = await service({ slot: true, active: [{ tier: 'PRO', paymentMethod: 'stripe' }], freeEntitled });
      await at(s, {}, async () => {
        if (marked) {
          writeEnterpriseMark(ID);
          process.env.SAIHM_TIER = 'FREE'; // a marked key asks for no plan by itself while it waits for its slot
        }
        await SaihmProClient.bootFromEnv().status();
        s.active = [];
        for (const minutes of [61, 60 * 24 * 40]) {
          const c = SaihmProClient.bootFromEnv();
          const said = await later(minutes, () => c.status().then(() => c.plan?.note, (e: Error) => e.message));
          const what = `${marked}, ${freeEntitled}, ${minutes} min`;
          assert.equal(said, freeEntitled ? `SAIHM uses the free plan: ${OWNER} Renewed? Wait an hour.` : `SAIHM cannot sign in: ${OWNER} Just renewed? Restart.`, what);
        }
      });
    }
});

test("a plan the holder of such a key bought: the same session and the next one name its command", async () => {
  const s = await service({ active: [{ tier: 'PRO', paymentMethod: 'stripe' }], freeEntitled: false });
  await at(s, {}, async () => {
    writeEnterpriseMark(ID);
    process.env.SAIHM_TIER = 'FREE';
    const c = SaihmProClient.bootFromEnv();
    await c.status();
    assert.equal(c.plan?.tier, 'PRO', 'signed in on the plan its holder bought');
    s.active = [];
    const ended = new RegExp(`^SAIHM cannot sign in: this key's PRO plan ended or was not found\\. Enterprise plan: ask its owner\\. Your own plan: run ${COMMAND('PRO')}, or email`);
    assert.match((await later(61, () => refusal(c.status()))).message, ended);
    assert.match((await refusal(SaihmProClient.bootFromEnv().status())).message, ended, 'the session after');
  });
});

// ---- whose plan it was: every way a key reaches the client, every session ----

const inSettings = { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' };
/** Each takes the default key file out of the home where the key is given another way, and returns the settings. */
const SETUPS: Record<string, (home: string) => Record<string, string>> = {
  'the default key file': () => ({}),
  'the default key file, the plan in the settings': () => inSettings,
  'the key in the settings': (home) => (rmSync(join(home, 'free-identity.key')), { SAIHM_MASTER_SECRET_HEX: KEY }),
  'the key and the plan in the settings': (home) => (rmSync(join(home, 'free-identity.key')), { SAIHM_MASTER_SECRET_HEX: KEY, ...inSettings }),
  'a key file elsewhere': (home) => {
    mkdirSync(join(home, 'mounted'), { mode: 0o700 });
    renameSync(join(home, 'free-identity.key'), join(home, 'mounted', 'agent.key'));
    return { SAIHM_MASTER_SECRET_FILE: join(home, 'mounted', 'agent.key') };
  },
  'an identity token': (home) => (rmSync(join(home, 'free-identity.key')), tokenOf('FREE')),
  'an identity token that carries the plan': (home) => (rmSync(join(home, 'free-identity.key')), tokenOf('PRO', 'stripe')),
};

for (const [setup, settings] of Object.entries(SETUPS))
  test(`a plan that ends between sessions: a company's slot is its owner's to renew, a plan of the key's own is not (${setup})`, async () => {
    const named = setup.includes('plan'); // the settings or the token name it, so no free plan is fallen back to
    for (const freeEntitled of [true, false])
      for (const [whose, last] of [
        [['slot'], 'slot'],
        [['own'], 'own'],
        [['slot', 'own'], 'own'],
        [['own', 'slot'], 'slot'],
      ] as [string[], string][]) {
        const s = await service({ freeEntitled });
        await at(s, {}, async (home) => {
          Object.assign(process.env, settings(home));
          let minutes = 0;
          for (const w of whose) {
            s.slot = w === 'slot';
            s.active = [{ tier: 'PRO', paymentMethod: 'stripe' }];
            await later((minutes += 61), async () => {
              const c = SaihmProClient.bootFromEnv();
              await c.status();
              assert.equal(c.plan?.tier, 'PRO', 'setup: on the plan');
            });
          }
          s.active = [];
          const said = last === 'slot' ? OWNER : RENEW('PRO');
          for (const after of [61, 60 * 24 * 40]) {
            const what = `${whose.join(' then ')}, free plan ${freeEntitled}, ${after} minutes later`;
            const c = SaihmProClient.bootFromEnv();
            const heard = await later((minutes += after), () => c.status().then(() => c.plan?.note, (e: Error) => e.message));
            const expected = named
              ? `SAIHM cannot sign in (no_active_subscription): ${said}`
              : freeEntitled
                ? `SAIHM uses the free plan: ${said} Renewed? Wait an hour.`
                : `SAIHM cannot sign in: ${said} Just renewed? Restart.`;
            assert.equal(heard, expected, what);
          }
          if (!named && freeEntitled) {
            s.usedUp = true;
            const e = await later((minutes += 61), () => refusal(SaihmProClient.bootFromEnv().status()));
            const brief = last === 'slot' ? `T${OWNER.slice(1)}` : `This key's PRO plan was not found. Renew: ${COMMAND('PRO')}. Enterprise plan: ask its owner.`;
            assert.equal(e.message, `${USED_UP} ${brief} Renewed? Wait an hour.`, whose.join(' then '));
          }
        });
      }
  });

test("a slot the service still reports and refuses, then drops: it stays the owner's to renew, whatever free sign-ins came between", async () => {
  const s = await service({ slot: true, active: [{ tier: 'PRO', paymentMethod: 'stripe' }] });
  await at(s, {}, async () => {
    const c = SaihmProClient.bootFromEnv();
    await c.status();
    s.refusing = true;
    for (const minutes of [61, 123]) {
      await later(minutes, () => c.status());
      assert.match(c.plan?.note ?? '', /^SAIHM reports the PRO plan on this key, but signing in on it was refused/, `${minutes} minutes`);
    }
    s.active = [];
    await later(185, () => c.status());
    assert.equal(c.plan?.note, `SAIHM uses the free plan: ${OWNER} Renewed? Wait an hour.`);
  });
});

for (const by of ['0.17.0 or older', 'this version']) test(`a slot saved without saying so: the sign-in ${by} kept, run out since, still says whose plan it was`, async () => {
  const s = await service({ slot: true, active: [{ tier: 'PRO', paymentMethod: 'stripe' }] });
  await at(s, {}, async (home) => {
    await SaihmProClient.bootFromEnv().status();
    savePlan(home, 'PRO'); // as 0.16.0 writes it
    if (by !== 'this version') {
      const kept = readdirSync(home).find((n) => n.startsWith('signin.'))!;
      writeFileSync(join(home, kept.replace('signin.', 'session.')), JSON.stringify({ ...JSON.parse(readFileSync(join(home, kept), 'utf8')), version: 1 }), { mode: 0o600 });
      rmSync(join(home, kept));
    }
    s.active = [];
    const c = SaihmProClient.bootFromEnv();
    await later(61, () => c.status());
    assert.equal(c.plan?.note, `SAIHM uses the free plan: ${OWNER} Renewed? Wait an hour.`);
  });
});

test("a client whose settings name the company's slot leaves the plan another client found as it is", async () => {
  const s = await service({ slot: 'PRO', active: [{ tier: 'PRO_FAST', paymentMethod: 'paypal' }, { tier: 'PRO', paymentMethod: 'stripe' }] });
  await at(s, {}, async (home) => {
    const found = SaihmProClient.bootFromEnv();
    await found.status();
    assert.equal(found.plan?.tier, 'PRO_FAST', 'setup: its own plan, found');
    Object.assign(process.env, { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' });
    await SaihmProClient.bootFromEnv().status();
    assert.deepEqual([planFile(home).read(), planFile(home).onSlot()], [{ tier: 'PRO_FAST', paymentMethod: 'paypal' }, false]);
  });
});

test("two clients on one home, one on the key's own plan by its settings, one on a company's slot: each keeps its plan and hears of its own", async () => {
  const s = await service({ slot: 'PRO_FAST', active: [{ tier: 'PRO_FAST', paymentMethod: 'stripe' }, { tier: 'PRO', paymentMethod: 'paypal' }] });
  await at(s, {}, async () => {
    const own = { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'paypal' };
    const client = (settings: Record<string, string>): SaihmProClient => {
      for (const k of Object.keys(own)) delete process.env[k];
      Object.assign(process.env, settings);
      return SaihmProClient.bootFromEnv();
    };
    for (const minutes of [0, 61, 122]) {
      for (const [settings, plan] of [[{}, 'PRO_FAST'], [own, 'PRO'], [{}, 'PRO_FAST']] as const) {
        const c = client(settings);
        await later(minutes, () => c.status());
        assert.equal(c.plan?.tier, plan, `${plan} at ${minutes} minutes`);
      }
    }
    s.active = s.active.slice(0, 1); // the key's own plan ends
    const e = await later(183, () => refusal(client(own).status()));
    assert.match(e.message, /^SAIHM could not sign in \(verification_failed: no_active_subscription\)\. This key's plan is PRO_FAST/, 'the plan the key still has');
    s.active = []; // and then the company's
    assert.equal((await later(244, () => refusal(client(own).status()))).message, `SAIHM cannot sign in (no_active_subscription): ${RENEW('PRO')}`, 'its own plan, not the slot');
    const c = client({});
    await later(244, () => c.status());
    assert.equal(c.plan?.note, `SAIHM uses the free plan: ${OWNER} Renewed? Wait an hour.`);
  });
});

test('a plan renewed at the service alone: until the free sign-in runs out, a new session says to wait, and then it is on the plan', async () => {
  for (const slot of [false, true]) {
    const s = await service({ slot, active: [{ tier: 'PRO', paymentMethod: 'stripe' }] });
    await at(s, {}, async () => {
      await SaihmProClient.bootFromEnv().status();
      s.active = [];
      const running = SaihmProClient.bootFromEnv();
      await later(61, () => running.status());
      const note = `SAIHM uses the free plan: ${slot ? OWNER : RENEW('PRO')} Renewed? Wait an hour.`;
      assert.equal(running.plan?.note, note);
      s.active = [{ tier: 'PRO', paymentMethod: 'stripe' }]; // in the billing portal, or by the company's owner
      const restarted = SaihmProClient.bootFromEnv();
      await later(64, () => restarted.status());
      assert.equal(restarted.plan?.note, note, 'restarted at once: not found yet, and it says so');
      for (const c of [running, restarted, SaihmProClient.bootFromEnv()]) {
        await later(123, () => c.status());
        assert.deepEqual([c.plan?.tier, c.plan?.note], ['PRO', undefined], 'an hour later');
      }
    });
  }
});

test('the plan file: a slot is kept beside the plan, and a file that says it oddly is no file', () => {
  const home = mkdtempSync(join(tmpdir(), 'saihm-slot-'));
  try {
    const f = planFile(home);
    const plan = { tier: 'PRO', paymentMethod: 'stripe' };
    assert.deepEqual([f.onSlot(), f.keep(plan), f.onSlot(), f.read()], [false, true, false, plan]);
    assert.deepEqual([f.keep(plan, undefined, true), f.onSlot(), f.read(), f.ended()], [true, true, plan, undefined]);
    assert.deepEqual([f.onSlot(plan), f.onSlot({ ...plan, tier: 'PRO_FAST' }), f.onSlot({ ...plan, paymentMethod: 'paypal' })], [true, false, false], 'of the plan it names alone');
    assert.deepEqual([f.keep(plan, 'slot', true), f.onSlot(), f.read(), f.ended()], [true, true, undefined, { ...plan, slot: true }]);
    assert.deepEqual([f.keep(plan, 'plan'), f.onSlot(), f.ended()], [true, false, { ...plan, slot: false }]);
    const doc = { kind: 'saihm-plan', version: 1, agentIdHash: ID, ...plan, source: 'server', savedAt: new Date().toISOString() };
    for (const odd of [{ slot: false }, { slot: 'yes' }, { slot: true, ended: 'plan' }]) {
      writeFileSync(f.path, JSON.stringify({ ...doc, ...odd }), { mode: 0o600 });
      assert.deepEqual([f.onSlot(), f.read(), f.ended()], [false, undefined, undefined], JSON.stringify(odd));
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a plan that ended is said in every later session, in the status and at the end of the free allowance, until a plan is found, and is never signed in on', async () => {
  const s = await service();
  await at(s, {}, async (home) => {
    savePlan(home, 'PRO');
    await SaihmProClient.bootFromEnv().status(); // the session that meets the refusal
    assert.deepEqual(s.sent.splice(0), ['onboard PRO/stripe', 'onboard FREE/-']);
    assert.deepEqual([planFile(home).read(), planFile(home).ended()], [undefined, { tier: 'PRO', paymentMethod: 'stripe', slot: false }]);
    const next = SaihmProClient.bootFromEnv();
    assert.deepEqual(next.plan, { tier: 'FREE', source: 'default', note: `SAIHM uses the free plan: ${RENEW('PRO')} Renewed? Wait an hour.` });
    s.usedUp = true;
    assert.match((await refusal(next.status())).message, /\(quota_hard_cap\) This key's PRO plan was not found\. Renew: /);
    s.usedUp = 'busy'; // any other refusal is said as it always was
    assert.equal((await refusal(next.status())).message, USED_UP.replace('quota_hard_cap', 'busy'));
    assert.deepEqual(s.sent, [], 'on the sign-in kept from the session before: no request it did not make already');
    s.usedUp = false;
    s.active = [{ tier: 'PRO', paymentMethod: 'paypal' }]; // renewed, another way
    await later(61, () => next.status());
    assert.deepEqual(s.sent, ['onboard FREE/-', 'onboard PRO/paypal']);
    assert.deepEqual(next.plan, { tier: 'PRO', source: 'server', note: undefined });
    assert.deepEqual([planFile(home).read(), planFile(home).ended()], [{ tier: 'PRO', paymentMethod: 'paypal' }, undefined]);
  });
  // Marked by the session that meets the refusal, once: a free sign-in after it never writes over a plan found since.
  await at(await service(), {}, async (home) => {
    savePlan(home, 'PRO');
    const c = SaihmProClient.bootFromEnv();
    await c.status();
    savePlan(home, 'PRO_FAST', 'paypal'); // as another session on this device would
    await later(61, () => c.status());
    assert.deepEqual(planFile(home).read(), { tier: 'PRO_FAST', paymentMethod: 'paypal' });
  });
  // Settings that name a paid plan have the last word: nothing is said of the one kept here, and neither is one signed in on.
  const set = await service({ active: [{ tier: 'PRO_FAST', paymentMethod: 'stripe' }] });
  await at(set, { SAIHM_TIER: 'PRO_FAST', SAIHM_PAYMENT_METHOD: 'stripe' }, async (home) => {
    planFile(home).keep({ tier: 'PRO', paymentMethod: 'stripe' }, 'plan');
    const c = SaihmProClient.bootFromEnv();
    assert.deepEqual(c.plan, { tier: 'PRO_FAST', source: 'settings', note: undefined });
    await c.status();
    assert.deepEqual(set.sent, ['onboard PRO_FAST/stripe']);
  });
  // A plan is found, and the switch to it fails for now: found is found, so the used-up allowance says nothing of an end.
  const found = await service({ active: [{ tier: 'PRO', paymentMethod: 'stripe' }], fail: { tier: 'PRO', how: 503 }, usedUp: true });
  await at(found, {}, async (home) => {
    planFile(home).keep({ tier: 'PRO', paymentMethod: 'stripe' }, 'plan');
    const c = SaihmProClient.bootFromEnv();
    assert.equal((await refusal(c.status())).message, USED_UP);
    assert.match(c.plan?.note ?? '', /^SAIHM found this key's PRO plan but could not switch to it just now\./);
  });
  // A key that never had a plan hears nothing of one that ended: how to go on, from 0.18.0 (see the end of this file).
  await at(await service({ usedUp: true }), {}, async () => assert.equal((await refusal(SaihmProClient.bootFromEnv().status())).message, USED_UP + NEXT('this')));
});

test('the session after, on a key with no free plan: the same, by one FREE sign-in; with nothing kept here, the renewal beside the free join', async () => {
  const s = await service({ freeEntitled: false });
  await at(s, {}, async (home) => {
    savePlan(home, 'PRO');
    const first = await refusal(SaihmProClient.bootFromEnv().status());
    s.sent.length = 0;
    const second = await refusal(SaihmProClient.bootFromEnv().status());
    assert.deepEqual([second.code, second.message], ['plan_inactive', first.message]);
    assert.deepEqual(s.sent, ['onboard FREE/-']);
    assert.ok(planFile(home).discard()); // as after a plan that ended on another computer, or before 0.17.0
    const e = await refusal(SaihmProClient.bootFromEnv().status());
    assert.equal(
      e.message,
      `SAIHM onboard failed: 401 Unauthorized (verification_failed: no_free_entitlement) Free join waiting? Use its link and code, or say "Add SAIHM". Plan ended? Run ${COMMAND('PRO')}. Enterprise plan? Ask its owner.`,
    );
    whole(e);
  });
});

test('no text says a plan ended before an answer that names none: another plan, one reported and refused, or a check that failed is said as that', async () => {
  // Another plan on the key: named by the first refusal, and by the next one inside the hour too, which asks nothing more.
  const other = await service({ active: [{ tier: 'PRO_FAST', paymentMethod: 'stripe' }] });
  await at(other, { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, async () => {
    const c = SaihmProClient.bootFromEnv();
    const first = await refusal(c.status());
    assert.match(first.message, /This key's plan is PRO_FAST, but your settings say PRO\./);
    assert.equal((await refusal(c.status())).message, first.message);
    assert.deepEqual(other.sent, ['onboard PRO/stripe', 'onboard FREE/-', 'onboard PRO/stripe']);
    other.active = []; // that one ends too: the next check says so, and what the last one said is gone
    const ended = `SAIHM cannot sign in (no_active_subscription): ${RENEW('PRO')}`;
    assert.equal((await later(61, () => refusal(c.status()))).message, ended);
    other.fail = { tier: 'FREE', how: 503 }; // an hour later the check fails: the answer before it settles nothing now
    assert.equal((await later(122, () => refusal(c.status()))).message, NOT_KNOWN);
    other.fail = undefined;
    assert.equal((await later(122, () => refusal(c.status()))).message, ended);
    other.active = [{ tier: 'PRO', paymentMethod: 'stripe' }]; // renewed: signed in, with nothing left to say of an end
    other.usedUp = true;
    assert.equal((await later(123, () => refusal(c.status()))).message, USED_UP);
  });
  // The service names the plan and refuses it: a renewal is not what is missing.
  const REPORTED = 'the service reports the PRO plan on this key but refused to sign in on it. Try again in a few minutes; if it goes on, email ops@saihm.net. Enterprise plan: ask its owner.';
  const refusing = (freeEntitled = false): Promise<Service> => service({ active: [{ tier: 'PRO', paymentMethod: 'stripe' }], refusing: true, freeEntitled });
  const fits = (said: string): void => assert.ok(said.length + 'ENTERPRISE_FAST'.length - 'PRO'.length <= MAX_ERROR_MESSAGE_CHARS, 'whole at the longest plan name');
  for (const env of [{ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, tokenOf('PRO', 'stripe')] as Record<string, string>[])
    await at(await refusing(), env, async () => {
      const c = SaihmProClient.bootFromEnv();
      for (const which of ['the first refusal', 'the next, inside the hour']) {
        const e = await refusal(c.status());
        assert.equal(e.message, `SAIHM could not sign in (verification_failed: no_active_subscription). T${REPORTED.slice(1)}`, which);
        fits(e.message);
      }
    });
  for (const saved of [false, true]) {
    await at(await refusing(), {}, async (home) => {
      if (saved) savePlan(home, 'PRO');
      const e = await refusal(SaihmProClient.bootFromEnv().status());
      assert.deepEqual([e.code, e.message], ['plan_inactive', `SAIHM cannot sign in: ${REPORTED} Just renewed? Restart.`]);
      fits(e.message);
      assert.equal(planFile(home).ended(), undefined);
    });
    const s = await refusing(true);
    await at(s, {}, async (home) => {
      if (saved) savePlan(home, 'PRO');
      const c = SaihmProClient.bootFromEnv();
      await c.status();
      assert.match(c.plan?.note ?? '', /^SAIHM reports the PRO plan on this key, but signing in on it was refused/, saved ? 'saved' : 'found now');
      assert.equal(planFile(home).ended(), undefined);
      s.usedUp = true;
      assert.equal((await refusal(c.status())).message, USED_UP);
      s.active = []; // no longer reported either: now it has ended
      assert.match((await later(61, () => refusal(c.status()))).message, /\(quota_hard_cap\) This key's PRO plan was not found\./);
    });
  }
  // The check fails: not known, and asked again at the next refusal, which has the answer.
  for (const env of [{ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'paystack' }, tokenOf('PRO', 'paystack')] as Record<string, string>[])
    for (const how of [429, 503, 'cut', 'bad_signature']) {
      const s = await service({ active: [{ tier: 'PRO', paymentMethod: 'stripe' }], fail: { tier: 'FREE', how } });
      await at(s, env, async () => {
        const c = SaihmProClient.bootFromEnv();
        const e = await refusal(c.status());
        assert.equal(e.message, NOT_KNOWN, String(how));
        whole(e);
        s.fail = undefined;
        assert.match((await refusal(c.status())).message, /This key's (PRO plan is paid through|plan is PRO by) stripe/);
        assert.deepEqual(s.sent, ['onboard PRO/paystack', 'onboard FREE/-', 'onboard PRO/paystack', 'onboard FREE/-']);
      });
    }
  // The same for a plan found from the server, refused while the FREE sign-in fails: said once that one answers.
  const unknown = await service({ fail: { tier: 'FREE', how: 503 } });
  await at(unknown, {}, async (home) => {
    savePlan(home, 'PRO');
    const c = SaihmProClient.bootFromEnv();
    assert.equal((await refusal(c.status())).status, 503);
    assert.deepEqual([c.plan?.note, planFile(home).ended()], [undefined, undefined]);
    unknown.fail = undefined;
    await c.status();
    assert.match(c.plan?.note ?? '', /this key's PRO plan ended or was not found/);
    assert.equal(planFile(home).ended()?.tier, 'PRO');
  });
});

test('a plan this client does not know by name is not shown where it ended: what named it is', async () => {
  for (const [env, source] of [
    [{ SAIHM_TIER: 'GOLD', SAIHM_PAYMENT_METHOD: 'stripe' }, 'SAIHM_TIER names'],
    [tokenOf('GOLD', 'stripe'), 'SAIHM_IDENTITY carries'],
  ] as [Record<string, string>, string][])
    await at(await service(), env, async () => {
      assert.equal(
        (await refusal(SaihmProClient.bootFromEnv().status())).message,
        `SAIHM cannot sign in (no_active_subscription): the plan ${source} ended or was not found. Check that name, or email ops@saihm.net.`,
      );
    });
});

test('a sign-in refused for a setting says what to do about it, to the tools and to upgrade; one refused for anything else says nothing more', async () => {
  const STABLECOIN = ' For a plan paid in stablecoin, email ops@saihm.net. Paid by card? Set SAIHM_TIER to FREE.';
  const NAMES = ' Check SAIHM_TIER and SAIHM_PAYMENT_METHOD, or set SAIHM_TIER to FREE, and SAIHM finds a plan paid by card.';
  for (const [how, says] of [['bad_tx_format', STABLECOIN], ['bad_tier', NAMES], ['bad_payment_method', NAMES], ['bad_signature', ''], ['nonce_stale', '']] as const) {
    await at(await service({ fail: { tier: 'PRO', how } }), { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, async () => {
      for (const ask of [() => SaihmProClient.bootFromEnv().status(), () => upgrader().requestUpgradeUrl('PRO')]) {
        const e = await refusal(ask());
        assert.equal(e.message, `SAIHM onboard failed: 401 Unauthorized (verification_failed: ${how})${says}`);
        whole(e);
      }
    });
  }
});

// ---- the command as the texts give it, run ----

const ASKED = '\n  Before you pay: does a plan on this key renew by itself, or did a card payment fail? Then wait an\n  hour and run this again, or email ops@saihm.net. That plan may still be charged beside a new one.\n';

test('the command each text names, run as it says, asks about a renewal and then prints a checkout link for this key', { timeout: 120_000 }, async () => {
  for (const [what, env, free] of [
    ['a paid plan in the settings', { SAIHM_TIER: 'PRO_FAST', SAIHM_PAYMENT_METHOD: 'paystack' }, true],
    ['the plan found from the server, no free plan', {}, false],
  ] as [string, Record<string, string>, boolean][]) {
    const s = await service({ freeEntitled: free });
    await at(s, env, async (home) => {
      if (Object.keys(env).length === 0) savePlan(home, 'PRO_FAST');
      const c = SaihmProClient.bootFromEnv();
      const words = / run npx -y @saihm\/mcp-server-pro (.+?) for a checkout link/.exec((await refusal(c.status())).message)?.[1]?.split(' ');
      assert.deepEqual(words, ['upgrade', 'PRO_FAST', c.agentIdHash.slice(0, 16)], what);
      s.sent.length = 0;
      const r = await run(words!);
      assert.equal(r.code, 0, `${what}: ${r.stderr}`);
      assert.match(r.stdout, /https:\/\/checkout\.stripe\.test\/PRO_FAST/);
      assert.ok(r.stdout.includes(`identity (agentIdHash): ${c.agentIdHash}`), 'for this key');
      assert.ok(r.stdout.includes(ASKED) && r.stdout.indexOf(ASKED) < r.stdout.indexOf('BEGIN CHECKOUT URL'), `asked before the link: ${r.stdout}`);
      assert.equal(s.sent.at(-1), 'checkout PRO_FAST');
    });
  }
});

test('a key known to have had a plan is asked about a renewal; a first purchase is not', { timeout: 120_000 }, async () => {
  for (const [what, env, args, prepare, asked] of [
    ['a first purchase', {}, [], () => {}, false],
    ['a first purchase with FREE set', { SAIHM_TIER: 'FREE' }, [], () => {}, false],
    ['a plan found here before', {}, [], (home) => savePlan(home, 'PRO'), true],
    ['a plan that ended here', {}, [], (home) => planFile(home).keep({ tier: 'PRO', paymentMethod: 'stripe' }, 'plan'), true],
    ['a paid plan in the settings', { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, [], () => {}, true],
    ['the key named, as the texts give it, by its whole agent ID', {}, [ID.toUpperCase()], () => {}, true],
    ['the command copied with the full stop of its sentence', {}, [`${ID.slice(0, 16)}.`], () => {}, true],
    ['the command copied with a backtick, a quote and a space around the ID', {}, [' `"' + ID.slice(0, 16) + '"`'], () => {}, true],
  ] as [string, Record<string, string>, string[], (home: string) => void, boolean][])
    await at(await service(), env, async (home) => {
      prepare(home);
      const r = await run(['upgrade', 'PRO', ...args]);
      assert.equal(r.code, 0, `${what}: ${r.stderr}`);
      assert.equal(r.stdout.includes(ASKED), asked, `${what}: ${r.stdout}`);
      if (!asked) assert.doesNotMatch(r.stdout, /Before you pay|card payment/, what);
    });
});

test('the command given in a terminal that holds another key, or none, says so before any request, and never sends the reader to a new key', { timeout: 120_000 }, async () => {
  const s = await service();
  await at(s, {}, async (home) => {
    const refused = async (what: string, named: string, next = 'Run it with the SAIHM_* values of your AI client'): Promise<void> => {
      const r = await run(['upgrade', 'PRO', named]);
      assert.equal(r.code, 1, what);
      assert.equal(r.stderr, `${what}, so no checkout was created. ${next}, or email ops@saihm.net.\n`);
      assert.equal(r.stdout, '');
    };
    const ANOTHER = 'The SAIHM key here is not the one this command names';
    await refused(ANOTHER, '0123456789abcdef');
    for (const short of [ID.slice(0, 15), `${ID.slice(0, 15)}.`, '', '.']) // too short to name one
      await refused('The agent ID in this command is incomplete', short, 'Copy the whole command again');
    rmSync(join(home, 'free-identity.key'));
    await refused('There is no SAIHM key here', ID.slice(0, 16));
    process.env.SAIHM_ENDPOINT_URL = ''; // whose own error would offer a free join
    await refused('There is no SAIHM key here', ID.slice(0, 16));
    process.env.SAIHM_ENDPOINT_URL = s.base + '/mcp';
    process.env.SAIHM_SELF_JOIN = '0';
    await refused('There is no SAIHM key here', ID.slice(0, 16));
  });
  assert.deepEqual(s.sent, []);
});

const COMPANY_ASKED =
  'This key is, or was, set up for a company Enterprise plan. If the company pays for it, ask the\n  plan owner to renew it: a plan you buy here is a second one, charged to you.';

test('upgrade on a key whose plan was a slot asks about the company plan before the link, also with no mark on the key', { timeout: 60_000 }, async () => {
  for (const ended of ['slot', 'plan'] as const)
    await at(await service(), {}, async (home) => {
      assert.ok(planFile(home).keep({ tier: 'PRO', paymentMethod: 'stripe' }, ended));
      const r = await run(['upgrade', 'PRO', ID.slice(0, 16)]);
      assert.equal(r.code, 0, r.stderr);
      const asked = r.stdout.indexOf(COMPANY_ASKED);
      assert.equal(asked >= 0, ended === 'slot', r.stdout);
      assert.ok(asked < r.stdout.indexOf('BEGIN CHECKOUT URL'), 'before the link');
    });
});

test('upgrade on a key made for a company asks about the company plan before the link; on another key it does not', { timeout: 60_000 }, async () => {
  for (const marked of [true, false])
    await at(await service(), {}, async () => {
      if (marked) writeEnterpriseMark(ID);
      const r = await run(['upgrade', 'PRO']);
      assert.equal(r.code, 0, r.stderr);
      const asked = r.stdout.indexOf(COMPANY_ASKED);
      assert.equal(asked >= 0, marked, r.stdout);
      assert.ok(asked < r.stdout.indexOf('BEGIN CHECKOUT URL'), 'before the link');
    });
});

test('a refusal of an upgrade gets no word about a service that failed', { timeout: 60_000 }, async () => {
  for (const [what, init] of [
    ['a plan is active', { active: [{ tier: 'PRO', paymentMethod: 'stripe' }] }],
    ['the sign-in limit', { fail: { tier: 'PRO', how: 429 } }],
  ] as [string, Partial<Service>][])
    await at(await service(init), { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, async () => {
      const r = await run(['upgrade', 'PRO']);
      assert.equal(r.code, 1, what);
      assert.doesNotMatch(r.stderr, /charged nothing/, what);
    });
});

test('a service that fails while the plan is checked: this run charged nothing, and to try again', { timeout: 60_000 }, async () => {
  for (const how of [500, 503]) {
    const s = await service({ fail: { tier: 'PRO', how } });
    await at(s, { SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stripe' }, async () => {
      const r = await run(['upgrade', 'PRO']);
      assert.deepEqual([r.code, r.stdout], [1, '']);
      assert.match(r.stderr, new RegExp(`SAIHM onboard failed: ${how} .*\\(busy\\)\\. This run charged nothing\\. Try again in a few minutes\\.`));
      assert.ok(!s.sent.some((x) => x.startsWith('checkout')), 'no checkout asked for');
    });
  }
});

test('join with stablecoin settings: pay by card, then FREE finds the plan, as its note and the refusal both say', { timeout: 60_000 }, async () => {
  for (const env of [{ SAIHM_TIER: 'PRO', SAIHM_PAYMENT_METHOD: 'stablecoin' }, tokenOf('PRO', 'stablecoin')] as Record<string, string>[]) {
    const s = await service({ freeEntitled: false });
    await at(s, env, async () => {
      const r = await run(['join']);
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, / {2}ops@saihm\.net\. To keep this key and its memories, pay with the card link above, then set SAIHM_TIER\n {2}to FREE where your AI client sets SAIHM_\*, and SAIHM finds the plan\.\n/);
      s.active = [{ tier: 'PRO', paymentMethod: 'stripe' }]; // paid with that link
      assert.match((await refusal(SaihmProClient.bootFromEnv().status())).message, / Paid by card\? Set SAIHM_TIER to FREE\.$/);
      process.env.SAIHM_TIER = 'FREE';
      const c = SaihmProClient.bootFromEnv();
      await c.status();
      assert.deepEqual([c.plan?.tier, c.plan?.source], ['PRO', 'server']);
    });
  }
});

test('the upgrade command takes the plan by its name, however it is written, in the command or in SAIHM_UPGRADE_TIER; another name is refused as typed', { timeout: 60_000 }, async () => {
  for (const [args, env, tier] of [
    [['pro'], {}, 'PRO'],
    [['Pro Fast'], {}, 'PRO_FAST'],
    [[], { SAIHM_UPGRADE_TIER: 'pro-fast' }, 'PRO_FAST'],
    [[''], {}, 'PRO'],
  ] as [string[], Record<string, string>, string][]) {
    const s = await service();
    await at(s, env, async () => {
      const r = await run(['upgrade', ...args]);
      assert.equal(r.code, 0, `${args[0]}: ${r.stderr}`);
      assert.equal(s.sent.at(-1), `checkout ${tier}`, String(args[0]));
    });
  }
  await at(await service(), {}, async () => {
    const r = await run(['upgrade', 'gold']);
    assert.deepEqual([r.code, r.stdout], [1, '']);
    assert.match(r.stderr, /bad_upgrade_tier.*got 'gold'/);
  });
});

// ---- 0.18.0: the end of the free allowance on a key that never had a plan ----

const NEXT = (kind: string): string => ` The free allowance for ${kind} is used up. To go on with a paid plan on this key, run ${COMMAND('PRO')}. Just got one? Wait an hour.`;

test('the end of the free allowance names the way to a paid plan on this key, by the kind of call that is used up, whole within the budget', async () => {
  const s = await service({ usedUp: true });
  await at(s, {}, async () => {
    const c = SaihmProClient.bootFromEnv();
    for (const [method, kind, call] of [
      ['saihm_remember', 'saves', () => c.remember('x')],
      ['saihm_recall', 'reads', () => c.recallOne('1')],
      ['saihm_share', 'shares', () => (c as unknown as { call: (m: string, p: unknown) => Promise<unknown> }).call('saihm_share', {})],
    ] as const) {
      const e = await refusal(call());
      assert.equal(e.message, `SAIHM endpoint ${method} failed: 429 Too Many Requests (quota_hard_cap)${NEXT(kind)}`);
      assert.deepEqual([e.status, e.code], [429, 'quota_hard_cap']);
      assert.ok(e.message.length <= MAX_ERROR_MESSAGE_CHARS && failText(e).endsWith(e.message), `rendered whole: ${e.message.length}`);
    }
    // Another refusal of a call says nothing of money.
    s.usedUp = 'rate_limited';
    assert.equal((await refusal(c.recallOne('1'))).message, 'SAIHM endpoint saihm_recall failed: 429 Too Many Requests (rate_limited)');
  });
});

test('who may just have paid is told to restart, not to buy: a checkout link printed on this computer waits for its plan, and the next session finds it', async () => {
  const s = await service({ usedUp: true });
  await at(s, {}, async () => {
    const c = SaihmProClient.bootFromEnv();
    await refusal(c.recallOne('1'));
    c.markUpgradePending();
    const e = await refusal(c.recallOne('1'));
    assert.equal(
      e.message,
      `SAIHM endpoint saihm_recall failed: 429 Too Many Requests (quota_hard_cap) The free allowance for reads is used up. Paid for a plan already? Restart this app. Otherwise run ${COMMAND('PRO')} for a checkout link.`,
    );
    const longest = e.message.replaceAll('saihm_recall', 'saihm_remember').replace('for reads', 'for saves');
    assert.ok(longest.length <= MAX_ERROR_MESSAGE_CHARS, `${longest.length}`);
    // What it says is so: the restarted app signs in afresh, and is on the plan.
    s.active = [{ tier: 'PRO', paymentMethod: 'stripe' }];
    s.usedUp = false;
    const next = SaihmProClient.bootFromEnv();
    await next.status();
    assert.deepEqual([next.plan?.tier, next.plan?.source], ['PRO', 'server']);
  });
});

test('no plan is offered where the key has, had or waits for one: a static sign-in, a paid plan, a plan the answer named and this program does not follow, a company key', async () => {
  const bare = 'SAIHM endpoint saihm_recall failed: 429 Too Many Requests (quota_hard_cap)';
  const said = async (opts: SaihmProClientOpts, init: Partial<Service> = {}, auth?: string): Promise<string> => {
    const s = await service({ usedUp: true, ...init });
    let message = '';
    await at(s, {}, async () => {
      message = (await refusal(new SaihmProClient(s.base + '/mcp', auth, Buffer.from(KEY, 'hex'), opts).recallOne('1'))).message;
    });
    return message;
  };
  const PRO = { tier: 'PRO', paymentMethod: 'stripe' };
  assert.equal(await said({}, {}, 'Bearer mine'), bare, 'a static sign-in: its plan is not known here');
  assert.equal(await said({ tier: 'FREE' }, {}, 'Bearer mine'), bare, 'nor by what the settings say beside it');
  assert.equal(await said(PRO, { active: [PRO] }), bare, 'a paid plan at its monthly limit');
  assert.equal(await said({ tier: 'FREE' }, { active: [PRO] }), bare, 'the free sign-in named a plan, which this program does not follow');
  assert.equal(await said({ tier: 'FREE' }), bare + NEXT('reads'), 'control');
  const s = await service({ usedUp: true });
  await at(s, {}, async () => {
    writeEnterpriseMark(ID);
    assert.equal(
      (await refusal(SaihmProClient.bootFromEnv().recallOne('1'))).message,
      `${bare} The free allowance for reads is used up. This key is set up for a company Enterprise plan: ask its owner. In a slot already? Wait an hour.`,
    );
  });
});
