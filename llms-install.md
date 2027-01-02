# Installing @saihm/mcp-server-pro

This file is for the AI agent doing the install. Follow it end to end. You can do
the install without the user, except for restarting the client where step 2 says so.
Activating the free memory needs the user once:
a browser and a GitHub account for a one-time sign-in (step 4). Without GitHub,
or with a new GitHub account or one with nothing public on it, the user starts at
https://saihm.net/free instead and signs in with Google or Microsoft.

A user who would rather do it alone runs one line in their own terminal, and it does
all of the steps below: `npx -y --engine-strict @saihm/mcp-server-pro@latest start`.
It asks questions, so it does nothing in yours.

## What this server is

Sovereign, client-side-sealed persistent memory. Cells are sealed **in the
client process** before they leave the machine, so the operator stores
ciphertext it cannot open, beside the details it needs to store, find, share
and bill for each cell (such as its id, version and time, the plan, and whom it
is shared with), which it can read.

The server registers eight protocol tools: `saihm_remember`, `saihm_recall`,
`saihm_forget`, `saihm_status`, `saihm_share`, `saihm_revoke_share`,
`saihm_governance_propose` and `saihm_governance_vote`. The two governance tools are
present but answer "governance unavailable" for now. It also registers `saihm_join`,
the bootstrap tool that answers "Join SAIHM" or "Add SAIHM": on by default, removed by
`SAIHM_SELF_JOIN=0`. So a client lists nine tools by default, and eight with
`SAIHM_SELF_JOIN=0`.

## Step 1 — write the MCP config

The server is local (stdio), starts with `npx`, and needs Node.js 24.13.1 or later.
Write the entry in the host's own format, and merge it into what is there rather
than overwriting it. Per host (from each provider's documentation;
`README.md` has a ready block for each; the configurations for Claude Code, Gemini
CLI and the OpenAI Agents SDK are presented as tested, the others are documented from
each vendor's own documentation, and every one is subject to change at the vendor's
discretion):

- **Claude Code:** `claude mcp add --env SAIHM_ENDPOINT_URL=https://saihm.net/mcp --env SAIHM_ERASE_CONFIRM=1 --env SAIHM_AUTO_SAVE=1 --transport stdio --scope user saihm -- npx -y @saihm/mcp-server-pro`.
  If the first start times out, set `MCP_TIMEOUT=60000` in the environment Claude
  Code starts from.
- **Claude Desktop:** `claude_desktop_config.json` (Settings > Developer > Edit
  Config), the entry below without `timeout`.
- **Codex CLI and the ChatGPT desktop app:** `~/.codex/config.toml`, which both read, a
  `[mcp_servers.saihm]` table with `command`, `args`, `env` and `startup_timeout_sec = 60`
  (the default is 10).
- **OpenAI Agents SDK:** `MCPServerStdio(name="saihm", params={"command": "npx",
  "args": ["-y", "@saihm/mcp-server-pro"], "env": {...}},
  client_session_timeout_seconds=60)` (the default is 5).
- **Gemini CLI:** `~/.gemini/settings.json`, the entry below without `timeout`:
  Gemini reads `timeout` in milliseconds, and its default is 10 minutes. Its
  `gemini mcp list` check waits only a few seconds, so on the first start, while
  `npx` downloads, it can show the server disconnected; check again.
  Personal Google accounts are no longer served in the Gemini CLI (since
  2026-06-18); as of October 2026 it needs a Gemini API key or a Gemini Code
  Assist Standard or Enterprise license.
- **Antigravity CLI:** `~/.gemini/config/mcp_config.json` (or a project's
  `.agents/mcp_config.json`), the entry below without `timeout`. Check with
  `/mcp` inside the CLI.
- **Grok Build:** `~/.grok/config.toml`, a `[mcp_servers.saihm]` table with
  `command`, `args`, `env` and `startup_timeout_sec = 60` (the default is 30).
  Also loads an existing `saihm` entry from `~/.claude.json` or a project's
  `.mcp.json`, merged below `config.toml`.
- **VS Code (GitHub Copilot):** `~/.copilot/mcp-config.json` (in a remote session, on
  the remote side), the entry below with `"type": "stdio"` and `"tools": ["*"]`,
  without `timeout`. `.vscode/mcp.json`
  belongs to VS Code's Local harness, which VS Code removes in February 2027.
- **Cline:** the entry below, with `"timeout": 60` (seconds). In the editor: Cline
  panel > MCP Servers > Configure > Configure MCP Servers. The CLI reads
  `~/.cline/data/settings/cline_mcp_settings.json`; `cline mcp install` writes a
  nested `transport` object with no `timeout` and no `env`, so add `"timeout": 60`
  beside `transport`.
  If the tools don't appear the first time, run
  `npx -y @saihm/mcp-server-pro --version` in a terminal (it downloads the package,
  prints its version and exits), then restart Cline.
