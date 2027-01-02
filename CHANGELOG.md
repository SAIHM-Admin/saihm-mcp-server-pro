# Changelog

All notable changes to `@saihm/mcp-server-pro` are documented here. This project adheres to [Semantic Versioning](https://semver.org/).

## [0.19.1] — 2027-01-02

`start` knows the ChatGPT desktop app. Everything else is as in 0.19.0.

### Added
- **The ChatGPT desktop app.** It shares its settings with Codex CLI, so SAIHM works there, too.
  `start` now calls it by its name, and gives you one line that adds SAIHM to it, where there were
  lines to paste into its settings file.

### Fixed
- **A Ctrl-C in `start`, run by `npx`.** One press arrived twice, and the second could end the
  command before it said what is done and that the same command goes on from there.

## [0.19.0] — 2027-01-02

One command now does the whole start: you sign in once, SAIHM goes into your AI apps, and your
first memory is saved and read back. Everything else works as in 0.18.0. No tool added or removed.

If you have SAIHM already, there is nothing to do: the README's
[How to update](./README.md#how-to-update) says how new versions arrive.

### Added
- **The whole start in one command.** `npx -y --engine-strict @saihm/mcp-server-pro@latest start`,
  in your own terminal, makes your key, signs you in, adds SAIHM to the AI apps it finds on your
  computer after your yes, and saves a first memory and reads it back. Stopped halfway, it goes on
  from there when you run it again, with the same key
  ([more](./REFERENCE.md#the-one-command-start)).
- **Google and Microsoft in the terminal, too.** `start` opens saihm.net in your browser for the
  sign-in, and the page hands it back to the command on your computer. Your key stays there.
  GitHub works as before, from any device.
- **Your key from before, and a second computer.** `start` asks whether to use a key that an AI app
  of yours names, or that lies in your Downloads folder, and puts it in its place. So one memory
  reaches a second computer by one file and one command. No key is ever written over
  ([more](./REFERENCE.md#the-one-command-start)).
- **For programs: `claimFreeEntitlement`.** A program that uses this package as a library can start
  the free memory with a Google or Microsoft account
  ([all methods](./CAPABILITIES.md#build-with-the-library)).

### Changed
- **The README begins with `start`.** `free-join`, `add-client` and the start in the browser stay,
  and do what they did.

## [0.18.0] — 2026-12-28

Thousands of memories now load on a new device, step by step. One command saves all your
memories to a file of your own. And SAIHM's answers say more: how to go on when a search
finds nothing, how much of your allowance is used, and which version runs. No tool added or
removed.

It arrives by itself when your AI client restarts: the README's
[How to update](./README.md#how-to-update) says more. Versions before 0.18.0 work beside it
today, with the same key.

### Added
- **All your memories in a file of your own.**
  `npx -y @saihm/mcp-server-pro export-memories FILE` saves every memory of your key to one
  new file, as plain text for you and for other programs. It asks before it reads any from
  your plan's allowance, and never writes over a file.
- **SAIHM can ask you before it erases.** With `SAIHM_ERASE_CONFIRM` at `1`, SAIHM shows you
  which memory is meant and erases it when you type ERASE, where your AI app can show a
  question. The README's setup blocks and new entries of `add-client` have it at `1`, and a new
  join sets it, too. The setup you have stays as it is: add the setting to be asked there too, and set it to `0`
  not to be asked.
- **Your agent can save as you go.** With `SAIHM_AUTO_SAVE` at `1`, SAIHM tells your agent to
  save what you decide or correct, and facts and notes for later, to say so in one line each
  time, and never to save a secret. With `ask`, it is told to offer that first. The README's setup
  blocks and new entries of `add-client` have it at `1`, and a new join sets it, too. The setup
  you have stays as it is: from 0.17.0 or earlier, nothing changes until you add the setting. Each
  save counts toward your plan's allowance, and once four fifths of its saves are used, your agent
  is told so, one time in each session in which it saves
  ([more](./README.md#what-your-agent-saves-by-itself)).
- **What a join sets.** A join that creates your key writes `join-settings.json` beside it, with these
  two settings for every app on that computer that uses the key and does not set them itself
  ([more](./REFERENCE.md#joining-in-detail)). SAIHM writes it once and never changes it.
- **Up to 20 memories in one erase.** `saihm_forget` takes several (`ids`), with one question
  for all of them, and says what became of each.
- **GitHub Copilot and Cline in one command.** `add-client` also takes `copilot` and
  `cline`. `add-client vscode` now writes GitHub Copilot's file, which VS Code reads, and
  says when VS Code's own `mcp.json` has an entry left to remove.
- **The status says more.** *"Show my SAIHM status"* names the version that runs
  (`client-version=`), how much of your plan's allowance is used, as the service last said it
  in that session, and a SAIHM key in `~/.saihm` or your `SAIHM_HOME` other than the one in
  use, whose memories are not shown (`other-key=`). An empty list names that key too.
- **A file name for each identity record.** Given a folder, `identity-record` names the file
  after the agent ID.

### Changed
- **Adding SAIHM starts with one short question** on macOS and Windows: whether you already
  have a SAIHM identity. Your assistant keeps the other cases for itself. On Linux it still
  asks about the home directory, too.
- **Any number of memories on a new device.** A search reads what the device lacks step by
  step and keeps each step, so what was read is not read again. Within about 40 seconds it
  answers from the memories that are there, says how many it did not look at and why, and
  goes on loading them, so the next search finds more. Before, all of them had to fit into
  one answer.
- **A search spares your allowance.** At saihm.net, a search that would use more than a
  third of the reads your plan has left, or read several hundred memories on the free plan,
  says so instead, with what to do. What a search looked at can then be read by its id without
  using your allowance, as long as it has not changed.
- **Finding by one distinctive word.** SAIHM's instructions now ask your agent to look here
  before it asks you, with one distinctive word, then another. When no memory holds all the
  words of a search, the answer says how many hold each one. An accented letter matches
  whether it was typed as one character or as two (`cafe` still does not find `café`).
- **Shorter instructions once you have joined.** Where there is a SAIHM identity, what SAIHM
  tells your agent at the start no longer explains how to join. A tool that finds no memory
  still says how.
- **Signed for one address.** Each sign-in and each erase is now signed with your agent's own
  key for the address it goes to, so neither can be used at another one. For an address whose
  service does not take such a sign-in yet, nothing is signed, and the error names it.
- **Erased stays erased.** When a memory is erased at saihm.net from now on, a save under its
  id is refused, from every device and version. So is one under an id that was erased before
  anything was saved there. Save the text as a new memory instead.
- **`add-client` keeps what is there.** An entry of SAIHM's keeps its settings, its key and a
  pinned version. New or there already, it takes the `SAIHM_*` settings you name in the
  terminal: that is how to change one. A key itself or a ready-made sign-in is never taken.
  An entry that would find no key is not written, and no backup is written over. A backup
  can hold a key: delete those you no longer need, but keep a key that is nowhere else.
- **Shared memories in fewer words.** A search names the 16 newest memories shared with you,
  and how many there are. `sharesOnly` lists them all, and its text now names every one.
- **The way on, in the message.** When the free allowance is used up, it gives the `upgrade`
  command for the same key. When `upgrade` creates no checkout because a payment failed or a
  renewal is not confirmed yet, it says that.
- **`SAIHM_RECALL_CACHE=0` deletes the copy kept earlier** in `SAIHM_HOME`, at the first
  search, list or save after a restart.
- **What an old copy holds is not read again.** SAIHM takes the memories of the unencrypted
  copy that a version before 0.16.0 kept into the encrypted one before it deletes it.
- Plan names are taken in any letter case, and with spaces or hyphens: `pro-fast` is
  `PRO_FAST`, and so is `"pro fast"`, in quotes in a terminal.
- `@noble/post-quantum` 0.6.1, which `@saihm/client-pro` already brings, is now a dependency
  of this package too.

### For programs that use SAIHM
- **Library searches.** `recall` and `recallWithShared` throw when they could not look at
  every memory (`quota_hard_cap`, `memories_unreadable`, or what stopped the reading), where
  they used to leave one out or fail as a whole. To take what is there, call
  `recallWithShared` with `parts: true` and read `complete`. An aborted `signal` ends a search
  at once.
- **`saihm_recall`.** Read `complete`: a search can answer from a part of the memories. One
  that would read too much, with none of them loaded, answers with the list
  (`mode: "first-lines"`). `loadAll` can answer `still_loading`: call it again. An answer of
  more than 8 MB is refused with `answer_too_large`: search with more words, or read one
  memory by its `cellId`. Beside a search and `loadAll`, `shared` holds 16 pointers at most:
  where `sharedTruncated` is true, page through `sharesOnly`.
- **`saihm_forget`.** Where the question is on, an answer can be KEPT: it is an error, and that
  memory was not erased. With several, one that was kept makes the whole answer an error while
  others may be erased: read `results`. A blank `id` is refused.
- **Texts.** An error text names a status only where an answer came, so "(status 0)" is gone,
  and the status text no longer shows `bfsi`, `R` and `M`. The structured fields stay.
- **A service of your own, or a test server.** It has to take the new sign-in. Until it does,
  name its address in `SAIHM_OLD_SIGN_IN_ADDRESS` (in the library, `oldSignInAddress`).

### Fixed
- **Many calls at once through a proxy** share SAIHM's few connections from the first call
  on. Before, each could open one of its own.
- **A call that meets a connection just closed** is made once more, when nothing of it had
  been sent.
- **A memory that does not open** no longer ends a search: the answer comes from the others
  and names it.
- **`add-client` writes where the AI app looks**: in `CLAUDE_CONFIG_DIR` or
  `GEMINI_CLI_HOME`, or in the `.config.json` of an older Claude Code. It waits for a
  settings file that another program is writing, and keeps its owner and group.
- **A list that comes back short** is asked for a second time before a memory it lacks is
  taken for erased.
- **A copy that another account left in the folder**, or a file that
  `SAIHM_SEQ_STATE_PATH` names and that cannot be written, no longer stops a search. When
  the disk is full, saving the copy of your memories leaves no part of a file behind.
- **On Windows, a virus scanner or a second session** that has one of SAIHM's files open for a
  moment no longer keeps SAIHM from saving it.

### Capabilities changed since 0.17.0
- Command: `export-memories`. `add-client` takes `copilot` and `cline`, and `identity-record`
  takes a folder.
- `saihm_recall` returns `complete`, `missing`, `reason`, `needNewer`, `words` and
  `sharedTotal`.
- `saihm_forget` takes `ids`, and `cellId` as another name for `id`. It returns `results`.
- `saihm_status` returns `clientVersion`, `allowance`, `otherKey`, `eraseQuestion`,
  `erasesUnanswered` and `autoSave`. `saihm_remember`, `saihm_recall`, `saihm_forget` and
  `saihm_status` can return `saving`.
- Settings: `SAIHM_ERASE_CONFIRM`, `SAIHM_AUTO_SAVE` and `SAIHM_OLD_SIGN_IN_ADDRESS`.
  `add-client` also reads the apps' own `CLAUDE_CONFIG_DIR`, `GEMINI_CLI_HOME`, `COPILOT_HOME`,
  `CLINE_MCP_SETTINGS_PATH`, `CLINE_DATA_DIR` and `CLINE_DIR`.
- Files: `signin.<id>.json` holds the kept sign-in, and `session.<id>.json` that of older
  versions.
- Error codes: `still_loading`, `memories_unreadable`, `answer_too_large`, `erase_kept`,
  `erase_unanswered`, `erase_changed`, `erase_not_tried`, `sign_in_not_offered`,
  `address_not_known` and `older_sign_in`.
- Library: `recallWithShared` takes `parts`, `readAll` and `withinMs`, and returns `complete`,
  `missing`, `reason`, `tooMany`, `moreReads`, `failure`, `refused`, `notRead`, `needNewer`,
  `words`, `announcementsOrder` and `announcementsTotal` (the new types `Unsearched` and
  `TooManyReads`). `firstLines` returns `readsLeft` and `needNewer`, `listVersions` returns
  `needNewer`, and `forget` takes `version`. The client has `stopLoading`, `allowance`,
  `lookAt`, `sharedWith` and `signsErases`, and takes the option `oldSignInAddress`. A
  recalled memory can carry `savedAt`, and a listed version `n`.

### Documented
- On Windows, keep `SAIHM_HOME` inside your own user folder: in a folder outside it, every user
  of the computer can read the key. `identity-record --create` and `export-identity` say so
  there now.
- The README has *How to update* and *All your memories in a file of your own*.

## [0.17.0] — 2026-12-23

A recall with no input is now a free list of your memories.
An edit names the version it starts from, so it never replaces a newer one, an erase answer opens
with what happened, and a plan that ended is renewed with one command. No tool added or removed.

After an update from a version before 0.16.0, the first search reads every memory again, from your
allowance: SAIHM deletes the unencrypted copy that version kept. If you set `SAIHM_RECALL_CACHE=0`
only for encryption, you can take it out of each app that runs 0.16.0 or later: its copy is
encrypted.

### Changed
- **A recall with no input is a free list.** `saihm_recall` with nothing set now lists your
  memories, a page at a time (`mode: "first-lines"`). It reads none of them and uses none of
  your plan's allowance; before, it loaded them all. Your agent then reads the
  ones it needs by `cellId`, or searches. The list has no `memories`: a program that calls
  the tool with no input and reads `memories` now passes `loadAll: true`. An empty
  query, or one of only double quotes, counts as no input. The library's
  `recall` still loads everything.
- **With no copy on the device, searches read each memory once a session.** Where SAIHM keeps no
  recall copy there, as in a hosted session or with `SAIHM_RECALL_CACHE=0`, it now holds one
  in its own memory, encrypted, until the session ends: up to about 48 MB of text. Before,
  every search read every memory again.
- **Searches in several sessions on one device share what each has read.** Where SAIHM keeps
  its recall copy on the device, searches made at the same time now read each memory once
  between them; before, each read all of them, and each reading counted. A search that a
  save overtakes no longer starts over, so nothing in it is counted twice.
- **A search answers even when its copy cannot be saved.** Such a search
  read your memories, counted them and then failed. Now a recall answers in full,
  and the first one says which file could not be saved, what that costs and what to do.
  Programs find it in `localCopyWarning`.
- **An edit starts from the current version.** Read a memory by its `cellId`, then pass the `seq`
  you read to `saihm_remember` as `baseSeq`, with every edit. If a newer version has been saved
  since, the answer is `BLIND_STALE_SEQ` and nothing is saved; before, an edit could replace a newer
  version you had not seen, as one from an older client with the same key still can. With `baseSeq`
  left blank, an edit starts from the newest version this session read or saved, and is refused if
  the session has done neither: agents that share a session count as one, and an answer over 12,000
  bytes, of which an AI app may show its agent just a part, counts as read only when it is a read by
  `cellId`. The library's `remember` follows the same rule, and there an answer of any length
  counts.
- **An erase answer opens with what happened.** The text of `saihm_forget` opens with
  ERASED, NOT FOUND, NOT YET ERASED or NOT CONFIRMED, where it always said FORGOTTEN, and it
  shows `destructionAnchor`. The structured result has the same words as `outcome`, for an
  agent that sees only that. `complete` and `reason` are unchanged: a program that looks for
  FORGOTTEN in the text should read `complete`.
- **A memory that is too long is refused before it is sent.** At saihm.net, the
  answer is `memory_too_large`, with the text's size and the limit: split the memory, and
  save each part. Before, such a save failed with no reason given. *"Show my SAIHM status"*
  gives the limit there (`longest-memory=`).
- **When SAIHM finds that a plan ended, it says how to renew it.** The message gives an
  `upgrade` command, which prints a checkout link for the same key and now also works when your settings name the paid
  plan. The command carries the start of that key's agent ID: where the key is another one,
  it creates no checkout and says so. Before the link, it asks whether the old plan renews by
  itself or a card payment failed, since that plan may still be charged. Later sessions on
  that device say it too, until SAIHM finds a plan. A company Enterprise plan is renewed by
  its owner.
- **A plan paid in stablecoin: email ops@saihm.net to connect it.** SAIHM cannot sign in on
  such a plan from here, so its messages and these documents no longer advise `SAIHM_TIER`
  and `SAIHM_PAYMENT_METHOD` for it.
- **A failed call explains itself in every client.** Its structured `error` now has a `message`,
  the text of the answer. Codex CLI gives its agent only the structured part, so there an agent
  saw a code and nothing on what to do next.
- **No identity yet has a code of its own.** On a machine with no SAIHM identity, the
  structured error is `no_identity`. A program that looks for `unknown` there should look for
  `no_identity`.
- A free join that fails says what to do when you already have a free memory: bring that
  one here, or give this machine's own key a paid plan for a second, separate memory.
- When the copy on this device could not be cleaned after an erase, the warning names the
  file to delete, and programs find it in `localCopyWarning`.
- **"Add SAIHM" in the join's own messages.** While a free join gets ready, SAIHM now asks
  you to say *"Add SAIHM"* again, the phrase the rest of SAIHM uses. *"Join SAIHM"* still
  works.
- **A stricter check at sign-in.** SAIHM signs in, and asks for a checkout link, only when
  the service's answer has exactly the expected form.
- **The skills are now SAIHM Workforce.** The README and the `saihm_configure` prompt name
  the new repository, `SAIHM-Admin/saihm-workforce`. It replaces `SAIHM-Admin/saihm-skills`,
  which the prompt of 0.14.4 to 0.16.0 still names: use the new command there too,
  `npx skills add SAIHM-Admin/saihm-workforce --skill saihm-configure -g`.

### Fixed
- **Calls through a proxy on the newest Node.js.** Where the network sends traffic through a
  proxy (`HTTPS_PROXY`), Node.js 24.24.0, 26.15.0 and 26.15.1 could end a call or a sign-in
  before it was sent, with `ECONNRESET` or *could not be reached through the proxy*. SAIHM
  now avoids this.
- **A plan that was not paid through Stripe.** When a key already has a plan, `upgrade` and
  `join` name ops@saihm.net beside Stripe's billing page: a plan paid another way is changed or
  canceled by email.
- **No second line for an erasure reported early.** With `SAIHM_EVENTS=1` and one session
  open, an erasure left two lines in `erasures.ndjson` when the service reported it before it
  answered the erase. It now leaves one, the service's report (`source: "server-event"`).
- **A line cut short no longer spoils the next erasure.** When a power cut left the last line
  of `erasures.ndjson` unfinished, the next erasure was written right after it, and neither
  could be read. It now starts a line of its own.
- **No empty share map from a slow first answer.** When SAIHM's first answer about the
  event feed took longer than a quarter of a second, a process that never writes the
  share map (its erasure feed off, for one) could leave an empty `share-states.json`
  that nothing updated afterwards. The map is now written only once that answer has been
  read. It never replaced a live map and never claimed to be live.

### Capabilities changed since 0.16.0
- `saihm_recall` takes `loadAll`. It returns `mode`, `firstLines`, `notLoaded` and `note` with
  no input, `searched` with a query, and `localCopyWarning` when the copy on this device
  could not be saved, or may still hold an erased memory.
- `saihm_remember` takes `baseSeq`.
- `saihm_forget` returns `outcome`, `localCopyWarning` and `feedWarning`.
- `upgrade` takes an agent ID after the plan.
- `saihm_status` returns `maxMemoryBytes`.
- A failed call's `error` has `message`.
- Error codes: `memory_too_large`, `no_identity` and `plan_not_checked`.
- Library: `remember` takes `baseSeq`, `recallOne` and `recallWithShared` take `signal` (the
  new type `ReadOpts`), the client takes `recallsCountAsShown`, with the new method
  `countAsShown`, and has `maxMemoryBytes`.
- Library, for the list: the client has `firstLines` (the new types `FirstLinesPage`,
  `FirstLineRow` and `FirstLinesUnlisted`) and takes the option `sessionRecallCopy`, and
  `recallWithShared` can return `profiles`.
- Library: `recallWithShared`, `recallOne` and `firstLines` can return `localCacheResidual`,
  as `forget` does.
- The error code `recall_interrupted` is gone: a save during a search no longer makes the
  search fail.

### Documented
- **[CAPABILITIES.md](./CAPABILITIES.md) is new.** It lists what this version offers, by what
  you want to do: tools with their inputs and outputs, commands, settings, files, library
  methods and error codes.
- `saihm_share` and REFERENCE say that a recipient can only read, whatever `scope` is given.
- REFERENCE lists `SAIHM_UPGRADE_TIER` and `SAIHM_DISCOVERY_SOURCE` with the other settings.
- The README says that SHM works on every plan and needs Node.js 24.13.1 or later.
- REFERENCE says which key a command run in a terminal acts on, and how to give it the one your
  AI client uses.
- The README says what to do before you cancel a plan.
- The README's entry for GitHub Copilot in VS Code goes into the file VS Code now names for
  Copilot, `~/.copilot/mcp-config.json`.
- The previous address, `saihm.coti.global`, serves SAIHM until March 31, 2027: where your
  settings name it, change it to `saihm.net`.
- **`oldRecallCopy` in the status result (since 0.16.0).** The structured result of
  *"Show my SAIHM status"* carries `oldRecallCopy` on every plan: `null` when there was no
  old copy, or what became of it, such as `removed` or `not-resealed`, alongside the
  `enterprise` field. The text status prints `old-recall-copy=` only when there was an old
  copy.

## [0.16.0] — 2026-12-06

### Added
- **Recall finds every word.** A recall query of several words finds the memories that
  hold all of them, in any order and in any case; put a phrase in double quotes to find
  that exact phrase. A query that matches nothing now says so, and how many memories it
  searched; *"No memories stored."* means there are none.
- **An agent's key for a company Enterprise plan.**
  `npx -y @saihm/mcp-server-pro identity-record --create [FILE]` creates the agent's key
  on its computer with no browser sign-in, marks it for the plan and writes its identity
  record. The plan owner adds the record's agent ID to a slot. Where a SAIHM key is
  already set up, it creates nothing and says so.
- **A key waiting for its slot is not joined.** On a key that `identity-record --create`
  made, with `SAIHM_TIER` unset or `FREE` and no plan found on the key yet, *"Add SAIHM"*
  and `free-join` start no free activation. They say the key is waiting for the plan owner
  to add it to a slot, and which file to delete to use it as a personal identity instead.
- **Status shows a company Enterprise plan.** On a slot in a company Enterprise plan,
  *"Show my SAIHM status"* has an `Enterprise plan` line, with the plan's period end
  (`period-end=`) when the service gives one, and `saihm_status` returns an `enterprise`
  field (`periodEnd`). Neither appears on any other plan.
- **Plan refusals say who changes the plan.** When `upgrade` or a paid `join` finds a plan
  already on the key, its refusal names where to change it: the billing portal's sign-in
  page for a plan bought with the key (or ops@saihm.net when the page is not available),
  and the plan owner for a company Enterprise plan, who adds or removes an agent's key.
  The key that manages a company Enterprise plan is told it cannot buy one.
- **`add-client` adds SAIHM to another AI client on this computer.**
  `npx -y @saihm/mcp-server-pro add-client CLIENT` writes the SAIHM entry, with the
  settings of the identity you already use, for Claude Code, Claude Desktop, Cursor,
  Codex CLI, Gemini CLI, Antigravity CLI or VS Code. The new client uses the same key and
  memory, with no second join. A copy of the settings file as it was is kept beside it,
  and no key is ever written to it. For Codex CLI it creates `config.toml` when there is
  none; when there is one, it leaves it as it is and prints the table to paste at the end
  of that file, after `codex mcp remove saihm` removes any earlier entry.

### Changed
- **Your recall copy is encrypted on your device.** The copy that lets a recall fetch
  only what changed is encrypted with a key derived from your identity's key, and its
  memories are opened only in SAIHM's memory. It has a new name,
  `recall.<first 16 characters of your agent ID>.sealed.json`. Each time SAIHM starts it
  removes the unencrypted copy earlier versions kept, whatever your copy setting, and
  *"Show my SAIHM status"* says so (`old-recall-copy=`). A copy at your own
  `SAIHM_RECALL_CACHE_PATH` is encrypted when SAIHM loads it. While a client older than
  0.16.0 still uses the same key, it writes its copy unencrypted again until it is
  updated or keeps `SAIHM_RECALL_CACHE=0`.
- **`upgrade` is for PRO and PRO_FAST.** A company Enterprise plan is not bought with
  `upgrade`: its plan owner adds your agent ID to a slot, and `upgrade ENTERPRISE` says
  so before it sends anything. An Enterprise plan on your key is still found and followed.
- **`join` on the free plan names your options.** With no paid plan set, `join` answers
  at once with the command for each route: `free-join` for the free plan, `upgrade PRO`
  to pay by card, `SAIHM_TIER` with `SAIHM_PAYMENT_METHOD=stablecoin` for stablecoin, and
  the plan owner for a company Enterprise plan.
- **Sign-ins are renewed on time, whatever your clock says.** A computer whose clock is
  off by up to an hour either way signs in about once an hour and never keeps using an
  expired sign-in, and a plan's shorter sign-in is renewed before it expires.
- The npm author is SAIHM, Inc.
- Node.js 24.13.1 or later. Node.js 20 reached end of life on 2026-04-30, and 0.16.0 also moves past Node.js 22.
- The README, REFERENCE and llms-install give *"Add SAIHM"* as the phrase that starts a join;
  *"Join SAIHM"* still works. A new README section, *Connect an agent to a company
  Enterprise plan*, shows how to create the agent's key with `identity-record --create`,
  which agent ID to give the plan owner and what to put in the client's settings; REFERENCE
  and llms-install carry the same steps.
- To change or cancel a plan bought with your key, the README and REFERENCE point to the
  billing portal, whose sign-in page `upgrade` names when the key already has a plan. A
  company Enterprise plan is changed by its plan owner.

### Fixed
- **Two SAIHM processes creating this computer's key at the same moment keep one key.**
  Each could write a key, and the later one replaced the earlier while its process was
  still using it. Now the first key written is kept, and every process uses it.
- **A memory saved again under an erased id appears.** On a device that keeps a recall
  copy, a memory another device saved under the id of one erased here stayed out of
  recalls while this device's erasure record named the id. It now appears once a recall
  reads it, and the erased version itself never comes back. This closes the known
  limitation listed under 0.13.0.
- The README says to create Cline's `cline_mcp_settings.json`, and its folder, when the
  Cline CLI has none yet.
- REFERENCE and llms-install say that `saihm.coti.global`, the default endpoint of versions
  0.11.1 and earlier, serves SAIHM only until December 31, 2026.
- llms-install says not to set `SAIHM_TIER` to a plan paid by card, and the README says
  that a colleague's agent reads what you share on its own plan: free, paid or a slot in a
  company Enterprise plan.

### Security
- **Dependencies at fixed releases.** The lockfile moves the MCP library, the schema
  library and the packages they bring in to fixed releases, and `npm audit --omit=dev`
  reports none. `package.json` now asks for the schema library 4.6.6 or later, the first
  fixed release, and the MCP library 1.23.0 or later, the first that reads this package's
  tool schemas. The container image builds on Node.js 24.

## [0.15.0] — 2026-11-17

After you pay, there is nothing to change: SAIHM finds the plan on your key and every
client switches to it on its own. Gemini agents that convert tool schemas work with SAIHM
again. No tool added or removed.

### Added
- **Your plan, found for you.** When a free sign-in's answer says your key holds an active
  Stripe or Paystack plan, the client switches to that plan, signs in on it
  at once and saves it in `$SAIHM_HOME/plan.<first 16 characters of your agent ID>.json`
  (mode 600) for the next session. This applies wherever the plan would otherwise be FREE;
  a paid `SAIHM_TIER`, or an identity token that carries a paid plan, is always kept as set.
- **Plan changes followed.** A plan changed later (PRO to PRO_FAST, say, or the same plan
  moved to another payment provider) is followed the same way, and one that lapses moves
  the client back to the free plan, with a note in *"Show my SAIHM status"*; a key with no
  free plan stops with `plan_inactive` and says so, with how to renew. If a free join is
  then started on that key, the memory tools show its link and code while it waits for
  approval. A refused plan is not taken again on the same payment method for 50 minutes,
  or until the free sign-in's next refresh if that comes sooner, so a renewal that reaches
  SAIHM late is picked up at the next hourly sign-in, even on a computer whose clock runs
  fast. Finding a plan change costs at most two extra sign-ins (one on the free plan, one
  on the new plan), and nothing polls.
- **Settings that name another plan say so.** When a paid `SAIHM_TIER` is refused and the
  key holds a different plan, or the same plan on another payment method, the error and the
  status say which, and how to fix it. The settings are never overridden; the client
  checks this at most once an hour, and the note goes away once the plan the settings name
  signs in again.
- **The status shows your plan** and where it came from: `plan=` and `plan-from=`
  (`settings`, `identity`, `server` or `default`), the same words as `plan` in structured
  output.
- **"Add SAIHM"** starts the free activation, like *"Join SAIHM"*.
- **`upgrade` checks the key's plan first.** Before it asks for a checkout link, it makes
  one free sign-in. When the answer names a plan the key already holds (one paid through
  Stripe or Paystack), it stops with `already_subscribed`, names the plan and creates no
  checkout. If that sign-in fails, `upgrade` goes on as before; if it meets the sign-in
  limit, `upgrade` stops there and creates no checkout. If the service itself refuses a
  checkout because the key already has a plan, `upgrade` reports that the same way.

### Changed
- **`upgrade` no longer prints settings to add.** After you pay, every client that uses
  the key and runs 0.15.0 or later switches within the hour; to switch one on the device
  that ran `upgrade` now, restart it, then say *"Show my SAIHM status"*. On that device no
  free sign-in is kept for a day or until the plan is found, so a restarted session finds
  it at once; another device reuses the sign-in it kept until that expires. `upgrade`,
  `free-join` and `join` read the plan from your settings, whatever plan was saved.
- **An optional choice offers `default`, not a blank.** `warmStart` and `scope` advertised
  `""` as a choice from 0.14.1; Gemini refuses a tool declaration whose enum holds an empty
  value, so a Gemini agent with SAIHM configured failed every request. They now advertise
  `default`, and a blank is still read as absent.
- The hint after a refused free sign-in, and the note `export-identity` prints for a token
  with no tier, name `SAIHM_TIER` and `SAIHM_PAYMENT_METHOD` only for a plan paid in
  stablecoin, which the server does not report this way.
- Every tool description is 1,000 characters or fewer, so a host that limits their length
  takes each one whole.
- **Each memory reads as one memory.** In the text `saihm_recall` returns, every line of a
  memory after its first now starts with `  | ` under the memory's own row, and the tool's
  description says the mark is display only, so an agent copying a memory leaves it out.
  Text pasted into a memory can no longer look like a second memory, a profile or a shared
  pointer. The memory's text is kept, each line ending shown as a new line, and its
  structured copy is unchanged.

### Documentation
- README, REFERENCE and llms-install describe the plan found at sign-in, and the README
  says that `free-join` waits up to about 15 minutes for approval in a terminal with no
  browser, and that Ctrl+C stops it safely.
- The README, REFERENCE and llms-install name *"Add SAIHM"* beside *"Join SAIHM"*, and the
  README gives Microsoft Marketplace customers their start page,
  <https://saihm.net/microsoft>.
- The README's payment table names the website's card routes and the gasless signed
  authorization for stablecoin, and a sentence below it covers pay-as-you-go, which is
  charged per call.
- What the service can see, and what erasing covers, now match the
  [privacy notice](https://saihm.net/terms#privacy): your memories stay encrypted, the
  service can see the details it needs to store, find, share and bill for them, and copies
  outside the service stay where they are.
- The README and REFERENCE say how to change or cancel a plan: email ops@saihm.net with
  [billing] at the start of the subject. llms-install says that only a stablecoin plan
  needs `SAIHM_TIER` and `SAIHM_PAYMENT_METHOD`, and that with `SAIHM_SELF_JOIN=0` every
  plan sets `SAIHM_TIER`; REFERENCE adds the new plan messages and the `plan` field of
  `saihm_status`.
- The 0.14.4 entry below now says that the *Load SAIHM memory* prompt asks for its
  one-line notice whenever a profile applies, and older entries use American spelling.

## [0.14.4] — 2026-11-07

A new prompt, *Configure SAIHM memory*, sets how SAIHM memory works for you by goal
and saves the result as a profile your sessions can apply. The README adds Agent Skills
and the month each discount code is valid through. No tool added or removed.

### Added

- **The `saihm_configure` prompt.** *Configure SAIHM memory* has your agent offer a
  menu of goals (cheapest tokens, recall accuracy, team sharing, strict compliance,
  maximum rigor), save your choice as one memory whose first line starts with
  `SAIHM-PROFILE`, read it back, and print the line each session shows for it. The tool
  list is unchanged: nine tools by default, eight with `SAIHM_SELF_JOIN=0`. The
  REFERENCE lists both prompts.
- **Sessions can apply your profile.** The server's instructions now tell each session to
  apply a memory of yours that starts with `SAIHM-PROFILE` and names you or your project,
  and to say so in one line. A profile sets preferences only: sharing, erasing,
  installing, editing a settings or instruction file, skipping a confirmation and
  writing a profile still need your yes in the session.
- **Agent Skills.** A new README section links the SAIHM skills, installed with
  `npx skills add SAIHM-Admin/saihm-skills`. Their `saihm-configure` skill, like the
  new prompt, saves a profile your sessions can apply.

### Changed

- **The *Load SAIHM memory* prompt** has the agent run a second recall for `SAIHM-PROFILE`
  when it recalls by topic, so a profile saved for you or your project still applies. It
  asks for a one-line notice whenever a profile applies, and repeats that a profile sets
  preferences only.
- **Discount codes.** The README gives the month each code is valid through and says
  there are 100,000 of each.
- **American spelling.** The *Load SAIHM memory* prompt now asks the agent to summarize
  what it recalled, and an identity-token error, the README, the REFERENCE, the case study and
  `llms-install.md` use American spelling too.
- **The manual.** The README links both the manual's page and its PDF.
- **Troubleshooting.** The REFERENCE's row for a free join that may still be waiting
  for approval names the reason its message carries, `no_free_entitlement`.
- **The README's introduction** describes SAIHM as an enterprise-class memory protocol
  for AI agents that can prove what it remembers, shares and erases.
- **The case study** frames its scenario as an example rather than a quarter, with a
  shorter introduction.

## [0.14.3] — 2026-10-27

Sharing now works from any AI client: one command writes the identity record a colleague
needs, `saihm_share` reads it from that file, and a colleague reads what you share with
just your agent ID and the memory's cellId. Recall is faster for every key file,
wherever it is kept, and new sessions on a device reuse its sign-in. Fixes for erased
memories, waiting joins, the sign-in limit and long endpoint addresses. No tool added or
removed.

### Added

- **`identity-record`.** `npx -y @saihm/mcp-server-pro identity-record [FILE]` writes
  your public identity record, your agent ID and public keys, to a file or to stdout,
  for a colleague whose agent shares memories with you. It holds no secret and asks the
  endpoint nothing. The README's "Share with a colleague" shows how.
- **`saihm_share` reads the record file.** A new optional input, `recipientRecordFile`,
  takes the path of the file `identity-record` writes, best in full: a relative path is
  read from the server's working directory. SAIHM reads the record and the agent ID from
  it on your machine, so the agent no longer copies about 13 KB of keys into the call. A
  `recipientPinnedAgentIdHashHex` given too, checked with your colleague another way, must
  match the file's agent ID. Only a regular file of up to 64 KB holding exactly that record
  is read, its record is checked before anything is shared, and a refusal never shows what
  is in the file. An inline `recipientRecord` works as before.
- **Read a shared memory with the sharer's agent ID.** `saihm_recall` no longer needs the
  sharer's identity record: pass their agent ID as `sharerPinnedAgentIdHashHex` with the
  memory's `cellId`, and the agent no longer copies about 13 KB of keys into the call.
  SAIHM checks the key that comes with the memory against that agent ID before it uses it.
  A `sharerRecord` given too still works and must hold the same key (`sharer_key_mismatch`
  otherwise), and an agent ID that is not 64 lowercase hex is refused before any request.
  A recall's list of memories shared with you now asks for the sharer's agent ID as you
  received it from them, not as listed.
- **`CASE-STUDY.md`.** A worked case study of three agent roles doing a quarter of
  regulated work ships with the package, linked from the README's "Things to say".

### Changed

- **Faster recall with any key file (a new default).** An identity that starts from the
  key file `SAIHM_MASTER_SECRET_FILE` names, wherever that file is, now keeps the local
  recall copy, as the standard key file already did. A recall then fetches only what is
  new or has changed, so it is faster and uses fewer reads. The copy stays on your
  device, in `~/.saihm` (or `SAIHM_HOME`), readable only by your user account. To keep
  no copy, set `SAIHM_RECALL_CACHE` to `0` in every AI client and app that runs SAIHM
  with your key on this device, as before, and delete the copy already written: the
  README's "How it works" has the steps. An identity token or an inline secret keeps
  no copy unless you set one up, and neither does any identity where the
  home is temporary or kept for later jobs: in a hosted agent session, on the CI runners
  SAIHM recognizes (the REFERENCE lists them), and wherever `SAIHM_EPHEMERAL_HOME=1` is
  set, as it should be on any other runner. A copy or sign-in already written there
  stays until you delete it: the `recall.` and `session.` files in `~/.saihm` (or
  `SAIHM_HOME`).
- **One sign-in per device, not per session (a new default).** With the standard key
  file, the one a join creates in `~/.saihm` (or `SAIHM_HOME`), a session keeps its
  sign-in there, readable only by your
  user account, and a new session on the same device uses it until it expires instead of
  signing in again, so a team behind one office address signs in far less often. The kept
  sign-in holds no key and is used only for the same endpoint, identity, plan and payment
  method, and none is kept where the home is temporary or kept for later jobs, as for the
  recall copy. To keep it in memory only, set `SAIHM_SESSION_CACHE` to `0` in every AI
  client and app that runs SAIHM with your key on this device: SAIHM then deletes the
  sign-in kept earlier, the next time it loads your key.
- **A shared memory is labeled in the structured result too.** A shared read's row in
  `memories` now carries the sharer's agent ID as `sharer` and `owner: "another-agent"`,
  and the text names that agent ID beside its label, so the memory is marked as another
  agent's whichever part of the result an AI client passes to the model.
- **"Join SAIHM" asks first.** The first join call that would create a new key now
  answers with the question about an existing identity, even when the call says a new
  one is wanted, and only a call after it creates the key. A join that would refuse
  anyway says so before it asks.
- **The join's refusal on a CI runner.** Where the home is temporary or a CI runner's that
  later jobs can reach, the join's refusal now says both, sends a new user to join on
  their own computer (a CI job can take its own key file), and offers
  `SAIHM_EPHEMERAL_HOME=0` only for a home that is kept and that only you use. The join's
  question, its description and the docs say the same.
- **The upgrade command prints the two settings a paid plan needs,** `SAIHM_TIER` and
  `SAIHM_PAYMENT_METHOD`, as they go into a client's JSON `env` block and into a TOML
  configuration such as Codex's or Grok's, and how to check the plan once the client has
  restarted.
- **`free-join` says at once that it is starting.** A first run that downloads the
  package and then signs in showed nothing for a while, and could look hung.
- **README.** "Things to say" has new starters for a team, each naming SAIHM, and points
  to the SAIHM manual and the case study for more. Every "Join SAIHM" now comes after
  the install step. Cline has its own section, with its settings file and restart steps.
  New: a note on adding another AI client on the same computer, one table of the ways to
  pay and which of them keep your key, and that once the free tier is used up you can
  still list and erase your memories. The free start at saihm.net/free names its Google
  or Microsoft sign-in, and the SHM section says a correction saved once is there to be
  recalled every time after.

### Fixed

- **An erased memory saved again in a new session.** A session whose first call saved a
  new memory took an erasure of it, made in another session on this device after that
  save, for one made before the session started, so an edit of it was stored and the
  erased memory came back. The erasure feed's starting point is now taken when the
  session starts. A write the service refuses for an erased memory, with its stale-write
  refusal, says the memory was erased.
- **A free join waiting for approval.** Its refusal put the paid-plan settings first. It
  now says the join may still be waiting and how to finish it, then what a paid plan
  needs.
- **The sign-in limit.** Its message said "onboard failed" and gave the wait in seconds.
  It now says SAIHM could not sign in, and gives a wait of a minute or more in minutes.
- **A long `SAIHM_ENDPOINT_URL`.** A failed connection's advice, "Never disable
  certificate checks" included, was cut off after a long endpoint address. Now the
  address is what is shortened.
- **A memory listed with no version number.** With the copy on, it was read again at
  every recall, though the copy held that very version. It is now known from the copy.
- **A key folder that cannot be written.** With the standard key in a `~/.saihm` that
  could not be written, such as one mounted read-only, every recall failed. The local
  copy is now kept only where it can be written; elsewhere recall fetches every memory,
  as with the copy off.

## [0.14.2] — 2026-10-26

Enterprise owners get a section on allowing SAIHM in GitHub Copilot, the local recall
copy now picks up memories changed on your other devices, and the docs describe what
SAIHM stores, the local copy and the free tier more precisely. No tool added or removed.

### Added

- **GitHub Copilot for enterprises.** A new README section gives SAIHM's allowlist
  entries for lists with and without command entries, SAIHM's registry ID and a pointer
  to the local-copy setting each user controls, and links to GitHub's guide for the rest.

### Fixed

- **The local recall copy across devices.** A memory changed on another device now
  reaches this one at its next recall. Before each recall the client checks its copy
  against the versions SAIHM holds and fetches what changed. Reading, sharing or
  updating one memory also brings the copy up to date for that memory. If the service
  offers no such check, the client fetches every memory, and if the check fails, the
  recall reports the error; it never answers from the copy unchecked. Once a session has
  recalled, read or saved a memory, an edit to it is now refused if the memory has
  changed since, as it already was without the copy. Previously, the copy kept the old
  version, and a later edit on this device could replace the newer one.

### Changed

- **What SAIHM stores.** The README, REFERENCE and SECURITY.md now say that SAIHM keeps
  the ciphertext, the routing details each memory needs and each memory's key locked
  under yours. Several places said it held only ciphertext, and two said plaintext never
  left the client's process; they now say it is never sent to the endpoint.
- **The local recall copy.** It holds every memory saved or read on the device and,
  after the first recall, all of your memories. The README said "the memories you have
  already opened" and the REFERENCE "the memories this device has already opened". The
  docs now also say how to turn the copy off in every AI client and app on a device and
  delete a copy already written.
- **Clearer messages when an edit is refused.** If the memory has changed since this
  device last read or saved it, the message now says to recall it and make the edit
  again, with or without the copy. If it was erased, or its cellId was already used by
  an earlier memory, the message says so and asks your assistant to check with you
  before saving the text again as a new memory. Once a session has recalled or read, an
  edit of a memory this device knows was erased is refused there. Otherwise a refused
  edit reads the memory once to choose its message.
- **The free tier.** The README no longer says your assistant shows what's left and warns
  you as it runs low, which the server never did, and the README's starter prompts no
  longer ask for the remaining allowance.
- **Node.js 20.19 or later.** `engines` and the docs now ask for it, as the dependencies
  declare.
- **Security contact.** SECURITY.md now gives security@saihm.net for private reports and
  the trust page's aim of acknowledging them within 72 hours.

## [0.14.1] — 2026-10-13

Hosts that fill in every field of a tool, such as Cline with an OpenAI model,
can now save and recall memories, and a join finishes by itself once you approve
it. No tool added or removed.

### Fixed

- **Every optional choice can be left blank.** `warmStart` on `saihm_remember`,
  `saihm_recall` and `saihm_forget`, the warm-start `token`, `coversThrough` and
  `snapshotId`, and `scope` and `expiryEpoch` on `saihm_share` now offer `""` in
  their advertised schemas. A host that must send every field picks the blank,
  and the call does what it does with the field left out. Before, such a host
  had to send `warmStart: "put"`, and every remember was refused. Warm-start calls
  that name a mode work as before, and a strict host can make them too: a
  switch sent as `false` beside `warmStart` counts as left out.
- **`expiryEpoch` on `saihm_share` names its unit.** The expiry is a count of
  whole hours since the UNIX epoch, and the tool description now says so, with
  an example. A count in seconds would set an expiry far in the future.

### Changed

- **Stablecoin is paid on the website.** With `SAIHM_PAYMENT_METHOD=stablecoin`,
  `upgrade` and `join` say that stablecoin is paid on https://saihm.net/join, that
  paying there starts a new identity with its own key whose memories start empty,
  and that the card link they print is the way to keep this key and its memories.
- **The join finishes by itself.** After you approve the sign-in, the next memory
  call works; nobody has to say *"Join SAIHM"* a second time. A memory call made
  just after approving waits a few seconds for the join to see it.
- **Setup notes.** `npx -y @saihm/mcp-server-pro --version` downloads the
  package, prints its version and exits: the README now gives it as the
  first-start tip, in place of running the server in a terminal. New: a setup
  block for Antigravity CLI (Google), a note that the Gemini CLI no longer serves
  personal Google accounts, a link to the pricing page and one to the page where
  stablecoin is paid, and a Node.js check for a JSON settings file in
  `llms-install.md`, which says when the file is missing rather than calling it
  not valid. The note on vendor configurations says which ones are tested
  before each release and which are documented from the vendor's own docs.

## [0.14.0] — 2026-10-10

List every memory shared with you, page by page, where the endpoint offers it,
and keep a warm-start upload that fails from standing in the way of the next.
No protocol tool added or removed: `saihm_recall` gains one optional input,
`sharesOnly`, for the paged share listing.

### Added

- **The share listing, page by page.** Where `saihm_status` offers it
  (`features.sharesPaged`), `saihm_recall` with `sharesOnly: true` lists every
  memory shared with you, by sharer and then by cell, without reading any
  content, one page at a time: pass the answer's `next` as `after` until `next`
  is null. A page carries `shared`, `next`, `sharedSkipped` (pointers left out
  for a field longer than the client carries, counted rather than dropped) and
  `total`, each declared in the output schema, and never `sharedTruncated`, so
  no single page reads as the whole list. A page with anything the client cannot
  read is refused whole, never cut. Without the offer it answers
  `shares_paging_unsupported`. With `SAIHM_EVENTS=1`, the share map reconciles
  page by page where it is offered, and a reconciliation that does not read every
  page ends no share. In the library: `listSharesPage(after)` and
  `listAllShares()`.
- npm discovery keyword: `enterprise`.

### Changed

- **A warm-start upload that fails is cleared.** When a put fails for good after
  its upload has begun, the client asks the endpoint to drop that upload, so it
  no longer stands in the way of the next put while it waits to expire. A stored
  snapshot is never touched: the endpoint drops only an upload still open, and a
  commit whose answer went missing is looked up in the listing first. The error
  you see is the put's own.
- **A cut shared list names the paged listing.** When the default recall keeps
  only part of the list of memories shared with you, its banner adds one fixed
  sentence naming `saihm_recall` with `sharesOnly`.
- **A first-start tip for Cline.** The Cline instructions in the README,
  `REFERENCE.md` and `llms-install.md` add one step for when the tools don't
  appear the first time: run the package once in a terminal so it is downloaded,
  then restart Cline. The `"timeout": 60` setting stays.
- **A setup block for Grok Build (xAI).** The README, `REFERENCE.md` and
  `llms-install.md` give its entry for `~/.grok/config.toml`, with the start-up
  limit it needs, and say which existing `saihm` entries it also picks up.

### Security

- **The lockfile now resolves the MCP library to 1.32.1.** It held 1.29.0, which
  carried published advisories, as did six packages it brings in; those six move
  to fixed releases too, and `npm audit --omit=dev` now reports none. The lockfile
  governs builds from this repository, the container image among them. An install
  from npm does not read it: npm resolves the ranges in `package.json`, which are
  unchanged.

## [0.13.0] — 2026-10-05

Follow every change to your own cells from beside the client, let a program
beside it, such as SHM, pick up where it left off in a new session or on
another device, and see more of what the endpoint tells you about each answer.
No protocol tool added or removed: `saihm_recall` gains the read of one of
your own cells by id and the version listing, `saihm_remember`, `saihm_recall`
and `saihm_forget` gain warm-start modes, and `saihm_remember`, `saihm_recall`,
`saihm_status` and `saihm_forget` gain structured fields.

### Compatibility

Read this before upgrading if a program of yours reads the erasure feed, if a
config of yours sets a relative path, or if a program of yours relies on the
tools' published schemas or structured results.

- **`erasures.ndjson` now rotates.** With `SAIHM_EVENTS=1`, against an endpoint
  that offers events for your own cells (below), the one process that writes the
  change files moves `erasures.ndjson` to `erasures.ndjson.1` once it grows past a
  few megabytes (4 MiB), replacing the previous `.1`. No new setting turns this
  on: it starts when the endpoint offers those events. With `SAIHM_EVENTS=1`,
  only `SAIHM_ERASURE_FEED=0` avoids it, and that also stops the erasure feed. The
  `rotation` gap that records the move is written to `changes.ndjson` before
  `erasures.ndjson` moves. A reader that resumes by byte offset must follow the
  same rule for both files:
  - never resume on inode and offset alone: compare the file's first line with
    the one you read before, because a new file can take the old one's place;
  - when the first line differs, or while no fresh file exists yet, the file you
    were reading has moved to `.1`: drain that from where you were, then read
    the fresh file from its start.
  A reader that resumes by offset alone sees a smaller or new file, starts it at
  zero, and misses the lines appended to the old one since its last read; the
  record of the move is in `changes.ndjson`, which such a reader may not read, so
  what it derived from those erased cells would survive.
- **An erasure line can carry `reason`.** Beside `complete: false`, a line now
  says why when the endpoint does (see *Changed*). A program that refuses a line
  holding a field it does not know must accept this one: a refused line purges
  nothing.
- **`SAIHM_HOME` and `SAIHM_STATE_DIR` must be full paths.** A relative path, or
  one that begins with a space, now stops the server at start, and a join or
  `export-identity` refuses it, naming the variable, before anything is written.
  A JSON config does not expand `~`, so `~/.saihm` there is a relative path.
  Earlier versions used such a path under the working directory of the run, so
  a key made that way is still there: set the full path and move the key into
  it. The refusal says where to look.
- **`complete` on an erasure means attested.** `saihm_forget` and the library's
  `forget()` say `complete: true` only when the endpoint's answer carries its
  record of the key's destruction, `destructionAnchor`; an answer that states
  `complete` without that record reads `complete: false`, which means this client
  cannot point at the destruction, not that none happened. Before, the endpoint's
  own `complete` was passed on as sent. See *Known limitations* for an endpoint
  that sends no such record.
- **Every success field in the published output schemas is optional.** The schemas
  of `saihm_remember`, `saihm_recall` and `saihm_status`, and the new one of
  `saihm_forget`, require no field and declare `error` beside the rest, so a
  failed call, which carries `error` alone, matches its schema: a host whose MCP
  library checks every structured result against its schema, failed calls
  included, gets the error and not a schema mismatch. A successful call carries
  every field it carried before; only the schema no longer promises them, so a
  program that relied on it for presence should check the fields it needs.
- **A shared list that is cut keeps one end.** When more memories are shared with
  you than the client keeps, `shared` now holds a contiguous front of the
  endpoint's order: once one pointer is left out, no later one is kept. In the
  edge case where a later, smaller pointer still fitted after the cut, 0.13.0
  keeps fewer pointers. `sharedTruncated` still says the list was cut.
- **`content` and `id` are optional in the published schemas.** A warm-start
  call leaves out `saihm_remember`'s `content` or `saihm_forget`'s `id`. Any other
  call that leaves them out is refused by the tool, as `content_required` or
  `id_required`, where the input check refused it before. An empty value is still
  a value, as it was.
- **`features.warmStart` can carry `token`.** While this client serves the
  endpoint's warm-start offer, it adds `"token": "required"` to it, declared in
  the output schema; a member of that name from the endpoint is never passed on.
  Every other member of `features` passes as sent.

### Added

- **See every change to your own cells, as files.** With `SAIHM_EVENTS=1` and an endpoint
  whose `events` capability lists both `cell-written` and `cell-erased`, the client
  asks for those events too, and a program beside it learns of every write and
  erasure made by any process or device of your identity without polling:
  - `changes.ndjson`: a `cell-written` line for each new version of one of your
    cells, this process's own writes included, with its `seq` and `commitment`; a
    `position` line after each answer; and a `gap` line (`rotation`,
    `unwritable-event`, `fresh-start`, `kinds-changed` or `server-gap`) wherever
    events may have been missed, so the reader reconciles with the version
    listing. Treat every gap reason the same way.
  - `erasures.ndjson`: a line with `source: "server-event"` for each erasure made
    elsewhere, carrying `receivedAt`, when it arrived, beside `at`, the time of the
    erasure. An event that claims completion without a destruction record is
    written as `complete: false`.
  - Order: an answer's lines first, then its `position`, then
    `share-states.json`, then the saved position, so a restart may repeat a line
    but never loses one, and every line is safe to apply twice. An event that
    cannot be written as a line leaves a `gap`; when not even that can be
    written, nothing moves until it can.
  - One writer per directory: the process holding `feed.lock`, which it refreshes
    every 10 seconds. A lock untouched for 30 seconds, or for 20 when its process
    on this machine has gone, is taken over. Another process of the same identity
    there does not poll, still records its own erasures, reports the writer's map
    as its `shareStates`, and takes over from the writer's saved position when the
    writer stops.
  - Liveness: `share-states.json` is rewritten after every answer, empty ones
    included, so its `asOf` shows the files are live and not merely quiet. Only
    an answer to the writer's own poll moves that `asOf`: a catch-up made while
    the endpoint holds the writer back can complete its map with `asOf` still
    null, so read a null `asOf` as not yet live.
  - `changes.ndjson` rotates like `erasures.ndjson`, with a `rotation` gap that
    opens the fresh file.
  Without `SAIHM_EVENTS=1`, with `SAIHM_ERASURE_FEED=0`, or against an endpoint
  that does not offer both kinds, nothing here happens.
- **Read one of your own cells by id.** `saihm_recall` with `cellId` alone reads
  that cell, opened and checked in this process. A cell that does not exist, or
  was erased, answers `found: false`, not an error. A shared read given in part is
  still refused.
- **The version listing.** `saihm_recall` with `listOnly: true` lists your cells'
  versions (`cellId`, `seq`, `commitment`) without reading any content, one page at
  a time: pass the answer's `next` as `after` until `next` is null. A page with
  anything the client cannot read is refused whole, never cut. In the library:
  `listVersions(after)`.
- **Warm start** (see the reference's *Warm start*). A program beside the
  client, such as SHM, keeps an encrypted snapshot of its own state and restores
  it in a new session or on another device, then catches up from the change feed:
  - `saihm_remember` with `warmStart: "put"`, `coversThrough` and `token` stores
    the payload file `put-<token>.bin` as a snapshot; `saihm_recall` with
    `warmStart: "latest"` and `token` restores the newest into
    `latest-<token>.bin`, and with `"list"` lists them; `saihm_forget` with
    `warmStart: "delete"`, `snapshotId` and `token` destroys one. Each runs only
    while `saihm_status` offers warm start; otherwise it answers
    `warm_start_unavailable`, unless its input or folder is refused first.
  - Encrypted and opened here: a fresh key per snapshot, wrapped under your
    key-encryption key; each part sealed on its own and bound to its place, so a
    moved, dropped or foreign part fails the restore. A restore checks and opens
    every part before it writes anything.
  - Payload files of one call each: each call names its file by a random token,
    so two processes of one identity never read each other's payload. A payload
    file is a private regular file; links and shared folders are refused, and
    every warm-start call removes leftovers older than five minutes.
  - Results `snapshotId`, `createdAt`, `bytes`, `coversThrough`, `snapshot`,
    `snapshots` and `deleted`, each declared in its tool's output schema, and the
    error codes `warm_start_unavailable`, `warm_start_file_missing`,
    `warm_start_file_unsafe`, `snapshot_too_large`, `invalid_input`,
    `content_required` and `id_required` beside the endpoint's own
    (`snapshot_superseded`, `snapshot_not_found` and more).
  - For programs: `SaihmProClient.warmStartOffer()`, then `warmStartPut`,
    `warmStartLatest`, `warmStartList` and `warmStartDelete` with the offer, for a
    payload held in memory.
  - The erasure feed's folder accepts the `warm-start/` folder beside its files,
    so a folder SHM creates first never stops an erasure line.
- **Commitments everywhere.** Every memory `saihm_recall` returns carries its
  `commitment`, own cells as well as shared ones. `saihm_remember` returns
  `commitment` and `at`, the endpoint's commit time when it states one;
  `commitmentHash` stays, with the same value, and is deprecated.
- **What the endpoint says about an answer, passed on.** Each is a structured
  field, absent or null when the endpoint does not say it:
  - `features` on `saihm_status`: what this identity may use, as the endpoint
    states it, passed on unread. Null when it states none; null, and named in the
    text, when it sends something this client will not pass on.
  - `servedBy` and `asOf` on `saihm_recall`: where the answer was served (`origin`
    or a region id) and the origin time it reflects every change up to. A
    `servedBy` this client cannot accept reads `(malformed)`, never absent. On a
    version listing, `asOf` is when the origin began the listing. The full recall
    without a recall cache carries neither.
  - `sharedKept` on `saihm_recall` (`newest` or `oldest`): which end of a cut shared
    list was kept, when the endpoint declared the order it lists grants in. With
    `newest`, pointers were left out only at the oldest end: the kept ones are
    exactly the distinct pointers of a contiguous newest-first front of what the
    endpoint sent, and every pointer left out lies after the cut. With `oldest`,
    the same holds in grant order, and pointers were left out only at the newest
    end. Absent when the list was not cut, when no order was declared, and when a
    pointer the client could not carry was skipped before the cut: a hole that no
    end describes is never named.
  - `timing` on `saihm_remember`, `saihm_recall`, `saihm_status` and
    `saihm_forget`: `serverMs` (the endpoint's own time), `totalMs` (measured by
    this client, from sending the request to the last byte of the answer) and
    `admission` (`reserved` or `shared`); present only when the endpoint's answer
    sent timing, with `serverMs` or `admission` null when it sent only the other.
    Timing this client cannot read is left out and named in the text.
- **Structured errors.** Every failed call of the eight protocol tools carries
  `error: {code, status}` beside its text: the code its `SAIHM error [code]` text
  names and the status that text states (`0` when no answer arrived), or
  `{code: "unknown", status: 0}` for a failure that is not the endpoint's (see
  *Known limitations* for the calls that carry none).
- **A structured erasure result.** `saihm_forget` returns `complete`, `reason`
  (beside `complete: false`, when the endpoint names why: `not-found` for an id
  that never existed or was already erased, which leaves nothing (more) to erase
  and is not a failed erasure, `not-attested` when the destruction could not be
  made durable yet), `sharesPurged`, `epoch`, `at` (the endpoint's
  time of the erasure, null when it states none) and, with `complete: true`,
  `destructionAnchor`, copied as sent: store it and compare it only for
  equality. The text names the reason too: `not-attested` asks you to forget the
  id again later.

### Changed

- **The erasure line says `complete: true` when the receipt proves it.** When the
  endpoint's answer carries a destruction record, the line `saihm_forget` writes
  to `erasures.ndjson` carries it as `destructionAnchor` and says
  `complete: true`; otherwise it says `complete: false`, as every line did before.
- **The erasure line says why it is not attested.** Beside `complete: false`,
  the line `saihm_forget` writes now carries the endpoint's `reason`, exactly as
  the tool returns it: `not-found` means there was nothing (more) to erase (the
  id was never written, or is already erased), not a failed erasure, and the
  line is still written, so a program can drop what it still derives from an id
  erased before; `not-attested` means the erasure is not durable yet: forget the
  id again later. A `server-event` line carries its event's reason the same way.
  A reason stated any other way is left out, never guessed, and a line saying
  `complete: true` carries none.
- **A recall cache keeps up with rotation.** A session that keeps a recall cache
  also reads `erasures.ndjson.1`, and tells a recreated feed file from the one it
  read before by its first line, so a cell erased elsewhere is never written back
  to its cache.
- **`share-states.json` while your own cells are followed.** While the endpoint
  offers events for your own cells, only the one writer above writes the file,
  because it then vouches for the change files too. With
  `SAIHM_ERASURE_FEED=0` the own-cell kinds are never asked for, and that process
  writes no `share-states.json` while the endpoint offers them. The client now
  reads the file back, only to report the writer's map.
- **The README is simpler and quicker to follow.** Both videos, the 6-minute
  overview and the in-depth 30-minute one, sit side by side at the top and open
  on YouTube. A new section introduces SHM (Super-Human Memory): what it adds and
  how it works with this client (0.13.0 or later), with the SAIHM manual linked
  as the guide to both. The detail behind each step, every setting, the security
  model and the developer interfaces move to `REFERENCE.md`, which ships with the
  package. A new section links the adapters for LangGraph, CrewAI, LangChain,
  LlamaIndex and AutoGen. Closing sections invite stars, shares, sponsorship and
  follows on X and YouTube, and list discount codes for paid plans.

### Fixed

- **A blank `SAIHM_ERASURE_FEED_DIR` counts as unset**, like a blank `SAIHM_HOME`:
  the feed falls back to `SAIHM_HOME`, then `~/.saihm`. Before, it was an error.
- **A redirect to a scheme this client does not speak** (such as `ftp:`, `data:`
  or `file:`) is reported as an answer it cannot use, not as a network failure
  with advice about the network.
- **An answer whose body stalls past the time limit reads as a timeout**, on a
  call and while signing in, not as a failure to reach the endpoint.
- **`export-identity` no longer asks you to set `SAIHM_MASTER_SECRET_FILE`** when
  it is set.

### Security

- **An endpoint URL that does not parse is never shown with what it carries.**
  When `SAIHM_ENDPOINT_URL` was not a valid URL, the error quoted it in full,
  with any user name and password in it: the rule that they are never printed
  held only for a URL that parses. Now such a URL is not shown at all when it
  holds an `@`, and is cut before its query and fragment, which may carry a
  token, when it does not.
- **A relative `SAIHM_HOME` no longer puts your key in the working directory.**
  It put the key, and with it the plaintext recall cache, wherever the server was
  started; it is now refused (see *Compatibility*).

### Known limitations

- **A memory written again under the id of one you erased** does not appear in a
  recall on a device that keeps a recall cache, while that device's erasure feed
  still names the id: there the erasure keeps winning, so nothing erased is ever
  written back. The same holds for an id you forgot while no memory had it
  (`not-found`): its erasure line names the id all the same, so a memory written
  under it later stays out of that device's recalls too. Give a new memory a new
  id (the tools do, unless you pass one). A later release will order the two by
  the endpoint's sequence.
- **Against an endpoint that sends no record of a key's destruction** (one that
  does not offer events for your own cells), every erasure reads
  `complete: false`, with a line saying no key destruction is attested. That says
  only that this client cannot point at the destruction, not that none happened.
- **A call the MCP library refuses before the tool runs** (an argument of the
  wrong type, for one) is answered by that library in text only, without
  `error`. So are the failures of `saihm_join`.
- **Only `SAIHM_HOME` and `SAIHM_STATE_DIR` are checked for a full path at
  start.** A relative `SAIHM_RECALL_CACHE_PATH` or `SAIHM_SEQ_STATE_PATH` is still
  accepted and resolves against the server's working directory: give full paths.

## [0.12.1] — 2026-10-04

### Fixed

- **Hosts that fill every field.** A host that cannot leave a field out — OpenAI's
  strict function calling, and the hosts that convert a tool's schema to it — sends
  null, a blank string, or an object of blank strings for each optional field the
  model did not choose. Every optional field of every tool now reads those as absent,
  so the call does what it does with the field left out. Before, null failed the call
  with an input error on `saihm_remember`, `saihm_recall`, `saihm_share` and
  `saihm_governance_propose`; a blank `scope` or `expiryEpoch` failed `saihm_share`, and a
  blank `newIdentity` or `shareEntries` failed `saihm_join` or `saihm_recall`;
  and in `saihm_recall` a blank `sharerRecord` read as a half-given shared read, so
  such a host could not load its own memories. The schemas a host is shown are
  unchanged, a value of the wrong type is still refused, and a shared read given in
  part still fails with the message naming the three fields it needs.
- **Calls without `arguments`.** The protocol lets a `tools/call` request leave
  `arguments` out. `saihm_recall`, `saihm_status` and `saihm_join`, which need none,
  failed with an input error when it did, and `arguments: null` was refused before
  any tool ran. Both now read as a call with no arguments.
- **A key-file path with the shape of a key is never printed.** One test now
  decides whether a key-file path may be shown, wherever a message names one: a
  path is withheld when it looks like a key, passphrase or token, or when a folder
  in it would be refused for that shape. That covers the errors for a key file that
  cannot be read, holds nothing, or does not hold a key, an empty file named by
  `SAIHM_MASTER_SECRET_FILE`, and the warning about a key file others can read.
  Before, a key file left under such a folder by an older version could still be
  named in full.
- **Refusals name the folder in use.** Where the home folder's path, not
  `SAIHM_HOME`, has the shape of a key, `saihm_join`, `free-join` and
  `export-identity` said to fix `SAIHM_HOME`, a variable the reader never set. They
  now say to set `SAIHM_HOME` to a directory whose path does not have that shape,
  and messages about the identity's folder name `~/.saihm` when `SAIHM_HOME` is unset.
- **A blank `SAIHM_HOME` or `SAIHM_STATE_DIR` counts as unset.** Set to spaces,
  `SAIHM_HOME` made a folder of that name in the working directory and kept the key
  there, and `SAIHM_STATE_DIR` did the same with the checkout link. Now a blank
  `SAIHM_STATE_DIR` falls back to `SAIHM_HOME`, and a blank `SAIHM_HOME` to `~/.saihm`.
- **The warning about a group- or world-readable key file is written once per
  key-file setting in each run**, not twice on `free-join` and on each `saihm_join`.
- **`SAIHM_ENDPOINT_URL` is not echoed when it holds a key.** A scheme with the
  shape of a key, passphrase or token gets a fixed sentence instead of being
  quoted, and a network error names only the host when the URL's path has that
  shape, or names only the variable when the host has it.
- **Proxy settings.** `HTTPS_PROXY=http:/host:port`, with one slash (or a backslash),
  is reported as not a URL instead of being read as a proxy at a host named `http`.
- **Network error advice fits.** The advice after a failure that names a long
  OpenSSL code no longer runs past the length a reply allows, so its end is not
  cut; the proxy advice now starts "Via HTTPS_PROXY:" (or "Via https_proxy:").
- **While a join started with `saihm_join` waits for approval, the memory tools say
  so.** Called before the human has approved the device sign-in, they answered with
  the endpoint's refusal (`verification_failed`) and, a few calls later, a rate
  limit, with the join's steps nowhere in sight. They now answer with the same steps
  `saihm_join` gives (open the address, enter the code, then join again). For a key
  that join created they do not call the endpoint at all; an identity that was
  already here keeps working if it is active, and gets the steps if the endpoint
  says it has no free memory yet.
- **A rate limit is named, with its wait.** A 429 that carries no error code, as
  the endpoint's own request limit sends it, was reported as `[unknown]`. It is now
  `rate_limited` and says how long to wait, from `retry-after` when the endpoint
  gives whole seconds. A 429 with a code, such as the free tier's limit, is
  unchanged. The share events feed now also honors `retry-after` when a refusal of
  its poll names no wait in its body; the header never reached it before. Whatever
  wait the endpoint names, the feed waits at least one second: before, a wait of a few
  milliseconds named in an answer's or a refusal's body made it poll almost as fast as
  the answers came back.
- **`export-identity` and a static `SAIHM_AUTH_HEADER`.** A paid identity reached
  with a static `SAIHM_AUTH_HEADER`, and so with no payment method, was told to set
  a payment method it does not have. The export now says the token does not carry
  that header, and to set it where the token is used; the header is never printed.
- **`saihm_join` no longer says it needs "no website visit".** Its description now
  ends "No payment.": activation is a one-time sign-in in a browser.
- **Gemini CLI and `"timeout": 60`.** The generic config block carried
  `"timeout": 60`, which Gemini CLI reads in milliseconds: copied there, it gave the
  server 60 ms to start, and the tools never appeared. Gemini CLI's block now sets no
  timeout (its default is ten minutes). If you copied the old block into Gemini CLI,
  remove that line.
- **A malformed answer no longer ends the server.** A redirect whose `Location` is
  not a usable URL, an answer with a status code above 599, a 204, 205 or 304, and a
  status text with a control character each stopped the server process. A 204, 205
  or 304 is now read as an answer with no body, and the others are reported as
  network errors that name `SAIHM_ENDPOINT_URL`, since the endpoint was reached.
- **A compressed answer cut off mid-way ends the call.** When the connection dropped
  part-way through a compressed answer, the call waited past its time limit, and
  while signing in every later memory call waited too, until the server restarted.
  It now ends with an error, and the next call tries again.

### Security

- **A redirect to another origin no longer carries your credentials.** When the
  endpoint answered with a redirect to a different host or port, the client followed
  it with the same `Authorization` header, so the token reached the other host. It is
  now dropped there, with any cookie, as browsers' fetch does; a redirect within the
  endpoint's own origin keeps it. A 307 or 308 to another origin that would also
  re-send a request body (when signing in, a one-time proof of the identity) is now
  refused; one without a body is followed, without those credentials. (Present since
  redirects were followed.)

### Added

- **A Gemini CLI extension.** `gemini extensions install
  https://github.com/SAIHM-Admin/saihm-mcp-server-pro` adds SAIHM to Gemini CLI, with
  the same entry as the README's block.

### Changed

- **A setup block for each major client.** The README names the clients by
  provider: Claude Code and Claude Desktop (Anthropic), Codex CLI and the Agents SDK
  (OpenAI), Gemini CLI (Google), and GitHub Copilot in VS Code (Microsoft). Each block
  is in that client's own format, following its provider's documentation, and sets
  `SAIHM_ENDPOINT_URL` and the start-up limit that client needs. Other clients get one
  generic section, with Cline's CLI settings file and the shape `cline mcp install`
  writes. A new section says which clients are started before each release.
- **What activation needs, said plainly.** The free memory needs one browser sign-in:
  GitHub, or Google from saihm.net/free. The docs used to suggest it
  needed nothing from you; so did the registry description of `SAIHM_SELF_JOIN`.
- **One statement of the tools**: eight protocol tools, plus `saihm_join` (nine by
  default, eight with `SAIHM_SELF_JOIN=0`).
- **An interrupted join, explained**: the key is written when the join starts, joining
  again on the same machine uses that same key, and a join you do not want is stopped
  by not entering its code.
- **Hosted agent environments**: the separate note for Cursor's cloud agents is folded
  into one entry for every other client's cloud agents.
- **Checking a Claude Code setup**: `claude mcp list`, a `python3 -m json.tool` check that
  does not print the file, and the
  non-breaking spaces a copy and paste can carry.

## [0.12.0] — 2026-10-02

Bring an existing identity anywhere. No protocol tool added or removed; the
`saihm_join` bootstrap tool gains one optional input.

### Added

- **`export-identity`.** `npx -y @saihm/mcp-server-pro export-identity` seals the
  identity a server started from the same shell would boot — its key, plus the
  tier and payment method it onboards with — under a passphrase it generates, and
  writes the two resulting values to a mode-600 file: `SAIHM_IDENTITY` and
  `SAIHM_IDENTITY_PASSPHRASE`. Neither value is printed. The summary names the
  identity and, when it is a plan this version knows, the tier. It warns when the
  tier is only the default (a paid identity exported from a shell without
  `SAIHM_TIER`), when there is no tier at all (`SAIHM_SELF_JOIN=0` without
  `SAIHM_TIER`), or when a paid tier has no payment method, so each can be fixed by
  exporting again before the token is used. It never creates an identity: with none configured it says there is
  nothing to export. It refuses an `exports` directory that is not private to you,
  a `SAIHM_HOME` shaped like a key, a tier or payment method shaped like a
  passphrase, and a tier that is blank or a plan name written in another case or
  with spaces.
- **`SAIHM_IDENTITY` + `SAIHM_IDENTITY_PASSPHRASE`.** Set both and the server boots
  that identity in memory, with no key file and no join — on another computer, or
  in a hosted agent environment that starts fresh each session and takes its
  configuration only as environment variables or secrets. Non-empty `SAIHM_TIER` /
  `SAIHM_PAYMENT_METHOD` values override the ones the token carries.
  - The token is one line of URL-safe characters and must be copied exactly; the
    passphrase survives case changes, dashes and spaces. Both survive surrounding
    quotes, reflowed whitespace and a pasted `NAME=value` line.
  - A token EXCLUDES the master-secret variables: configuring both is an error
    naming both, never a silent pick.
  - A token that does not open, a passphrase without its token, and an unexpanded
    `${...}` reference are each a typed error naming the variable to fix — never a
    fall-through to another identity, never a new key.
- **The join asks first.** `saihm_join` creates nothing until it is called with
  `newIdentity: true`; without it, it answers with the questions that were never
  asked — *already have a SAIHM identity?* and *does this environment keep its home
  directory?* — and how to bring an identity instead. A join that activates an
  identity already present is not gated.
- **No key is minted in a temporary home.** Where a host marks a hosted or CI
  session (`CLAUDE_CODE_REMOTE`, `GITHUB_ACTIONS` or `CI`), or
  `SAIHM_EPHEMERAL_HOME` is set to anything but `0`/`false`/`no`/`off`, both
  `saihm_join` and `free-join` refuse to create a key. Nothing an agent passes to
  `saihm_join` overrides that; `SAIHM_EPHEMERAL_HOME=0` in the environment does, and
  `free-join` reads it from its own environment. An identity already on a paid plan
  is told there is nothing to join, by `saihm_join` and `free-join` alike, or what is
  missing when its payment method is not set.
- **HTTP proxies.** An `https://` endpoint is reached through the proxy in
  `https_proxy`, or `HTTPS_PROXY` if that is unset, by a CONNECT tunnel with the
  endpoint's certificate verified end to end. `HTTP_PROXY` is not used for https,
  as with npm and curl. `NO_PROXY` is honored, loopback (`127.0.0.0/8`, `::1`,
  `localhost`, `*.localhost`) never uses a proxy, proxy errors name the variable that
  was read, and proxy credentials are never printed. Only an `http://` proxy URL is
  supported. A
  network that inspects TLS presents its own certificate, so its CA certificate, from
  the network's administrator, must be saved to a file named by
  `NODE_EXTRA_CA_CERTS`; the error says so.

### Changed

- **A boot with no identity says what it checked** — the token, both secret
  variables and the default key file — leads with the import path before the join,
  and tells the agent never to ask for either value in the chat.
- **Errors about a configured but broken key no longer suggest joining.** An
  unreadable, empty or malformed key file or secret is now reported as what it is;
  following the old "Join SAIHM" hint minted a second identity while the first sat
  unread. An empty default key file is reported as holding no secret, not as absent.
- **A key pasted where a path belongs is not echoed.** When `SAIHM_MASTER_SECRET_FILE`
  holds anything shaped like a master secret, a passphrase or a token — whole, split
  by whitespace, a key cut short, or inside a pasted line — the messages that would name
  it say so without repeating it. A path under a `SAIHM_HOME` of that shape is not
  printed where a key is created, exported or refused (a key file left there by an
  older version can still be named), a `SAIHM_ENDPOINT_URL` of that shape is not
  echoed when it is not a URL at all, and a tier is named only when it is a plan this
  version knows.
- **A refused onboard says why.** The endpoint's `reason` is shown beside its
  error code, and for the two reasons a configuration causes the message names what
  to set: a paid identity booted at the default `FREE` tier is told to set
  `SAIHM_TIER` and `SAIHM_PAYMENT_METHOD`.
- **An unreachable endpoint names the fix for hosted environments**: allow the
  endpoint's host in the environment's network settings, or set `HTTPS_PROXY`
  where traffic must go through a proxy. Where a proxy is set, the message adds that
  proxy and `NO_PROXY` to check, a proxy URL this transport cannot use is named as
  such, and so is a certificate this machine does not trust (a network that inspects
  TLS), with `NODE_EXTRA_CA_CERTS` as the fix.
- **An empty `SAIHM_TIER` counts as unset**, as an empty `SAIHM_PAYMENT_METHOD`
  already did, so a `${SAIHM_TIER:-}` reference in a shared MCP config no longer
  breaks a free identity's boot.
- **A call queued behind busy connections ends at its own timeout**, as it was
  reported, rather than after a connection freed up.
- **A join on an identity with no key file names what the user actually set** —
  the inline secret or the token pair — in its backup advice.
- The registry manifest declares `SAIHM_IDENTITY`, `SAIHM_IDENTITY_PASSPHRASE`,
  `SAIHM_TIER`, `SAIHM_PAYMENT_METHOD` and `SAIHM_EPHEMERAL_HOME`. The README and
  install notes cover a second computer and hosted agent environments without a
  file copy.
- **The README links the six-minute video overview and the SAIHM manual**
  ([saihm.net/overview](https://saihm.net/overview), [saihm.net/manual](https://saihm.net/manual)).

### Compatibility

The protocol tools, their schemas and the public API of `index.js` do not change.
These narrower things do:

- **`saihm_join` needs `newIdentity: true` to create a key.** Called without it
  where a key would be created, it returns the question instead, as a normal
  (non-error) result. An agent that relays the result and calls again after the
  user answers needs no change; a script that called it once to mint must pass
  the flag. Activating a key already present is unchanged.
- **`saihm_join` and `free-join` refuse in a temporary home** — under
  `CLAUDE_CODE_REMOTE=true`, `GITHUB_ACTIONS=true` or a truthy `CI`, or with
  `SAIHM_EPHEMERAL_HOME` set — and `free-join` then exits 1. Set
  `SAIHM_EPHEMERAL_HOME=0` where that home does persist.
- **Some error messages change**, as listed above. Consumers matching on a
  message should match on the variable name it carries, which is unchanged.
- **An empty `SAIHM_TIER` no longer fails a boot** while self-join is on; it means
  the default, `FREE`.
- **With self-join off and no `SAIHM_TIER`, the error asks for the tier first.** A
  free identity was told to set a payment method, which it does not need.
- **`HTTPS_PROXY` is now honored.** A machine that sets `https_proxy` or
  `HTTPS_PROXY` and reached the endpoint directly before now goes through that
  proxy; `HTTP_PROXY` alone changes nothing. A proxy URL this transport cannot use
  (`socks5://`, `https://`) now fails every call with an error naming the setting,
  where it went direct before. Add the endpoint's host to `NO_PROXY` to keep the
  direct route, or unset the variable.
- **`free-join` on an identity already on a paid plan** now exits 0 saying there is
  nothing to join, where it failed with `not_free_tier` before. Without the plan's
  payment method, or with `SAIHM_TIER` blank, mistyped or not a plan name this version knows, it exits 1 and says
  so. `saihm_join` gives the same answers as a normal result where it returned a tool
  error, and the server's MCP instructions text has changed.
- **A `SAIHM_HOME` that holds a key, passphrase or token** — bare, quoted, or inside a
  pasted config line — is now refused. The server does not start under it, so nothing
  is written there (a relative one used to become a folder in the working directory),
  and `saihm_join`, `free-join` (exit 1) and `export-identity` refuse it, where a key
  used to be created under it. `SAIHM_STATE_DIR` is held to the same rule. A folder is
  refused when its name holds what reads as a passphrase (twenty capital letters and
  digits, or four dash-separated groups of five with a digit or in capitals), a token,
  or 48 or more hex digits in a row (some container paths do), so the server does not
  start under one. Temporary folders, timestamps and other names are not refused.
- **A plan or payment field that holds a secret stops the server.** `SAIHM_TIER` or
  `SAIHM_PAYMENT_METHOD` shaped like a key, passphrase or token is refused with a
  message naming the variable, where the value used to be sent to the endpoint.
- **A free join under a paid `SAIHM_TIER` is refused before anything is created.** With
  no identity yet, the join says a free join starts a FREE identity, and points a paid
  plan to joining free and then running `upgrade`, or to `export-identity` for an
  identity on another machine; it used to create a key that failed activation, which
  every later join then took for the paid identity. A free join now reads `SAIHM_TIER`
  as the server does: `FREE` exactly, or empty or unset for the default; a padded
  ` FREE ` used to pass here, create a key, and then fail as a paid plan.
- **`export-identity` refuses a plan name this version does not know** and lists the
  names it knows, where it used to seal it; a token that carries one is named as the
  source in the join's answer. A paid identity is now told it is "configured for" its
  plan, not that it is on it.
- **The temporary-home refusal is a normal result**, like the question, not a
  tool error. Onboard and network error messages are longer: they now carry the
  endpoint's reason or a remedy.

### Security

- The token holds the master secret under authenticated encryption, keyed from a
  generated 100-bit passphrase through a memory-hard function; its clear label is
  bound to the ciphertext. The token alone does not open the identity. The token
  **and** its passphrase are the identity, exactly as the key file is: where both
  sit in one environment, anything that can read that environment can use the
  identity, and there is still no revocation short of moving to a new identity.

## [0.11.2] — 2026-09-23

Project host. No new tools, no removed tools, no schema change.

### Changed

- **The default endpoint is now `https://saihm.net/mcp`.** An unset
  `SAIHM_ENDPOINT_URL` resolves there, and the registry manifest declares the
  same default. The previous host, `saihm.coti.global`, serves the identical
  service until March 31, 2027, so a configuration that names it keeps working
  until then, and no key needs to be re-issued.
- The README, the install notes, the registry manifest and the bundle manifest
  describe the project at <https://saihm.net>.

## [0.11.1] — 2026-09-23

Diagnostics. No new tools, no removed tools, no schema change.

### Added

- **A recall without a cache now says so, once.** The cache stays off for an
  identity whose key did not come from the default file: that operator chose
  where state lives, and the cache holds memories as plaintext at rest, so it is
  not turned on for them. What was missing is that nobody was told — a recall
  without it fetches every memory every time, and a subscriber had no way to know
  which they were paying for. The notice names the variable to set, is written to
  stderr so it cannot corrupt the tool protocol on stdout, and stays silent for
  anyone who turned the cache off deliberately with `SAIHM_RECALL_CACHE=0`.

### Changed

- **An unreachable endpoint now names the endpoint and the reason.** A refused
  connection and a DNS failure previously produced the *same* message — typed
  `network`, but naming neither the endpoint dialed nor the cause — so two
  different problems read identically and neither suggested a next step. They
  now report the scheme, host and path, plus the underlying code
  (`ECONNREFUSED`, `ENOTFOUND`, and so on). Userinfo, query and fragment are
  stripped before the URL is quoted: that value is operator-supplied, may carry
  credentials or a token, and an error is read by an agent and kept in a
  transcript. The typed `network` code and status are unchanged, so anything
  matching on them is unaffected.

## [0.11.0] — 2026-09-17

A restart no longer costs the whole share listing: the feed keeps its position
and its map between runs and asks the endpoint only for what it missed. Still
opt-in (`SAIHM_EVENTS=1`); no new tools and no removed tools.

### Added

- **The share feed's position and map survive a restart.** They are kept in
  `feed-state.json`, beside the erasure feed and under the same root, owner-only
  and replaced whole under a lock. A new process resumes from the position it
  finds and asks for what it missed; before this it fetched the entire share
  listing at every start. `since` carries over with it.
- **A poll held back while a catch-up is owed asks for the listing instead of
  waiting it out.** An operator holds a poll back by its minimum interval between
  polls of one identity, most often right after a quick restart; waiting it out
  would leave a map owing a catch-up for the whole interval, and would make a
  restored position slower than no position at all. The listing keeps the spacing
  it has on the answered path.
- `SAIHM_SHARE_MAP_STORE`: `file` (the default) or `off` for memory only. A root
  that cannot be written falls back to memory on its own, so an installation
  with nowhere to write needs no setting and loses nothing it had.

### Fixed

- **An update event whose `seq` and `commitment` cannot be read no longer
  lowers the version the map already states, and no longer passes unnoticed.**
  The pair moves together or not at all — a new sequence stated under the old
  commitment would read as a version a consumer could compare, and it is not
  one — and a write that no field of the map can show now schedules a
  catch-up instead of being lost until the next one. Both fields are required
  on those events, so an endpoint that sends them as specified sees no change.

### Notes

- **A restored map is not a complete map.** Until the process has had an answer
  of its own, `complete` is false and `asOf` is null, exactly as for a map that
  is still catching up: a previous process's map never reads as one this process
  confirmed, and nothing may be concluded from a missing entry. What is saved is
  the work, not the assurance.
- A state that is missing, unreadable, malformed, too large, written for another
  operator, or older than the endpoint keeps events for is ignored, and the
  client starts as it did before.
- Several processes of one identity may each write the file. Each write holds a
  position and the map that goes with it together, so the last write is a pair a
  later process can resume from.
- The tenant directory now holds `feed-state.json` beside `share-states.json`
  and the erasure feed; each of the three may create the directory first.

## [0.10.0] — 2026-09-14

Share events for consumers that read them from outside the recall result: a
summary on every recall, entries on request, a file for other processes, and
the time the map is as of. Opt-in as before (`SAIHM_EVENTS=1`); no new tools
and no removed tools.

### Changed

- **`shareStates` in `saihm_recall` is a summary unless entries are asked
  for.** Every recall that lists memories carries `since`, `complete`, `asOf`,
  `stopped`, `startedAt` and `counts`; the entries are added only when the call
  passes the new `shareEntries: true`. In 0.9.0 the entries came on every
  recall.
- **The feed starts with the server** when `SAIHM_EVENTS=1`, instead of at the
  first memory tool call, so the first recall of a session is not an empty map.
- **An endpoint that does not answer the feed's discovery request is asked
  again within seconds**, backing off to 15 minutes, instead of being left for a
  day. An endpoint that answers without offering a feed is still left for a day.
- `complete` becomes false when the client stops following (no feed, no feed on
  the plan, or the identity erased) and stays false until a later catch-up
  completes.

### Added

- `asOf`: the time of the latest answer from the endpoint or completed catch-up.
- `stopped` and `startedAt`, so a map with no `asOf` reads as starting or as
  stopped.
- `share-states.json` beside the erasure feed: the summary and every entry for
  other processes, owner-only, replaced whole under a lock, and never read back.
- A shared read returns `commitment` and, when the endpoint sends it, `grant`,
  named as in `shareStates` entries.

### Notes

- Every time in `shareStates`, the file and the events is ISO-8601 UTC with
  milliseconds.

## [0.9.0] — 2026-09-14

Follow the shares made to you as they change, without listing them on every
recall. Opt-in (`SAIHM_EVENTS=1`); no new tools and no removed tools. With the
switch unset, nothing new runs.

### Added

- **Share events (opt-in).** With `SAIHM_EVENTS=1`, the server long-polls the
  endpoint for changes to the shares made to you (new, updated, stale, ended
  and erased), and `saihm_recall` returns them as `shareStates` beside `shared`
  when it lists memories. Each entry carries its grant, the sharer's latest
  write sequence and commitment when known, and `senderVerified`, which becomes
  true only after a read checked the sharer's signature. The map is kept in
  memory and starts again when the server restarts. The README section
  *Following shares* says how to read it safely: when a cached copy counts as
  erased, and when a missing entry means anything.
- To catch up after a gap, the client asks the endpoint for the shares made to
  it alone, never opens its own memories for this, and retries a listing that
  failed or was incomplete after a growing delay.
- A share that cannot be opened with the key it carries is marked `stale` in
  `shareStates` until an update names it again.
- `startShareEvents()`, `shareStates()` and `stopShareEvents()` on
  `SaihmProClient`, for library use.

### Notes

- Endpoints that do not offer share events are left alone: nothing polls.
- The feed stops when the host closes the server's input, so the server exits
  as it does without the feed.

## [0.8.0] — 2026-09-14

Shared memories stay readable after they are updated. No new tools and no
removed tools; `saihm_remember` returns three new fields.

### Fixed

- **Updating a shared memory no longer locks its recipients out.** Every save
  encrypts a memory under a new key, and a share carries the key of the version
  that was current when it was made. Updating a shared memory therefore left
  every recipient unable to open it, and neither side was told. When the
  endpoint reports that a save left shares on the previous version, the client
  now issues each of those recipients a new share for the version it just saved.
  Before re-issuing a share, it checks that:
  - the share was made by this identity, for that memory and that recipient;
  - the recipient's keys belong to the recipient;
  - the share was not revoked in this session.

  So an endpoint cannot add a recipient or substitute keys. A share that cannot
  be re-issued is reported, and the save itself still succeeds. One save
  re-issues at most 1,024 shares; if the endpoint lists more, or the client
  stops early for another reason, the report says so.

### Added

- **`saihm_remember` reports re-issued shares.** When a save left shares on the
  previous version, the result carries `sharesReissued`, `sharesNotReissued` and
  `sharesIncomplete`, and the text adds a line with the counts (and
  `shares-unexamined=some` when the client stopped before examining every listed
  share). The tool description now says so. Shares made with an earlier version
  of the client cannot be re-issued automatically: share the memory again once
  with `saihm_share`.
- `saihm_share` also sends the recipient's identity record (public keys and
  their self-signature), so the endpoint can keep it for a later re-issue.

## [0.7.1] — 2026-09-13

A fix for the recall cache and a clearer install step. No new tools, no removed
tools and no schema change: every tool accepts exactly the input it accepted in
`0.7.0`.

### Fixed

- **A forgotten memory can no longer come back through another session's
  recall cache.** Two MCP server sessions using the same identity file share one
  recall cache. In `0.7.0`, if one session saved its cache while the other was
  forgetting a memory, the save could write the forgotten memory's plaintext
  back into the file. Forget now records the erasure before it removes the
  memory, and saves and forgets take turns through a lock file beside the cache.
  A lock left behind by a process that has exited is taken over. If the lock
  cannot be taken within a few seconds, forget still destroys the memory's key
  and says that a local copy may remain until the next successful save.

### Changed

- **Install instructions.** After installing, the agent tells the user that
  memory is installed but not yet active and that saying "Join SAIHM" activates
  it, whether or not the user asked, and calls `saihm_join` only when the user
  says so.

## [0.7.0] — 2026-09-13

Recall asks only for what is new. No new tools, no removed tools and no schema
change: every tool accepts exactly the input it accepted in `0.6.1`.

### Changed

- **The MCP server keeps a recall cache by default.** When your key is the
  self-join identity file in `SAIHM_HOME`, the server keeps the memories it has
  already opened in `$SAIHM_HOME/recall.<id>.json` — unencrypted, mode 600,
  beside the key — and asks the endpoint only for memories it does not hold yet,
  so recall no longer grows with everything you have stored. The cache follows
  your own `remember` and `forget`, and drops memories erased elsewhere at the
  next recall.

- **`SAIHM_RECALL_CACHE=0` keeps no local copy**, even when
  `SAIHM_RECALL_CACHE_PATH` is set. An inline key (`SAIHM_MASTER_SECRET_HEX`) or
  a key file placed anywhere else keeps the previous behavior: no cache unless
  `SAIHM_RECALL_CACHE_PATH` names one.

- **Library callers are unchanged.** A client constructed directly still writes
  nothing; `persistRecallCache: true` opts into the default location.

## [0.6.1] — 2026-09-12

One sentence spoken by the agent, and package descriptions that say who the
package is for. No new tools, no removed tools and no schema change: every tool
accepts exactly the input it accepted in `0.6.0`.

### Changed

- **The operator is told when an installed memory is not active yet.** Install
  and activation are a two-actor handoff: a host can finish the install
  unattended, but only the operator can say "Join SAIHM". Until now nothing
  told the operator that a memory was sitting installed and inert. The
  `initialize` instructions now ask the agent, when a memory tool answers that
  there is no SAIHM memory yet on this device, to say one line to the
  operator — *"SAIHM memory is installed but not active yet. Say 'Join SAIHM'
  to activate the free memory."* — and then wait; `saihm_join` runs only when
  the operator asks. The first-run error a memory tool returns carries the
  same sentence, so the agent can relay it verbatim.

  Under `SAIHM_SELF_JOIN=0` there is no `saihm_join` tool to point at, so the
  line is not emitted and the opt-out path is unchanged.

- **The package descriptions open with the free path.** The registry and npm
  descriptions now begin "Free-to-start portable memory for AI agents" and end
  with "Join SAIHM", so the way in is visible in the first sentence rather than
  one level down in an environment-variable note. The standards client,
  `@saihm/mcp-server`, says the converse in its own release.

### Refused rather than approximated

- A `postinstall` script that prints the activation line. Hosts spawn the
  server with `npx -y`, so its output lands in the host's log, not in front of
  the operator; a stdio server must never write to stdout; and a lifecycle
  script is a supply-chain smell this package does not want to carry. The
  operator reads the agent's reply, so the agent is told exactly what to say.

## [0.6.0] — 2026-09-11

`saihm_forget` now tells downstream consumers. No new tools, no removed tools
and no schema change: every tool accepts exactly the input it accepted in
`0.5.3`.

### Added

- **An erasure feed, so a delete here becomes a delete there.** An erasure that
  stops at this substrate is not an erasure. Consumers derive artifacts from
  cells — indexes, mirrors, extracted facts — and those survive a
  `saihm_forget` unless they are told. Each erasure now appends one NDJSON line
  to `<root>/tenants/<agentIdHash>/erasures.ndjson`, which a consumer watches
  and fans out to whatever it derived from that cell.

  The root follows the IDENTITY chain — `SAIHM_ERASURE_FEED_DIR`, then
  `SAIHM_HOME`, then `~/.saihm`. It deliberately does not read
  `SAIHM_STATE_DIR`: that variable relocates one unrelated artifact, and
  honoring it here would silently split a single identity's feed across two
  roots the first time an operator set it. The server creates the identity's
  directory on its first tool call — measured from the packed artifact, not
  from the code — so a consumer that polls for the directory arms its watch
  before the first erasure rather than after it.

  On by default. `SAIHM_ERASURE_FEED=0` opts out.

- **Writing the line can never fail an erasure.** The erasure is what the caller
  asked for; the feed is a notification about it. A feed that cannot be written
  is reported as a sentence beside the result, and the erasure still stands.

### Refused rather than approximated

  Each of these is a way of recording an erasure WRONGLY, which is worse than
  not recording it at all:

- A **relative feed root** — it resolves against the working directory, so one
  identity would write to a different file depending on where the process was
  started, while a consumer reported the feed absent.
- An **identity that is not 64 hex characters** — the feed is partitioned by
  identity, and a consumer refuses a foreign line as a wiring fault.
- A **line over 1 KiB** — a truncated NDJSON line is not a short line, it is a
  corrupt one, and it corrupts the line after it once the newline is lost.
- A **cell id over 64 characters** — a truncated pointer is not a shorter
  pointer, it is a different one, and a consumer that matches it would purge an
  artifact derived from some other cell.
- A **tenant directory that already holds state and no feed file** — the
  `tenants/<identity>` layout is not unique to this feed, so a root pointed at
  another store's base directory would place the feed inside a tree whose owner
  deletes it wholesale when that identity is erased.
- A **line that could not be written in full** — a write is permitted to place
  fewer bytes than it was given, so the guarantee above had to hold in the
  syscall and not only in the record builder. The write is completed in a loop,
  and a failure part-way rolls the file back to the bytes it held before, rather
  than leaving behind the half-record the size limit exists to prevent.

## [0.5.3] — 2026-09-03

The client now owns its HTTP transport. No new tools, no removed tools and no
schema change: every tool accepts exactly the input it accepted in `0.5.2`.

### Changed

- **Warm connections between tool calls.** The client called global `fetch`,
  whose connection pool drops an idle socket after roughly four seconds. An
  agent idles longer than that between tool calls almost every time — model
  inference alone usually exceeds it — so in practice nearly every operation
  after the first re-paid a full TCP and TLS handshake. Requests now go over a
  keep-alive agent from the standard library, with no new dependency to install.
  The free-onboarding device-flow poll is the clearest case: its five-second
  interval sat just past the cutoff, so the very first thing a new subscriber
  ever did reconnected on every poll.

  Restoring what `fetch` did for free is most of the work, and each piece is
  deliberate: redirects are followed with 301/302/303 downgrading to GET while
  307/308 keep the method and body; `gzip`, `deflate` and `br` responses are
  decoded; an aborted request still raises an error named `AbortError`, which
  callers branch on; the response is a real streaming `Response`, so the
  response-size cap can still stop a body mid-stream instead of buffering it
  first; and the accepted header size is raised, because Node's client rejects
  a response whose headers exceed 16 KiB where `fetch` does not — an endpoint
  with an oversized reason phrase turned a readable non-2xx into an opaque
  transport error. Response headers are not copied onto the returned
  `Response`: nothing downstream reads them, and copying attacker-influenced
  header names and values wholesale is exactly the shape the render fence
  refuses to let through unenumerated.

  This is not an HTTP/2 client. The client negotiated http/1.1 before and still
  does; that is parity, not a downgrade.

### Added

- **A sweep for identity temp files left behind by a hard kill, off by
  default.** Minting a self-join identity writes the master secret to a
  temporary file and then renames it. A thrown rename already cleans up after
  itself, but `SIGKILL` between the two steps leaves a mode-600 file holding the
  master secret next to the key file, and nothing removed it. The sweep is
  bounded before it deletes anything: an exact `<key>.tmp.` prefix over
  enumerated directory entries rather than a glob; regular files only, checked
  with `lstat` so a symlink is skipped rather than followed; owned by the
  current user; older than an hour, so a mint running concurrently in another
  process is never destroyed; and unlinked one at a time by resolved name. It
  runs only where this package writes temps, never beside an operator-configured
  key file. **It stays dark until the behavior is proven in the field** — the
  failure mode of a sweep bug is deleting something that mattered.

## [0.5.2] — 2026-08-31

Corrects the reading ORDER of the `saihm_join` failure guidance added in `0.5.1`.

**`0.5.1` was tagged but never published.** It was superseded before any Release
or npm publish referenced it, so `0.5.2` is the first release carrying its
changes; the `0.5.1` entry below describes work that ships here, and its link
points at the git tag rather than an npm version that does not exist. Nothing was
installable at `0.5.1` and nothing needs to skip it.

### Fixed

- The `free-join` CLI verb printed the recovery guidance ABOVE the error rather
  than below it. The guidance was written before the rethrow, so `main`'s catch
  printed the cause underneath — and a transport failure then read as "Already
  activated SAIHM free on another machine or account?", a confident wrong answer
  in the most-read position. The error now comes first and the guidance sits under
  it, which is also the order the `saihm_join` tool arm already used: the two arms
  disagreed, which is precisely the split the shared helper exists to prevent.

  The catch now writes both through `failText` and exits there, rather than
  rethrowing, so the pair cannot be separated and the error is not printed twice.
  Stderr is unchanged, so a caller piping stdout still sees it and stdout stays
  empty on failure.

  Found by forcing the failure against an unreachable endpoint under an isolated
  `SAIHM_HOME` — a path the unit suite covers for content but not for the order
  two writers produce between them.

### Internal

- The render-fence sweep flagged the new write, correctly: it composes
  `failText(e)` with a call it cannot see through. Declared in
  `RENDER_ALLOWED_TABLE` rather than papered over, with the reason it is safe —
  `failText` is a registered message fence, and `freeJoinFailureGuidance()` takes
  no argument, so there is no caller-chosen or endpoint-chosen value at that site
  at all. The one variable it embeds is fenced inside the helper and held by the
  `identityKeyFile` count, which is what moves if a fourth occurrence ever appears
  unfenced.

## [0.5.1] — 2026-08-31

Tool descriptions now say what each tool does, what it returns, and what it will
not do — written against this package's own measured surface rather than copied
from the standards client, plus a server-level `instructions` string and a
recovery path for the one `saihm_join` failure a user cannot otherwise resolve.

**Copying the standards client's wording would have shipped a defect**, on two
independent divergences. The two packages do not share a CUSTODY MODEL, and this is
the client-side-blind one: the key never leaves this process and the server holds
ciphertext it cannot read. A description carried across states the wrong property
for whichever package it lands in. And the sharing tools take different parameters
entirely — `saihm_share` takes a single `cellId` with `recipientRecord` and
`recipientPinnedAgentIdHashHex` and no `type` enum, and `saihm_revoke_share` takes
`cellId` and `recipientHex` rather than a contract id. Wording that named the other
package's parameters would have described tools that do not exist here.

### Governance descriptions no longer announce a capability this client does not have

`governancePropose()` and `governanceVote()` return `Promise<never>`. The endpoint
serves governance as a clean unavailable — a 403 stub — and the bindings exist for
surface parity. The previous descriptions read as though the calls worked: "Use
this to open a protocol governance vote", and "Use this to approve or reject an
open proposal". An agent that believed either spent a call to receive
`governance_unavailable`.

Both now state plainly that protocol governance is not enabled for this client yet,
that the tool is present so the surface stays stable, and that calling it returns
an error rather than opening a vote or recording one. The parameters are still
documented, so the surface remains self-describing.

Worth recording as a method rather than an incident: the wording that had to be
corrected was schema-ACCURATE and semantically wrong. Verifying a tool against its
input schema — which is what `tools/list` publishes — establishes nothing about
what its handler returns, or whether it does anything at all.

### Changed

- All eight protocol tool descriptions rewritten. Each now names its own
  parameters, states the custody property that applies to it, and says what it
  does NOT do: `saihm_forget` is irreversible and is not a tidy-up, and
  `saihm_revoke_share` cannot retract what a recipient has already read and is not
  the tool that erases.
- `saihm_remember` documents that it returns the cell id `saihm_forget` takes, and
  that passing an existing `cellId` updates that cell rather than adding one.
- `saihm_status` distinguishes the identity, which this client derives locally,
  from the counts the server reports. It names only fields the output schema
  declares.
- The **gSAIHM** ticker is gone from both governance descriptions. The tools govern
  protocol parameters; naming a token in a tool description advertised something
  the tool does not take and the caller does not need.
- `saihm_join` is deliberately unchanged. It is an onboarding bootstrap
  affordance, its wording is tuned for that, and its claims were re-verified as
  accurate.

### Added

- A server-level `instructions` string, sent once in the `initialize` result. It
  is the only place the custody property can be stated for the whole server
  instead of repeated in all eight descriptions.
- `saihm_join` failures now carry recovery guidance for the case a user cannot
  resolve from the error alone: the free tier is one activation per identity, so
  an agent that has already activated on another machine must copy that key rather
  than activate again. The guidance names this machine's key file, fenced through
  `safePathField` because the value has to round-trip for the user to act on it.
  It is emitted from BOTH arms — the tool result, and the `free-join` CLI verb,
  where it is written to stderr before the rethrow so it survives whatever `main`
  does with the error and reaches a caller who is piping stdout.

### Footprint

Measured by driving `tools/list` against the built server, same instrument for
both figures: the announced block is 6,736 characters against 5,368 at 0.5.0
(+25.5%), of which 271 characters are the new `instructions`. That cost is paid
once per session. It is returned the first time an agent does not spend a call
discovering that governance 403s, does not pass a parameter the other package's
tools take, and does not call `saihm_forget` expecting a working set to tidy.

### Grading

A patch. No announced identifier changes value, nothing stops round-tripping, and
no tool, parameter or return shape changes. The only behavior that differs at all
is what a FAILED `saihm_join` says, which the second paragraph below takes up
rather than waving past. `instructions` is optional server documentation rather than functionality —
the same class as the tool descriptions beside it, and nothing matches on it. The
rule this project set at 0.3.0 and applied at 0.5.0 is that an announced
IDENTIFIER changing value is not a patch; that rule does not reach a field that
names nothing.

The `saihm_join` guidance is the one addition that produces output which did not
exist before, so it is worth saying why it does not move the grade either: it is
appended to an error, and 0.5.0 drew that line deliberately when it graded itself
on `e.name` rather than on the message beside it. A consumer matching on error
TEXT was already unsupported. Both a `feat:` commit type and a patch version are
correct here, and they are not in tension — this project grades releases by the
rule written above, not by the commit type.

## [0.5.0] — 2026-08-30

Closes a defect class rather than its instances: a caller-actionable value — a
filesystem path, or a URL the operator has to go and open — rendered under a fence
built for a different value class, so the text looks actionable and is not.

The class has two halves, BUDGET and CHARACTER SET, and both are closed here.

**A minor rather than a patch**, on two independent legs, either of which is
sufficient. The first is the rule this project set at 0.3.0: an announced
identifier that changes value is not a patch. Four configuration errors change
`e.name`, and the compatibility note below asks consumers to adjust code that
matches on it — one of the four is thrown from the public `SaihmProClient`
constructor as well as from `bootFromEnv()`. The second leg is the output
regression disclosed below: three previously raw lines no longer round-trip a path
containing `[`, `]`, `|`, a non-space whitespace character, or more than
`MAX_PATH_FIELD_CHARS` characters. Naming both matters, because on the first leg
alone a future revert of `e.name` would grade a release that still contains that
regression as a patch. The 0.3.0 entry applied that rule to `serverInfo.name`;
applying the opposite rule to the same shape here would leave the next author
unable to tell which one governs.

The new `.d.ts` exports are NOT part of that argument, though an earlier draft of
this entry leaned on them. `exports` contains only `"."`, so `dist/render_fence.d.ts`
and `dist/client.d.ts` are unreachable on every supported resolver and
`dist/index.d.ts` is byte-identical; this package already argues, in
`SaihmConfigError`'s own docblock, that a symbol absent from the barrel is not
public surface. On that leg alone this would be a PATCH. It is `e.name` that
carries the bump.

### Budget

- `MAX_PATH_FIELD_CHARS` (PATH_MAX) for the lines that fence a path directly:
  "Also written to" and the free-join "Back up `<keyPath>`". Both had been wearing
  `MAX_JOIN_FIELD_CHARS`, which is sized and documented for a device-flow URI.
- `MAX_CHECKOUT_URL_CHARS` renamed `MAX_URL_FIELD_CHARS`. Value unchanged at 2048.
  A constant named more narrowly than its value class is how a value ends up
  wearing a bound meant for something else.
- Four sites that EMBED the value in a sentence, where no swap of the value's own
  budget could reach it, now size to what the message carries: the `saihm_forget`
  cache residual (90 characters were left for the path), an unreadable
  `SAIHM_MASTER_SECRET_FILE` (59 on the branch a first-run operator actually
  takes, since `selfJoinEnabled()` is `SAIHM_SELF_JOIN !== '0'`; 23 on the
  opted-OUT branch reached by setting `SAIHM_SELF_JOIN=0`), an unreadable
  self-join identity (60), and an invalid `SAIHM_ENDPOINT_URL` (217, against a
  2304 composite).
- `MAX_PATH_MESSAGE_CHARS` budgets for TWO paths, not one, because a failed
  `rename` carries a source and a destination in a single message — the argument is
  recorded on `PATH_BEARING` in `client.ts`, not on the constant itself. At one
  path's width the destination began losing characters at 2152 and was gone
  entirely at 4303.
- Filesystem failures where NODE writes the message and embeds the path in it —
  `SAIHM_HOME`, `SAIHM_SEQ_STATE_PATH`, `SAIHM_RECALL_CACHE_PATH` — are marked so
  the renderer widens for them too. The original error is marked and rethrown, not
  replaced, so `code`/`errno` survive for anyone branching on them.

### Character set

`safeField` maps every non-ASCII code unit to `?`. That is correct for endpoint
prose and wrong for a path: under a non-ASCII home directory it names a file that
does not exist, on the line telling the operator to back that file up. The new
`safePathField` renders all TEN round-trip CALL SITES — a count pinned per file
by the call-site sweep, not asserted in prose. (The "four sites" above counts
MESSAGES that embed a value in a sentence, which is a different unit. An earlier
draft noted that one of those four was a URL still rendered by `safeField`; that
was the last instance of this defect class in the tree, and it is closed below.) A path keeps every printable
character a filesystem can hold, while removing the invisible and blank characters it
can NAME — which is not the same as all of them, and the difference is the blank-symbol
list below, hand-read and already grown from three to six in three rounds: line terminators, C0/C1 controls, the union of Unicode `Cf` and
`Default_Ignorable_Code_Point`, every whitespace character except the ordinary
space, six blank symbols in no ignorable class (`U+2800`, `U+2D7F`, `U+16FE4`,
`U+1D159` and `U+13441`/`U+13442` EGYPTIAN HIEROGLYPH FULL and HALF BLANK),
`[`/`]`/`|`, `U+2026` and unpaired surrogates. What it does NOT remove, and cannot,
is set out under "The residual" below.

What that changes, precisely:

- **Three lines have mangled a non-ASCII path since 0.4.0** and are fixed: the
  `saihm_forget` erasure residual — a GDPR Art.17 receipt naming the file that may
  still hold the plaintext just erased — plus "Also written to" and the free-join
  "Back up `<keyPath>`".
- **Two `saihm_join` key-file lines were previously unfenced.** They rendered a
  non-ASCII path correctly, but a `SAIHM_HOME` carrying a newline rendered a forged
  memory-recall banner inside a tool result, in the tool's own voice. Now fenced,
  and still correct for non-ASCII.
- **Three sites did not exist before this release** — the config-error PATH arm, the
  config-error URL arm and the marked-filesystem arm, all three in `render_fence.ts`
  and all three inside functions (`configErrorText`, `failText`) that 0.4.1 did not
  have at all. An earlier draft counted the group/world-readable advisory on
  `SAIHM_MASTER_SECRET_FILE` among them; it existed and rendered the path to stderr
  RAW. A raw render does not mangle non-ASCII, so it belongs with the
  previously-unfenced lines above, not here — making the accounting
  3 shipped-wrong + 3 raw + 3 that did not exist + 1 added by the `join` fix = 10.
- **One site is new in the fix for `join`** described under Compatibility: that verb
  now names the key file instead of an env var the caller may never have set.

The scrubbed classes are derived from Unicode rather than listed by hand — with one
disclosed exception, the blank symbols, which were found by reading. Hand-listing is
what missed U+061C ARABIC LETTER MARK in the first place — and the limit is not
theoretical: the list shipped as three with a note that a fourth would have to be
found the same way, the next review found two more, and the round after that found a
sixth, `U+16FE4 KHITAN SMALL SCRIPT FILLER`. That list is not a closed class, and this
release stops implying it is. Two arguments were offered for it and neither survives:
that `U+2D7F` joins nothing a reader can see — its own UCD annotation says it marks a
bi-consonant cluster, and `U+17D2 KHMER SIGN COENG` and `U+10A3F KHAROSHTHI VIRAMA`
carry the same "shape shown is arbitrary and is not visibly rendered" annotation and
SURVIVE this fence — and that `U+16FE4` has the measured profile of `U+2D7F` exactly,
which is equally the profile of all 1794 combining marks that must never be scrubbed.
The six stay scrubbed because each draws nothing in a plain-text line; the cost to a
path written in those scripts is real and is now stated on the function rather than
argued away. `Indic_Syllabic_Category` and the NamesList annotations are both
greppable, so "there is no property to derive them from" was stronger than what was
measured. `U+13443 LOST SIGN` is the control and is correctly KEPT, being
a hatched box rather than a blank. The scope then widened again, and
the reason is worth stating: `Bidi_Control` is 12 code points, `Cf` is 170, and the
158 left behind included the 96 code points of the TAG block, U+E0020–U+E007F, 95
of which map onto printable ASCII (U+E007F offsets to DEL). Driven through a real
path, an instruction encoded that way survived and decoded intact, addressed to the
reading agent, while the visible text said something else. What one astral-only encoder ACHIEVED
through it is reproducible: 2048 bytes at `MAX_PATH_FIELD_CHARS`. That is an encoder
measurement, not the channel's capacity, which depends on which TAG alphabet is
counted — 95 printable, 96 with CANCEL TAG, or the 128 code points this fence removes
— giving 1681, 1685 or 1792 bytes. Narrowing to `Bidi_Control` would therefore have been a REGRESSION against
0.4.1, whose ASCII collapse caught the whole block. `Cf` alone was still a
regression: the VARIATION SELECTORS (U+FE00–FE0F and U+E0100–E01EF, 256 code
points, category `Mn`) are a strictly larger channel and `Cf` does not reach them —
measured at that cut, the same astral-only encoder got 2048 bytes through at
`MAX_PATH_FIELD_CHARS`, against a channel optimum of 2390. The
scrub is now the union of `Cf` and `Default_Ignorable_Code_Point`, which is the
property meaning "renders as nothing": 170 and 4174 code points, overlapping in
138, neither a subset of the other, so scrubbing either alone leaves a channel
open.

That union was still not the whole class, and the reason is the same one a third
time: both properties mean "invisible FORMATTING", while what this fence defends is
narrower and more literal. Sixteen non-ASCII WHITESPACE code points sat outside
both, together with U+2800 BRAILLE PATTERN BLANK and U+2D7F TIFINAGH CONSONANT
JOINER, which belong to no ignorable class at all — an 18-symbol alphabet at 4.17 bits
per unit, so 2135 bytes at `MAX_PATH_FIELD_CHARS` — a capacity of the same ORDER as
the variation-selector channel's 2390, not the same figure. (An earlier draft said
"4 bits per unit, 2048 bytes … the same capacity": a floor and an encoder measurement
presented as a channel optimum, which is the two-bases error this entry withdraws
further down and was still making here.) 0.4.1's ASCII collapse had given it none. All eighteen are scrubbed. Measured after:
exactly ONE whitespace code point survives, `U+0020`, kept because a path may
legitimately contain a space — disclosed on the function rather than defended, since
runs of spaces remain a low-rate channel.

### The residual

Five cuts each read as closure and none of them was. The sixth review measured why
none of them could be, and that is now written on the function instead of a sixth
claim: **`safePathField` narrows the channel and makes tampering visible as `?`; it
does not eliminate the channel.**

What cannot be removed, and why it is structural rather than an oversight:

- **Combining marks.** 1,794 nonspacing marks survive, and must: `café` in NFD, a
  Devanagari conjunct and a Thai stack are all mark sequences, and a path that loses
  them is precisely the defect this release exists to fix. The capacity is per UTF-16
  UNIT, because that is what the budget slices: 1,069 of those marks are BMP and 725
  are astral at two units each, giving 10.06 bits per unit — **5,152 bytes at
  `MAX_PATH_FIELD_CHARS`**. Compared on that same basis — one alphabet, one
  budget — everything this fence REMOVES is 6,347 code points: 169 BMP, 4,130 astral
  and 2,048 lone surrogates. That alphabet does not compose freely — a high surrogate
  followed by a low one is a PAIR, already counted among the astral entries — so the
  capacity is counted over an automaton that forbids that one juxtaposition, giving
  10.59 bits per unit and **5,420 bytes**: slightly MORE than the 5,152 that survives.
  Four earlier drafts each compared on a different basis and each was wrong. The first
  ranked 5,152 against "2,048 each", a figure a naive encoder ACHIEVED rather than a
  capacity. The second ADDED three channel capacities — 1,681 (TAG) + 2,390 (variation
  selectors) + 867 (blank symbols) = 4,938 — which is not a quantity any input can
  carry: three alphabets used together are one alphabet at one budget. The third swept
  every code point but SKIPPED the surrogate range, and reported 4,299 removed and
  3,878 bytes — under which the residual came out larger; the test written to police
  that figure carried the same skip, so it confirmed the sentence instead of catching
  it. A per-channel figure has no settled
  alphabet to be computed on either — the TAG channel is 95 printable, 96 with CANCEL
  TAG, or the 128 code points this fence actually removes. 5,152 is itself a LOWER
  bound: marks, homoglyphs and runs of `U+0020` are independent channels an encoder may
  use together. The test
  meant to police these figures had encoded the same error, and now derives every one
  of them from the shipped fence.
- **Homoglyphs**, for the same reason one level up: preserving the characters is what
  makes a path openable, and preserving them admits look-alikes.
- **`U+0020`.** Paths legitimately contain spaces, so runs of them remain a low-rate
  channel.

So the defensible statement is: *no invisible channel that costs a legitimate path
nothing to close.* Anything stronger — "no encoding channel survives", "nothing
invisible gets out" — is false, was claimed here four times, and is what let each cut
read as closure. A caller who needs elimination needs a different value, not a better
fence. Both disclosed figures are re-derived from the shipped fence by a test that
reads `src/render_fence.ts` and fails if the sentence there disagrees, so the DOCBLOCK
cannot drift from the code. This changelog is not covered by that test and is kept in
step by hand.

`U+2026` is scrubbed too, so the truncation marker cannot be forged by the
value. Homoglyphs still survive by design — the character is genuinely in the path, and
scrubbing it would break the copy-paste this fence exists to make possible — but the
zero-width and invisible formatting characters (U+00AD, U+180E, U+200B, U+2060,
U+FEFF) no longer do, because every one of them is `Cf`. A path containing one is
rendered with a `?` in its place and will not round-trip; that is the deliberate
trade against a path that reads as one thing and is another.

URL sites deliberately keep `safeField`: an invalid URL is echoed back to be
recognized, and collapsing an invisible character to `?` makes the cause visible
rather than hiding it. That argument covers the diagnostic arm and NOT the two live
URLs a human is told to open — the hosted checkout link and the device-flow
`verificationUri` — where an IDN authority is mangled to `?` and becomes a link that
looks actionable and opens nothing, which is the same defect class this release
closes for paths. Measured. Not fixed here: it needs a URL-class fence rather than the
path one, and percent-encoded URLs (the common case) are pure ASCII and unaffected.
Tracked separately.

### Guards

- The call-site sweep pins which FENCE a budget is paired with, not the budget
  alone, so a path budget can only be rendered through the path fence.
- The persist sweep proves CONTAINMENT — the call inside a try whose catch carries
  the wrapper — where it previously matched a 400-character window, in which an
  unwrapped call could borrow a neighbor's wrapper.
- A new sweep ENUMERATES every occurrence of a caller-chosen value outside a fence and
  pins the count per file. STATED LIMIT: it is a named-value guard, not taint analysis
  — it knows five identifiers (`keyPath`, `secretFile`, `savedTo`,
  `localCacheResidual`, `SAIHM_HOME`), so a sixth env-derived name still ships green. Both other sweeps key on fence CALL SITES, so an unfenced value
  was invisible to them — which is how three of these sites shipped with no fence at
  all. Two earlier cuts
  of it were evaded in review: matching `${…}` could not see `'literal' + value`,
  and matching any line carrying a string literal missed a line break moved inside
  one expression — measured at the time, that gate discarded 26 of roughly 40
  occurrences then in `src/` before any fence reasoning ran. The exact denominator is
  no longer derivable — the gate is deleted and `src/` has moved on — and the two
  surviving records disagree (39 against 40), so neither is quoted as exact. Counting occurrences asks nothing about how a render looks,
  which is the only property the author of a render does not choose.
- The control and bidi classes are DERIVED from Unicode rather than listed, and the
  budget matcher, the fence order and the truncation boundary are each pinned by a
  mutation that goes red. A non-ASCII path is now driven through a REAL call site:
  every previous path fixture was ASCII, so a one-token change of a value's class
  restored the headline defect with the whole suite green.
- **The sweeps read the TypeScript AST rather than a hand-written lexer.** Four
  consecutive hostile-review rounds found the same defect in them and never the same
  spelling of it: a `//` comment containing `/*` blanked 55 lines of `client.ts`;
  `safeField (x, y)` with one space hid a call site; a generic's comma hid a budget
  from a scan that could not cross it; `async prune()` hid a persist-reaching method
  from a pattern written for a two-space indent; and a regex literal after a keyword
  reopened the phantom block that the regex-literal handling had been added to close.
  TypeScript is not a regular language, so every regex approximation of it has an
  unbounded supply of near-miss spellings, and closing the measured one leaves the
  class open. The compiler's own parser now decides what is a comment, a string, a
  regex literal, a declaration and a call. The comment stripper, the guard that
  policed it and the two tests that policed that guard are all deleted — there is
  nothing left for them to police.
- **The sweeps match on SYMBOLS, not names.** The AST rewrite killed the lexical
  evasions and left a simpler one: every sweep still recognized its subject by the
  name at the call site. Measured, all four — `import { safeField as fence }` and
  `const fence = safeField` each hid a caller-actionable path behind the
  ASCII-collapsing fence at a path budget with the whole suite green; a receiver alias
  hid an unwrapped persist-reaching call; and `s['keyPath']` was not an occurrence at
  all to the one sweep whose whole job is catching a value rendered with no fence. A
  name is a spelling too. The sweeps now build a `ts.Program` and ask the type checker
  which DECLARATION a call reaches, so an alias resolves to the thing it aliases.
- The structured-field sweep's subject is `structuredContent` itself rather than the
  `ok` helper that usually writes it, because a handler returning the object directly
  emitted a whole family of endpoint-chosen keys with nothing going red.
- Containment is read from the tree too, in both sweeps that need it: the enclosing
  `try` whose TRY BLOCK holds a persist-reaching call, and the `registerTool` a
  structured field is emitted INSIDE. Both were positional before — "the nearest
  wrapper" and "the last registration above this line" — and both attributed
  correctly only because nothing had yet been written that they would attribute
  wrongly.
- The sweeps derive their file set from `src/` rather than naming files, and now
  RECURSIVELY: a module in a new subdirectory used to sit outside "every call site"
  with nothing going red. The budget matcher classifies a declaration structurally,
  by which identifiers reach its value, so the ten name and syntax
  heuristics it used to carry are gone; the shapes those made it fail loudly on now
  simply resolve.

### The rollback guard now survives a restart

The guard that refuses an out-of-date copy of a memory kept its high-water marks
in memory only, and `SAIHM_SEQ_STATE_PATH` — the one way to persist them — is not
among the four variables `server.json` declares. A registry-installed operator
therefore could not turn it on by any means, so in every stock install the guard
protected exactly one process and no restart, and the commitment fix that shipped
one commit earlier was armed for nobody across a restart.

- **Persisted by default under the MCP server**, at
  `dirname(defaultIdentityPath())/seq.<identity>.json`, mode 600. Derived from the
  IDENTITY's directory rather than the state directory, and scoped by identity:
  `SAIHM_STATE_DIR` deliberately does not relocate an existing identity file, and
  a mark file that moved while the identity stayed put would silently restart the
  count at zero — the same silent reset this change exists to close.
- **`SAIHM_SEQ_STATE_PATH` is now an override, not a switch.** Unset means "the
  default location", not "no persistence". Constructing `SaihmProClient` directly
  still writes nothing: the opt-in lives on the server's boot path, so a library
  embedding this client does not acquire a file in the caller's `$HOME`.
- **An unwritable DEFAULT path degrades to memory for the session** and says so in
  `saihm_status` (`seq-state=…  rollback-guard=memory-only-this-run`). An
  unwritable EXPLICIT path still throws — that one the operator named, so it is a
  configuration error. Failing `remember` over a file nobody asked for would
  report a cell the endpoint has already accepted as a failed write.
- **Concurrent processes on one home merge rather than clobber.** The file is
  rewritten whole with no lock, and one identity routinely sits behind several
  processes; a plain write dropped every mark the other process owned and handed
  back the sequence space the file exists to defend.
- **A file that cannot be READ is never overwritten.** The merge reads the file back
  before rewriting it, and that read shared a catch with the JSON parse. Absent and
  unreadable are not the same event: absent means there is nothing to merge, while
  unreadable means marks may be sitting there intact and unseen. Measured, a
  mode-600-turned-000 file holding two marks — in a writable directory — came back
  holding one, this session's. The read now fails closed, so an operator-named path
  raises the error and a defaulted one degrades to memory, and in neither case is the
  file touched. Absent, a directory, or a path whose parent is not a directory stay
  benign: none of them can be hiding marks. A present-but-unparseable file also stays
  benign, since there is nothing in it to preserve.
- **The degradation names what failed, not where it was caught.** A file that could
  not be read reported `unwritable`, sending an operator to check directory
  permissions for a file whose own mode was the problem.
- **A damaged or hand-edited file no longer resets the count to zero silently** —
  unreadable and unparseable states are distinguished from "not there yet", and
  `__proto__`, `constructor` and `prototype` keys are skipped.

**Only the sequence number is persisted. The commitment pin is not**, and that is
a deliberate limit rather than an oversight. Two sessions of the same identity can
legitimately seal different content at the same sequence number after a lost
response — that is measured, not hypothetical — so a persisted pin would leave one
of them with a permanent mismatch on a healthy cell until a human deleted a file.
**The claim this release makes is that rollback is closed across restarts, not that
equivocation is.** Detecting an equivocating endpoint across restarts needs a
design that survives concurrent venues, and a flag would have implied it was
solved.

Deleting a `seq.<identity>.json` file remains a supported recovery, and a machine
that holds the key but has no mark file — a second computer, or one whose file was
deleted — re-seeds from the live envelope over an AEAD-authenticated read rather
than restarting the count. Both are asserted against a real sealed envelope, since
against a mock that serves no envelope and enforces no monotonicity the write
succeeds either way and the assertion proves nothing.

### `share` now applies the same guard the read path does

`share` re-wraps the data-encryption key of whatever envelope the endpoint returns
and grants it to someone else. It validated that envelope with a local copy of
part of the read path — a structural decode, the agent binding, the cell id, and
`seq <` — and that copy never grew the commitment check the read path grew. So the
whole equivocation guard was absent from the one path whose output goes to a third
party.

The gap is reachable by an ordinary sequence, not a contrived one. A sequence
number legitimately repeats: a write the endpoint commits but whose response is
lost leaves the high-water mark unadvanced, and the next write reuses that number.
Both envelopes at that number are genuinely signed by the same identity, so
`seq <` is false for both and the endpoint could hand `share` whichever it
preferred. The superseded version was then re-wrapped to the grantee — who holds no
pin, no history, and no way to tell — while the sharer was told the share
succeeded.

`share` now routes the returned envelope through the same `openRow` the read path
uses, rather than through a partial reimplementation of it. The change is
subtractive: a duplicated guard is deleted and the canonical one is called. A guard
copied into a second site can be missing from one of them; a guard called cannot
be.

What the endpoint could do here was always bounded, and is stated so the fix is not
read as larger than it is: it could not forge an envelope, because the re-wrap
unwraps with the sharer's own key-encryption key and a forged wrapping does not
open. The exposure was replay of the sharer's own superseded versions.

Three error paths tighten as a consequence. An envelope this identity cannot open
now raises `undecryptable` from `share` rather than whatever the re-wrap threw; an
envelope that differs from the pinned commitment at an already-observed sequence
raises `stale_cell` where `share` previously succeeded; and because `share` now
observes, a session that only shares can surface a sequence-state write failure
that previously only `remember` and `recall` could reach. `share` also pins exactly
as a read does, so sharing a cell this session has not read establishes the same pin
a read would have.

### What persisting the marks broke, and what it did not

Making the rollback guard survive a restart changed the meaning of a test the rest
of the client was written against. `remember` decided whether to re-read a cell's
live sequence by asking whether it held a mark for it, and while marks lived only
in memory, "we hold a mark" and "we have seen this cell live in this run" were the
same set. Persisting them split those sets, and what follows is what fell into the
gap: the fixes in this release, and after them one documentation correction in
`README.md` that closes the same gap in prose.

**None of this reached a default install.** Persisting the marks at all was
opt-in on 0.4.x — `SAIHM_SEQ_STATE_PATH`, with no default anywhere in the client
— and the change that turns it on for every MCP server is in THIS release,
alongside the fixes below rather than ahead of them. Every item here needs a
marks file to exist, so on a published version that never wrote one, none of
them could occur. Checkable against the published tag rather than on trust:
`git show v0.4.1:src/client.ts` guards the assignment with `if (optSeqPath)`.

- **A mark that is BEHIND the endpoint is no longer trusted.** `remember` now
  re-reads a cell's live sequence on the first touch of that cell in a process,
  keyed on what this process has OBSERVED rather than on what is on disk. It does
  not take a second machine to get a mark that is behind: `remember` advances the
  mark only after the endpoint ACCEPTS, so a write the endpoint commits whose
  response is lost leaves the mark one short, and before marks persisted a restart
  cleared it. Writing at that sequence puts a second envelope where the endpoint
  already holds one — the equivocation `stale_cell` and the `share` guard exist to
  detect, produced locally, out of a defense. The persisted mark keeps its whole
  security value: it is a FLOOR, and a replayed older envelope still cannot drag a
  client backwards. What it no longer does is stand in for the live read. **Cost:
  at most one extra recall per updated cell per process** — the behavior before
  marks persisted, and discharged by any recall that already opened the cell,
  since opening a row IS a live observation. A session that recalls before it
  writes pays nothing. A cell already at the uint64 ceiling is exempt, because
  nothing the endpoint can serve could raise it and the outcome is
  `seq_exhausted` either way.
- **A marks failure after an accepted write now says the cell was stored.** It
  reached the operator as a bare filesystem error out of `saihm_remember`, which
  reads as a failed write — and the repair for a failed write is to send it again,
  spending a second sequence number on a cell that already holds the text.
- **A marks file that is valid JSON but not an object no longer takes every tool
  down.** `null`, `[]`, `7` and `"x"` all parse; the first threw from the
  constructor, so every SAIHM tool failed with `Cannot convert undefined or null to
  object`, naming nothing actionable. Now reported in `saihm_status` as
  `seq-state=malformed` — its own token, because the file is readable and
  well-formed and `unparseable` would send someone looking for a torn write.
- **A cell whose id is `__proto__`, `constructor` or `prototype` keeps its mark.**
  Those keys were written faithfully and skipped on load, so the mark round-tripped
  to nothing and the cell reset to sequence zero on every restart — the exact loss
  the skip was there to prevent. Nothing on that path is prototype-exposed, so the
  skip cost the mark and bought nothing.
- **A recall writes the marks file ONCE, not once per cell.** `observe` persisted
  per advancing mark and the write rewrites the whole file, so a recall of n cells
  performed n whole-file rewrites of a file that is itself O(n) — quadratic, on the
  first operation this package recommends anyone run.
- **An unreadable marks file no longer reports the guard as still persisting.**
  `saihm_status` performs no write, so checking it straight after a restart is how
  someone confirms the safeguard is intact — and in that window a file the next
  write cannot get past was reported as `rollback-guard=persisting`. `persisting`
  and `degraded` are deliberately not each other's negation, because an unparseable
  file IS a state persistence survives; an unreadable one is not, and it was being
  reported as though it were.

`README.md`'s configuration table and troubleshooting row for
`SAIHM_SEQ_STATE_PATH` described the DEFAULT location's behavior under the
variable that overrides it. A location you set is yours: if it cannot be written,
calls fail and name the path rather than falling back, so a safeguard you asked for
never goes quiet. Only the default degrades to memory for the session.

### Compatibility

The tool LIST does not change, and neither does the public API of `index.js`. SIXTEEN
narrower things do change, and one of them is that some error MESSAGES change — an
earlier draft of this section opened by claiming none did, which was wrong on three
boot messages and is corrected in its own bullet below. ONE is a regression for some inputs and is
marked as such below; two more are breaking without being regressions (the
`SaihmConfigError` class change and the generated types); the rest are fixes:

- **CLI and server output changes where it was wrong.** `join` AND `upgrade` ("Also
  written to" — both reach it through the same `checkoutUrlBlock`) and `free-join`
  ("Back up") - all on STDOUT, so a consumer capturing only `2>` sees none of them -
  now render a non-ASCII path correctly instead of
  replacing each non-ASCII character with `?`. The group/world-readable warning
  on `SAIHM_MASTER_SECRET_FILE`, which wrote the path to stderr with no fence at all,
  now renders it through the same one. That advisory is written from `bootFromEnv()`,
  which the server calls lazily on the first memory tool call, so it fires in the MCP
  server process too and not only under a CLI verb — an MCP-only deployment saw the raw
  path as well: a path carrying a newline can no longer
  forge a second line of warning text, and one carrying a control or format
  character shows `?` in its place.
- **Three lines that were rendered RAW at 0.4.1 are now fenced, and for some paths
  that is a regression.** Two are `saihm_join` TOOL-RESULT text — the pending-join
  note and "key file:" in the success text — and the third is the stderr
  advisory on a group/world-readable `SAIHM_MASTER_SECRET_FILE`, which fires in the
  MCP server process too and not only under a CLI verb, as the bullet above says. All three now
  carry this package's standing scrubs for the first time: `[`, `]` and `|` become
  `?` although all three are legal POSIX filename characters; whitespace other than
  the ordinary space, and every format or default-ignorable character, become `?`;
  and a path over `MAX_PATH_FIELD_CHARS` is truncated with a marker where it
  previously rendered whole. On those three lines 0.4.1 round-tripped such a path
  and this release does not. The trade is deliberate — two of the three were the lines a
  newline in `SAIHM_HOME` used to forge a counterfeit memory-recall banner through,
  and the third wrote an unfenced path to a terminal — but it is a trade, not a
  pure fix.
- **`saihm_join` and `free-join` no longer name a key FILE when there is none.**
  With the master secret supplied inline in `SAIHM_MASTER_SECRET_HEX`,
  `ensureSelfJoinIdentityEnv()` returned the string `(SAIHM_MASTER_SECRET_HEX)` in a
  field typed as a path, and three lines duly rendered it as one: `Back up
  (SAIHM_MASTER_SECRET_HEX)`, `key file: (SAIHM_MASTER_SECRET_HEX)`, and a
  doubled-parenthesis `key ((SAIHM_MASTER_SECRET_HEX))`. Each of those sites already
  carried the defect differently, and an earlier draft of this entry got that wrong:
  the free-join line DID carry a correct inline-secret branch that a truthy sentinel
  made unreachable, while `key file:` was unconditional and the pending-join line
  branched only on whether the key had just been created. Two of the three gain a
  branch here; one gets a reachable one. The return type is now `keyPath: string | null`, and those
  lines name the variable instead of pointing at a file that does not exist. That signature is
  MODULE-INTERNAL and no consumer can be holding it: `ensureSelfJoinIdentityEnv` is not in the
  barrel and `exports` has only `"."`. What reaches a consumer is the changed TEXT, not the type -
  an earlier draft told them to handle a `null` they cannot receive.
- **A configured but EMPTY secret is now an error instead of a silent switch to a
  different identity.** `bootFromEnv` guarded its self-join fallback on whether a
  secret VALUE was present rather than on whether one had been CONFIGURED, so a
  zero-byte `SAIHM_MASTER_SECRET_FILE` fell through to the default self-join identity:
  the process booted a different key while every backup line named the file the operator
  had configured. (`identityKeyFile()` did not exist at 0.4.1 — it is part of this fix, not of
  the defect it describes.) Reproduced end to end — the
  operator backs up an empty file and the only key to their memory is never named. It
  now raises `SaihmConfigError` naming the file. Anyone relying on an empty secret file
  as an opt-in to self-join must unset the variable instead. Two limits worth stating
  precisely: this covers a zero-byte FILE, never an empty VARIABLE — an empty
  `SAIHM_MASTER_SECRET_HEX` or `SAIHM_MASTER_SECRET_FILE` is treated as unset, on
  purpose, because a registry install UI emits exactly that from a blank optional
  field. A whitespace-only `SAIHM_MASTER_SECRET_FILE` is now named as such rather than
  read, where it previously failed with the value invisible in its own message.
- **An UNREADABLE self-join identity file now names the file and a remedy, not a bare errno.**
  The same new read that detects the zero-byte case has two failure arms, and only one of them
  was written. `ensureSelfJoinIdentityEnv()` re-threw Node's own error, so a permission or type
  failure surfaced as `EACCES: permission denied, open '<path>'` — and under `EISDIR`, whose
  message carries no path at all, with nothing identifying the file. At 0.4.1 there was no read
  here: the failure reached `bootFromEnv()`, which wrapped it as `SAIHM_MASTER_SECRET_FILE could
  not be read: <path>. …`. Moving the read earlier moved it out from behind that wrapper. It is
  now a `SaihmConfigError` reading `the self-join identity file could not be read: <path>
  (<errno>). Fix its permissions, or restore your backup of it — deleting it and running the join
  again mints a NEW identity, which starts an EMPTY memory.` Consumers matching the old text, or
  matching on `e.name === 'Error'` here, see a different string and `SaihmConfigError`. Match on
  the VARIABLE NAME, as elsewhere in this section — the bare errno this replaces could not be
  matched on at all.

- **A zero-byte self-join identity file is an error instead of an unrecoverable loop.**
  `ensureSelfJoinIdentityEnv()` treated any existing file as provisioned and set
  `SAIHM_MASTER_SECRET_FILE` to it itself, so the empty secret fell through to the
  guided-onboarding string — `No SAIHM memory yet on this device. Ask me to "Join
  SAIHM" first (the saihm_join tool) to create your free memory, then try again.` —
  which named no variable at all and pointed at the very verb that was looping, so
  every retry repeated. That string is also the one an agent keys on to trigger
  `saihm_join`, so this replaces a message some callers match on. It now names the self-join identity file and says what clears
  it, on the `saihm_join` and `free-join` paths — a plain memory-tool call under a
  zero-byte identity file still returns the unchanged guided string, which is correct:
  the subject here is the retry LOOP, and that is what is broken. It does NOT regenerate: this package writes that file atomically, so an empty one
  came from elsewhere, and minting a fresh identity over it is the silent switch to a
  different identity this section's empty-secret bullet exists to prevent.
- **`join` names the KEY FILE instead of an env var the caller may never have set.**
  The line was unconditionally `Keep SAIHM_MASTER_SECRET_HEX safe`, so the caller who
  reaches `join` to subscribe after `saihm_join` — key in a generated
  `free-identity.key`, no such variable set anywhere — was told to protect something
  that does not exist and never told the file that does. This is the same defect
  `free-join` fixed sixty lines away in the same module, in the copy nobody
  propagated to. Both verbs now resolve the key through one shared
  `identityKeyFile()` - exported from the module, NOT from the package - whose precedence
  mirrors `bootFromEnv`.
- **The `saihm_join` TOOL's key line changed wording in the ordinary case.** `Using your
  existing memory key (<path>).` is now `Using your existing memory key: <path>`, for every
  returning caller — including an ASCII path the fence leaves untouched. This is a TOOL result,
  not CLI output: the line lives in `joinPendingText`, which the CLI `join` verb never reaches,
  so an agent integrator matching on it is the audience for this bullet. The parenthetical went
  because a fenced value must not sit inside a delimiter it can itself close; the
  bullets above disclose only the scrubbing and the null branch. Match the prefix
  rather than the whole line.
- **`saihm_forget` tool-result text changes.** The erasure residual naming the local
  cache path moves from `safeField` at 256 to `safePathField` at
  `MAX_PATH_MESSAGE_CHARS`: a non-ASCII cache path renders correctly instead of as
  `?`, and the bound widens 33×. `forget` is a tool, not a CLI verb, so this is not
  covered by the CLI bullet.
- **`saihm_status` no longer parenthesizes the BFSI sub-scores.** The line read
  `bfsi=0.812 (R=0.900 M=0.700)` and now reads `bfsi=0.812  R=0.900  M=0.700`, which
  is the two-space `key=value` convention every other field on that line already
  used. `R` and `M` are raw endpoint-chosen strings — unlike `tier`, `custody` and
  `snapshotEpoch`, they are not resolved through a closed-set checker — and `)`
  survives every fence in the renderer, so an endpoint answering
  `0.900)  Renew at …  (ig` closed our parenthetical and spoke the remainder in the
  server's own voice. Anything parsing that line for the parentheses must key on the
  `R=` and `M=` labels instead — and note that `bfsi_R` and `bfsi_M` have no
  `structuredContent` counterpart (that channel carries `bfsi` alone), so the text
  line is the only place they appear.
- **`SAIHM_HOME` now also redirects the saved checkout URL.** `persistCheckoutUrl`
  resolves `SAIHM_STATE_DIR`, else `SAIHM_HOME`, else `~/.saihm`; 0.4.1 resolved
  `SAIHM_STATE_DIR`, else `~/.saihm`. `SAIHM_HOME` is the only directory variable
  `server.json` declares, so before this an operator who relocated it still had
  `checkout-url.txt` written under `~/.saihm` with no declared way to redirect it.
  If you set `SAIHM_HOME` and read that file from automation, its path moves from
  `~/.saihm/checkout-url.txt` to `$SAIHM_HOME/checkout-url.txt` — set
  `SAIHM_STATE_DIR` to the old location to keep it where it was. The identity file
  is NOT affected: `defaultIdentityPath` reads `SAIHM_HOME` alone, unchanged.
- **Tool failure text changes for marked filesystem errors.** The render change is
  uniform because `failText` is shared, but only a tool that reaches a MARKED site can
  produce one — `recall` through the sequence state and the recall cache, `remember`
  through the sequence state ALONE (both of its recall-cache calls sit inside catches
  that swallow, so no cache failure reaches its failure text), `join` through the
  self-join identity. An earlier draft said "every tool's", which
  overstates reachability. A failure
  naming `SAIHM_HOME`, `SAIHM_SEQ_STATE_PATH` or `SAIHM_RECALL_CACHE_PATH` is
  rendered through the widened path bound rather than cut at 256, so these messages
  get longer and stop mangling non-ASCII. Measured with a 400-character home, one
  such message goes from 257 to 437 characters — measured on `ENAMETOOLONG` from
  `mkdir` under a 400-character `SAIHM_HOME`, which is the shape the figure names. The
  CLI changes identically — its top-level handler renders through the same `failText`
  — so `free-join` under a 400-character `SAIHM_HOME` goes from 258 to 438 characters
  on stderr.
- **Four configuration errors that name a path or URL now throw
  `SaihmConfigError` rather than `Error`.** Three of the four keep a byte-identical
  message — the invalid `SAIHM_ENDPOINT_URL`, the unreadable
  `SAIHM_MASTER_SECRET_FILE` and the unreadable self-join identity file. The fourth
  is the malformed-secret pair described in the message bullet above, whose text
  changes as well, and which throws `SaihmConfigError` only when the secret came from
  a FILE (`SAIHM_MASTER_SECRET_FILE` or the self-join identity file) and a plain
  `Error` when it came from `SAIHM_MASTER_SECRET_HEX`, because only a path has a path
  to widen the render to. For the three that keep their text,
  `e.name`, `String(e)`, the first line of `e.stack`, `JSON.stringify(e)` and
  `Object.keys(e)` differ — the last two because `SaihmConfigError` carries TWO new
  enumerable own properties: `valueKind` (`'path'` or `'url'`), which is how the
  renderer knows which budget to widen to, and `name`, which a plain `Error` carries
  on its prototype instead. Measured: `Object.keys(e)` is `["valueKind","name"]`
  against `[]` for a plain `Error`. "Byte-identical" is a claim about `e.message`
  only: what the OPERATOR SEES changes, because these now render through the widened
  path/URL budget rather than 256. Measured, a long invalid `SAIHM_ENDPOINT_URL` goes
  from 257 to 2,305 characters — it is budget-capped, so that figure is exact. The unreadable
  secret file message is NOT capped, so it grows with the path and no single figure states it;
  an earlier draft gave one without naming its input. Code matching `/^Error: SAIHM_/` against one of them
  should match the message or `e.name === 'SaihmConfigError'` instead. The class is
  NOT exported — the barrel does not re-export it and `exports` has only `"."` — so
  `instanceof` is not available to consumers; `e.name` and the message are. Two further sites are NEW rather than reclassified (the
  configured-but-empty secret and the zero-byte identity file), and the whitespace-only
  `SAIHM_MASTER_SECRET_FILE` shape ALSO moves from a plain `Error` to
  `SaihmConfigError` under a new message — seven distinct configuration errors in all,
  raised from EIGHT construction sites, because the unreadable self-join identity file has one
  in the exported self-join helper and one in `bootFromEnv`, carrying different remediation
  text. Stated both ways because `grep -c 'new SaihmConfigError('` returns the second number.
  Configuration errors naming neither a path nor a URL still throw plain `Error`, as
  does a malformed `SAIHM_MASTER_SECRET_HEX`. `SaihmEndpointError` has always presented this shape.
- **A configuration error naming a URL now round-trips that URL.** The invalid
  `SAIHM_ENDPOINT_URL` message rendered through `safeField`, which maps every
  non-ASCII code unit to `?`, so an IDN endpoint came back as `SAIHM_ENDPOINT_URL is
  not a valid URL: m?nchen.example/rpc` — the operator's own configuration handed back
  unreadable, on the line that exists so they can fix it. Its BUDGET is widened to `MAX_URL_MESSAGE_CHARS` by this
  same release — disclosed under Budget above, so this is within-release ordering and
  not a claim about 0.4.1, which had neither the constant nor the function; only the CHARACTER policy was still the prose
  one, which is this release's defect class surviving inside the module that names it.
  It now renders through `safePathField` at the same budget. The line that decides is
  PROVENANCE, not the value's shape: a URL an ENDPOINT chose is attacker-capable and
  still collapses to ASCII, so `verificationUri` and the checkout URL are unchanged —
  there a mangled-but-visible URI is a failure the operator can see and report. This
  changes the RENDER only; `e.message` is untouched.
- **Three boot error messages change.** A malformed secret used to be reported
  against `SAIHM_MASTER_SECRET_HEX` whatever its actual source, so a corrupt self-join
  identity file produced `SAIHM_MASTER_SECRET_HEX must be canonical lowercase hex.`
  for a caller who had never set that variable. The message now names the source it
  read: `SAIHM_MASTER_SECRET_FILE <path>`, `SAIHM_MASTER_SECRET_HEX`, or
  `the self-join identity file <path>`. Two consequences for anyone matching on the
  text: `must be canonical lowercase hex` is now `must hold canonical lowercase hex`,
  which changes for EVERY source including `SAIHM_MASTER_SECRET_HEX`; and
  `must decode to >= 32 bytes` keeps its wording but gains a different prefix whenever
  the secret came from a file. Third, `SAIHM_MASTER_SECRET_HEX (or
  SAIHM_MASTER_SECRET_FILE) env var required (>= 64 hex chars).` is gone from the
  configured-but-empty path, replaced by the two messages in the empty-secret bullet
  above. Match on the VARIABLE NAME. That is the only remedy that
  works for all of them, and an earlier draft named `e.name` first without saying so:
  `e.name === 'SaihmConfigError'` holds only when the secret came from a FILE, because
  the `SAIHM_MASTER_SECRET_HEX` arm throws a plain `Error` — so the one source this
  bullet stresses is exactly the one that remedy misses.
- **Generated types for deep paths change:** `dist/render_fence.d.ts` loses
  `MAX_CHECKOUT_URL_CHARS` and gains `safePathField` plus four constants;
  `dist/client.d.ts` gains `SaihmConfigError`, `markPathBearing`, `isPathBearing` and
  `identityKeyFile`, and narrows `keyPath` from `string` to `string | null`;
  `dist/render_fence.d.ts` also gains `BLANK_SYMBOLS`. Those paths are not in `exports`, so importing them at runtime
  fails on every supported resolver; only a legacy `node10` typecheck or a bundler
  that ignores `exports` could have been reading them. `dist/index.d.ts` is
  byte-identical.

## [0.4.1] — 2026-08-28

- CLI: reject unrecognized arguments instead of starting a silent server.

## [0.4.0] — 2026-08-28

A minor for the new no-configuration join path and the render fence, which is the
larger theme of this release; the rest is correctness.

- `free-join` is a complete join needing no configuration.
- Every endpoint-chosen string is fenced before it reaches the agent, the
  remaining render sites are covered, and the agent's own arguments are named.
- The fence bounds the WORK, not only the output.
- CI now gates this package on push and pull request, not only at release.
- `forget` reports both halves when a local cache purge fails after erasure.
- A failed persist no longer leaves plaintext behind, nor fails a stored write.
- Persist refuses a planted path, and the file modes are pinned rather than left
  to the umask.
- The envelope commitment is pinned so two versions at one `seq` are
  distinguishable, and an in-flight recall can no longer undo a concurrent local
  write.

## [0.3.0] — 2026-08-02

Install correctness. The documented configuration now works as pasted, and the
server no longer announces the same `serverInfo.name` as the standards client.
No protocol, wire-format, or tool-surface change; the canonical eight tools plus
the `saihm_join` bootstrap affordance are unchanged. A minor rather than a patch
because `serverInfo.name` is a publicly announced identifier — anything keying on
it sees a different value.

### Fixed

- **Pasting the documented config into Cline silently installed nothing.** Cline
  allows an MCP server 1.5 seconds to complete `initialize`; `npx` cannot resolve
  and launch a package that fast, so the server missed the deadline on every
  attempt and Cline skipped it — logging to its own file but surfacing no error
  in the chat, so the tools simply never appeared. Measured against Cline CLI
  3.0.48: the documented block failed 4 of 4 runs, including one with a warm
  `npx` cache, and passed once `"timeout": 60` was present. The server itself was
  never at fault — spawned directly with a cold `HOME` it completes the handshake
  and enumerates all nine tools. Both `mcpServers` examples in `README.md` now
  carry `timeout`, with a note on why removing it breaks Cline specifically.
  Hosts that do not recognize the field ignore it.

### Added

- **`llms-install.md`**, agent-oriented install instructions covering the
  `timeout` requirement, verification without side effects, and the two facts a
  user must be told before `saihm_join` runs: it claims a limited free
  allowance, and `~/.saihm/free-identity.key` is the only copy of their key. Now part
  of the published tarball.

### Changed

- **`serverInfo.name` is now `saihm-pro`, was `saihm`.** The standards client
  `@saihm/mcp-server` also reports `saihm`, so two separately published packages
  were announcing one server name. Any directory, registry, or host that keys on
  `serverInfo.name` rather than on the package identifier could conflate them.
  No protocol, wire-format, or tool-surface change: the canonical eight tools
  plus the `saihm_join` bootstrap affordance are unchanged, and clients key their
  configuration on the `mcpServers` entry name, not on this field. Visible where
  a host displays the server's self-reported name. A handshake assertion now
  guards the value so the divergence cannot silently regress.

## [0.2.1] — 2026-07-28

First-run fix. No protocol, wire-format, or tool-surface change; the canonical
eight tools plus the `saihm_join` bootstrap affordance are unchanged.

### Fixed

- **A fresh install dead-ended on its very first tool call.** With no
  `SAIHM_ENDPOINT_URL` set — the state of every hand-written MCP config, e.g. a
  bare `npx -y @saihm/mcp-server-pro` — `saihm_recall`, `saihm_status`, and
  `saihm_remember` all failed with `SAIHM_ENDPOINT_URL env var required`, which
  never mentions `saihm_join`. The shipped `saihm_session_bootstrap` prompt
  makes this the first thing an agent hits, since it instructs a `saihm_recall`
  before anything else. 0.2.0 already carried the actionable _"Ask me to Join
  SAIHM first"_ message, but the endpoint check threw before execution could
  reach it.

  An unset `SAIHM_ENDPOINT_URL` now resolves to `https://saihm.coti.global/mcp`
  — the value `server.json` already declared as this variable's `default`, so
  code and manifest now agree and registry-driven and hand-written configs
  behave identically. Defaulting reaches no network by itself: boot still
  requires an identity, so an unconfigured agent gets the join hint *before* any
  request is made, and `saihm_join` still needs explicit human approval. Setting
  the variable to an explicit empty string remains a configuration error rather
  than a silent opt-in to the default.

- **Every remaining boot error was a bare env-var name.** All of them now carry
  a setup hint naming `saihm_join` for the free zero-config path and
  `SAIHM_ENDPOINT_URL` for a different operator: unreadable
  `SAIHM_MASTER_SECRET_FILE`, unreadable self-join identity file, missing master
  secret, non-canonical hex, and under-length secret. No secret material is
  interpolated into any message.

### Changed

- `server.json`: `SAIHM_ENDPOINT_URL` is now `isRequired: false`, matching the
  code, so registry clients stop prompting for a value that has a working
  default.
- README: the configuration table listed `SAIHM_ENDPOINT_URL` as required. It is
  now documented as optional with its default.
- `DEFAULT_ENDPOINT` is exported from the package root so an embedding consumer
  can reference the same constant.

### Notes

- Regression cover added for the genuinely-unset state. Every pre-existing
  self-join test pinned `SAIHM_ENDPOINT_URL`, so the suite was green while the
  real first-run path was broken; three new cases assert the unset, defaulted,
  and explicitly-empty behaviors, and pin `SAIHM_HOME` to a temp dir so a
  developer's own `~/.saihm` identity cannot mask a failure.

## [0.2.0] — 2026-07-28

Onboarding release. No protocol or wire-format change; the canonical eight
tools are unchanged.

### Changed

- **`saihm_join` is now registered by default (`SAIHM_SELF_JOIN` defaults on).**
  Previously it was opt-in via `SAIHM_SELF_JOIN=1`, which left a fresh install
  with no in-band way to start: every other path first requires a hand-generated
  64+ hex-char master secret, which an autonomous agent cannot produce for
  itself. Self-join generates and persists that identity on-device instead, so
  _"Join SAIHM"_ works out of the box. Set `SAIHM_SELF_JOIN=0` to restore the
  previous behavior — the tool is not registered and every self-join path is
  inert. `saihm_join` remains a one-time onboarding bootstrap affordance, not a
  ninth protocol tool.
- Boot with no master secret and no persisted identity now returns the
  actionable _"Ask me to Join SAIHM first"_ hint rather than the bare
  `SAIHM_MASTER_SECRET_HEX ... required` error. Opting out restores the
  original message.
- The free allowance is described consistently as a **free trial** for testing
  on real infrastructure — a fixed, one-time allowance, no card and nothing to
  cancel — matching `@saihm/mcp-server`.

### Added

- `server.json` manifest and an MCP registry publish step, so this package is
  discoverable in the MCP registry. Previously only the crypto-free
  `@saihm/mcp-server` was listed, and that package cannot activate an account.
- npm discovery keywords: `memory`, `sovereign-memory`, `free-tier`,
  `claude-code`, `claude-desktop`, `cursor`.

### Fixed

- The documented `free-join` command now uses `SAIHM_MASTER_SECRET_FILE` with a
  shown `openssl rand -hex 32` step, instead of an unexplained
  `<your 64+ hex master secret>` placeholder.

## [0.1.11] — 2026-07-19

### Added

- Opt-in delta recall cache (`SAIHM_RECALL_CACHE_PATH`) for faster session-start
  recall.

## [0.1.10] — 2026-07-10

### Added

- **`saihm_join` — self-serve activation from inside the agent.** Prompt your agent to _"Join SAIHM"_ and it activates a free, non-custodial memory allowance with no manual key handling: the agent generates its own identity seed on-device, persists it mode-600 under `~/.saihm/` (or `SAIHM_HOME`), and completes a one-time device sign-in that confirms a unique person. Off by default; opt in with `SAIHM_SELF_JOIN=1`. The master secret is generated locally and never leaves the process. This is an onboarding bootstrap affordance, not a protocol tool — the eight SAIHM tools remain the surface.
- **`saihm_recall` reads memories shared _to_ you.** The recall tool now accepts an optional sharer identity (`sharerPinnedAgentIdHashHex` plus the sharer's published identity record) and a `cellId`, routing to the recipient-side `recallShared` read (present in the library since 0.1.3) so tool-only agents — not just library callers — can open a cell another agent shared with them. It pins the sharer out-of-band, verifies the sharer and content signatures, and fails closed when there is no live grant. Own-memory recall is unchanged, and the tool count stays eight.

## [0.1.9] — 2026-07-06

### Added

- **Free tier — self-serve, non-custodial activation.** `npx -y @saihm/mcp-server-pro free-join` (with `SAIHM_TIER=FREE`) activates a free, limited memory allowance bound to your own key. A one-time GitHub device sign-in confirms a unique person; the provider token stays server-ephemeral and the client never holds it. `acquireFreeEntitlement()` exposes the same headless device flow to library callers, with an `onPrompt` callback for the user-code display.
- **`upgrade` subcommand.** `npx -y @saihm/mcp-server-pro upgrade [PRO|PRO_FAST|ENTERPRISE|ENTERPRISE_FAST]` prints a monthly checkout link bound to your identity; billing attaches to the same key, so every existing memory persists. `requestUpgradeUrl(tier)` for library callers.
- **Advisory free-tier usage nags** via the `onQuotaNag` client option — a non-blocking heads-up as usage approaches its limit (fired at most once per call type and threshold). It never blocks a call.

## [0.1.8] — 2026-06-30

### Added

- **Structured tool output.** `saihm_remember`, `saihm_recall`, and `saihm_status` now advertise an `outputSchema` and return matching `structuredContent`, so MCP hosts and agents get typed results instead of parsing prose.
- **`saihm_session_bootstrap` prompt.** A new MCP prompt (the `prompts` capability is now advertised) that tells an agent to load its SAIHM memory via `saihm_recall` at the start of a session.
- **`SAIHM_DISCOVERY_SOURCE`** (also `discoverySource` on `SaihmProClientOpts`) — an optional attribution tag (e.g. `"glama"`, `"mcp-registry"`) sent as `source` on self-onboard, so an operator can attribute a paid conversion to the install channel. Free-form; sanitized endpoint-side.
- npm `keywords`, README badges, and a `SECURITY.md` coordinated-disclosure policy (source tree only; not part of the published tarball) for discovery.

### Changed

- Depends on `@saihm/client-pro` >= 0.1.5 (was >= 0.1.2).

## [0.1.7] — 2026-06-28

### Changed

- **`join` now completes the endpoint's proof-of-possession challenge before requesting a checkout link.** It fetches a server challenge and signs it with the in-process ML-DSA-65 secret key — the same challenge/response the self-onboarding path already performs — so the hosted checkout is cryptographically bound to the caller's own identity. Required by the current `/api/stripe/checkout` contract.

## [0.1.6] — 2026-06-25

### Changed

- Reproducible publish: regenerated lockfile and removed a stray formatter config. No API changes.

## [0.1.5] — 2026-06-25

### Added

- **Runnable stdio MCP server.** The package now ships a `saihm-mcp-server-pro` bin (run via `npx -y @saihm/mcp-server-pro`) that exposes the eight SAIHM tools (`saihm_remember`, `saihm_recall`, `saihm_forget`, `saihm_status`, `saihm_share`, `saihm_revoke_share`, `saihm_governance_propose`, `saihm_governance_vote`) over `SaihmProClient`. Point any MCP host (Claude Desktop, Claude Code, …) at it.
- **Self-onboarding (paste once, never re-paste a token).** With `SAIHM_AUTH_HEADER` unset, the server proves control of your identity via the endpoint's ML-DSA challenge/response and mints + auto-refreshes its own short-lived access token from the master secret. A static `SAIHM_AUTH_HEADER` is still honored verbatim.
- **`join` subcommand.** `npx -y @saihm/mcp-server-pro join` prints a checkout link bound to your identity, for self-serve subscription from the command line.
- **`SAIHM_MASTER_SECRET_FILE`** — read the hex master secret from a mode-600 file instead of `SAIHM_MASTER_SECRET_HEX` (keeps the root seed out of a synced MCP config); takes precedence when both are set.

### Changed

- Depends on `@saihm/client-pro` >= 0.1.2 (adds `signChallenge`) and adds `@modelcontextprotocol/sdk` + `zod`.

## [0.1.3] — 2026-06-24

### Added

- `recallShared(grant)` — read a cell another agent shared **to** you (the recipient side of `share`). Pins the sharer's `agentIdHash` out-of-band, verifies the sharer's signature and the cell's content signature, and fails closed (returns `null`) when there is no live grant — e.g. after the sharer revokes the grant or crypto-shreds the cell. `KeySubstitutionError` is re-exported so callers can `instanceof`-handle a sharer key-substitution.
- `repository` metadata linking the package to its source.

## [0.1.0] — 2026-06-22

Initial public release.

- `SaihmProClient` — production thin-client for SAIHM non-custodial memory. Seals every cell client-side via [`@saihm/client-pro`](https://www.npmjs.com/package/@saihm/client-pro) (ML-DSA-65 identity, per-cell AES-256-GCM DEK wrapped under a client KEK, ML-KEM-768 authenticated sharing) and POSTs opaque ciphertext to the blind SAIHM `/mcp` endpoint. The master secret, KEK, and plaintext never leave the process.
- API: `remember`, `recall`, `recallOne`, `forget`, `status`, `share`, `revokeShare`; `bootFromEnv()`; getters `agentIdHash`, `identityRecord`.
- Endpoint hardening (HTTPS-only; loopback `http` permitted for local dev), signed monotonic anti-replay sequencing with optional mode-600 persistence, and a fully typed `SaihmEndpointError` surface.

[0.19.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.19.1
[0.19.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.19.0
[0.18.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.18.0
[0.17.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.17.0
[0.16.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.16.0
[0.15.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.15.0
[0.14.4]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.14.4
[0.14.3]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.14.3
[0.14.2]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.14.2
[0.14.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.14.1
[0.14.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.14.0
[0.13.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.13.0
[0.12.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.12.1
[0.12.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.12.0
[0.11.2]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.11.2
[0.11.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.11.1
[0.11.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.11.0
[0.10.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.10.0
[0.9.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.9.0
[0.8.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.8.0
[0.7.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.7.1
[0.7.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.7.0
[0.6.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.6.1
[0.6.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.6.0
[0.5.3]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.5.3
[0.5.2]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.5.2
[0.5.1]: https://github.com/SAIHM-Admin/saihm-mcp-server-pro/releases/tag/v0.5.1
[0.5.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.5.0
[0.4.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.4.1
[0.4.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.4.0
[0.3.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.3.0
[0.2.1]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.2.1
[0.2.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.2.0
[0.1.11]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.11
[0.1.10]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.10
[0.1.9]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.9
[0.1.8]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.8
[0.1.7]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.7
[0.1.6]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.6
[0.1.5]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.5
[0.1.3]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.3
[0.1.0]: https://www.npmjs.com/package/@saihm/mcp-server-pro/v/0.1.0
[Unreleased]: https://github.com/SAIHM-Admin/saihm-mcp-server-pro/compare/v0.19.1...HEAD
