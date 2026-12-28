/**
 * Public smoke suite for @saihm/mcp-server-pro.
 *
 * Exercises the SaihmProClient surface with NO dependency on a live SAIHM
 * endpoint: identity derivation, endpoint-URL hardening, env-boot validation,
 * and the full typed-error transport contract (against throwaway local stub
 * servers). Clone, `npm install`, `npm test` -> all green, fully offline.
 *
 * Runner: npx tsx --test tests/smoke.test.ts   (or `npm test`)
 */

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deriveIdentity, toHex, fromHex } from "@saihm/client-pro";
import { SaihmProClient, SaihmEndpointError, safeEndpoint, transportReason } from "../src/client.js";

const masterOf = (b: number): Uint8Array => new Uint8Array(32).fill(b);

describe("SC1: identity derivation", () => {
  it("agentIdHash is deterministic = the published record's hash; record shape is correct", () => {
    const master = masterOf(11);
    const c = new SaihmProClient("https://saihm.net/mcp", "Bearer x", master, { tier: "PRO" });
    assert.equal(c.agentIdHash, toHex(deriveIdentity(master).agentIdHash));
    assert.equal(c.identityRecord.mldsaPubKey.length, 1952 * 2); // hex of the 1952-byte ML-DSA-65 public key
  });
});

describe("SC2: endpoint URL hardening", () => {
  it("rejects non-loopback http; accepts https and loopback http", () => {
    const master = masterOf(21);
    assert.throws(() => new SaihmProClient("http://example.com/mcp", "Bearer x", master));
    assert.doesNotThrow(() => new SaihmProClient("https://saihm.net/mcp", "Bearer x", master));
    assert.doesNotThrow(() => new SaihmProClient("http://127.0.0.1:3001/mcp", "Bearer x", master));
  });
});

describe("SC3: bootFromEnv validation", () => {
  it("rejects missing / short / non-hex master; accepts a valid env", () => {
    const save = { ...process.env };
    try {
      for (const k of ["SAIHM_ENDPOINT_URL", "SAIHM_AUTH_HEADER", "SAIHM_MASTER_SECRET_HEX", "SAIHM_MASTER_SECRET_FILE", "SAIHM_SELF_JOIN", "SAIHM_TIER", "SAIHM_SEQ_STATE_PATH", "SAIHM_IDENTITY", "SAIHM_IDENTITY_PASSPHRASE"]) delete process.env[k];
      // SAIHM_HOME is pinned to an empty temp dir so this asserts the *unconfigured*
      // path regardless of whether the machine running the suite happens to have a
      // real ~/.saihm/free-identity.key (which would otherwise boot successfully).
      const emptyHome = mkdtempSync(join(tmpdir(), "saihm-smoke-"));
      process.env.SAIHM_HOME = emptyHome;
      // A missing endpoint is NOT an error: it defaults to the hosted operator that
      // server.json already declares, so boot proceeds to the identity check and the
      // agent is pointed at saihm_join instead of a bare env-var dead end.
      assert.throws(() => SaihmProClient.bootFromEnv(), /Add SAIHM.*saihm_join/);
      rmSync(emptyHome, { recursive: true, force: true });
      process.env.SAIHM_ENDPOINT_URL = "https://saihm.net/mcp";
      process.env.SAIHM_AUTH_HEADER = "Bearer test";
      process.env.SAIHM_MASTER_SECRET_HEX = "00"; // 1 byte
      assert.throws(() => SaihmProClient.bootFromEnv(), /must hold a whole SAIHM key: 64 or more of the characters 0-9 and a-f/);
      process.env.SAIHM_MASTER_SECRET_HEX = "zz".repeat(32); // non-hex
      assert.throws(() => SaihmProClient.bootFromEnv(), /must hold a SAIHM key: an even number of the characters 0-9 and a-f, 64 or more, and nothing else/);
      process.env.SAIHM_MASTER_SECRET_HEX = "ab".repeat(32); // valid 32 bytes
      const c = SaihmProClient.bootFromEnv();
      assert.equal(c.agentIdHash, toHex(deriveIdentity(fromHex("ab".repeat(32))).agentIdHash));
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in save)) delete process.env[k];
      Object.assign(process.env, save);
    }
  });
});

