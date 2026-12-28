/**
 * Registry-manifest guards for @saihm/mcp-server-pro.
 *
 * `server.json` is what the MCP registry renders; nothing in the build reads it, so a bad edit
 * here ships silently and is only visible in someone else's directory listing. These are the
 * checks that a human reviewer would otherwise have to remember to run by eye.
 *
 * The env-var check runs in ONE direction on purpose: every variable the manifest DECLARES must
 * actually be read by the shipping source. The converse is deliberately not asserted — the
 * manifest omits the advanced static-token rail so that self-join stays the advertised onboarding
 * path, and asserting set equality would turn that intentional omission into a failure.
 *
 * Runner: npx tsx --test tests/server_json_registry.test.ts   (or `npm test`)
 */

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));

const pkg = read("package.json");
const manifest = read("server.json");

/** The registry schema caps the rendered description; over this it is rejected or truncated. */
const DESCRIPTION_LIMIT = 100;

function sourceText(): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (e.endsWith(".ts")) out.push(readFileSync(p, "utf8"));
    }
  };
  walk(join(ROOT, "src"));
  return out.join("\n");
}

describe("RM1: server.json renders inside the registry's budget", () => {
  it("description is present and within the limit", () => {
    const d: string = manifest.description;
    assert.equal(typeof d, "string");
    assert.ok(d.length > 0, "server.json description is empty");
    assert.ok(d.length <= DESCRIPTION_LIMIT,
      `server.json description is ${d.length} chars; the registry limit is ${DESCRIPTION_LIMIT}`);
  });

  it("package.json carries its own description and does not inherit the registry's", () => {
    assert.ok(typeof pkg.description === "string" && pkg.description.length > 0);
  });

  it("the manifest is pinned to a published schema", () => {
    assert.match(manifest.$schema, /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/.+\/server\.schema\.json$/);
  });
});