- **Other hosts that take `mcpServers` JSON:** the entry below. Keep `timeout` only
  where the host documents it in seconds.

```json
{
  "mcpServers": {
    "saihm": {
      "command": "npx",
      "args": ["-y", "@saihm/mcp-server-pro"],
      "env": {
        "SAIHM_ENDPOINT_URL": "https://saihm.net/mcp",
        "SAIHM_ERASE_CONFIRM": "1",
        "SAIHM_AUTO_SAVE": "1"
      },
      "timeout": 60
    }
  }
}
```

`SAIHM_ERASE_CONFIRM` at `1`, in every host's `env`, has SAIHM ask the user before it erases
a memory, where the host can show a question. As of December 2026, Gemini CLI, Cline and the
OpenAI Agents SDK cannot, and others, such as Claude Desktop, might not: there SAIHM erases as
soon as the agent asks for it. Once the host lists the tools, the description of
`saihm_forget` says so where this host cannot show the question. Tell the user in one
sentence which of the two holds. For a job that runs on its own, write
`0`.

`SAIHM_AUTO_SAVE` at `1`, in every host's `env`, has SAIHM tell the agent to save as the user
goes: decisions, corrections, facts and notes for later, and where work stopped, with one line
each time that says so, and never a secret. Tell the user that in one friendly sentence, and
that each save counts toward their plan's allowance. If they would rather be asked first, write
`ask`; if they do not want it, `0`. For a job that runs on its own, or an app that other people
talk to, write `0`. Cline and the OpenAI Agents SDK do not pass it on to the agent (December
2026): there, tell the user that it saves when asked. In a project's settings file that others
use, too, leave the setting out.

In an entry that is there already, leave both settings as they are, also where one is missing,
unless the user wants it changed.

Host note: From 0.11.2 the default endpoint is `https://saihm.net/mcp`. Versions 0.11.1 and earlier default to the previous host, `saihm.coti.global`, which serves SAIHM only until March 31, 2027: upgrade, and where the settings name that host, set `SAIHM_ENDPOINT_URL` to `https://saihm.net/mcp`.

To make the first start quick on any host, run
`npx -y @saihm/mcp-server-pro --version` in a terminal first: it downloads the
package, prints its version and exits. Name no version in the entry: `npx` then gets the
newest one at each start.