describe("SC4: transport-layer failures are typed SaihmEndpointError", () => {
  it("non-JSON 2xx -> malformed_json; oversize body -> response_too_large; dead port -> network", async () => {
    const master = masterOf(36);
    // a) malformed_json: a 200 with a non-JSON body
    const s1 = createServer((_req, res) => { res.writeHead(200, { "content-type": "application/json" }).end("not json at all"); });
    await new Promise<void>((r) => s1.listen(0, "127.0.0.1", () => r()));
    try {
      const c = new SaihmProClient(`http://127.0.0.1:${(s1.address() as AddressInfo).port}/mcp`, "Bearer x", master, { tier: "PRO" });
      await assert.rejects(() => c.status(), (e: unknown) => e instanceof SaihmEndpointError && e.code === "malformed_json");
    } finally { await new Promise<void>((r) => s1.close(() => r())); }
    // b) response_too_large: a 200 body over MAX_RESPONSE_BYTES (16 MiB)
    const big = "a".repeat(17 * 1024 * 1024);
    const s2 = createServer((_req, res) => { res.writeHead(200, { "content-type": "application/json" }).end(big); });
    await new Promise<void>((r) => s2.listen(0, "127.0.0.1", () => r()));
    try {
      const c = new SaihmProClient(`http://127.0.0.1:${(s2.address() as AddressInfo).port}/mcp`, "Bearer x", master, { tier: "PRO" });
      await assert.rejects(() => c.status(), (e: unknown) => e instanceof SaihmEndpointError && e.code === "response_too_large");
    } finally { await new Promise<void>((r) => s2.close(() => r())); }
    // c) network: connect to a port that was listening then closed
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
    const deadPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const c3 = new SaihmProClient(`http://127.0.0.1:${deadPort}/mcp`, "Bearer x", master, { tier: "PRO" });
    await assert.rejects(() => c3.status(), (e: unknown) => e instanceof SaihmEndpointError && e.code === "network");
  });
});

describe("SC5: a request exceeding the timeout budget is a typed timeout (408)", () => {
  it("a never-responding endpoint aborts with SaihmEndpointError(408, timeout)", async () => {
    const master = masterOf(53);
    const sockets = new Set<Socket>();
    const s = createServer((req) => { void req; /* accept the request, never respond */ });
    s.on("connection", (sock) => { sockets.add(sock); sock.on("close", () => sockets.delete(sock)); });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    try {
      const c = new SaihmProClient(`http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`, "Bearer x", master, { tier: "PRO", requestTimeoutMs: 50 });
      await assert.rejects(
        () => c.status(),
        (e: unknown) => e instanceof SaihmEndpointError && e.status === 408 && e.code === "timeout",
      );
    } finally {
      for (const sock of sockets) sock.destroy();
      await new Promise<void>((r) => s.close(() => r()));
    }
  });
});