describe("RM2: the manifest cannot drift from the package it describes", () => {
  it("declares exactly one npm package, and it is this one", () => {
    const npm = manifest.packages.filter((p: any) => p.registryType === "npm");
    assert.equal(npm.length, 1, "expected exactly one npm package entry");
    assert.equal(npm[0].identifier, pkg.name);
  });

  // The release workflow gates SEVEN artifacts, not two, and this file used to check two. The
  // lockfile and the changelog SHIP: `files` carries CHANGELOG.md, and a hand-edit of package.json
  // and server.json leaves package-lock.json on the previous version because only `npm version`
  // touches it. v0.6.0 was tagged, released and REFUSED by CI for exactly that, after a local suite
  // that was green — so the gate now exists here, where it costs seconds instead of a failed
  // release. Derived from package.json, so it needs no upkeep at the next bump.
  it("the lockfile and the changelog carry this version too, as the release gate demands", () => {
    const lock = JSON.parse(
      readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
    ) as { version: string; packages: Record<string, { version: string }> };
    assert.equal(lock.version, pkg.version, "package-lock.json version != package.json version");
    assert.equal(
      lock.packages[""]?.version,
      pkg.version,
      'package-lock.json packages[""].version != package.json version',
    );

    const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
    assert.ok(
      new RegExp(`^## \\[${pkg.version.replace(/\./g, "\\.")}\\]`, "m").test(changelog),
      `CHANGELOG.md has no '## [${pkg.version}]' heading`,
    );
    assert.ok(
      new RegExp(`^\\[${pkg.version.replace(/\./g, "\\.")}\\]:`, "m").test(changelog),
      `CHANGELOG.md has no '[${pkg.version}]:' link definition`,
    );
    // The `[Unreleased]` link compares from THIS release's tag (it compared from v0.7.1, stale since that release).
    // Derived from package.json, so a release commit that bumps the version and leaves the link behind fails here.
    const unreleased = changelog.match(/^\[Unreleased\]: (.*)$/m)?.[1];
    assert.equal(
      unreleased,
      `https://github.com/SAIHM-Admin/saihm-mcp-server-pro/compare/v${pkg.version}...HEAD`,
      "CHANGELOG.md's [Unreleased] link does not compare from this version's tag",
    );
  });

  // Gemini CLI installs the repository as an extension from this file, and shows its version: it ships with the
  // repository, so it is bumped with the rest, and names this package and the default endpoint.
  it("the Gemini CLI extension manifest carries this version and starts this package", () => {
    const ext = JSON.parse(readFileSync(new URL("../gemini-extension.json", import.meta.url), "utf8")) as {
      name: string; version: string; mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };
    assert.equal(ext.version, pkg.version, "gemini-extension.json version != package.json version");
    assert.equal(ext.name, "saihm");
    assert.deepEqual(ext.mcpServers.saihm?.args, ["-y", pkg.name]);
    assert.equal(ext.mcpServers.saihm?.command, "npx");
    assert.equal(ext.mcpServers.saihm?.env?.SAIHM_ENDPOINT_URL, "https://saihm.net/mcp");
  });

  it("every version in the manifest matches package.json", () => {
    assert.equal(manifest.version, pkg.version, "server.json version != package.json version");
    for (const p of manifest.packages) {
      assert.equal(p.version, pkg.version, `packages[${p.identifier}].version != package.json version`);
    }
  });

  it("the repository it points at is the one that publishes it", () => {
    assert.equal(manifest.repository.source, "github");
    assert.match(manifest.repository.url, /^https:\/\/github\.com\/SAIHM-Admin\//);
  });

  // 0.16.0: the npm author is the company, with its contact address and site (`npm view` reads it after publish).
  it("the npm author is SAIHM, Inc., with its address and site", () => {
    assert.deepEqual(pkg.author, { name: "SAIHM, Inc.", email: "ops@saihm.net", url: "https://saihm.net" });
  });
});

describe("RM3: declared environment variables are real", () => {
  const src = sourceText();

  it("every declared variable is read somewhere in src", () => {
    const declared: string[] = manifest.packages
      .flatMap((p: any) => p.environmentVariables ?? [])
      .map((v: any) => v.name);
    assert.ok(declared.length > 0, "no environment variables declared");
    const unread = declared.filter(
      (n) => !(new RegExp(`process\\.env\\.${n}\\b`).test(src) ||
               new RegExp(`process\\.env\\[["'\`]${n}["'\`]\\]`).test(src)));
    assert.deepEqual(unread, [], `declared in server.json but never read in src: ${unread.join(", ")}`);
  });

  it("each declared variable carries a description and an explicit isRequired", () => {
    for (const p of manifest.packages) {
      for (const v of p.environmentVariables ?? []) {
        assert.ok(typeof v.description === "string" && v.description.length > 0, `${v.name} has no description`);
        assert.equal(typeof v.isRequired, "boolean", `${v.name} does not state isRequired`);
      }
    }
  });

  // 0.18.0: a new set-up has SAIHM ask before it erases, and an update changes nothing for one that is there. The registry's
  // default is proposed when a client sets SAIHM up; an extension's own file is read at each start, updated or not.
  it("the question before an erase is on for a new set-up, and in no file that an update brings to an earlier one", () => {
    const ask = manifest.packages.flatMap((p: any) => p.environmentVariables ?? []).find((v: any) => v.name === "SAIHM_ERASE_CONFIRM");
    assert.deepEqual([ask?.default, ask?.choices, ask?.isRequired], ["1", ["1", "0"], false]);
    for (const file of ["../gemini-extension.json", "../smithery.yaml", "../scripts/build-mcpb.mjs"])
      assert.ok(!readFileSync(new URL(file, import.meta.url), "utf8").includes("SAIHM_ERASE_CONFIRM"), file);
    // So the list of capabilities names the set-ups that have it, and promises it for no other.
    const rows = readFileSync(new URL("../CAPABILITIES.md", import.meta.url), "utf8").split("\n");
    assert.match(rows.find((l) => l.startsWith("| setting | `SAIHM_ERASE_CONFIRM` |"))!, /, as a set-up made by `add-client` or with the README's blocks has it\. /);
    assert.deepEqual(rows.filter((l) => /every new set-up/.test(l)), []);
  });

  // The same for saving as the user goes (0.18.0): an update never has somebody's agent start to save.
  it("saving as the user goes is on for a new set-up, in no file that an update brings, and in no block that others decide by", () => {
    const save = manifest.packages.flatMap((p: any) => p.environmentVariables ?? []).find((v: any) => v.name === "SAIHM_AUTO_SAVE");
    assert.deepEqual([save?.default, save?.choices, save?.isRequired], ["1", ["1", "ask", "0"], false]);
    const read = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");
    for (const file of ["../gemini-extension.json", "../smithery.yaml", "../scripts/build-mcpb.mjs", "../Dockerfile"]) assert.ok(!read(file).includes("SAIHM_AUTO_SAVE"), file);
    // What each block that sets SAIHM up says of it, in the order they stand.
    const said = (file: string): (string | undefined)[] =>
      [...read(file).matchAll(/^ *```\w+\n([\s\S]*?)^ *```$/gm)]
        .map((m) => m[1]!)
        .filter((block) => /SAIHM_ENDPOINT_URL"? ?[:=]/.test(block))
        .map((block) => /SAIHM_AUTO_SAVE"? ?[:=] ?"?([^"\s]+)/.exec(block)?.[1]);
    // The last two are for hosts: a file that a repository shares leaves it to each person's own environment, and Copilot's
    // cloud agent, which takes its tasks from others, too, has none.
    assert.deepEqual(said("../README.md"), [...Array(10).fill("1"), "${SAIHM_AUTO_SAVE:-}", undefined]);
    assert.deepEqual(said("../llms-install.md"), ["1"]);
    assert.match(read("../llms-install.md"), /`claude mcp add [^`]* --env SAIHM_AUTO_SAVE=1 [^`]*`/);
    // A block can go into a project's own file, which others open with a key of their own: each place that offers one says to leave it out.
    const plain = (file: string): string => read(file).replace(/\s+/g, " ");
    assert.match(plain("../README.md"), /Where a block can go into a project's own settings file, leave `SAIHM_AUTO_SAVE` out of that file/);
    assert.match(plain("../REFERENCE.md"), /`--scope project` writes it to the repository's `\.mcp\.json` instead, shared with everyone who uses the repository: leave `--env SAIHM_AUTO_SAVE=1` out there/);
    assert.match(plain("../llms-install.md"), /In a project's settings file that others use, too, leave the setting out\./);
    // Nobody is promised saving where the app keeps a server's instructions from its agent.
    for (const file of ["../README.md", "../REFERENCE.md", "../llms-install.md"]) assert.match(plain(file), /Cline and the OpenAI Agents SDK do not/, file);
  });

  it("SAIHM_TIER says a plan paid by card or an Enterprise slot needs no setting, and self-join off needs it for every plan (0.15.0; slot 0.16.0)", () => {
    const tier = manifest.packages.flatMap((p: any) => p.environmentVariables ?? []).find((v: any) => v.name === "SAIHM_TIER");
    assert.equal(
      tier?.description,
      "The plan this identity onboards with (FREE, PRO, PRO_FAST, ENTERPRISE, ENTERPRISE_FAST). Defaults to FREE while self-join is on (the default). A plan paid by card or M-PESA (from 0.15.0) or a slot in a company Enterprise plan needs no setting: the client finds it at sign-in. With SAIHM_SELF_JOIN=0, set it for every plan: FREE for the free plan, a plan paid by card or M-PESA or an Enterprise slot, which the client then finds at sign-in. For a plan paid in stablecoin, email ops@saihm.net to connect it. An export-identity token carries its own, which a non-empty value here overrides.",
    );
  });

  it("any variable holding a secret is marked isSecret", () => {
    for (const p of manifest.packages) {
      for (const v of p.environmentVariables ?? []) {
        if (/SECRET|TOKEN|KEY|PASSWORD/.test(v.name) && v.format !== "string") {
          assert.equal(v.isSecret, true, `${v.name} looks secret-bearing but is not marked isSecret`);
        }
      }
    }
  });
});
