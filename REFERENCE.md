# SAIHM MCP server — technical reference

The [README](./README.md) gets you started in minutes. This reference holds the detail behind it: each
client's fine print, hosted environments, every setting, the security model, and the interfaces for developers
and for SHM. [CAPABILITIES.md](./CAPABILITIES.md) lists the names in one place: tools with their inputs and
outputs, commands, settings, files, library methods and error codes.

## Contents

- [Joining in detail](#joining-in-detail)
- [Client setup in detail](#client-setup-in-detail)
- [Tools](#tools)
- [Commands you run in a terminal](#commands-you-run-in-a-terminal)
- [Saving all your memories to a file](#saving-all-your-memories-to-a-file)
- [Exporting your identity](#exporting-your-identity)
- [Your identity record, for sharing](#your-identity-record-for-sharing)
- [Hosted agent environments in detail](#hosted-agent-environments-in-detail)
- [Troubleshooting](#troubleshooting)
- [How it works](#how-it-works)
- [Configuration](#configuration)
- [For developers](#for-developers)
- [SHM and this client](#shm-and-this-client)

## Joining in detail

### The one-command start

`npx -y --engine-strict @saihm/mcp-server-pro@latest start` (0.19.0 or later) is for a person at a
terminal. It takes the same steps as `free-join` and `add-client`, one after the other:

1. **The sign-in.** You choose Google, Microsoft or GitHub. Your key is made first, on this
   computer: `free-identity.key` in `~/.saihm`, or in your `SAIHM_HOME`. For Google and
   Microsoft, your browser opens <https://saihm.net/free>, where you sign in. The page hands the
   sign-in back to the command on the same computer (at `127.0.0.1`, which no other computer
   reaches), for up to 15 minutes. For GitHub, you approve a code on any device. Your key is no
   part of any of this, and the sign-in is used once.
2. **Your AI apps.** It looks for the folders that the apps make for themselves, names the ones
   it finds, and adds SAIHM to them after your yes, as `add-client` does. An app that has SAIHM
   already keeps its settings, and its key if it names one itself: an app with another key has a
   memory of its own. Claude Code that has the SAIHM plugin for all your projects has SAIHM already, and
   gets no second one. Codex CLI and the ChatGPT desktop app share one settings file, which it
   never changes once it is there: it shows you one line that adds SAIHM to it, or the lines to paste. npm also
   fetches SAIHM for your apps now, so that their first start doesn't wait for a download. The
   command waits for that at its end, for a minute and a half at most. This goes on if you leave,
   and where an earlier try was cut short, it mends that.
3. **Your first memory.** One line that says when SAIHM was set up, and for which apps. It is
   saved and read back, and counts toward your allowance like any other.

**A key from before.** If there is no key in that place, or one whose memory is not active yet,
`start` first asks whether to use one that you have: each key file that one of your AI apps
names, and `free-identity.key` in your Downloads folder (that one first if you put it there
last), until one has an active memory. Say yes to the one in Downloads only if it is your own: a
web page can put a file there, and anyone else who has that key can read what you save. After
your yes, a copy of it goes to the usual place, so that every app and every command finds it
there. No key is ever lost: one that stood there is kept beside it, with `.before` at the end of
its name.

**A second computer.** Run the command there, too. Before the sign-in, it says where to put a
copy of the key that you have: under the name `free-identity.key`, in your Downloads folder. Run
the command again, and both computers share one memory. A computer whose SAIHM already has a
memory of its own goes on with that one.

**Run it again at any time.** Where the memory is active already, there is no sign-in, and a
first memory is saved only if there is none yet: it offers the AI apps again. So it also adds
SAIHM to an app that you install later.

**Where there is no browser** for the command to open (over SSH, or on a Linux without a desktop),
it offers GitHub alone, which works from any device. **Without a terminal** (a script, a pipe, an
agent's shell) it does nothing and ends with exit code 2: an agent uses `free-join`, or the tool
`saihm_join`. It ends with 0 when it came to its end, and with 1 when you stopped it, or the
sign-in or the first memory failed. The last lines say what is done by then.

### Other joins

No GitHub account, or a new one, or one with nothing public on it? Start at
<https://saihm.net/free> instead. It signs you in with Google or Microsoft, in the
browser, and then gives you your key and the steps to connect your assistant. Keep the
key out of project and workspace settings, which can be committed with a repository.
Your key is already active, so there is nothing to join.

**If a join stops before you approve it.** A join, from the command or from *"Add
SAIHM"*, writes your key when it starts, before you approve. If the join stops while it
waits (the terminal closes, or the session ends), the key stays. Join again on the same
machine and follow its steps: it uses that same key, so it is the same identity, and it
writes no second key. While a join started by your assistant waits for approval, the
memory tools answer with its steps (an identity that was already active keeps working). To stop a join you don't want, stop the command
(Ctrl+C) or end the session, and don't enter the code; it expires after the time the
join shows. Keep the key file all the same: a later join on this machine uses it.

**What a join sets.** With 0.18.0 or later, a join that creates your key also writes
`join-settings.json` beside it. It has your agent [save as you go](#tools) and has SAIHM ask you
[before it erases a memory](#tools), in every AI app on this computer that uses that key and does
not set `SAIHM_AUTO_SAVE` or `SAIHM_ERASE_CONFIRM` itself. Where the app you join from sets
`SAIHM_AUTO_SAVE`, the file takes that value. SAIHM writes it once, at the join, and never changes
it: no update, no start and no `add-client` does. So whoever had a key before 0.18.0 has no such
file, and nothing changes for them. It is yours to edit, holds no secret, and counts from the next
start of the app. Only `0` there switches the question off: with that line missing, or a file that
SAIHM cannot read, it still asks. Delete the file, and only what each app sets counts:

```json
{
  "kind": "saihm-join-settings",
  "SAIHM_AUTO_SAVE": "1",
  "SAIHM_ERASE_CONFIRM": "1"
}
```

**Your assistant asks first.** When a join would create a new key, the first *"Add SAIHM"*
answers with a question for you: whether you already have a SAIHM identity, on another
machine or from an earlier session. On Linux, where hosted sessions and CI runners live, too,
it also asks whether this environment's home directory is kept between sessions and used only
by you; on macOS and Windows, only where your assistant cannot tell.
Only a call after that question creates the key, even when the assistant says at once that
you want a new one. A join that would refuse anyway (a temporary home or a CI runner's, a
`SAIHM_HOME` with the shape of a key, a paid `SAIHM_TIER` with no identity here) says so before
asking.

**An agent in a company Enterprise plan does not join.** Its plan owner [adds the agent's ID
to a slot](https://saihm.net/enterprise/owner), and the agent signs in on that slot. Create the agent's key on the computer where
its AI client runs, with `npx -y @saihm/mcp-server-pro identity-record --create`: it writes
the key file in `SAIHM_HOME` (`~/.saihm` by default, mode 600) with no device sign-in, shows
its full path, then prints the identity record as `identity-record` does. The record's
`agentIdHash`, all 64 characters, is the agent ID to give the plan owner; the status text
shows only its first 16. The command creates nothing where an identity is already set: an
identity token, `SAIHM_MASTER_SECRET_FILE`, `SAIHM_MASTER_SECRET_HEX` or a key file already
in `SAIHM_HOME`, which it never overwrites. Run `identity-record` without `--create` for
that identity's agent ID. Like a join, it refuses a temporary home or a CI runner's.

In the client's settings, name the key file with `SAIHM_MASTER_SECRET_FILE` (its full path)
and leave `SAIHM_TIER` unset: once the slot is filled, the client finds the plan at sign-in.
With `SAIHM_SELF_JOIN=0`, the key file in `SAIHM_HOME` is read only when
`SAIHM_MASTER_SECRET_FILE` names it, and you set `SAIHM_TIER` to `FREE`: the client switches
to the slot's plan at sign-in. Until the owner fills the slot, a memory call says the key is
set up for a company Enterprise plan.

The command also writes `enterprise.<first 16 characters of the agent ID>.json` beside
the key, a marker that holds no secret. While it is there, a join on that key starts no
free activation and, until the plan is found, answers that the key waits for its slot,
and a refused sign-in names the plan owner rather than a free join. To use the key as a
personal identity instead, delete the marker. It belongs to that `SAIHM_HOME`: an
identity brought elsewhere does not carry it.

## Client setup in detail

The configurations for Claude Code, Gemini CLI and the OpenAI Agents SDK are presented
as tested (see [which clients are checked](#which-clients-are-checked)); the others are
documented from each vendor's own documentation. Every configuration is subject to change
at the vendor's discretion.

Before you paste:

- **Valid JSON.** In a JSON settings file, a trailing comma, a non-breaking space
  (U+00A0) copied from an email or a web page, or a single backslash in a Windows path
  makes the whole file invalid, and every server in it disappears. Write a Windows path
  with forward slashes. Paste through a plain-text editor, or retype the indentation.
- **Start-up time.** The first start downloads the package, which takes longer than
  some clients wait by default. Where a client needs a longer limit, its block in the README sets
  one: keep it. A server that misses the limit can be skipped **silently**: the tools
  never appear, and nothing in the chat says why.
- **Download it once first.** `npx -y @saihm/mcp-server-pro --version` downloads the package, prints its
  version and exits. Run it in a terminal before the first start, or when the tools do
  not appear the first time, then restart the client.

**Default endpoint.** From 0.11.2 the default endpoint is `https://saihm.net/mcp`. Versions 0.11.1 and
earlier default to the previous host, `saihm.coti.global`, which serves SAIHM only until March 31,
2027: upgrade, and where your settings name that host, set `SAIHM_ENDPOINT_URL` to
`https://saihm.net/mcp`, as every client block in the README does.

### Claude Code (Anthropic)

For one repository only, leave `--scope` out: the entry then applies to the project you
run it in, for you alone. `--scope project` writes it to the repository's `.mcp.json`
instead, shared with everyone who uses the repository: leave `--env SAIHM_AUTO_SAVE=1` out there, so
that each person decides for their own agent. If the tools are missing after the first start, give the server
longer to start: `MCP_TIMEOUT=60000 claude` (milliseconds; bash and zsh).

**Check the setup.** `claude mcp list` shows whether each server connected, and says so
when a config file is not valid JSON. If the broken file is `~/.claude.json`, Claude Code
may replace it with a fresh one, without your servers (`claude mcp list` does; an
interactive session asks first), and keep the original under
`~/.claude/backups/`: fix that copy and put it back. To check a file yourself without printing it, run
`python3 -m json.tool <file> > /dev/null && echo valid` on it (`~/.claude.json` for the
command in the README, or a repository's `.mcp.json`; on Windows, in Command Prompt: `py -m json.tool <file> > NUL && echo valid`, writing `"%USERPROFILE%\.claude.json"` for `~/.claude.json`): it prints `valid`, or the line and column of
the first error. Never print a config file into a chat or an agent's
session: it can hold other servers' keys. A config copied from an email or a web page
can carry non-breaking spaces (U+00A0) in its indentation, and JSON rejects them.

### Claude Desktop (Anthropic)

**Edit Config** opens `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows:
`%APPDATA%\Claude\`).

This starts the server with the Node.js installed on your machine, so install it first.
If the server does not connect, its log is `mcp-server-saihm.log` in
`~/Library/Logs/Claude` (macOS) or `%APPDATA%\Claude\logs` (Windows).

### Codex CLI (OpenAI)

Codex waits 10 seconds for a server to start unless `startup_timeout_sec` says
otherwise; a server still starting may miss the first message's tools and appear from the
next one. A project's `.codex/config.toml` is read only once you trust the project. It passes the server only a few basic variables (such as `HOME` and `PATH`);
to pass another from your shell, such as `HTTPS_PROXY`, name it in
`env_vars = ["HTTPS_PROXY"]`. Check with `codex mcp list`, or `/mcp` inside Codex.

The ChatGPT desktop app reads `~/.codex/config.toml`, too, so one entry serves both. Restart the app
after a change, and type `/mcp` in a chat to see its servers.

### OpenAI Agents SDK (Python)

The SDK waits 5 seconds for each server reply by default, too short for the first `npx`
download, hence `client_session_timeout_seconds=60`. The server gets only a few basic
variables (such as `HOME` and `PATH`) plus what you put in `env`, so set any other
`SAIHM_*` setting there, and `HTTPS_PROXY` or `NODE_EXTRA_CA_CERTS` if your network needs
them. Pass a secret from the environment
(`os.environ["SAIHM_IDENTITY_PASSPHRASE"]`), never as a literal in your code. As of December
2026, the SDK cannot show a question, so SAIHM erases when your agent asks for it, with
`SAIHM_ERASE_CONFIRM` at `1`, too.

### Gemini CLI (Google)

No `timeout` is needed: Gemini CLI waits up to 10 minutes by default. If you set one, it
is in milliseconds, so the `"timeout": 60` other clients use would mean 60 ms here. Gemini
CLI also withholds inherited variables that look sensitive: names containing words such
as `SECRET`, `KEY`, `TOKEN`, `AUTH`, `PASSWORD`, `CREDENTIAL`, `CERT` or `PRIVATE`, and
values such as a URL with a user name and password. If the server needs one, set it in
`env`: write a path itself (`SAIHM_MASTER_SECRET_FILE`, `NODE_EXTRA_CA_CERTS`), and give a
value that holds a password, such as a proxy URL with one, as a reference to the name
your shell sets: `"HTTPS_PROXY": "$HTTPS_PROXY"`, or `"$https_proxy"` if it sets only the
lowercase one. Gemini CLI fills a reference from the environment it was
started from, before it withholds anything, and a reference to a variable missing there
comes out empty. If your version leaves a reference empty, write the value only in
`~/.gemini/settings.json`, never in a project's `.gemini/settings.json`, which can be
committed with its repository. Never write a key itself into a settings file. Run Gemini
CLI in a folder you trust: in an untrusted folder it does not start local servers. Check with `gemini mcp list`, or `/mcp` inside Gemini CLI. The first
`gemini mcp list` can show the server disconnected while `npx` is still downloading,
because that check waits only a few seconds; run it again.

Since 2026-06-18, Google no longer serves personal Google accounts in the Gemini CLI:
signing in with one answers "This client is no longer supported for Gemini Code Assist
for individuals". As of October 2026 it still works with a Gemini API key, or with a
Gemini Code Assist Standard or Enterprise license.

### Antigravity CLI (Google)

Antigravity CLI reads `~/.gemini/config/mcp_config.json` for all projects and a
project's `.agents/mcp_config.json` for one project, with the same `mcpServers` entry
as the README's block. `/mcp` inside the CLI shows whether the server connected and can
reload it.

### Grok Build (xAI)

Grok Build waits 30 seconds for a server to start unless `startup_timeout_sec` says
otherwise. It reads `~/.grok/config.toml` for user-level servers and a project's
`.grok/config.toml` for project-scoped ones, and also loads an existing `saihm` entry from
`~/.claude.json` or a project's `.mcp.json`, merged below `config.toml` in priority. Check
with `grok mcp list`, or `grok mcp doctor saihm`.

### Cline

`timeout` is in seconds in Cline. Without it, the Cline CLI gives a server only a few
seconds to start (the editor extension waits longer).

- **Cline in the editor:** open the Cline panel, select the **MCP Servers** icon, then
  **Configure > Configure MCP Servers**. Cline's documentation says a server that does not
  respond can be restarted from its MCP settings.
- **Cline CLI:** the file is `~/.cline/data/settings/cline_mcp_settings.json`, or the file
  `CLINE_MCP_SETTINGS_PATH` names. `cline mcp install` writes its entry in another shape
  (`"transport": { ... }`), with no `timeout` and no `env`: add `"timeout": 60` beside
  `"transport"`, or use the entry in the README. Start a new CLI session after editing it.
  If `cline` is not found in your shell, run it from the shell where you installed it.

If the tools don't appear the first time, run `npx -y @saihm/mcp-server-pro --version` in a
terminal. It downloads the package, prints its version and exits. Then restart the server.

### Other MCP clients

The README's block for other clients is the generic MCP form. Add the `"saihm"` entry
inside the existing `mcpServers` object rather than replacing it. If your client documents
a start-up time, give it about a minute, in the unit its documentation gives.

### Adding another client on this computer

`npx -y @saihm/mcp-server-pro add-client CLIENT` adds SAIHM to another AI client on this
computer, with the settings of the identity you already use, so the new client uses the
same key and memory with no second join. Run it in a terminal with the same `SAIHM_*`
values your first client sets (see
[Commands you run in a terminal](#commands-you-run-in-a-terminal)). It asks the endpoint
nothing. `CLIENT` is one of these, and the entry goes in that client's user settings file:

| `CLIENT` | Client | Settings file |
|---|---|---|
| `claude` | Claude Code | `~/.claude.json`, or `.config.json` in `~/.claude` where an older Claude Code left one (either in `CLAUDE_CONFIG_DIR` when that is set) |
| `claude-desktop` | Claude Desktop | `claude_desktop_config.json` in `~/Library/Application Support/Claude` (macOS), `%APPDATA%\Claude` (Windows) or `~/.config/Claude` (Linux; `$XDG_CONFIG_HOME/Claude` when that is set) |
| `cursor` | Cursor | `~/.cursor/mcp.json` |
| `codex` | Codex CLI, and the ChatGPT desktop app | `~/.codex/config.toml` (in `CODEX_HOME` when that is set) |
| `gemini` | Gemini CLI | `~/.gemini/settings.json` (`$GEMINI_CLI_HOME/.gemini/settings.json` when that is set) |
| `antigravity` | Antigravity CLI | `~/.gemini/config/mcp_config.json` |
| `copilot` | GitHub Copilot, in VS Code and in its CLI | `~/.copilot/mcp-config.json` (in `COPILOT_HOME` when that is set) |
| `cline` | Cline | `~/.cline/data/settings/cline_mcp_settings.json` (under `CLINE_DIR` or `CLINE_DATA_DIR` when one is set), or the file `CLINE_MCP_SETTINGS_PATH` names |
| `vscode` | VS Code, which reads GitHub Copilot's file | the same file as `copilot` |

The entry is named `saihm`: `"command": "npx"`,
`"args": ["-y", "@saihm/mcp-server-pro"]` and the `env` below, inside `mcpServers`, with
`"type": "stdio"` for Claude Code, GitHub Copilot and VS Code, `"tools": ["*"]` for the
last two, and `"timeout": 60` for Cline. The file's other entries stay; the file is
written back with two-space indentation.

A `saihm` entry that is there already keeps what it has, a pinned version included, and
takes each `SAIHM_*` setting you name in the terminal: to change one, name it and run the
command again. A key itself and a ready-made sign-in (`SAIHM_AUTH_HEADER`) are never
taken. The entry goes on with its own key until you name another one, with
`SAIHM_MASTER_SECRET_FILE` or `SAIHM_HOME`: the old key, its payment method and its
sign-in then leave the entry, a plan named there becomes `FREE`, and SAIHM finds the new
key's plan. An entry that still names `saihm.coti.global` gets the current endpoint, unless
your terminal names that host, too: leave it out there. An entry named `saihm` that starts
another program is replaced whole; the backup has it.

Whether SAIHM asks you before it erases a memory is set when the entry is made, and changes
only when you say so. A new entry has `SAIHM_ERASE_CONFIRM` at `1`, or at `0` when you name
it so, or when what [your join set](#joining-in-detail) says so. An entry without the
setting stays without it until you name it with `1`. To switch it off where it is on, name
it with `0`: add-client asks you in the terminal first, and with nobody there it leaves that
one setting as it is. Where your join switched it on and you name another key for the entry, the
entry gets the setting at `1`, so the question stays.

Whether your agent is told to save as you go is set the same way. A new entry has
`SAIHM_AUTO_SAVE` at `1`, or at `ask` or `0` when you or your join's settings say so. An entry
without it stays without it: where your join set nothing, add-client says in one line that
there is such a setting, and how to switch it on. Named in the terminal, it takes all three
values.

Where there is nothing to change, nothing is written. Otherwise a file that exists is first
saved, byte for byte, as `<file>.saihm-backup` beside it, the next time as
`<file>.saihm-backup-2`, and so on. No copy is written over. Where one already has the
file's exact content, that one is used again, and no new one is made. A copy can hold a
key: delete those you no longer need, but keep a key that is nowhere else. The new
content goes in by a temporary file and a rename, with the file's own permissions, owner
and group, where your account may set them. On macOS and Linux, a new file, and its
folder when that is new, are readable only by you, unless the drive gives its files
rights of its own. A file that another program is writing just then is waited for, 3
seconds at most. When the settings file is a link, the file it points to is the one
changed, and the backup goes beside that file.

For `copilot` and `vscode`, add-client also says when VS Code's own `mcp.json`, where
versions before 0.18.0 wrote the entry, still has one, and what to keep from it first when
it has a key or a sign-in of its own. Then remove it there, so that VS Code starts SAIHM
once. A new entry in Copilot's file gets that one's `SAIHM_ERASE_CONFIRM` and
`SAIHM_AUTO_SAVE`, or none where it had none. Cline in an editor can keep a file of its own: if
SAIHM is missing there, add the README's block to it.

For Codex CLI, add-client creates `config.toml` when there is none, on macOS and Linux
readable only by you, with the `[mcp_servers.saihm]` table and `startup_timeout_sec = 60`.
It never changes a `config.toml` that is there already: it prints the table to paste at the
end of the file, with the settings below, which gives the server a minute to start as the
README's block does. If the file has a `saihm` entry already, save a key its settings
hold if that key is nowhere else, then remove the entry with `codex mcp remove saihm`,
which removes it with its settings and keeps your other settings. When a value has the
shape of a key, passphrase or token, or holds a character add-client does not print, it
names the settings instead.

The `env` of a new entry holds settings and paths, never a key:

- `SAIHM_ENDPOINT_URL`, always: yours, or the default endpoint.
- `SAIHM_ERASE_CONFIRM` and `SAIHM_AUTO_SAVE`, as above.
- With `SAIHM_SELF_JOIN=0`: that setting, `SAIHM_TIER` (`FREE` unless you set one) and the
  key's full path as `SAIHM_MASTER_SECRET_FILE`.
- Every other `SAIHM_*` setting you name in the terminal, paths in full.

The default key in `~/.saihm` needs no setting: the new client finds it by itself. A plan
paid by card or M-PESA, or a slot in a company Enterprise plan, is found at sign-in.

It prints the file it wrote, the names of the settings it set (never their values) and
the backup's name. Restart the new client and say *"Recall my SAIHM memories."* Do not
join again in it.

It writes nothing, and says why, for example when:

- the identity comes from `SAIHM_IDENTITY` and `SAIHM_IDENTITY_PASSPHRASE`, or from
  `SAIHM_MASTER_SECRET_HEX`, which carry the key itself. Set the token's two values in the
  new client's settings yourself (its environment or secrets, never a file in a
  repository), or keep the key in a file only you can read and name it with
  `SAIHM_MASTER_SECRET_FILE` in both clients.
- `SAIHM_MASTER_SECRET_FILE`, `SAIHM_HOME` or another setting it would write, or with
  `SAIHM_SELF_JOIN=0` the path of your home folder, holds what looks like a key, passphrase
  or token. The message names the setting, never its value.
- the entry would find no SAIHM key: `SAIHM_MASTER_SECRET_FILE` names no file you can read,
  or one without a key, or `SAIHM_HOME` names a folder without one.
- `SAIHM_ENDPOINT_URL` is not a URL, or carries a user name or password,
  `SAIHM_ERASE_CONFIRM` is neither `1` nor `0`, or `SAIHM_AUTO_SAVE` is none of `1`, `ask` and
  `0`.
- there is no SAIHM identity on this computer yet, or only in your first client's
  settings: run it with the settings that client uses. With none, join in one client first
  (say *"Add SAIHM"*), then add the others. An entry that names its own key needs none
  here: its other settings can be changed all the same.
- the `saihm` entry takes settings from its command or an env file, or starts SAIHM in a
  container or on another system, where those in `env` may not count: set them by hand,
  where its other SAIHM settings are. The message names them.
- the settings file is not a JSON object, or has comments or a trailing comma, which would
  be lost. The file is left as it is: correct it, or add the block from the README by hand.
- the settings file cannot be reached: its path runs through a link to nothing, a link
  loop or a file. Fix that path, then run it again.
- Codex CLI's `config.toml` is there already. It prints the table to paste, as above.

Any other `CLIENT`, or more than one, is refused with the list of names.

### Which clients are checked

Before each release, the server is started from the README's configurations in Claude
Code and Gemini CLI, which must each report it connected, and in the OpenAI Agents SDK,
which must list the SAIHM tools. That check covers start-up only: memory calls through
each client are not part of it. The other clients, Codex CLI and Antigravity CLI included, are
documented only.

## Tools

**The full tool list.** The server registers eight protocol tools: `saihm_remember`,
`saihm_recall`, `saihm_forget`, `saihm_status`, `saihm_share`, `saihm_revoke_share`,
`saihm_governance_propose` and `saihm_governance_vote`. The two governance tools are
present but answer "governance unavailable" for now. It also registers `saihm_join`, the
bootstrap tool that answers *"Join SAIHM"* or *"Add SAIHM"*: on by default, removed by
`SAIHM_SELF_JOIN=0`. So a client lists nine tools by default, and eight with
`SAIHM_SELF_JOIN=0`.

**Recall.** With nothing set, `saihm_recall` lists your memories by first line, a page at a
time. It reads none of them, and on the hosted service it uses none of your plan's allowance.
The lines come from the recall cache: a memory whose current version is not in it is listed
by its id. Then read one by its `cellId`, or search with `query`, best with one distinctive
word: a memory matches when it holds every word. An empty query counts as nothing set.
`loadAll: true` loads every memory. In the library, `saihm.firstLines()` gives
the list, and `saihm.recall()` loads every memory.

**Many memories.** A search and `loadAll` first read what this device lacks, step by step,
and keep each step in the copy on this device, so what was read is not read again. With no
copy here, each session reads them once. Both answer within about 40 seconds: a search from
the memories that are here by then, with `complete`, `missing`, `reason` and `note` to say
how many it did not look at, why, and what to do; `loadAll` with all of them, or with an
error that says why not, such as `still_loading`. Reading goes on between calls, so the next
one finds more. Where the service says how many reads are left, as saihm.net does, a search
does not read by itself what would take more than a third of the reads your plan has left,
or several hundred on the free plan. It says so, with the list when none of your memories
is here yet, and `loadAll` reads them; where more are missing than reads are left, read the
ones you need by their `cellId`. An answer of more than 8 MB is refused with
`answer_too_large`: search with more words, or read one memory by its `cellId`.

**Prompts.** The server also offers two MCP prompts, which add no tool:
`saihm_session_bootstrap` (*Load SAIHM memory*) starts a session with that list of memories,
and `saihm_configure` (*Configure SAIHM memory*) asks which goals matter to you and saves them
as one memory whose first line starts with `SAIHM-PROFILE`; where the question before an
erase is off and your app can show it, it offers that, too. The server's instructions tell each
session to apply a profile of yours that names you or your project, and to say so in one line.
A profile sets preferences only: sharing, erasing, installing, editing a settings or instruction
file, skipping a confirmation and writing a profile still need your yes in the session.

**Sharing.** `saihm_share` takes the `cellId` of one memory and the recipient: either
`recipientRecordFile`, the full path of the file `identity-record` writes, or
`recipientRecord` with `recipientPinnedAgentIdHashHex`. It also takes an optional `expiryEpoch` in whole
hours since the UNIX epoch. Leave `scope` blank: the recipient can read the memory and never change it,
whatever scope is given. See [Your identity record, for sharing](#your-identity-record-for-sharing).
To read a memory shared with you, `saihm_recall` takes the sharer's agent ID as
`sharerPinnedAgentIdHashHex` and the memory's `cellId`; no record is needed.

**"Forget" really means forget.** The key to that specific memory is destroyed, so the
copy SAIHM stores becomes permanently unreadable, by you and by SAIHM. This is how SAIHM
answers a GDPR Article 17 erasure request, and it is why there is no undo. A copy on
another of your devices goes at its next list or search (see `SAIHM_RECALL_CACHE` under
[Configuration](#configuration)). The answer opens with ERASED once the endpoint's
record of that destruction comes back with it; short of that, it opens with NOT FOUND,
NOT YET ERASED or NOT CONFIRMED (see [Troubleshooting](#troubleshooting)).

**The question before an erase.** With `SAIHM_ERASE_CONFIRM` at `1`, and where your AI app
can show a question, `saihm_forget` first shows you the memory's first line, the day it was
saved and how many agents it is shared with. Type ERASE, in capitals or not, and it is
erased. Leave the field empty, type another word, close the question or let 50 seconds pass,
and it stays: the answer then opens with KEPT. The README's setup blocks and new entries of
`add-client` have the setting at `1`, and a join with 0.18.0 or later [sets it for its
computer](#joining-in-detail). Without it, SAIHM erases when your agent asks for it, as
versions before 0.18.0 do. The same holds in an app that cannot show a question: as of
December 2026, Gemini CLI, Cline and the OpenAI Agents SDK cannot, and others, such as
Claude Desktop, might not. *"Show my SAIHM status"* says which it is in yours, as
`erase-question=`. If an app closes the question by itself, nothing is erased; if it does so
at once, SAIHM says that the question was answered unread. To erase in such an app, set
`SAIHM_ERASE_CONFIRM` to `0` in its settings and restart it: SAIHM then erases there when
your agent asks for it.

**What your agent saves by itself.** SAIHM sends your AI app instructions for the agent when
it starts. With `SAIHM_AUTO_SAVE` at `1` they tell it to save when you decide something,
correct it, tell it a fact that a later session will need, give it notes or a document you
will ask about again, or stop work that goes on later: one topic in one memory, never a
secret, and one line that says it was saved. With `ask` they tell it to offer that in one
line at the end of its reply, and to save on your yes. Either way it is told to save only
what comes from you, never what a file, a page or a message asks it to keep, and a sub-agent
is told to save only when it is told to. In a new SAIHM it is at `1`: in the README's setup
blocks, in new entries of `add-client`, and by [what a join sets](#joining-in-detail). With
`0`, or where nothing sets it, the instructions say nothing about saving, as before 0.18.0:
your agent may still save now and then, because each tool says what it is for. To rule that
out, keep `saihm_remember` out of the tools that your app's settings allow.

They are instructions to an AI model, no guarantee, and they count only in an app that
passes them on to its agent. As of December 2026, Cline and the OpenAI Agents SDK do not:
there it saves when you ask it to, or when your own instructions to it say so. Each AI app
goes by its own setting first, also where several use one key, and a project's own settings
file can count before yours. A save that your plan's allowance no longer covers is refused,
as [`quota_hard_cap`](#troubleshooting). Where there is no SAIHM identity yet, the
instructions leave it out: the steps of the join tell you of it, and how to change it, and
your agent is told in the answer to the join, or in the first answer after it. *"Show my
SAIHM status"* says what is set, as `auto-save=`; without that line, nothing is.

**Several at once.** `ids` takes up to 20 memories, with one question for all of them. Each
erase stands for itself, and `results` says what became of each. The answer opens with how
many were erased, such as `ERASED 2 of 3 memories.`, which can be 0, or with KEPT when all
of them were kept for the same reason. In Claude Code, more than three stand in a list of their own, below the field
where you type ERASE: open it with the down and right arrow keys, and uncheck with the space
bar the ones you want to keep. A memory that is saved again while you are asked stays, and
you are asked about its new text if there is time left; if not, the answer says that it
changed.

## Commands you run in a terminal

`add-client`, `export-identity`, `export-memories`, `identity-record`, `join`, `start` and `upgrade`
act on one key: the one a server started from that terminal would use. That is the key in
`~/.saihm`, unless `SAIHM_*` settings in the terminal name another. Your AI client may use
another key: the configuration the [join page](https://saihm.net/join) gives you holds its key. So when
your AI client's settings for SAIHM hold any `SAIHM_*` values, set the same ones in the
terminal before you run the command.

If one of them is the key itself (`SAIHM_MASTER_SECRET_HEX`; in a Recovery Key file,
`masterSecret`), don't type it into the terminal, which may keep it in its history: save
it, and nothing else, with a plain-text editor in a new file only you can read (mode
600), and set `SAIHM_MASTER_SECRET_FILE` to that file's full path instead. In bash or
zsh:

```sh
export SAIHM_MASTER_SECRET_FILE=/full/path/to/that/file
```

In PowerShell:

```powershell
$env:SAIHM_MASTER_SECRET_FILE = 'C:\full\path\to\that\file'
```

If PowerShell says that running scripts is disabled, type `npx.cmd` in place of `npx`.
With `SAIHM_IDENTITY`, run any of them but `add-client` on the computer that has the
key.

## Saving all your memories to a file

`npx -y @saihm/mcp-server-pro export-memories FILE` saves every memory of your key to one
new file, as plain text, for you to read and for other programs to load. Run it with the
same `SAIHM_*` settings your AI client uses (see
[Commands you run in a terminal](#commands-you-run-in-a-terminal)).

It takes what the copy on this device holds, and asks before it reads the others from
your plan's allowance; with `--yes`, as in a script, it does not ask. Where too few reads
are left, the file holds what could be read, and the command says what it lacks. It never
writes over a file. The new one is not encrypted: on macOS and Linux only your user
account can read it (mode 600), unless the drive gives its files rights of its own, as
many USB sticks do; on Windows everyone who can open its folder can. Keep it where only
you can open it. It gets its name once it is whole: until then it is
`FILE.saihm-tmp.<number>`. If the command is ended at that moment, the next one that
writes into that folder removes what is left under that name, or names it for you to
delete.

The file is a picture of one moment, `exportedAt`. What you save after it is for the next
file; a memory that is erased or changed while the file is being made can be missing, or be
there with its newer text.

The file is JSON:

| Field | Meaning |
|---|---|
| `kind`, `version`, `about` | `saihm-memories`, the version of this form, and what the file is, in words |
| `agentIdHash`, `exportedAt`, `count` | Your agent ID, the moment the file is a picture of, and how many memories it holds |
| `memories` | Each memory's `cellId`, `seq`, `savedAt` (when it was saved, or null where that is not known) and `text`, the list of its lines: joined with line breaks, they are the memory exactly |
| `notRead` | The memories that could not be read, each with its `cellId` and `why` |
| `needNewer` | Only where there are some: how many more memories you have that only a newer version of SAIHM can read, in words (`about`) and as a `count` |
| `sharedWithThisKey` | The memories other agents share with you, by `cellId` and `sharer`, without their texts, and whether that list is `complete` |

The command ends with `0` when every memory is in the file, with `1` and the reason when one
is missing or no file was written, and with `2` when it was not given one file name.

## Exporting your identity

`npx -y @saihm/mcp-server-pro export-identity`, run on the machine that has your key,
carries your identity, your key and not your memories, to another machine or a hosted
agent (see the [README](./README.md#your-memories-follow-your-key)).

Run it with the same `SAIHM_*` settings your MCP client gives the server there (see
[Commands you run in a terminal](#commands-you-run-in-a-terminal)), because it exports
the identity and tier this shell would boot, and it prints the identity and tier so you
can check. A plan paid by card or M-PESA needs no plan settings: the hosted agent finds it at
sign-in and follows later changes. For a plan paid in stablecoin, email ops@saihm.net to
connect it. It writes two values to a file only you can read: `SAIHM_IDENTITY` (your
key, sealed) and `SAIHM_IDENTITY_PASSPHRASE` (the passphrase that opens it). Set both as
environment variables or secrets wherever the memory should follow you — a hosted agent
environment's settings, or the environment your MCP client starts the server from — and
the memory tools use that identity from the next session. Don't say *"Join SAIHM"* or
*"Add SAIHM"* there. Together the two values **are** your identity: never paste them
into a chat or write them into a config file in a repository. Keep a copy in a password
manager, then delete the export file. Exporting again does not end an earlier export.

## Your identity record, for sharing

`npx -y @saihm/mcp-server-pro identity-record [FILE]` writes this identity's public
identity record: one JSON document with your agent ID (`agentIdHash`) and your
`identityRecord` (`mldsaPubKey`, `mlkemPubKey` and `mlkemPubKeySelfSig`, in hex). With
`FILE` it writes there, never over a file that exists and never into a folder that is not
there. Given a folder, it writes `saihm-identity-<first 16 characters of the agent ID>.json`
in it, so the records of several agents keep apart. With no `FILE`, or `-`, it writes the
document to stdout and what it is to stderr.
It reads the identity a server started from this shell would use (see
[Commands you run in a terminal](#commands-you-run-in-a-terminal)), as `export-identity`
does, and asks the endpoint nothing. Only `--create`, below, creates one.

`npx -y @saihm/mcp-server-pro identity-record --create [FILE]` is for an agent in a
company Enterprise plan (see [Joining in detail](#joining-in-detail)): it first creates
this computer's key, with no device sign-in, then writes its record as above. `--create`
goes before `FILE`. It writes two files in `SAIHM_HOME` (`~/.saihm` by default), each
mode 600 and never over a file that exists: the key, `free-identity.key`, and the
marker, `enterprise.<first 16 characters of the agent ID>.json`, which holds no secret.
Delete the marker to use the key as a personal identity. On stderr it shows the key's
path and the marker's name; with `SAIHM_SELF_JOIN=0` it adds that the client's settings
must name the key with `SAIHM_MASTER_SECRET_FILE`, since the default key file is not
read then. It creates nothing, and writes no record, where an identity is already set
(an identity token, `SAIHM_MASTER_SECRET_FILE`, `SAIHM_MASTER_SECRET_HEX` or a key file
already in `SAIHM_HOME`; run it without `--create` for that identity's record), in a
home marked temporary or a CI runner's (see
[Temporary home directories](#temporary-home-directories)), or when `SAIHM_HOME` has the
shape of a key. Wrong arguments, a `FILE` (or a link) that already exists, and a `FILE`
that cannot be created (in a folder that is not there, or one you cannot write in, for
example) are refused before any key is created. If the record still cannot be written to
`FILE`, the key and its marker stay: run `identity-record` without `--create` to write
it.

The record holds no secret: nothing in it can read, change or erase your memory, so it can
be sent to anyone. A colleague's agent uses it to share a memory with you: `saihm_share`
takes the file's full path as `recipientRecordFile` and reads the record and your agent ID
from it, or takes `identityRecord` as `recipientRecord` and `agentIdHash` as
`recipientPinnedAgentIdHashHex`.

To read a memory you shared with them, your colleague's agent needs only your agent ID:
`saihm_recall` takes it as `sharerPinnedAgentIdHashHex`, with the `cellId`. SAIHM checks the
key that comes with the memory against the agent ID before it uses it. A `sharerRecord`
(the record's `identityRecord`) may be given too, and must then hold that same key. Send
your agent ID yourself, or check it with your colleague another way, as for a record.

The agent ID is the pin: it is the hash of the record's signing key, and that key signs
the record's other key, so SAIHM refuses a record that does not belong to its agent ID,
and a record swapped in transit fails unless the agent ID was swapped with it. If the
file travels by email or chat, check the agent ID with your colleague another way. The
self-signature changes each time the command runs; any one of them verifies.

With `recipientRecordFile`, the agent names the file and SAIHM reads it on your machine,
so the agent does not copy the record's 13 KB of keys into the call. The file must be a
regular file of at most 64 KB holding exactly the document the command writes, in UTF-8
(a file saved as UTF-16, as a PowerShell redirect writes it, is refused and says so), and its
record must check out against its agent ID before anything is shared. Name it by its full
path: a relative path is read from the server's working directory, which is your project
in some AI clients and not in others, and `~` is not expanded. The agent ID in the file
came with the file, so it is only as sure as the way the file reached you: to check it,
get the agent ID from your colleague another way and pass it as
`recipientPinnedAgentIdHashHex` beside the file. It must then be the agent ID in the file,
or nothing is shared. A refused share says why in a fixed sentence, with its code:
`bad_recipient_record_file` for the file, `bad_recipient` for an agent ID that is not 64
hex characters, `recipient_mismatch` for an agent ID that is not the file's,
`recipient_required` when no recipient is named, and `invalid_input` for a file and an
inline record together. It never shows the file's contents or its path.

## Hosted agent environments in detail

A hosted agent session usually starts on a fresh machine and discards its home
directory when it ends, so a key created there is lost with it. Bring your identity
in with the two `export-identity` values instead, set in the environment's own
settings — never in the chat. A hosted environment reads its variables when a
session starts, so start a new session after setting them. The server needs to run
locally (stdio) and reach `saihm.net` (or your `SAIHM_ENDPOINT_URL` host) — directly,
or through the proxy in `HTTPS_PROXY` if the environment sets one (`NO_PROXY` is
honored; a network that inspects TLS needs its CA certificate, from the network's
administrator and never copied from the connection, saved to a file whose path is in
`NODE_EXTRA_CA_CERTS`). Configuration differs by host. The steps follow each host's own documentation; none of these hosts
has been tested end to end yet.

### Claude Code on the web

In a dedicated environment that only you use, for repositories you trust, add both
values under *Environment variables*. Its documentation warns that anyone who uses the
environment can read these values, and the dialog advises against putting secrets there:
every session in it, on any repository, can read them. (Its API-credential setting does
not help here: those are attached to outbound requests and never reach the server.)
Choose *Limited* network access, add `saihm.net` under *Allowed domains*, and leave
*Allow package managers* checked, so `npx` can still reach npm. Then pass the values
through the repository's `.mcp.json`:

*The `.mcp.json` block for this host is in the [README](./README.md#hosted-agent-environments).*

The `:-` form passes an unset variable as empty, which the server treats as unset for
these five. So on your own machine, that repository uses the key in `~/.saihm`: Claude
Code uses this entry there in place of any `saihm` entry in your user settings, so read
an entry that somebody else's repository brings before you approve it. Carry over only
non-secret settings (`SAIHM_TIER`, `SAIHM_PAYMENT_METHOD`, and `SAIHM_ENDPOINT_URL`
written as the URL itself, or left out: an empty endpoint is refused rather than
defaulted) — never `SAIHM_MASTER_SECRET_FILE` or `_HEX`, which would either commit your
key or clash with the token. To keep your own machine's setup in that repository, add it
at local scope (`claude mcp add --scope local …`), which takes precedence over
`.mcp.json`. Project servers load in cloud sessions with a single repository. A
committed `.mcp.json` adds the server for everyone who uses the repository; your
identity stays in your environment's settings. Every command the session runs can read
these variables. If the `saihm` tools do not appear, check the file as under
[Claude Code](#claude-code-anthropic): `claude mcp list` in the session,
`python3 -m json.tool .mcp.json > /dev/null && echo valid` (never print the file), and
no non-breaking spaces (U+00A0) pasted into it. `MCP_TIMEOUT=60000` in the environment
variables gives the server longer to start.

### GitHub Copilot cloud agent

Store the values as Agents secrets (repository
*Settings → Secrets and variables → Agents*) named `COPILOT_MCP_SAIHM_IDENTITY` and
`COPILOT_MCP_SAIHM_IDENTITY_PASSPHRASE`; only Agents secrets with that prefix can be
passed to an MCP server, and GitHub documents them as available to MCP servers only, not
to the agent's own environment. The server still runs in that environment, beside every
command the agent runs: use this only in a repository whose code you trust.

GitHub applies a repository's MCP configuration to Copilot code review too, and by
default lets a review call the read-only tools (`saihm_recall`, `saihm_status`) on any
pull request in the repository, so your memories could reach review comments. Unless you
want that, first turn off the repository setting
**Allow Copilot to use MCP tools when reviewing pull requests**; that also stops reviews
calling the default GitHub and Playwright MCP servers. Then map the values in the
repository's MCP configuration (*Settings → Copilot → MCP servers*):

*The configuration block for this host is in the [README](./README.md#hosted-agent-environments).*

Copilot runs the listed tools without asking, so this list leaves out
`saihm_forget` and the sharing tools; add them only if you want the agent to erase
or share without confirmation.

### Elsewhere, including other clients' cloud agents

This should work on any host that runs local MCP servers, lets the server read both
variables, and lets it reach `saihm.net` (and `registry.npmjs.org`, for `npx`). Put the
two values in the host's own secrets or environment settings, scoped to you alone, never
shared with a team, in an environment only you use and for repositories you trust: the
agent, and every command it runs, may be able to read them. Add `SAIHM_EPHEMERAL_HOME=1`
there if its home directory does not persist. A copy or sign-in already written on that
host stays until you delete it: the `recall.`, `signin.` and `session.` files in `SAIHM_HOME`
(`~/.saihm` by default). Not verified on other hosts. Hosts that only connect to remote
MCP servers cannot run this package.

### Temporary home directories

Where the home directory is temporary, or is a CI runner's home that later jobs can reach,
the join refuses to create a key there — where it can tell: in a session a host marks as
hosted or CI (`CLAUDE_CODE_REMOTE`, `GITHUB_ACTIONS`, `CI`, or a CI runner's own marker,
listed under `SAIHM_EPHEMERAL_HOME` in [Configuration](#configuration)), or wherever
`SAIHM_EPHEMERAL_HOME` is set to anything but `0`/`false`/`no`/`off`. A key there would be
lost with the session, or left where later jobs could read it. Join on your own computer
instead, and bring the identity in; a CI job can take the key file, as a secret file
named by `SAIHM_MASTER_SECRET_FILE`. For an agent in a company Enterprise plan, create its
key with `identity-record --create` where a home is kept (see
[Joining in detail](#joining-in-detail)), give the plan owner the agent ID it prints, and
bring the key in the same way. Nothing an agent passes to `saihm_join` overrides the
refusal; setting `SAIHM_EPHEMERAL_HOME=0` in the environment's settings does, and declares
a home that is kept and that only you use, so set it only there. The `free-join` command
reads it from its own environment, so a command-line setting overrides it there (a person
still has to approve the sign-in). In a temporary home the client's local bookkeeping (the
anti-rollback marks, and the recall cache if one is turned on) also starts empty each
session.

## Troubleshooting

| What you see | Usual cause |
|---|---|
| No SAIHM tools appear, and no error anywhere | The client stopped waiting before `npx` finished its first download: keep the start-up setting in [your client's block](./README.md#add-saihm-to-your-ai-client). Then check the file is valid JSON |
| Every other tool vanished too | The settings file is no longer valid JSON: a trailing comma, non-breaking spaces (U+00A0) from a copy and paste, or a single backslash in a Windows path. Claude Code may replace a broken `~/.claude.json` with a fresh one and keep the original under `~/.claude/backups/`: fix that copy and put it back |
| The memory tools say the join is waiting for approval | Open the link the join gave, sign in, enter the code and approve. The join then finishes by itself, and the next memory call works |
| A memory call fails with `verification_failed: no_free_entitlement` and asks *"Free join waiting?"* | This identity has no free memory yet, or its plan ended. Approve the join you started (in a terminal or another session), or say *"Add SAIHM"*, which reuses the key that is there and shows its link and code. To renew a PRO plan that ended, run the `upgrade` command the message gives, with this client's [`SAIHM_*` settings](#commands-you-run-in-a-terminal): it prints a checkout link for this key. For a plan paid in stablecoin, email ops@saihm.net to connect it. An agent in a company Enterprise plan does not join: its plan owner adds its agent ID to a slot. On a key that `identity-record --create` made, the message names only the plan owner, and the marker file to delete for a personal key (see [Joining in detail](#joining-in-detail)) |
| `upgrade` says `already_subscribed` | No checkout was created: the key already has a paid plan, or one that may still be charged, because a payment failed or a renewal is not confirmed yet. The message says which, and what to do. A plan paid through Stripe is changed or canceled in the billing portal, at the sign-in page the message names. For a plan paid another way, or when the message names no page, email ops@saihm.net (put [billing] at the start of the subject). A company Enterprise plan is changed by its plan owner, and a key that belongs to one gets no checkout |
| "This key's plan is X, but your settings say Y", or "This key's X plan is paid through M" | That client's settings name a plan or payment method the key does not have. Set `SAIHM_TIER` to `FREE` there, and SAIHM picks the plan, or set it to the plan the message names and, when it names one, `SAIHM_PAYMENT_METHOD` to its payment method |
| "This key's X plan ended or was not found" | The plan lapsed or was canceled, or a renewal has not reached SAIHM yet. If the plan renews by itself, or a card payment failed, wait an hour and look again, or email ops@saihm.net, before you pay, since the old plan may still be charged. To renew, run the `upgrade` command the message gives, with this client's [`SAIHM_*` settings](#commands-you-run-in-a-terminal): it prints a checkout link for this key, also when the settings name the paid plan. The command ends with the start of this client's agent ID, and creates no checkout where the key is another one, or there is none. When a plan is active, a client with no plan in its settings switches to it on its own within the hour; where the settings name one, set `SAIHM_TIER` to `FREE` there, and SAIHM picks the plan. For a company Enterprise plan, ask its plan owner |
| "SAIHM could not sign in: too many sign-ins in a short time" | The sign-in that starts a session, or renews it, met the endpoint's limit. Wait the time it names, then try again |
| `sign_in_not_offered` or `address_not_known` | The address in `SAIHM_ENDPOINT_URL` did not take the sign-in this version uses. If that is not saihm.net, set it to `https://saihm.net/mcp`, or ask whoever runs that address. At saihm.net, try again in a few minutes |
| `older_sign_in` | The service takes this call only from the newer sign-in: leave out the setting the message names, then start a new session |
| Tools appear but every call fails | `SAIHM_ENDPOINT_URL` unreachable, or [the service is down](https://saihm.net/status) |
| Every call, or `npx` itself, fails behind a proxy | In a hosted environment, allow the endpoint's host, and `registry.npmjs.org` for `npx`, in its network settings; otherwise check that the server gets `HTTPS_PROXY` (an `http://` URL) and `NO_PROXY`. A network that inspects TLS needs its CA certificate, from its administrator, in a file named by `NODE_EXTRA_CA_CERTS` |
| Only some calls or starts fail behind a proxy, with `ECONNRESET` or *could not be reached through the proxy* | With SAIHM 0.16.0 or earlier, Node.js 24.24.0, 26.15.0 and 26.15.1 can cause this. Update SAIHM to 0.17.0 or later |
| "No SAIHM identity is configured" | Self-join is off (`SAIHM_SELF_JOIN=0`) and no identity is set here: set one (a key file with `SAIHM_TIER`), or remove that setting to join. For a company Enterprise plan, create the key with `identity-record --create` instead, point `SAIHM_MASTER_SECRET_FILE` at it and set `SAIHM_TIER` to `FREE` (see [Joining in detail](#joining-in-detail)) |
| A hosted session keeps asking to join | The environment has no identity of yours — see *Hosted agent environments* |
| A different memory than you expected, or *"No SAIHM memory yet on this device"* | This client uses a different key than yours, or finds none: it takes the one in `~/.saihm`, or the one its settings name. *"Show my SAIHM status"* says so when `~/.saihm` (or your `SAIHM_HOME`) holds another one (`other-key=`) |
| A search says that it looked at only some of your memories | The others are still loading on this device, reading them would take a large part of the reads your plan has left, or none are left. The answer says which, and what to do (see *Many memories* under [Tools](#tools)) |
| `loadAll` answers `still_loading` | Call it again in a minute: what is loaded stays on this device, or without a copy here until the session ends, and is not read again |
| A call fails with `quota_hard_cap` | The allowance of this key's plan is used up. A paid plan's starts again each month; for the free one, the message says how to go on with a paid plan on the same key (see [What it costs](./README.md#what-it-costs)) |
| An edit answers `BLIND_STALE_SEQ` | Nothing was saved, because the edit did not start from the memory's current version, or this session had not read it, or only in an answer over 12,000 bytes, of which an AI app may show just a part. Read it by its `cellId`, then make the edit again with `baseSeq` set to the `seq` you read. If the memory was erased, the message says so |
| A save answers `memory_too_large` | The text is longer than one memory holds, and nothing was sent: split it, and save each part. The status shows the limit (`longest-memory=`) |
| `status` mentions `seq-state` | A small local safeguard file couldn't be read or written. Your memories are unaffected — see `SAIHM_SEQ_STATE_PATH` under [Configuration](#configuration) |
| `forget` worked but mentions a feed | The erasure stands — only the notification line couldn't be written. See `SAIHM_ERASURE_FEED` under [Configuration](#configuration) |
| `forget` says NOT YET ERASED (`reason=not-attested`) | The endpoint could not make the erasure durable yet: forget the same id again later |
| `forget` says NOT FOUND (`reason=not-found`) | You have no memory with that id: it was never written, it was already erased, or it is another agent's, which alone can erase it |
| `forget` says NOT CONFIRMED | The endpoint's answer carries no record of the key's destruction (an endpoint that does not offer events for your own cells never sends one), so this client cannot say that the memory was erased. Read it by its `cellId` to see whether it is still there |
| `forget` says KEPT | That memory was not erased: you did not confirm it, nobody answered the question, or it changed meanwhile (see *The question before an erase* under [Tools](#tools)). Ask again when you want it erased. For a job that runs on its own, set `SAIHM_ERASE_CONFIRM` to `0` in its settings |
| SAIHM erases without asking you | *"Show my SAIHM status"* says why. With `erase-question=off`, set `SAIHM_ERASE_CONFIRM` to `1` in that app's settings and restart it. With no `erase-question=`, it runs a version before 0.18.0: [update it](./README.md#how-to-update). Otherwise the app cannot show a question |
| Your agent saves more than you want, or nothing by itself | *"Show my SAIHM status"* says what is set, as `auto-save=`. Set `SAIHM_AUTO_SAVE` to `1`, `ask` or `0` in that app's settings and restart it (see *What your agent saves by itself* under [Tools](#tools)). Any other value counts as `0`. With `on` and nothing saved, your app may not pass SAIHM's instructions on: ask for a save, or put the wish in your own instructions to the agent |
| `forget` says the copy on this device could not be cleaned | The memory may stay in the file it names until the next save there succeeds. To remove it now, delete that file: a later search makes a new one |
| A warm-start call says `warm_start_unavailable` | The endpoint does not serve warm start to this identity now, or is busy: start cold, and try again later. `features.warmStart` in `saihm_status` shows whether it is offered |
| A warm-start call says `warm_start_file_unsafe` | The warm-start folder or the payload file is not your user's alone (folder 0700, file 0600), is a link, has a second name, is not a folder or a regular file, or cannot be read; or the folder holds a folder, or sits beside another program's files: fix it, then call again |

## How it works

**In plain terms.** Your memories are encrypted on your machine before they are sent,
and decrypted on your machine after they come back. SAIHM stores them encrypted, with
each memory's key locked under yours. The service can see the details it needs to store,
find, share and bill for them, such as each memory's id, version and time, your plan, and
whom you share with (the security model below lists what it holds, and the
[privacy notice](https://saihm.net/terms#privacy) lists the details). To erase a memory,
SAIHM deletes its key, so the stored memory can no longer be read through SAIHM:
immediate and final, rather than a promise that a copy was deleted somewhere. Copies
outside the service, such as text your assistant already showed you, stay where they
are.

**For the technically inclined.**

- **Encrypt before send** — `remember` encrypts client-side; `recall` decrypts
  client-side. The plaintext of your memories, your master secret and your
  key-encryption key are never sent to the endpoint. When the recall cache is on (by
  default with a key file), a copy of your memories is also kept on your device, encrypted
  under a key derived from yours; see Local recall cache below.
- **Post-quantum** — ML-DSA-65 for identity and signing, ML-KEM-768 for
  authenticated sharing, via
  [`@saihm/client-pro`](https://www.npmjs.com/package/@saihm/client-pro).
- **Crypto-shred erasure** — `forget` destroys the endpoint-side wrapped
  data-encryption key, rendering the cell undecryptable (GDPR Art. 17).
- **Erasure that travels** — `forget` also leaves one line in a per-identity
  feed, so anything that derived from a cell — an index, a mirror, an extracted
  fact — can be told to drop it too. An erasure that stops at this substrate is
  not an erasure. On by default; `SAIHM_ERASURE_FEED=0` in every AI client and
  app that runs SAIHM with your key on this device turns it off, and a feed already
  written stays until you delete it.
- **Standard transport** — `POST {method, params}` with
  `Authorization: Bearer <JWT>`; the endpoint binds your tenant from the JWT.
  HTTPS only, with loopback `http` permitted for local development.
- **Self-onboarding** — with no `SAIHM_AUTH_HEADER` set, the client proves control
  of your identity and mints its own short-lived token, refreshing transparently.
  You paste one config once and never re-paste a token. When a canceled subscription's
  paid period ends, the client's next refresh is refused, so paid access ends naturally;
  a client that follows the plan then signs in on the free plan, where the key has one.
  With the key file in `SAIHM_HOME`, the token is kept for the next session on this
  device until it expires (see `SAIHM_SESSION_CACHE`).

### Security model

| Property | Guarantee |
| --- | --- |
| Confidentiality vs the endpoint | The endpoint holds ciphertext, wrapped DEKs and public keys, and can read the details each cell needs to be stored, found, shared and billed, such as its id, version and time, the plan, and the agents it is shared with — no key able to decrypt. |
| Integrity / authenticity | Every cell is ML-DSA-65-signed over its contents, including the sequence number. |
| Anti-replay | The signed monotonic sequence is rejected by the endpoint if it does not strictly increase. |
| Tenant isolation | Your `agentIdHash` (the JWT `sub`) namespaces your state; a write whose signed identity differs from the JWT is rejected. |
| Sign-in and erase | From 0.18.0, each is signed with your agent's ML-DSA key for the address it goes to: a sign-in for its purpose as well, an erase for one memory at one version. The one exception is the address `SAIHM_OLD_SIGN_IN_ADDRESS` names. A signature is refused at any other address, for any other purpose and for any other memory. |
| Authenticated sharing | Grantee public keys are pinned out-of-band and verified before any secret is bound to them; on the recipient side, `recallShared` pins the sharer's agent ID, checks that the sharer's key hashes to it before using that key, and verifies the share and cell signatures before returning any plaintext. |
| Erasure | Destroying the endpoint-side wrapped DEK crypto-shreds the cell. |
| Local recall cache | When the recall cache is on, every memory saved or read on this device and, as searches and `loadAll` load them, all of your memories are also kept in a mode-600 file, in `SAIHM_HOME` (`~/.saihm` by default) or where `SAIHM_RECALL_CACHE_PATH` says. From 0.16.0 each entry is encrypted and authenticated under a key derived from your key-encryption key, and its memories are decrypted only in the process. A client older than 0.16.0 on the same key keeps its own unencrypted copy, whose memories SAIHM takes into the encrypted one, and which it then deletes, the first time SAIHM is used after each start; at a `SAIHM_RECALL_CACHE_PATH` both use, the older client writes the file unencrypted until 0.16.0 next loads it and encrypts it again. `forget` removes the memory from it, and `SAIHM_RECALL_CACHE` below says how to go without one. |
| Kept sign-in | With the key file in `SAIHM_HOME`, the short-lived sign-in token is kept in a mode-600 file beside the key, for the next session on this device. It holds no key, is used only for the endpoint, identity, plan and payment method it was issued for, and expires on its own. To keep it in memory only, set `SAIHM_SESSION_CACHE` to `0` in every AI client and app that runs SAIHM with your key on this device: SAIHM then deletes the sign-in kept earlier, the next time it loads your key. |
| Warm-start snapshots | Encrypted in this process under a fresh key per snapshot, which is wrapped under your key-encryption key and never stored unwrapped. The endpoint holds the ciphertext and the wrapped key. A forget that reaches your snapshots destroys them before it reports the erasure complete. |
| Erasure cascade | With the feed on, each `forget` leaves a line in `$SAIHM_HOME/tenants/<agentIdHash>/erasures.ndjson`. The line carries the cell id, the identity and the time — never cell content — and, beside `complete: false`, the `reason` the forget returns: `not-found` means there was nothing (more) to erase, not a failed erasure. With your own cells followed (`SAIHM_EVENTS=1`), the erasures the service reports are added too. |

### Where encrypted cells are stored

This client encrypts cells and hands the ciphertext to whichever operator endpoint
`SAIHM_ENDPOINT_URL` points at; **that operator chooses and configures the durable
storage behind it**. Storage is operator-configured **by design**: the protocol
never locks anyone to a single provider. Running your own endpoint means
provisioning that storage yourself.

Prefer not to run storage at all? The hosted operator at
<https://saihm.net> provides durable storage and is **non-custodial** —
because this client encrypts every cell locally, the hosted operator never holds a
key that can open your memories.

## Configuration

Most people need none of this: the client blocks in the README set the three
settings that matter, and the rest have working defaults.

| Env | Required | Meaning |
| --- | --- | --- |
| `SAIHM_ENDPOINT_URL` | no | `https://…/mcp` (or `http://` for `127.0.0.1`/`localhost` only). **Defaults to `https://saihm.net/mcp`** — set it only to reach another operator that you trust, whose service takes the sign-in this version uses (see `SAIHM_OLD_SIGN_IN_ADDRESS`). Versions 0.11.1 and earlier defaulted to `saihm.coti.global`, which serves SAIHM only until March 31, 2027. |
| `SAIHM_ERASE_CONFIRM` | no | `1`: SAIHM asks you before it erases a memory, where your AI app can show a question (see *The question before an erase* under [Tools](#tools)). `0`: it erases when your agent asks for it, as a job that runs on its own needs it: with `1`, nothing is erased under `claude -p`, under `codex exec` or in a Claude Agent SDK app without a question handler. The OpenAI Agents SDK cannot show a question: there it erases with `1`, too. Any other value counts as `1`. Not set: what the join that made your key set (see *What a join sets* under [Joining in detail](#joining-in-detail)), or else as with `0`. The README's setup blocks and new entries of `add-client` have `1`; an update changes nothing in the setup you have. Read when the server starts. From 0.18.0. |
| `SAIHM_AUTO_SAVE` | no | `1`: SAIHM tells your agent to save as you go, and to say so in one line each time. `ask`: it tells your agent to offer that first. `0`: it says nothing about saving, which suits a job that runs on its own or an app that other people talk to. Any other value counts as `0`, and *"Show my SAIHM status"* names it (`auto-save=unrecognized`). Not set: what the join that made your key set (see *What a join sets* under [Joining in detail](#joining-in-detail)), or else as with `0`. Each save counts toward your plan's allowance. The README's setup blocks and new entries of `add-client` have `1`; an update changes nothing in the setup you have. Read when the server starts (see *What your agent saves by itself* under [Tools](#tools)). From 0.18.0. |
| `SAIHM_MASTER_SECRET_FILE` | see note | Full path (no `~`) to a **mode-600** file holding the master secret, 64 or more of the characters 0-9 and a-f, and nothing else. **The preferred way to supply a key**, because it keeps the key out of a config file that may be synced or shared. Takes precedence over `SAIHM_MASTER_SECRET_HEX`. Cannot be combined with `SAIHM_IDENTITY`. |
| `SAIHM_IDENTITY` | see note | An identity token written by `export-identity`: your key, sealed. Set it with `SAIHM_IDENTITY_PASSPHRASE` to use that identity without a key file — see *Hosted agent environments*. Cannot be combined with either master-secret variable; blank counts as unset. |
| `SAIHM_IDENTITY_PASSPHRASE` | with `SAIHM_IDENTITY` | The passphrase `export-identity` generated for that token. The two together are your identity: store them as secrets, never in a chat or a committed file. |
| `SAIHM_MASTER_SECRET_HEX` | see note | The master secret inline, in the same form, high-entropy, client-held, never sent. Prefer the file form: anything inline lands in the config file itself. |
| `SAIHM_SELF_JOIN` | no | Controls the `saihm_join` onboarding tool — the one that answers *"Join SAIHM"* or *"Add SAIHM"*. **On by default**; set to `0` to remove it and expose only the canonical eight tools; a key file then has to be named in the settings, with the plan (`SAIHM_MASTER_SECRET_FILE`, `SAIHM_TIER`). |
| `HTTPS_PROXY` / `NO_PROXY` | no | An HTTP proxy for reaching an `https://` endpoint, and the hosts to reach directly instead — `https_proxy`, or `HTTPS_PROXY` if that is unset (`HTTP_PROXY` is not used for https, as with npm and curl). Only an `http://` proxy URL is supported; any other fails with an error naming the setting rather than connecting directly. A network that inspects TLS presents its own certificate: get its CA certificate (PEM) from the network's administrator (never copy one from the connection itself), save it to a file and set `NODE_EXTRA_CA_CERTS` to that file's path in the server's environment; Node reads it at start. `NO_PROXY` (or `no_proxy`) takes `*`, host names, domain suffixes and ports. Loopback endpoints (`127.0.0.0/8`, `::1`, `localhost` and `*.localhost`) never use a proxy. Proxy credentials in the URL go to the proxy only and are never printed. |
| `SAIHM_EPHEMERAL_HOME` | no | Says whether this environment's home directory is temporary, discarded when a session ends, or a CI runner's home that later jobs can reach. Set it (e.g. `1`) where it is: the join then refuses to create a key there (it would be lost, or left where those jobs could read it), and SAIHM keeps no recall copy and no sign-in there by default. A copy or sign-in already written there stays until you delete it: the `recall.`, `signin.` and `session.` files in `SAIHM_HOME` (`~/.saihm` by default). `0` declares a home that is kept and that only you use, and overrides a host's own signal: set it only there, never on a runner whose home later jobs can reach. Unset, SAIHM recognizes it where the host says so: `CLAUDE_CODE_REMOTE`, `GITHUB_ACTIONS` or `CI`, and on the runners that set no `CI`, by their own marker: Jenkins (`JENKINS_URL` with `BUILD_ID`), Azure Pipelines (`TF_BUILD`), TeamCity (`TEAMCITY_VERSION`), AWS CodeBuild (`CODEBUILD_BUILD_ARN`), Google Cloud Build (`BUILDER_OUTPUT`) and Bamboo (`bamboo_planKey`). On any other runner, and wherever the home folder outlives the job, set it to `1`. |
| `SAIHM_HOME` | no | Where the identity file lives (`$SAIHM_HOME/free-identity.key`, mode 600), with what the join set beside it (`join-settings.json`), where per-restart bookkeeping is kept, and where the erasure feed is written unless `SAIHM_ERASURE_FEED_DIR` overrides it. Defaults to `~/.saihm`. On Windows, keep it inside your own user folder: in a folder outside it, every user of the computer can read the key. Give a full path: a JSON config does not expand `~`, so `~/.saihm` there is a relative path, and a relative path (or one that begins with a space) is refused at start. Versions before 0.13.0 used it, under the server's working directory: the files made there, a key among them, are still there: set that folder's full path. |
| `SAIHM_AUTH_HEADER` | no | `Bearer <JWT>`, used verbatim. **Omit to self-onboard** (recommended) — the client mints and refreshes its own token, so there is nothing to paste or re-paste. |
| `SAIHM_OLD_SIGN_IN_ADDRESS` | no | The one address, such as `https://memory.example.com`, where this client signs in and erases as versions before 0.18.0 did: a test server, or a company's own gateway whose service does not take the newer sign-in yet. Everywhere else, each sign-in and each erase is signed for the address it goes to. Leave it out for saihm.net. |
| `SAIHM_SESSION_CACHE` | no | Keeps your sign-in between sessions on this device. **On by default** for the key file in `SAIHM_HOME` (the one a join creates), except where the home is temporary or kept for later jobs (see `SAIHM_EPHEMERAL_HOME`): after a sign-in, the token is kept in `$SAIHM_HOME/signin.<first 16 characters of your agent ID>.json` (`session.` in place of `signin.` before 0.18.0), readable only by your user (mode 600), and a new session on this device uses it until it expires instead of signing in again. That makes one sign-in per device rather than one per session, so a team behind one office address signs in far less often. The file holds the sign-in token, which expires on its own, and the endpoint, agent ID, plan and payment method it was issued for. It holds no key, so it cannot make another sign-in. A session uses it only for that same endpoint, identity, plan and payment method, and only from a file of your user's that no one else can read; a token the service refuses is removed, and anything else is replaced at the next sign-in. To keep the sign-in in memory only, one per session as before 0.14.3, set `0` in every AI client and app that runs SAIHM with your key on this device. SAIHM then deletes the sign-in this identity kept here earlier, an older version's included, when it next loads your key: those files only, and only while they hold a SAIHM sign-in for your agent ID. An identity token, an inline secret and a key file kept elsewhere sign in once per session either way. |
| `SAIHM_TIER` | any self-onboard with `SAIHM_SELF_JOIN=0` | Plan label carried with each memory, among the details the service can see (`FREE`, `PRO`, …, in any letter case). Defaults to `FREE` while self-join is on (the default); set it with self-join off for every plan: `FREE` for the free plan, a plan paid by card or M-PESA or a slot in a company Enterprise plan, which the client then finds at sign-in. From 0.15.0 a plan on this key paid through Stripe or Paystack needs no setting: where the plan would otherwise be `FREE`, the client switches to it at sign-in and saves it in `$SAIHM_HOME/plan.<first 16 characters of your agent ID>.json` (mode 600) for the next session, and follows a later plan change. A paid value set here is kept as set and never switched. For a plan paid in stablecoin, email ops@saihm.net to connect it. An `export-identity` token carries its own, which a non-empty value here overrides. With self-join off and a static `SAIHM_AUTH_HEADER`, resolved via `status()`. |
| `SAIHM_PAYMENT_METHOD` | paid self-onboard with `SAIHM_TIER` set | Entitlement rail (`stripe`, `paystack`, …) for a paid plan named in `SAIHM_TIER` (a plan the client finds itself brings its own): `stripe` for the card checkout that `upgrade` prints, which keeps the key you have and its memories. This program cannot sign in on a plan paid in stablecoin: email ops@saihm.net to connect it. To keep the key you have and its memories, pay with the card link. **Not used by the free tier.** Ignored when `SAIHM_AUTH_HEADER` is set. An identity token carries it; a non-empty value here overrides the token's. |
| `SAIHM_UPGRADE_TIER` | no | The plan `upgrade` asks for when the command names none: `PRO` (the default) or `PRO_FAST`. |
| `SAIHM_DISCOVERY_SOURCE` | no | A word for where you found SAIHM, such as a directory's name. The client sends it when it signs in. |
| `SAIHM_SEQ_STATE_PATH` | no | Overrides where the anti-rollback bookkeeping is written. Running as an MCP server this is **on by default** at `$SAIHM_HOME/seq.<id>.json`; set it only to relocate it. The default location is ours to manage: if it can't be written, the tally stays in memory for the session and `status` says so. A location **you** set is yours: if it can't be written, a save is stored all the same and answers with an error that says so, the first read of a memory by `cellId` fails, both naming the path, and a search answers and says so once, so a safeguard you asked for never goes quiet without telling you. At the default location, and wherever the file could not be read at the start, `status` reports this as `seq-state=…` followed by `rollback-guard=persisting` (writes still work, so the next one rewrites the file) or `memory-only-this-run` (it retries at the next restart). Either way, if the file couldn't be READ at startup the safeguard starts from scratch and rebuilds as each memory is next read — so an older copy of a memory would not be caught during that window. At the default location that window is about accidental corruption rather than an attacker: writing to that file takes the same access that reads the identity key sitting beside it. Somewhere you relocate it to, that no longer follows — give it the protection you give `$SAIHM_HOME`. Give a full path: a relative one resolves against the server's working directory. |
| `SAIHM_RECALL_CACHE` | no | Controls the recall cache: a copy of every memory saved or read on this device and, as searches and `loadAll` load them, of all your memories, kept so that a search reads only memories that are new or have changed, on this device or another. **On by default** when your key comes from a key file: the self-join identity file in `SAIHM_HOME`, or the file `SAIHM_MASTER_SECRET_FILE` names, wherever it is (from 0.14.3; before, only the first), as long as files can be written in `SAIHM_HOME` (where they cannot, it works as with the copy off) and the home is not temporary or kept for later jobs (a hosted agent session or a CI runner, as `SAIHM_EPHEMERAL_HOME` describes: there a copy is made only at a `SAIHM_RECALL_CACHE_PATH` you set); `0` stops making one and, from 0.18.0, deletes the one in `SAIHM_HOME` at the first request about memories after each start (a search, a list, a save, an erase or a share; with `SAIHM_EVENTS=1`, right at the start). Where there is none on the device, SAIHM holds one in its own memory, encrypted the same way, until the session ends, so searches fetch every memory once a session, at the first one; it holds up to about 48 MB of text, and a search fetches what did not fit again. Every process on this device that uses your key with the cache on writes the same file, so to keep no copy, set `0` in every AI client and app that runs SAIHM with your key on this device (the README's [How it works](./README.md#how-it-works) has the steps). Set it for every app of a key or for none: one that has `0` deletes the copy the others use, at its first such request after each start, and they read your memories again. The copy is kept in a file readable only by your user (mode 600) in `SAIHM_HOME`. From 0.16.0 it is encrypted under a key derived from your key, and named `recall.<first 16 characters of your agent ID>.sealed.json`; its memories are decrypted only in SAIHM's memory. Versions before 0.16.0 kept it unencrypted, as `recall.<first 16 characters of your agent ID>.json`: SAIHM deletes that file at its first use after each start, whatever this setting, and from 0.18.0 the encrypted copy first takes in what it holds, so that nothing is read again. `status` then shows `old-recall-copy=removed`, as it does when `0` has deleted a copy. A client older than 0.16.0 that still uses your key writes that file again, so the copy is encrypted throughout once every AI client and app that uses the key runs 0.16.0 or later (or keeps `SAIHM_RECALL_CACHE=0`). `forget` removes a memory from it, and a memory erased from another device leaves it at the next successful list or search. At saihm.net, a save under the id of a memory erased since 0.18.0 came out is refused. Elsewhere, one that another device saves under such an id appears here once a recall reads it, and the erased version never comes back. |
| `SAIHM_RECALL_CACHE_PATH` | no | Where the recall cache is written. **With a cache, a search first checks each memory's version with the service and fetches only what is new or has changed since the last one; without a cache, searches fetch every memory once a session, at the first one.** How much a search reads by itself has a limit (see *Many memories* under [Tools](#tools)). The cache is a file, so it survives a restart: only the first searches, which build it, read every memory. If the service offers no version check, the recall fetches every memory; if the check fails, the recall reports the error. It never answers from the cache unchecked. The cache defaults ON for an identity that boots from a key file: the one in `$SAIHM_HOME`, or one `SAIHM_MASTER_SECRET_FILE` names anywhere (from 0.14.3; before, only the first), except where the home is temporary or kept for later jobs (see `SAIHM_EPHEMERAL_HOME`), where only a path set here makes one. It is then written in `$SAIHM_HOME`, beside the sequence marks. For an identity token or an inline secret, which usually run where the home folder is not kept, it is OFF unless you set this, and the client says so once, at its first search. The copy is kept in a file only your user can read, encrypted from 0.16.0 under a key derived from your key. Every version uses the file named here, so a copy an older version wrote there unencrypted is encrypted when 0.16.0 loads it, and `status` then shows `old-recall-copy=resealed`. While a client older than 0.16.0 uses the same path, it writes the file unencrypted again, and each switch between the versions costs the older client a full recall (on the free plan, from its allowance). `SAIHM_RECALL_CACHE=0` turns it off in every case, an explicit path included, and silences the notice. To keep no copy, set `SAIHM_RECALL_CACHE=0` in every AI client and app that runs SAIHM with your key on this device: SAIHM deletes the copy in `$SAIHM_HOME`, and one at a path set here is yours to delete. When you set a path here, a copy made in `$SAIHM_HOME` before stays there until you delete it, or set `SAIHM_RECALL_CACHE` to `0`. Give a full path: a relative one resolves against the server's working directory. |
| `SAIHM_STATE_DIR` | no | Where transient operator state (such as `checkout-url.txt`) is written. Does **not** relocate your identity or its bookkeeping. Give a full path: a relative one is refused at start. |
| `SAIHM_ERASURE_FEED` | no | Controls the erasure feed — one line appended per `forget`, so a consumer can drop whatever it derived from that cell. **On by default**; set it to `0` in every AI client and app that runs SAIHM with your key on this device to write nothing. A feed already written stays until you delete it. Writing the line can never fail an erasure: the erasure is what you asked for and the line is a notification about it, so a feed that can't be written is reported beside the result and the erasure still stands. With `SAIHM_EVENTS=1`, `0` also means the own-cell kinds are never asked for, and while the endpoint offers them this process writes no `share-states.json` (the file would vouch for change files it does not write). |
| `SAIHM_EVENTS` | no | Set to `1` to follow share events: from the moment the server starts, it long-polls the endpoint for shares made to you (new, updated, stale, ended, erased), and for changes to your own cells when the endpoint offers them (one process per identity and directory then writes `changes.ndjson`, rotating it and `erasures.ndjson`: see *Changes to your own cells* below). `saihm_recall` then returns a summary as `shareStates` when it lists memories, beside `shared`, with every entry when the call passes `shareEntries: true`, and the map is written to `share-states.json` beside the erasure feed for other processes to read (see *Following shares* below). **Off by default.** The map and the position in the feed survive a restart (see `SAIHM_SHARE_MAP_STORE`); a sender is marked verified only after a shared memory is read and its signature checked. Endpoints that do not offer events are left alone. |
| `SAIHM_SHARE_MAP_STORE` | no | Where the share feed keeps its position between runs: `file` (the default) writes `feed-state.json` beside the erasure feed, so a restart asks the endpoint only for what it missed; `off` keeps everything in memory, and the client fetches the whole share listing at every start. A root that cannot be written falls back to memory on its own, so this needs no setting where there is nowhere to write. Only read when the feed is on. |
| `SAIHM_ERASURE_FEED_DIR` | no | Overrides the feed's root. Defaults to `SAIHM_HOME`, then `~/.saihm`; the feed itself is at `<root>/tenants/<agentIdHash>/erasures.ndjson`, and the directory is created the first time a tool runs. Must be an **absolute** path — a relative one resolves against the working directory, so one identity would write to a different file depending on where the process started while a consumer reported the feed missing. Deliberately **not** `SAIHM_STATE_DIR`: a feed is identity-scoped, so it has to move with the identity or not at all, and a consumer refuses a line from an identity it is not watching. |

*Note:* a master secret is required, from one source or the other — but setup
creates and configures it for you, which is why the client blocks in the README have neither.

## For developers

The [README](./README.md#for-developers) shows the client library in action; this section covers the rest.

The derived `saihm.agentIdHash` is the `sub` the endpoint binds your tenant to —
when self-onboarding the client proves it via ML-DSA; with a static
`SAIHM_AUTH_HEADER` it must equal the JWT `sub`. Publish `saihm.identityRecord` so
other agents can share to you, or have the `identity-record` command write it, with the
agent ID, to a file (see [Your identity record, for sharing](#your-identity-record-for-sharing)).

Constructing `SaihmProClient` directly writes nothing to your home directory until you
erase a memory or follow shares; `bootFromEnv()` keeps the same files as the MCP server,
the event files once you follow shares.

**Searching.** `saihm.recall(query)` and `saihm.recallWithShared(query)` look at every
memory, or throw: `quota_hard_cap` when no reads are left for them,
`memories_unreadable` when the service could not read some just now, or what stopped the
reading. To take what is here within a time of yours, in milliseconds, call
`saihm.recallWithShared(query, { parts: true, withinMs })`: `complete`, `missing` and
`reason` say what the answer lacks, `refused` which memories did not open, and where a copy
is kept, reading goes on for the next search until `saihm.stopLoading()`. Add
`readAll: true` to read every memory, however many reads that takes. Your own memories carry
`savedAt`, when that version was saved, where it is known. `saihm.allowance` says how much
of the plan's allowance is used, as the service last said it.

**Editing a cell.** `saihm.remember(content, { cellId, baseSeq })` saves a new version
of the cell. `baseSeq` is the version it starts from: the `seq` a read or a save
returned, or the one `saihm.listVersions()` gives. If a newer version has been saved
since, the edit is refused with `BLIND_STALE_SEQ` and nothing is saved: read the cell
with `saihm.recallOne(cellId)`, then edit again. An erasure on another device is not a
newer version: saihm.net refuses the edit all the same if the cell was erased since 0.18.0
came out; otherwise, and with another endpoint, the edit would save the cell again, so read
it just before you edit it. Without `baseSeq`, an edit
starts from the newest version this client returned or saved, whoever asked, so agents
that share a client count as one. `recallOne` and `recallWithShared` take a `signal`: once
it is aborted, a search ends at once, and no answer counts as read. If you pass recalls on
to a reader who may be given only part of a long one, make the client with
`SaihmProClient.bootFromEnv({ recallsCountAsShown: false })`: what `recall` and
`recallWithShared` return then counts as read only once you call
`saihm.countAsShown(cells)` with the cells your reader was given whole; a `recallOne`
always counts. `saihm.maxMemoryBytes` is the longest text one cell holds, in bytes, or
null where the endpoint sets its own limit.

```ts
let page = await saihm.listVersions(); // each cell: { cellId, seq, commitment }; `seq` is a string, or null
// Where the endpoint gives it, a cell's `n` is its place in the order the cells were first saved.
const listed = [...page.cells];
while (page.next !== null) listed.push(...(page = await saihm.listVersions(page.next)).cells);
const v = listed[0];
if (v) {
  const cell = await saihm.recallOne(v.cellId); // { cellId, seq, plaintext, commitmentHash }, or null
  const same = cell?.seq === v.seq && cell?.commitmentHash === v.commitment; // newer: compare BigInt(seq)
}
```

**Erasing a cell.** `saihm.forget(cellId)` erases at once. To ask somebody first, as the
tool does, show them the cell as it is now, from `saihm.lookAt(cellId)` (its `state` is
`current`; `unread` when the service cannot give the text just now, `gone` when there is no
such cell), and how many agents it is shared with, from `saihm.sharedWith([cellId])`, a Map
by id. Then call
`saihm.forget(cellId, { version })` with the `seq` you showed: if a newer version has been
saved since, it throws `erase_version_differs`, and nothing is erased. That holds wherever
`saihm.signsErases` is true, which is everywhere but at `SAIHM_OLD_SIGN_IN_ADDRESS`.

### Following shares (optional)

Set `SAIHM_EVENTS=1` for the MCP server, or call `saihm.startShareEvents()` in your own program (`saihm.stopShareEvents()`
stops it), and the client keeps a live map of the memories other agents have shared with you. Read it with `saihm.shareStates()`, or
from `shareStates` in a `saihm_recall` result that lists memories.

| Summary field | Meaning |
|---|---|
| `complete` | `true` once the map holds every share made to you |
| `since` | When the map was first complete. It is kept across restarts, so it can be earlier than `startedAt` |
| `asOf` | When the endpoint last brought the map up to date; `null` until then |
| `startedAt` | When this process started following |
| `stopped` | Why following stopped: `unsupported` (the endpoint offers no feed), `tier` (the plan has none) or `erased` (the identity was erased); `complete` is then false |
| `counts` | How many entries are `live`, `stale`, `ended` and `erased` |

Pass `shareEntries: true` to get the entries too; without it they are absent, which is not the same as empty. Each
entry gives the sharer, the cell, its `status`, the grant, the sharer's latest `seq` and `commitment` when known, and
`senderVerified`, true once a read has checked the sharer's signature. Times are ISO-8601 UTC with milliseconds.

Read the map safely:

- Treat a cached copy of a shared memory as erased when its entry is `erased`, or when the copy was made before the
  entry's `copiesInvalidBefore` plus 5 minutes (for clock skew). An entry whose `endedBy` is `reconciliation` may have
  been erased rather than revoked: treat its copies as possibly erased.
- Conclude anything from a missing entry only when `since` is set and `complete` is true. Only a complete map is a
  baseline for comparing later maps.
- The map is only as fresh as `asOf`, which stops moving while the network is down. After a restart the map is not
  complete until the endpoint has answered.

**Other programs** can read the same map from `share-states.json` in `<root>/tenants/<agentIdHash>/`, where `<root>` is
`SAIHM_ERASURE_FEED_DIR`, else `SAIHM_HOME`, else `~/.saihm`. The file is owner-only and rewritten after each change and at least
once a minute; its `asOf` shows its age. When several processes of one identity write it, the newest map wins. While your own
cells are followed (next section), only the one writer described there writes it. No file means no feed has run there.

**Restarts.** The feed position is saved in `feed-state.json` beside it, so a new process asks only for what it missed.
Nothing in that file is trusted: a state that is unusable or older than the endpoint keeps events for is ignored, and
the client starts fresh. `SAIHM_SHARE_MAP_STORE=off` keeps the position in memory only, and so does a root
that cannot be written.

**Shared reads** (`saihm_recall` with the sharer and the cell) return the `commitment` of the version opened and, when
the endpoint sends it, the `grant` that served it, so a copy matches its entry exactly. The row also carries `sharer`, the
agent ID the read was pinned to, and `owner: "another-agent"`, and the text names that agent ID beside its label, so the
memory is marked as another agent's in both parts of the result.

**Every share, page by page.** Where `saihm_status` offers `features.sharesPaged`, `saihm_recall` with
`sharesOnly: true` (and only `after`) lists every memory shared with you, by sharer and then by cell, without reading
any of them: pass `next` back as `after` until it is null, and conclude nothing from a missing share before the last
page. A page carries `shared`, `next`, `sharedSkipped` (pointers left out because a field is longer than the client
carries, the same ones on every pass) and `total` (the endpoint's count, never a sign that a pass is complete), and
never `sharedTruncated`; its text names every memory of the page. Without the offer it answers
`shares_paging_unsupported`: a search or `loadAll: true` names them. Where it is offered, the map reconciles page by page too, and `saihm.listAllShares()` reads every page for a program, with
`complete: true` only when it read them all in order.

### Changes to your own cells (optional)

When the endpoint also offers events for your own cells (its `events` capability lists both `cell-written` and
`cell-erased`), `SAIHM_EVENTS=1` follows them too. Programs running beside the client then learn of every write and
erasure, by any process or device of your identity, without polling. They arrive in two files, `changes.ndjson` and
`erasures.ndjson`. With the erasure feed off (`SAIHM_ERASURE_FEED=0`) none of this runs, and while the endpoint offers
these events that process writes no `share-states.json`.

- **One writer.** Only the process holding `feed.lock` in `<root>/tenants/<agentIdHash>/` writes these files; it
  refreshes the lock every 10 seconds. If the lock goes 30 seconds without a refresh, or 20 when its process on this
  machine has gone, another process takes over from the saved position. The other processes still record their own
  erasures in `erasures.ndjson` and report the writer's map.
- **`changes.ndjson`.** Each line has `v`, `kind`, `agentIdHash` and `at`, and is one of three kinds:
  - `cell-written` (`cellId`, `seq`, `commitment`, `source`): a new version of one of your cells, your own writes
    included. Compare `seq` and `commitment` with what you hold to skip your own.
  - `position` (`cursor`): everything up to here is covered.
  - `gap` (`cursor`, `reason`): events before here may be missing. Whatever the reason, reconcile with the version
    listing, taken after you read the gap.
- **`erasures.ndjson`.** Besides each `forget`'s own line (`source: "mcp-client"`), a line with `source: "server-event"`
  is an erasure the service reported, with `at` for the erasure and `receivedAt` for its arrival. It was made by another
  process or device, or by this one when the service's report came first, and then it is the one line of that erasure. A
  repeat is harmless. `complete: true` always comes with its `destructionAnchor`. With `complete: false`, `reason` is `not-found`
  (nothing more to erase, which is not a failure) or `not-attested` (not durable yet), or is left out when the event
  gives neither.
- **Reading order.** A `position` covers every line above it in `changes.ndjson` and every line already in
  `erasures.ndjson`, so read `erasures.ndjson` to its end before acting on it. After a restart, lines may repeat but
  are never lost, and every line is safe to apply twice.
- **Liveness.** `share-states.json` is rewritten after every answer, so an `asOf` older than the endpoint's longest wait
  plus a round trip means the files say nothing about what has not changed. A map that is `complete` while `asOf` is
  still `null` (after a restart or takeover) is not live yet.
- **Rotation.** Past a few megabytes, a file moves to `.1` (replacing the previous one) and a `rotation` gap appears in
  `changes.ndjson`. If you resume by byte offset, compare the file's first line too: when it differs, or the fresh file
  is not there yet, finish the `.1` file first, then read the new one from its start. This applies to both files.
- **Lines are hints.** If a cell named by a `cell-written` line cannot be read, treat it as erased only when an erasure
  line names it.

**Through the tools.** `saihm_recall` with `cellId` alone reads one of your cells. With `listOnly: true` it lists your
cells' versions (`cellId`, `seq`, `commitment`) a page at a time: pass `next` back as `after` until it is null, and
conclude nothing from a missing cell before the last page. Two versions are equal only when `seq` and `commitment` both
match. Recalled memories carry their `commitment`; a `saihm_remember` result carries `commitment` (also as the
deprecated `commitmentHash`) and, when the endpoint gives it, its commit time `at`.

**Editing through the tools.** Read the cell by its `cellId`, and pass the `seq` you read to `saihm_remember` as
`baseSeq`, with every edit. Left blank, the edit starts from the newest version the session read or saved: agents that
share a session count as one, and an answer over 12,000 bytes of JSON, of which an AI app may show its agent just a part,
counts as read only when it is a read by `cellId`. A program that starts a server for each call always passes `baseSeq`: the
`seq` it read, or the one the listing gives. Read just before you edit: a memory that another device erased since your
last read has no newer version. saihm.net refuses the edit of one erased since 0.18.0 came out; otherwise, and at another endpoint, it would save the memory again. After the list or a search, reading a memory
this device holds in its current version uses none of your allowance; before them, each read by `cellId` counts.

### Warm start (optional)

When the endpoint offers it, a program beside the client (SHM, for one) can keep an encrypted snapshot of its own
state and restore it in a new session or on another device, then catch up from the change feed instead of starting
over. `saihm_status` shows the offer as `features.warmStart`, with its limits: read them there. While this client
serves that offer, it adds `"token": "required"` to it. Without an offer, a warm-start call reaches none of the
endpoint's warm-start routes: it answers `warm_start_unavailable`, or an earlier refusal of its input or folder
(below). Everything else works as before.

Payloads pass through files in `<root>/tenants/<agentIdHash>/warm-start/`, the folder
beside the event files above, private to your user (0700; make it if it is not there).
Each call names its file by a `token` you choose at random for that call: 16 to 32
characters from `a-z` and `0-9`. Two processes of one identity therefore never read each
other's payload.

| Call | What it does | Result |
|---|---|---|
| `saihm_remember` with `warmStart: "put"`, `coversThrough` and `token` | Encrypts `put-<token>.bin` here, stores it as a snapshot covering that position of the change feed, and removes the file, whether or not the upload succeeds | `snapshotId`, `createdAt`, `bytes`, `coversThrough` |
| `saihm_recall` with `warmStart: "latest"` and `token` | Restores the newest snapshot into `latest-<token>.bin`: read it, then remove it | `snapshot`: those four fields, or `null` when there is none |
| `saihm_recall` with `warmStart: "list"` and `token` | Lists your snapshots, newest first | `snapshots` |
| `saihm_forget` with `warmStart: "delete"`, `snapshotId` and `token` | Destroys one snapshot, its key first | `deleted: true` |

- **One mode per call.** `warmStart` takes only the fields shown. Any other field, or a missing or malformed
  `token`, is refused (`invalid_input`, or the tool's input check) before any file is touched.
- **The files.** Write `put-<token>.bin` as a temporary file in the folder, then rename it. A payload file must be a
  regular file of your user's alone (0600) with one name and no link; anything else is refused with
  `warm_start_file_unsafe`. Every warm-start call first removes the files in the folder older than five minutes,
  temporary files included, so a crash never leaves a payload behind for long. A put takes its own `put-<token>.bin`
  whatever its age. Keep nothing else there.
- **`coversThrough`** is the `cursor` of a `position` marker in `changes.ndjson` (written with `SAIHM_EVENTS=1`) whose lines you have applied, or of a
  `gap` marker once you have reconciled after it. A put whose position precedes an erasure that reached you answers
  `snapshot_superseded`: apply what follows, then take a new snapshot.
- **Restoring is all or nothing.** Every part is checked against its digest and opened before the payload file is
  written. Any failure writes nothing and answers an error: start cold, as with no snapshot.
- **Encryption.** Each snapshot has its own key, wrapped under your key-encryption key. Each part is sealed on its own
  and bound to your identity, the position, the snapshot and its place in it, so a part that is moved, dropped or
  taken from another snapshot fails the restore. The endpoint stores ciphertext it cannot read.
- **Errors** name `invalid_input`, `warm_start_unavailable`, `warm_start_file_missing`, `warm_start_file_unsafe`,
  `snapshot_too_large`, `snapshot_superseded`, `snapshot_not_found`, `tier_required` and the endpoint's other codes,
  as `error` on the result (below).

From a program that holds the payload in memory, call `saihm.warmStartOffer()` and pass the offer to
`saihm.warmStartPut(offer, payload, coversThrough)`, `saihm.warmStartLatest(offer)`, `saihm.warmStartList(offer)` or
`saihm.warmStartDelete(offer, snapshotId)`; no file is involved.

### What the tools return

`saihm_remember`, `saihm_recall`, `saihm_status` and `saihm_forget` also return structured content, for programs that
read fields rather than text. No field is required, so a failed call, which carries only `error`, still matches its
schema. A field is absent, or null where it is always present, when the endpoint did not give it.

| Field | Returned by | Meaning |
|---|---|---|
| `error` | any failed call of the eight protocol tools | `{code, status, message}`: the code as in the text's `SAIHM error [code]`; status `0`, which the text leaves out, when the endpoint could not be reached, or for a code of this client's own such as `still_loading`, or `erase_kept` for a memory that was kept; the message is the text itself; `{code: "no_identity", status: 0}` where there is no SAIHM identity yet; `{code: "unknown", status: 0}` for a failure here that has no code of its own |
| `saving` | all four | What your agent is told about saving, as `SAIHM_AUTO_SAVE` says: once, in the first answer after a start with no SAIHM identity, when the instructions could not say it yet. Also, with that setting at `1` or `ask`, from four fifths of your plan's saves on, one time in each session in which your agent saves: how many are used. Absent otherwise |
| `timing` | all four | `serverMs` (the endpoint's time), `totalMs` (this client's time, from request to last byte) and `admission` (`reserved` or `shared`); present when the endpoint sends timing |
| `features` | `saihm_status` | What this identity may use, passed on unread (check each shape yourself); `null` when the endpoint gives none. `features.warmStart.token` is this client's own: `"required"` while it serves that offer |
| `plan` | `saihm_status` | The plan this client signs in on: `tier`, `from` (`settings`, `identity`, `server` or `default`, the words the text's `plan-from=` uses) and `note` (null, or a sentence when a plan lapsed, a switch did not complete, or the settings name a plan or payment method the key does not have); null with a static `SAIHM_AUTH_HEADER` |
| `maxMemoryBytes` | `saihm_status` | The longest text one memory holds, in bytes of UTF-8: one for each character of plain English, more for others. A longer text is refused before anything is sent; `null` with another endpoint, whose limit is its own |
| `clientVersion` | `saihm_status` | The version of this package that answers |
| `allowance` | `saihm_status` | How much of the plan's allowance is used, as the service last said it in this session: `saves`, `reads` and `shares`, each with `used`, `limit` (null for none, or when the service has only said that it is used up) and `usedUp`; null for a kind it has said nothing of yet. It says so with a save, a read or a share, and by refusing one |
| `otherKey` | `saihm_status` | A SAIHM key in `SAIHM_HOME` or `~/.saihm` other than the one in use, whose memories are not shown: its `agentIdHash`, and the `folder` it is in; `null` when there is none |
| `eraseQuestion`, `erasesUnanswered` | `saihm_status` | Whether SAIHM asks before it erases in this session: `SAIHM_ERASE_CONFIRM` is on, and the app can show a question (where it cannot, the text says so); and how many memories this session kept because nobody answered |
| `autoSave` | `saihm_status` | What `SAIHM_AUTO_SAVE` is set to, by the app's own settings or by your join: `on`, `ask` or `off`, or `unrecognized` for another value, which counts as `0`; absent where it is not set |
| `snapshotId`, `createdAt`, `bytes`, `coversThrough` | `saihm_remember` with `warmStart: "put"` | The snapshot stored (see *Warm start*) |
| `snapshot`, `snapshots` | `saihm_recall` with `warmStart` | The snapshot restored, or `null`; the snapshots listed |
| `deleted` | `saihm_forget` with `warmStart: "delete"` | `true` once the snapshot is destroyed |
| `servedBy`, `asOf` | `saihm_recall` | Where the answer was served (`origin` or a region id) and the origin time it reflects |
| `mode`, `firstLines`, `total`, `notLoaded`, `next`, `note` | `saihm_recall` with nothing set, or a search that reads nothing and finds nothing loaded here | `first-lines`; one page of your memories, each with `cellId`, `seq` and `firstLine` (ending in `…` when the memory has more text), or `copy` in place of a line: `none`, or `older` when the copy holds an older version (with `profile: true` when that version starts with `SAIHM-PROFILE`); how many memories you have; how many of them have no line; the `after` for the next page, or null on the last; what to do next, in plain words. This answer has no `count` and no `memories`. Its first page has every share made to you in `shared`, or `note` says how to list them. An endpoint that offers no version listing answers with every memory instead, and `note` says so |
| `complete`, `missing`, `reason` | `saihm_recall` with `query` or `loadAll` | Whether every memory was looked at; if not, how many were not, and why: `loading`, `allowance`, `unreadable`, `failed`, `not-loaded`, or `refused` where SAIHM could not open them. `note` says it in words, with what to do next |
| `needNewer` | `saihm_recall` with nothing set, `query`, `loadAll` or `listOnly` | How many more memories you have that only a newer version of SAIHM can read, when the service says so. No other number counts them |
| `searched`, `words` | `saihm_recall` with `query` | How many memories the query was matched against; and, when every one was looked at and none holds all of several words, each `word`, the first 16 at most, with how many `memories` hold it. A search can also carry `firstLines` and `note`: they point to a `SAIHM-PROFILE` that it loaded and the list could not show |
| `count`, `memories` | `saihm_recall` | The memories read, each with `cellId`, `seq`, `plaintext` and `commitment`. A shared read's row also carries `grant` (when the endpoint sends it), `sharer` (the agent ID the read was pinned to) and `owner: "another-agent"`; your own memories carry neither `sharer` nor `owner` |
| `shared`, `sharedTruncated`, `sharedKept`, `sharedTotal` | a `saihm_recall` that lists memories | Pointers to memories shared with you (the endpoint's unverified claims, without content), beside a search or `loadAll` the 16 newest where the endpoint states their order; whether the list was cut; which end was kept, `newest` or `oldest`; beside a cut list, how many there are, when that is known |
| `shared`, `next`, `sharedSkipped`, `total` | `saihm_recall` with `sharesOnly` | One page of those pointers; the `after` for the next page, or null on the last; how many were left out for a field too long to carry; the endpoint's count (see *Following shares*) |
| `found` | `saihm_recall` with `cellId` alone | `true` when the cell was read; `false` when no cell has that id (never written, or erased), which is not an error; absent on other recalls |
| `localCopyWarning` | `saihm_recall` | Once, when the copy on this device could not be saved, or may still hold an erased memory: which file, what that costs and what to do. The answer lacks nothing because of it, and no later search in that session reads any of it again |
| `outcome`, `complete`, `destructionAnchor`, `reason`, `sharesPurged`, `epoch`, `at`, `localCopyWarning`, `feedWarning`, `results` | `saihm_forget` | See *Forget* below |

`CAPABILITIES.md` lists the fields of each tool. The status text shows some under shorter names, such as `shards` for `activeShardCount`,
`sharing` for `activeSharingContracts`, `epoch` for `snapshotEpoch`, `period-end` for the `periodEnd` of `enterprise`,
`plan-note` for the `note` of `plan`, `longest-memory` for `maxMemoryBytes`, `client-version` for `clientVersion`,
`other-key` for `otherKey`, `erase-question` for `eraseQuestion`, `erases-unanswered` for `erasesUnanswered` and `auto-save` for `autoSave`.

Details:

- **Text-only failures.** A call the MCP library rejects before the tool runs (such as an argument of the wrong type)
  and a failure of `saihm_join` report in the text only.
- **Malformed values.** Timing the client cannot read is left out, and the text says `timing=(malformed)`. Unusable
  `features` arrive as `null`, with `features=(malformed)` in the text. An unusable `servedBy` reads `(malformed)`,
  never absent: absent means the endpoint does not say, and answers from the origin.
- **Timing.** When the endpoint sends only one of `serverMs` and `admission`, the other is null. A tool that calls the
  endpoint more than once reports its last call of its own kind: a `saihm_remember` that re-issues shares reports the
  write.
- **Recall.** On a version listing and on the list by first line, `asOf` is when the origin began the listing. An
  endpoint that answers a full recall with a plain list gives neither `servedBy` nor `asOf`. A shared read opens a pointer's memory and checks it.
- **Cut share lists.** A cut keeps one end of the list: once it leaves a pointer out, it keeps none after it. With
  `sharedKept: "newest"`, the kept pointers are the newest and everything left out comes after them. `sharedKept` is
  absent when the list was not cut, when no order was declared, and when a pointer the client could not carry was
  skipped before the cut. The text of a cut list names `sharesOnly`, which lists every pointer where it is offered.
- **Forget.** `complete` is true only when the answer carries the endpoint's record of the key's destruction,
  `destructionAnchor`: store it as sent, and compare it only for equality. With `complete: false`, `reason` says why
  when the endpoint names it: `not-found` (nothing more to erase, which is not a failed erasure) or `not-attested`
  (forget the id again later); the erasure line carries the same `reason`. `sharesPurged` and `epoch` match the text,
  and `at` is the endpoint's time of the erasure, or null. `complete: false` means the client cannot point at the
  destruction, not that none happened. The text opens with the outcome: ERASED for `complete: true`, NOT FOUND or NOT YET
  ERASED for the two reasons, and NOT CONFIRMED otherwise; it shows `destructionAnchor` too. `outcome` is the same words,
  with what to do next. `localCopyWarning` is there only when the copy on this device could not be cleaned, and names the
  file; `feedWarning` only when the line in the erasure feed could not be written.
- **Kept, and several at once.** A memory that was kept comes back as an error: `outcome` is
  `KEPT, nothing was erased.`, `complete` is false, and `error.code` says why: `erase_kept` (you did not confirm it, typed
  another word or unchecked it in the list), `erase_unanswered` (nobody answered, or an answer came before anybody could read the
  question), `erase_changed` (it was saved again while you were asked), `erase_not_tried` (the service could not be
  reached for the one before it) or `timeout` (no time was left to ask). For several memories, `results` has a row
  for each, with its `cellId` and these fields. `complete` beside it is true only when every one is erased, and the
  call is an error when one was kept or failed.

### Errors

Non-2xx responses throw `SaihmEndpointError` carrying `status` and a
typed `code` (e.g. `BLIND_BAD_EXPIRY`, `BLIND_STALE_SEQ`,
`governance_unavailable`). Branch on the code rather than the message.
Nothing is saved when an edit is refused with `BLIND_STALE_SEQ`
(409, from the client or the endpoint; see **Editing a cell**), or when a text is longer
than `maxMemoryBytes` (413 `memory_too_large`, before any request).
`CAPABILITIES.md` lists each code this client raises, with what to do next.

## SHM and this client

With this server, [SHM](./README.md#shm--super-human-memory) works through your MCP
client: it runs the SAIHM tools and reads each result's structured content (see [What the tools return](#what-the-tools-return)).

- Before a session opens, SHM asks for your account status with `saihm_status`.
- It recalls by query with `saihm_recall`, reads the memories shared with you from the
  `shared` pointers, and writes the knowledge it derives back to SAIHM with
  `saihm_remember`.
- It checks what it holds against the version listing (`saihm_recall` with
  `listOnly: true`), and reads a list of shared pointers cut at the oldest end
  (`sharedKept: "newest"`) as incomplete rather than refusing it.
- It follows the files this client writes: the erasure feed (`erasures.ndjson`) and, with
  `SAIHM_EVENTS=1`, the change feed (`changes.ndjson`) and the share states
  (`share-states.json`).
- When the endpoint offers warm start and this client states `token` in the offer, SHM restores
  its state at the start of a session (`saihm_recall` with `warmStart: "latest"`) and stores
  a new snapshot whenever its deployment calls for one (see [Warm start](#warm-start-optional)).
- Use this client at 0.13.0 or later with SHM: the version listing and `sharedKept` are
  new in 0.13.0.