describe("SC6: a non-2xx error body maps status + the JSON .error code", () => {
  it("plain-text 500 -> code undefined; JSON {error} 401 -> that code; status preserved both", async () => {
    const master = masterOf(54);
    // a) 500 with a non-JSON body -> code stays undefined, status preserved
    const s1 = createServer((_req, res) => { res.writeHead(500, { "content-type": "text/plain" }).end("internal boom"); });
    await new Promise<void>((r) => s1.listen(0, "127.0.0.1", () => r()));
    try {
      const c = new SaihmProClient(`http://127.0.0.1:${(s1.address() as AddressInfo).port}/mcp`, "Bearer x", master, { tier: "PRO" });
      await assert.rejects(
        () => c.status(),
        (e: unknown) => e instanceof SaihmEndpointError && e.status === 500 && e.code === undefined,
      );
    } finally { await new Promise<void>((r) => s1.close(() => r())); }
    // b) 401 with a JSON {error} body -> code surfaced, status preserved
    const s2 = createServer((_req, res) => { const b = JSON.stringify({ error: "unauthorized" }); res.writeHead(401, { "content-type": "application/json" }).end(b); });
    await new Promise<void>((r) => s2.listen(0, "127.0.0.1", () => r()));
    try {
      const c = new SaihmProClient(`http://127.0.0.1:${(s2.address() as AddressInfo).port}/mcp`, "Bearer x", master, { tier: "PRO" });
      await assert.rejects(
        () => c.status(),
        (e: unknown) => e instanceof SaihmEndpointError && e.status === 401 && e.code === "unauthorized",
      );
    } finally { await new Promise<void>((r) => s2.close(() => r())); }
  });
});

describe("SC7: governance surfaces a clean typed unavailable", () => {
  it("propose and vote both throw SaihmEndpointError(403, governance_unavailable)", async () => {
    const master = masterOf(49);
    const s = createServer((_req, res) => { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true })); });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    try {
      const c = new SaihmProClient(`http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`, "Bearer x", master, { tier: "PRO" });
      await assert.rejects(
        () => c.governancePropose({ scope: "emission_param", paramKey: "k", proposedValue: "1" }),
        (e: unknown) => e instanceof SaihmEndpointError && e.status === 403 && e.code === "governance_unavailable",
      );
      await assert.rejects(
        () => c.governanceVote({ proposalId: "p", approve: true }),
        (e: unknown) => e instanceof SaihmEndpointError && e.status === 403 && e.code === "governance_unavailable",
      );
    } finally { await new Promise<void>((r) => s.close(() => r())); }
  });
});

