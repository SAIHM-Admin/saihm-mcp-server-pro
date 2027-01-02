# SAIHM capabilities

What `@saihm/mcp-server-pro` 0.19.1 offers, by what you want to do, with the exact names. The
[reference](./REFERENCE.md) has more.

An input or output belongs to the tool above it. SAIHM's files are in `SAIHM_HOME`, `~/.saihm` by
default; those marked *feed* are in its `tenants` folder, under your full agent ID. In a file name,
`<id>` is the first 16 characters of your agent ID. A command acts on the key in `~/.saihm`, unless
the terminal it runs in has your AI client's SAIHM settings
([details](./REFERENCE.md#commands-you-run-in-a-terminal)).

## Save

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_remember` | Saves a memory, encrypted on your machine before it is sent |
| input | `content` | The text to save |
| output | `cellId`, `seq` | The memory's id and its version number |
| output | `commitment`, `commitmentHash` | The fingerprint of this version, for comparing copies. The second name is the older one for the same value |
| output | `at`, `shardId` | When the service stored it, and the service's own id for it |
| setting | `SAIHM_AUTO_SAVE` | `1` tells your agent to save as you go, and to say so each time, as a set-up made by `add-client` or with the README's blocks has it; `ask` tells it to offer that first; at `0`, SAIHM's instructions say nothing about saving. Not set: what your join set in `join-settings.json`, or else as with `0`. Read when the server starts |

## Find

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_recall` | Finds your memories and decrypts them on your machine. With no input, it lists them by first line and reads none |
| input | `query` | Words the memory must hold, in any order and case. Put a phrase in double quotes to find exactly that |
| input | `cellId` | Reads this one memory |
| input | `loadAll` | Loads every memory, whole |
| input | `listOnly`, `after` | Lists the version of each memory without reading any; `after` asks for the next page, and alone for the next page of the list by first line |
| output | `count`, `memories` | How many memories it returns, and each one's `cellId`, `seq`, `plaintext` and `commitment`. A memory shared with you adds `sharer`, `owner` and, when the service sends it, `grant` |
| output | `found` | With `cellId` alone: whether there is such a memory |
| output | `searched`, `words` | With `query`: how many memories were searched; and where none holds all of several words, how many hold each `word`, as `memories` |
| output | `complete`, `missing`, `reason` | With `query` or `loadAll`: whether every memory was looked at, and if not, how many were not and why. The `note` says it in words, with what to do next |
| output | `needNewer` | With `query`, `loadAll`, no input or `listOnly`: how many more memories you have that only a newer version of SAIHM can read, when the service says so. No other number counts them. The `note` says it in words (`listOnly` has none) |
| output | `localCopyWarning` | Once, and only when the copy on this device could not be saved, or may still hold an erased memory: which file, what that costs and what to do. The answer is complete |
| output | `mode`, `note`, `total`, `notLoaded` | With no input: `first-lines`, what to do next in plain words, how many memories you have, and how many of them this device has not loaded in their current version |
| output | `firstLines`, `next` | With no input: each memory's `cellId`, `seq` and `firstLine`, or `copy` (`none` or `older`) where there is no line to show, with `profile` where the older version was a profile; and the `after` for the next page. A search names here a profile that the list could not show |
| output | `cells`, `next` | With `listOnly`: each memory's `cellId`, `seq` and `commitment`, and the `after` for the next page |
| command | `export-memories` | Saves all your memories to one new file, as plain text, for you and for other programs. It asks before it reads any from your plan's allowance, unless you add --yes |
| output | `servedBy`, `asOf` | Where the answer was served, and the time it reflects |
| setting | `SAIHM_RECALL_CACHE` | `0` makes no copy of your memories on this device, and deletes the one kept there earlier, except a file you named with `SAIHM_RECALL_CACHE_PATH`: that one stays until you delete it ([steps](./README.md#how-it-works)) |
| setting | `SAIHM_RECALL_CACHE_PATH` | Keeps that copy in the file you name. One made elsewhere before stays until you delete it |
| file | `recall.<id>.sealed.json` | That copy, encrypted under a key derived from yours |

## Edit

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_remember` | With a `cellId`, saves a new version of that memory. When a newer version than the one `baseSeq` names has been saved, the edit is refused and nothing is saved |
| input | `cellId` | The memory to edit. Read it first |
| input | `baseSeq` | The `seq` your read of the memory showed: pass it with every edit. Left blank, the edit starts from the newest version the session read or saved, and agents that share the session count as one |
| output | `sharesReissued`, `sharesNotReissued`, `sharesIncomplete` | How many of its shares were moved to the new version, how many were not and need `saihm_share` again, and whether some were not checked |
| setting | `SAIHM_SEQ_STATE_PATH` | Keeps the file below in another place |
| file | `seq.<id>.json` | The newest version number seen of each memory, so that an older version is refused |

## Share

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_share` | Lets one other agent read one memory |
| input | `cellId` | The memory |
| input | `recipientRecordFile` | The full path of the file the recipient's `identity-record` command wrote |
| input | `recipientRecord`, `recipientPinnedAgentIdHashHex` | Or the record itself (`mldsaPubKey`, `mlkemPubKey`, `mlkemPubKeySelfSig`) and the recipient's agent ID |
| input | `scope`, `expiryEpoch` | Leave `scope` blank: a recipient can only read. `expiryEpoch` ends the share, in whole hours since the UNIX epoch |
| tool | `saihm_revoke_share` | Ends a share for every later read |
| input | `cellId`, `recipientHex` | The memory and the recipient's agent ID, all 64 characters, as in their record |
| tool | `saihm_recall` | Reads a memory shared with you, or lists them |
| input | `sharerPinnedAgentIdHashHex`, `cellId` | The sharer's agent ID, as the sharer gave it to you, and the memory |
| input | `sharerRecord` | Optional: the sharer's record (`mldsaPubKey`, `mlkemPubKey`, `mlkemPubKeySelfSig`), checked against that agent ID |
| input | `sharesOnly`, `after` | Lists every memory shared with you, a page at a time, where the service offers it |
| input | `shareEntries` | Adds the `entries` to `shareStates` |
| output | `shared`, `sharedTruncated`, `sharedKept`, `sharedTotal` | The shares made to you, as the service reports them: the 16 newest beside a search or `loadAll`; with no input, all of them when there are 8 or fewer, and otherwise the `note` says that there are more; none with `cellId` or `listOnly`. Each has `sharer`, `cellId`, `scope`, `expiryEpoch` and `verified`, which is always false here, since only reading the memory checks it. Whether the list was cut, which end was kept, and how many there are; `sharesOnly` lists them all |
| output | `next`, `total`, `sharedSkipped` | With `sharesOnly`: the `after` for the next page, the service's count, and how many were too long to list |
| output | `shareStates` | With `SAIHM_EVENTS=1`: `since`, `complete`, `asOf`, `stopped`, `startedAt`, `counts` (`live`, `stale`, `ended`, `erased`) and `entries`, each with `sharer`, `cellId`, `status`, `grant`, `scope`, `expiryEpoch`, `seq`, `commitment`, `senderVerified`, `endedAt`, `endedBy` and `copiesInvalidBefore` ([meaning](./REFERENCE.md#following-shares-optional)) |
| command | `identity-record` | Writes your public identity record, for someone who shares with you |
| file | `saihm-identity-<id>.json` | That record, when you name a folder for it |
| setting | `SAIHM_EVENTS` | `1` follows shares made to you, and changes to your own memories, as they happen, where the service offers it |
| setting | `SAIHM_SHARE_MAP_STORE` | `off` keeps the place reached in memory only |
| file | `share-states.json`, `feed-state.json` | Feed: the shares made to you, for other programs, and the place reached |
| file | `changes.ndjson`, `changes.ndjson.1` | Feed: the new versions of your memories, for other programs, and the file before it |
| file | `feed.lock` | Feed: which process writes these files |

## Erase

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_forget` | Erases one memory for good by destroying its key, or up to 20 in one call. With `SAIHM_ERASE_CONFIRM` switched on, and where your AI app can show a question, SAIHM first shows you which memory it is, and erases it only when you type the word ERASE. The answer opens with ERASED, NOT FOUND, NOT YET ERASED or NOT CONFIRMED, or with KEPT when SAIHM left the memory alone, as when you did not confirm |
| input | `id`, `cellId` | The `cellId` of the memory, under either name |
| input | `ids` | The `cellId` of each, for up to 20 memories and one question |
| output | `outcome` | The words the answer opens with, and what to do next |
| output | `complete`, `destructionAnchor` | True when the service confirmed the erasure, with the id of its record of the key's destruction |
| output | `reason` | Why `complete` is false, when the service says: `not-found` or `not-attested` |
| output | `sharesPurged` | How many of its shares were removed with it |
| output | `results` | With several memories: what became of each, with its `cellId`, `outcome`, `complete`, `reason`, `sharesPurged`, `epoch`, `at`, `destructionAnchor`, `localCopyWarning`, `feedWarning`, and on one that was kept or failed its `error` (`code`, `status`, `message`). `complete` beside it is true only when every one is erased |
| output | `epoch`, `at` | When, in whole hours since the UNIX epoch, and as a time |
| output | `localCopyWarning` | Only when the copy in use could not be cleaned: which file may still hold it |
| output | `feedWarning` | Only when the erasure feed's line could not be written |
| setting | `SAIHM_ERASE_CONFIRM` | `1` has SAIHM ask you before it erases a memory, where your AI app can show a question, as a set-up made by `add-client` or with the README's blocks has it. `0`: it erases when your agent asks, as a job that runs on its own needs it. Not set: what your join set in `join-settings.json`, or else as with `0`. Read when the server starts |
| setting | `SAIHM_ERASURE_FEED` | `0` writes no erasure feed and no `changes.ndjson` |
| setting | `SAIHM_ERASURE_FEED_DIR` | Keeps the feed files in another folder |
| file | `erasures.ndjson`, `erasures.ndjson.1` | Feed: the erasures made on this device, and with `SAIHM_EVENTS=1` those made elsewhere, so that other programs drop what they made from a memory; and the file before it |

## Check status

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_status` | Shows the identity and plan in use, and how much is stored and shared |
| output | `agentIdHash` | Your agent ID |
| output | `clientVersion` | The version of this package that answers |
| output | `tier`, `plan` | The plan the service reports, and the one this client signs in on: its `tier`, `from` (where it was found) and a `note` when it ended or needs attention |
| output | `enterprise` | On a company Enterprise plan: its `periodEnd` |
| output | `activeShardCount`, `activeSharingContracts` | How many memories are stored, and how many shares you have given |
| output | `allowance` | How much of your plan's allowance is used, as far as the service has said it in this session: `saves`, `reads` and `shares`, each with `used`, `limit` (null when there is none, or when the service has only said that it is used up) and `usedUp`; null for what it has not said yet |
| output | `otherKey` | A SAIHM key in `SAIHM_HOME` or `~/.saihm` other than the one in use, whose memories are not shown: its `agentIdHash`, and the `folder` it is in; or null |
| output | `custody`, `snapshotEpoch` | Who can open your memories, as the service states it, and the service's clock in whole hours since the UNIX epoch |
| output | `maxMemoryBytes` | The longest text one memory holds, in bytes: one for each character of plain English. Null with another service, whose limit is its own |
| output | `features` | What the service offers this identity. This client adds `token` to `warmStart` |
| output | `eraseQuestion` | Whether SAIHM asks you before it erases a memory: `SAIHM_ERASE_CONFIRM` is on, and this AI app can show a question |
| output | `erasesUnanswered` | How many memories this session kept because nobody answered the question before their erase |
| output | `autoSave` | What `SAIHM_AUTO_SAVE` is set to, by the app or by your join: on, ask or off, or unrecognized for a value that counts as `0`. Absent where neither sets it |
| output | `seqStateDegraded` | Why the file `seq.<id>.json` could not be used, or null |
| output | `oldRecallCopy` | What became of a copy found after a start: an unencrypted one that a version before 0.16.0 left or, with `SAIHM_RECALL_CACHE=0` and from the first search, list or save on, the one kept earlier. Or null |

`saihm_remember`, `saihm_recall`, `saihm_forget` and `saihm_status` also return these:

| Kind | Name | What it does |
|---|---|---|
| each output | `error` | On a failed call: its `code` (see [Error codes](#error-codes)), `status` and `message`, the text of the answer |
| each output | `timing` | When the service sends it: `serverMs`, `totalMs` and `admission` |
| each output | `saving` | Once, in the first answer after a start with no SAIHM identity: what your agent is told about saving, as `SAIHM_AUTO_SAVE` says. And, with that setting at `1` or `ask`, from four fifths of your plan's saves on, one time in each session in which it saves: how many are used |

## Sign in and pay

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_join` | Starts your free memory, with one approval in a browser |
| input | `newIdentity` | True once you have said that you want a new, empty memory |
| command | `start` | Sets SAIHM up in one run, at your terminal: you sign in once with Google, Microsoft or GitHub, it adds SAIHM to the AI apps it finds on this computer after your yes, and it saves a first memory and reads it back. A key you have from before is offered first |
| command | `free-join` | Starts your free memory from a terminal |
| command | `upgrade` | Prints a checkout link for the key you have: `PRO` or `PRO_FAST`, also to renew a plan that ended. With an agent ID, or its first 16 characters, after the plan, it creates no checkout for another key |
| command | `join` | Prints a checkout link for the plan your settings name |
| command | `identity-record --create` | Creates an agent's key for a company Enterprise plan, then writes its record |
| command | `export-identity` | Writes your identity to a file, to take to another machine |
| setting | `SAIHM_SELF_JOIN` | `0` removes `saihm_join`; a key file then has to be named in the settings, with the plan (`SAIHM_MASTER_SECRET_FILE`, `SAIHM_TIER`) |
| setting | `SAIHM_MASTER_SECRET_FILE`, `SAIHM_MASTER_SECRET_HEX` | The file that holds your key, or the key itself |
| setting | `SAIHM_IDENTITY`, `SAIHM_IDENTITY_PASSPHRASE` | The two values `export-identity` writes |
| setting | `SAIHM_TIER`, `SAIHM_PAYMENT_METHOD` | Your plan and how it is paid. On the free plan, the default while self-join is on, SAIHM finds a plan paid by card or M-PESA |
| setting | `SAIHM_UPGRADE_TIER` | The plan for `upgrade` when the command names none |
| setting | `SAIHM_AUTH_HEADER` | A sign-in you already have, used as it is |
| setting | `SAIHM_SESSION_CACHE` | `0` keeps no sign-in between sessions |
| setting | `SAIHM_OLD_SIGN_IN_ADDRESS` | The one address where SAIHM signs in and erases as versions before 0.18.0 did: a test server, or a company's own gateway |
| setting | `SAIHM_DISCOVERY_SOURCE` | A word for where you found SAIHM, sent when it signs in |
| file | `free-identity.key` | Your key. Back it up: it is the only one. When `start` puts another of your keys in its place, after your yes, this one is kept beside it, with ".before" at the end of its name |
| file | `join-settings.json` | What the join that made this key set for every app here that uses it and does not say so itself: `SAIHM_AUTO_SAVE` and `SAIHM_ERASE_CONFIRM`. Yours to edit |
| file | `identity-<id>-<time>.env` | What `export-identity` writes, in the `exports` folder |
| file | `plan.<id>.json`, `signin.<id>.json` | The plan SAIHM found, and the sign-in kept for the next session |
| file | `session.<id>.json` | The sign-in kept by versions before 0.18.0, or for the address `SAIHM_OLD_SIGN_IN_ADDRESS` names |
| file | `upgrade.<id>.pending` | Says when `upgrade` last printed a link here |
| file | `enterprise.<id>.json` | Marks a key made for a company Enterprise plan |
| file | `checkout-url.txt` | The last checkout link printed |

## Set up your AI clients

| Kind | Name | What it does |
|---|---|---|
| command | `add-client` | Adds SAIHM to another AI client on this computer, with the identity you already use, or says what to add. A new entry has SAIHM ask you before it erases a memory, where that client can show a question; one that is there keeps what it has |
| client | `claude`, `claude-desktop`, `cursor`, `codex`, `gemini`, `antigravity`, `copilot`, `cline`, `vscode` | The clients `add-client` knows. VS Code reads the settings file of the Copilot CLI, so `vscode` and `copilot` write the same one. The ChatGPT desktop app reads Codex CLI's, so `codex` serves both |
| command | `--version`, `-v` | Prints the version |
| command | `--help`, `-h`, `help` | Lists the commands |
| prompt | `saihm_session_bootstrap` | *Load SAIHM memory*: lists your memories at the start of a session, then reads the ones it needs |
| prompt | `saihm_configure` | *Configure SAIHM memory*: asks for your goals and saves them as a profile your sessions apply |
| setting | `SAIHM_ENDPOINT_URL` | The service to use. The default is `https://saihm.net/mcp` |
| setting | `SAIHM_HOME`, `SAIHM_STATE_DIR` | The folder your key and SAIHM's files are in, and one for `checkout-url.txt` alone |
| setting | `https_proxy`, `HTTPS_PROXY`, `no_proxy`, `NO_PROXY` | The proxy to go through, and the hosts to reach without it |
| setting | `SAIHM_EPHEMERAL_HOME` | `1` says that the home folder is temporary, or that later jobs can reach it; `0` says that it is kept and yours alone |
| setting | `CLAUDE_CODE_REMOTE`, `GITHUB_ACTIONS`, `CI`, `JENKINS_URL`, `BUILD_ID`, `TF_BUILD`, `TEAMCITY_VERSION`, `CODEBUILD_BUILD_ARN`, `BUILDER_OUTPUT`, `bamboo_planKey` | Set by the host: they say the same as `SAIHM_EPHEMERAL_HOME=1` (`JENKINS_URL` together with `BUILD_ID`) |
| setting | `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `COPILOT_HOME`, `CLINE_MCP_SETTINGS_PATH`, `CLINE_DATA_DIR`, `CLINE_DIR`, `XDG_CONFIG_HOME`, `APPDATA` | Where `add-client` finds a client's settings, when they are set |
| setting | `SSH_CONNECTION`, `SSH_TTY`, `DISPLAY`, `WAYLAND_DISPLAY`, `WSL_DISTRO_NAME`, `SystemRoot`, `PATH`, `npm_execpath` | Set by the system and by npm: by them `start` knows whether this computer has a browser to open for you, where Windows is, whether your terminal knows the command `codex`, and how to get SAIHM ready for the first start of your apps |

## Keep a program's state

A program beside your agent can keep an encrypted snapshot of its state
([warm start](./REFERENCE.md#warm-start-optional)).

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_remember` | Stores a snapshot |
| input | `warmStart`, `token`, `coversThrough` | `put`, a random name for the payload file, and the place in `changes.ndjson` the payload covers |
| output | `snapshotId`, `createdAt`, `bytes`, `coversThrough` | The snapshot stored |
| tool | `saihm_recall` | Restores the newest snapshot, or lists them |
| input | `warmStart`, `token` | `latest` or `list`, and a random name for the payload file |
| output | `snapshot`, `snapshots` | The snapshot restored, or all of them: `snapshotId`, `createdAt`, `bytes` and `coversThrough` |
| tool | `saihm_forget` | Destroys a snapshot |
| input | `warmStart`, `snapshotId`, `token` | `delete`, the snapshot, and a random name for the call |
| output | `deleted` | True once it is destroyed |
| file | `put-<token>.bin`, `latest-<token>.bin` | Feed, in its `warm-start` folder: the payload to store, and the one restored |

## Take part in governance

| Kind | Name | What it does |
|---|---|---|
| tool | `saihm_governance_propose` | Reserved: it answers `governance_unavailable` for now |
| input | `scope`, `paramKey`, `proposedValue` | What the proposal is about |
| tool | `saihm_governance_vote` | Reserved: it answers `governance_unavailable` for now |
| input | `proposalId`, `approve` | The proposal, and your vote |

## Build with the library

`npm install @saihm/mcp-server-pro`, then use these on a client
([examples](./README.md#for-developers)).

| Kind | Name | What it does |
|---|---|---|
| export | `SaihmProClient` | The client |
| method | `bootFromEnv` | Makes a client from your settings: `SaihmProClient.bootFromEnv()` |
| method | `agentIdHash`, `identityRecord` | Values, not calls: your agent ID, and the public record others need to share with you |
| method | `remember`, `forget`, `status`, `share`, `revokeShare` | As the tools of those names do. `forget` erases one memory at once: only the tool asks first |
| method | `lookAt`, `sharedWith` | For a question of your own before an erase: one of your memories as it is now, and how many agents each is shared with, as far as the service says. `forget` with `version`, the `seq` you showed, then erases no other version |
| method | `countAsShown` | For a client made with `recallsCountAsShown` set to false, whose recalls you pass on: says which memories your reader was given whole, so that an edit may start from them |
| method | `recall`, `recallOne`, `recallShared` | Your memories, one of them, or one shared with you |
| method | `recallWithShared` | `recall`, with the shares made to you and how many memories were searched. With `parts` and `withinMs` it answers from the memories that are here by then, and says how many are not |
| method | `stopLoading` | Ends the reading that goes on after such an answer |
| method | `firstLines` | A page of your memories by first line, without reading any |
| method | `listVersions` | One page of your memories' versions, without reading any |
| method | `listSharesPage`, `listAllShares` | The shares made to you, a page at a time or all of them |
| method | `startShareEvents`, `shareStates`, `stopShareEvents` | Follow shares, as `SAIHM_EVENTS=1` does |
| method | `warmStartOffer`, `warmStartPut`, `warmStartLatest`, `warmStartList`, `warmStartDelete` | Snapshots held in memory, with no file |
| method | `acquireFreeEntitlement` | Starts the free memory, and gives your program the link and code to show |
| method | `claimFreeEntitlement` | Starts the free memory with a Google or Microsoft account that signs in on SAIHM's page, and gives your program the site and the number for that |
| method | `requestUpgradeUrl`, `requestCheckoutUrl` | The checkout link of `upgrade` or `join` |
| method | `plan`, `allowance`, `enterprisePlan`, `maxMemoryBytes`, `oldRecallCopy`, `seqStateDegraded`, `seqStatePersisting`, `signsErases` | Values, not calls: what this client itself knows, for the status and for an erase. The last two say whether `seq.<id>.json` is still written, and whether an erase names one version of a memory |
| method | `governancePropose`, `governanceVote` | Reserved, as the tools are |
| export | `SaihmEndpointError`, `KeySubstitutionError` | A failed call, with its `code` and `status`; a record that does not belong to its agent ID |
| export | `DEFAULT_ENDPOINT` | The address used when `SAIHM_ENDPOINT_URL` is not set |
| export | `SaihmProClientOpts`, `RememberOpts`, `ReadOpts`, `ShareGrant`, `SharedReadGrant` | TypeScript types of what the methods take |
| export | `RememberResult`, `ShareReissueReport`, `ShareReissueSkip`, `RecalledCell`, `RecallWithShared`, `SharedAnnouncement`, `ForgetResult`, `StatusSnapshot`, `ShareResult`, `RevokeResult`, `FirstLinesPage`, `FirstLinesUnlisted`, `FirstLineRow`, `VersionListing`, `ListedVersion`, `SharesPage`, `SharesPageRow`, `SharesPass`, `SharesPassEnd`, `ListingEntry`, `WarmStartOffer`, `WarmStartSnapshot`, `Unsearched`, `TooManyReads` | TypeScript types of what they return |

## Error codes

A failed call gives its code in `error`, and most give it in the text too, as `SAIHM error [code]`. A failed `saihm_join`, and a call the MCP library rejects before the tool runs (one with an argument of the wrong type, for example), answer in the text alone. Any
code that is not here is the service's own, passed on as it came.

| Code | What to do next |
|---|---|
| `BLIND_STALE_SEQ` | Read the memory by its `cellId`, then make the edit again, with `baseSeq` set to the `seq` you read. If the message says that it was erased, ask the user before saving the text as a new memory |
| `memory_too_large` | Split the memory, and save each part |
| `seq_exhausted` | Save the text as a new memory |
| `content_required`, `id_required`, `invalid_input` | Correct the call as the message says |
| `cell_not_found` | Check the id: you have no memory with it to share |
| `erase_kept` | That memory was not erased: you did not confirm it, or unchecked it in the list. With several, `results` says which were erased. Ask again only when you want it erased |
| `erase_unanswered` | That memory was not erased: nobody answered the question, or an answer came before anybody could read it. With several, `results` says which were erased. For a job that runs on its own, set `SAIHM_ERASE_CONFIRM` to `0` in its settings |
| `erase_changed`, `erase_not_tried` | That memory was not erased: it was saved again while you were asked, or the service could not be reached for the one before it. Ask for it again |
| `bad_recipient_record_file`, `bad_recipient`, `recipient_mismatch`, `recipient_required` | Nothing was shared. [Check the recipient's record and agent ID](./REFERENCE.md#your-identity-record-for-sharing) |
| `bad_sharer` | Give the sharer's agent ID as 64 lowercase hex characters, and leave `sharerRecord` out |
| `listing_unsupported`, `shares_paging_unsupported` | The service does not offer that list: search, or load everything with `loadAll` |
| `still_loading` | Call again in a minute. What is loaded stays, and the rest is on its way |
| `memories_unreadable` | Try again later, or search with `query`, which answers from the memories that can be read |
| `quota_hard_cap` | The allowance of the key's plan is used up: upgrade, or wait for a paid plan's next month. Listing and erasing go on |
| `answer_too_large` | Search with more words, or read one memory by its `cellId` |
| `no_identity` | Join, or bring the identity you have, as the message says |
| `verification_failed`, `plan_inactive` | Do what the message says: approve the join that waits, or renew the plan it names |
| `already_subscribed` | No checkout was created: the key already has a plan, or one whose payment failed or whose renewal is not confirmed yet. Do what the message says |
| `plan_not_checked` | Email ops@saihm.net about a plan paid in stablecoin |
| `no_tier`, `not_paid_tier`, `not_free_tier`, `bad_upgrade_tier` | Use the command, the setting or the plan the message names |
| `free_onboard_denied`, `free_onboard_timeout`, `free_onboard_bad_start` | Join again, and approve before the code expires; for github_too_new or github_no_activity, start at https://saihm.net/free |
| `sign_in_not_offered`, `address_not_known` | Set `SAIHM_ENDPOINT_URL` to `https://saihm.net/mcp`, or ask whoever runs the address the message names. At saihm.net, try again in a few minutes |
| `older_sign_in` | Leave out the setting that the message names, then start a new session |
| `rate_limited` | Wait the time the message names, then try again |
| `timeout`, `network` | Check the connection and the proxy settings. A save may have arrived: look for it before you try again |
| `malformed_json`, `malformed_response`, `onboard_no_nonce`, `onboard_bad_nonce`, `onboard_no_jwt`, `checkout_no_nonce`, `checkout_bad_nonce`, `checkout_no_url` | The service's answer could not be used. A save may have arrived: look for it before you try again. If it goes on, email ops@saihm.net |
| `response_too_large` | Read less at once: list your memories with `listOnly`, then read each by its `cellId` |
| `malformed_envelope`, `foreign_envelope`, `cell_mismatch`, `stale_cell`, `undecryptable`, `unverified_envelope`, `sharer_key_mismatch`, `malformed_share`, `foreign_share`, `share_mismatch`, `bad_share_sig`, `undecryptable_share`, `digest_mismatch` | The answer failed a safety check, and nothing in it was used. For a memory shared with you, ask its sharer to share it again. Otherwise try again, and if it goes on, email ops@saihm.net |
| `warm_start_unavailable` | Start without a snapshot, and try again later |
| `warm_start_file_missing`, `warm_start_file_unsafe`, `snapshot_too_large` | Correct the payload file, or its folder: it must be there, be yours alone, and fit the limit in `features`. When a start answers `snapshot_too_large`, start without the snapshot |
| `governance_unavailable` | Nothing: governance is not open yet |
| `unknown` | Read the message: the failure has no code of its own, such as a setting refused at the start |