**The start-up setting is required, not decorative.** The first start downloads the
package with `npx`, which takes longer than some hosts wait by default: the Cline
CLI, without `timeout`, waits only a few seconds. A server that misses the deadline
is skipped **silently** — the tools simply never appear, with no error surfaced in
the chat. If this server seems absent after install, check the start-up setting
first, then that the file is valid JSON: a trailing comma, a non-breaking space
(U+00A0) pasted from an email or web page, or a single backslash in a Windows path
(use forward slashes) invalidates the whole file. In Claude Code, `claude mcp list`
shows whether the server connected and says so when a config file is not valid JSON
(a broken `~/.claude.json` may then be replaced by a fresh one without the servers,
and the original kept under `~/.claude/backups/`: fix that copy and put it back);
`python3 -m json.tool <file> > /dev/null && echo valid` checks a file without
printing it; where Python is not installed, Node.js does the same:
`node -e "let t;try{t=require('fs').readFileSync(process.argv[1],'utf8')}catch{console.log('file not found or not readable');process.exit(1)}try{JSON.parse(t);console.log('valid')}catch{console.log('not valid');process.exit(1)}" <file>`
(keep the `try`: Node's own parse error quotes part of the file). On Windows, in
Command Prompt: `py -m json.tool <file> > NUL && echo valid`, writing
`"%USERPROFILE%\.claude.json"` for `~/.claude.json`. Never print a config file: it
can hold other servers' credentials, and your transcript keeps what you print.

Do **not** ask the user for an API key, token, or master secret at this step.
The free path needs none, and the master secret in particular must never be
pasted into a third-party config store — see *Paid tiers* below.

## Step 2 — verify

Have the user restart the client, then confirm that the host lists tools under the
`saihm` server. Nine should appear by default (eight with `SAIHM_SELF_JOIN=0`). If zero
appear, revisit the start-up setting first, then confirm `npx` is on `PATH`.

Do not call `saihm_join` as a smoke test — see below. To verify liveness
without side effects, `saihm_status` is read-only. Before there is an identity, it answers
that there is no memory yet, which shows that the server works; from then on it also names
the version that runs (`clientVersion`).

## Step 3 — tell the user (always)

Once the tools appear, tell the user that memory is installed but not yet
activated. If they already have a SAIHM identity, they bring it rather than
joining (see point 3 below); if they are new, saying
**"Add SAIHM"** activates it; if this agent is for their company's Enterprise plan,
they do not join (see "A company Enterprise plan" below). Do this whether or not they
asked: they cannot ask for something they do not know exists. Say it once, in
your own words, and do not call `saihm_join` yourself.

## Step 4 — activation (only when the user, after the install, asks for it, as in "Add SAIHM")

If the user is connecting this agent to a company Enterprise plan, do not call
`saihm_join`: follow "A company Enterprise plan" below. Otherwise, when they ask,
call `saihm_join`. The first call that would create a key answers with a question:
whether they already have an identity to bring. Put it to them once, in your own
words, and if they want a new one and have a GitHub account, call `saihm_join` again
with `newIdentity: true`. It generates a 32-byte master secret locally at
`~/.saihm/free-identity.key` (mode 600) and returns a one-time device sign-in link
plus a short code. It also writes `join-settings.json` beside the key: `SAIHM_AUTO_SAVE`, as
this host has it or at `1`, and `SAIHM_ERASE_CONFIRM` at `1`, for every host on this computer
that uses the key and does not set them itself. The user does the next part, in a browser: they open the link,
sign in to GitHub, enter the code, and approve. That step confirms a unique person.
The secret never leaves the machine. A user without a GitHub account, or one whose
account the join refuses with `github_too_new` or `github_no_activity`, can start
from <https://saihm.net/free> instead, which signs in with Google or Microsoft and
gives the user their key and the steps to connect their assistant: let them follow
those steps themselves. A refused join leaves its key file in `~/.saihm`: the new
key then goes in another folder outside their projects, and
`SAIHM_MASTER_SECRET_FILE` names it. Never have them paste the key into the chat,
and do not call `saihm_join` for them.

If the join is interrupted: the key file is written when the join starts, before
approval, and it stays if the join stops while it waits. Calling `saihm_join` again
on the same machine uses that same key, so it is the same identity, and no second
key is written. While a join waits for approval, the memory tools answer with its
steps (an identity that was already active keeps working). To stop a join the user does not want, they stop the command or end the
session, and do not enter the code; it expires after the time the join shows. Leave
the key file in place: a later join on this machine uses it.

Three things to tell the user, in your own words:

1. **`saihm_join` is one-time.** It claims a limited free allowance for this
   device identity. Do not call it speculatively, in a loop, or to test that
   the install worked. Its first call asks whether they already have a SAIHM
   identity: a join creates a NEW, EMPTY memory, so pass `newIdentity: true` only
   once they confirm they want one. In a hosted or cloud session that starts fresh
   each time, or in a CI job, do not join there either: they join on their own
   computer, then bring that identity in (point 3). Where it can tell that the home
   directory is discarded when the session ends, or is a CI runner's that later jobs
   can reach (the host marks a hosted or CI session, or `SAIHM_EPHEMERAL_HOME` is
   set to `1`), it refuses to create a key; only the environment's owner can override
   that, and only for a home that is kept and theirs alone.
2. **`~/.saihm/free-identity.key` is the only copy of their key.** Advise
   backing it up. If it is lost, no one — including SAIHM — can open their
   cells. That is the point of the design, and it is not recoverable.

3. **A second computer, or a hosted agent.** Offer sharing first: a separate
   identity on the second machine (the free start is one per person) plus `saihm_share` (which takes an optional
   `expiryEpoch` in whole hours since the UNIX epoch, e.g. `498192` for 2026-11-01
   00:00 UTC) keeps work and personal apart, and a share can be revoked where a
   copied key cannot. The sharing side needs the other's identity record, which
   `npx -y @saihm/mcp-server-pro identity-record <file>` writes, run by the user
   with the `SAIHM_*` settings that agent's client uses
   (*Commands you run in a terminal* in `REFERENCE.md` says how): public keys and
   the agent ID only, safe to send. `saihm_share` takes the file's full path as
   `recipientRecordFile` (or its `identityRecord` as `recipientRecord` and its
   `agentIdHash` as `recipientPinnedAgentIdHashHex`). The reading side needs only
   the sharer's agent ID, as the user gives it, and the memory's cellId:
   `saihm_recall` takes them as `sharerPinnedAgentIdHashHex` and `cellId`. If they
   want the SAME memory there, have them run
   `npx -y @saihm/mcp-server-pro export-identity` on the machine that holds the key,
   with the same `SAIHM_*` settings their MCP client uses there
   (*Commands you run in a terminal*, too), and set the two values it writes,
   `SAIHM_IDENTITY` and `SAIHM_IDENTITY_PASSPHRASE`, in the other environment's own
   variables or secrets settings, then start a new session (on
   another computer of theirs, prefer a copy of the key file, placed before the server
   starts, if no key is there yet).
   Never run `saihm_join` there: it mints an unrelated identity with an empty
   memory. Never ask them to paste either value into the chat, never write either
   into a file, and never open or print the export file.

Set `SAIHM_SELF_JOIN=0` to suppress `saihm_join` and expose only the canonical
eight tools; a key file then has to be named in the settings, with the plan
(`SAIHM_MASTER_SECRET_FILE`, `SAIHM_TIER`).

## Paid tiers

If the user already has a master secret, have them save it to a new file readable
only by them (never by pasting it into the chat) and point at it with
`SAIHM_MASTER_SECRET_FILE`. A plan paid by card or M-PESA needs nothing more: the client
finds it at sign-in. With `SAIHM_SELF_JOIN=0`, set `SAIHM_TIER` for every plan:
`FREE` for a plan paid by card or M-PESA, which the client then finds at sign-in. Prefer
the file over `SAIHM_MASTER_SECRET_HEX` for the reason given in step 1: an
inline secret lands in the config store itself, which is frequently synced
between machines. Have the user write the value; do not ask them to read it out
to you. Full option table: see `REFERENCE.md`.

Prices are on https://saihm.net/pricing. The `upgrade` command, which the user runs
with the `SAIHM_*` settings the client uses (*Commands you run in a terminal* in
`REFERENCE.md`), prints a card checkout link, which keeps the user's key and
memories. After paying there is nothing to add to the client's settings: each client
that runs SAIHM 0.15.0 or later finds the plan at its next sign-in, within the hour.
On the computer where `upgrade` ran, a restart finds it at once; on another computer
a restart reuses the sign-in kept there until it expires, within the hour. Do not
set `SAIHM_TIER` to a plan paid by card or M-PESA: a paid `SAIHM_TIER` is kept as set, so a
later plan change would not be followed. This program cannot sign in on a plan paid
in stablecoin: the user emails ops@saihm.net to connect it. To keep the key they
have and its memories, they pay with the card link.

## A company Enterprise plan

An agent in a company Enterprise plan does not join and does not pay: the plan owner
[adds its agent ID to a slot](https://saihm.net/enterprise/owner). When the user
says this agent is for such a plan, run this once in a terminal on the machine where
the host runs, or have the user run it:

```sh
npx -y @saihm/mcp-server-pro identity-record --create
```

It writes the key, mode 600, to `~/.saihm/free-identity.key` (in `SAIHM_HOME` when
that is set) with no device sign-in, marks it for the plan, shows the key's path and
prints the identity record. The user gives the plan owner the record's
`agentIdHash`, all 64 characters (the `saihm_status` text shows only the first 16).
In the MCP config, keep what step 1 wrote, add `SAIHM_MASTER_SECRET_FILE` with
the key's full path, and leave `SAIHM_TIER` unset; with `SAIHM_SELF_JOIN=0`, set
`SAIHM_TIER` to `FREE`. The client finds the plan at sign-in once the slot is
filled; until then, memory calls say the key is set up for a company Enterprise
plan. Do not call `saihm_join` for this key: on the marked key it starts nothing.
Where an identity is already configured, the command creates nothing (for a key of
its own, set `SAIHM_HOME` to another folder outside the user's projects first, and
in the MCP config too; on Windows, to one inside the user's own folder, since every user
of the computer can read one outside it), and `identity-record` without `--create` prints that
identity's agent ID. Never open or print the key file.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| No tools appear, no error | Start-up setting missing or too low, or the config file is not valid JSON — see step 1 |
| Tools appear, calls fail | `SAIHM_ENDPOINT_URL` unreachable, or the service is down: https://saihm.net/status-systems.json |
| Memory tools say the join is waiting for approval | The user has not approved yet. They open the link, sign in, enter the code and approve; the join then finishes by itself and the next memory call works, with no second `saihm_join` |
| A memory call asks "Free join waiting?" | The identity has no free memory yet: the user approves the join they started, or says "Add SAIHM", which reuses the key that is there. An agent in a company Enterprise plan does not join: the plan owner adds its agent ID to a slot |
| A call fails with `quota_hard_cap` | The allowance of the key's plan is used up. A paid plan's starts again each month; on the free plan, the user can still list and erase memories, and the message gives the command for a paid plan, which keeps every one |
| "SAIHM could not sign in: too many sign-ins in a short time" | Wait the time it names, then try again |
| Tool calls report no identity | New user: `saihm_join` not yet run. Second machine or hosted session: `SAIHM_IDENTITY` and its passphrase not set there (point 3). Company Enterprise plan: no key yet, or, with `SAIHM_SELF_JOIN=0`, `SAIHM_MASTER_SECRET_FILE` not set (see "A company Enterprise plan") |