describe("SC12: a transport failure names the endpoint and the reason", () => {
  it("safeEndpoint drops userinfo, query and fragment and fails closed on garbage", () => {
    // The endpoint is quoted back in an error that an agent reads and a transcript keeps.
    // SAIHM_ENDPOINT_URL is operator-supplied and may carry credentials or a token.
    assert.equal(safeEndpoint("https://user:secret@op.example.com/mcp?token=abc#f"), "https://op.example.com/mcp");
    assert.equal(safeEndpoint("https://op.example.com:8443/a/b"), "https://op.example.com:8443/a/b");
    assert.equal(safeEndpoint("not a url"), "(unparseable endpoint URL)");
  });

  it("safeEndpoint withholds a key, passphrase or token pasted into the URL: the host alone, or the variable", () => {
    assert.equal(safeEndpoint("https://saihm.net/K7M2Q-9XWPT-4HNRC-8ZJ3V"), "https://saihm.net");
    assert.equal(safeEndpoint("https://saihm.net/mcp/K7M2Q9-XRTBH4-WZD1NPVC"), "https://saihm.net");
    assert.equal(safeEndpoint("https://saihm.net/" + "ab".repeat(32)), "https://saihm.net");
    assert.equal(safeEndpoint("https://" + "ab".repeat(24) + ".example/mcp"), "SAIHM_ENDPOINT_URL");
    assert.equal(safeEndpoint("https://saihm.net/mcp"), "https://saihm.net/mcp", "an ordinary path is named");
    // A passphrase in another grouping or in lower case: no folder rule applies to an endpoint.
    assert.equal(safeEndpoint("https://saihm.net/k7m2q9-xrtbh4-wzd1npvc"), "https://saihm.net");
    assert.equal(safeEndpoint("https://saihm.net/K7M2QXRTBH4WZD1NPVCX"), "https://saihm.net");
    // Plain words read as twenty symbols too, and are withheld rather than shown: a passphrase need not carry a digit.
    for (const u of ["https://saihm-gateway-internal.corp.example/mcp", "https://something-random-words.trycloudflare.com/mcp"])
      assert.equal(safeEndpoint(u), "SAIHM_ENDPOINT_URL", u);
    assert.equal(safeEndpoint("https://mcp.example.com/v1/agent-memory-store-prod/mcp"), "https://mcp.example.com");
    // A passphrase of letters only (one generated in about 1,800), regrouped, in either case.
    for (const p of ["DMVC-KTBJ-SAHR-ZGQY-FPXE", "dmvckt-bjsahr-zgqyfpxe"]) {
      assert.equal(safeEndpoint(`https://${p}.example.com/mcp`), "SAIHM_ENDPOINT_URL", p);
      assert.equal(safeEndpoint(`https://saihm.net/${p}/mcp`), "https://saihm.net", p);
    }
  });

  it("an endpoint whose scheme has the shape of a key is refused without echoing it", () => {
    const refusal = (endpoint: string): string => {
      try {
        new SaihmProClient(endpoint, "Bearer t", new Uint8Array(32).fill(7), { tier: "PRO" });
      } catch (e) {
        return (e as Error).message;
      }
      return "ACCEPTED";
    };
    for (const scheme of ["k7m2q-9xwpt-4hnrc-8zj3v", "K7M2Q-9XWPT-4HNRC-8ZJ3V", "abcdef" + "0".repeat(58), "k7m2q9-xrtbh4-wzd1npvc", "K7M2Q9-XRTBH4-WZD1NPVC", "dmvc-ktbj-sahr-zgqy-fpxe"]) {
      const m = refusal(`${scheme}://x`);
      assert.equal(m, "SAIHM_ENDPOINT_URL must use https://, and its scheme looks like a key, passphrase or token, so it is not shown. Plain http:// is only allowed for 127.0.0.1 or localhost (dev).");
      assert.ok(!m.toLowerCase().includes(scheme.toLowerCase().slice(0, 10)), m);
    }
    assert.equal(refusal("ftp://x"), "SAIHM_ENDPOINT_URL must use https:// (got ftp://). Plain http:// is only allowed for 127.0.0.1 or localhost (dev).");
    // Not a URL at all, with a passphrase in another grouping inside it: not echoed either.
    const bad = refusal("my key k7m2q9-xrtbh4-wzd1npvc");
    assert.equal(bad, "SAIHM_ENDPOINT_URL is not a valid URL, and what it holds looks like a key, passphrase or token, so it is not shown.");
    assert.equal(refusal("my key dmvckt-bjsahr-zgqyfpxe"), bad);
  });

  it("transportReason reads the code off the error or its cause", () => {
    assert.equal(transportReason({ code: "ECONNREFUSED" }), "ECONNREFUSED");
    assert.equal(transportReason({ cause: { code: "ENOTFOUND" } }), "ENOTFOUND");
    assert.equal(transportReason({}), "no further detail available");
  });

  it("a refused connection reports the endpoint and ECONNREFUSED, not a bare phrase", async () => {
    // MEASURED 2026-09-23: a refused connection and a DNS failure previously produced the
    // SAME message, naming neither the endpoint nor the cause. Port 1 on loopback is closed.
    const master = new Uint8Array(32).fill(7);
    const c = new SaihmProClient("http://127.0.0.1:1/mcp", "Bearer x", master, { tier: "PRO" });
    await assert.rejects(
      () => c.recall(),
      (e: unknown) => {
        assert.ok(e instanceof SaihmEndpointError, "typed error preserved");
        assert.equal((e as SaihmEndpointError).code, "network", "still coded network");
        const m = (e as Error).message;
        assert.ok(m.includes("http://127.0.0.1:1/mcp"), `names the endpoint: ${m}`);
        assert.ok(/ECONNREFUSED|ECONNRESET|EADDRNOTAVAIL/.test(m), `names the cause: ${m}`);
        assert.ok(!/transport error$/.test(m), `the bare phrase is replaced: ${m}`);
        return true;
      },
    );
  });
});
