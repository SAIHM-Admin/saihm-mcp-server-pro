# SAIHM — memory for AI agents

**An advanced sovereign, encrypted, shareable, persistent, enterprise-class memory protocol
for AI agents.** Consumer-class tools remember; SAIHM can prove what it remembers, shares,
and erases. Your assistant keeps what matters across sessions, models and vendors. Share a
memory with someone else's agent, take it back, or erase it for good.

[![npm version](https://img.shields.io/npm/v/@saihm/mcp-server-pro.svg)](https://www.npmjs.com/package/@saihm/mcp-server-pro)
[![license](https://img.shields.io/npm/l/@saihm/mcp-server-pro.svg)](./LICENSE)
[![Star on GitHub](https://img.shields.io/badge/GitHub-Star-181717?logo=github&logoColor=white)](https://github.com/SAIHM-Admin/saihm-mcp-server-pro)
[![Sponsor SAIHM](https://img.shields.io/badge/Sponsor-SAIHM-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/SAIHM-Admin)
[![Subscribe on YouTube](https://img.shields.io/badge/YouTube-Subscribe-FF0000?logo=youtube&logoColor=white)](https://www.youtube.com/@SAIHM-Memory?sub_confirmation=1)
[![Follow on X](https://img.shields.io/badge/X-Follow-000000?logo=x&logoColor=white)](https://x.com/SAIHMemory)

<table>
  <tr>
    <td width="50%"><a href="https://www.youtube.com/watch?v=3b0VVFRR7O8"><img src="https://img.youtube.com/vi/3b0VVFRR7O8/maxresdefault.jpg" alt="Watch on YouTube: SAIHM Short Overview, 6 minutes" width="100%"></a></td>
    <td width="50%"><a href="https://www.youtube.com/watch?v=t3rXudDKank"><img src="https://img.youtube.com/vi/t3rXudDKank/maxresdefault.jpg" alt="Watch on YouTube: SAIHM Detailed Overview, 30 minutes" width="100%"></a></td>
  </tr>
  <tr>
    <td align="center"><b>▶ SAIHM Short Overview</b><br>6 minutes</td>
    <td align="center"><b>▶ SAIHM Detailed Overview</b><br>30 minutes</td>
  </tr>
</table>

**Enjoyed them?** Like the videos, [subscribe to the SAIHM channel](https://www.youtube.com/@SAIHM-Memory?sub_confirmation=1),
and turn on notifications with the bell 🔔 to hear about new videos and updates.

**Prefer to read?** [The SAIHM manual](https://saihm.net/manual)
([PDF](https://saihm.net/manual/SAIHM-Manual.pdf)) is a decision-maker's guide to SAIHM and
[SHM](#shm--super-human-memory).

AI assistants forget everything when the session ends. SAIHM gives yours a memory
that doesn't — one that follows you to a different assistant, a different model,
or a different company's product.

**Encrypted before it leaves your machine.** Neither the storage nor SAIHM can read your
memories. There is nothing to switch on. With your key in a file, as in the standard
setup, SAIHM also keeps a copy of your memories on your own device for fast recall,
readable only by your account. The copy is encrypted under your key once every AI client
that uses the key runs SAIHM 0.16.0 or later, and [one setting](#how-it-works) turns it
off.

## Start free — one command

Connecting an agent to your company's Enterprise plan? Skip the start and see
[Connect an agent to a company Enterprise plan](#connect-an-agent-to-a-company-enterprise-plan).

Open a terminal on the computer where your AI app runs, and paste this line:

```sh
npx -y --engine-strict @saihm/mcp-server-pro@latest start
```

No card and no wallet. You need Node.js 24.13.1 or later. The first run downloads the package,
which can take a minute before anything appears. Then you answer two questions:

1. **Sign in with Google, Microsoft or GitHub?** You do it once, to confirm that you're a real
   person. Your key is made on your computer and stays there.
2. **Add SAIHM to your AI apps?** It names the ones it finds: Claude Code, Claude Desktop, Cursor,
   VS Code with GitHub Copilot, GitHub Copilot CLI, Codex CLI, the ChatGPT desktop app, Gemini CLI,
   Antigravity CLI and Cline.

It ends by saving a first memory and showing it to you. Restart your AI app and say
**"Recall my SAIHM memories."** You're running.

Keep a copy of your key somewhere safe: it is the only key to your memory. Ctrl+C stops the
command at any time. Run it again, and it goes on from there with the same key. In Windows
PowerShell, write `npx.cmd` in place of `npx`.
[What the command does, step by step](./REFERENCE.md#the-one-command-start).

### Other ways to start

**A computer with no browser, or an agent that does it for you?** `free-join` shows a link and a
short code. You approve it on any device with your GitHub account (not a new one, or one with
nothing public on it). Then `add-client` adds SAIHM to one app, here Claude Code:

```sh
npx -y --engine-strict @saihm/mcp-server-pro@latest free-join &&
npx -y --engine-strict @saihm/mcp-server-pro@latest add-client claude
```

For another client, put its name in place of `claude`: `claude-desktop`, `cursor`, `codex`, `gemini`,
`antigravity`, `copilot`, `cline` or `vscode`. In Windows PowerShell, write `npx.cmd` in place of
`npx` and run the two lines one after the other, without `&&`. `free-join` waits for your approval
until the code expires, about 15 minutes. If you ran it alone,
[add SAIHM to your AI client](#add-saihm-to-your-ai-client) next.

**An assistant in the cloud, or no terminal?** Start at <https://saihm.net/free>: you sign in with
Google or Microsoft, and the page gives you your key and the steps to connect your assistant. Keep
your key safe: it is the only key to your memory. It is already active, so skip *"Join SAIHM"* and
*"Add SAIHM"*: there is nothing to join.

**Coming from Microsoft Marketplace?** Start at <https://saihm.net/microsoft>: sign in
with your Microsoft account on the computer where your AI client runs, and create your
free key there.

**Rather let your assistant set it up?** Install SAIHM in your AI client first: for Claude
Code that is the one command under [Claude Code](#claude-code-anthropic), and the other
clients are [below](#add-saihm-to-your-ai-client). Restart the client, then say **"Add
SAIHM"** to your assistant. It asks whether you already have a SAIHM identity, then runs
the same setup and gives you the same link and code to approve.

**If a start or a join is interrupted**, run it again on the same machine: it reuses the key it
already created, so you keep the same identity. To cancel it, stop it and don't approve the
sign-in; its code or link expires on its own. Keep the key file either way.
[Joining in detail](./REFERENCE.md#joining-in-detail).

## Connect an agent to a company Enterprise plan

In a company Enterprise plan, the plan owner gives each agent a slot. The agent needs no
sign-up and no join of its own, only its key:

1. On the computer where the agent's AI client runs, create the key:

   ```sh
   npx -y @saihm/mcp-server-pro identity-record --create
   ```

   It saves the key in `~/.saihm` (or your `SAIHM_HOME`), readable only by you, with no
   browser sign-in, and shows the full path. Back the key up: it is the only key to this
   agent's memory. Where a SAIHM key is already set up, the command creates nothing and
   says so: for a key of its own, set `SAIHM_HOME` to another folder outside your projects
   first, and in the client's settings too. On Windows, choose a folder inside your own user
   folder, such as `C:\Users\you\saihm-work`: in one outside it, every user of the computer
   can read the key.
2. Give the plan owner the agent ID the command prints: the `agentIdHash` value, all 64
   characters. The owner [adds it to a slot](https://saihm.net/enterprise/owner).
3. Add [your client's block](#add-saihm-to-your-ai-client) and name the key file in its
   settings, with the full path the command showed, on Windows with forward slashes
   (`C:/Users/you/...`). Leave `SAIHM_TIER` out:

   ```json
   "env": {
     "SAIHM_ENDPOINT_URL": "https://saihm.net/mcp",
     "SAIHM_ERASE_CONFIRM": "1",
     "SAIHM_AUTO_SAVE": "1",
     "SAIHM_MASTER_SECRET_FILE": "/home/you/.saihm/free-identity.key"
   }
   ```

   With `SAIHM_SELF_JOIN=0`, also set `"SAIHM_TIER": "FREE"`: SAIHM still switches to the
   slot's plan when it signs in.
4. Restart the client and say **"Recall my SAIHM memories."** Once the owner has filled the
   slot, SAIHM finds the plan when it signs in. Until then, a memory call says the key is
   set up for a company Enterprise plan.

There is nothing to join in that client. Each agent's key opens a memory of its own, and
agents share what others need. When a person leaves, save their agent's memories to a file,
on their computer, with [one command](#all-your-memories-in-a-file-of-your-own). Check that
file and move it off that computer, then have the agent erase what they must not keep. Have
colleagues end what they share with it, and only then empty the slot: that agent's key
could open the rest again on another plan. The [reference](./REFERENCE.md#joining-in-detail)
has the details, including how to use the key as a personal identity instead.

## Add SAIHM to your AI client

The configurations below for Claude Code, Gemini CLI and the OpenAI Agents SDK are
presented as tested ([which clients are checked](./REFERENCE.md#which-clients-are-checked));
the others are documented from each vendor's own documentation. Every configuration is
subject to change at the vendor's discretion.

SAIHM runs on your machine as a local MCP server that your AI client starts with
`npx`, so you need Node.js 24.13.1 or later. The package is
[`@saihm/mcp-server-pro`](https://www.npmjs.com/package/@saihm/mcp-server-pro) on npm,
and the official [MCP Registry](https://registry.modelcontextprotocol.io) lists it as
`io.github.SAIHM-Admin/saihm-mcp-server-pro`.

Find your client below, add its block, and restart the client. Four tips:

- **Keep the file valid.** A trailing comma, a non-breaking space copied from an email or
  a web page, or a single backslash in a Windows path makes a JSON settings file invalid.
  Paste through a plain-text editor.
- **Keep the start-up setting.** The first start downloads the package. Where a block
  sets a longer start-up time, keep it, so the tools appear on the first try.
- **Download it once first.** Run `npx -y @saihm/mcp-server-pro --version` in a
  terminal. It downloads the package, prints its version and exits, so the client's
  first start is quick.
- **Others open the project, too?** Where a block can go into a project's own settings file,
  leave `SAIHM_AUTO_SAVE` out of that file, so that each person decides for their own agent
  ([more](#what-your-agent-saves-by-itself)).

Each block follows that client's own documentation. Before every release, the server
is started from these blocks in Claude Code, Gemini CLI and the OpenAI Agents SDK to
confirm it connects. Each client's fine print is in the
[reference](./REFERENCE.md#client-setup-in-detail).

**Adding another AI client on this computer?** It uses the key already in `~/.saihm` by
itself, so don't join again there: add its block, restart it and say *"Recall my SAIHM
memories."* Give it the same settings as your first client:

- **Your key in another folder or file:** set the same `SAIHM_HOME`, or the same
  `SAIHM_MASTER_SECRET_FILE`, in its block.
- **Your key in the first client's settings:**
  [save it in a file](./REFERENCE.md#commands-you-run-in-a-terminal) and name that file in
  the new block, as `SAIHM_MASTER_SECRET_FILE`.
- **A paid plan:** nothing to add if you paid by card or M-PESA: each client finds your
  plan when it signs in. For a plan paid in stablecoin, email ops@saihm.net to connect it.

Or let SAIHM add the block: run `npx -y @saihm/mcp-server-pro add-client cursor` in a
terminal, with your first client's
[`SAIHM_*` settings](./REFERENCE.md#commands-you-run-in-a-terminal) if it has any. The new
block takes them, never a key itself, and switches on
[the question before an erase](#things-to-say) and
[saving as you go](#what-your-agent-saves-by-itself). To change a setting later, name it in the
terminal and run the command again: the rest of the block stays. The command also takes
`claude`, `claude-desktop`, `codex`, `gemini`, `antigravity`, `copilot`, `cline` and
`vscode`, and keeps a copy of the file as it was. For Codex CLI it creates `config.toml`
when there is none; when there is one, it prints the table to paste at the end of that
file, after `codex mcp remove saihm` removes any earlier entry, a key in its settings
included ([details](./REFERENCE.md#adding-another-client-on-this-computer)).

### Claude Code (Anthropic)

One command adds SAIHM for all your projects:

```sh
claude mcp add --env SAIHM_ENDPOINT_URL=https://saihm.net/mcp --env SAIHM_ERASE_CONFIRM=1 --env SAIHM_AUTO_SAVE=1 --transport stdio --scope user saihm -- npx -y @saihm/mcp-server-pro
```

If the tools don't appear after the first start, run
`npx -y @saihm/mcp-server-pro --version` once in a terminal and start Claude Code again,
or give the server more time: `MCP_TIMEOUT=60000 claude` (bash and zsh). `claude mcp list`
shows whether it connected.
For Claude Code on the web, see [Hosted agent environments](#hosted-agent-environments).

### Claude Desktop (Anthropic)

Open **Settings > Developer > Edit Config**, add the `"saihm"` entry inside
`mcpServers`, then quit and reopen Claude Desktop:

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
      }
    }
  }
}
```

Claude Desktop starts the server with the Node.js installed on your machine, so
install Node.js first. If the tools don't appear the first time, run
`npx -y @saihm/mcp-server-pro --version` in a terminal, then quit and reopen Claude Desktop.

### Codex CLI (OpenAI)

Add this to `~/.codex/config.toml`, which the ChatGPT desktop app reads, too, or to a project's
`.codex/config.toml`:

```toml
[mcp_servers.saihm]
command = "npx"
args = ["-y", "@saihm/mcp-server-pro"]
env = { SAIHM_ENDPOINT_URL = "https://saihm.net/mcp", SAIHM_ERASE_CONFIRM = "1", SAIHM_AUTO_SAVE = "1" }
startup_timeout_sec = 60
```

Check it with `codex mcp list`, or type `/mcp` in Codex CLI or the ChatGPT desktop app. In ChatGPT,
use the desktop app: SAIHM runs on your own computer.

### OpenAI Agents SDK (Python)

```python
import asyncio
from agents import Agent, Runner
from agents.mcp import MCPServerStdio

async def main():
    async with MCPServerStdio(
        name="saihm",
        params={
            "command": "npx",
            "args": ["-y", "@saihm/mcp-server-pro"],
            "env": {
                "SAIHM_ENDPOINT_URL": "https://saihm.net/mcp",
                "SAIHM_ERASE_CONFIRM": "1",
                "SAIHM_AUTO_SAVE": "1",
            },
        },
        client_session_timeout_seconds=60,
    ) as saihm:
        agent = Agent(name="Assistant", mcp_servers=[saihm])
        result = await Runner.run(agent, "Recall my SAIHM memories.")
        print(result.final_output)

asyncio.run(main())
```

The 60-second timeout gives the first `npx` download time to finish. Pass secrets
from the environment, never as literals in your code. This SDK cannot show
[the question before an erase](#things-to-say) yet, and it does not pass SAIHM's instructions
on: your agent [saves by itself](#what-your-agent-saves-by-itself) only if your own
`instructions` tell it to. If other people talk to it, set `SAIHM_AUTO_SAVE` to `0`.

### Gemini CLI (Google)

Add this to `~/.gemini/settings.json` (all projects) or `.gemini/settings.json` (one
project):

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
      }
    }
  }
}
```

Or install the Gemini CLI extension, which adds this entry without `SAIHM_ERASE_CONFIRM` and
`SAIHM_AUTO_SAVE` (a join with 0.18.0 or later [sets both](#what-your-agent-saves-by-itself)):
`gemini extensions install https://github.com/SAIHM-Admin/saihm-mcp-server-pro`.

Run Gemini CLI in a folder you trust, since it starts local servers only there. Check
with `gemini mcp list`, or `/mcp` inside Gemini CLI.

Since 2026-06-18, Google no longer serves personal Google accounts in the Gemini CLI:
signing in with one answers "This client is no longer supported for Gemini Code Assist
for individuals". As of October 2026 the Gemini CLI still works with a Gemini API key,
or with a Gemini Code Assist Standard or Enterprise license.

### Antigravity CLI (Google)

Add this to `~/.gemini/config/mcp_config.json` (all projects) or `.agents/mcp_config.json`
in a project:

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
      }
    }
  }
}
```

Type `/mcp` inside Antigravity CLI to see whether it connected. If the tools don't appear
the first time, run `npx -y @saihm/mcp-server-pro --version` in a terminal, then reload the server there.

### Grok Build (xAI)

Add this to `~/.grok/config.toml`, or to a project's `.grok/config.toml`:

```toml
[mcp_servers.saihm]
command = "npx"
args = ["-y", "@saihm/mcp-server-pro"]
env = { SAIHM_ENDPOINT_URL = "https://saihm.net/mcp", SAIHM_ERASE_CONFIRM = "1", SAIHM_AUTO_SAVE = "1" }
startup_timeout_sec = 60
```

Grok Build also picks up an existing `saihm` entry from `~/.claude.json` or a
project's `.mcp.json`, so if you already added it for another client you may not need
this step. Check it with `grok mcp list`, or `grok mcp doctor saihm`.

### GitHub Copilot in VS Code (Microsoft)

Add this to Copilot's user settings file, `~/.copilot/mcp-config.json` (make the file, and its
folder, if they are not there; in a remote session, on the remote side), then start a new
Copilot session:

```json
{
  "mcpServers": {
    "saihm": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@saihm/mcp-server-pro"],
      "tools": ["*"],
      "env": {
        "SAIHM_ENDPOINT_URL": "https://saihm.net/mcp",
        "SAIHM_ERASE_CONFIRM": "1",
        "SAIHM_AUTO_SAVE": "1"
      }
    }
  }
}
```

GitHub Copilot CLI reads the same file, and `copilot mcp list` shows the entry. An older
entry in `.vscode/mcp.json` or in your user `mcp.json` belongs to VS Code's Local harness,
which VS Code removes in February 2027. Once the entry above shows you the same memories,
remove the old one, so that SAIHM starts only once. If the old one holds a key, first
[save that key in a file](./REFERENCE.md#commands-you-run-in-a-terminal) and name that file
in the entry above, as `SAIHM_MASTER_SECRET_FILE`: without the key, its memories are lost.
If the tools don't appear the first time, run
`npx -y @saihm/mcp-server-pro --version` in a terminal, then start a new session.
For the GitHub Copilot cloud agent, see
[Hosted agent environments](#hosted-agent-environments).

### GitHub Copilot for enterprises (Microsoft)

If your company decides which MCP servers GitHub Copilot may run, an enterprise owner can
allow SAIHM:

1. If your company keeps an MCP allowlist, add SAIHM in the same form as the entries
   already on it, because in a list with command entries, Copilot can require every
   local server to match one.

   - In a list with command entries, add one with the command in this README's setup
     blocks:

     ```json
     { "serverCommand": ["npx", "-y", "@saihm/mcp-server-pro"] }
     ```

     VS Code's MCP server gallery installs SAIHM pinned to the current version and
     without `-y`, for example `["npx", "@saihm/mcp-server-pro@0.19.1"]`. Copilot matches
     the command and each argument exactly, so list each form your users run.
   - In a list without command entries, add `{ "serverName": "saihm" }`, and have your
     users add SAIHM with this README's setup blocks, which give it that name. A copy
     installed from VS Code's gallery carries a different name, so it doesn't match this
     entry.
2. Make sure the **MCP servers in Copilot** policy is on for your enterprise, or for the
   organizations that should use SAIHM.

If your company limits MCP servers to a registry, SAIHM's ID in the official MCP Registry
is `io.github.SAIHM-Admin/saihm-mcp-server-pro`. GitHub's
[guide to enterprise MCP allowlists](https://docs.github.com/en/enterprise-cloud@latest/copilot/how-tos/administer-copilot/manage-mcp-usage/configure-enterprise-allowlist)
covers the rest, including how entries are matched and how changes reach your users.

With a key file, as in the standard setup, SAIHM keeps a copy of each user's memories on
their device for fast recall, readable only by their account and encrypted under their key
once every client they run with that key is on 0.16.0 or later. Users who prefer not to
keep one can turn it off, as [How it works](#how-it-works) describes; the allowlist can't
do this for them.

### Cline

Add the `"saihm"` entry inside the existing `mcpServers` object of Cline's MCP settings.
In the editor, open the Cline panel, select the **MCP Servers** icon, then **Configure >
Configure MCP Servers**. The Cline CLI reads `~/.cline/data/settings/cline_mcp_settings.json`,
or the file `CLINE_MCP_SETTINGS_PATH` names. If that file does not exist yet, create it,
and its folder if needed, with the block below as its whole content.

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

`timeout` is in seconds in Cline: keep it, so the first `npx` download has time to finish.
After saving, restart the server from Cline's MCP settings if its tools don't appear, and
start a new session of the Cline CLI, which reads the file when it starts. If the tools
still don't appear, run `npx -y @saihm/mcp-server-pro --version` in a terminal once: it
downloads the package, prints its version and exits. Then restart the server again.

### Other MCP clients

For other clients that run local MCP servers from an `mcpServers` block, such as Cursor
or Windsurf, add the same `"saihm"` entry inside the existing `mcpServers` object. Keep a
start-up time of about a minute where your client has one, in the unit its documentation
gives. If the tools don't appear the first time, run `npx -y @saihm/mcp-server-pro --version`
in a terminal, then restart the client.

## Agent frameworks

Building agents in Python? The same encrypted memory plugs into the major frameworks. Each
adapter needs Node.js and encrypts on your machine. Versions of `saihm-adapters` before
0.1.4 keep a copy of your memories there that is not encrypted, unless your app sets
`SAIHM_RECALL_CACHE=0` from its first run. A paid plan goes
[in the app's settings](https://github.com/SAIHM-Admin/saihm-adapters#what-it-costs).

| Framework | What you get | Install |
|---|---|---|
| LangGraph | A long-term memory store for your graph | `pip install saihm-langgraph` ([repository](https://github.com/SAIHM-Admin/saihm-langgraph)) |
| CrewAI | One memory your whole crew shares | `pip install saihm-crewai` ([repository](https://github.com/SAIHM-Admin/saihm-crewai)) |
| LangChain | Chat history you own | `pip install "saihm-adapters[langchain]"` |
| LlamaIndex | Chat memory, and a retriever for RAG | `pip install "saihm-adapters[llamaindex]"` and `[rag]` |
| AutoGen | A memory your agent owns | `pip install "saihm-adapters[autogen]"` |

[saihm-adapters](https://github.com/SAIHM-Admin/saihm-adapters) brings them all together, with live
demos.

## Things to say

You talk to your assistant in plain language and name SAIHM, and it picks the tools.
Name SAIHM each time: some assistants, Claude Code among them, keep notes of their own,
and a request that does not name SAIHM may go there. Some starters for a team:

> Liberally use SAIHM to maximize token economy. Recall by topic instead of re-reading files, and save each decision as we make it.

> Recall only my SAIHM memories about the billing service, then give me its open decisions and next steps in five bullets before we write any code.

> Remember in SAIHM as a decision record: webhook retries use idempotency keys, decided 2026-10-20 by Dana; revisit if duplicate charges exceed 0.1%.

> Set a SAIHM invariant: before any SAIHM erase or share, show me the memory and ask me.

> Before we finish, save a SAIHM memory of what we changed, why, and what is still open, so any agent with my key can pick it up tomorrow.

> Share my SAIHM memory about the release runbook with the agent in ./identities/qa-agent.json, read-only, until Friday 17:00 UTC.

> A customer asked us to delete their data. Find every SAIHM memory of yours that mentions Acme Corp, show me each one, and erase them after I confirm.

> In this CI job, recall the team's SAIHM memory "release rules" and fail the job if the changelog breaks any of them.

The sharing starter needs your colleague's identity record, which one command makes (see
[Share with a colleague](#share-with-a-colleague)). The erasure starter covers one agent's
memories, so say it to each. The CI starter is best with an identity that holds only those
rules, set as in [Hosted agent environments](#hosted-agent-environments).

More prompts, and a case study of three agent roles doing the work of about twenty agents,
are in the [SAIHM manual](https://saihm.net/manual) and in [CASE-STUDY.md](./CASE-STUDY.md).

| Tool | What it does |
|---|---|
| `saihm_remember` | Encrypts on your machine, then stores it |
| `saihm_recall` | Fetches and decrypts on your machine |
| `saihm_forget` | **Permanently erases** one memory, or up to 20 at once. No undo |
| `saihm_status` | Your identity, plan, version and memory counts |
| `saihm_share` | Grants one memory, later edits included, to one agent, optionally with an expiry |
| `saihm_revoke_share` | Withdraws that grant |

Every tool is labeled for your AI tool to read, including which are read-only and
which one destroys data — so hosts that ask "are you sure?" before destructive
actions know when to ask. The reference has [the full tool list](./REFERENCE.md#tools), and
[CAPABILITIES.md](./CAPABILITIES.md) lists the commands, settings and error codes as well.

**"Forget" really means forget.** The key to that memory is destroyed, so the copy SAIHM
stores becomes permanently unreadable, by you and by SAIHM. This is how SAIHM answers a
GDPR Article 17 erasure request, and it is why there is no undo. A copy on another of your
devices goes at its next list or search ([How it works](#how-it-works)). The answer
confirms the erasure once the service's record of the key's destruction comes back with
it.

**SAIHM can ask you first.** With `SAIHM_ERASE_CONFIRM` at `1`, as in the setup blocks
above, SAIHM shows you which memory is meant and erases it when you type ERASE; leave the
field empty to keep it. At `0` it does not ask, which suits a job that runs on its own. If
you join with 0.18.0 or later, your join sets it, too
([more](#what-your-agent-saves-by-itself)). The setup you had before stays as it is: to be
asked there too, add the setting beside `SAIHM_ENDPOINT_URL` and restart the app. In an
app that cannot show a question, SAIHM erases when your agent asks for it. As of December
2026, Gemini CLI, Cline and the OpenAI Agents SDK cannot, and others, such as Claude
Desktop, might not. *"Show my SAIHM status"* says which it is in yours, as
`erase-question=` ([details](./REFERENCE.md#tools)).

### What your agent saves by itself

In a new SAIHM, your agent saves as you go: the setup blocks above have `SAIHM_AUTO_SAVE` at
`1`, and a join sets it, too. SAIHM then tells your agent to save what you decide or correct,
a fact that a later session will need, notes or a document you will ask about again, and where
you stopped when work goes on later. Your agent is told to say so in one line each time, to
save only what comes from you, and never to save a password, a key or another secret. An
instruction is no guarantee, so have a look at that line: *"Erase that memory from SAIHM"*
takes back what you do not want kept. Each save counts toward your plan's allowance. Once four
fifths of its saves are used, your agent is told so, one time in each session in which it saves,
and is asked to pass it on to you.

This works in an app that passes SAIHM's instructions on to its agent. As of December 2026,
Cline and the OpenAI Agents SDK do not: there your agent saves when you ask it to.

- **To be asked first,** set it to `ask`: your agent is told to offer it, and to save on your yes.
- **To switch it off,** set it to `0`: SAIHM's instructions then say nothing about saving, and your
  agent is not told when your saves run low. It may still save something now and then, as before
  0.18.0, and whenever you ask it to.
- **In every app at once?** A join with 0.18.0 or later writes `join-settings.json` beside your key,
  in `~/.saihm` or your `SAIHM_HOME`. It holds this setting and the question before an erase, for
  each app on that computer that uses the key and does not set them itself, as the setup blocks
  above do. It is yours to edit.

Restart the app after a change. For a job that runs on its own, or an app that other
people talk to, `0` is the right choice. Must nothing be saved there? Keep
`saihm_remember` out of the tools its settings allow. Did you have SAIHM before 0.18.0?
The update changes nothing here: your agent is told to save by itself only once you add
the setting, beside `SAIHM_ENDPOINT_URL` ([details](./REFERENCE.md#tools)). A project's
own settings file counts before yours in many apps, so leave the setting out of one that
others use, too.

## Agent Skills

[SAIHM Workforce](https://github.com/SAIHM-Admin/saihm-workforce) is a set of Agent Skills for
the AI clients that support them. They help an agent read less, pick up where it left off,
check its work before it ships, and remember why decisions were made. Its README names good
ones to start with. To set up your memory by goal:

```sh
npx skills add SAIHM-Admin/saihm-workforce --skill saihm-configure -g
```

`saihm-configure`, or this server's `saihm_configure` prompt (*Configure SAIHM memory*) in any
client that offers MCP prompts, saves your goals as a profile your sessions can apply.

## Your memories follow your key

Your memory belongs to your key, not to a computer — that's what makes it portable. The
key is created on your machine and never sent anywhere, which is exactly why SAIHM cannot
read your memories. **Keep a copy of the key file somewhere safe:** SAIHM cannot make you
another one, and whoever has it can read your memories. Setup shows where the file is, and
upgrading to a paid plan keeps the same key and every memory. If somebody else may have
your key, save your memories to [a file of your own](#all-your-memories-in-a-file-of-your-own),
check it, erase them, and ask those who share with you to end their shares. Then switch
SAIHM off in every AI client and app, and write to ops@saihm.net: we help you start again
with a new key.

**Using a second computer, or a hosted agent?** Three ways:

- **Same memory in a hosted agent** — on the machine that has your key, run, with the
  [`SAIHM_*` settings](./REFERENCE.md#commands-you-run-in-a-terminal) your AI client uses, if it has any:

  ```bash
  npx -y @saihm/mcp-server-pro export-identity
  ```

  It saves two values to a file only you can read: `SAIHM_IDENTITY` (your key, sealed) and
  `SAIHM_IDENTITY_PASSPHRASE` (the passphrase that opens it). Set both as environment
  variables or secrets wherever the memory should follow you, then start a new session.
  Don't say *"Join SAIHM"* or *"Add SAIHM"* there. Together the two values **are** your
  identity: keep them in a password manager, never in a chat or a repository, and delete
  the export file ([details](./REFERENCE.md#exporting-your-identity)).
- **Same memory on another computer of yours** — run the [one-command
  start](#start-free--one-command) there, too: before the sign-in, it says where to put a
  copy of your key's file, `free-identity.key`. Then run it again. Bring that copy by a USB
  stick or from device to device, never by mail or chat. If a key with a memory of its own
  is in use there, `start` goes on with that one: leave it, copy yours to another folder,
  and point `SAIHM_MASTER_SECRET_FILE` at that copy's full path. If you changed a SAIHM
  setting on the first computer, set it there, too. If you have a Recovery Key file instead,
  make the key file from its `masterSecret` value alone. Then say *"Recall my SAIHM
  memories."*
- **Keep work and personal apart** — start fresh on the second machine (the free start is
  one per person) and share across instead: *"Share my SAIHM notes on the launch with the agent in
  ./identities/work-agent.json until 17:00 UTC."* A share can
  be revoked or given an expiry, so the two stay separate. The side that shares needs the
  other's identity record, made as below; the side that reads needs only the sharer's
  agent ID and the memory's cellId.

### Share with a colleague

To share a memory with a colleague's agent, ask them for their identity record. They make
it with one command, on the machine that has their key, with the
[`SAIHM_*` settings](./REFERENCE.md#commands-you-run-in-a-terminal) their AI client uses, if it has any:

```sh
npx -y @saihm/mcp-server-pro identity-record your-name.json
```

It holds only their public keys and agent ID, so it is safe to send by email or chat:
nothing in it can read, change or erase their memory. Put the file in your project and
name it when you share, for example *"Share my SAIHM memory about the release runbook with
the agent in ./identities/qa-agent.json, read-only, until Friday 17:00 UTC."* Your agent
gives the file to SAIHM, which reads the record from it. A full path is surest: a relative
one is read from the folder the SAIHM server runs in. If the file reaches you by email or
chat, check the agent ID with your colleague another way and give it to your agent with
the share: SAIHM then refuses a file that names a different one. The record is not the
`export-identity` file: never send that one to anyone.

To read what you share, your colleague's agent signs in on its own plan, free, paid or a
slot in a company Enterprise plan, and needs only your agent ID and the memory's cellId,
which arrives with the share. Send them your agent ID yourself: the `identity-record`
command, run the same way with your settings, prints it. SAIHM checks the memory against
that agent ID before it opens it, and labels it with your agent ID as another agent's
memory, never as one of theirs, in the text and in the structured result alike, whichever
their AI client reads.

### All your memories in a file of your own

One command saves every memory of your key to a new file, as plain text that you and other
programs can read. Run it with the
[`SAIHM_*` settings](./REFERENCE.md#commands-you-run-in-a-terminal) your AI client uses, if it has any:

```sh
npx -y @saihm/mcp-server-pro export-memories my-memories.json
```

It takes what this device holds, and asks before it reads the others from your plan's
allowance. It never writes over a file. The new one is not encrypted: on macOS and
Linux only your user account can read it, unless the drive gives its files rights of
its own, as many USB sticks do; on Windows everyone who can open its folder can. Keep
it somewhere safe ([details](./REFERENCE.md#saving-all-your-memories-to-a-file)).

## Hosted agent environments

A hosted agent session usually starts on a fresh machine and discards its home
directory when it ends, so a key created there would be lost with it. Bring your
identity in instead: set the two `export-identity` values in the environment's own
settings — never in the chat — and start a new session, because the environment reads
its variables when a session starts. The server runs locally in the session and needs
to reach `saihm.net`, and npm for `npx`. The steps below follow each host's own
documentation; the [reference](./REFERENCE.md#hosted-agent-environments-in-detail)
covers proxies and the finer points. A CI job is one such environment: give it the
key file as a secret file, named by `SAIHM_MASTER_SECRET_FILE`, or set the two values as
the job's secrets. On a runner SAIHM does not recognize (the
[reference](./REFERENCE.md#configuration) lists the ones it does), also set
`SAIHM_EPHEMERAL_HOME=1`, so that SAIHM keeps no copy of your memories and no sign-in on
it. A copy or sign-in already written on a runner or another host stays until you delete it:
the `recall.`, `signin.` and `session.` files in `~/.saihm` (or your `SAIHM_HOME`).

- **Claude Code on the web** — in a dedicated environment that only you use, for
  repositories you trust, add both values under *Environment variables*: anyone who uses
  that environment can read them. Choose *Limited* network access, add `saihm.net` under
  *Allowed domains*, and leave *Allow package managers* checked, so `npx` can still reach
  npm. Then pass the values through the repository's `.mcp.json`:

  ```json
  {
    "mcpServers": {
      "saihm": {
        "command": "npx",
        "args": ["-y", "@saihm/mcp-server-pro"],
        "env": {
          "SAIHM_ENDPOINT_URL": "https://saihm.net/mcp",
          "SAIHM_ERASE_CONFIRM": "1",
          "SAIHM_AUTO_SAVE": "${SAIHM_AUTO_SAVE:-}",
          "SAIHM_IDENTITY": "${SAIHM_IDENTITY:-}",
          "SAIHM_IDENTITY_PASSPHRASE": "${SAIHM_IDENTITY_PASSPHRASE:-}",
          "SAIHM_TIER": "${SAIHM_TIER:-}",
          "SAIHM_PAYMENT_METHOD": "${SAIHM_PAYMENT_METHOD:-}",
          "CLAUDE_CODE_REMOTE": "${CLAUDE_CODE_REMOTE:-}"
        }
      }
    }
  }
  ```

  To have your agent [save as you go](#what-your-agent-saves-by-itself), add
  `SAIHM_AUTO_SAVE=1` to the environment variables, too. The file is shared with everyone who
  uses the repository, so each person decides that in an environment of their own.

  On your own machine, that repository then uses the key in `~/.saihm`. Never add
  `SAIHM_MASTER_SECRET_FILE` or `SAIHM_MASTER_SECRET_HEX` to it: either would commit your
  key or clash with the identity. If the tools don't appear, run `claude mcp list` in the
  session, and set `MCP_TIMEOUT=60000` in the environment variables to give the server
  longer to start.
- **GitHub Copilot cloud agent** — store the values as Agents secrets (repository
  *Settings → Secrets and variables → Agents*) named `COPILOT_MCP_SAIHM_IDENTITY` and
  `COPILOT_MCP_SAIHM_IDENTITY_PASSPHRASE`. The server runs beside every command the agent
  runs, so use this only in a repository whose code you trust. By default, Copilot code
  review can call the read-only tools on any pull request, so your memories could reach
  review comments: unless you want that, first turn off
  **Allow Copilot to use MCP tools when reviewing pull requests**. Then map the secrets in
  the repository's MCP configuration (*Settings → Copilot → MCP servers*):

  ```json
  {
    "mcpServers": {
      "saihm": {
        "type": "local",
        "command": "npx",
        "args": ["-y", "@saihm/mcp-server-pro"],
        "tools": ["saihm_recall", "saihm_remember", "saihm_status"],
        "env": {
          "SAIHM_ENDPOINT_URL": "https://saihm.net/mcp",
          "SAIHM_IDENTITY": "$COPILOT_MCP_SAIHM_IDENTITY",
          "SAIHM_IDENTITY_PASSPHRASE": "$COPILOT_MCP_SAIHM_IDENTITY_PASSPHRASE",
          "SAIHM_EPHEMERAL_HOME": "1"
        }
      }
    }
  }
  ```

  Copilot runs the listed tools without asking, so this list leaves out
  `saihm_forget` and the sharing tools. The settings leave out `SAIHM_AUTO_SAVE`, because other
  people can give Copilot tasks in that repository.
- **Elsewhere** — this should work on any host that runs local MCP servers, lets the
  server read both values, and lets it reach `saihm.net` and `registry.npmjs.org`. Put
  the values in the host's own secrets or environment settings, scoped to you alone, in
  an environment only you use: the agent, and every command it runs, may be able to
  read them. Add `SAIHM_EPHEMERAL_HOME=1` there if its home directory does not persist.
  Hosts that only connect to remote MCP servers cannot run this package.

Where it can tell that the home directory is temporary, or is a CI runner's home that later
jobs can reach, a join refuses to create a key there: join on your own computer and bring
your identity in. For an agent in a company Enterprise plan, create its key on a computer
whose home is kept, as in
[Connect an agent to a company Enterprise plan](#connect-an-agent-to-a-company-enterprise-plan),
and bring that key in the same way. Set `SAIHM_EPHEMERAL_HOME=0` only where the home is kept
and only you use it.

## See it run

- **Demos with Claude, GPT, DeepSeek, Qwen, Kimi and GLM** — offline, with sample
  answers, about a minute each, no account: <https://saihm-admin.github.io/saihm-demos/>.
  Save a memory, then prove you can erase it.
- **Token benchmark** — recalling a bounded set of memories instead of re-sending
  the whole conversation cut input tokens by **62.8%–85.9%** across a scripted
  multi-session task. Open, offline, reproducible:
  <https://github.com/SAIHM-Admin/saihm-token-benchmark>.

## What it costs

Start free. The free tier is a fixed, one-time allowance of writes, reads, and shares
for trying SAIHM on real infrastructure — it doesn't reset or refill. **No card, and
nothing to cancel.** Once it is used up you can still list your memories and erase them,
and upgrading keeps every one.

Paid plans are monthly; prices are on the [pricing page](https://saihm.net/pricing).
Upgrading keeps the same key and every memory you already have. Run it with the
[`SAIHM_*` settings](./REFERENCE.md#commands-you-run-in-a-terminal) your AI client uses, if it has any:

```sh
npx -y @saihm/mcp-server-pro upgrade PRO
```

That prints a checkout link tied to your identity, to open in a browser. After you pay,
there is nothing to change: every AI client that uses this key switches to the new plan on
its own within the hour. To switch one on this computer now, restart it, then say
*"Show my SAIHM status"*: it shows your plan and where it came from. A client on another
computer keeps its current sign-in until it expires, then switches, still within the hour.
A client pinned to a version before 0.15.0, such as one the VS Code gallery installed, must
be updated to 0.15.0 or later first. If SAIHM finds a plan already paid on the key,
`upgrade` says so and creates no second checkout.

When SAIHM says that a plan ended or was not found, and it renews by itself or a card
payment failed, wait an hour and look again, or email ops@saihm.net, before you pay: the old
plan may still be charged. To renew, run the `upgrade` command the message gives, with the
[`SAIHM_*` settings](./REFERENCE.md#commands-you-run-in-a-terminal) your AI client uses, also when they name the paid plan.

If your plan changes later, PRO to PRO_FAST for example, your clients follow it the same
way. A client whose settings name a paid `SAIHM_TIER` keeps those settings: set
`SAIHM_TIER` to `FREE` there, and SAIHM picks the plan. To change or cancel a plan paid
through Stripe, use the billing portal: `upgrade`, run with your AI client's `SAIHM_*`
settings, names its sign-in page. Without the key, or for a plan paid another way, email
ops@saihm.net with [billing] at the start of the subject. A company Enterprise plan is
changed by its plan owner.

**Leaving?** Before a plan ends, save the memories of each key on it to
[a file of your own](#all-your-memories-in-a-file-of-your-own) and, once you have checked
that file, ask your assistant to erase what should not stay: when the plan has ended, its
key may no longer open or erase its memories. To have your account deleted, at any time,
email ops@saihm.net with the subject erasure and your agent ID.

| How you pay | Where | Your key and memories | `SAIHM_PAYMENT_METHOD` |
|---|---|---|---|
| Card, for the key you have | the `upgrade` command's link | kept | nothing to set |
| Card through Stripe, or card and M-PESA through Paystack where the page offers it | the [join page](https://saihm.net/join) | a new identity with its own key | set by the configuration the page gives you, if it lists one |
| Stablecoin, by a gasless signed authorization | the [join page](https://saihm.net/join) | a new identity with its own key | nothing to set: email ops@saihm.net to connect the plan |

The memories on a key you already have stay on that key and do not move to a new one, so
to upgrade the key you have, use the card link.

## How to update

SAIHM updates by itself: each time your AI client starts it, `npx` gets the newest version.
To have a new version now, restart the client. The first start downloads it, so the tools
can take a moment longer to appear. Your key, your memories and your settings stay.

To see which version runs, say *"Show my SAIHM status"*: from 0.18.0 on, it is the
`client-version=`. The newest one is on
[npm](https://www.npmjs.com/package/@saihm/mcp-server-pro), and the
[changelog](./CHANGELOG.md) says what changed.

Still an older one after a restart?

- **Your settings may name a version.** Where SAIHM's entry reads
  `@saihm/mcp-server-pro@0.17.0`, take the `@0.17.0` out, and updates come by themselves
  again. An entry from VS Code's gallery names one.
- **SAIHM may be installed on the computer itself, or in the project your AI client opens.**
  `npx` then runs that copy. Remove the first with `npm uninstall -g @saihm/mcp-server-pro`;
  update the second with `npm install @saihm/mcp-server-pro@latest` in that project. Then
  restart the client.

## If something isn't working

| What you see | What to do |
|---|---|
| No SAIHM tools appear, and no error anywhere | The client stopped waiting before `npx` finished its first download. Keep the start-up setting in [your client's block](#add-saihm-to-your-ai-client), and check that the file is valid JSON |
| Every other tool vanished too | The settings file is no longer valid JSON: look for a trailing comma, non-breaking spaces from a copy and paste, or a single backslash in a Windows path |
| The memory tools say the join is waiting for approval | Open the link the join gave, sign in, enter the code and approve. The join then finishes by itself, and the next memory call works |
| A memory call asks *"Free join waiting?"* | Approve the join you started. Or say *"Add SAIHM"*: it reuses the key that is there and shows its link and code. An agent in a company Enterprise plan does not join: its plan owner adds its agent ID to a slot |
| SAIHM could not sign in: too many sign-ins in a short time | Wait the time it names, then try again |
| Tools appear but every call fails | The machine cannot reach the endpoint (`saihm.net`, unless you set another), or [the service is down](https://saihm.net/status). In a hosted environment, allow it in the network settings |
| A hosted session keeps asking to join | The environment has no identity of yours: see [Hosted agent environments](#hosted-agent-environments) |
| A different memory than you expected, or *"No SAIHM memory yet on this device"* | This client uses a different key than yours, or finds none. *"Show my SAIHM status"* says so when `~/.saihm` holds another key. Give the client [your first client's settings](#add-saihm-to-your-ai-client), or [bring your key](#your-memories-follow-your-key) to this computer |
| A call fails with `quota_hard_cap` | The allowance of this key's plan is used up. A paid plan's starts again each month; for the free one, the message says how to go on (see [What it costs](#what-it-costs)) |
| Your agent works differently after an update | The [changelog](./CHANGELOG.md) lists what changed in each version |

Proxies, erasure answers and everything else are in the
[full troubleshooting table](./REFERENCE.md#troubleshooting).

## How it works

Your memories are encrypted on your machine before they are sent, and decrypted on your
machine after they come back. SAIHM stores them encrypted, with each memory's key locked
under yours. The service can see the details it needs to store, find, share and bill for
them, such as each memory's id, version and time, your plan, and whom you share with; the
[privacy notice](https://saihm.net/terms#privacy) lists them. To erase a memory, SAIHM
deletes its key, so the stored memory can no longer be read through SAIHM: immediate and
final, rather than a promise that a copy was deleted somewhere. Copies outside the
service, such as text your assistant already showed you, stay where they are.

- **Post-quantum by design.** ML-DSA-65 signs every memory, and ML-KEM-768 protects
  sharing.
- **Non-custodial.** The hosted service at <https://saihm.net> provides the durable
  storage, yet never holds a key that can open your memories.
- **Signed for one address.** Your agent signs each sign-in and each erase with its own
  key, for the address it goes to. Such a signature is refused at any other address.
- **Erasure that travels.** Each `forget` also writes a notice, so anything built from
  that memory — an index, a mirror, an extracted fact — can drop it too.
- **Fast recall on your device.** With your key in a file (the standard setup, or the
  file `SAIHM_MASTER_SECRET_FILE` names, wherever it is), SAIHM keeps a local copy of
  every memory you save or read on this device and, as you search, of all your
  memories. A recall then fetches only what is new or has changed, on this device or
  another, so it is faster and uses fewer reads; it needs a connection. On a new device,
  thousands of memories load step by step, as far as your plan's reads allow: a search
  answers from those that are there and says how many it lacks, and the next one finds
  more. Where loading them would take a large part of the reads your plan has left, it
  says that instead, and loads as many as those reads allow when you ask for all of
  them. Your agent can also start a session with a list of your memories by first line,
  which reads none of them and uses none of your plan's allowance. The copy is kept in
  `~/.saihm` (or your
  `SAIHM_HOME`; on Windows, keep that inside your own user folder), where only your user
  account can read it. From 0.16.0 it is encrypted
  under a key derived from your identity's key, and its memories are decrypted only in
  SAIHM's memory. An AI client or app on a version before 0.16.0 that uses the same key
  still writes its own unencrypted copy. At its first use after a start, SAIHM takes those
  memories into the encrypted copy and deletes the other one, and that client reads every memory
  again. Your copy is encrypted throughout once every one of them runs 0.16.0 or later.
  `forget` removes a memory from it too, your other devices drop it at their next
  successful list or search, and the erased version never comes back. Backups of your
  device keep the copy as it was when they were made. Where SAIHM can tell that the home is
  temporary or kept for later jobs, it keeps no copy unless you name one.
  [Hosted agent environments](#hosted-agent-environments) says what to set where it cannot
  tell.
- **One sign-in per device.** With the standard key file, the one a join creates, a session
  keeps its short-lived sign-in in a file beside the key, readable only by your user
  account, and the next session on this device uses it until it expires. It holds no key
  and is used only for the same endpoint, identity, plan and payment method. Like the copy,
  it is not kept where SAIHM can tell that the home is temporary or kept for later jobs. To
  keep it in memory only, set `SAIHM_SESSION_CACHE` to `0` in every AI client and app that runs SAIHM with
  your key on this device: SAIHM then deletes the sign-in kept earlier, the next time it
  loads your key.
- **No copy on this device, if you prefer.** Set `SAIHM_RECALL_CACHE` to `0` in every AI
  client and app that runs SAIHM with your key on this device, in the same place as its
  `SAIHM_ENDPOINT_URL` setting and written the same way. Then quit all of them, every open
  session and window included, and start them again. From 0.18.0, SAIHM deletes the copy in
  `~/.saihm` (or your `SAIHM_HOME`) at the first search, list or save after that. So say
  *"Recall my SAIHM memories"* right away, then *"Show my SAIHM status"*: in that session it
  shows `old-recall-copy=removed`.
  From then on SAIHM keeps the copy in its own memory only, until the session ends, and each
  session fetches all your memories again, as it searches. That is slower and uses up your
  plan's allowance faster. Add the setting to any client or app you set up later, too. To
  check, say both sentences again in a later session: if its status shows `old-recall-copy=`
  again, one of them still has the copy on.

The [technical reference](./REFERENCE.md#how-it-works) has the security model, where
the encrypted memories are stored, and every setting.

## Configuration

Most people need none: the blocks above set the three settings that matter, and the rest
have working defaults. Every setting is listed in the
[reference](./REFERENCE.md#configuration).

## For developers

Use SAIHM from your own Node.js code. The
[developer reference](./REFERENCE.md#for-developers) covers identity records,
following shares, changes to your own cells, warm start, structured tool
results and errors.

```sh
npm install @saihm/mcp-server-pro
```

```ts
import { SaihmProClient } from '@saihm/mcp-server-pro';

// Boot from env: SAIHM_ENDPOINT_URL, SAIHM_MASTER_SECRET_FILE (or _HEX)
//   self-onboard (recommended): nothing more for the free plan or a plan paid by card or M-PESA;
//     with SAIHM_SELF_JOIN=0, add SAIHM_TIER=FREE (omit SAIHM_AUTH_HEADER)
//   static token (advanced):    + SAIHM_AUTH_HEADER="Bearer <JWT>"
const saihm = SaihmProClient.bootFromEnv();

// Store — encrypted before it leaves the process.
const { cellId, seq } = await saihm.remember('remember this');

// Recall — decrypted after it returns.
const cell = await saihm.recallOne(cellId);
console.log(cell?.plaintext); // 'remember this'

// Recall everything (client-side keyword filter; the endpoint has no plaintext to filter on).
const matches = await saihm.recall('this');

// Update an existing cell (a fresh monotonic sequence is issued automatically). `baseSeq` is the version your update
// starts from, as a read or a save gave it; if a newer one has been saved since, nothing is saved (BLIND_STALE_SEQ):
// read the cell again first. When the endpoint reports shares of the cell left on the previous version, `shares` in
// the result reports their re-issue.
await saihm.remember('new contents', { cellId, baseSeq: seq });

// Share a cell with another agent, end-to-end authenticated. Pin the grantee's agentIdHash
// out-of-band; the library rejects directory key-substitution.
await saihm.share({
  cellId,
  recipientRecord, // the grantee's published identity record (hex fields), as `identity-record` writes it
  recipientPinnedAgentIdHashHex, // pinned out-of-band
  expiryEpoch, // optional whole HOURS since the UNIX epoch (498192n = 2026-11-01 00:00 UTC); omit or null for no time bound
});
await saihm.revokeShare(cellId, recipientPinnedAgentIdHashHex);

// Read a cell another agent shared TO you (the recipient side of `share`). Pin the
// sharer's agentIdHash out-of-band; the library checks the key that comes with the cell
// against it, verifies the sharer's signature and returns null when there is no live
// grant (e.g. revoked, or the sharer crypto-shredded it).
const shared = await saihm.recallShared({
  sharerPinnedAgentIdHashHex, // the sharer's agentIdHash, as they gave it to you
  cellId,
}); // optional: sharerRecord, the sharer's identity record (hex), which must match the pin
console.log(shared?.plaintext);

// Operator-observable metadata only (no plaintext).
const status = await saihm.status();

// Forget — crypto-shred, at once: only the MCP tool can ask you first.
await saihm.forget(cellId);
```

## SHM — Super-Human Memory

SAIHM keeps memory safe. SHM, Super-Human Memory, makes it work efficiently: it is the
layer on top of SAIHM that organizes memory and brings the right part of it forward, by
meaning, before the agent asks. It keeps tasks apart and the context
window clean, so one agent can take on work that today needs several, and a correction
saved once is there to be recalled every time after.

SHM runs on your side, next to your agent, over the memories your agent can read, so none
of this requires your plaintext to leave home. It ranks them with hybrid retrieval and an
optional local reranker, brings forward only what the current task needs, within a budget
you set, and keeps what it stores encrypted under a key you hold. When a memory is erased
in SAIHM, SHM removes it from its index, its caches and everything it derived from it.

```sh
npm install @saihm/shm
```

SHM works on every SAIHM plan, the free plan included, and needs Node.js 24.13.1 or later.

**How SHM and this client fit together.** SHM works through this MCP server, version
0.13.0 or later, which keeps SHM in step with your SAIHM memory:

- With `SAIHM_EVENTS=1`, the change feed tells SHM which of your memories were written, so
  SHM reads them again.
- The erasure feed tells SHM which memories were erased, so SHM removes them and
  everything it derived from them.
- With `SAIHM_EVENTS=1`, share states tell SHM which memories other agents have shared with
  you, and which of those shares have ended.
- Structured tool results give SHM each answer in a form it checks before acting on it.
- Warm start lets SHM save an encrypted snapshot of its state and pick up where it
  left off in a new session or on another device.

The [reference](./REFERENCE.md#shm-and-this-client) lists the tools and files SHM uses.

The [SAIHM manual](https://saihm.net/manual) covers both: chapter 4 for what SHM adds,
chapter 5 for its levers and recipes, and chapter 9 for why to choose SAIHM and SHM
together.

## Questions

Message SAIHM on WhatsApp at `@saihm.inc`, ask in the
[SAIHM community group on WhatsApp](https://chat.whatsapp.com/LYYL1MgKe3IE2hcR8qfErf), or
write through [saihm.net/contact](https://saihm.net/contact). SAIHM personnel never ask
for your key file, your Recovery Key, your AI client's settings or a file from `~/.saihm`:
never send them to anyone.

## Support SAIHM

If SAIHM is useful to you, here is how to help it reach more people:

- **Star it on [GitHub](https://github.com/SAIHM-Admin/saihm-mcp-server-pro).** Stars help other developers find
  SAIHM.
- **Share it** with a colleague, your team, or anyone whose assistant keeps forgetting.
- **Follow [@SAIHMemory on X](https://x.com/SAIHMemory)** for news and updates.
- **Sponsor it** through [GitHub Sponsors](https://github.com/sponsors/SAIHM-Admin), monthly or one-time.
- **Follow along on YouTube:** like the videos,
  [subscribe to the channel](https://www.youtube.com/@SAIHM-Memory?sub_confirmation=1), and turn on notifications
  with the bell 🔔 for new videos and updates.

## Discount codes

Upgrading? Run the upgrade command in [What it costs](#what-it-costs), then enter one of these
codes in the promotion-code box at checkout:

| Code | Offer | Valid through |
|---|---|---|
| `SAIHM-75-OFF` | 75% off your first payment | March 2027 |
| `SAIHM-50-OFF` | 50% off for four months | June 2027 |
| `SAIHM-25-OFF` | 25% off for six months | December 2027 |

There are 100,000 of each code. One code per checkout, while the offers last.

## License

Apache-2.0 © SAIHM
