/**
 * SAIHM — production thin-client (`SaihmProClient`), non-custodial.
 *
 * Every cryptographic operation that touches plaintext or the master secret runs HERE, client-side,
 * via `@saihm/client-pro`. The wire carries only opaque ciphertext + wrapped DEKs + ML-KEM share
 * ciphertext; the SAIHM endpoint stores / anchors / bills BLIND and never holds a key able to read
 * the memory.
 *
 * Transport mirrors the standards thin-client (`@saihm/mcp-server` `saihm_runtime_client.ts`)
 * VERBATIM: `POST {method, params}` + `Authorization: Bearer <JWT>` to the bridge `/mcp`. The bridge
 * verifies the JWT and injects tenant = JWT.sub = agentIdHash + tier; this client sends NEITHER
 * tenant NOR tier. The only behavioural difference from the custodial standards client: `params` are
 * SEALED client-side before POST, and recall OPENS client-side after fetch.
 *
 * Read-path trust: a recalled cell is accepted only if its decoded envelope is bound to THIS agent
 * (`agentIdHash`) and to the requested cell id, and decrypts under this identity's KEK. The cell id
 * and sequence are taken from the AEAD-authenticated envelope, never from the server's row label —
 * a blind/compromised endpoint cannot relabel, mis-attribute, or rollback a cell undetected.
 *
 * Configure via env (see {@link SaihmProClient.bootFromEnv}):
 *   SAIHM_ENDPOINT_URL      `https://…/mcp` (or `http://` only for 127.0.0.1 / localhost, dev).
 *   SAIHM_AUTH_HEADER       OPTIONAL Authorization value, e.g. `"Bearer <JWT>"`. When UNSET, the
 *                           client SELF-ONBOARDS: it mints + auto-refreshes its own short-lived JWT
 *                           from the master secret (ML-DSA challenge/response against `/api/onboard`),
 *                           so a subscriber pastes one config ONCE and never re-pastes a token. When
 *                           set, it is used verbatim and no self-onboarding occurs.
 *   SAIHM_PAYMENT_METHOD    required for self-onboarding (e.g. `"stripe"` / `"stablecoin"`); the
 *                           proof-of-entitlement rail the endpoint checks. Ignored when SAIHM_AUTH_HEADER is set.
 *   SAIHM_MASTER_SECRET_HEX >= 64 hex chars (>= 32 bytes) of high-entropy material; CLIENT-HELD,
 *                           never transmitted or logged. Its derived `agentIdHash` MUST equal the
 *                           JWT `sub` (the blind endpoint rejects a write whose signed agentIdHash
 *                           != JWT.sub — BLIND_ATTRIBUTION_MISMATCH).
 *   SAIHM_IDENTITY          an identity token written by `export-identity`: the master secret sealed
 *                           under a generated passphrase, with the tier and payment method it
 *                           onboards with. Needs SAIHM_IDENTITY_PASSPHRASE beside it, and EXCLUDES
 *                           the two master-secret variables (both set is an error, never a pick).
 *                           Non-empty SAIHM_TIER / SAIHM_PAYMENT_METHOD override what it carries.
 *   SAIHM_IDENTITY_PASSPHRASE the passphrase `export-identity` generated for that token.
 *   SAIHM_TIER              the billing tier label baked into sealed cell metadata. REQUIRED for
 *                           self-onboarding (it is part of the onboard request); otherwise optional —
 *                           if unset (static-auth mode) the client resolves it once via `status()`.
 *   SAIHM_OLD_SIGN_IN_ADDRESS OPTIONAL: the one address, such as `https://memory.example.com`, where this client signs in and
 *                           erases the way versions before 0.18.0 do: a test stand, or a company's own gateway.
 *   SAIHM_DISCOVERY_SOURCE  OPTIONAL attribution tag (e.g. `"glama"`, `"mcp-registry"`) naming the
 *                           channel this install came from; sent as `source` on self-onboard so the
 *                           operator can attribute the paid conversion. Sanitised endpoint-side.
 *   SAIHM_SEQ_STATE_PATH    OVERRIDES where per-cell seq high-water marks are persisted (mode 600),
 *                           so a cell UPDATE survives a process restart without a stale-seq
 *                           rejection. Not the on/off switch it once was: the MCP server's boot path
 *                           opts in and DEFAULTS this to `dirname(defaultIdentityPath())/seq.<id>.json`,
 *                           so unset now means "the default location", not "no persistence". A
 *                           library caller constructing the client directly still gets nothing on
 *                           disk unless it sets this or passes `persistSeqState`.
 *   SAIHM_RECALL_CACHE_PATH path (mode 600) of the recall cache; with a cache, `recall` runs in DELTA
 *                           mode — it reads the version listing, then fetches only cells not cached
 *                           at their listed version, cutting a recall from O(all cells) to O(new or
 *                           changed). Encrypted at rest under a key derived from the identity's
 *                           (0.16.0). The MCP server's boot
 *                           path turns the cache ON by default at `dirname(defaultIdentityPath())/
 *                           recall.<id>.sealed.json` when this identity boots from a key file (the default
 *                           one, or SAIHM_MASTER_SECRET_FILE's; 0.14.3); set this to relocate it or to
 *                           enable it for an identity token or an inline secret.
 *   SAIHM_RECALL_CACHE      `0` turns the recall cache off, default and explicit path alike.
 *
 * Concurrency: writes to DISTINCT cells are safe to run concurrently. Concurrent updates to the
 * SAME cell are single-writer by contract — the server's monotonic-seq guard rejects the loser with
 * a typed stale-seq error (no corruption); serialize same-cell updates if you need both to land.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import { Agent as HttpAgent, request as httpRequest, type ClientRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { isIP } from 'node:net';
import type { Duplex, Transform } from 'node:stream';
import { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  unlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join as pathJoin, resolve as pathResolve } from 'node:path';
import { homedir } from 'node:os';

import {
  deriveIdentity,
  signChallenge,
  sealCell,
  openCell,
  shareCell,
  decodeShareEnvelope,
  unwrapSharedDek,
  verifyShareSig,
  openCellWithDek,
  verifyEnvelope,
  verifyIdentityRecord,
  encodeEnvelope,
  decodeEnvelope,
  encodeShareEnvelope,
  encodeIdentityRecord,
  decodeIdentityRecord,
  fromHex,
  toHex,
  utf8,
  fromUtf8,
  concat,
  concatLP,
  ctEqual,
  SeqHighWaterMark,
} from '@saihm/client-pro';
import { ERASE_CONTEXT, SIGN_IN_CONTEXT, eraseText, signInText, signText, type SignInPurpose } from './signed-text.js';
import {
  MAX_ENTRIES as SHARE_MAP_MAX_ENTRIES,
  ShareEventsFeed,
  listingEntryFrom,
  type FeedStore,
  type ListingEntry,
  type ShareEventsTransport,
  type ShareStates,
  type SharesPass,
  type SharesPassEnd,
} from './share-events.js';
import {
  COVERS_THROUGH_PATTERN,
  SNAPSHOT_ID_PATTERN,
  begunUpload,
  begunUploadId,
  committedSnapshot,
  contentDigestOf,
  contentDigestSha256,
  gcmOpen,
  gcmSeal,
  listedSnapshots,
  openSnapshotKey,
  openSnapshotParts,
  partsDigest,
  sealSnapshot,
  warmStartLimits,
  warmStartRoute,
  type ListedSnapshot,
  type WarmStartLimits,
  type WarmStartRoute,
  type WarmStartSnapshot,
} from './warm-start.js';
import { FileFeedStore, feedStatePath } from './feed-state-file.js';
import { FileLease, LOCK_STALE_MS, removeFile, replaceFile, whenLetGo, withFileLock } from './file-lock.js';
import {
  Load,
  MAX_STEP_IDS,
  StepSize,
  stepAnswerFrom,
  stepNumber,
  stepsOfferOf,
  tooManyReads,
  type LoadEnd,
  type StepAnswer,
  type StepsOffer,
  type TooManyReads,
} from './recall-steps.js';
import { SessionTokenFile, type SignInKind } from './session-token-file.js';
import { PAID_PLAN_TIERS, PlanFile, paidPlanOf, type PaidPlan } from './plan-file.js';
import { readShareStates, shareStatesPath, writeShareStates } from './share-states-file.js';
import { ChangeFeedWriter, DESTRUCTION_ANCHOR, isoTime } from './change-feed.js';
import { MALFORMED, safePathField, MAX_PATH_FIELD_CHARS } from './render_fence.js';
import {
  openIdentityToken,
  cleanPastedValue,
  looksLikeIdentitySecret,
  normalizePassphrase,
  pathHoldsIdentitySecret,
  IdentityTokenError,
  IDENTITY_ENV,
  PASSPHRASE_ENV,
  type OpenedIdentityToken,
} from './identity-token.js';
import {
  MAX_FEED_CELL_ID_CHARS,
  PREDECESSOR_SUFFIX,
  emitErasureLineReporting,
  ensureTenantDir,
  feedPathFor,
  resolveFeedRoot,
} from './erasure-feed.js';
import type {
  BlindEnvelope,
  ClientIdentity,
  WireEnvelope,
  WireShareEnvelope,
  WireIdentityRecord,
} from '@saihm/client-pro';

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/**
 * Ceiling on the endpoint-chosen `error` string carried on a {@link SaihmEndpointError}. A real code
 * is a short constant (`BLIND_SCOPE_UNSUPPORTED`); this exists so a hostile one cannot be a payload.
 */
export const MAX_ERROR_CODE_CHARS = 64;
const MAX_SEQ = (1n << 64n) - 1n; // wire uint64 ceiling (mirrors client-pro wire U64_MAX)
/**
 * Hard ceiling on share announcements kept from one recall. Announcements are unauthenticated and
 * cost the endpoint nothing to mint, so an uncapped list is a context-flood primitive: the 16MiB body
 * cap divided by a ~62-byte minimal row is ~270k rows, each of which an MCP host would render. The
 * cap is applied to the KEPT set (post-dedup) and truncation is reported, never silent.
 *
 * A ROW cap alone does not close that primitive, and an earlier cut of this comment wrongly implied
 * it did. Row count and byte count are independent axes: 256 rows carrying a 40KB `cellId` each still
 * spends the whole 16MiB budget, and while the SERVER's render cap bounds the text block, nothing
 * bounded `structuredContent`. Measured against this client before the field/total caps below existed:
 * a 16,753,811-byte response produced a 6,827-byte text block and a 16,754,638-byte structuredContent
 * — 2,455x — in a single successful recall. Both axes of THIS channel are now capped, and their worst
 * case is not written here: the WORST CASE test in `tests/server_shared_announce.test.ts` floods a
 * recall with maximal rows and holds the text block, the structured content and the two together to
 * bounds it derives from the caps below.
 *
 * Figures written here went wrong, in ways that matter more than the digits: a ceiling taken from a
 * fixture with a legal scope, where the worst case needs an OFF-CONTRACT one (it renders the 11-char
 * `(malformed)` marker rather than the 9-char `readwrite`); a `String.length` taken for a byte count,
 * the exact CHARS-for-BYTES confusion the paragraph below warns about; and a ceiling that moved when
 * a banner grew. Hence the test.
 *
 * Two limits on the claim, neither hypothetical:
 *  - It is a claim about the ANNOUNCEMENT channel only. The endpoint's `error` string reaches the same
 *    tool's output through {@link SaihmEndpointError}; until it was truncated at the mint (see
 *    {@link MAX_ERROR_CODE_CHARS}) it carried 33,554,563 bytes, far past this channel's worst case.
 *    That worst case is a JOINT maximum, not the sum of the per-channel ones: the two channels are
 *    maximised by different epoch representations, so both cannot be at their own maximum in one
 *    response. See the matching note in `render_fence.ts`.
 *  - The budgets below count UTF-16 code units (`String.length`), NOT bytes. For the ASCII an endpoint
 *    has any reason to send the two coincide; for what a hostile one can send they do not. Measured
 *    against the 32,768-unit budget: control characters, which JSON-escape to six bytes per unit,
 *    reach ~215 KB of `structuredContent` — 6.6x, not the "~3.4x" claimed here before. (Astral
 *    characters cannot be the worst case, and the fixture that produced the old figure could not have
 *    existed: one astral character is TWO code units, so 64 of them exceed the 64-unit field cap and
 *    the row is always dropped. The widest admissible astral field is 32 characters.) The text block
 *    is unaffected — the server sanitises to ASCII and caps separately — so the residue is confined
 *    to structured-output hosts and is bounded, not a flood. Named here so the next reader does not
 *    have to re-measure it, and so `CHARS` is not mistaken for `BYTES`.
 */
export const MAX_SHARED_ANNOUNCEMENTS = 256;
/**
 * Per-field character ceiling for an announcement. Every field has a real shape at or below this — a
 * sharer is exactly 64 hex, a scope is one of two words, an epoch is a handful of digits, and a
 * `cellId` accommodates a full sha256 hex id — so this is not a validation rule, it is a bound on how
 * many bytes an unauthenticated row may spend.
 *
 * It is deliberately EQUAL to the server's per-field render budget, and that equality is the whole
 * point: it makes one invariant true end to end — every announcement this client keeps renders its
 * `cellId` at FULL LENGTH in the text block, never truncated. Were this cap the larger of the two,
 * rows in the gap would render a cut `cellId`, which cannot be passed back to resolve the grant: an
 * actionable-looking pointer that is not actionable.
 *
 * "Full length" is the exact claim, and it is narrower than usable. The cap equality closes the
 * TRUNCATION route to an unusable pointer; it does not close the SANITISER route. `cellId` is
 * free-form, so a writer may choose one the scrubbers rewrite: a non-ASCII character, a bracket or a
 * pipe (`safeField`), or an `=` (`labelSafe`, added at the pointer site to stop a `cellId` minting a
 * label). `notes-über` renders as `notes-?ber` and `note=1` as `note?1` — full length, no truncation
 * marker, and just as unusable when fed back. The `=` class is the newest and was NOT in this list
 * when it was added one line away in the render; an enumeration of scrubbed characters that lives in
 * a different file from the scrubbers goes stale by default, so read the two `.replace` chains in
 * `render_fence.ts` as the authority and this sentence as a pointer to them. That is the same outcome this equality
 * exists to prevent, reached through the scrubber instead of the cap, and it is a residual rather
 * than a bug: the alternative is rendering an unescaped free-form field into a text block, which is
 * the hole the fence exists to close. A writer who wants a resolvable pointer picks an ASCII id.
 *
 * `cellId` and no other field, which an earlier cut of this comment overstated into "every pointer an
 * agent is shown is a pointer it can act on". Only `cellId` is free-form and therefore only `cellId`
 * goes through the length-capped sanitiser. The other three have contracts, so the renderer CHECKS
 * them instead — and a kept row whose `sharer`, `scope` or `expiryEpoch` is off-contract but within
 * this cap renders that field as `(malformed)`. An uppercase 64-hex sharer is the clearest case: it
 * is admitted here, and shown as malformed there, because the shipped `fromHex` would throw on it.
 * That is the correct outcome and the coverage says so, but it is not the outcome the old sentence
 * described, and the gap between the two is exactly where an unusable pointer would hide.
 *
 * A row with any field longer is therefore dropped, not truncated. That costs nothing a hostile
 * endpoint does not already have (it can simply omit the row) and matches the skip-never-throw policy
 * these rows already follow. A writer who chooses a cellId longer than this loses only the pointer;
 * the cell itself still resolves through `recallShared` once the id is known out-of-band.
 */
export const MAX_ANNOUNCEMENT_FIELD_CHARS = 64;
/**
 * Total character ceiling across all kept announcements — the byte axis stated directly, rather than
 * left to be inferred from the row and field caps. Those two alone bound a listing at 256 x 4 x 64 =
 * 64KB; this binds earlier, whenever rows average more than ~32 chars per field.
 *
 * That threshold is BELOW a real row, not above it, and an earlier cut of this comment had it exactly
 * backwards — it said ~32 was "already well above every real row", which would make this cap a
 * defence against pathological input only. MEASURED against the row shape the paragraph above
 * defines (a 64-hex sharer, a full sha256 `cellId`): 64+64+`read` = 132 chars = 33.00 per field, 248
 * rows kept; with `readwrite` = 137 = 34.25, 239 rows; plus a 10-digit epoch = 147 = 36.75, 222 rows.
 * Every real-shaped row is above the threshold, so for a LEGITIMATE listing it is this cap and not
 * the 256-row cap that binds — an agent holding MORE THAN 222 grants sees `(LIST TRUNCATED)` from
 * the byte axis. 222 is the last count that FITS (222 x 147 = 32,634 <= 32,768); the flag first
 * fires at 223 (32,781), because `openRecallRows` flags on `announcedChars + rowChars > MAX`. The repo's own coverage already said so (`client_announce.test.ts` trips the budget at
 * row ~239, `server_shared_announce.test.ts` admits 219 of its rows) while this sentence claimed the
 * opposite. Exceeding it reports truncation exactly like the row cap, never silently.
 *
 * The consequence is a real limit on grant listings, not a rounding detail: past ~222 grants the
 * pointer list is partial by design, and the count of what was withheld is what makes that honest.
 */
export const MAX_ANNOUNCEMENT_TOTAL_CHARS = 32 * 1024;

/**
 * The hosted, non-custodial operator. `server.json` already declares this as
 * SAIHM_ENDPOINT_URL's `default`, so registry-driven installs receive it — but a
 * hand-written MCP config (`npx -y @saihm/mcp-server-pro` with no env) did not,
 * and every memory tool then failed with a bare `SAIHM_ENDPOINT_URL env var
 * required` that never mentioned `saihm_join`. Honouring the declared default in
 * code makes the two agree and lets boot reach the join hint below.
 *
 * Defaulting reaches no network on its own: bootFromEnv still requires an
 * identity, so an unconfigured agent gets the join hint *before* any request,
 * and `saihm_join` needs explicit human approval before memory is activated.
 */
export const DEFAULT_ENDPOINT = 'https://saihm.net/mcp';

/**
 * The wait an endpoint asks for in `retry-after`, as words: its whole seconds when it gives them, otherwise a minute.
 * Only a short run of digits is read; a date or anything else is not echoed.
 */
function retryAfterWait(res: { headers: { get(name: string): string | null } }): string {
  const ra = res.headers.get('retry-after')?.trim() ?? '';
  if (!/^[0-9]{1,5}$/.test(ra)) return 'a minute';
  const n = Number(ra);
  if (n === 0) return 'a moment';
  if (n < 60) return n === 1 ? '1 second' : `${n} seconds`;
  // A wait of a minute or more in minutes, rounded up so the wait said is never shorter than the one asked for: "Wait
  // 1800 seconds" made the reader do the sum (0.14.3).
  const m = Math.ceil(n / 60);
  return m === 1 ? '1 minute' : `${m} minutes`;
}

/**
 * How the sign-in's own rate-limit refusal opens: the edge's limit, which sends no body. A user whose identity is
 * active meets it too, at a session start or when the sign-in renews, so it says "sign in", not "onboard" (0.14.3).
 * The server tells a join's limit from a memory call's by it. The mint in `onboardFetch` writes it out; a test holds
 * the two equal.
 */
export const SIGN_IN_LIMITED = 'SAIHM could not sign in: too many sign-ins in a short time';

/**
 * The way forward for the onboard refusals that have one here, appended to the error. A plan refused for want of an
 * active subscription is said by {@link endedPlanSaid} instead (0.17.0).
 *
 * Selected by EXACT match on the endpoint's typed `reason`, and the sentences are ours: the most an
 * endpoint can do by choosing a reason is pick one of these. Anything else gets no remedy, rather
 * than a guess presented as a diagnosis. Kept short enough that the whole message stays inside the
 * plain-message render budget.
 */
function onboardRemedy(
  status: number,
  code: string | undefined,
  reason: string | undefined,
  followsPlan: boolean,
  agentIdHash: string,
  enterpriseMark?: string,
): string {
  if (status !== 401 || code !== 'verification_failed') return '';
  // The join comes FIRST (0.14.3, O22): this is what an identity whose free join waits for approval meets, from any
  // process but the one running the join (that one answers with the join's own steps), and the paid-plan variables
  // first read as if a new identity were needed. A join run again reuses the key that is there.
  // A CLIENT THAT FOLLOWS THE PLAN (0.15.0) has already been told of any card, PayPal or Paystack subscription on this
  // key, and switched to it. So what is left is a plan that ENDED with nothing on this device to say so (0.17.0; one that
  // ended here is kept, and said as that: see `refusedPlan`). It read as a free join waiting, with no way to renew. The
  // command prints a card checkout link for this key. It takes the place of the stablecoin settings, which this client
  // cannot sign in with: the service asks for the payment's hash, which is never sent (see `bad_tx_format`).
  // THE ENTERPRISE ROUTE (0.16.0): an agent in a company Enterprise plan signs in on the slot its plan owner gives it,
  // so these refusals also name the owner. On a key `identity-record --create` marked for such a plan, a refused free
  // sign-in says ONLY that, with the mark and how to drop it: no free join waits on that key. "Add SAIHM" is named only
  // where the join tool exists (see setupHint): under SAIHM_SELF_JOIN=0 no activation phrase is.
  if (reason === 'no_free_entitlement') {
    if (enterpriseMark !== undefined)
      return ` This key is set up for a company Enterprise plan: its owner adds this agent ID to a slot. For a personal key, delete ${enterpriseMark}.`;
    const waiting = selfJoinEnabled()
      ? ' Free join waiting? Use its link and code, or say "Add SAIHM".'
      : ' Free join waiting? Use its link and code.';
    return followsPlan
      ? `${waiting} Plan ended? Run ${upgradeCommand('PRO', agentIdHash)}.` + ENTERPRISE_HINT
      : waiting + ENTERPRISE_HINT + ' Paid plan? Set SAIHM_TIER and SAIHM_PAYMENT_METHOD for it.';
  }
  // Only a stablecoin plan's sign-in is refused this way: nothing said what to do. The settings also stay behind when that
  // key is then paid for by card, and FREE is what finds a card plan, whatever else is set.
  if (reason === 'bad_tx_format') return ' For a plan paid in stablecoin, email ops@saihm.net. Paid by card? Set SAIHM_TIER to FREE.';
  // A plan or payment method the endpoint does not know, typed by hand: which settings to look at (0.17.0).
  if (reason === 'bad_tier' || reason === 'bad_payment_method')
    return ' Check SAIHM_TIER and SAIHM_PAYMENT_METHOD, or set SAIHM_TIER to FREE, and SAIHM finds a plan paid by card.';
  return '';
}

/**
 * The command that prints a card checkout link for one key: a first plan, or one that ended (0.17.0). IT NAMES THE KEY, by
 * the first 16 characters of its agent ID: the key a client uses is often only in that client's settings, so a terminal
 * holds another one, or none, and the command run as printed paid for the wrong key. It refuses there (see `runUpgrade`).
 */
export const upgradeCommand = (plan: string, agentIdHash: string): string =>
  `npx -y @saihm/mcp-server-pro upgrade ${plan} ${agentIdHash.slice(0, 16)}`;

/** The Enterprise route in an onboard refusal's remedy (0.16.0), kept short: the whole message has 256 characters. */
const ENTERPRISE_HINT = ' Enterprise plan? Ask its owner.';

/**
 * What an onboard refusal said about the plan (0.15.0), kept beside the error it became: its reason, when it is one of
 * the two this client acts on, and the paid plan a refusal of a FREE onboard named. Nothing else of the answer is kept.
 */
const onboardRefusals = new WeakMap<SaihmEndpointError, { reason: 'no_free_entitlement' | 'no_active_subscription' | undefined; paid: PaidPlan | undefined }>();

/** An error to be kept, made anew (0.18.0): the frames of the one that was thrown hold what was being read, a whole envelope. */
function alone(e: unknown): unknown {
  return e instanceof SaihmEndpointError ? new SaihmEndpointError(e.status, e.code, e.message) : e;
}

/** The version an erase was refused for, as the refusal names it (0.18.0): kept beside the error it became. */
const versionsHeld = new WeakMap<SaihmEndpointError, string>();
const VERSION_NUMBER = /^(0|[1-9][0-9]{0,19})$/;
/** What an erase's own refusals say beside their code (0.18.0). */
const ERASE_REFUSED: ReadonlyMap<string, string> = new Map([
  ['erase_version_differs', ' It was saved again while it was being erased: erase it once more. Nothing was erased.'],
  ['erase_not_signed', ' Nothing was erased. Is SAIHM_AUTH_HEADER a token of this key?'],
  ['erase_not_decided', ' Nothing was erased. Erase it again in a few minutes.'],
  ['erasure_unrecordable', ' Nothing was erased. Erase it again in a few minutes.'],
]);
/** What the service says to a client of before 0.18.0, whose sign-in no longer does what it asked for: "update to erase: ..." */
const UPDATE_FIRST = /^update to (erase|share|withdraw): /;
/** Said here instead (0.18.0), with a code of its own: this client is new, and one of its settings brought that sign-in. */
const olderSignIn = (status: number, setting: 'SAIHM_AUTH_HEADER' | 'SAIHM_OLD_SIGN_IN_ADDRESS'): SaihmEndpointError =>
  new SaihmEndpointError(
    status,
    'older_sign_in',
    `Leave ${setting} out${setting === 'SAIHM_AUTH_HEADER' ? ', or put a newer token there' : ''}, then start a new session: ` +
      'the service takes this only from the newer sign-in. Nothing was changed.',
  );

/** True when `e` is an onboard refusal for `reason`, as its answer's typed `reason` gave it (exact match). */
const onboardRefusedFor = (e: unknown, reason: 'no_free_entitlement' | 'no_active_subscription'): boolean =>
  e instanceof SaihmEndpointError && onboardRefusals.get(e)?.reason === reason;

/**
 * How long a plan whose paid sign-in was refused is not switched to again (0.15.0): a loop guard, so a server that names
 * a plan it then refuses costs one more onboard per sign-in at most. HELD BY PLAN AND PAYMENT METHOD, and SHORTER THAN
 * THE FREE SIGN-IN'S FIRST REFRESH (0.15.0 review): its token lives an hour and is refreshed a minute early, so that
 * refresh may take back a plan refused once by a renewal gap or a store error, and a paying customer spends one free
 * sign-in on FREE, not two; the same plan moved to another payment provider is another plan here, taken at once. A
 * hold also ends at that refresh when the refresh comes first (0.15.0 review 2): see {@link SaihmProClient.signInOnPlan}.
 */
const PLAN_REFUSAL_HOLD_MS = 50 * 60_000;
/** How often a client whose settings name a refused plan asks, with one FREE onboard, which plan the key has (0.15.0). */
const FREE_PROBE_INTERVAL_MS = 60 * 60_000;

/** The key a refused plan is held under (0.15.0): its name and payment method, from the closed sets or the settings. */
const heldPlanKey = (tier: string, paymentMethod: string | undefined): string => `${tier} ${paymentMethod ?? ''}`;

/**
 * A paid plan the endpoint refused for want of an active subscription (0.17.0). `slot`: it is a slot of a company
 * Enterprise plan, by the key's mark or its last sign-in. `ended`: a FREE answer that names no plan has come since, here
 * or in an earlier session. Before that, nothing says that it ended: the key may hold another plan.
 */
interface RefusedPlan {
  tier: string | undefined;
  paymentMethod: string | undefined;
  slot: boolean;
  ended: boolean;
}

/**
 * What every text says of a plan that ended, and how it is renewed (0.17.0; before, only an address, and with the plan in
 * the settings not even that). "Or was not found": a renewal gap or a store error is refused the same way.
 * - A plan bought with this key: the `upgrade` command, which works on every plan setting (see `requestUpgradeUrl`).
 * - A company Enterprise plan is its owner's to renew, never a checkout: a slot (saved as one, see {@link PlanFile}), or a
 *   plan by that name. A slot that only a client before 0.17.0 signed in on reads as a plan bought with the key, so the
 *   owner is named there too.
 * - A key made for a company (`identity-record --create`), where no sign-in says that the plan was a slot: the service signs
 *   a slot in as PRO or PRO_FAST, and the key's holder can have bought a plan of their own since. Both ways are named, the
 *   owner first.
 * - A name `upgrade` does not sell, typed into SAIHM_TIER or carried by a token, is not shown.
 * Every text built on this renders whole in 256 characters at the longest plan name (pinned by a test); `brief` is for the
 * one that follows an error of the endpoint's.
 */
function endedPlanSaid(plan: RefusedPlan, source: PlanSource, agentIdHash: string, brief: boolean): string {
  if (plan.slot || plan.tier === 'ENTERPRISE' || plan.tier === 'ENTERPRISE_FAST')
    return "this key's company Enterprise plan ended or was not found. Its owner renews it: ask them, or email ops@saihm.net.";
  if (plan.tier === undefined || !SELF_SERVE_UPGRADE_TIERS.has(plan.tier))
    return `the plan ${source === 'identity' ? 'SAIHM_IDENTITY carries' : 'SAIHM_TIER names'} ended or was not found. Check that name, or email ops@saihm.net.`;
  const command = upgradeCommand(plan.tier, agentIdHash);
  if (enterpriseMarked(agentIdHash))
    return brief
      ? `this key's ${plan.tier} plan was not found. Enterprise plan: ask its owner. Your own: ${command}.`
      : `this key's ${plan.tier} plan ended or was not found. Enterprise plan: ask its owner. Your own plan: run ${command}, or email ops@saihm.net.`;
  return brief
    ? `this key's ${plan.tier} plan was not found. Renew: ${command}. Enterprise plan: ask its owner.`
    : `this key's ${plan.tier} plan ended or was not found. To renew, run ${command} for a checkout link, or email ops@saihm.net. Enterprise plan: ask its owner.`;
}

/**
 * What is said of a plan the endpoint reports on this key and then refuses (0.17.0): it has not ended, so nothing says to
 * renew it. `plan` is from the closed set.
 */
const reportedPlanSaid = (plan: string): string =>
  `the service reports the ${plan} plan on this key but refused to sign in on it. Try again in a few minutes; if it goes on, email ops@saihm.net. Enterprise plan: ask its owner.`;

/** The status note for the same with the free plan to stay on (0.15.0). */
const reportedPlanNote = (plan: string): string =>
  `SAIHM reports the ${plan} plan on this key, but signing in on it was refused, so this client stays on the free plan for now and checks again within the hour.`;

/** What is said of the plan given while no answer says which plan the key has (0.17.0): the check failed, or none is made here. */
const PLAN_NOT_KNOWN =
  'the plan set here was refused, and which plan this key has could not be checked. Try again in a few minutes. If it ' +
  'goes on, check SAIHM_TIER and SAIHM_PAYMENT_METHOD, or email ops@saihm.net.';

/**
 * Said on the free plan after a plan ended (0.17.0). Its sign-in is kept for up to an hour, also over a restart, so a plan
 * renewed in the billing portal, or by a company's owner, is found within the hour and not at once.
 */
const RENEWED_ON_FREE = 'Renewed? Wait an hour.';

/** The status note on the free plan after a plan found from the server ended (0.15.0). */
const planLapsedNote = (said: string): string => `SAIHM uses the free plan: ${said} ${RENEWED_ON_FREE}`;

/**
 * The error and the status note with no free plan to fall back to (0.15.0). No sign-in can be kept on such a key, so a
 * restart signs in afresh, in a process that holds no plan back; without one, an active plan is taken within the hour.
 */
const planInactiveSaid = (said: string): string => `SAIHM cannot sign in: ${said} Just renewed? Restart.`;

/** `said` as a sentence of its own. */
const asSentence = (said: string): string => said.charAt(0).toUpperCase() + said.slice(1);

/**
 * Appended to the one boot error that is not about an identity: an empty SAIHM_ENDPOINT_URL. A bare
 * env-var name is a dead end for the agent reading it: it cannot tell that a free, zero-config path
 * exists one tool call away.
 *
 * NOT appended to errors about a CONFIGURED identity - a key file that is unreadable, empty or
 * malformed, an inline secret that is not hex, a token that does not open. Every one of those used to
 * end "ask me to Join SAIHM", and following that advice minted a SECOND identity while the
 * operator's real one sat there unread: the remedy for a broken key is to fix the key.
 *
 * It MUST be computed per call, not frozen into a constant: under
 * SAIHM_SELF_JOIN=0 the server registers eight tools and no `saihm_join`, so
 * naming that tool would send the agent after something that does not exist —
 * a worse dead end than the bare message it replaced.
 */
function setupHint(): string {
  return selfJoinEnabled()
    ? ' To start free with no configuration, ask me to "Add SAIHM" (the saihm_join tool). ' +
        ENTERPRISE_KEY_STEP +
        ' To use a different operator, set SAIHM_ENDPOINT_URL to its endpoint.'
    : ' Self-join is off (SAIHM_SELF_JOIN=0), so supply a master secret via' +
        ' SAIHM_MASTER_SECRET_FILE or SAIHM_MASTER_SECRET_HEX. For a company Enterprise plan, create one with' +
        ' `npx -y @saihm/mcp-server-pro identity-record --create`, point SAIHM_MASTER_SECRET_FILE at it and give the' +
        ' agent ID it prints to the plan owner. Otherwise, unset SAIHM_SELF_JOIN to start free with no configuration.';
}

/**
 * What an agent with no key yet does to join a company Enterprise plan (0.16.0): no join, no free activation. The
 * headless verb creates the key and marks it for the plan, and the plan owner adds the agent ID it prints to a slot.
 * The FULL agent ID: the status shows its first 16 characters.
 */
export const ENTERPRISE_KEY_STEP =
  'Joining a company Enterprise plan? Do not join: run `npx -y @saihm/mcp-server-pro identity-record --create` and ' +
  'give the full agent ID it prints to the plan owner.';

/**
 * Whether part of an endpoint setting has the shape of a key, passphrase or token, as a message may not show it: the
 * key-file test, and a passphrase in ANY grouping or case. A path keeps the stricter rule for folders, which have
 * ordinary reasons to look like one; nothing in an endpoint's scheme, host or path does.
 */
function endpointValueHoldsSecret(v: string): boolean {
  // Plain words count too (`saihm-gateway-internal` is twenty symbols once the dashes go) and are withheld: a digit
  // cannot be required, as one generated passphrase in about 1,800 has none.
  return displayableKeyPath(v) === null || (v.match(/[0-9A-Za-z-]+/g) ?? []).some((run) => normalizePassphrase(run) !== null);
}

/**
 * The headers a redirect hop carries: all of them within the request's own origin (scheme, host and port), and none of
 * its credentials across origins - the bearer token and any cookie were meant for the endpoint, as fetch decides it.
 */
export function redirectHopHeaders(from: URL, to: URL, headers: Record<string, string>): Record<string, string> {
  if (to.origin === from.origin) return headers;
  const kept: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== 'authorization' && k.toLowerCase() !== 'cookie') kept[k] = v;
  return kept;
}

/** Mirrors the standards client: https only, except 127.0.0.1 / localhost over http (dev). */
function assertEndpointUrl(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new SaihmConfigError(
      // Not echoed when it has the shape of a key, passphrase or token: one pasted into the wrong one of
      // several settings fields would otherwise come back in a reply an agent repeats.
      endpointValueHoldsSecret(endpoint)
        ? 'SAIHM_ENDPOINT_URL is not a valid URL, and what it holds looks like a key, passphrase or token, so it is not shown.'
        : // Nor when it holds an `@`. A URL that does not parse has no userinfo this client can find, so
          // `https://admin:pw@host:99999/mcp` came back whole, password included. Where a user name or password
          // ends is a guess in a string that does not parse (either may hold `/`, `?` or `#`), so none of it is shown.
          endpoint.includes('@')
          ? 'SAIHM_ENDPOINT_URL is not a valid URL, and it holds an @, so it may carry a user name or password and is not shown.'
          : `SAIHM_ENDPOINT_URL is not a valid URL: ${unparseableEndpointShown(endpoint)}`,
      'url',
    );
  }
  if (url.protocol === 'https:') return;
  if (
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  )
    return;
  // A plain `Error`, and deliberately NOT a {@link SaihmConfigError}, though it sits beside one and
  // interpolates a caller-supplied value. The embedded value is a URL SCHEME, which is not something
  // the operator has to go and open, so there is no actionable value here to lose.
  //
  // Note what actually gets cut, because the first version of this note had it backwards: the scheme
  // is at the FRONT, so it is not the scheme that truncation removes -- it is the trailing sentence,
  // `Plain http:// is only allowed for 127.0.0.1 or localhost (dev).` MEASURED, because the earlier
  // wording rounded and then reasoned from the rounding: the fixed prose is exactly 110 of the 256
  // characters and the trailing sentence is 63, so a 146-character scheme cuts its FIRST character
  // and only a 208-character one takes the whole sentence. Between those the advice degrades a
  // character at a time rather than vanishing. Still not a finding: `new URL` accepts a scheme only
  // as `[A-Za-z][A-Za-z0-9+.-]*`, so reaching 146 means typing 146 of them before `://`. Recorded
  // so the next sweep neither re-derives it nor files it as a defect.
  // Not echoed when the scheme has the shape of a key, passphrase or token: one pasted before a colon reads as a scheme.
  if (endpointValueHoldsSecret(url.protocol))
    throw new Error(
      'SAIHM_ENDPOINT_URL must use https://, and its scheme looks like a key, passphrase or token, so it is not shown. ' +
        'Plain http:// is only allowed for 127.0.0.1 or localhost (dev).',
    );
  throw new Error(
    `SAIHM_ENDPOINT_URL must use https:// (got ${url.protocol}//). ` +
      `Plain http:// is only allowed for 127.0.0.1 or localhost (dev).`,
  );
}

/**
 * An endpoint that does not parse, as a message may show it: cut before any query or fragment, which may carry a token,
 * as {@link safeEndpoint} drops them from one that does. Only called once the value holds no `@`.
 */
function unparseableEndpointShown(v: string): string {
  const cut = v.search(/[?#]/);
  return cut === -1 ? v : `${v.slice(0, cut)} (its query and fragment are not shown)`;
}

/** Refresh a self-onboard JWT this long before its `exp` (cushions clock skew + in-flight latency). */
const JWT_REFRESH_SKEW_MS = 60_000;
/** Conservative assumed lifetime for an opaque (non-JWT) token whose `exp` we cannot read. */
const OPAQUE_TOKEN_TTL_MS = 5 * 60_000;

/** Default client->bridge poll cadence for the FREE device-flow claim loop when the bridge gives none. */
const FREE_ONBOARD_POLL_MS = 5_000;

/**
 * The monthly paid plans this package knows by name: what it may be granted, detect from the server and show. FREE (the
 * origin) and any usage-metered/PAYG label are deliberately excluded. Which of them `upgrade` buys is
 * {@link SELF_SERVE_UPGRADE_TIERS}.
 */
const MONTHLY_PAID_TIERS: ReadonlySet<string> = new Set([
  'PRO',
  'PRO_FAST',
  'ENTERPRISE',
  'ENTERPRISE_FAST',
]);

/**
 * The monthly plans a FREE identity may buy through {@link SaihmProClient.requestUpgradeUrl} (0.16.0): the free->paid
 * door lands on a mandatory monthly subscription (ratified), never a pay-as-you-go plan. ENTERPRISE and ENTERPRISE_FAST
 * stay in {@link MONTHLY_PAID_TIERS}: a company's plan owner adds an agent to one, it is never bought here, and the
 * service refuses a checkout for either, so asking for one is refused before any request.
 */
const SELF_SERVE_UPGRADE_TIERS: ReadonlySet<string> = new Set(['PRO', 'PRO_FAST']);

/**
 * `upgrade` with a stablecoin plan in the settings (0.17.0): neither a FREE answer nor its own sign-in says whether such a
 * plan is active, so no checkout is created. SAIHM_TIER=FREE is the reader's word that it has ended.
 */
const STABLECOIN_UPGRADE_TEXT =
  'If your stablecoin plan has ended, run this again with SAIHM_TIER=FREE to get a card checkout link for the same key, or ' +
  'email ops@saihm.net. No checkout was created: a plan paid in stablecoin cannot be checked from here, so it may still be active.';

/** How an agent joins a company Enterprise plan (0.16.0): no checkout and no join, the plan owner adds its agent ID. */
const ENTERPRISE_ROUTE = 'A company Enterprise plan needs no join: its owner adds your agent ID to a slot.';

/** What `join` answers on the FREE plan (0.16.0): `join` buys a paid plan, so it names the command for each route. */
const JOIN_ON_FREE_TEXT =
  'join buys a paid plan; this identity is on FREE. Free plan: run free-join. Card: run upgrade PRO. Stablecoin: email ' +
  'ops@saihm.net. ' +
  ENTERPRISE_ROUTE;

/**
 * The refusals a second checkout for a key that already holds a plan gets (0.15.0): it would bill the key twice. `tier`
 * comes from the closed set `paidPlanOf` admits, or is undefined when a refusal named no plan from that set. `portal`
 * is the billing portal's sign-in page the service names (0.16.0, see `portalLoginUrl`), or undefined, and then the
 * address is the route.
 *
 * WHICH ROUTE (0.16.0): a plan bought with this key is changed in the billing portal; a company Enterprise plan is the
 * plan owner's to change. The check `upgrade` makes before a checkout cannot tell the two apart (a usable Enterprise
 * slot is reported as a card plan), so it names both. A checkout the service refuses can: a plan bought with the key
 * comes back with its tier, an Enterprise key's refusal with a reason and no tier.
 *
 * The portal is Stripe's, so it is named only for a plan the service says is paid through Stripe (0.18.0); any other is
 * changed by email. A customer paying through Paystack or PayPal was sent to a page that does not know them.
 */
const alreadySubscribedText = (tier: string | undefined, portal: string | undefined): string =>
  `This key already has ${tier ?? 'a paid plan'}, so no checkout was created. To change or cancel it, ` +
  (portal !== undefined ? `sign in at ${portal}, or ` : '') +
  'email ops@saihm.net.';

/**
 * A checkout the service refused beside a plan that is not in force but may still be charged (0.18.0): a payment for it
 * failed, or its renewal is not confirmed yet. Read as "already has the plan", it sent the buyer back to memory tools that
 * say the plan ended. Told from the words the service opens its reason with, which are never shown; any other reason
 * reads as {@link alreadySubscribedText}.
 */
const HELD_PLAN_REASONS: readonly (readonly [string, (tier: string, portal: string | undefined) => string])[] = [
  ['Payment failed', (tier, portal) =>
    `A payment for this key's ${tier} plan failed. No checkout was created: a new plan would be charged beside it. ` +
    (portal !== undefined ? `Pay at ${portal}, or email ops@saihm.net.` : 'To pay, email ops@saihm.net.')],
  ["This plan's renewal is not confirmed yet", (tier) =>
    `The renewal of this key's ${tier} plan is not confirmed yet. No checkout was created: a new plan would be charged ` +
    'beside it. Email ops@saihm.net, and do not buy the plan again.'],
];

/** The same, from the check before a checkout (0.16.0): both routes, since that check cannot tell them apart. */
const heldPlanText = (tier: string, portal: string | undefined): string =>
  `This key already has ${tier}, so no checkout was created. Bought with this key: change it ` +
  (portal !== undefined ? `at ${portal}, or email ops@saihm.net` : 'by email to ops@saihm.net') +
  '. Company plan: ask its owner.';

/**
 * A checkout the service refused because the key belongs to a company Enterprise plan (0.16.0): a refusal with a reason
 * and no tier, which the service gives an agent's key in a slot and the key that manages a plan alike.
 */
const ENTERPRISE_KEY_REFUSAL =
  "This key belongs to a company Enterprise plan, so no checkout was created: an agent's key is added or removed by " +
  'the plan owner, and the key that manages a plan cannot buy one.';

/**
 * The longest billing-portal sign-in address this client names (0.16.0); a longer one is not used. Sized so the longest
 * refusal that names it (the check before a checkout, at the longest plan name) renders whole within its 256 characters.
 */
const MAX_PORTAL_URL_CHARS = 100;

/** Lifetime-usage fractions (percent) at which the FREE tier surfaces an upgrade nag. 100 = hard cap reached. */
const QUOTA_NAG_THRESHOLDS = [80, 95, 100] as const;
type QuotaNagThreshold = (typeof QUOTA_NAG_THRESHOLDS)[number];

/**
 * What a call refused because the free allowance is used up says next (0.18.0): the way to a paid plan on the same key,
 * where nothing said so. `kind` is the kind of call that is used up: saves, reads and shares are counted apart, so the
 * others may go on. Each ends with what somebody who has just paid must do, or they would be told to buy again: this
 * session's sign-in holds for up to an hour, and a new session on this device signs in afresh only while a checkout link
 * printed here waits for its plan (`linkGiven`; see `markUpgradePending`). A key made for a company's plan is its owner's
 * to provide for, and is offered no checkout. Every form renders whole within the error budget (a test holds it there).
 */
const freeAllowanceUsedSaid = (kind: string, agentIdHash: string, linkGiven: boolean): string =>
  ` The free allowance for ${kind} is used up. ` +
  (enterpriseMarked(agentIdHash)
    ? 'This key is set up for a company Enterprise plan: ask its owner. In a slot already? Wait an hour.'
    : linkGiven
      ? `Paid for a plan already? Restart this app. Otherwise run ${upgradeCommand('PRO', agentIdHash)} for a checkout link.`
      : `To go on with a paid plan on this key, run ${upgradeCommand('PRO', agentIdHash)}. Just got one? Wait an hour.`);

/** Advisory upgrade call-to-action carried on every {@link QuotaNag} (no pricing — set by the operator/site). */
const upgradeHint = (agentIdHash: string): string =>
  'Upgrade to a monthly PRO subscription to keep going — your memories stay on this same key. ' +
  `Run \`${upgradeCommand('PRO', agentIdHash)}\` for a checkout link.`;

/**
 * The ceiling a quota counter is bounded by BEFORE its grammar is checked, so the work is bounded by
 * the ANSWER's size and not by the endpoint's input.
 *
 * `server.ts`'s `MAX_NUMERIC_CHARS` applies this same principle to the display numbers in
 * `saihm_status`; the sweep that produced it did not reach here, though these counters arrive through
 * the same unvalidated cast from the same endpoint-chosen body. Unbounded, this ran its regex and then
 * `BigInt()` over whatever fit inside `MAX_RESPONSE_BYTES`. MEASURED at 16 MiB of digits: the regex
 * costs 27.6 ms and `BigInt()` costs 6,124.8 ms, and `maybeNagFromResult` calls this twice per
 * response on the main thread of a stdio server. Unlike the sibling — whose whole cost was one 212 ms
 * scan, and whose comment says plainly that no end-to-end impact was demonstrated — that is a stall a
 * caller would notice. It is still not a boundary breach: the endpoint pays nothing and reads nothing.
 *
 * The bound also removes the reason the threshold arithmetic could go wrong, which is the half worth
 * keeping. `fraction` is `Number(used) / Number(limit)`, and a bigint past ~1.8e308 converts to
 * `Infinity`, so TWO huge counters gave `NaN` and the `pct >= t` loop then fired nothing — a quota
 * reported as exhausted produced silence rather than the 100% nag. Every value that survives this cap
 * converts to a finite double, so that branch is gone rather than merely unlikely.
 *
 * 32 clears every real counter with room to spare, and nothing is lost above it: a double stops being
 * exact at 16 digits, so a value needing more than 32 is not one this client could act on anyway.
 */
const MAX_COUNTER_CHARS = 32;

/** The largest count this client shows as a number: the largest whole number a double holds exactly. */
const MAX_COUNT = BigInt(Number.MAX_SAFE_INTEGER);

/** Which kind of an allowance each metered call is counted under. */
const ALLOWANCE_KINDS: Readonly<Record<string, AllowanceKind | undefined>> = {
  saihm_remember: 'saves',
  saihm_recall: 'reads',
  saihm_share: 'shares',
};

/** Parse a non-negative decimal-string bigint (as bridges serialise counters); `null` if not one. */
function parseDecimalBig(v: unknown): bigint | null {
  if (typeof v !== 'string' || v.length > MAX_COUNTER_CHARS) return null;
  if (!/^[0-9]+$/.test(v)) return null;
  try {
    return BigInt(v);
  } catch {
    return null;
  }
}

/** Minimal async sleep used by the FREE device-flow poll loop. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A JWT's own life in ms, `exp` minus `iat` (0.16.0): both set by the server's clock, so the difference holds whatever
 * this computer's clock says. `undefined` unless both are finite numbers and the life is positive.
 */
function jwtLifeMs(jwt: string): number | undefined {
  const parts = jwt.split('.');
  const payloadB64 = parts[1];
  if (parts.length !== 3 || !payloadB64) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as { exp?: unknown; iat?: unknown };
    const { exp, iat } = payload;
    if (typeof exp === 'number' && typeof iat === 'number' && Number.isFinite(exp) && Number.isFinite(iat) && exp > iat) {
      return (exp - iat) * 1000;
    }
  } catch {
    /* opaque / non-JWT token: no life to read */
  }
  return undefined;
}

/** The earliest and latest instants a plan's period end is believed at (0.16.0): years 2000 to 2200, as epoch-ms. */
const PERIOD_END_MIN_MS = 946684800000;
const PERIOD_END_MAX_MS = 7258118400000;

/**
 * The company Enterprise plan a sign-in is on, from its token's `pool` claim (0.16.0): null for a token with none (a
 * plan bought with the key, or the free plan). Only the period end is read, as an ISO time when it is a time (epoch
 * seconds or ms, or an ISO string, within the years 2000 to 2200), else null. Nothing else of the claim is kept: its
 * slot id is the service's internal tally key, and its quota share reads like usage, so neither is ever shown.
 */
function jwtEnterprisePlan(jwt: string): { periodEnd: string | null } | null {
  const payloadB64 = jwt.split('.')[1];
  if (!payloadB64) return null;
  let pool: unknown;
  try {
    pool = (JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as { pool?: unknown }).pool;
  } catch {
    return null;
  }
  if (pool === null || typeof pool !== 'object' || Array.isArray(pool)) return null;
  const end = (pool as { periodEnd?: unknown }).periodEnd;
  const ms =
    typeof end === 'number' && Number.isFinite(end)
      ? end < PERIOD_END_MIN_MS
        ? end * 1000
        : end
      : typeof end === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(end)
        ? Date.parse(end)
        : NaN;
  return { periodEnd: ms >= PERIOD_END_MIN_MS && ms <= PERIOD_END_MAX_MS ? new Date(ms).toISOString() : null };
}

/** Decode a JWT's `exp` (seconds since epoch) into epoch-ms; `undefined` if it is not parseable. */
function jwtExpMs(jwt: string): number | undefined {
  const parts = jwt.split('.');
  const payloadB64 = parts[1];
  if (parts.length !== 3 || !payloadB64) return undefined;
  try {
    const payload = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf-8'),
    ) as { exp?: unknown };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    /* opaque / non-JWT token — caller falls back to a conservative TTL */
  }
  return undefined;
}

/**
 * A failure surfaced by the SAIHM endpoint or transport. `code` is the endpoint's typed error
 * string when present (e.g. `"BLIND_NO_FREE_TIER"`, `"BLIND_BAD_EXPIRY"`, `"BLIND_STALE_SEQ"`,
 * `"BLIND_SCOPE_UNSUPPORTED"`, `"governance_unavailable"`, `"tenant_erased"`) or a client-side
 * transport code (`"timeout"`, `"network"`, `"response_too_large"`, `"malformed_json"`,
 * `"seq_exhausted"`) or a read-integrity code (`"malformed_envelope"`, `"malformed_response"`,
 * `"foreign_envelope"`, `"cell_mismatch"`, `"stale_cell"`, `"undecryptable"`, `"cell_not_found"`)
 * or a recipient share-read code (`"bad_sharer"`, `"malformed_share"`, `"foreign_share"`,
 * `"share_mismatch"`, `"bad_share_sig"`, `"undecryptable_share"`, `"unverified_envelope"`)
 * or a caller-input code (`"bad_recipient"` — a malformed share recipient record / pinned hash).
 * The message never includes the response body verbatim; branch on `status` / `code`.
 */
export class SaihmEndpointError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'SaihmEndpointError';
  }
}

/**
 * The endpoint's refusal of an identity with no free memory yet: what a join waiting for approval looks like from a tool.
 * Also `plan_inactive` (0.15.0 review 2): once a plan lapses on a key with no free plan, the client says every later
 * refusal of the free plan that way, and a free join started since in this process is then what waits; read as the
 * join, the memory tools give its link and code and stop signing in, as they do for the refusal's own words.
 */
export const refusedForNoEntitlement = (e: unknown): boolean =>
  e instanceof SaihmEndpointError &&
  e.status === 401 &&
  ((e.code === 'verification_failed' && e.message.includes(': no_free_entitlement)')) || e.code === 'plan_inactive');

/**
 * A configuration error whose MESSAGE names a value the caller has to go and act on.
 *
 * Use this INSTEAD of `Error` when, and only when, the message embeds a path or URL the operator
 * must open. A config error with nothing actionable in it (`SAIHM_TIER` unset, a hex secret that
 * will not decode) has nothing that truncation can cost the reader and stays a plain `Error`.
 *
 * `valueKind` exists so the RENDERER can widen its fence to fit the embedded value: a path or URL
 * spliced into a sentence is otherwise governed by the sentence's budget. That leaves 59 characters
 * for the path on the branch a first-run operator actually takes -- `selfJoinEnabled()` is
 * `SAIHM_SELF_JOIN !== '0'`, so an operator who never set the variable gets the LONG hint and the
 * 59. The other branch leaves 23 and is reached by opting OUT with `SAIHM_SELF_JOIN=0`. An earlier
 * wording had these two the wrong way round and also blamed the throw SITE for being unguarded:
 * the site is indeed unguarded, but which hint it carries is chosen entirely inside `setupHint()`.
 * That is the same polarity error already recorded as found and fixed twice in this tree. Both
 * numbers are far below a real path. (Those sentences no longer carry the hint at all - an error
 * about a configured key now names its own remedy - but the class still matters for the path.)
 * The budget itself is not
 * passed from here — `render_fence.ts` imports this module, so handing it a number would close a
 * cycle. It gets the value's CLASS and keeps the choice of bound where the other bounds live.
 *
 * The value stays IN the message. An earlier cut carried it out to a separate field and dropped it
 * from the message, which regressed a documented library entry point: consumers of `bootFromEnv()`
 * catch these and read `.message`, and `.message` was never the truncated thing — only the render
 * was.
 *
 * `.message` is byte-identical to what these sites threw before at THREE of the four — the invalid
 * `SAIHM_ENDPOINT_URL`, the unreadable `SAIHM_MASTER_SECRET_FILE` and the unreadable self-join
 * identity file. It is NOT at the fourth, and this line used to say it was of all of them.
 * `badSecret` rewrote its own text in the same release, to name the source it actually read instead
 * of blaming `SAIHM_MASTER_SECRET_HEX` for a corrupt file the caller never set — a fix, but a
 * message change, and the two facts were stated as one. The type change and the text change are
 * independent and are disclosed separately in CHANGELOG.md.
 *
 * Not "nothing changes", which was the first wording and is refuted by measurement: `name` goes
 * `Error` -> `SaihmConfigError`, so `String(e)`, the first line of `e.stack`, and `JSON.stringify(e)`
 * all differ. That is the same shape `SaihmEndpointError` already presents on this path, the class is
 * not public API, and nothing in `src/` serialises a caught error — recorded rather than fixed.
 *
 * Extends `Error`, so existing `catch (e) { if (e instanceof Error) … }` code is unaffected.
 * Deliberately NOT re-exported from `index.ts`: it carries no information a consumer cannot already
 * read off `.message`. The reason once given here -- that exporting it "would make this a `feat` and
 * a minor bump" -- is void as of this release, which is a `feat` and a minor bump anyway, on the
 * `e.name` change rather than on any type surface. The decision stands on its own merits: nothing
 * needs the constructor to branch, and `.message` is the contract.
 */
export class SaihmConfigError extends Error {
  constructor(
    message: string,
    /** Class of the actionable value embedded in `message`; selects the render budget. */
    readonly valueKind: 'path' | 'url',
  ) {
    super(message);
    this.name = 'SaihmConfigError';
  }
}

/**
 * Boot's errors on a machine with no SAIHM identity (0.17.0, N34), so that a tool's structured error can name them
 * `no_identity` (see `failCode`): a program tells this state from a broken setting without reading the text. A set of
 * this module's own, for the reason {@link markPathBearing} gives: only errors marked here are in it. The message and
 * the class are untouched.
 */
const noIdentityErrors = new WeakSet<Error>();
const noIdentity = <E extends Error>(e: E): E => {
  noIdentityErrors.add(e);
  return e;
};
/** Whether `e` is boot's answer on a machine with no SAIHM identity. */
export const isNoIdentity = (e: unknown): boolean => e instanceof Error && noIdentityErrors.has(e);

/**
 * Marker for an error whose message NODE wrote and whose text embeds a caller-chosen path.
 *
 * The sweep that produced {@link SaihmConfigError} converted OUR sentences and stopped there. Node
 * writes its own: `EACCES: permission denied, mkdir '<path>'`, and a failed rename carries TWO
 * paths in one message. Those reach the renderer's catch-all arm at the message budget and are cut
 * mid-path — measured on the shipped CLI with a 315-character `SAIHM_HOME`, where the rendered text
 * no longer contained the directory it was naming. The paths are caller-chosen env vars
 * (`SAIHM_HOME`, `SAIHM_SEQ_STATE_PATH`, `SAIHM_RECALL_CACHE_PATH`) — the same ones the
 * sentence-level sites honour.
 *
 * The ORIGINAL error is marked and rethrown rather than replaced by a `SaihmConfigError`. Replacing
 * it would drop `code`, `errno`, `syscall` and `path` off a Node `SystemError`, which is the same
 * shape of consumer regression that splitting the value out of `.message` caused — a caller
 * branching on `e.code === 'EACCES'` would silently stop matching. Nothing observable changes here;
 * only the renderer learns which bound to use.
 *
 * Non-enumerable so it never appears in `JSON.stringify`, a log dump, or a deep-equal in a test.
 */
const PATH_BEARING = Symbol('saihm.pathBearingMessage');

/**
 * Mark `e` and return it UNCHANGED in every other respect. See {@link PATH_BEARING}.
 *
 * `Symbol()` and not `Symbol.for()`: the global registry would let any same-realm code — a
 * compromised dependency — mark an arbitrary error and widen its render. A module-local symbol makes
 * "only errors this package marked" an invariant instead of a convention, at no cost.
 *
 * Never throws - the whole body is guarded, prototype and `in` traps included. `defineProperty`
 * on a frozen, sealed or proxy-denying error would raise a TypeError
 * from inside a `catch`, replacing the failure being reported with one about the reporting — and
 * this function is generic, so a caller can hand it anything. A mark that cannot be applied means
 * the render stays narrow, which is the safe direction.
 */
/** A Node error's code as a report may carry it - `EACCES` and the like - never its message, which names paths. */
export function nodeErrorCode(e: unknown): string {
  try {
    const code = (e as { code?: unknown } | null)?.code;
    return typeof code === 'string' && /^E[A-Z0-9]{2,15}$/.test(code) ? code : 'a file system error';
  } catch {
    return 'a file system error';
  }
}

export function markPathBearing<E>(e: E): E {
  // The WHOLE body is guarded, not only `defineProperty`. `e instanceof Error` runs a
  // `getPrototypeOf` trap and `PATH_BEARING in e` runs a `has` trap, so on a proxy whose traps
  // throw, the throw came from the TEST - outside the old guard - and the "never throws" property
  // documented above was false as written. Nothing marked today is a proxy; these are Node fs
  // errors. But this runs on the failure path, and a fence that can itself throw is not a fence.
  try {
    if (e instanceof Error && !(PATH_BEARING in e)) {
      Object.defineProperty(e, PATH_BEARING, { value: true, enumerable: false });
    }
  } catch {
    /* frozen, sealed, unwritable, or trap-throwing: rendered narrow, never replaced */
  }
  return e;
}

/** True when {@link markPathBearing} tagged this error. Used only to widen the render fence. */
export function isPathBearing(e: unknown): boolean {
  // Same trap exposure. The rationale this comment used to give -- that it matters MORE here,
  // because `failText` exists so a throw cannot take down the server -- was backwards: at its only
  // call site `failText` has already run three UNGUARDED `instanceof` checks against the same
  // object, so a trap-throwing proxy raises there, before this is reached. The guard protects
  // nothing today. It is kept because it is free and correct-direction, and because the reason it
  // is currently redundant lives in another function that may stop being written that way.
  try {
    return e instanceof Error && PATH_BEARING in e;
  } catch {
    return false;
  }
}

/** Read a response body with a hard byte budget — never trusts the content-length header. */
/*
 * KEEP-ALIVE TRANSPORT.
 *
 * WHY THIS EXISTS. The client previously called global `fetch`, whose connection pool has a
 * ~4 s idle timeout. An agent harness idles longer than that between tool calls almost every
 * time — model inference alone usually exceeds it — so in practice nearly EVERY operation
 * re-paid a full TCP+TLS handshake. Measured from a subscriber vantage at ~325 ms RTT:
 * ~1.5 s cold vs ~0.35 s warm, i.e. roughly 77% of every operation after the first was
 * handshake the subscriber did not need to pay. The same trap sat on the free-onboarding
 * device-flow poll, whose 5 s interval is just past the 4 s cutoff, so the very first thing a
 * subscriber ever does reconnected on every single poll.
 *
 * WHY A SHIM RATHER THAN A FLAG. Node's `fetch` does not accept an agent, and the underlying
 * pool is not configurable without taking on a runtime dependency. A dependency is an
 * install-time failure surface for every subscriber, so the stdlib path was chosen instead.
 *
 * WHAT THIS MUST PRESERVE, because both call sites and `readBodyCapped` depend on it:
 *   - a real `Response`, with a WHATWG `body` stream, so the response cap can still abort
 *     mid-stream rather than after buffering everything;
 *   - `AbortError` BY NAME on signal abort — the callers branch on `e.name`;
 *   - redirect following and content decoding, both of which `fetch` does silently and
 *     `https.request` does not. Omitting either would be a silent behaviour change.
 *
 * NOT AN HTTP/2 CLIENT. Measured: the client negotiates http/1.1 today, while the server
 * prefers h2 when offered. This keeps that unchanged — it is parity, not a downgrade. h2
 * (also stdlib, via node:http2) is a separate and larger win, deliberately not bundled here.
 */
/*
 * TCP keep-alive PROBE interval, not an idle cap. Node's agent does not expire free sockets on
 * its own — reuse ends when the SERVER closes, measured at more than 180 s against the live
 * endpoint (one socket served requests across 30/60/90/120/180 s idle gaps). The probe keeps
 * NAT and firewall paths from silently dropping an idle connection in between.
 */
const KEEPALIVE_PROBE_MS = 30_000;

/* Redirect hops before giving up. `fetch` follows redirects and `request` does not, so this
 * bound is part of restoring that behaviour rather than an addition to it. */
const MAX_REDIRECTS = 5;

/*
 * Status line + headers Node will accept on a response.
 *
 * Node's http client caps this at 16 KiB by default and REJECTS the whole response past it —
 * `fetch` does not, at that boundary. That is not academic: an endpoint that answers with an
 * oversized reason phrase produced a transport error here where `fetch` returned a perfectly
 * readable non-2xx, which turned a typed endpoint failure into an opaque one and lost the
 * status the caller needed. Raised so the transport swap cannot narrow what the client can
 * still read and report. The response BODY is bounded separately and unchanged.
 */
const MAX_RESPONSE_HEADER_BYTES = 96 * 1024;

/**
 * An endpoint URL is safe to quote in an error ONLY after userinfo, query and fragment are
 * dropped. SAIHM_ENDPOINT_URL is operator-supplied and may legitimately carry credentials
 * (https://user:pass@host) or a token in the query string; an error is read by an agent and
 * lands in a transcript, so echoing it raw would publish what this client exists to protect.
 * Scheme, host and path are what identify a mistyped endpoint, and nothing more is needed.
 */
export function safeEndpoint(raw: string): string {
  try {
    const u = new URL(raw);
    // A key, passphrase or token pasted into the URL is withheld like any value of that shape: the host alone is
    // named when only the path has that shape, and the variable when the host has it.
    if (endpointValueHoldsSecret(u.host)) return 'SAIHM_ENDPOINT_URL';
    if (endpointValueHoldsSecret(u.pathname)) return `${u.protocol}//${u.host}`;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(unparseable endpoint URL)';
  }
}

/**
 * The reason a transport attempt failed, as a short code. MEASURED 2026-09-23: a refused
 * connection and a DNS failure both produced the SAME message here — two different causes
 * collapsed into one line that named neither the endpoint nor the reason, so a reader had
 * no signal that more detail existed. Node puts the code on the error or on its `cause`.
 */
export function transportReason(e: unknown): string {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  return err?.code ?? err?.cause?.code ?? err?.cause?.message ?? err?.message ?? 'no further detail available';
}

const KEEPALIVE_OPTS = { keepAlive: true, keepAliveMsecs: KEEPALIVE_PROBE_MS, maxSockets: 8, maxFreeSockets: 4 };

/*
 * ONE AGENT PER SCHEME. `fetch` handles http: and https: transparently; `request` does not,
 * and an agent belongs to exactly one scheme. Hardcoding https here failed most of the suite
 * on the first run — every test that points the client at a local http://127.0.0.1 server,
 * which is most of them. Caught by baselining the suite BEFORE the change, green, and
 * diffing, rather than by reading the failures and guessing.
 */
const saihmKeepAliveAgentHttps = new HttpsAgent(KEEPALIVE_OPTS);
const saihmKeepAliveAgentHttp = new HttpAgent(KEEPALIVE_OPTS);

/*
 * PROXIES. A hosted agent environment, or a corporate network, may let traffic out only through an
 * HTTP proxy named in HTTPS_PROXY - and this transport, being `node:https` with its own agent,
 * honoured none: there the endpoint was simply unreachable, behind a remedy ("allow the host") that
 * could not help. `https_proxy` (or `HTTPS_PROXY` when that is unset) is honoured now, for https
 * endpoints only. `HTTP_PROXY` names a proxy for http traffic, which npm and curl never use for an
 * https URL either - a machine that sets it for that would see this endpoint rerouted - and an http
 * endpoint is legal on loopback alone, which never goes through a proxy. NO_PROXY excludes hosts the way curl and npm read it: `*`, exact names, and domain suffixes
 * with or without a leading dot or `*`, each optionally with a port.
 *
 * The tunnel is a CONNECT to the proxy and TLS to the endpoint THROUGH it, so the proxy learns the
 * host name and nothing more, and the endpoint's certificate is checked exactly as on a direct
 * connection. A proxy's credentials (user:password in its URL) go to the proxy and nowhere else:
 * every failure here is reported as a fixed code, never with the URL that carried them.
 */
const PROXY_VARIABLES = ['https_proxy', 'HTTPS_PROXY'] as const;

/** A request's abort signal, as the tunnel agent receives it: Node hands an agent every request option but `signal`. */
const TUNNEL_ABORT = Symbol('saihm.tunnelAbort');

/**
 * Each proxied request's own abort signal, by REQUEST. Node builds the socket for a QUEUED request (one
 * waiting behind `maxSockets`) from the options of whichever socket's close freed the slot - another
 * request's, carrying that request's signal - so the options alone cannot name the right one; see
 * `ProxyTunnelAgent.createSocket`. `null` records that a request has none, so it never inherits one.
 */
const TUNNEL_SIGNALS = new WeakMap<object, AbortSignal | null>();

/** An error whose `code` is the whole report: `transportReason` surfaces it, and it carries no value. */
function codedError(code: string): Error {
  const e = new Error(code) as Error & { code: string };
  e.code = code;
  return e;
}

function noProxyMatches(hostname: string, port: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  // 127/8 as an ADDRESS: a host NAME that merely starts with `127.` is someone's domain, not this machine.
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || (isIP(host) === 4 && host.startsWith('127.')))
    return true;
  // Trimmed like the proxy variables, so a blank `no_proxy` does not hide `NO_PROXY`.
  const list = (process.env.no_proxy?.trim() || process.env.NO_PROXY?.trim() || '').toLowerCase();
  for (const item of list.split(/[\s,]+/)) {
    if (item === '') continue;
    if (item === '*') return true;
    let name = item;
    let only = '';
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(item);
    if (bracketed) {
      name = bracketed[1] ?? '';
      only = bracketed[2] ?? '';
    } else {
      const at = item.lastIndexOf(':');
      if (at > 0 && item.indexOf(':') === at && /^\d+$/.test(item.slice(at + 1))) {
        name = item.slice(0, at);
        only = item.slice(at + 1);
      }
    }
    if (only !== '' && only !== port) continue;
    name = name.replace(/^\*/, '');
    if (name === '' || name === '.') continue;
    if (name.startsWith('.') ? host.endsWith(name) || host === name.slice(1) : host === name || host.endsWith(`.${name}`))
      return true;
  }
  return false;
}

/** The proxy variable this transport reads: the first one set, lower case first, as curl reads them. */
function proxyVariableInUse(): (typeof PROXY_VARIABLES)[number] | null {
  for (const n of PROXY_VARIABLES) if (process.env[n]?.trim()) return n;
  return null;
}

/**
 * The proxy to reach an https `target` through, or `null` to connect directly. Throws a coded error
 * - naming the variable, never its value - when the configured proxy cannot be used at all, rather
 * than quietly connecting direct where the operator said not to.
 */
export function proxyForTarget(target: URL): URL | null {
  if (target.protocol !== 'https:') return null;
  const name = proxyVariableInUse();
  const raw = name === null ? '' : (process.env[name] ?? '').trim();
  if (raw === '' || noProxyMatches(target.hostname, target.port || '443')) return null;
  // A scheme with ONE slash (`http:/host`) is a typo, not a bare host: prefixed with http:// it read as a proxy at host `http`.
  if (!raw.includes('://') && /^[A-Za-z][A-Za-z0-9+.-]*:[\\/]/.test(raw)) throw codedError(`${name}_NOT_A_URL`);
  let proxy: URL;
  try {
    proxy = new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    throw codedError(`${name}_NOT_A_URL`);
  }
  if (proxy.protocol !== 'http:' || proxy.hostname === '') throw codedError(`${name}_NOT_AN_HTTP_PROXY`);
  return proxy;
}

/** Whether a request to `url` goes through a proxy - or would have, had the proxy setting been usable. */
function proxyApplies(url: string): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  try {
    return proxyForTarget(target) !== null;
  } catch {
    return true;
  }
}

/**
 * Whether a transport failure is a certificate this machine does not trust, which is what a network
 * that inspects TLS produces. Expired and wrong-name certificates are not in it: no CA added here
 * fixes either.
 */
export function untrustedCertificate(reason: string): boolean {
  return /SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER)/.test(reason);
}

/** Whether a transport failure is a proxy setting this transport cannot use at all: not an http:// URL. */
export function unusableProxy(reason: string): boolean {
  return /(?:https_proxy|HTTPS_PROXY)_NOT_(?:A_URL|AN_HTTP_PROXY)\b/.test(reason);
}

/**
 * Since 24.24.0 and 26.15.0 Node ends a request with ECONNRESET when its socket holds unread bytes. That is meant for
 * reused sockets; on a new TLS socket over an open tunnel those bytes are the endpoint's own handshake, and the
 * request is lost unsent (nodejs/node#68144). The answer to that check is "none" until the handshake is done;
 * from then on, and for every later request on this socket, Node's own check holds.
 */
function allowHandshake(tls: TLSSocket): void {
  const handle = (tls as unknown as { _handle?: { hasPendingRead?: () => boolean } | null })._handle;
  if (typeof handle?.hasPendingRead !== 'function') return;
  Object.defineProperty(handle, 'hasPendingRead', { value: () => false, configurable: true });
  tls.once('secureConnect', () => delete handle.hasPendingRead);
}

/** An https agent whose sockets are TLS tunnels through one proxy, pooled and kept alive like the direct one. */
class ProxyTunnelAgent extends HttpsAgent {
  readonly #proxy: URL;
  /** The requests a tunnel is being opened for. */
  readonly #openingFor = new WeakSet<object>();

  constructor(proxy: URL) {
    super(KEEPALIVE_OPTS);
    this.#proxy = proxy;
  }

  /**
   * Node's agent makes every socket through here, and is handed the request it is for. For a request
   * that was QUEUED, `options` are those of the socket whose close freed the slot, so their signal was
   * another request's: that request's abort failed this healthy one at once, and this one's own abort
   * could not reach its CONNECT. The request's own entry wins. A request still being constructed - its
   * first, unqueued pass - has no entry yet, and the options it brings are its own.
   *
   * A TUNNEL COUNTS WHILE IT IS BEING OPENED (0.18.0). Node counts a socket once it is there, and a tunnel is there only
   * after the proxy's answer: twenty calls at once, with no connection yet, opened twenty tunnels instead of
   * `maxSockets`. An entry stands for it in Node's list until then, so the calls past the limit wait in Node's queue.
   */
  createSocket(req: object, options: HttpsRequestOptions, cb: (err: Error | null, socket?: Duplex) => void): void {
    // A request that already FAILED - its own CONNECT refused or reset - is destroyed without its signal
    // aborting, as its caller cleared the timer, and Node keeps it at the head of the queue: the socket
    // made for it would answer to nobody until its deadline. It is read as given up, as an aborted one is.
    const own = (req as { destroyed?: boolean }).destroyed ? AbortSignal.abort() : TUNNEL_SIGNALS.get(req);
    const opts = own === undefined ? options : { ...options, [TUNNEL_ABORT]: own ?? undefined };
    const name = this.getName(options);
    const sockets = this.sockets as Record<string, object[] | undefined>;
    const opening = { destroy: (): void => undefined };
    (sockets[name] ??= []).push(opening);
    this.#openingFor.add(req);
    const opened: typeof cb = (err, socket) => {
      const there = sockets[name]!;
      there.splice(there.indexOf(opening), 1);
      if (there.length === 0) delete sockets[name];
      this.#openingFor.delete(req);
      cb(err, socket);
      if (err) this.#openForNext(name, options, req);
    };
    (HttpsAgent.prototype as unknown as { createSocket: (r: object, o: object, c: typeof cb) => void }).createSocket.call(
      this,
      req,
      opts,
      opened,
    );
  }

  /**
   * A tunnel could not be opened, for `failed`. Node opens another one for a waiting request only when a socket closes, and
   * there was none: the first that waits, and has no tunnel on the way, gets its own try, and is told when that fails too.
   */
  #openForNext(name: string, options: HttpsRequestOptions, failed: object): void {
    const requests = this.requests as Record<string, ClientRequest[] | undefined>;
    const next = requests[name]?.find((r) => r !== failed && !r.destroyed && !this.#openingFor.has(r));
    if (next === undefined) return;
    this.createSocket(next, options, (err, socket) => {
      if (err === null) {
        socket!.emit('free'); // to the first in the queue, as Node hands out one it opened for it
        return;
      }
      const waiting = requests[name];
      const at = waiting?.indexOf(next) ?? -1;
      if (at < 0) return; // another tunnel has it by now
      waiting!.splice(at, 1);
      if (waiting!.length === 0) delete requests[name];
      (next as unknown as { onSocket: (s: null, e: Error) => void }).onSocket(null, err);
    });
  }

  override createConnection(
    options: HttpsRequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const host = String(options.host ?? options.hostname ?? '');
    const port = Number(options.port) || 443;
    const authority = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
    const headers: Record<string, string> = { host: authority };
    if (this.#proxy.username !== '' || this.#proxy.password !== '') {
      const user = decodeURIComponent(this.#proxy.username);
      const pass = decodeURIComponent(this.#proxy.password);
      headers['proxy-authorization'] = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    }
    let settled = false;
    const done = (err: Error | null, stream?: Duplex): void => {
      if (settled) {
        stream?.destroy();
        return;
      }
      settled = true;
      callback?.(err, stream as Duplex);
    };
    // WHOSE ABORT ENDS THIS CONNECT: the request it was opened for, while that one waits; once it gives up,
    // the next request still queued for this host - the one the socket will then serve - and only when none
    // waits is the CONNECT abandoned. Node opens every replacement socket for the head of the queue, and
    // leaves a request there after it gave up, so a CONNECT tied to one request stranded the rest.
    const name = this.getName(options);
    const nextWaiting = (): AbortSignal | null | undefined => {
      const next = (this.requests[name] ?? []).find((r) => !r.destroyed);
      return next === undefined ? undefined : (TUNNEL_SIGNALS.get(next) ?? null);
    };
    const signal = (options as { [TUNNEL_ABORT]?: AbortSignal })[TUNNEL_ABORT];
    if (signal?.aborted && nextWaiting() === undefined) {
      done(codedError('PROXY_CONNECT_ABORTED'));
      return undefined;
    }
    const connect = httpRequest({
      host: this.#proxy.hostname.replace(/^\[(.*)\]$/, '$1'),
      port: Number(this.#proxy.port) || 80,
      method: 'CONNECT',
      path: authority,
      headers,
      agent: false,
    });
    // AN ABSOLUTE DEADLINE, not an idle timer: a proxy that trickles its reply re-arms an idle timer with
    // every byte, and the phase never ends. The caller's abort ends it too. The request waiting on this
    // tunnel has no socket yet, so destroying that request leaves the CONNECT running - holding the
    // process open - until the proxy answers.
    let watched: AbortSignal | undefined;
    const abort = (): void => {
      watched = undefined;
      const next = nextWaiting();
      if (next === undefined) connect.destroy(codedError('PROXY_CONNECT_ABORTED'));
      else if (next !== null && !next.aborted) watch(next);
    };
    const watch = (s: AbortSignal): void => {
      watched = s;
      s.addEventListener('abort', abort, { once: true });
    };
    const deadline = setTimeout(() => connect.destroy(codedError('PROXY_CONNECT_TIMEOUT')), REQUEST_TIMEOUT_MS);
    if (signal?.aborted) abort();
    else if (signal) watch(signal);
    const finished = (): void => {
      clearTimeout(deadline);
      watched?.removeEventListener('abort', abort);
    };
    connect.once('connect', (res, socket, head) => {
      finished();
      if (res.statusCode !== 200) {
        socket.destroy();
        done(codedError(`PROXY_CONNECT_${res.statusCode ?? 0}`));
        return;
      }
      if (head.length > 0) socket.unshift(head);
      // TLS to the ENDPOINT, verified as on a direct connection: the default trust store (plus
      // NODE_EXTRA_CA_CERTS), the endpoint's own name for SNI and the certificate check, and
      // nothing taken from the request options that could loosen either.
      const tls = tlsConnect({ socket, ...(isIP(host) === 0 ? { servername: host } : { host }) });
      allowHandshake(tls);
      done(null, tls);
    });
    connect.on('error', (e) => {
      finished();
      done(e);
    });
    connect.end();
    return undefined;
  }
}

const proxyTunnelAgents = new Map<string, ProxyTunnelAgent>();
function proxyTunnelAgent(proxy: URL): ProxyTunnelAgent {
  let agent = proxyTunnelAgents.get(proxy.href);
  if (agent === undefined) {
    agent = new ProxyTunnelAgent(proxy);
    proxyTunnelAgents.set(proxy.href, agent);
  }
  return agent;
}

/** Transport codes for an answer that ARRIVED but cannot be used: the endpoint was reached, so network advice misleads. */
const UNUSABLE_ANSWER = new Set([
  'REDIRECT_CROSS_ORIGIN',
  'REDIRECT_LOCATION_INVALID',
  'REDIRECT_SCHEME_UNSUPPORTED',
  'STATUS_OUT_OF_RANGE',
  'RESPONSE_INVALID',
]);

function decodeBody(stream: Readable, encoding: string | undefined): Readable {
  let decoder: Transform;
  switch ((encoding ?? '').trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      decoder = createGunzip();
      break;
    case 'deflate':
      decoder = createInflate();
      break;
    case 'br':
      decoder = createBrotliDecompress();
      break;
    default:
      return stream;
  }
  // pipe() carries data, not an error or an early close: a body cut off mid-way left the decoder, and the call reading
  // it, waiting for ever. Either one now ends the decoder with an error, which the reader sees.
  stream.once('error', (e: Error) => decoder.destroy(e));
  stream.once('close', () => {
    if (!stream.readableEnded) decoder.destroy(new Error('the response ended before its body did'));
  });
  return stream.pipe(decoder);
}

/** An answer's two timing headers, raw and by name (see `keepAliveFetch`); `endpointTiming` decides what they say. */
const answerHeaders = new WeakMap<Response, { readonly serverTiming: string | undefined; readonly admission: string | undefined }>();

/** An answer's `Content-Digest`, raw and by name: a warm-start part's, checked against its bytes before it is used. */
const answerDigests = new WeakMap<Response, string>();

/**
 * Drop-in replacement for `fetch` over a keep-alive agent. Same contract, warm sockets. A call that ended before any of it
 * was sent is made once more (`again`, 0.18.0).
 */
async function keepAliveFetch(
  url: string,
  init: RequestInit = {},
  redirectsLeft = MAX_REDIRECTS,
  again = true,
): Promise<Response> {
  const target = new URL(url);
  const signal = init.signal as AbortSignal | null | undefined;
  const method = (init.method ?? 'GET').toUpperCase();
  // A string, or the raw bytes of a warm-start part. Anything else is not a body this transport sends.
  const body = typeof init.body === 'string' || init.body instanceof Uint8Array ? init.body : undefined;
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (body !== undefined && headers['content-length'] === undefined) {
    headers['content-length'] = String(Buffer.byteLength(body));
  }
  headers['accept-encoding'] ??= 'gzip, deflate, br';

  return new Promise<Response>((resolve, reject) => {
    const abortError = (): Error => {
      const e = new Error('The operation was aborted');
      e.name = 'AbortError';
      return e;
    };
    if (signal?.aborted) { reject(abortError()); return; }

    const isHttps = target.protocol === 'https:';
    const doRequest = isHttps ? httpsRequest : httpRequest;
    const proxy = proxyForTarget(target);
    const req = doRequest(
      {
        agent: proxy !== null ? proxyTunnelAgent(proxy) : isHttps ? saihmKeepAliveAgentHttps : saihmKeepAliveAgentHttp,
        protocol: target.protocol,
        host: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: target.pathname + target.search,
        method,
        headers,
        maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
        ...(proxy !== null && signal ? { [TUNNEL_ABORT]: signal } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        // A status no Response can carry (an endpoint can send 600 to 999) is a transport failure: thrown here, in the
        // response callback, it would end the process.
        if (status < 200 || status > 599) {
          res.resume();
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(codedError('STATUS_OUT_OF_RANGE'));
          return;
        }
        if (status >= 300 && status < 400 && typeof location === 'string' && redirectsLeft > 0) {
          res.resume();
          if (signal) signal.removeEventListener('abort', onAbort);
          // An unusable Location is a transport failure too, for the same reason.
          let next: URL;
          try {
            next = new URL(location, target);
          } catch {
            reject(codedError('REDIRECT_LOCATION_INVALID'));
            return;
          }
          // So is one to a scheme this transport does not speak (ftp:, data:, file:). Followed, Node refused it as
          // ERR_INVALID_PROTOCOL, which read as a network failure and sent the reader to check the network.
          if (next.protocol !== 'https:' && next.protocol !== 'http:') {
            reject(codedError('REDIRECT_SCHEME_UNSUPPORTED'));
            return;
          }
          // 301/302/303 downgrade to GET and drop the body, matching fetch; 307/308 preserve both.
          const keepMethod = status === 307 || status === 308;
          // But never to ANOTHER ORIGIN with a body: fetch would re-send it there, and a body here can be a sign-in proof
          // (onboarding's signed nonce) that whoever receives it could present first.
          if (keepMethod && init.body !== undefined && next.origin !== target.origin) {
            reject(codedError('REDIRECT_CROSS_ORIGIN'));
            return;
          }
          let nextInit: RequestInit = init;
          if (!keepMethod) {
            // Omit `body` entirely rather than setting it undefined — the project builds with
            // exactOptionalPropertyTypes, under which an explicit undefined is not the same as absent.
            const { body: _dropped, ...rest } = init;
            nextInit = { ...rest, method: 'GET' };
          }
          // A redirect to ANOTHER ORIGIN never carries this request's credentials, as fetch drops them: the bearer token
          // and any cookie were meant for the endpoint, not for wherever it points.
          if (nextInit.headers) nextInit = { ...nextInit, headers: redirectHopHeaders(target, next, nextInit.headers as Record<string, string>) };
          keepAliveFetch(next.toString(), nextInit, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        // 204, 205 and 304 carry no body and are never decoded: a decompressor over an empty body errors, and nothing
        // listens to it here, so that error would end the process.
        const nullBody = status === 204 || status === 205 || status === 304;
        const decoded = nullBody ? null : decodeBody(res, res.headers['content-encoding'] as string | undefined);
        if (nullBody) res.resume();
        /*
         * ONE RESPONSE HEADER IS COPIED ONTO THE Response, BY NAME: `retry-after`, and only as a
         * short run of digits. The rest are deliberately not copied.
         *
         * Copying them all would mean an anonymous whole-object read of attacker-influenced
         * header names and values, which is precisely the shape `server_render_fence` refuses
         * to let through unenumerated. `retry-after` has readers: a 429 names the wait it asks
         * for, and the share events feed waits that long when the body names no wait. Without
         * this copy both read nothing, since every header was dropped here. A date, or any value
         * that is not 1 to 5 digits, is dropped as before.
         */
        const retryAfter = res.headers['retry-after'];
        const wait = typeof retryAfter === 'string' && /^\s*[0-9]{1,5}\s*$/.test(retryAfter) ? retryAfter.trim() : null;
        // A Response refuses a body for 204, 205 and 304, so none is passed. Any other answer Node parsed but a Response
        // cannot carry (a status text with a control character) is a transport failure: thrown here, in the response
        // callback, it would end the process.
        let response: Response;
        try {
          response = new Response(decoded === null ? null : (Readable.toWeb(decoded) as unknown as ReadableStream<Uint8Array>), {
            status,
            statusText: res.statusMessage ?? '',
            ...(wait !== null ? { headers: { 'retry-after': wait } } : {}),
          });
        } catch {
          res.resume();
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(codedError('RESPONSE_INVALID'));
          return;
        }
        // TWO MORE HEADERS ARE READ BY NAME, and kept BESIDE the Response rather than copied onto it: the two the
        // latency objective rides (`Server-Timing` and `SAIHM-Admission`). A value a Response refuses would turn a
        // usable answer into RESPONSE_INVALID, so they are held raw here and judged once, in `endpointTiming`.
        const serverTiming = res.headers['server-timing'];
        const admission = res.headers['saihm-admission'];
        // ONE MORE, the same way: `Content-Digest`, which a restore checks each part against (RFC 9530).
        const contentDigest = res.headers['content-digest'];
        if (typeof contentDigest === 'string') answerDigests.set(response, contentDigest);
        if (typeof serverTiming === 'string' || typeof admission === 'string')
          answerHeaders.set(response, {
            serverTiming: typeof serverTiming === 'string' ? serverTiming : undefined,
            admission: typeof admission === 'string' ? admission : undefined,
          });
        resolve(response);
      },
    );

    // SETTLED HERE, not only destroyed: a request still waiting for its socket - a proxy tunnel being
    // opened - reports its error only once the agent hands it one, so the caller's timeout waited on the proxy.
    function onAbort(): void {
      req.destroy(abortError());
      reject(abortError());
    }
    if (proxy !== null) TUNNEL_SIGNALS.set(req, signal ?? null);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    // NEVER SENT: Node looks at a connection from the pool before it writes to it, and ends the request there when the
    // endpoint has closed it, or sent bytes nobody asked for. A request is written once it has been given its socket, and
    // not before, so without that event nothing of it went out. One that may have been sent in part is never repeated: the
    // endpoint may have carried it out.
    let given = false;
    req.once('socket', () => (given = true));
    req.on('error', (e: Error) => {
      if (!again || given || !req.reusedSocket || signal?.aborted === true) {
        reject(e);
        return;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      keepAliveFetch(url, init, redirectsLeft, false).then(resolve, reject);
    });
    // `end(body)` rather than `write(body); end()` — one call, and it keeps this file free of a
    // `.write(` whose receiver is not a render stream. server_render_fence sweeps every such call
    // and requires each to be either a swept render surface or a written-down exception; an HTTP
    // request body is neither, so the better answer is not to create the site.
    if (body === undefined) req.end();
    else req.end(body);
  });
}

/** A body as bytes, refused past `max`: a warm-start part, or an answer read before it is parsed. */
async function readBytesCapped(res: Response, max: number, method: string): Promise<Uint8Array> {
  const tooLarge = (): SaihmEndpointError =>
    new SaihmEndpointError(0, 'response_too_large', `SAIHM endpoint ${method} response exceeded ${max}B`);
  const body = res.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > max) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks);
}

async function readBodyCapped(
  res: Response,
  max: number,
  method: string,
): Promise<string> {
  const tooLarge = (): SaihmEndpointError =>
    new SaihmEndpointError(
      0,
      'response_too_large',
      `SAIHM endpoint ${method} response exceeded ${max}B`,
    );
  const body = res.body;
  if (!body) {
    const t = await res.text();
    if (Buffer.byteLength(t) > max) throw tooLarge();
    return t;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > max) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * The timing a tool result passes on: `totalMs` measured by this client, from just before the request
 * is sent to the last byte received; `serverMs` from the answer's `Server-Timing: saihm;dur=<ms>`; `admission` from its
 * `SAIHM-Admission`. A field the answer did not send is null; `totalMs` is always this client's own measurement.
 */
export interface EndpointTiming {
  readonly serverMs: number | null;
  readonly totalMs: number;
  readonly admission: 'reserved' | 'shared' | null;
}

/**
 * What one endpoint answer said about itself beyond its result, as this client read it. `timing` is `'malformed'` when
 * the answer sent timing this client cannot use, and absent when it sent none. The rest are read from a recall answer
 * only, and only from one that is an object: the full recall without a cache is a JSON array and carries none of them.
 */
export interface AnswerNotes {
  readonly timing?: EndpointTiming | 'malformed';
  /** Where the answer was served: "origin" or a region id; {@link MALFORMED} when it said something else. */
  readonly servedBy?: string;
  /** The origin time the answer reflects every change up to, re-serialised; absent when it stated none this client reads. */
  readonly asOf?: string;
}

/**
 * The answers of ONE tool call, per endpoint method, the last answer of each method kept. Held in the call's async
 * context, so two tool calls in flight at once never read each other's answers, and a write's follow-up calls under
 * another method (the share re-issue after a remember) cannot stand in for the write's own answer.
 */
const answerNotes = new AsyncLocalStorage<Map<string, AnswerNotes>>();

/** Run `fn` and return, beside its value, what each endpoint method's last answer during it said about itself. */
export async function withAnswerNotes<T>(fn: () => Promise<T>): Promise<{ value: T; notes: ReadonlyMap<string, AnswerNotes> }> {
  const notes = new Map<string, AnswerNotes>();
  const value = await answerNotes.run(notes, fn);
  return { value, notes };
}

/** The longest `Server-Timing` value read; a longer one is refused whole, never read in part. */
const MAX_SERVER_TIMING_CHARS = 4_096;
/** A `dur` as this client takes it: plain decimal milliseconds, at most nine integer digits, never an exponent. */
const SERVER_TIMING_DUR = /^[0-9]{1,9}(?:\.[0-9]+)?$/;

/**
 * The `dur` of the `saihm` metric in a `Server-Timing` value (W3C Server Timing: comma-separated metrics, each a name
 * and `;`-separated parameters whose values are tokens or quoted strings). Null when no metric is named `saihm`: other
 * metrics are an intermediary's, and ignored. `'malformed'` when the value cannot be split, when two metrics are named
 * `saihm`, or when the one there has no single `dur` in plain decimal milliseconds: a missing `dur` is never read as 0.
 */
export function saihmServerMs(header: string): number | null | 'malformed' {
  if (header.length > MAX_SERVER_TIMING_CHARS) return 'malformed';
  // Split outside quoted strings: a `desc` may hold a comma or a semicolon.
  const metrics: string[][] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < header.length; i++) {
    const c = header.charAt(i);
    if (quoted) {
      if (c === '\\') {
        field += c + header.charAt(++i);
        continue;
      }
      if (c === '"') quoted = false;
      field += c;
    } else if (c === '"') {
      quoted = true;
      field += c;
    } else if (c === ';' || c === ',') {
      fields.push(field.trim());
      field = '';
      if (c === ',') {
        metrics.push(fields);
        fields = [];
      }
    } else field += c;
  }
  if (quoted) return 'malformed';
  fields.push(field.trim());
  metrics.push(fields);
  let found = false;
  let dur: number | null = null;
  for (const [name, ...params] of metrics) {
    if (name !== 'saihm') continue;
    if (found) return 'malformed';
    found = true;
    const durs = params.filter((p) => /^dur\s*=/i.test(p)).map((p) => p.slice(p.indexOf('=') + 1).trim());
    if (durs.length !== 1) return 'malformed';
    const raw = durs[0] as string;
    const v = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    if (!SERVER_TIMING_DUR.test(v)) return 'malformed';
    dur = Number(v);
  }
  return found ? dur : null;
}

/**
 * The timing of one answer, or `'malformed'`, or undefined when the answer sent neither timing header: this client
 * never states a timing for a server that states none. Both headers are judged before anything is passed on, and either
 * one unusable withholds the whole, so a malformed header never travels beside a plausible-looking measurement.
 */
export function endpointTiming(
  h: { readonly serverTiming: string | undefined; readonly admission: string | undefined } | undefined,
  totalMs: number,
): EndpointTiming | 'malformed' | undefined {
  const serverMs = h?.serverTiming === undefined ? null : saihmServerMs(h.serverTiming);
  if (serverMs === 'malformed') return 'malformed';
  const said = h?.admission?.trim();
  if (said !== undefined && said !== 'reserved' && said !== 'shared') return 'malformed';
  const admission = said ?? null;
  if (serverMs === null && admission === null) return undefined;
  return { serverMs, totalMs: Math.round(totalMs * 1000) / 1000, admission };
}

/** "origin" or a region id: what a recall answer's `servedBy` may say. */
const SERVED_BY = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * Record what an answer said about itself, for the tool call it belongs to (nothing outside one). `servedBy` that is
 * present but not a name this client accepts becomes {@link MALFORMED}, never absent: absent reads as a server that
 * predates replicas, which answers from the origin, and a miss at the origin is one a reader may act on. `asOf` that is not
 * a time is left out, as the version listing's always was: absent only leaves the answer's lag unbounded.
 */
function noteAnswer(method: string, res: Response, totalMs: number, body: unknown): void {
  const notes = answerNotes.getStore();
  if (notes === undefined) return;
  const timing = endpointTiming(answerHeaders.get(res), totalMs);
  const o =
    method === 'saihm_recall' && typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as { servedBy?: unknown; asOf?: unknown })
      : undefined;
  const servedBy =
    o?.servedBy === undefined ? undefined : typeof o.servedBy === 'string' && SERVED_BY.test(o.servedBy) ? o.servedBy : MALFORMED;
  const asOf = o === undefined ? null : isoTime(o.asOf);
  notes.set(method, {
    ...(timing !== undefined ? { timing } : {}),
    ...(servedBy !== undefined ? { servedBy } : {}),
    ...(asOf !== null ? { asOf } : {}),
  });
}

/** The deepest a status answer's `features` may nest. The four features defined today need five levels. */
const MAX_FEATURES_DEPTH = 16;
/** The most JSON characters a status answer's `features` may take. The four features defined today take about one KiB. */
const MAX_FEATURES_CHARS = 16_384;

/**
 * What THIS identity may use, from a status answer: its `features` object, or null. Absent and null are
 * null: a server that predates the field sends none, and none means no feature. An object passes whole and unread when
 * it is a plain object within both bounds; anything else is null with `malformed` set, so the text can say so.
 *
 * DEPTH IS BOUNDED, not only size, and MEASURED (node 20): `JSON.parse` accepts a million levels of nesting while
 * `JSON.stringify` throws a RangeError near four thousand, inside eight KiB. Passed on, such an object would fail where
 * the tool result is serialised, after this function had already called it acceptable.
 */
export function featuresOf(v: unknown): { readonly features: Record<string, unknown> | null; readonly malformed: boolean } {
  if (v === undefined || v === null) return { features: null, malformed: false };
  if (typeof v !== 'object' || Array.isArray(v) || !boundedJson(v, MAX_FEATURES_DEPTH, MAX_FEATURES_CHARS))
    return { features: null, malformed: true };
  let chars: number;
  try {
    chars = JSON.stringify(v).length;
  } catch {
    return { features: null, malformed: true };
  }
  return chars <= MAX_FEATURES_CHARS ? { features: v as Record<string, unknown>, malformed: false } : { features: null, malformed: true };
}

/**
 * Whether a parsed JSON value nests no deeper than `maxDepth` levels and holds no more than `maxValues` values in all.
 * Iterative, since the value may be far deeper than the stack; and COUNTED, so a value far larger than any it could pass
 * as is refused at once rather than walked whole (and then serialised) first: JSON text of N characters holds fewer
 * than N values, so a count over the character bound already decides it.
 */
function boundedJson(root: object, maxDepth: number, maxValues: number): boolean {
  let values = 0;
  const stack: [unknown, number][] = [[root, 1]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [v, depth] = top;
    values++;
    if (typeof v !== 'object' || v === null) continue;
    if (depth > maxDepth) return false;
    const children: unknown[] = Array.isArray(v) ? v : Object.values(v);
    // Every value found so far counts - walked, waiting, and these - so one over the bound is refused before the rest.
    if (values + stack.length + children.length > maxValues) return false;
    for (const child of children) stack.push([child, depth + 1]);
  }
  return true;
}

// ── Result shapes (the blind endpoint's JSON; bigint -> decimal string, bytes -> hex) ────────────
/**
 * The receipt for one write. Three of the four fields are LOCAL — {@link SaihmProClient.remember}
 * composes them from the envelope this process sealed, not from the endpoint's response — so the
 * provenance is stated per field below and is not merely a matter of what the endpoint chose to echo.
 */
export interface RememberResult {
  /** OURS: the cell identifier this content was stored under (caller-supplied or client-generated). */
  cellId: string;
  /**
   * THE ENDPOINT'S: opaque storage-shard id (hex). The only field here with no local authority — it
   * names endpoint-side storage — so it is the only one a hostile endpoint can choose. Treat it as
   * display-only and fence it before it reaches an agent's context.
   */
  shardId: string;
  /** OURS: the monotonic per-cell sequence number this write was committed at (decimal string). */
  seq: string;
  /**
   * OURS: sha256(ciphertext) (hex) — the anchorable commitment to the stored bytes, read off the
   * envelope sealed in this process. An endpoint-supplied commitment would commit to nothing.
   */
  commitmentHash: string;
  /**
   * THE ENDPOINT'S: when the origin committed this write (ISO-8601 UTC with milliseconds), or null when the endpoint
   * did not state a time this client can read. Lets a consumer of the change feed match this write's own report.
   */
  at: string | null;
  /**
   * Present when this write left existing grants of the cell on the previous version. Every write seals the cell
   * under a new key and a grant carries the key of one version, so a grant made before this write cannot open it
   * until it is re-issued. See {@link ShareReissueReport}.
   */
  shares?: ShareReissueReport;
}

/**
 * What became of the grants a write left on an older version. Counts are this client's own: a grant counts as
 * re-issued only when this client built a new share for it and the endpoint accepted that share.
 */
export interface ShareReissueReport {
  reissued: number;
  /**
   * Grants that were not re-issued. `recipient` is set only when it was read off a share signed by THIS identity for
   * this cell; it is `null` when the endpoint's entry did not verify, so an endpoint cannot name a recipient here.
   */
  notReissued: Array<{ recipient: string | null; reason: ShareReissueSkip }>;
  /**
   * True when the endpoint listed grants this client did not examine: the walk stopped at its page bound, at a page
   * it could not continue from, or at a failed request. The counts above then cover only the grants examined.
   */
  incomplete: boolean;
}

/**
 * - `unverified`: the share is not this identity's grant of this cell to that recipient, or the recipient record does
 *   not verify against the recipient.
 * - `no_record`: the endpoint holds no recipient record for this grant (grants made before re-issue existed); share
 *   the cell again with `saihm_share`.
 * - `revoked`: this process revoked the grant; it is not re-issued even though the endpoint listed it.
 * - `refused`: the endpoint did not accept the new share.
 * - `unavailable`: the re-issue request failed (an older endpoint, a newer write of the cell, or no connection).
 */
export type ShareReissueSkip = 'unverified' | 'no_record' | 'revoked' | 'refused' | 'unavailable';

/** Grants per re-issue request and per page; the endpoint's page size. */
const REISSUE_PAGE = 16;
/** Pages followed for one write, so one write re-issues at most REISSUE_PAGE × MAX_REISSUE_PAGES grants. */
const MAX_REISSUE_PAGES = 64;

/** The share events feed renews a rejected token at most this often, so a token that keeps failing does not keep the
 *  onboarding route busy. */
const FEED_RENEW_INTERVAL_MS = 900_000;
const HEX64_RE = /^[0-9a-f]{64}$/;

/** An own data property of a JSON value, never a prototype-chain lookup. */
function ownField(o: unknown, k: string): unknown {
  return o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)
    ? (o as Record<string, unknown>)[k]
    : undefined;
}

/**
 * A shared read's content envelope, decoded and checked: written under the pinned agentIdHash, for the cell asked for,
 * carrying the pinned sharer's signing key, and verified (its signature and commitment). `recordKey` is the key of a
 * sharer record already verified against the pin; without one, the envelope's key must itself hash to the pin. The key
 * check comes BEFORE the signature check, so the key is bound to the pin before anything uses it, and a key that is
 * not the pinned one is refused for that (`sharer_key_mismatch`) rather than as a signature that failed.
 */
function checkedSharedEnvelope(
  contentWire: WireEnvelope,
  cellId: string,
  pin: Uint8Array,
  recordKey: Uint8Array | undefined,
): BlindEnvelope {
  let env;
  try {
    env = decodeEnvelope(contentWire);
  } catch {
    throw new SaihmEndpointError(
      502,
      'malformed_envelope',
      `endpoint returned a malformed content envelope for cell '${cellId}'`,
    );
  }
  if (!ctEqual(env.agentIdHash, pin)) {
    throw new SaihmEndpointError(
      502,
      'foreign_envelope',
      'shared content envelope is not signed by the pinned sharer',
    );
  }
  if (env.cellId !== cellId) {
    throw new SaihmEndpointError(
      502,
      'cell_mismatch',
      `endpoint returned cell '${env.cellId}' for requested '${cellId}'`,
    );
  }
  const keyPinned =
    recordKey !== undefined
      ? ctEqual(env.mldsaPubKey, recordKey)
      : ctEqual(createHash('sha256').update(env.mldsaPubKey).digest(), pin);
  if (!keyPinned) {
    throw new SaihmEndpointError(
      502,
      'sharer_key_mismatch',
      'shared content envelope does not carry the pinned sharer key',
    );
  }
  if (!verifyEnvelope(env)) {
    throw new SaihmEndpointError(
      502,
      'unverified_envelope',
      `shared content envelope for cell '${cellId}' failed verification`,
    );
  }
  return env;
}

/**
 * The `staleShares` page of an endpoint response, structurally. Nothing in it is trusted; every grant is verified
 * before it is used. `after` is where the next page starts: the endpoint's cursor when it is a recipient id, or, when
 * the page lists more grants than this client handles in one page, the recipient of the last grant it handles, so
 * the grants it dropped are listed again on the next page. `stuck` is set when there is more to read and no usable
 * cursor to read it with.
 */
function staleGrantsPage(r: unknown): { grants: unknown[]; after: string | null; stuck: boolean } | undefined {
  const page = ownField(r, 'staleShares');
  const grants = ownField(page, 'grants');
  if (!Array.isArray(grants)) return undefined;
  const cursor = (v: unknown): string | null => (typeof v === 'string' && HEX64_RE.test(v) ? v : null);
  if (grants.length <= REISSUE_PAGE) return { grants, after: cursor(ownField(page, 'after')), stuck: false };
  const after = cursor(ownField(grants[REISSUE_PAGE - 1], 'recipient'));
  return { grants: grants.slice(0, REISSUE_PAGE), after, stuck: after === null };
}

export interface RecalledCell {
  cellId: string;
  /** The decrypted plaintext (opened client-side; the endpoint never saw it). */
  plaintext: string;
  /** The committed sequence number of the returned envelope (decimal string). */
  seq: string;
  /**
   * sha256(ciphertext) (hex), RECOMPUTED locally from the opened envelope's ciphertext -- never the
   * endpoint's `publicMeta` echo, which nothing on this path authenticates.
   */
  commitmentHash: string;
  /**
   * A shared read only: the grant the endpoint says served the read (hex), when it sends one. Not authenticated: it is
   * for comparing a copy with its `shareStates` entry.
   */
  grant?: string;
  /**
   * A shared read only (0.14.3): the sharer's agent ID (64 lowercase hex) the read was pinned to, which the memory's
   * signing key was checked against. It travels with the memory so every copy of the result names whose memory it is.
   * Absent on this identity's own memories.
   */
  sharer?: string;
  /**
   * One of this identity's own memories only (0.18.0): when this version was saved, by the clock of the device that saved
   * it (ISO-8601 UTC), as its envelope states it. Nothing on this path checks it: it is for a person to read. Absent where
   * it is not known, as for a version that the copy on this device took in before 0.18.0.
   */
  savedAt?: string;
}

/** {@link RecalledCell.savedAt} as it was kept, or from an envelope's milliseconds; nothing for what is no time of a year up to 9999. */
function savedAtOf(at: unknown): { savedAt?: string } {
  const ms = typeof at === 'bigint' && at > 0n && at <= 8_640_000_000_000_000n ? new Date(Number(at)).toISOString() : at;
  const savedAt = isoTime(ms);
  return savedAt === null ? {} : { savedAt };
}

/**
 * A cell another agent has granted to this one, as ANNOUNCED by the endpoint during a recall.
 *
 * A POINTER, NOT A CELL, and NOT A FACT. The announcement row carries no envelope and no signature —
 * nothing here is authenticated, and a hostile endpoint can fabricate one at will. It is a claim that
 * `sharer` granted `cellId`; only {@link SaihmProClient.recallShared} authenticates that claim, by
 * verifying the share signature with the signing key of a sharer agentIdHash the caller pinned
 * OUT-OF-BAND (the key from the sharer's record, or from the cell's own envelope, checked against the
 * pin). Since 0.14.3 an announcement names all that such a read takes, its `sharer` and its `cellId`,
 * so the out-of-band rule is the caller's to keep: pin the agent ID the user gave, never
 * this `sharer`, which the endpoint chose. A read pinned to it proves only that the holder of that
 * agentIdHash wrote the cell, not who the holder is. Never present these as held memories and never
 * auto-resolve them: acting on them unprompted would let the endpoint choose which fetches this client
 * performs, and whose content it reads.
 */
export interface SharedAnnouncement {
  /** The SHARER's agentIdHash (hex), as claimed by the endpoint. Pin it out-of-band before trusting it. */
  sharer: string;
  /** The shared cell id, as claimed. Collides freely with this agent's own cellIds — they share no namespace. */
  cellId: string;
  /** Grant scope as claimed by the endpoint (e.g. `"read"`). */
  scope: string;
  /**
   * Expiry as CLAIMED by the endpoint: a decimal epoch STRING, or `null` for a grant that never
   * expires — which is the server's DEFAULT, not an edge case. Parse with `BigInt`, never `Number`:
   * the reason is the WIRE TYPE, not magnitude. The endpoint stringifies a bigint, and this field is
   * unauthenticated, so the value is whatever the endpoint sent — `Number` would coerce `null` to 0,
   * `''` to 0 and a non-numeric claim to NaN, each of which reads as a plausible expiry. (An earlier
   * cut of this comment claimed an epoch "overflows exact-integer range". It does not: an MPS epoch
   * is ~5e5 today and gains 1 per hour, some eleven orders of magnitude below MAX_SAFE_INTEGER. The
   * mandate was right, the justification was invented — do not restore it.) Deliberately kept as the
   * raw claimed string and NOT checked to be numeric here — expiry is enforced by the endpoint at
   * resolution time, and rejecting a row on an unauthenticated field would only add a way to hide a
   * live grant. So a conforming endpoint always sends digits, but a hostile one need not: guard the
   * `BigInt` call, or check `/^[0-9]+$/` first. Display hint only; sanitise before rendering.
   */
  expiryEpoch: string | null;
  /** Always `false` — a structural reminder that nothing on this row has been authenticated. */
  verified: false;
}

/**
 * The result of {@link SaihmProClient.recallWithShared}: this agent's own opened cells, plus whatever
 * share announcements the SAME response carried. The two travel together so they can never be
 * cross-attributed between concurrent recalls — see `recallWithShared`.
 */
/**
 * How a recall query matches a memory (0.16.0), case-insensitively: every word of it must appear, in any order, and a
 * part in double quotes must appear as that exact phrase, so `"release plan"` needs the phrase and `plan release` finds
 * "the release plan" too. Before, the whole query was one phrase, so two words matched only side by side and in that
 * order. A double quote with no partner is a space (0.16.0): `"release plan` was the word `"release`, which no
 * memory holds. Undefined, which filters nothing, for no query or one with no words (empty = all, as before).
 */
export function recallQueryMatcher(query: string | undefined): ((text: string) => boolean) | undefined {
  const terms = recallQueryTerms(query);
  if (terms.length === 0) return undefined;
  return (text: string): boolean => {
    const t = comparable(text);
    return terms.every((term) => t.includes(term));
  };
}

/**
 * A text as a query is compared with it (0.18.0): no case, and one form for each letter. An accented letter can be stored as
 * one character or as a letter and its mark, which look the same: macOS and some editors write the second, so "Müller"
 * typed one way did not find "Müller" saved the other way.
 */
const comparable = (text: string): string => text.toLowerCase().normalize('NFC');

/** The words and quoted phrases of a query, each once, as {@link recallQueryMatcher} looks for them; none for no query. */
function recallQueryTerms(query: string | undefined): readonly string[] {
  const terms = new Set<string>();
  for (const m of comparable(query ?? '').matchAll(/"([^"]*)"|([^\s"]+)/g)) {
    const term = m[1] ?? m[2] ?? '';
    if (term !== '') terms.add(term);
  }
  return [...terms];
}

/** How many words of a query that found nothing are counted one by one (0.18.0): a pasted sentence is not a search. */
export const QUERY_WORDS_COUNTED = 16;

/**
 * How many of `cells` hold each word of `query`, for one that no memory matches; none for a query of one word. A word is
 * given as a first line is ({@link memoryFirstLine}): on one line, and cut where it is long.
 */
function wordCounts(query: string | undefined, cells: readonly RecalledCell[]): { word: string; memories: number }[] {
  const terms = recallQueryTerms(query);
  if (terms.length < 2) return [];
  const texts = cells.map((c) => comparable(c.plaintext));
  return terms.slice(0, QUERY_WORDS_COUNTED).map((word) => ({ word: memoryFirstLine(word), memories: texts.filter((t) => t.includes(word)).length }));
}

/**
 * Why a search did not look at every memory (0.18.0): `loading`, the others are being read and a later search finds them;
 * `allowance`, the plan has no reads left; `unreadable`, the service could not read them just now; `failed`, the reading
 * stopped; `not-loaded`, reading them all is more than a search does unasked (see `tooManyReads`); `refused`, they came, and
 * this client could not open them ({@link RecallWithShared.refused}).
 */
export type Unsearched = 'loading' | 'allowance' | 'unreadable' | 'failed' | 'not-loaded' | 'refused';

export interface RecallWithShared extends CopyNotice {
  /** This agent's own cells, opened and authenticated. Identical to what {@link SaihmProClient.recall} returns. */
  cells: RecalledCell[];
  /**
   * How many of this agent's own cells the query was matched against (0.16.0): all of them, before the filter, or those that
   * are here when the answer is a part (see `complete`).
   */
  searched: number;
  /** Whether every memory was looked at (0.18.0). Never false unless the caller took parts ({@link ReadOpts.parts}). */
  complete: boolean;
  /** How many memories were not looked at (0.18.0): their current text is not on this device. 0 when `complete`. */
  missing: number;
  /** Why, when some were not (0.18.0). */
  reason?: Unsearched;
  /** With `reason: 'not-loaded'`: what made it too many for a search to read by itself. */
  tooMany?: TooManyReads;
  /** With `reason: 'allowance'`: how this key gets more reads, as one or more sentences (see {@link MORE_READS}). */
  moreReads?: string;
  /** With every reason but `not-loaded`: what a search that takes no parts fails with over them. */
  failure?: unknown;
  /**
   * The memories that came and that this client cannot take, each with its error: one that does not open with this key, or an
   * older version than was seen here. They count in `missing`; `reason` is `refused` when no others are missing.
   */
  refused?: ReadonlyArray<{ readonly cellId: string; readonly why: unknown }>;
  /** The ids of the others that are missing: listed when this search began, and not read. */
  notRead?: readonly string[];
  /**
   * How many more memories this identity has that only a newer version of this package reads, when the endpoint says so (0.18.0).
   * They count in none of the numbers here, and `complete` says nothing of them.
   */
  needNewer?: number;
  /**
   * With a query of two or more words that no memory holds all of (0.18.0): each of its first words, and how many of the
   * memories searched hold that one. Most searches that wrongly read as "nothing there" had one word too many.
   */
  words?: readonly { readonly word: string; readonly memories: number }[];
  /**
   * With a query, after a list of first lines that named some memories by their id alone (0.17.0): those of them that
   * start with SAIHM-PROFILE and do not match the query, by their first line. Every session looks for its profile on that
   * list (see {@link SaihmProClient.firstLines}); on a device that had not loaded it, this is where it is first seen.
   * They are not in `cells` and do not count as shown.
   */
  profiles?: readonly FirstLineRow[];
  /** Unauthenticated pointers — read {@link SharedAnnouncement} before surfacing any of these. */
  announcements: SharedAnnouncement[];
  /** `true` when the endpoint announced more than the cap and the list was cut. Surface it: a silently
   *  truncated listing reads as "these are all your grants" when it is not. */
  announcementsTruncated: boolean;
  /**
   * `true` when an announcement was left out BEFORE any cut: one this client cannot carry (a field that is not the
   * type it must be, or over {@link MAX_ANNOUNCEMENT_FIELD_CHARS}). Such a row is skipped wherever it stands, so the
   * kept list is then not one END of the endpoint's order, and no end may be named for it. A repeat of a pointer
   * already kept is not counted: it withholds nothing.
   */
  announcementsSkipped: boolean;
  /**
   * What the answer that carried the pointers says of them (0.18.0), beside them because a recall can take several answers:
   * the order it lists them in, where that is one this client knows, and how many there are, where it says so.
   */
  announcementsOrder?: 'newest-first' | 'grant-order';
  announcementsTotal?: number;
}

/** {@link RecallWithShared.announcementsOrder} and its total, from the answer the pointers came in. */
function announcedAs(answer: unknown): Pick<RecallWithShared, 'announcementsOrder' | 'announcementsTotal'> {
  const [order, total] = [ownField(answer, 'sharedOrder'), ownField(answer, 'sharedTotal')];
  return {
    ...(order === 'newest-first' || order === 'grant-order' ? { announcementsOrder: order } : {}),
    ...(typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? { announcementsTotal: total } : {}),
  };
}

export interface ForgetResult {
  cellId: string;
  shardId: string;
  /**
   * Whether the erasure is ATTESTED: true only when the endpoint states `complete: true` WITH a destruction anchor of
   * the agreed shape (then `destructionAnchor` carries it), false for any other boolean it states — the value the
   * erasure line carries. False means this client cannot point at the destruction, not that none happened.
   */
  complete: boolean;
  /**
   * THE ENDPOINT'S: why `complete` is false — `'not-found'` for an id that never existed or was already erased,
   * `'not-attested'` when the store could not persist the deletion durably (forget the id again later). Present only
   * beside `complete: false`, and only as one of these two; undefined when the endpoint names none (an older server).
   */
  reason?: 'not-found' | 'not-attested';
  /**
   * THE ENDPOINT'S record of the key destruction: present only when it states `complete: true` with an anchor of the
   * agreed shape (1 to 256 of `A-Z a-z 0-9 . _ : -`), copied verbatim — the same anchor the erasure line carries.
   * Store it; compare it only for equality; never interpret it.
   */
  destructionAnchor?: string;
  sharesPurged: number;
  steps: ReadonlyArray<{ step: string; success: boolean; detail: string }>;
  epoch: string;
  /**
   * THE ENDPOINT'S: when it performed the erasure (ISO-8601 UTC with milliseconds), or null when it states none this
   * client can read — same convention as {@link RememberResult.at}.
   */
  at: string | null;
  /**
   * Set by THIS CLIENT, never by the endpoint, when the local copy of this memory could not be purged, whatever the
   * endpoint answered. `undefined` on every other path. See {@link SaihmProClient.forget}.
   */
  localCacheResidual?: string;
  /**
   * Set by THIS CLIENT, never by the endpoint, when the erasure succeeded but the downstream erasure
   * feed line could not be written — so nothing derived from this cell has been told to purge it.
   *
   * Deliberately NOT folded into `localCacheResidual`: that field states that PLAINTEXT may remain
   * in a local cache, which is a different subsystem and a different remedy. An operator who read a
   * feed failure under that name would go looking for a cache file that is perfectly fine.
   */
  feedResidual?: string;
}

/** One own cell in a version listing, as the endpoint's index states it: metadata only, no content. */
export interface ListedVersion {
  /** THE ENDPOINT'S claim of the cell id. */
  cellId: string;
  /** The version's sequence number (decimal string), or null when the endpoint's index does not state one. */
  seq: string | null;
  /** The commitment to that version's ciphertext (64 hex). Two versions are equal only when seq AND commitment are. */
  commitment: string;
  /** The cell's place in the order this identity's cells were first saved, 0 for the first (0.18.0); absent where the endpoint does not state it. */
  n?: number;
}

/**
 * One page of the version listing of this identity's own cells (`saihm_recall` with `listOnly`). The listing is
 * complete once a page answers `next: null`; only a complete listing may end anything.
 */
export interface VersionListing {
  cells: ListedVersion[];
  /** The `after` for the next page, or null on the last one. */
  next: string | null;
  /** When the origin began the listing, when it says (ISO-8601 UTC with milliseconds). */
  asOf?: string;
  /** How many more memories there are that this version does not read, when the endpoint says so (0.18.0; see {@link needNewerIn}). */
  needNewer?: number;
}

/** The highest number of memories that only a newer version reads which an answer is believed to name. */
const MAX_NEED_NEWER = 1_000_000;

/**
 * How many more memories this identity has that a newer version of this package reads and this one does not (0.18.0): an endpoint
 * that leaves such memories out for a client that does not know them says so beside the list, by `needNewer`, a whole number
 * from 1 to {@link MAX_NEED_NEWER}. Undefined for everything else, which is no such number.
 */
function needNewerIn(answer: unknown): number | undefined {
  const n = ownField(answer, 'needNewer');
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= MAX_NEED_NEWER ? n : undefined;
}

/** The most entries one page may hold; endpoints send far fewer, and a page above this is refused, never cut. */
export const MAX_LISTING_PAGE = 4_096;
/**
 * The most listing pages a recall with the copy on reads; a listing that runs past it fails the recall. About a million
 * cells at the hosted page size of 1,000, far past what one copy holds.
 */
export const MAX_COPY_LISTING_PAGES = 1_024;
/**
 * How the error opens when the copy could not be checked against the service; the cause's own message follows as the
 * next sentence. It promises no retry: at a hard cap, or with a certificate this machine does not trust, trying again
 * cannot help, and the cause says what does. "Nothing was lost" and not "nothing was changed", which right after
 * "changes made elsewhere" read as "no changes were found".
 */
const COPY_CHECK_FAILED =
  'Recall stopped: the copy of your memories kept here could not be checked for changes made elsewhere, so it was ' +
  'not used. Nothing was lost.';

/**
 * Marker for an endpoint error whose message is this package's own opening, a space, and then a cause's message. It
 * holds the opening, so the renderer fences the two apart: fenced as one message under one budget, the opening spent
 * the room the cause needed, and a certificate this machine does not trust rendered without the warning never to turn
 * certificate checks off (R14). A module-local symbol, like {@link PATH_BEARING}: only errors this package made carry
 * it, and text an endpoint chose cannot.
 */
const OWN_OPENING = Symbol('saihm.ownOpening');

/**
 * The opening this package put before the cause in `e`'s message, while the message still begins with it; otherwise
 * undefined. Never throws: it runs on the failure path, inside the renderer whose contract is that it never crashes.
 */
export function ownOpeningOf(e: SaihmEndpointError): string | undefined {
  try {
    const opening: unknown = (e as unknown as Record<symbol, unknown>)[OWN_OPENING];
    return typeof opening === 'string' && typeof e.message === 'string' && e.message.startsWith(`${opening} `)
      ? opening
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The message of the cause an error carries after this package's opening (see {@link ownOpeningOf}), or the error's
 * own message when it carries none. For a reader that tells causes apart by how their message begins. A cause whose
 * own opening was folded into this one (see `withOpening`) is read after both: none that reader checks has one.
 */
export function causeMessageOf(e: SaihmEndpointError): string {
  const opening = ownOpeningOf(e);
  return opening === undefined ? e.message : e.message.slice(opening.length + 1);
}

/**
 * An endpoint error with the cause's status and code whose message is `opening`, this package's own text, followed by
 * the cause's message as its own sentence (a lower-case first letter made a capital). Marked (see
 * {@link OWN_OPENING}), so the renderer gives the cause the budget it has alone. The cause must be one that renders at
 * the message budget alone - an endpoint error, or a throw that is not path-bearing or a configuration error - and both
 * callers below hand it only those.
 */
function withOpening(opening: string, cause: unknown, otherwise: string): SaihmEndpointError {
  const e = cause instanceof SaihmEndpointError ? cause : undefined;
  const why = cause instanceof Error ? String(cause.message) : otherwise;
  const sentence = /^[a-z]/.test(why) ? why.charAt(0).toUpperCase() + why.slice(1) : why;
  const err = new SaihmEndpointError(e?.status ?? 0, e?.code, `${opening} ${sentence}`);
  // A cause that opens with this package's own text keeps it ours (0.14.3): the two openings are fenced as one, before
  // the rest of the cause, so the endpoint a transport failure's opening names cannot cut the remedy after it.
  const inner = e === undefined ? undefined : ownOpeningOf(e);
  const own = inner !== undefined && sentence.startsWith(`${inner} `) ? `${opening} ${inner}` : opening;
  Object.defineProperty(err, OWN_OPENING, { value: own, enumerable: false });
  return err;
}

/**
 * A call's transport failure: `opening` names the call and the endpoint, `rest` the reason and the remedy. The opening
 * is marked as this package's own (see {@link OWN_OPENING}), so the renderer fences it apart from the rest: a long
 * SAIHM_ENDPOINT_URL is cut inside the opening and never cuts the remedy, which before 0.14.3 it did (a certificate
 * this machine does not trust lost "Never disable certificate checks" to a long path). Both parts are this package's
 * text and the operator's own setting; nothing in either is the endpoint's.
 */
function transportFailure(opening: string, rest: string): SaihmEndpointError {
  const err = new SaihmEndpointError(0, 'network', `${opening} ${rest}`);
  Object.defineProperty(err, OWN_OPENING, { value: opening, enumerable: false });
  return err;
}

/** The origin of an address, as a sign-in and an erase name it (0.18.0). One that does not parse is left to the request. */
const originOf = (address: string): string => {
  try {
    return new URL(address).origin;
  } catch {
    return address;
  }
};

/** The origin of the one address SAIHM_OLD_SIGN_IN_ADDRESS names (0.18.0). */
function oldSignInOrigin(address: string): string {
  const origin = originOf(address);
  if (!/^https?:\/\/[^\s,]+$/.test(origin))
    throw new Error('SAIHM_OLD_SIGN_IN_ADDRESS must be one address, such as https://memory.example.com. Fix it or leave it out, then start a new session.');
  return origin;
}

/** The answers to a request for a number that say the address does not offer this sign-in (0.18.0): it does not know the route. */
const SIGN_IN_NOT_OFFERED: ReadonlySet<number> = new Set([404, 405, 410, 501]);

/**
 * The address this client calls does not take what it signed (0.18.0): the service there offers no such sign-in, or SAIHM
 * does not know that address. The address is named in the opening, marked as {@link transportFailure} marks it, so a long
 * one is cut there and never cuts what to do. Exported for the render tests.
 */
export function addressNotTaken(status: number, code: 'sign_in_not_offered' | 'address_not_known', address: string, left = 'No sign-in was made.'): SaihmEndpointError {
  const said = code === 'sign_in_not_offered' ? 'does not offer the sign-in that this version of SAIHM uses.' : 'is not one that SAIHM takes a sign-in or an erase for.';
  const named = `${safeEndpoint(address).replace(/\/$/, '')} ${said}`;
  const rest = originOf(address) === originOf(DEFAULT_ENDPOINT)
    ? `Try again in a few minutes; if it stays, email ops@saihm.net. ${left}`
    : `Set SAIHM_ENDPOINT_URL to ${DEFAULT_ENDPOINT}, or ask whoever runs that address to ` +
      `${code === 'sign_in_not_offered' ? 'update it' : 'write to ops@saihm.net'}. ${left}`;
  const err = new SaihmEndpointError(status, code, `The address ${named} ${rest}`);
  Object.defineProperty(err, OWN_OPENING, { value: `The address ${named}`, enumerable: false });
  return err;
}

/** A number the service sent, signed: what a sign-in, a checkout and a free start carry. `v`, `aud` and `key` from 0.18.0. */
interface SignedNumber {
  readonly nonce: string;
  readonly signature: string;
  readonly v?: 2;
  readonly aud?: string;
  readonly key?: string;
}

/**
 * The error a recall with the copy on fails with when the copy could not be checked. Nothing more is asked of the
 * endpoint after it, so nothing more is charged. A cause here is the failure of a listing request (which reads and
 * writes no file) or of a listing page. Exported for the render tests.
 */
export function copyCheckFailed(cause: unknown): SaihmEndpointError {
  return withOpening(COPY_CHECK_FAILED, cause, 'the check failed');
}

/**
 * What a write refused as stale says (`BLIND_STALE_SEQ`: the endpoint holds a version numbered at or past this one, so
 * one was written there that this write did not start from). Bare, the refusal read "409 Conflict (BLIND_STALE_SEQ)"
 * with no way forward. Which text is true depends on what is there now, and each is chosen only where it is:
 * - `changed`: a version newer than the one this device last read or saved is there (written by another device or
 *   session, or by this one when an answer was lost). Reading it by its cellId shows that version, after which the edit
 *   goes through. The text names `baseSeq` too (0.17.0): a host that starts a process for each call reads in one and edits
 *   in another, which was shown nothing, so only the number read carries the read over to the edit.
 * - `erased`: the memory this device had read or saved is gone: it was erased. The endpoint keeps its sequence number
 *   and refuses a write at or below it, but stores one past it, from a device whose mark is the last version's, as the
 *   memory again; so an edit of a memory this process knows to be erased is refused here before its write, in this
 *   text (see `refuseIfKnownErased`). Only a new memory could keep the text.
 * - `used`: the cellId names no memory this device ever read, and the endpoint has used it: for a memory erased since,
 *   or one saved elsewhere just before this write. Either way only a new memory could keep the text.
 * An erasure is deliberate, and may have been made elsewhere by the user: neither text invites saving the text again
 * without the user's say.
 */
type StaleWrite = 'changed' | 'erased' | 'used';
const STALE_EDIT =
  'This memory has changed since this device last read or saved it, so your edit was not saved. Read it by its cellId, ' +
  'then make your edit again, with baseSeq set to the seq you read.';
const ERASED_EDIT =
  'This memory was erased, so your edit was not saved. Ask the user before saving this text again as a new memory ' +
  'without a cellId.';
const ID_USED =
  'This cellId was already used by a memory saved earlier, which may since have been erased, so this one was not ' +
  'saved under it. Ask the user before saving this text as a new memory without a cellId.';
/**
 * What an edit refused HERE says (0.17.0), with the code of a stale write and nothing written: it does not start from the
 * newest version this process knows (see `SaihmProClient.editStart`), so its caller may not have seen the text it would
 * replace. One text for every such edit: nothing shown yet, an older version shown, an older or unknown `baseSeq`.
 */
const UNSHOWN_EDIT =
  'Read this memory by its cellId, then make your edit again, with baseSeq set to the seq you read. Nothing was saved: ' +
  'the memory may hold text you have not been shown.';
/** ...and when `baseSeq` names a version of a memory that is not there, and was never read or saved on this device. */
const NO_SUCH_BASE =
  'Ask the user before saving this text as a new memory without a cellId. Nothing was saved: no memory has this cellId ' +
  'now, so the one you are editing may have been erased.';
/** A `baseSeq` that is no version number, or names one of no memory. */
const BASE_SEQ_INVALID =
  'baseSeq is the seq of the version your edit starts from, a whole number as a recall shows it, and goes with cellId. ' +
  'Nothing was saved.';

/** The refusal of an edit made on this device, with nothing written: the code of a stale write, and `text` alone. */
const refusedEdit = (text: string): SaihmEndpointError => new SaihmEndpointError(409, 'BLIND_STALE_SEQ', text);

/** The version an edit's caller says it starts from (`RememberOpts.baseSeq`), or undefined when it names none. */
function baseSeqOf(opts: RememberOpts): bigint | undefined {
  const given: unknown = opts.baseSeq;
  if (given === undefined || given === null) return undefined;
  const seq = opts.cellId === undefined ? null : seqFromDecimal(String(given));
  if (seq === null) throw new SaihmEndpointError(0, 'invalid_input', BASE_SEQ_INVALID);
  return seq;
}

/**
 * The longest text one memory holds on the hosted service, in bytes of UTF-8 (0.17.0): one per plain English character,
 * two to four for the others. The service drops a request over 1 MiB (1,048,576 bytes) without saying why, and a memory
 * travels as two characters for each byte, beside fields that do not grow with its text. A text of this length fits with
 * the longest cell id and plan name there are, with room for what the service itself adds to a request on its way: a test
 * measures the requests. The text is what is bounded, not the request, so that what the refusal and the status say is the
 * rule itself, and it is applied before anything is read or sent.
 */
export const MAX_MEMORY_TEXT_BYTES = 518_000;
/** Whether `endpoint` is the hosted service, whose limits this client knows. Another endpoint may allow more, or less. */
export const isHostedService = (endpoint: string): boolean => new URL(endpoint).hostname === new URL(DEFAULT_ENDPOINT).hostname;
/** What a memory too long for the hosted service is refused with: the way out, its size, and the limit in characters. */
const tooLongText = (bytes: number): string =>
  `Split this memory into smaller ones and save each. Nothing was saved: its text is ${bytes.toLocaleString('en-US')} bytes, and one ` +
  `memory holds up to ${MAX_MEMORY_TEXT_BYTES.toLocaleString('en-US')}: that many characters of plain English, fewer with accents, emoji or other scripts.`;

/**
 * The number of the version an edit starts from, and what its own read of the memory found, when it made one (see
 * `SaihmProClient.editStart`): `found`, `gone` (the endpoint's own "no such cell") or `unread` (an answer this client
 * cannot read). A refusal as stale is told by it (see `whyRefusedAsStale`).
 */
interface EditStart {
  readonly from: bigint;
  readonly read?: 'found' | 'gone' | 'unread';
}

/** Whether a write's failure is the endpoint's refusal of it as stale. */
function refusedAsStale(cause: unknown): cause is SaihmEndpointError {
  return cause instanceof SaihmEndpointError && cause.code === 'BLIND_STALE_SEQ';
}

/**
 * A write's failure, with the remedy put first when the endpoint refused it as stale; any other failure unchanged.
 * Exported for the render tests.
 */
export function staleWriteRefusal(cause: unknown, why: StaleWrite): unknown {
  return refusedAsStale(cause)
    ? withOpening(why === 'erased' ? ERASED_EDIT : why === 'used' ? ID_USED : STALE_EDIT, cause, '')
    : cause;
}

/** What a forget says when the copy's file may still hold the memory it erased, and any later answer of one that is gone. */
const copyMayRemain = (what: string, file: string): string =>
  `the copy on this device could not be cleaned: ${what} may remain in ${file} ` +
  'until the next save there succeeds. To remove it now, delete that file: a later search makes a new one';
/** How a sentence on what could not be saved begins beside an answer: one with every memory, or one that says what it lacks. */
const wholeBut = (whole: boolean): string => (whole ? 'this answer is complete, but ' : '');
/** What an answer says when the copy could not be saved (0.17.0): what that costs, and what to do. */
const copyUnsaved = (file: string, whole: boolean): string =>
  `${wholeBut(whole)}the copy of your memories on this device could not be saved in ${file}: the next session ` +
  "here reads again what that file lacks, and each read counts toward your plan's allowance. Check that the disk has room " +
  'and that the file can be read and written; a later search tries again';

/** What more reads take, when a plan has none left (0.18.0). */
export const MORE_READS = "To read more of them, upgrade, or wait for a paid plan's next month.";

/** What an answer says when the marks file SAIHM_SEQ_STATE_PATH names could not be written (0.18.0): what that costs, and what to do. */
const marksUnsaved = (code: string, whole: boolean): string =>
  `${wholeBut(whole)}the file SAIHM_SEQ_STATE_PATH names could not be written (${code}): the next session here does ` +
  'not know which versions this one has seen. Check that the disk has room and that the file can be read and written';

/** Beside an answer when the copy of your memories on this device could not be saved: a sentence that says so, once. */
export interface CopyNotice {
  localCacheResidual?: string;
}

/** What a recall knew before its first request: the turn (see {@link GoneRecords}) and the feed's erasures. */
interface AskedWith {
  readonly turn: number;
  readonly erasedBefore: ReadonlyMap<string, string> | undefined;
}
/** The longest cell id (and `next`) a listing may carry. */
const MAX_LISTED_CELL_ID_CHARS = 4_096;
const LIST_DIGITS = /^[0-9]{1,20}$/;
const LIST_HEX64 = /^[0-9a-f]{64}$/;

/**
 * A version listing page, checked whole. A page that drops or alters an entry would read, once complete, as an erasure
 * of the cell left out, so any entry this client cannot read refuses the PAGE: nothing is skipped and nothing is cut.
 * The recall-all array an endpoint without the listing answers with is refused by name (`listing_unsupported`); any
 * other answer that is not a listing is malformed.
 */
export function versionListingFrom(r: unknown): VersionListing {
  const malformed = (what: string): never => {
    throw new SaihmEndpointError(502, 'malformed_response', `endpoint returned a malformed version listing (${what})`);
  };
  // Only the recall-all array is what an endpoint without the listing answers with (it ignores `listOnly`). Any other
  // answer that is not a listing is one this client cannot read, and a recall with the copy on fails on it.
  if (Array.isArray(r)) {
    throw new SaihmEndpointError(
      501,
      'listing_unsupported',
      'the endpoint does not offer a version listing: it answered with a recall instead',
    );
  }
  if (typeof r !== 'object' || r === null) return malformed('not an object');
  if ((r as { mode?: unknown }).mode !== 'list') return malformed('not a listing');
  const o = r as { cells?: unknown; next?: unknown; asOf?: unknown };
  const cells = o.cells;
  const next = o.next;
  const asOf = o.asOf;
  if (!Array.isArray(cells)) return malformed('no cells');
  if (cells.length > MAX_LISTING_PAGE) return malformed('page too long');
  if (!(next === null || (typeof next === 'string' && next.length > 0 && next.length <= MAX_LISTED_CELL_ID_CHARS))) {
    return malformed('next');
  }
  const out: ListedVersion[] = [];
  const ids = new Set<string>();
  for (const raw of cells as unknown[]) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return malformed('entry');
    const e = raw as { cellId?: unknown; seq?: unknown; commitment?: unknown };
    const cellId = e.cellId;
    const seq = e.seq;
    const commitment = e.commitment;
    if (typeof cellId !== 'string' || cellId.length === 0 || cellId.length > MAX_LISTED_CELL_ID_CHARS) return malformed('cellId');
    if (!(seq === null || (typeof seq === 'string' && LIST_DIGITS.test(seq)))) return malformed('seq');
    if (typeof commitment !== 'string' || !LIST_HEX64.test(commitment)) return malformed('commitment');
    if (ids.has(cellId)) return malformed('a cell listed twice');
    ids.add(cellId);
    const n = (raw as { n?: unknown }).n;
    out.push({ cellId, seq, commitment, ...(typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? { n } : {}) });
  }
  // Optional, and only a helper: a value that is not a time is left out rather than passed on.
  const at = isoTime(asOf);
  return { cells: out, next, ...(at !== null ? { asOf: at } : {}) };
}

// ── the list of first lines ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The line terminators a host may honor: CPython's `str.splitlines()` set (LF, CR, CRLF, VT, FF, FS, GS, RS, NEL, U+2028,
 * U+2029). CITED, not claimed complete: the shared-recall body in `server.ts` states why this set, and how a wider claim
 * failed. Both recall bodies there and the first lines here split on it, so the three cannot drift apart.
 */
export const LINE_TERMINATORS = /\r\n|[\n\r\u2028\u2029\u0085\u000b\u000c\u001c\u001d\u001e]/;

/** The longest first line the list shows, in characters; a longer one is cut there. */
export const FIRST_LINE_MAX_CHARS = 120;
/** The most memories one page of the list names... */
export const FIRST_LINES_PAGE_MAX = 50;
/**
 * ...and the most bytes its rows take as JSON, one row at least. A host hands its model a tool result only up to a size and
 * cuts the middle out of a longer one. The smallest such cut measured (2026-12-22) is 12,000 bytes, Codex CLI's for a model
 * it does not know (48,000 for one it knows; Claude Code: 50,000 characters). What the recall tool adds to the rows stays
 * under the rest: a test measures whole answers, with the longest first lines and with characters of any width.
 */
export const FIRST_LINES_PAGE_BYTES = 8_000;
/** How many memories this device has not loaded stand before its first lines; any more come after them (see `firstLines`). */
const NOT_LOADED_FIRST = 10;
/**
 * How the list's cursor begins: no other listing's cursor is taken for one of it. After it come the name of the list whose
 * order the page follows and the place in it, or no name and the cell id it goes on after (see `walkFrom`).
 */
const FIRST_LINES_CURSOR = 'lines:';
const BY_ID_CURSOR = `${FIRST_LINES_CURSOR}:`;
/** Whether `after` is a cursor of the list of first lines ({@link FirstLinesPage.next}). */
export const isFirstLinesCursor = (after: string): boolean => after.startsWith(FIRST_LINES_CURSOR);
/** How many lists this process keeps the order of, for their later pages. */
const WALKS_KEPT = 8;
/** The longest cell id the list shows of a memory this device does not hold: such an id is the endpoint's claim, in its own words. */
const FIRST_LINES_ID_MAX_CHARS = 128;
/** How a memory the saihm_configure prompt saved begins: a profile, which every session looks for. */
const PROFILE_MARK = 'SAIHM-PROFILE';

/** One memory in the list of first lines ({@link SaihmProClient.firstLines}). */
export interface FirstLineRow {
  readonly cellId: string;
  /** The current version's number, or null when the endpoint's index does not state one. */
  readonly seq: string | null;
  /**
   * The first line of that version that is not blank, from this device's own copy: at most {@link FIRST_LINE_MAX_CHARS}
   * characters, and "…" after them when the memory has more text than is shown. Absent when this device does not hold the
   * current version, and then `copy` says why: an older version's line is never given for it.
   */
  readonly firstLine?: string;
  /** Only without a `firstLine`: `none` when this device holds no version of the memory, `older` when it holds an older one. */
  readonly copy?: 'none' | 'older';
  /** Only beside `copy: 'older'`: the older version held here is a profile (it starts with SAIHM-PROFILE), so this one likely is. */
  readonly profile?: true;
}

/** One page of the list of first lines. The list is complete once a page answers `next: null`. */
export interface FirstLinesPage extends CopyNotice {
  readonly kind: 'list';
  readonly rows: readonly FirstLineRow[];
  /** How many memories this identity has, on every page. */
  readonly total: number;
  /** How many of them this device does not hold in their current version, on every page. */
  readonly notLoaded: number;
  /** How many reads are left (0.18.0): null for no limit; absent where the endpoint does not say. */
  readonly readsLeft?: number | null;
  /** The `after` for the next page, or null on the last one. Opaque: pass it back exactly. */
  readonly next: string | null;
  /** Whether a later page has a first line to show: false when only memories this device does not hold are left. */
  readonly linesFollow: boolean;
  /** How many memories the list counts and does not name: not held here, and their ids longer than an id is shown. */
  readonly unnamed: number;
  /** The memories not held here that came and could not be taken, but for the unnamed, each with why (0.18.0): a search does not ask for them again. */
  readonly refused?: NonNullable<RecallWithShared['refused']>;
  /** When the origin began the listing the page is made from, when it says (ISO-8601 UTC with milliseconds). */
  readonly asOf?: string;
  /** How many more memories only a newer version of this package reads, when the endpoint says so (0.18.0), on every page: not in `total`. */
  readonly needNewer?: number;
}

/** What an endpoint without the version listing answered instead: every memory, read. */
export interface FirstLinesUnlisted {
  readonly kind: 'recall';
  readonly recall: RecallWithShared;
}

/** The first line of `text` that is not blank, as {@link FirstLineRow.firstLine} gives it; empty for a text of blanks. */
export function memoryFirstLine(text: string): string {
  const lines = text.split(LINE_TERMINATORS);
  const at = lines.findIndex((l) => l.trim() !== '');
  if (at < 0) return '';
  const line = lines[at]!.trim();
  // Cut by code point (two units at most), so half of a surrogate pair is never left at the end.
  const shown = [...line.slice(0, 2 * FIRST_LINE_MAX_CHARS)].slice(0, FIRST_LINE_MAX_CHARS).join('');
  const more = shown.length < line.length || lines.some((l, i) => i > at && l.trim() !== '');
  return more ? `${shown}…` : shown;
}

/** Whether the memory's first line starts with {@link PROFILE_MARK}, as {@link memoryFirstLine} would show it. */
const startsAsProfile = (text: string): boolean => memoryFirstLine(text.slice(0, 1_024)).startsWith(PROFILE_MARK);
/** A memory whose current version is at hand, by its first line. */
const lineRowOf = (c: RecalledCell): FirstLineRow => ({ cellId: c.cellId, seq: c.seq, firstLine: memoryFirstLine(c.plaintext) });

// ── the paged share listing ─────────────────────────────────────────────────────────────────────────────────────────

/** The most rows a share-listing page may hold, and what a pass asks for: the endpoint's own ceiling. */
export const SHARES_PAGE_MAX = 1_000;
/**
 * What the recall tool asks for: this many rows of four fields at the field cap ({@link MAX_ANNOUNCEMENT_FIELD_CHARS})
 * fit the announcement budget ({@link MAX_ANNOUNCEMENT_TOTAL_CHARS}) whole, so a tool page is never cut. A test pins the
 * product.
 */
export const SHARES_TOOL_PAGE_MAX = 128;
/** The longest cursor a pass carries: the wire's bound. */
export const MAX_SHARES_CURSOR_CHARS = 65_536;
/** The longest cursor the recall tool carries, as for the version listing: a longer one fails the page instead. */
export const MAX_TOOL_SHARES_CURSOR_CHARS = 4_096;
/** A pass's bounds: no more pages than this... */
export const SHARES_PASS_MAX_PAGES = 64;
/** ...and no page asked for once this has passed, whatever the endpoint sends. (Entries: the share map's own bound.) */
export const SHARES_PASS_DEADLINE_MS = 600_000;
/**
 * How long a status's word that the paged listing is NOT offered is kept: meanwhile no page is asked for and the status
 * is not read again for one; once it has passed, the next page or pass reads the status again, so a listing switched
 * on later is found. A status that could not be read says nothing: it is neither an offer nor an absence.
 */
export const SHARES_PAGED_ABSENT_MS = 600_000;
/** A cursor's characters, by the wire: opaque, printable, and nothing a fence must rewrite. */
const SHARES_CURSOR = /^[A-Za-z0-9._-]+$/;
/** `value` held to [least, most]; one that is not a number (NaN) is `most`, so no bound is lost to it. */
const withinBound = (value: number, least: number, most: number): number => {
  const n = Number(value);
  return Number.isNaN(n) ? most : Math.max(least, Math.min(n, most));
};

/** One share row of a page: the grant's key and terms and, where the endpoint follows shares, its grant, version and staleness. */
export interface SharesPageRow {
  /** THE ENDPOINT'S claims, unauthenticated, as for {@link SharedAnnouncement}. */
  readonly sharer: string;
  readonly cellId: string;
  readonly scope: string;
  /**
   * The expiry as claimed, or null for no expiry: a conforming endpoint sends a decimal epoch, a hostile one need not, so
   * guard any parse as {@link SharedAnnouncement} says.
   */
  readonly expiryEpoch: string | null;
  readonly grant: string | null;
  readonly seq: string | null;
  readonly commitment: string | null;
  readonly stale: boolean | null;
}

/** One page of the share listing (`saihm_recall` with `sharesOnly` and `paged`), in key order: sharer, then cell id. */
export interface SharesPage {
  readonly rows: readonly SharesPageRow[];
  /** The `after` for the next page, or null on the last one. Opaque: pass it back exactly. */
  readonly next: string | null;
  /** When the origin began the page, when it says (ISO-8601 UTC with milliseconds). */
  readonly asOf?: string;
  /** How many shares were live when the page was served, when the endpoint says: advisory, never a sign of completeness. */
  readonly total?: number;
}

/** The endpoint does not page the share listing: the reader falls back to the default recall's capped view. */
const sharesPagingUnsupported = (why: string): SaihmEndpointError =>
  new SaihmEndpointError(501, 'shares_paging_unsupported', `the endpoint does not offer the paged share listing: ${why}`);

/** Whether key `a` comes strictly before key `b`: sharer first, then cell id, both in UTF-16 code units, as the wire orders them. */
const shareKeyBefore = (a: { sharer: string; cellId: string }, b: { sharer: string; cellId: string }): boolean =>
  a.sharer < b.sharer || (a.sharer === b.sharer && a.cellId < b.cellId);

/**
 * A page of the share listing, checked whole. Only an object of mode "shares" that names `next` (null, or a cursor of the
 * wire's characters within `maxNextChars`) is a page; anything else (a list, the one-answer share listing, a full
 * recall) is `shares_paging_unsupported`, and nothing of it is kept. A page holds at most `max` rows, each a share row
 * by the announcement rules (no envelope; a sharer, cell id and scope that are strings; an expiry that is a string or
 * none), in strictly increasing key order, and at least one row when it names a next page. Anything else refuses the
 * PAGE as `malformed_response`: a page read in part would let a pass vouch for keys it never saw.
 */
export function sharesPageFrom(r: unknown, max: number, maxNextChars: number = MAX_SHARES_CURSOR_CHARS): SharesPage {
  if (typeof r !== 'object' || r === null || Array.isArray(r) || (r as { mode?: unknown }).mode !== 'shares' || !Object.hasOwn(r, 'next')) {
    throw sharesPagingUnsupported('it answered with something other than a page');
  }
  const malformed = (what: string): never => {
    throw new SaihmEndpointError(502, 'malformed_response', `endpoint returned a malformed share listing page (${what})`);
  };
  const o = r as { added?: unknown; next?: unknown; asOf?: unknown; total?: unknown };
  const added = o.added;
  const next = o.next;
  if (!(next === null || (typeof next === 'string' && next.length <= maxNextChars && SHARES_CURSOR.test(next)))) return malformed('next');
  if (!Array.isArray(added)) return malformed('no rows');
  if (added.length > max) return malformed('page too long');
  // `next` names the last key returned, so a page that returned none can name no next page.
  if (added.length === 0 && next !== null) return malformed('a next page after no row');
  const rows: SharesPageRow[] = [];
  let prev: SharesPageRow | undefined;
  for (const raw of added as unknown[]) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return malformed('row');
    const x = raw as Record<string, unknown>;
    const sharer = x.sharer;
    const cellId = x.cellId;
    const scope = x.scope;
    const expiryEpoch = x.expiryEpoch ?? null;
    if (
      x.shared !== true ||
      x.wire !== undefined ||
      typeof sharer !== 'string' ||
      typeof cellId !== 'string' ||
      typeof scope !== 'string' ||
      !(expiryEpoch === null || typeof expiryEpoch === 'string')
    ) {
      return malformed('row');
    }
    const row: SharesPageRow = {
      sharer,
      cellId,
      scope,
      expiryEpoch,
      grant: typeof x.grant === 'string' && LIST_HEX64.test(x.grant) ? x.grant : null,
      seq: typeof x.seq === 'string' && LIST_DIGITS.test(x.seq) ? x.seq : null,
      commitment: typeof x.commitment === 'string' && LIST_HEX64.test(x.commitment) ? x.commitment : null,
      stale: typeof x.stale === 'boolean' ? x.stale : null,
    };
    if (prev !== undefined && !shareKeyBefore(prev, row)) return malformed('rows out of key order');
    rows.push(row);
    prev = row;
  }
  // Optional, and helpers only: a value that is not what it should be is left out rather than passed on.
  const at = isoTime(o.asOf);
  const total = typeof o.total === 'number' && Number.isSafeInteger(o.total) && o.total >= 0 ? o.total : undefined;
  return { rows, next, ...(at !== null ? { asOf: at } : {}), ...(total !== undefined ? { total } : {}) };
}

/**
 * The page size the endpoint offers for the paged share listing, from a status answer's features
 * (`sharesPaged: {v: [1], max}`), or null when it offers none this client can use: then no page is ever requested. A
 * `max` left out is the wire's default and ceiling; one that is not a whole number of at least 1 makes the offer unusable.
 */
export function sharesPagedOffer(features: Readonly<Record<string, unknown>> | null): number | null {
  const f = features?.sharesPaged;
  if (typeof f !== 'object' || f === null || Array.isArray(f)) return null;
  const { v, max } = f as { v?: unknown; max?: unknown };
  if (!Array.isArray(v) || !v.includes(1)) return null;
  if (max === undefined) return SHARES_PAGE_MAX;
  return typeof max === 'number' && Number.isSafeInteger(max) && max >= 1 ? Math.min(max, SHARES_PAGE_MAX) : null;
}

/** The bounds of one pass, and the clock it is dated and timed by. */
export interface SharesPassOptions {
  /** The most keys the pass may hold: at most the share map's own bound. */
  readonly maxEntries: number;
  readonly maxPages: number;
  readonly deadlineMs: number;
  readonly now: () => number;
  /** Stops the pass between pages; it then ends incomplete (`stopped`). */
  readonly signal?: AbortSignal;
}

/**
 * A pass over the paged share listing: pages from the first (no `after`) until one names no next page. It is COMPLETE
 * only when every page was read, keys strictly increased across the whole pass (no key twice), no `next` repeated, the
 * last page named none, every row was a key the share map can hold, and the pass kept within its entries, pages and
 * time. A cursor the endpoint refuses (`bad_cursor`) starts the pass over once; a second refusal ends it. Any other
 * failure ends it incomplete, and an answer that is not a page (paging switched off) ends it `unsupported`. The page,
 * time and entry bounds hold for the whole call, a pass started over included.
 *
 * An incomplete pass vouches for nothing missing from it: it ends no share. Its rows are each a live claim when their
 * page was served, as a listing's are.
 */
export async function sharesPass(page: (after: string | undefined) => Promise<SharesPage>, opts: SharesPassOptions): Promise<SharesPass> {
  const maxEntries = withinBound(opts.maxEntries, 0, SHARE_MAP_MAX_ENTRIES);
  const maxPages = withinBound(opts.maxPages, 1, SHARES_PASS_MAX_PAGES);
  const deadline = opts.now() + withinBound(opts.deadlineMs, 0, SHARES_PASS_DEADLINE_MS);
  let pages = 0;
  let restarted = false;
  pass: for (;;) {
    const startedAt = opts.now();
    const entries: ListingEntry[] = [];
    const nexts = new Set<string>();
    let last: { sharer: string; cellId: string } | undefined;
    let unheld = false;
    let after: string | undefined;
    const end = (incomplete: SharesPassEnd): SharesPass => ({ complete: false, entries, pages, startedAt, incomplete });
    for (;;) {
      if (opts.signal?.aborted) return end('stopped');
      if (pages >= maxPages) return end('pages');
      if (opts.now() > deadline) return end('deadline');
      pages++;
      let p: SharesPage;
      try {
        p = await page(after);
      } catch (e) {
        const refusal = e instanceof SaihmEndpointError ? e : undefined;
        if (refusal?.code === 'bad_cursor' && refusal.status === 400 && !restarted) {
          restarted = true;
          continue pass;
        }
        return end(
          refusal?.code === 'shares_paging_unsupported'
            ? 'unsupported'
            : refusal?.code === 'bad_cursor'
              ? 'bad_cursor'
              : refusal?.code === 'malformed_response'
                ? 'malformed'
                : 'refused',
        );
      }
      if (opts.now() > deadline) return end('deadline');
      for (const row of p.rows) {
        if (last !== undefined && !shareKeyBefore(last, row)) return end('order');
        last = row;
        const entry = listingEntryFrom(row);
        // A key the map cannot hold is not refused: the pass just cannot vouch for it, and reads on.
        if (entry === null) {
          unheld = true;
          continue;
        }
        if (entries.length >= maxEntries) return end('entries');
        entries.push(entry);
      }
      if (p.next === null) return unheld ? end('unheld') : { complete: true, entries, pages, startedAt };
      if (nexts.has(p.next)) return end('repeated');
      nexts.add(p.next);
      after = p.next;
    }
  }
}

export interface StatusSnapshot {
  agentIdHashHex: string;
  tier: string;
  activeShardCount: number;
  activeSharingContracts: number;
  bfsi: number;
  bfsi_R: string;
  bfsi_M: string;
  prsInstrumented: boolean;
  snapshotEpoch: string;
  custody: string;
  /** What this identity may use, as the endpoint sent it: unchecked here, judged by `featuresOf`. */
  features?: unknown;
}

/** The kinds of call an allowance counts apart. */
export type AllowanceKind = 'saves' | 'reads' | 'shares';

/** How much of one kind is used (0.18.0): `limit` null where there is none, or, with `usedUp`, where the service gave no number. */
export interface AllowanceUse {
  used: number | null;
  limit: number | null;
  usedUp: boolean;
}

export interface ShareResult {
  cellId: string;
  sharer: string;
  recipient: string;
}

export interface RevokeResult {
  cellId: string;
  recipient: string;
  revoked: boolean;
}

export interface RememberOpts {
  /**
   * Target an EXISTING cell to update it (a new monotonic seq is issued). Omit to create a fresh
   * cell under a random id. An update is stored only when it starts from the cell's current version
   * (0.17.0): the newest one whose text this client returned to you (`recallOne`, or a `recall` whose
   * answer held it) or wrote, or the one {@link RememberOpts.baseSeq} names. Otherwise it is refused
   * with `BLIND_STALE_SEQ` and nothing is written: read the cell, then update it. The first update of
   * a cell this client has not read first reads the current LIVE envelope, which does not count as
   * your having read it. Note: reusing the id of a cell that was `forget`-ten is refused with a
   * typed `BLIND_STALE_SEQ` error by this client when it knows the cell erased (this device's erasure
   * feed names it, or a read here found it gone) and had read or saved it, and by the endpoint for a
   * device that never saw it (the endpoint keeps the cell's sequence high-water mark). Choose a fresh
   * id rather than reusing a forgotten one.
   */
  cellId?: string;
  /**
   * With `cellId`: the version number your update starts from (0.17.0): the `seq` a read or a save returned, or the one the
   * version listing states ({@link SaihmProClient.listVersions}, which reads no cell). Only the current version is accepted:
   * any other is refused with `BLIND_STALE_SEQ`, nothing written. Pass it with every update. Without it, an update starts
   * from the newest version this client returned or wrote, whoever asked: callers that share a client count as one, and one
   * could replace what only another was shown. A program that starts a process for each update has no other way.
   */
  baseSeq?: string;
}

/** For a read whose caller may stop waiting for the answer. */
export interface ReadOpts {
  /**
   * The caller's cancellation. A search ends at once (0.18.0), and reads nothing more unless another one waits for it. A
   * read by id is not stopped by it, but an answer the caller no longer waits for shows it nothing: no update may start
   * from a version in it (see {@link RememberOpts.cellId}).
   */
  signal?: AbortSignal;
  /**
   * A search only (0.18.0): take an answer made from the memories that are here by then. It says whether that is all of
   * them ({@link RecallWithShared.complete}). Without it a search that could not look at every memory throws, so no caller
   * takes a part for the whole.
   */
  parts?: boolean;
  /**
   * With `parts` (0.18.0): read every memory this device lacks all the same, however many reads that takes, and answer with a
   * part even where none of them opens. Left out, such a search reads no more than a search may by itself ({@link RecallWithShared.tooMany}).
   */
  readAll?: boolean;
  /**
   * A search only (0.18.0): the longest to wait, in milliseconds, for memories this device lacks; no limit when left out.
   * Reading goes on after it, for the next search, where a copy is kept (see {@link SaihmProClient.stopLoading}).
   */
  withinMs?: number;
}

/** One of this identity's own memories as its owner is shown it before it is erased (0.18.0; see {@link SaihmProClient.lookAt}). */
export interface MemoryLook {
  readonly cellId: string;
  /** `current`; `gone` when this identity has no memory with that id; `unread` when the service could not give its text just now. */
  readonly state: 'current' | 'gone' | 'unread';
  /** Its current version or, when `unread`, the last one this device held, if any. */
  readonly cell?: RecalledCell;
}

/** A read whose text its caller is not given (see {@link ReadOpts.signal}): no update may start from it. */
const NOT_SHOWN: ReadOpts = { signal: AbortSignal.abort() };

/**
 * Whether a call failed for another reason than the memory it was about: the service was not reached, or something before it
 * answered with no code, or it serves this identity nothing now.
 */
export const notAboutOneMemory = (e: unknown): boolean =>
  !(e instanceof SaihmEndpointError) || [0, 401, 403, 408, 410].includes(e.status) || e.code === undefined || e.code === 'rate_limited';

export interface ShareGrant {
  /** The cell to grant. The client recalls it to obtain the sharer envelope to re-wrap the DEK. */
  cellId: string;
  /** The grantee's identity record (hex), fetched from the directory; verified against the pin. */
  recipientRecord: WireIdentityRecord;
  /** The grantee's agentIdHash (hex), pinned OUT-OF-BAND — defeats directory key substitution. */
  recipientPinnedAgentIdHashHex: string;
  /** Sharing scope; defaults to `"read"`. */
  scope?: 'read' | 'write' | 'readwrite';
  /** Optional expiry in whole HOURS since the UNIX epoch (not seconds); omit / null for no time bound. */
  expiryEpoch?: bigint | null;
}

/** Inputs to read a cell that another agent shared TO this agent (see {@link SaihmProClient.recallShared}). */
export interface SharedReadGrant {
  /**
   * The SHARER's agentIdHash (64 lowercase hex), pinned OUT-OF-BAND: their agent ID as they gave it to you, never one
   * taken from a {@link SharedAnnouncement}. The namespace the cell was shared from, and the anchor every check binds to.
   */
  sharerPinnedAgentIdHashHex: string;
  /**
   * Optional (0.14.3): the SHARER's identity record (hex). Without it, the sharer's signing key is the one in the shared
   * cell's own signed envelope, used only once it hashes to the pin. With it, the record is verified against the pin
   * before any request (anti key-substitution) and must carry the same signing key as that envelope.
   */
  sharerRecord?: WireIdentityRecord;
  /** The shared cell id to read. */
  cellId: string;
}

export interface SaihmProClientOpts {
  /**
   * The caller's billing tier baked into each cell's (signed) public metadata. Best-effort label
   * only — billing is authoritative from the JWT at the endpoint. If omitted, the client resolves
   * the authoritative tier once via `status()` and caches it, so the metadata stays truthful.
   */
  tier?: string;
  /** Path to persist per-cell seq high-water marks (mode 600). Enables cross-restart cell updates. */
  seqStatePath?: string;
  /**
   * Persist sequence marks to a DEFAULT path when `seqStatePath` is not given.
   *
   * Off unless asked for, and that asymmetry is deliberate. `bootFromEnv` turns it on because the
   * MCP server is the surface the rollback guard protects and `~/.saihm` is already its home - the
   * identity key is written there. A caller who constructs this class DIRECTLY gets nothing written
   * anywhere: a library that touches `$HOME` as a side effect of a constructor is intrusive, it
   * makes an embedder's tests order-dependent through a file they never named, and it silently
   * changes what a second client in one process observes. Available to library callers who do want
   * the guard, by asking for it.
   */
  persistSeqState?: boolean;
  /**
   * Create `<feed root>/tenants/<agentIdHash>/` at construction so a downstream erasure consumer can
   * arm a directory watch on a directory that EXISTS rather than polling for one to appear.
   *
   * Off unless asked for, on the same asymmetry as `persistSeqState` above and for the same measured
   * reason: a directly-constructed client writes nothing anywhere. `bootFromEnv` turns it on. It
   * creates the directory only — never the `erasures.ndjson` file, because an empty feed and a
   * never-written one read identically to a consumer, and the directory alone says "this identity is
   * wired" without asserting an erasure history that does not exist.
   */
  ensureErasureFeedDir?: boolean;
  /**
   * Path to persist this agent's opened cells (mode 600), keyed by cellId. When set, `recall`
   * switches to DELTA mode: it reads the endpoint's version listing of this identity's cells, sends
   * as known the cached cells at their listed version, and fetches only the others (new, or changed
   * elsewhere), cutting a session-start recall from O(all cells) to O(new or changed cells). Each entry
   * is encrypted under a key derived from the identity's key (0.16.0); a directly constructed client
   * keeps a copy only when given one (unset = full recall-all every call, the prior behavior).
   * Requires an endpoint that supports the listing and delta recall; degrades to a full recall if
   * the endpoint does not support them.
   */
  recallCachePath?: string;
  /**
   * Use {@link defaultRecallCachePath} when `recallCachePath` is not given. Off unless asked for, on
   * the same asymmetry as `persistSeqState`: a directly-constructed client writes nothing. `bootFromEnv`
   * turns it on for an identity booted from a key file (from 0.14.3, any key file), unless `SAIHM_RECALL_CACHE=0`.
   * When on, the client removes the unencrypted copy versions before 0.16.0 kept under the old default name as it is
   * built ({@link legacyRecallCachePath}; `oldRecallCopy` says what it did).
   */
  persistRecallCache?: boolean;
  /**
   * With neither of the two above: keep the copy in this process's memory instead of a file (0.17.0), each text sealed as
   * a file's entry is, so that a recall after the first asks only for what is new or has changed. It ends with the
   * process and nothing is written. Off unless asked for: a directly constructed client then recalls everything every
   * time, as before. `bootFromEnv` turns it on wherever it keeps no copy on the device.
   */
  sessionRecallCopy?: boolean;
  /**
   * Keep this identity's sign-in in {@link defaultSessionTokenPath} (0.14.3), so a later session on this device uses
   * it while it is good instead of signing in again. Off unless asked for, like `persistSeqState`: a directly
   * constructed client writes nothing. `bootFromEnv` turns it on for the default key file, unless
   * `SAIHM_SESSION_CACHE=0`, under which it removes the sign-in this identity kept earlier instead. Ignored with a
   * static `authHeader`, which signs in to nothing.
   */
  persistSessionToken?: boolean;
  /**
   * Follow the paid plan the endpoint reports for this identity (0.15.0). When a FREE sign-in's answer, or its refusal
   * for want of a free plan, says this identity holds an active paid subscription, the client switches to that plan
   * and signs in on it at once; when a paid sign-in on a plan found this way is refused for want of an active
   * subscription, it goes back to FREE. Only a FREE `tier` ever switches: a paid one given here is kept as given. Off
   * unless asked for, like the files below: `bootFromEnv` turns it on. Ignored with a static `authHeader`.
   */
  detectPlan?: boolean;
  /**
   * With `detectPlan`: save a plan found that way in this identity's plan file (see {@link defaultPlanPath}), remove it
   * when the plan is refused, and, where `tier` is FREE, start from the plan saved there (0.15.0). Off unless asked
   * for: `bootFromEnv` turns it on.
   */
  persistPlan?: boolean;
  /**
   * With `persistPlan`: false keeps `tier` as given at start, whatever the plan file holds, while a plan found later
   * is still saved. For the free-join and upgrade paths, which need the FREE plan they were given.
   */
  startFromSavedPlan?: boolean;
  /**
   * `false` when you pass the answers on to a reader who may be given only part of a long one, as an AI app does with its
   * model (0.17.0): what a recall returns then counts as shown, for {@link RememberOpts.cellId}, only once you say so with
   * {@link SaihmProClient.countAsShown}. A read by cellId always counts. Left out: whatever a read returns is shown to you.
   */
  recallsCountAsShown?: boolean;
  /**
   * Where `tier` came from, as `plan` reports it: `settings` (SAIHM_TIER, or the caller's code; the default),
   * `identity` (an identity token), or `default` (the self-join default).
   */
  tierSource?: 'settings' | 'identity' | 'default';
  /**
   * The proof-of-entitlement rail (`"stripe"`, `"stablecoin"`, …) used when SELF-ONBOARDING (i.e.
   * no static `authHeader`). Sent in the `/api/onboard` request alongside the ML-DSA-signed nonce.
   * Required for self-onboarding; ignored when a static `authHeader` is supplied.
   */
  paymentMethod?: string;
  /**
   * Optional discovery-attribution tag naming the channel this install came from
   * (e.g. `"glama"`, `"mcp-registry"`). Sent as `source` in the `/api/onboard` body so
   * the operator can attribute a paid conversion to its origin (referrer is not
   * available for CLI/registry installs). Free-form; the endpoint sanitises it.
   */
  discoverySource?: string;
  /**
   * Override the base origin used for self-onboarding requests (`/api/onboard/challenge`,
   * `/api/onboard`). Defaults to the origin of `SAIHM_ENDPOINT_URL`. Advanced / testing knob.
   */
  onboardBaseUrl?: string;
  /**
   * The one address, such as `https://memory.example.com`, where this client signs in and erases the way versions before
   * 0.18.0 do: for a test stand or a company's own gateway whose service does not offer the sign-in that names its address.
   * Compared as an origin; everywhere else a service without it is refused.
   */
  oldSignInAddress?: string;
  /**
   * Per-request timeout budget in milliseconds (default 30000). A request that exceeds it is aborted
   * and surfaces a typed `SaihmEndpointError(408, "timeout")`. An advanced / testing tuning knob — a
   * non-positive or non-numeric value falls back to the default.
   */
  requestTimeoutMs?: number;
  /**
   * FREE tier only: an advisory callback invoked as lifetime usage approaches (80/95%) or reaches
   * (100%) the FREE quota for a call type, so a host can nudge the user to upgrade BEFORE the hard cap.
   * It NEVER blocks or fails a call (a throwing callback is swallowed) and fires at most once per
   * (callType, threshold). Paid tiers never invoke it. See {@link QuotaNag}.
   */
  onQuotaNag?: (nag: QuotaNag) => void;
}

/** The human-facing device-flow prompt surfaced by {@link SaihmProClient.acquireFreeEntitlement}. */
export interface FreeDevicePrompt {
  /** The short code the human types at `verificationUri` (e.g. `WDJB-MJHT`). */
  userCode: string;
  /** The URL the human opens in a browser to enter `userCode` (e.g. `https://github.com/login/device`). */
  verificationUri: string;
  /** Seconds until the device/user code expires and the flow must be restarted. */
  expiresIn: number;
}

/** Options for {@link SaihmProClient.acquireFreeEntitlement}. */
export interface FreeEntitlementOpts {
  /**
   * OAuth provider slug the operator's bridge is configured for (default `"github"`). The provider's
   * OAuth client_id lives SERVER-SIDE only; the device flow runs on the bridge and this client never
   * sees or holds the provider access token — it stays server-ephemeral (device flow, not token reuse).
   */
  provider?: string;
  /**
   * Invoked ONCE with the device-flow prompt: display `userCode` and have the human open
   * `verificationUri` in a browser and enter it. This is what makes FREE onboarding headless — no
   * redirect URI, no browser automation, works from a CLI / MCP host.
   */
  onPrompt: (prompt: FreeDevicePrompt) => void;
  /**
   * Invoked as each claim poll is SENT, and again as its answer leaves the flow still waiting (pending, or a nonce to
   * re-mint). Lets a caller tell when a poll that began after a given moment has been answered, so a memory call made
   * just after the human approves can wait for the poll that sees the approval. Optional; nothing else depends on it.
   */
  onClaimSent?: () => void;
  /** See {@link FreeEntitlementOpts.onClaimSent}. */
  onClaimAnswered?: () => void;
  /** Overall wall-clock budget (ms) to wait for authorization. Defaults to the flow's `expiresIn`. */
  timeoutMs?: number;
  /**
   * Override the client->bridge claim poll cadence (ms). Advanced / testing knob; defaults to the
   * bridge-advertised `interval`, else {@link FREE_ONBOARD_POLL_MS}. Non-positive values are ignored.
   */
  pollIntervalMs?: number;
}

/** Result of a successful {@link SaihmProClient.acquireFreeEntitlement}. */
export interface FreeEntitlementResult {
  /** This client's sovereign agent id (hex) the durable FREE entitlement was bound to. */
  agentIdHash: string;
}

/**
 * Self-join flag. When enabled, the pro server exposes the `saihm_join` bootstrap tool and
 * this client will (a) self-generate + persist an identity on the first join and (b) re-load
 * that persisted identity on a plain restart with no env secret.
 *
 * Default ON. A fresh install otherwise has no in-band way to start the free trial: every
 * other path requires the operator to hand-generate a >= 64 hex-char master secret first,
 * which an autonomous agent cannot do for itself. Set `SAIHM_SELF_JOIN=0` to opt out, which
 * restores the previous behaviour — `saihm_join` is not registered and every self-join path
 * below is inert.
 */
export function selfJoinEnabled(): boolean {
  return process.env.SAIHM_SELF_JOIN !== '0';
}

/**
 * Whether a `forget` writes its downstream erasure-feed line. DEFAULT ON; `SAIHM_ERASURE_FEED=0`
 * opts out. Same `!== '0'` shape as {@link selfJoinEnabled} so one rule covers both knobs.
 *
 * On by default because the consumer half of this seam is on by default: a delete that stops at this
 * substrate leaves artifacts derived from the cell alive downstream, which presents to the operator
 * as an erasure that happened. A feed that has to be switched on is a feed nobody switches on, and
 * the failure it prevents is silent. Writing costs one <=1KiB append under the identity's own home,
 * and a write that cannot happen is REPORTED on the receipt rather than thrown.
 */
export function erasureFeedEnabled(): boolean {
  return process.env.SAIHM_ERASURE_FEED !== '0';
}

/**
 * SAIHM_HOME as set, or `undefined` when it is unset or blank. Spaces alone made every path under it relative to the
 * working directory - a repository checkout, in a hosted agent - and a join minted the key there.
 */
export function saihmHomeSetting(): string | undefined {
  const v = process.env.SAIHM_HOME;
  return v !== undefined && v.trim() !== '' ? v : undefined;
}

/** The directory settings whose files this server writes, and so whose relative values it refuses. */
type DirSetting = 'SAIHM_HOME' | 'SAIHM_STATE_DIR';

/**
 * The first of `names` set to a path that is not absolute, or null; blank counts as unset, as everywhere. A relative
 * value, or one that begins with a space, resolves against the working directory - in a hosted agent a repository
 * checkout an agent may commit - and the key, an export, the sequence marks and the recall copy land there.
 */
export function relativeDirSetting(names: readonly DirSetting[] = ['SAIHM_HOME', 'SAIHM_STATE_DIR']): DirSetting | null {
  for (const name of names) {
    const v = process.env[name];
    if (v !== undefined && v.trim() !== '' && !isAbsolute(v)) return name;
  }
  return null;
}

/**
 * Why nothing is written under a relative directory setting, and what fixes it. Names the variable, never its value. An
 * earlier version wrote under such a value, so the refusal says where those files are: a key among them, for
 * SAIHM_HOME, and pointing it at an empty directory instead would leave a join free to make a new, empty identity. It
 * names that folder's own full path as the way on, and no move (0.18.0): a second key can be in the folder set since.
 */
export function relativeDirRefusal(name: DirSetting, then: string): string {
  return (
    `${name} is not a full path, so nothing is written there: a relative path, or one that begins with a space, ` +
    `lands under the working directory. Set ${name} to the full path of a directory (JSON settings do not expand ~), ` +
    `then ${then}. Any files an earlier version wrote under this setting are in the folder it names inside the working ` +
    `directory of the run that wrote them (a leading ~ there is a folder named ~)` +
    (name === 'SAIHM_HOME' ? ', your key among them' : '') +
    // The path last, outside every delimiter: a path may hold any character a delimiter is made of.
    `: to go on with them, set ${name} to that folder's full path. This run's working directory: ${safePathField(process.cwd(), MAX_PATH_FIELD_CHARS)}`
  );
}

/** Default on-disk location of a self-generated FREE identity (written mode 600). */
export function defaultIdentityPath(): string {
  const home = saihmHomeSetting() ?? pathJoin(homedir(), '.saihm');
  return pathJoin(home, 'free-identity.key');
}

/**
 * The identity's folder as a message names it: SAIHM_HOME when that is set, otherwise ~/.saihm. A refusal that said
 * "Fix SAIHM_HOME" when only the home folder's path had the shape of a key sent the reader to a variable never set.
 */
export function identityHomeName(): string {
  return saihmHomeSetting() !== undefined ? 'SAIHM_HOME' : '~/.saihm';
}

/**
 * A key kept in this computer's SAIHM folder that is not the one in use (0.18.0): its agent ID, and the folder as a message
 * names it. The settings of an AI client can name another key (a key file, an inline key, an identity token, a folder of
 * its own), and somebody whose memories are under the key in ~/.saihm then sees an empty list with nothing to say why.
 * Null where there is no such file, or none this can read as a key; nothing is written, and only the agent ID is kept.
 */
export function otherKeyHere(agentIdHashHex: string): { readonly agentIdHash: string; readonly folder: string } | null {
  for (const [path, folder] of [
    [defaultIdentityPath(), identityHomeName()],
    [pathJoin(homedir(), '.saihm', 'free-identity.key'), '~/.saihm'],
  ] as const) {
    let secret: Uint8Array | undefined;
    try {
      if (!statSync(path).isFile()) continue; // a pipe there would never end
      secret = fromHex(readFileSync(path, 'utf-8').trim());
      if (secret.length < 32) continue;
      const agentIdHash = toHex(deriveIdentity(secret).agentIdHash);
      if (agentIdHash !== agentIdHashHex) return { agentIdHash, folder };
    } catch {
      /* no key file there, or not one of ours to read */
    } finally {
      secret?.fill(0);
    }
  }
  return null;
}

/** Why nothing is created under the identity's folder when its path has the shape of a key, and what fixes it. */
export function keyShapedHomeRefusal(verb: 'join' | 'export'): string {
  const consequence = verb === 'join' ? ', so no key is created there' : '';
  // An export reads the key this machine boots, which lives under that folder: once SAIHM_HOME moves, only naming the
  // key file as well lets the export find it.
  // Only a key that lives in a file needs naming: one given inline (SAIHM_MASTER_SECRET_HEX) or as a token has none.
  // Nor one already named: telling an operator to set SAIHM_MASTER_SECRET_FILE when it is set sends them to a done step.
  const namesKeyFile =
    verb === 'export' &&
    !process.env['SAIHM_MASTER_SECRET_HEX']?.trim() &&
    !process.env['SAIHM_MASTER_SECRET_FILE']?.trim() &&
    !identityTokenConfigured();
  const keyFile = namesKeyFile ? ', and SAIHM_MASTER_SECRET_FILE to the full path of your key file' : '';
  return saihmHomeSetting() !== undefined
    ? `SAIHM_HOME holds what looks like a key, passphrase or token rather than a directory${consequence}. ` +
        `Fix SAIHM_HOME${namesKeyFile ? ', set SAIHM_MASTER_SECRET_FILE to the full path of your key file' : ''}, then ${verb} again.`
    : `The path of your home folder, where ~/.saihm is, holds what looks like a key, passphrase or token${consequence}. ` +
        `Set SAIHM_HOME to the full path of a directory whose path does not${keyFile}, then ${verb} again.`;
}

/** The self-join key file as a message names it: its path, or its folder when the path has the shape of a key. */
function selfJoinKeyFileShown(p: string): string {
  return (
    displayableKeyPath(p) ??
    `free-identity.key under ${identityHomeName()} (its path has the shape of a key, so it is not shown)`
  );
}

/**
 * Whether an identity token is configured - the token, OR its passphrase alone. TRIMMED truthiness: a
 * blank value is what a `${SAIHM_IDENTITY:-}` reference in a shared MCP config yields on a machine
 * that has no token, and that machine must go on booting its own identity. The passphrase counts on
 * its own so that a host which delivered it and lost the token gets a typed error naming the missing
 * variable, instead of quietly booting whatever other identity this machine happens to hold.
 */
export function identityTokenConfigured(): boolean {
  return (
    identityTokenSet() || cleanPastedValue(process.env.SAIHM_IDENTITY_PASSPHRASE ?? '', PASSPHRASE_ENV) !== ''
  );
}

/**
 * Whether the TOKEN itself is set - not merely its passphrase. Blank as the paste cleaner reads it, so
 * an env file's `SAIHM_IDENTITY=""` (which arrives as two quote characters) is as absent as unset.
 * What names "the token" to a reader asks this; what decides whether to open one or to mint asks
 * {@link identityTokenConfigured}, because a passphrase alone must stop both.
 */
export function identityTokenSet(): boolean {
  return cleanPastedValue(process.env.SAIHM_IDENTITY ?? '', IDENTITY_ENV) !== '';
}

/**
 * A tier as it may be SHOWN: a plan this package knows by name, or `null`. SAIHM_TIER is typed by
 * hand, one field after the identity's passphrase in an install form, so a reply that echoed any
 * value would carry whatever was pasted there by mistake.
 */
export function displayablePlan(tier: string): string | null {
  return tier === 'FREE' || MONTHLY_PAID_TIERS.has(tier) ? tier : null;
}

/**
 * A plan setting as this package reads it (0.18.0): blank counts as left out, and a plan it knows is taken by the name it
 * writes, whatever the case, with spaces around it, or with spaces or hyphens for the underscore. `Free` read as a paid
 * plan, and the memory tools then asked for a payment method. Any other value is returned as it was typed.
 */
export function planSetting(typed: string | undefined): string | undefined {
  if (typed === undefined || typed.trim() === '') return undefined;
  return displayablePlan(typed.trim().toUpperCase().replace(/[\s-]+/g, '_')) ?? typed;
}

/**
 * A key-file setting, or a path under the identity's folder, as it may be SHOWN: the value, or `null` when it has
 * the shape of a key, passphrase or token, or holds one in a part of the path - the test that refuses a folder.
 * Every site that names a key-file path to a reader goes through this, so a path a refusal blocks is never one a
 * message prints, and the guard cannot be applied at one site and missed at another. (A forget receipt's residual
 * paths are fenced on their own; they name the recall cache and erasure feed files, never a key file.)
 */
export function displayableKeyPath(v: string): string | null {
  return looksLikeIdentitySecret(v) || pathHoldsIdentitySecret(v) ? null : v;
}

/** A path under SAIHM_HOME as a reply may show it: withheld, as every key-file setting is, when it has the shape of a key. */
export function shownPath(p: string, what = 'the key file'): string {
  return displayableKeyPath(p) ?? `${what} (its path has the shape of a key, so it is not shown)`;
}

/**
 * Whether {@link ensureSelfJoinIdentityEnv} would CREATE a key if called now. The join gates ask
 * this before calling it, and it reads the same variables in the same order, so the question asked
 * and the act performed cannot come apart.
 */
export function selfJoinWouldMint(): boolean {
  return (
    !identityTokenConfigured() &&
    !process.env.SAIHM_MASTER_SECRET_FILE &&
    !process.env.SAIHM_MASTER_SECRET_HEX &&
    !existsSync(defaultIdentityPath())
  );
}

/**
 * Signals that this process runs where the home directory is DISCARDED when the session ends, or KEPT FOR LATER JOBS:
 * a hosted agent session or a CI runner. A key minted there dies with the machine, or stays where later jobs can read
 * it, and minting one spends the once-per-person free activation on it - so the join paths refuse to mint where one of
 * these is set unless told the home is kept and the operator's alone. A recall copy or a kept sign-in left there would
 * outlive the job, so neither is made by default (bootFromEnv).
 *
 * Each entry is a variable the host itself documents and sets. Most CI runners set `CI`; the common runners that set
 * no `CI` (0.14.3 review) are recognised by the marker npm's ci-info reads for each, set when present and not blank:
 * Jenkins (`JENKINS_URL`, with `BUILD_ID` beside it), Azure Pipelines, TeamCity, AWS CodeBuild, Google Cloud Build and
 * Bamboo. One difference from ci-info, and a cautious one: ci-info reads no runner marker at all while `CI` is
 * `false`, and this list still does, so `CI=false` on such a runner does not unmark its home. Detection is a
 * convenience on top of the confirmation the join asks for anyway, never the only guard: an unlisted host is treated
 * as persistent, which is the behaviour every release before this one had everywhere, and the docs tell the operator
 * of any other runner, or of a home that outlives the job, to declare it. `SAIHM_EPHEMERAL_HOME` overrides it both
 * ways: `1` declares the home temporary or reachable by later jobs, `0` declares it kept and the operator's alone.
 */
const EPHEMERAL_HOME_SIGNALS: ReadonlyArray<readonly [string, (v: string) => boolean]> = [
  ['CLAUDE_CODE_REMOTE', (v) => v.trim().toLowerCase() === 'true'],
  ['GITHUB_ACTIONS', (v) => v.trim().toLowerCase() === 'true'],
  ['CI', (v) => v !== '' && v !== '0' && v.toLowerCase() !== 'false'],
  ['JENKINS_URL', (v) => v !== '' && (process.env.BUILD_ID ?? '') !== ''],
  ['TF_BUILD', (v) => v !== ''],
  ['TEAMCITY_VERSION', (v) => v !== ''],
  ['CODEBUILD_BUILD_ARN', (v) => v !== ''],
  ['BUILDER_OUTPUT', (v) => v !== ''],
  ['bamboo_planKey', (v) => v !== ''],
];

/** The variable that marks this home as temporary, or `null` when none does. */
export function ephemeralHomeSignal(): string | null {
  // ANY DECLARATION COUNTS, not only `1`. The override is the operator's only way to mark a host this
  // list does not know, and `true` or `yes` meaning "kept" was a refusal that silently did not happen.
  // Only an explicit no (`0`, `false`, `no`, `off`) declares the home kept; blank means undeclared.
  const override = (process.env.SAIHM_EPHEMERAL_HOME ?? '').trim().toLowerCase();
  if (['0', 'false', 'no', 'off'].includes(override)) return null;
  if (override !== '') return 'SAIHM_EPHEMERAL_HOME';
  for (const [name, isSet] of EPHEMERAL_HOME_SIGNALS) {
    const v = process.env[name];
    if (v !== undefined && isSet(v)) return name;
  }
  return null;
}

/**
 * Where the sequence high-water marks live when the operator has not named a file.
 *
 * Derived from `defaultIdentityPath()` — the FUNCTION, not a copy of the chain it reads — because
 * these two files must move together or not at all. Sequence state is IDENTITY-scoped: it records
 * what one identity has seen. If it relocated while the identity stayed put, the guard would restart
 * from zero, silently, which is the same disarming a torn read causes.
 *
 * Deliberately NOT `SAIHM_STATE_DIR`. That knob exists for state a caller may relocate freely, and
 * `defaultIdentityPath` already refuses it for the stated reason that honouring it would move an
 * EXISTING identity file out from under its owner. The same reasoning binds here.
 *
 * SCOPED BY IDENTITY, because the on-disk shape is a flat `{cellId: …}` map with no identity in it,
 * while `load()` stamps every entry it reads with THIS identity's hash. Two identities sharing one
 * home — reachable today by pointing `SAIHM_MASTER_SECRET_FILE` elsewhere while `SAIHM_HOME` stays
 * default — would inherit each other's marks, and the higher one would refuse the other's legitimate
 * reads as `stale_cell` permanently. Unreachable while nothing was persisted by default; naming this
 * file is what would arm it. The hash is already rendered to the operator's own terminal, so it
 * discloses nothing to anyone who could not already read the key file beside it.
 */
export function defaultSeqStatePath(agentIdHashHex: string): string {
  return pathJoin(dirname(defaultIdentityPath()), `seq.${agentIdHashHex.slice(0, 16)}.json`);
}

/**
 * Where the recall cache lives when the MCP server turns it on by default.
 *
 * Beside the default key file and the sequence marks, for the reasons given on
 * {@link defaultSeqStatePath}: the cache is identity-scoped, so it moves with the identity or not at
 * all, and it is named by the identity's hash so two identities sharing a home never read each
 * other's cells. The default applies to an identity that boots from a key file, this default one or
 * the one SAIHM_MASTER_SECRET_FILE names (0.14.3; before, only this one) — see `bootFromEnv`. For a key
 * file kept elsewhere the copy is still here, in SAIHM_HOME, beside the sequence marks this process
 * already keeps here for every identity.
 *
 * A NEW NAME (0.16.0), `recall.<first 16 of the agent ID>.sealed.json`: the copy is encrypted from this version on, and
 * the name older versions used ({@link legacyRecallCachePath}) holds their unencrypted copy, which an older client still
 * running on the same key may write again. Two names keep the two formats apart, so neither version reads the other's
 * file as its own, and the old one is removed at every start.
 */
export function defaultRecallCachePath(agentIdHashHex: string): string {
  return pathJoin(dirname(defaultIdentityPath()), `recall.${agentIdHashHex.slice(0, 16)}.sealed.json`);
}

/**
 * Where a sign-in is kept between sessions (0.14.3): beside the default key file, the sequence marks and the recall
 * copy, named by the identity's hash like them, so two identities sharing a home never use each other's. Only the
 * default key file's identity keeps one (see `bootFromEnv`): that key mints any number of these tokens, so the file
 * gives nothing that the key beside it does not.
 *
 * A NEW NAME (0.18.0), `signin.<first 16 of the agent ID>.json`, for the sign-in that names its address: an older client on
 * the same key keeps its own under `session.`, and neither uses or replaces the other's.
 */
export function defaultSessionTokenPath(agentIdHashHex: string, signIn?: SignInKind): string {
  return pathJoin(dirname(defaultIdentityPath()), signIn === 1 ? `session.${agentIdHashHex.slice(0, 16)}.json` : `signin.${agentIdHashHex.slice(0, 16)}.json`);
}

/**
 * Where the plan saved from the server is kept (0.15.0): beside the key file, the sequence marks and the kept sign-in,
 * named by the identity's hash like them, so two identities sharing a home never use each other's. See {@link PlanFile}.
 */
export function defaultPlanPath(agentIdHashHex: string): string {
  return pathJoin(dirname(defaultIdentityPath()), `plan.${agentIdHashHex.slice(0, 16)}.json`);
}

/** How long after `upgrade` printed a link a FREE sign-in is not kept on this device (0.15.0). */
const UPGRADE_PENDING_MS = 24 * 60 * 60_000;

/** The empty file whose age says `upgrade` printed a checkout link on this device (0.15.0); see `markUpgradePending`. */
export function defaultUpgradePendingPath(agentIdHashHex: string): string {
  return pathJoin(dirname(defaultIdentityPath()), `upgrade.${agentIdHashHex.slice(0, 16)}.pending`);
}

/** What an Enterprise mark says it is (0.16.0); see {@link enterpriseMarkPath}. */
const ENTERPRISE_MARK_KIND = 'saihm-enterprise-mark';

/** The Enterprise mark's file name (0.16.0): `enterprise.<first 16 of the agent ID>.json`. */
export function enterpriseMarkName(agentIdHashHex: string): string {
  return `enterprise.${agentIdHashHex.slice(0, 16)}.json`;
}

/**
 * Where `identity-record --create` marks a key it created for a company Enterprise plan (0.16.0): beside the default key
 * file, named by the identity's hash like the plan, sequence and recall files, so it holds for that key wherever it is
 * named from later. It holds no secret: its kind, its version and the agent ID. The join tool, free-join and the onboard
 * refusal hints read it; deleting it is how the key is used as a personal identity instead. It is per SAIHM_HOME and
 * does not travel with an exported identity.
 */
export function enterpriseMarkPath(agentIdHashHex: string): string {
  return pathJoin(dirname(defaultIdentityPath()), enterpriseMarkName(agentIdHashHex));
}

/** The mark as a reply names it: the file in the identity's folder, never a full path (which may have a key's shape). */
export function enterpriseMarkSaid(agentIdHashHex: string): string {
  return `${enterpriseMarkName(agentIdHashHex)} in ${identityHomeName()}`;
}

/** Whether this identity's key carries the Enterprise mark: a regular file of that name naming this agent ID. Never throws. */
export function enterpriseMarked(agentIdHashHex: string): boolean {
  try {
    const p = enterpriseMarkPath(agentIdHashHex);
    if (!lstatSync(p).isFile()) return false;
    const m = JSON.parse(readFileSync(p, 'utf-8')) as { kind?: unknown; agentIdHash?: unknown };
    return m.kind === ENTERPRISE_MARK_KIND && m.agentIdHash === agentIdHashHex;
  } catch {
    return false;
  }
}

/** Write the mark for a key `identity-record --create` has just created (0.16.0): mode 600, never over a file. */
export function writeEnterpriseMark(agentIdHashHex: string): void {
  const p = enterpriseMarkPath(agentIdHashHex);
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  writeFileSync(p, JSON.stringify({ kind: ENTERPRISE_MARK_KIND, version: 1, agentIdHash: agentIdHashHex }) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
}

/**
 * What a join answers on a key marked for a company Enterprise plan when no plan was found on it (0.16.0): the key waits
 * for its slot, so nothing is joined and no free activation starts. Names the mark and how to drop it.
 */
export function enterpriseWaitingText(agentIdHashHex: string): string {
  return (
    `This key is set up for a company Enterprise plan (${enterpriseMarkSaid(agentIdHashHex)}) and no plan was found on ` +
    'it yet, so there is nothing to join and no free activation was started. Give its full agent ID ' +
    '(`npx -y @saihm/mcp-server-pro identity-record` prints it) to the plan owner, who adds it to a slot; SAIHM finds ' +
    'the plan at the next sign-in. To use this key as a personal identity instead, delete that file.'
  );
}

/** A file's first line, read no further than the longest line the feed writes (1 KiB, its newline included). */
function firstLineOf(path: string): string {
  const firstLineReader = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(1024);
    const n = readSync(firstLineReader, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString('utf8');
    const nl = text.indexOf('\n');
    return nl < 0 ? text : text.slice(0, nl);
  } finally {
    closeSync(firstLineReader);
  }
}

/**
 * The cellIds this identity's erasure feed records, each with a digest of the newest line naming it (so a second
 * erasure of one id is told from the first), re-read only when a feed file (the current one or its rotated
 * predecessor) changed: the same map is returned until then. Never throws: no feed yet, an unreadable one or a
 * misconfigured root all mean "nothing known to be erased", which leaves the cache exactly as it was before this reader
 * existed.
 */
function erasedCellIdsReader(agentIdHashHex: string): () => ReadonlyMap<string, string> {
  let seen = '';
  let ids: ReadonlyMap<string, string> = new Map<string, string>();
  return () => {
    try {
      const file = feedPathFor(resolveFeedRoot(), agentIdHashHex);
      // The predecessor too: a rotation must not make a session forget an erasure it has to keep off the disk.
      const files = [`${file}${PREDECESSOR_SUFFIX}`, file];
      // What identifies a file's content cheaply. Inode, size and time alone can repeat: an inode is reused once its
      // file is gone, and a coarse clock gives a recreated file of the same size the same time. The first line (at
      // most one line's worth) tells a recreated or rotated file from the one read before.
      const stats = files.map((f) => {
        try {
          const st = statSync(f);
          return `${st.ino}:${st.size}:${st.mtimeMs}:${JSON.stringify(firstLineOf(f))}`;
        } catch {
          return '-';
        }
      });
      if (stats[1] === '-' && stats[0] === '-') throw new Error('no feed');
      const key = stats.join('|');
      if (key !== seen) {
        const next = new Map<string, string>();
        for (const f of files) {
          let text: string;
          try {
            text = readFileSync(f, 'utf-8');
          } catch {
            continue;
          }
          for (const line of text.split('\n')) {
            try {
              const r = JSON.parse(line) as { cellId?: unknown };
              // The predecessor is read first, so the newest line naming an id is the one kept.
              if (typeof r.cellId === 'string') next.set(r.cellId, createHash('sha256').update(line).digest('base64'));
            } catch {
              /* a torn or empty line names no cell */
            }
          }
        }
        ids = next;
        seen = key;
      }
    } catch {
      /* nothing known to be erased */
    }
    return ids;
  };
}

/**
 * The key FILE this process would boot from, or `null` when the secret is INLINE and there is no
 * file to name.
 *
 * ONE resolution, because there were two and they disagreed. Every line that tells an operator what
 * to back up has to answer the same question, and `runJoin` answered it by not asking: it printed
 * `Keep SAIHM_MASTER_SECRET_HEX safe` unconditionally, so a caller whose key is in a FILE - every
 * `saihm_join` user with a generated `free-identity.key` who later subscribes - was sent to an env
 * var that does not exist and never told the file that does. `runFreeJoin` had been fixed for
 * exactly that 60 lines away in the same module; the fix landed in one of the two copies.
 *
 * The precedence MIRRORS `bootFromEnv`: an explicit FILE wins, an inline HEX means there is no file,
 * and otherwise the self-join default is used if it is enabled and the file is already there. It
 * does not CREATE anything - naming a key to back up must not mint one as a side effect.
 */
export function identityKeyFile(): string | null {
  // A token has no file: the identity lives in the environment, and boot refuses a token configured
  // beside either secret variable, so nothing below can be the key this process uses.
  if (identityTokenSet()) return null;
  if (process.env.SAIHM_MASTER_SECRET_FILE) return process.env.SAIHM_MASTER_SECRET_FILE;
  if (process.env.SAIHM_MASTER_SECRET_HEX) return null;
  if (selfJoinEnabled()) {
    const p = defaultIdentityPath();
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Ensure an identity secret is available to {@link SaihmProClient.bootFromEnv} for a self-join,
 * WITHOUT ever returning or printing the secret. If an env secret (HEX or FILE) is already
 * configured it is left untouched. Otherwise the default key file is used — read if present, else
 * freshly generated (32 bytes CSPRNG) and written atomically at mode 600. `SAIHM_MASTER_SECRET_FILE`
 * and (only if unset) `SAIHM_TIER=FREE` are set so the very next bootFromEnv self-onboards this
 * identity FREE. The master secret is the ONLY key to the memory and is never logged — only its path.
 */
/**
 * Age below which a stale identity temp is LEFT ALONE. A temp younger than this may belong to a
 * live `ensureSelfJoinIdentityEnv` in another process that is between its write and its rename,
 * and deleting that one would break a working mint to clean up after a dead one.
 */
export const STALE_TEMP_MIN_AGE_MS = 60 * 60 * 1000; // 1 hour

/**
 * Sweep orphaned identity temp files left by a HARD KILL between the atomic write and the publish.
 *
 * `ensureSelfJoinIdentityEnv` already unlinks its own temp once the key is published or refused, and
 * `wx` proves that temp was ours. Neither covers SIGKILL: the process simply stops, and what it leaves behind
 * is a mode-600 file containing THE MASTER SECRET, beside the key file, that nothing ever removes.
 * `forget()` and a delta recall both rewrite `<keyPath>`, which the temp is not.
 *
 * Bounded exactly as specified, because this function deletes files:
 *  - EXACT PREFIX `<basename>.tmp.`, matched with startsWith on enumerated directory entries. Not a
 *    glob. The key file itself is `<basename>` with no `.tmp.` suffix, so it can never match.
 *  - REGULAR FILES ONLY, via lstat, so a symlink planted in the directory is skipped rather than
 *    followed — the delete must never act through a link to somewhere else.
 *  - OWN UID only, where the platform reports one.
 *  - OLDER THAN `STALE_TEMP_MIN_AGE_MS`, so a concurrent in-flight mint is never destroyed.
 *  - UNLINKED BY EXACT RESOLVED NAME, one at a time.
 * Best-effort throughout: a failure on one entry must never prevent the join it is running ahead of.
 *
 * DARK BY DEFAULT. Runs only under `SAIHM_SWEEP_STALE_TEMPS=1` until the behaviour has been proven
 * in the field, because the failure mode of a sweep bug is deleting something that mattered.
 *
 * @returns the number of files actually unlinked.
 */
export function sweepStaleIdentityTemps(keyPath: string, now: number = Date.now()): number {
  const dir = dirname(keyPath);
  const prefix = `${basename(keyPath)}.tmp.`;
  let swept = 0;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0; // no directory yet, or unreadable: nothing to sweep, and never a reason to fail a join
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  for (const name of entries) {
    if (!name.startsWith(prefix)) continue;
    const full = pathJoin(dir, name);
    try {
      const st = lstatSync(full); // lstat, NOT stat: a symlink must be skipped, never followed
      if (!st.isFile()) continue;
      if (uid !== null && st.uid !== uid) continue;
      if (now - st.mtimeMs < STALE_TEMP_MIN_AGE_MS) continue;
      unlinkSync(full);
      swept++;
    } catch {
      continue; // vanished under us, or not ours to remove
    }
  }
  return swept;
}

/**
 * Give `tmp`'s file the name `target` without ever replacing a file there (0.16.0): a hard link, so the key
 * appears whole, with the tmp's mode 600. Where the filesystem has no hard links, an exclusive copy (`COPYFILE_EXCL`),
 * which also never replaces a file but writes it after creating it. True when this call made `target`; false when a
 * file already had that name. Any other failure is thrown. The caller removes `tmp`.
 */
function publishWithoutReplacing(tmp: string, target: string): boolean {
  try {
    linkSync(tmp, target);
    return true;
  } catch (e) {
    if (nodeErrorCode(e) === 'EEXIST') return false;
  }
  try {
    copyFileSync(tmp, target, fsConstants.COPYFILE_EXCL);
    return true;
  } catch (e) {
    if (nodeErrorCode(e) === 'EEXIST') return false;
    throw e;
  }
}

/**
 * Put a copy of the key in `file` in its usual place (0.19.0), for a person who uses one from before: what runs without a setting
 * then finds it there. A key that stands there is never lost: its file goes on under another name beside it, `kept`.
 */
export function putKeyInPlace(file: string): { readonly kept: string | undefined } {
  const place = defaultIdentityPath();
  // As for a new key: never under a folder whose path is a secret, nor under one that counts from where this runs.
  if (pathHoldsIdentitySecret(place)) throw new SaihmConfigError(keyShapedHomeRefusal('join'), 'path');
  if (relativeDirSetting(['SAIHM_HOME']) !== null) throw new SaihmConfigError(relativeDirRefusal('SAIHM_HOME', 'join again'), 'path');
  let kept: string | undefined;
  try {
    const key = readFileSync(file, 'utf-8').trim();
    if (!/^(?:[0-9a-f]{2}){32,}$/.test(key)) throw new SaihmConfigError('that file holds no SAIHM key', 'path');
    mkdirSync(dirname(place), { recursive: true, mode: 0o700 });
    if (existsSync(place)) {
      if (readFileSync(place, 'utf-8').trim() === key) return { kept };
      for (let n = 1; kept === undefined; n++) {
        const name = `${place}.before${n === 1 ? '' : `-${n}`}`;
        if (publishWithoutReplacing(place, name)) kept = name;
      }
    }
    const tmp = `${place}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, key, { mode: 0o600, flag: 'wx' });
    if (kept !== undefined) {
      try {
        replaceFile(tmp, place); // the one there has its other name by now, and no moment is without a key
      } catch (e) {
        try {
          unlinkSync(tmp);
        } catch {
          /* it stays beside the key, for this user alone */
        }
        throw e;
      }
    } else {
      try {
        if (!publishWithoutReplacing(tmp, place)) throw new SaihmConfigError('another program made a key there just now', 'path');
      } finally {
        removeFile(tmp); // where another program holds it, it stays beside the key, for this user alone: the key is in its place
      }
    }
  } catch (e) {
    throw markPathBearing(e);
  }
  return { kept };
}

/** The folder that browsers save to (0.19.0). On a Linux desktop it goes by its name in the language of the desktop, which says so in a file. */
export function downloadsFolder(): string {
  if (process.platform === 'linux') {
    try {
      const said = /^\s*XDG_DOWNLOAD_DIR="(\$HOME)?(\/[^"\n]+)"/m.exec(readFileSync(pathJoin(process.env.XDG_CONFIG_HOME || pathJoin(homedir(), '.config'), 'user-dirs.dirs'), 'utf-8'));
      if (said !== null) return pathJoin(said[1] === undefined ? '/' : homedir(), said[2]!);
    } catch {
      // no such file: the folder has its usual name
    }
  }
  return pathJoin(homedir(), 'Downloads');
}

/**
 * The key that somebody saved from SAIHM's sign-up page, or brought from another computer (0.19.0): a file of its name and size in
 * their Downloads folder. It is not read here: macOS shows a window when a program reads there, so the person is asked first.
 */
export function downloadedKeyFile(): string | undefined {
  const file = pathJoin(downloadsFolder(), 'free-identity.key');
  try {
    const s = statSync(file);
    return s.isFile() && s.size >= 64 && s.size <= 1026 ? file : undefined; // the key alone, or with the end of a line; one that somebody made can be longer than ours
  } catch {
    return undefined;
  }
}

export function ensureSelfJoinIdentityEnv(): { created: boolean; keyPath: string | null } {
  // Clear orphaned temps from a previous hard kill. ABOVE both early returns on purpose: the first
  // successful mint SETS `SAIHM_MASTER_SECRET_FILE`, so every subsequent call returns at the very
  // next line — and the steady state, where the key already exists and nothing is minted, is
  // precisely the run on which an orphan from the kill that preceded it would otherwise sit
  // forever. Wiring this below those returns made it dead code in the only case that matters.
  //
  // Always the DEFAULT path, never `SAIHM_MASTER_SECRET_FILE`: this package writes temps at the
  // default path and nowhere else, so a temp beside an operator-configured key file was not ours
  // and is not ours to delete.
  if (process.env.SAIHM_SWEEP_STALE_TEMPS === '1') {
    try {
      sweepStaleIdentityTemps(defaultIdentityPath());
    } catch {
      /* a sweep must never break a join */
    }
  }
  // A TOKEN IS AN IDENTITY, so there is nothing to mint and no file to name. Boot opens it - or says
  // why it does not open - and never falls back to a key minted here in its place: on a machine whose
  // home is discarded at session end, that fallback is how the join loop started.
  if (identityTokenConfigured()) return { created: false, keyPath: null };
  if (process.env.SAIHM_MASTER_SECRET_FILE) {
    return { created: false, keyPath: process.env.SAIHM_MASTER_SECRET_FILE };
  }
  if (process.env.SAIHM_MASTER_SECRET_HEX) {
    // NULL, not a sentinel. This returned the STRING `(SAIHM_MASTER_SECRET_HEX)` in a field named
    // and typed as a path, and all three render sites duly rendered it as one: `Back up
    // (SAIHM_MASTER_SECRET_HEX)`, `Using your existing memory key ((SAIHM_MASTER_SECRET_HEX))`, and
    // `key file: (SAIHM_MASTER_SECRET_HEX)`. Reproduced, all three. That is this release's own defect
    // class one level up - a value of one kind rendered in a slot built for another - and each of
    // those sites already carried a correct branch for the inline-secret case which could never run,
    // because a sentinel is truthy. There is no file on this path. The type now says so, and every
    // caller has to answer for it rather than inherit a plausible-looking string.
    return { created: false, keyPath: null };
  }
  const keyPath = defaultIdentityPath();
  let created = false;
  if (!existsSync(keyPath)) {
    // Never under a SAIHM_HOME with the shape of a key, passphrase or token. The join gates refuse first,
    // in their own words; this keeps any other caller from creating a key whose path is a secret.
    if (pathHoldsIdentitySecret(keyPath))
      throw new SaihmConfigError(keyShapedHomeRefusal('join'), 'path');
    // Nor under a relative one: the key would be created under the working directory.
    if (relativeDirSetting(['SAIHM_HOME']) !== null)
      throw new SaihmConfigError(relativeDirRefusal('SAIHM_HOME', 'join again'), 'path');
    try {
      const secretHex = randomBytes(32).toString('hex');
      mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
      const tmp = `${keyPath}.tmp.${process.pid}.${Date.now()}`;
      writeFileSync(tmp, secretHex, { mode: 0o600, flag: 'wx' });
      try {
        // NEVER OVER A KEY THAT IS THERE (0.16.0): published by a link, which fails where a file has the name,
        // where a rename replaced it. Two writers started together both passed the check above, and each renamed its
        // own key over the other's: measured, 5 of 6 reported a key created, and a process read back, marked and
        // printed a key that was then gone. False here means another writer's key won: it is the one checked below.
        created = publishWithoutReplacing(tmp, keyPath);
      } finally {
        // The tmp holds THE MASTER SECRET, and nothing else removes it: `forget()` and a delta recall both rewrite
        // `<path>`, which the tmp is not. Unlinked whatever the publish did - after a link the key keeps its own name,
        // after a refusal the tmp is all that is left - and by its exact name, which `wx` proves this process made,
        // so another process's in-flight tmp is never touched. A kill before this line still leaves one.
        try {
          unlinkSync(tmp);
        } catch {
          /* never created, or already gone */
        }
      }
    } catch (e) {
      // Node named `keyPath` (or the tmp beside it) in its own message: widened only where that path may be
      // shown, and otherwise replaced by Node's code, so a home the refusal let through is not printed here.
      if (displayableKeyPath(keyPath) === null)
        throw new SaihmConfigError(
          `the key could not be created under ${identityHomeName()} (${nodeErrorCode(e)}); its path has the shape of a ` +
            'key, so it is not shown.',
          'path',
        );
      throw markPathBearing(e);
    }
  }
  if (!created) {
    // EXISTS BUT HOLDS NOTHING, which `existsSync` alone reads as "already provisioned". The file
    // was then handed to boot as `SAIHM_MASTER_SECRET_FILE` - set on the line below, by this
    // function, not by the caller - and boot failed with `SAIHM_MASTER_SECRET_FILE is set but
    // holds no secret`, naming a variable the operator had never set. Every retry repeated it:
    // `existsSync` stays true, so nothing regenerates, and the one verb that could fix it is the
    // one looping. 0.4.1 looped too, but its text was honest about what it had read.
    //
    // Not regenerated, deliberately. This package writes this file whole - a `wx` temporary file,
    // then a link to it (or, where links fail, an exclusive copy, which a failed copy removes) - so it
    // is never left empty by a failed write here - an empty one came from somewhere
    // else, a restore or a `touch`, and minting a fresh identity over it would be the silent
    // switch to a different identity that the configured-but-empty error exists to prevent. So it
    // is an error, named against the file it actually read, and it says what clears it.
    let holdsSecret = false;
    try {
      holdsSecret = readFileSync(keyPath, 'utf-8').trim().length > 0;
    } catch (e) {
      // SYMMETRY with the empty-file arm below, which is the other outcome of THIS SAME read. That
      // one names the file and says what clears it; this one used to re-throw Node's errno, so an
      // unreadable identity surfaced as `EACCES: permission denied, open '<path>'` with no
      // attribution and no remedy - and under `EISDIR`, whose message carries no path at all, not
      // even the file. 0.4.1 had no read here: the failure reached `bootFromEnv`, which wrapped it.
      // Moving the read forward moved it out from behind that wrapper, so the wrapper is restored
      // here. The changelog's stated remedy for this whole class is "match on the VARIABLE NAME",
      // which a bare errno cannot satisfy for any consumer.
      const shown = displayableKeyPath(keyPath);
      const code = (e as NodeJS.ErrnoException).code ?? 'unknown';
      throw new SaihmConfigError(
        (shown === null
          ? `the self-join identity file could not be read: free-identity.key under ${identityHomeName()} (${code}; its ` +
            'path has the shape of a key, so it is not shown). '
          : `the self-join identity file could not be read: ${shown} (${code}). `) +
          'Fix its permissions, or restore your backup of it - deleting it and running the join again mints a NEW ' +
          'identity, which starts an EMPTY memory.',
        'path',
      );
    }
    if (!holdsSecret)
      throw new SaihmConfigError(
        `the self-join identity file holds no secret: ${selfJoinKeyFileShown(keyPath)}. Restore your backup of it, or ` +
          'delete it and run the join again to mint a new identity - which starts an EMPTY memory, ' +
          'so restore first if you have a backup.',
        'path',
      );
  }
  process.env.SAIHM_MASTER_SECRET_FILE = keyPath;
  if (!process.env.SAIHM_TIER) process.env.SAIHM_TIER = 'FREE';
  return { created, keyPath };
}

/**
 * Whether files can be written in `dir`: it is a folder this process may write in, or it does not exist yet and the
 * nearest folder above it that does is one (a recursive mkdir would make it). Read at boot, so it is a forecast: a
 * folder made read-only later is met as before, by the write itself.
 */
function dirCanBeWritten(dir: string): boolean {
  for (let d = dir; ; d = dirname(d)) {
    try {
      accessSync(d, fsConstants.W_OK | fsConstants.X_OK);
      return statSync(d).isDirectory();
    } catch (e) {
      if (nodeErrorCode(e) !== 'ENOENT' || dirname(d) === d) return false;
    }
  }
}

/**
 * Where a client's plan came from (0.15.0), as its `plan` reports it: `settings` (SAIHM_TIER, or the caller's code),
 * `identity` (an identity token), `server` (saved from the server: a free sign-in's answer named it), or `default`.
 */
export type PlanSource = 'settings' | 'identity' | 'server' | 'default';

/** The identity this process boots, as {@link resolveIdentityFromEnv} found it. */
export interface ResolvedIdentity {
  /** The master secret. The CALLER owns it and must scrub it (`fill(0)`) when done. */
  master: Uint8Array;
  tier: string | undefined;
  /** Where `tier` came from, so an export can say whether it is a choice or a default. */
  tierFrom: 'SAIHM_TIER' | 'SAIHM_IDENTITY' | 'default' | 'none';
  paymentMethod: string | undefined;
  /** Booted from the self-join default key file. */
  defaultKey: boolean;
  /**
   * Booted from a key FILE, the self-join default or the one `SAIHM_MASTER_SECRET_FILE` names: what the recall-cache
   * default keys on from 0.14.3 (it keyed on `defaultKey` before). Not an identity token or an inline secret.
   */
  keyFile: boolean;
  /** Where it came from: a variable name, or a phrase naming the file. */
  source: string;
}

/** Key files already warned about as group/world-accessible in this process. */
const looseKeyFilesWarned = new Set<string>();

/**
 * Resolve the identity this process would boot, WITHOUT constructing a client and without touching
 * the network: an identity token, else `SAIHM_MASTER_SECRET_FILE`, else `SAIHM_MASTER_SECRET_HEX`,
 * else the self-join default key file. Boot and `export-identity` both call this, so the identity a
 * server boots and the identity an export carries are the same one by construction. It never mints:
 * creating a key is {@link ensureSelfJoinIdentityEnv}'s job, and only the join paths call that.
 */
export function resolveIdentityFromEnv(): ResolvedIdentity {
  // AN IDENTITY TOKEN EXCLUDES the two master-secret variables rather than ranking above them. FILE
  // over HEX is a precedence operators built configs around; a token arriving beside either is a
  // SECOND identity, and picking one would open the wrong memory while every backup line named the
  // other. So both set is an error naming both, and a token that does not open is an error too - never
  // a fall-through to the self-join key below, which, on a machine whose home is discarded at session
  // end, is where the join loop came from.
  //
  // ONLY A TOKEN THAT IS REALLY THERE conflicts. A blank token beside its passphrase, or an unexpanded
  // `${...}` reference, is reported as itself by `openIdentityToken` - "Two identities are configured"
  // would name a variable that holds nothing, and its remedy, "unset the other", would point the
  // operator at the one variable that does hold their identity.
  let imported: OpenedIdentityToken | undefined;
  if (identityTokenConfigured()) {
    const token = process.env.SAIHM_IDENTITY ?? '';
    const alsoSet = ['SAIHM_MASTER_SECRET_FILE', 'SAIHM_MASTER_SECRET_HEX'].filter((n) => process.env[n]);
    if (alsoSet.length > 0 && identityTokenSet() && !token.includes('$'))
      throw new Error(
        `Two identities are configured: ${IDENTITY_ENV} and ${alsoSet.join(' and ')}. Keep the one ` +
          'whose memory you mean and unset the other; SAIHM does not guess between identities.',
      );
    imported = openIdentityToken(token, process.env.SAIHM_IDENTITY_PASSPHRASE ?? '');
  }
  // The master secret may be supplied inline via SAIHM_MASTER_SECRET_HEX, or — preferably for
  // operators / security-conscious users — as the path to a mode-600 file via
  // SAIHM_MASTER_SECRET_FILE so the root seed is never inlined into a synced/shared MCP config.
  // FILE wins when both are set.
  const secretFile = process.env.SAIHM_MASTER_SECRET_FILE;
  // CONFIGURED, not merely non-empty - the distinction `SAIHM_ENDPOINT_URL` above already makes
  // ("explicitly empty is still a configuration error, not an opt-in to the default") and this
  // did not. The self-join fallback was guarded by `!secretHex`, which conflates "no secret was
  // configured" with "the configured secret is empty", so a ZERO-BYTE SAIHM_MASTER_SECRET_FILE
  // fell through to the default identity: the process booted a DIFFERENT key while every backup
  // line - and `identityKeyFile()` with it - named the file the operator had configured.
  // Reproduced end to end: `identityKeyFile()` reported the empty file while `bootFromEnv()`
  // returned the default file's identity, so the only key to that memory was never named.
  //
  // TRUTHINESS, not `!== undefined`. The first cut of this used `!== undefined` and so treated an
  // EMPTY variable as "configured" while the read gate below tests truthiness and never opens it:
  // `SAIHM_MASTER_SECRET_FILE=""` then hard-failed with "holds no secret: " and nothing after the
  // colon, where 0.4.1 self-joined. `server.json` declares that variable optional with
  // `format: filepath` and no default, so a blank field in a registry install UI emits exactly
  // that - a real deployment shape, broken for no security gain. An empty variable is not
  // POINTING at a secret; a variable naming an empty FILE is, and that is the case this guard
  // exists for.
  //
  // Deliberately unlike `SAIHM_ENDPOINT_URL` above, where empty IS an error: that has no safe
  // fallback to fall to, and this does.
  const secretConfigured = Boolean(
    process.env.SAIHM_MASTER_SECRET_FILE || process.env.SAIHM_MASTER_SECRET_HEX,
  );
  let secretHex: string | undefined;
  if (secretFile) {
    // A WHITESPACE-ONLY value is named as one rather than printed. `SAIHM_MASTER_SECRET_FILE=" "`
    // is truthy, so it reached the read and failed with `could not be read:  .` - a diagnostic
    // whose whole subject is invisible in it, and one an operator cannot tell from a bug. It is
    // not quoted to make it visible: wrapping a value in delimiters hands it an escape. The
    // CONDITION is stated instead, which needs no value at all. (This once said the value is
    // "rendered downstream inside a fenced `label=value` line". It is not - it reaches
    // `configErrorText` and lands as standalone text; `safePathField` does not scrub `=` and no
    // site of its own is a labelled line. The reasoning above holds on delimiters alone.)
    if (secretFile.trim().length === 0)
      throw new SaihmConfigError(
        'SAIHM_MASTER_SECRET_FILE is set to a whitespace-only value, which is not a path. Unset ' +
          'it, or point it at your key file.',
        'path',
      );
    try {
      secretHex = readFileSync(secretFile, 'utf-8');
    } catch {
      // A KEY PASTED WHERE A PATH BELONGS is not echoed. This message names the value so a mistyped
      // path can be fixed, and it reaches an agent's transcript as tool text - so a master secret, a
      // passphrase or a token pasted into the path field (the field beside them in an install form)
      // would land there in full. Those three shapes are recognisable, and none is a plausible path.
      if (displayableKeyPath(secretFile) === null)
        throw new Error(
          'SAIHM_MASTER_SECRET_FILE could not be read, and what it holds looks like a key, passphrase or ' +
            'token, so it is not shown. If it is a key, put the path of your key file there instead; if it is a ' +
            'path, check that the file exists and that you can read it.',
        );
      throw new SaihmConfigError(
        `SAIHM_MASTER_SECRET_FILE could not be read: ${secretFile}. Check the path and the file's ` +
          'permissions.',
        'path',
      );
    }
    try {
      // Advisory only (never blocks): warn if the secret file is group/world-accessible on POSIX.
      if (
        process.platform !== 'win32' &&
        !looseKeyFilesWarned.has(secretFile) &&
        (statSync(secretFile).mode & 0o077) !== 0
      ) {
        // ONCE per file per process: the join's tier check and the boot behind it both resolve the identity.
        looseKeyFilesWarned.add(secretFile);
        const shown = displayableKeyPath(secretFile);
        // FENCED, not deleted. An earlier cut dropped the path entirely on the theory that this
        // file cannot import the fence - `render_fence.ts` imports from here, and `safePathField`
        // is an `export const`, so the reverse edge was called a TDZ fault. MEASURED FALSE: an ESM
        // cycle only faults on a binding read during module EVALUATION, and every `client.ts`
        // symbol `render_fence.ts` uses is read inside a function body, so the cycle resolves
        // under both entry orders. Deleting the path also broke this advisory's own contract - its
        // test is named "never leaking the secret", meaning it names the FILE and withholds the
        // KEY - and cost a log consumer information it had. stderr is a human-read surface, the
        // operator's terminal under the CLI paths, so the value is fenced like any other path.
        process.stderr.write(
          shown === null
            ? 'warning: the key file SAIHM_MASTER_SECRET_FILE names is group/world-accessible; chmod 600 it ' +
                '(its path has the shape of a key, so it is not shown).\n'
            : `warning: SAIHM_MASTER_SECRET_FILE ${safePathField(shown, MAX_PATH_FIELD_CHARS)} ` +
                'is group/world-accessible; chmod 600 it.\n',
        );
      }
    } catch {
      /* stat is advisory only */
    }
  } else {
    secretHex = process.env.SAIHM_MASTER_SECRET_HEX;
  }
  if (imported) secretHex = imported.secretHex;
  // Self-join fallback (ON by default; `SAIHM_SELF_JOIN=0` opts out): a prior `saihm_join`
  // persists the self-generated identity to the default key file, so a plain restart with no
  // env secret re-loads it. Under `SAIHM_SELF_JOIN=0` this block is inert.
  // This read "SAIHM_SELF_JOIN=1 only ... Off by default => this block is inert and boot
  // behaviour is unchanged" and was false: `selfJoinEnabled()` is `!== '0'` (measured across
  // unset/''/'1'/'anything' => true, '0' => false). The identical sentence was already found
  // and corrected in server.ts:833-835 and never propagated to this second
  // copy — the same fix-one-of-N-sites defect the shardId resolve-twice mutation exposed.
  if (!secretConfigured && !imported && selfJoinEnabled()) {
    const p = defaultIdentityPath();
    if (existsSync(p)) {
      try {
        secretHex = readFileSync(p, 'utf-8');
      } catch {
        throw new SaihmConfigError(
          `self-join identity file could not be read: ${selfJoinKeyFileShown(p)}. Fix its permissions, or restore your ` +
            'backup of it.',
          'path',
        );
      }
      // PRESENT BUT EMPTY is not "no identity". It fell through to the no-memory message below, which
      // called the file "not there" and steered to a join or an import - for the one case where the
      // real identity is in danger. Same words as the join path, which already refuses it.
      if (secretHex.trim() === '')
        throw new SaihmConfigError(
          `the self-join identity file holds no secret: ${selfJoinKeyFileShown(p)}. Restore your backup of it, or delete ` +
            'it and join again to mint a new identity - which starts an EMPTY memory, so restore ' +
            'first if you have a backup.',
          'path',
        );
    }
  }
  if (!secretHex) {
    // A CONFIGURED secret that is empty is a configuration error, and it is named as one. Sending
    // this caller to `saihm_join` would be the wrong direction twice over: they did configure a
    // secret, and joining would mint a SECOND identity while the empty file sat there looking
    // like the key to the first.
    //
    // ONE BRANCH, not two. This carried an `SAIHM_MASTER_SECRET_HEX is set but empty.` arm that
    // cannot run: `secretConfigured` is deliberately TRUTHINESS-based for the reason given
    // above, so an empty `SAIHM_MASTER_SECRET_HEX` is not configured, and a non-empty one makes
    // `!secretHex` false. Proved dead by mutation - nineteen boot cases, zero hits. It also
    // typed itself `valueKind: 'path'` while carrying no path, which would have widened the
    // render to a path budget for a message naming only a variable. (That mistyping is the
    // whole objection - NOT that a path-less message may never be a `SaihmConfigError`. The
    // live whitespace-only-`SAIHM_MASTER_SECRET_FILE` throw ~70 lines above names no path and
    // is deliberately `'path'`-typed, because its remedy does not fit in 256 characters. The
    // reason to delete this branch is that it is DEAD, not that its type is forbidden.) A dead branch is not
    // free: it made the compatibility note about a "configured but EMPTY secret" read as though
    // it covered an empty VARIABLE, which it never did - only a zero-byte FILE.
    if (secretConfigured && secretFile !== undefined)
      throw new SaihmConfigError(
        `SAIHM_MASTER_SECRET_FILE is set but holds no secret: ${displayableKeyPath(secretFile) ?? 'the file it names (its path has the shape of a key, so it is not shown)'}. Restore the key into ` +
          'it, or point the variable at the file that holds it.',
        'path',
      );
    // Self-join enabled but no identity yet => guide the agent to the join tool rather than
    // surfacing a raw env-var error (a memory tool was called before `saihm_join`).
    //
    // THE NEW CUSTOMER'S ONE STEP COMES FIRST (0.18.0), right after what is so: it stood behind 642 characters. The other
    // two ways follow it at once, before anything is run: an operator whose memory lives on another machine was once led,
    // session after session, into minting a new and empty one, so the step says that it starts an empty memory, and
    // `saihm_join` asks the question again before it makes a key. What was checked stands last, for whoever set something.
    // A `'path'` config error because the message carries the default key path; its remedy does not fit the
    // plain-message budget.
    if (selfJoinEnabled())
      throw noIdentity(new SaihmConfigError(
        'No SAIHM memory yet on this device. Tell the operator: "SAIHM memory is installed but not active yet. ' +
          "New to SAIHM? Say 'Add SAIHM' to start a new, empty memory. Already have a SAIHM identity? " +
          'Do not join: run npx -y @saihm/mcp-server-pro export-identity where it lives, set ' +
          `${IDENTITY_ENV} and ${PASSPHRASE_ENV} in this environment's settings (environment ` +
          'variables or secrets - never in this chat or a file in the repository; each host\'s steps ' +
          "are in the package README under Hosted agent environments), then start a new session. " +
          ENTERPRISE_KEY_STEP +
          '" Run the saihm_join tool only when they ask to join, then try again. Never ask for either value in the chat. ' +
          // SAIHM_HOME-derived, so shown only when it has the shape of a path.
          `Checked ${IDENTITY_ENV}, SAIHM_MASTER_SECRET_FILE and SAIHM_MASTER_SECRET_HEX (none set) and ` +
          `${displayableKeyPath(defaultIdentityPath()) ?? 'the default key file'} (not there).`,
        'path',
      ));
    throw noIdentity(new Error(
      `No SAIHM identity is configured and self-join is off (SAIHM_SELF_JOIN=0). Set ${IDENTITY_ENV} and ` +
        `${PASSPHRASE_ENV}, or SAIHM_MASTER_SECRET_FILE or SAIHM_MASTER_SECRET_HEX, in this ` +
        "environment's settings - never in the chat or a repository file.",
    ));
  }
  // WHERE THE SECRET CAME FROM, because both checks below used to name
  // `SAIHM_MASTER_SECRET_HEX` whatever the source was. Measured: with no env var set at all and a
  // corrupt `free-identity.key`, boot said "SAIHM_MASTER_SECRET_HEX must be canonical lowercase
  // hex" - naming a variable the operator never set, about a file it never named, on the one
  // error whose whole job is to say what to go and fix. That is this release's defect class in a
  // sentence: the value is actionable and it is the wrong one.
  //
  // `secretFile` MAY HAVE BEEN SET BY US. `ensureSelfJoinIdentityEnv` writes the minted key path
  // into `SAIHM_MASTER_SECRET_FILE` so the boot below can read it, and after that this branch
  // could no longer tell a file the operator configured from one we configured for them. It named
  // the variable on precisely the two entry points that mint FIRST - the `free-join` verb and the
  // `saihm_join` tool - which are the paths a caller reaches by following the advice this very
  // message's `setupHint` gives them. Same file, same session, two different variable names, and
  // the one they were shown is absent from their config, from `server.json` and from the install
  // UI. Comparing against `defaultIdentityPath()` rather than tracking a flag: both sides call the
  // same function, so they cannot disagree, and an operator who points the variable AT the
  // self-join file is told the truth either way.
  const selfJoinIdentity = defaultIdentityPath();
  // `defaultKey` rides on the same comparison, however this process was pointed at that file. The recall-cache
  // default keys on `kind` (a key file of either kind) from 0.14.3.
  const secretSource: { label: string; kind: 'path' | 'env'; defaultKey: boolean } = imported
    ? { label: IDENTITY_ENV, kind: 'env', defaultKey: false }
    : secretFile
    ? secretFile === selfJoinIdentity
      ? { label: `the self-join identity file ${secretFile}`, kind: 'path', defaultKey: true }
      : { label: `SAIHM_MASTER_SECRET_FILE ${secretFile}`, kind: 'path', defaultKey: false }
    : process.env.SAIHM_MASTER_SECRET_HEX
      ? { label: 'SAIHM_MASTER_SECRET_HEX', kind: 'env', defaultKey: false }
      : { label: `the self-join identity file ${selfJoinIdentity}`, kind: 'path', defaultKey: true };
  // A path label is shown as every message that names a key file shows one: a key-shaped path is named by its folder,
  // or by the setting that holds it, and not printed. `source` keeps the full label; its one reader withholds it too.
  const shownLabel =
    secretSource.kind !== 'path' || displayableKeyPath(secretFile || selfJoinIdentity) !== null
      ? secretSource.label
      : secretSource.defaultKey
        ? `the self-join identity file under ${identityHomeName()}`
        : 'the file SAIHM_MASTER_SECRET_FILE names';
  const badSecret = (why: string): Error =>
    secretSource.kind === 'path'
      ? new SaihmConfigError(`${shownLabel} ${why}.`, 'path')
      : new Error(`${secretSource.label} ${why}.`);
  let master: Uint8Array;
  try {
    master = fromHex(secretHex.trim());
  } catch {
    throw badSecret('must hold a SAIHM key: an even number of the characters 0-9 and a-f, 64 or more, and nothing else');
  }
  if (master.length < 32) {
    master.fill(0);
    throw badSecret('must hold a whole SAIHM key: 64 or more of the characters 0-9 and a-f');
  }
  // THE LABEL IS CHECKED, not trusted. It travels in clear so a reader can tell tokens apart, and it
  // is bound into the ciphertext, so a token that opens with a label naming some other identity was
  // built that way by someone holding its passphrase. Refused before anything is written under it.
  if (imported && !toHex(deriveIdentity(master).agentIdHash).startsWith(imported.label)) {
    master.fill(0);
    throw new IdentityTokenError(
      `${IDENTITY_ENV} is labeled for a different identity than the one sealed inside it. Export ` +
        'the identity again on the machine that holds it.',
    );
  }
  // EMPTY MEANS UNSET for the tier, as it already did for the payment method. `??` let a blank
  // SAIHM_TIER through as a tier of '', which the constructor then reported as a missing payment
  // method. A blank is what a `${SAIHM_TIER:-}` reference yields wherever the variable is unset, so it
  // now falls through like an unset one: to the token's tier, then to the self-join default.
  const set = planSetting(process.env.SAIHM_TIER);
  const carried = planSetting(imported?.tier);
  return {
    master,
    tier: set ?? carried ?? (selfJoinEnabled() ? 'FREE' : undefined),
    tierFrom: set !== undefined
      ? 'SAIHM_TIER'
      : carried !== undefined
        ? 'SAIHM_IDENTITY'
        : selfJoinEnabled()
          ? 'default'
          : 'none',
    paymentMethod: process.env.SAIHM_PAYMENT_METHOD || imported?.paymentMethod,
    defaultKey: secretSource.defaultKey,
    keyFile: secretSource.kind === 'path',
    source: secretSource.label,
  };
}

/**
 * An advisory FREE-tier usage nag surfaced via {@link SaihmProClientOpts.onQuotaNag} as lifetime usage
 * approaches (80/95%) or reaches (100%) the FREE quota for a call type. It NEVER blocks a call and is
 * fired at most once per (callType, threshold) for the life of the client. FREE tier only.
 */
export interface QuotaNag {
  /** The metered call type this nag is about: `"remember"`, `"recall"`, `"forget"`, or `"sharing"`. */
  callType: string;
  /** The crossed threshold as a percent of the lifetime quota (80, 95, or 100). */
  threshold: QuotaNagThreshold;
  /** True when the hard cap is reached (threshold 100): the NEXT such call is rejected until upgrade. */
  atHardCap: boolean;
  /** Lifetime usage of `callType` after the triggering call; `null` when the surface carried no counter. */
  used: bigint | null;
  /** The FREE lifetime quota for `callType`; `null` when the surface carried no counter. */
  limit: bigint | null;
  /** `used / limit` in [0,1]; `1` at the hard cap. `null` when the counters were unavailable. */
  fraction: number | null;
  /** A ready-to-show upgrade call-to-action (no pricing). See {@link upgradeHint}. */
  upgradeHint: string;
}

/**
 * A sequence number written as a decimal string, or `null` if `t` is not one: digits without a leading zero, at most
 * the wire ceiling. The rule of a persisted mark (see `SeqState.parseMark`), shared with the recall copy's entries and
 * the version listing so all three are read alike.
 */
function seqFromDecimal(t: unknown): bigint | null {
  if (typeof t !== 'string' || t.length > MAX_COUNTER_CHARS) return null;
  if (!/^(?:0|[1-9][0-9]*)$/.test(t)) return null;
  const n = BigInt(t);
  return n > MAX_SEQ ? null : n;
}

// ── per-cell seq high-water store (in-memory rule from @saihm/client-pro, optional file mirror) ──
class SeqState {
  private readonly hwm = new SeqHighWaterMark();
  private readonly cellIds = new Set<string>();
  // The commitment hash of the envelope observed AT the current high-water seq, per cellId.
  // Monotonic seq alone cannot close rollback, because a seq can legitimately repeat: `remember`
  // advances the mark only after the endpoint accepts the write, so a write the endpoint COMMITS
  // whose response is lost leaves the mark unadvanced and the next write reuses that seq. Two
  // validly-signed envelopes then exist at one (cellId, seq), and a `<`-only guard admits both --
  // measured: the endpoint served two different plaintexts at the same seq, alternately, with no
  // error. Pinning the commitment makes the pair distinguishable, which the sequence number alone
  // never can be. Tightening the guard to `<=` instead would be wrong: it rejects every legitimate
  // re-read of the cell at its current seq.
  private readonly commitments = new Map<string, string>();

  /**
   * Cells whose LIVE seq this process has actually seen, as opposed to cells we merely hold a mark
   * for. Populated only by `observe`, whose two call sites are both authenticated observations of
   * the endpoint's current state; never by `load`, which reads a file.
   *
   * The distinction did not exist while marks were in-memory only, because then "we hold a mark"
   * and "we observed it live" were the same set. Persisting marks split them, and `remember`'s
   * discovery gate was written against the old equality: `current(cellId) === undefined` meant
   * never-observed. With a mark on disk it means nothing of the kind, and the gate stopped firing
   * on exactly the case it exists for -- a mark that is BEHIND the endpoint. That happens on one
   * machine, with no second writer: `remember` advances the mark only after the endpoint accepts,
   * so a COMMITTED write whose response was lost leaves the mark one short. Before marks persisted,
   * a restart cleared it and the next `remember` re-seeded from the live envelope. Now the stale
   * mark survives the restart, the gate sees it, and the re-seed never happens -- so the client
   * writes at a seq the endpoint has already committed. That is the equivocating pair `stale_cell`
   * exists to detect, manufactured locally.
   *
   * Being in this set is not having been SHOWN (0.17.0): a recall observes the memories its query
   * leaves out, and a share, an edit and a refused edit read the one they name. What an edit may
   * start from is `SaihmProClient.shown`; this set only says that an edit needs no read of its own.
   *
   * A cell shown gone - by a recall, a read or an erasure - STAYS in this set. The edit of it then
   * goes at the number after the version shown here, so the endpoint refuses it if anything was
   * written since, and `whyRefusedAsStale` says which text is true. One this process knows to be
   * erased is refused before its write instead (see `GoneRecords`).
   */
  private readonly observedLive = new Set<string>();

  /**
   * The file backing these marks, or `undefined` once persistence has been given up on.
   *
   * Not `readonly`: a write that fails DEGRADES this to in-memory rather than propagating. `remember`
   * calls `observe` after the endpoint has already ACCEPTED the write, so throwing here would report
   * a stored cell as a failed one — the exact outcome `RecallCache` refuses in the same words. The
   * reason is kept so the degradation is answerable rather than silent.
   */
  private path: string | undefined;
  /**
   * Why persistence stopped, or `null` while it is working. Surfaced by `saihm_status`.
   *
   * A short TOKEN - `unwritable(EACCES)`, `unparseable` - not a sentence. It is rendered through
   * `safeScalar`, whose budget is `MAX_SCALAR_CHARS`, so a sentence would arrive at the operator cut
   * off mid-clause and look like a bug in the client rather than a report about their filesystem.
   * The prose that explains what to do about it belongs in the README, which has room for it.
   */
  private degradedReason: string | null = null;

  /**
   * Did the READ at construction fail for a reason other than the file being absent? See
   * {@link persisting}, which is the only reader - this is not a second degradation, it is the
   * knowledge that the first write will not survive, available before that write is attempted.
   */
  private loadReadFailed = false;

  /**
   * Did the OPERATOR name this file, or did we choose it?
   *
   * The distinction decides what a failed write means, and the two answers are genuinely different
   * events. A path someone set in their config and cannot be written is a CONFIGURATION ERROR, and
   * swallowing it hides their mistake behind a security guard that quietly stopped working. A path
   * we defaulted to and cannot write is OUR problem, and failing `remember` over it would break a
   * write the endpoint has already accepted - on a read-only or containerised `$HOME` that would
   * be every write, forever, for a file the operator never asked for.
   *
   * Not a split by install age, which is invisible and untestable. A split by whether someone asked.
   */
  private readonly pathIsExplicit: boolean;

  constructor(
    private readonly agentIdHashHex: string,
    explicitPath?: string,
    allowDefault = false,
  ) {
    // An explicit path keeps its meaning exactly. Only the DEFAULT is derived and identity-scoped,
    // and only when the caller asked for a default at all - see `persistSeqState`.
    this.pathIsExplicit = explicitPath !== undefined;
    this.path =
      explicitPath ?? (allowDefault ? defaultSeqStatePath(agentIdHashHex) : undefined);
    if (this.path !== undefined) this.load();
  }

  /** `null` when marks are persisting normally; otherwise why they are not. */
  get degraded(): string | null {
    return this.degradedReason;
  }

  /**
   * Are marks still reaching disk? NOT the negation of `degraded`, and that is the whole point.
   *
   * `unparseable` is a degradation persistence SURVIVES: the file could not be read as JSON, so this
   * run started with no marks, but the very next write rebuilds it. MEASURED: after an unparseable
   * file, the mark reached disk and `degraded` still said `unparseable`. `unreadable` and
   * `unwritable` are the opposite - `path` is given up on and nothing more is written.
   */
  get persisting(): boolean {
    if (this.path === undefined) return false;
    // A READ that failed at load is not a state persistence survives either, even though `path` is
    // still set and no write has been attempted yet. `saihm_status` performs no write, so this is
    // the window an operator actually looks at, and reporting `persisting` in it tells them the
    // safeguard is intact when the very next write is what disproves it.
    //
    // The coupling that makes this sound, named because a future edit could break it silently:
    // every code that reaches here also fails the WRITE. `flushMarks` fails closed on EACCES, EPERM
    // and EIO, so those never reach disk; its benign set is exactly ENOENT, EISDIR and ENOTDIR, and
    // ENOENT does not get here at all while the other two fail later anyway - EISDIR at the rename
    // onto a directory, ENOTDIR at the `mkdirSync`. If a code is ever added to that benign set which
    // a write can survive, this getter stops being true and has to be derived rather than flagged.
    return !this.loadReadFailed;
  }

  /**
   * A persisted mark, or `null` if the entry is not one.
   *
   * ONE function, called from both `load` and `flushMarks`, because those carried copies of this
   * parse and the copies had already drifted from the one at `parseDecimalBig` - same parse, same
   * file, 700 lines apart, and only that one bounded its input before handing it to `BigInt`.
   * Duplicating a guard is how one copy comes to lack it; this release fixed `share` for exactly
   * that, and these two sites are the same shape.
   *
   * Two rejections, and only ONE of them can change an outcome. `MAX_SEQ` is the wire uint64
   * ceiling - 20 digits - and the regex above forbids leading zeros, so every value the
   * `MAX_COUNTER_CHARS` cap rejects is necessarily above the ceiling too. The cap therefore bounds
   * WORK, not results: it stops `BigInt` from converting a megabyte of digits before the ceiling
   * refuses them. Stated because a mutation that deletes the cap SURVIVES, and a surviving mutant
   * with no explanation beside it reads as a hole in the tests rather than as subsumption. It is
   * kept as defence-in-depth behind a guard that IS pinned, and matching `parseDecimalBig`, which
   * bounds the identical parse the same way.
   *
   * The ceiling is not a bound but a definition. A seq above it cannot
   * have come from a valid envelope, because `decodeEnvelope` parses seq as u64 - so it is not a
   * mark that is too big, it is not a mark. Admitting one is worse than dropping it, and silently:
   * the next number is MAX_SEQ+1, every subsequent write to that cell is refused as `seq_exhausted`,
   * and nothing anywhere says the cause is a number in a local file. Dropping it costs one re-seed
   * from the live envelope, which is the state a cold client already occupies.
   */
  private static parseMark(v: unknown): bigint | null {
    return seqFromDecimal(typeof v === 'string' ? v : (v as { seq?: unknown })?.seq);
  }

  private load(): void {
    let raw: string;
    try {
      raw = readFileSync(this.path!, 'utf-8');
    } catch (e) {
      // ABSENT is normal and silent: a first run, a new venue, or a file the operator deleted to
      // reset this device's view. The client re-seeds from the LIVE envelope on first touch, and
      // that path AEAD-authenticates the seq before trusting it. Anything ELSE — a permission
      // failure, a directory where the file should be — is a read we could not perform, and
      // reporting it as "first run" is how a guard disarms without anyone noticing.
      if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        this.degradedReason = `unreadable(${(e as NodeJS.ErrnoException)?.code ?? 'unknown'})`;
        this.loadReadFailed = true;
      }
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Present but unparseable — a torn write, or another tool's file. Marks start empty, which is
      // recoverable, but it is NOT the same event as a first run and must not be reported as one.
      this.degradedReason = 'unparseable';
      return;
    }
    // VALID JSON IS NOT A MARKS FILE. `null`, `[]`, `7` and `"x"` all parse, and `Object.entries`
    // THROWS on the first of them -- from the CONSTRUCTOR, outside the try above, so it does not
    // degrade: it takes down `getClient()`, and every SAIHM tool then fails with `Cannot convert
    // undefined or null to object`, which names nothing the operator can act on. `RecallCache.load`
    // has carried this exact check since it was written; this sibling did not, and a one-line file
    // containing `null` was the whole distance between the two.
    //
    // Its own token, not `unparseable`. The file WAS readable and WAS valid JSON, so an operator
    // told `unparseable` goes looking for a torn write and finds well-formed content. Handled the
    // same way, reported as the different thing it is - the split this class already makes between
    // absent, unreadable and unparseable, one shape further along.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.degradedReason = 'malformed';
      return;
    }
    const obj = parsed as Record<string, unknown>;
    for (const [cellId, v] of Object.entries(obj)) {
      // NO `__proto__` SKIP HERE, deliberately, and this is the reverse of what it looks like.
      // Every consumer of a cellId on this path is prototype-safe already: `hwm` keys a Map,
      // `commitments` is a Map, `cellIds` is a Set, and `flushMarks` writes onto a NULL-PROTOTYPE
      // object. `JSON.parse` creates `__proto__` with CreateDataProperty, so it arrives here as an
      // own property - data - and reaches none of those as a setter.
      //
      // Skipping it therefore protected nothing and cost the mark: the write side stored such a key
      // faithfully and the read side dropped it, so a cell named `__proto__` reset to seq zero on
      // every restart -- the silent loss the skip claimed to prevent, caused by the skip. `cellId`
      // is caller-supplied through `RememberOpts`, so a client that names one is not exotic.
      //
      // The null prototype in `flushMarks` is what makes this safe, and it is the ONLY thing that
      // does. If that object ever becomes a plain `{}`, this skip has to come back on both sides.
      // Two accepted shapes. A bare decimal string is the LEGACY form, written before commitments
      // were pinned; it loads with no commitment, so the first envelope observed at that seq pins
      // one. Refusing to load it would regress every existing agent's whole sequence state to zero
      // -- a far worse outcome than an unpinned first read, which is the state a cold start is in
      // anyway. `{seq, commitmentHash}` is the current form.
      const seq = SeqState.parseMark(v);
      if (seq === null) continue;
      if (this.hwm.admit(this.agentIdHashHex, cellId, seq)) this.cellIds.add(cellId);
      // A commitment found in the file is READ PAST, deliberately, and this is the whole of the
      // decision recorded at the top of `persist`. A pinned commitment is only sound while one
      // writer owns the mark. Two sessions of the same identity - two Claude Code windows, a
      // laptop and a desktop - can both hold a cell at seq N, both write N+1, and both seal
      // DIFFERENT content there, because a write whose response was lost leaves the mark
      // unadvanced and the next write reuses the seq. Restoring one of those pins from disk would
      // make the other session's honest envelope permanently unreadable. Pins are therefore
      // established only from envelopes THIS process observed, and they expire with it.
    }
  }

  /**
   * Depth-tracked so a nested `withBatch` does not flush the outer one early, and a flag for whether
   * anything asked to persist while it was set.
   */
  private batching = false;
  private pendingFlush = false;
  /** Why the marks file the operator named could not be written the last time it was tried (0.18.0); undefined once it is. */
  unsaved: string | undefined;

  /**
   * Run `fn` with persistence COALESCED: at most one file write, at the end, however many marks
   * advance inside.
   *
   * `flushMarks` rewrites the WHOLE file - read, parse, merge, stringify, write, rename - and
   * `observe` called it once per ADVANCING mark. A cold recall observes every cell, so a recall of
   * n cells performed n whole-file rewrites of a file that is itself O(n): quadratic, on the first
   * operation this package recommends anyone run. The bound is the claim, and it is read off the
   * code rather than measured: no timing is quoted here, because a timing describes one fixture on
   * one filesystem and rots where the shape does not.
   *
   * Scoped and synchronous rather than debounced. A microtask or timer would move the flush outside
   * the call, where a throw on an operator-named path is an UNCAUGHT exception instead of an error
   * out of the method that caused it - trading a slow write for a dead process. Everything here
   * still happens inside the caller's frame, so the explicit-path policy in `persist` is unchanged.
   *
   * Wrapped around `openRecallRows`, the one place that opens many rows in a loop; every other
   * caller advances a single mark and already costs a single write. Forgetting to wrap a future loop
   * costs the OLD behaviour - slower, never wrong - which is the failure direction to choose when a
   * guard has to be applied by its caller rather than called.
   *
   * SYNCHRONOUS BODIES ONLY, and unenforced because the failure is benign in the same direction. An
   * `async` body returns a promise, the batch closes before the awaited work runs, and the marks
   * that work observes persist one at a time - the pre-batch cost, with nothing lost. Stated so the
   * next author does not read this as `await`-aware and build something on that, not guarded,
   * because a throw would turn a slow path into a broken one.
   */
  withBatch<T>(fn: () => T): T {
    const outer = this.batching;
    this.batching = true;
    let out: T;
    try {
      out = fn();
    } catch (e) {
      // NOT FLUSHED HERE, and the marks are not lost by that. `pendingFlush` stays set, and
      // `flushMarks` writes every cellId this process holds rather than only the newly-advanced one,
      // so the next persisting operation writes them along with its own.
      //
      // The alternative was a best-effort flush in this catch, which is where it started. Two things
      // ruled it out and only one is about style. A marks-file error raised from here would REPLACE
      // the error being reported - a `502 malformed_response` arriving as `EACCES` - so it would have
      // to be swallowed; and a swallowed call plus a marked-rethrow call makes `flushPending` a
      // method the render-fence sweep cannot classify, since that sweep decides per METHOD whether a
      // persist-reaching call is wrapped or swallowed. Bending the instrument to fit this shape would
      // have bought a flush on a path where the endpoint controls whether we ever saw the envelope
      // in the first place - so the marks it would preserve are ones a hostile endpoint could simply
      // have withheld. Worth less than the guard.
      this.batching = outer;
      throw e;
    }
    this.batching = outer;
    // The body SUCCEEDED, so a persist failure is this call's only failure and propagates exactly as
    // it would have from the unbatched write it replaced.
    //
    // MARKED, and this is the half of the batch that is easy to get wrong. Deferring the write moved
    // it OUT of the `markPathBearing` wrappers that sit at the two `observe` call sites, so an
    // operator-named seq path failing during a recall would have reached `failText` unmarked and had
    // the directory Node named cut to fit the narrow budget - the exact defect the `remember` arm has
    // a test for. The render-fence sweep found it; no behavioural test here would have.
    if (!outer) {
      try {
        this.flushPending();
      } catch (e) {
        throw markPathBearing(e);
      }
    }
    return out;
  }

  private flushPending(): void {
    if (!this.pendingFlush) return;
    this.pendingFlush = false;
    this.persist();
  }

  /** Monotonic within the process, so two writes in one millisecond cannot claim one tmp name. */
  private static tmpCounter = 0;

  /**
   * Marks a failure that came from READING the file we were about to merge, not from writing it.
   *
   * `persist` labels the degradation from where its catch sits, and that catch sits on the write. So
   * a file whose own mode is 000, in a perfectly writable directory, reported `unwritable(EACCES)` -
   * measured - and sent the operator to check the wrong thing. Naming the failure from the catch
   * site rather than from the failure is the same defect this release is named for, one level down.
   */
  private static readonly READ_FAILED = Symbol('saihm.seqReadFailed');

  /**
   * SEQ ONLY, never the commitment. See the note in `load`: a persisted commitment is sound only
   * while a single writer owns the mark, and two sessions of one identity legitimately collide at a
   * seq. The high-water mark carries no such hazard - it moves in one direction, so a mark seen
   * anywhere is a floor everywhere and is safe to carry across every venue an identity is used from.
   * That asymmetry is the entire reason only half of this state reaches disk.
   */
  private persist(): void {
    if (this.path === undefined) return;
    // Inside a batch this is a NOTE, not a write. See `withBatch`.
    if (this.batching) {
      this.pendingFlush = true;
      return;
    }
    try {
      this.flushMarks(this.path);
      this.unsaved = undefined;
    } catch (e) {
      // AN EXPLICIT PATH STILL THROWS. The operator named this file; that it cannot be written is a
      // fact about their configuration and it is theirs to see, carried up through `markPathBearing`
      // so the directory Node named survives the message budget whole.
      if (this.pathIsExplicit) {
        this.unsaved = nodeErrorCode(e);
        throw e;
      }
      // A DEFAULTED path never propagates. `observe` runs from `remember` AFTER the endpoint has
      // accepted the write, so throwing would report a stored cell as a failed one - the outcome
      // `RecallCache.upsert` refuses in as many words. Marks stay correct in memory; only their
      // survival across a restart is lost, and a cold client re-seeds from the live envelope anyway.
      // Given up on for the rest of the run rather than retried: a directory unwritable now is
      // unwritable a millisecond later, and a failing syscall per write costs more than the
      // guarantee is worth. A file that Windows does not let go for a moment is no such case:
      // `replaceFile` has tried it again by then. A restart re-attempts.
      this.path = undefined;
      // WHAT failed, not where it was caught. A read failure and a write failure send an operator to
      // different files with different fixes, and only one of them is the directory.
      let how = 'unwritable';
      try {
        if (typeof e === 'object' && e !== null && SeqState.READ_FAILED in e) how = 'unreadable';
      } catch {
        /* same proxy reasoning as the tag site; fall back to the write label */
      }
      this.degradedReason = `${how}(${(e as NodeJS.ErrnoException)?.code ?? 'unknown'})`;
    }
  }

  /**
   * Named `flushMarks`, not `write`: the render sweep recognises render surfaces by `.write(` on a
   * stream, and `this.write(...)` landed in its list of writes reaching a stream it cannot identify.
   * That sweep is right to report it, and the cheaper answer is a name rather than an exception
   * carved into a check that exists to catch exactly the thing an exception would hide.
   */
  private flushMarks(path: string): void {
    // NULL PROTOTYPE. `obj[cellId] = …` on a `{}` sends a cellId of `__proto__` to an inherited
    // setter: no own property is created, `JSON.stringify` omits it, and that cell's mark vanishes
    // with no error anywhere. `cellId` is caller-supplied through `RememberOpts` and the schema
    // admitting it is a bare string.
    const obj: Record<string, { seq: string }> = Object.create(null) as Record<string, { seq: string }>;
    // MERGE, do not overwrite. This is a whole-file rewrite with no lock, and one identity can sit
    // behind several processes - two editor windows, a terminal beside them. Each holds only the
    // cells IT has touched, so a plain write drops every mark the other owns and hands back the
    // sequence space this file exists to defend. The per-cell MAXIMUM keeps both views, and a
    // maximum is the correct merge because the mark is monotonic by construction.
    //
    // Read-then-rename is still not atomic: a write landing between them is lost (on Windows the
    // rename may come half a second later: see `replaceFile`). That is a lost
    // mark, not a corrupt one - the next touch of that cell re-seeds from the live envelope over the
    // AEAD-authenticated path - so the worst case degrades to the state a cold client already
    // occupies. That is the strongest claim available without a lock file, and it is stated rather
    // than dressed up as atomicity.
    //
    // THE READ AND THE PARSE ARE SEPARATE FAILURES and were one. `absent or unreadable - either way
    // this process's own view is the whole of what we know` was false for the second half: absent
    // means there is nothing to merge, UNREADABLE means marks may be sitting there perfectly intact
    // and we cannot see them. Swallowing both wrote this session's cells over a file we never read.
    // MEASURED before this guard: a mode-000 file holding `{old_a:7, old_b:9}` in a WRITABLE
    // directory came back as `{fresh_cell:1}` - two anti-rollback marks destroyed, silently, while
    // `degraded` dutifully reported `unreadable(EACCES)`. Reporting a read failure and then
    // performing the write is a guard reporting its own damage. That is B4's compaction arriving
    // through the one branch the merge does not cover.
    let onDisk: Record<string, unknown> = {};
    let diskRaw: string | undefined;
    try {
      diskRaw = whenLetGo(() => readFileSync(path, 'utf-8'));
    } catch (e) {
      // THE BENIGN SET IS "THERE ARE NO MARKS OF OURS HERE TO LOSE", not "the read succeeded".
      // ENOENT - nothing at this path. EISDIR - a directory, which is not a marks file. ENOTDIR - a
      // component is not a directory, so our file cannot exist. None of the three can be hiding
      // marks, so writing over them destroys nothing, which is the entire property this guard
      // defends. EACCES, EPERM and EIO are the opposite case: the file may be sitting there intact
      // and unreadable, and those FAIL CLOSED.
      //
      // BOTH EXCEPTIONS ARE THERE BECAUSE OMITTING THEM BROKE SOMETHING MEASURABLE, and each is
      // pinned by a sibling test rather than by argument.
      //
      // EISDIR: the test proving a failed rename leaves no tmp behind arranges its failure by making
      // the path a DIRECTORY. Without this, the read refused first, no tmp was ever created, and the
      // rename guard was never exercised. Its own positive control caught it - "nothing was created
      // in this directory, so the empty strays below prove nothing" - which is what a control is for.
      // A guard that makes an existing test vacuous has narrowed the code under test, not hardened it.
      //
      // ENOTDIR: this read sits AHEAD of the `mkdirSync` below, so without this exception an
      // unmakeable directory was reported as `ENOTDIR ... open '<dir>/seq.json'` - an `open` naming
      // the FILE - where the operator needs `mkdir` naming the DIRECTORY they have to go and fix.
      // Letting it fall through is what keeps that diagnosis with the syscall that owns it. Pinned
      // by the test that asserts Node names the directory; drop `ENOTDIR` here and that test fails.
      // Reordering the two calls also fixes it, and was tried - but no test can tell the orderings
      // apart once this exception exists, so the exception is the guard and the order is not.
      //
      // Failing closed here means THROWING, handed to `persist`, whose policy already splits an
      // operator-named path (throw - their configuration, their problem to see) from a defaulted one
      // (degrade to memory, never break an accepted write). Deciding it here would duplicate that
      // split, which is the defect `share` was fixed for one commit earlier.
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'EISDIR' && code !== 'ENOTDIR') {
        // Guarded like `markPathBearing`, and for its stated reason: a fence on the failure path
        // that can itself throw is not a fence. Nothing reaching here today is a proxy - these are
        // Node fs errors - but the tag is best-effort and the original error is rethrown either way.
        try {
          if (typeof e === 'object' && e !== null)
            Object.defineProperty(e, SeqState.READ_FAILED, { value: true, enumerable: false });
        } catch {
          /* frozen, sealed, or a hostile trap - the throw below is what matters */
        }
        throw e;
      }
    }
    if (diskRaw !== undefined) {
      try {
        const parsed: unknown = JSON.parse(diskRaw);
        // Same shape check as `load`, for the same reason and a different reach: here
        // `Object.entries(null)` throws out of `flushMarks` into `persist`, which on an explicit
        // path rethrows -- so a file holding `null` would fail every `remember` instead of failing
        // one constructor. Not merged and not preserved: a non-object holds no marks, so rewriting
        // it loses nothing that could ever have been read back.
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
          onDisk = parsed as Record<string, unknown>;
      } catch {
        // Present but UNPARSEABLE is genuinely different from unreadable: there are no marks to
        // preserve, so rewriting loses nothing that could ever have been read back. Not merged, not
        // thrown - and distinguished from the read failure above rather than sharing its catch.
      }
    }
    // Read without naming properties, deliberately: this is the shape written by a DIFFERENT
    // process, possibly an older build, so the readable shapes are exactly the two `load` accepts and
    // nothing here may assume a field exists. Nothing read here reaches a renderer - every value is
    // either discarded by the digit test below or becomes a decimal seq string this file wrote.
    for (const [cellId, v] of Object.entries(onDisk)) {
      // No prototype skip - see `load`. `onDisk` came from `JSON.parse` (own properties) and `obj`
      // below has a null prototype, so these keys are data at both ends of this merge.
      const seq = SeqState.parseMark(v);
      // Written back in canonical decimal rather than echoed. Every accepted form already IS
      // canonical (the regex refuses leading zeros), so this normalises nothing today and cannot
      // widen what is written if the accepted set ever grows.
      if (seq !== null) obj[cellId] = { seq: seq.toString(10) };
    }
    for (const cellId of this.cellIds) {
      const c = this.hwm.current(this.agentIdHashHex, cellId);
      if (c === undefined) continue;
      const prior = obj[cellId];
      if (prior === undefined || BigInt(prior.seq) < c) obj[cellId] = { seq: c.toString(10) };
    }
    // The counter is load-bearing, not decoration. `wx` REFUSES an existing path, and pid+ms alone
    // repeats whenever two marks advance inside one millisecond - which `recall` does routinely,
    // observing a row per cell. That collision used to throw out of `remember`; it would now trip
    // the degradation above and quietly stop persisting for the rest of the run, so the failure
    // would have MOVED rather than gone.
    // `mode` applies ONLY when the directory is CREATED - an existing one keeps its own permissions,
    // so this hardens the path we make and never re-permissions a shared one. Pinned rather than
    // left to the umask: under a umask of 0 the default is 0777.
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp.${process.pid}.${Date.now()}.${SeqState.tmpCounter++}`;
    writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600, flag: 'wx' });
    try {
      replaceFile(tmp, path); // atomic; inherits the tmp file's 0600 mode
    } catch (e) {
      // The tmp already holds the full contents. Nothing in this package sweeps stale tmp files, and
      // no later purge reaches one: `forget()` and a delta recall both rewrite `<path>`, which the tmp
      // is not. So a failed rename used to leave this agent’s whole sequence state sitting beside the file
      // the operator was told to check, permanently. Unlinked here because `wx` above proves THIS
      // process created it — an exact name, never a glob, so another process's in-flight tmp is never
      // touched. A kill between the write and the rename still leaves one; that is inherent to
      // tmp-then-rename and is not what this closes.
      try {
        unlinkSync(tmp);
      } catch {
        /* never created, or already gone */
      }
      throw e;
    }
  }

  current(cellId: string): bigint | undefined {
    return this.hwm.current(this.agentIdHashHex, cellId);
  }

  /** Has THIS process observed the endpoint's seq for `cellId`? See {@link observedLive}. */
  observedLiveThisRun(cellId: string): boolean {
    return this.observedLive.has(cellId);
  }

  /** The commitment pinned AT the current high-water seq, if one has been observed. */
  currentCommitment(cellId: string): string | undefined {
    return this.commitments.get(cellId);
  }

  /** Seed / advance the high-water mark to a server-observed value (monotonic; persists on change).
   *  `commitmentHash` belongs to the envelope carrying `seq` and is pinned with it. It is recorded
   *  only when the mark actually ADVANCES, so a re-read at the current seq can never overwrite the
   *  pin with a second, equivocating envelope's hash -- which would hand the endpoint the very
   *  substitution this pin exists to detect. */
  observe(cellId: string, seq: bigint, commitmentHash?: string): void {
    // Recorded whether or not the mark ADVANCES, and the two reasons are different. `admit` refuses
    // `seq === held` as well as `seq < held` (`acceptSeq` accepts strictly greater), so "did the mark
    // advance" is the wrong question here: a re-read AT the seq we hold is a real observation of the
    // endpoint's position, which is the whole question the discovery gate asks.
    //
    // BELOW the mark is the case that would NOT be, and it cannot arrive. A response under the floor
    // is what a REPLAYED older envelope looks like, and AEAD cannot tell the difference -- it proves
    // the envelope is genuinely ours at that seq, never that it is the CURRENT one. Recording one
    // would satisfy the gate, the next write would skip the live read and go out at `mark + 1`, and
    // against an endpoint further along that is a second envelope at a seq already committed.
    //
    // THE COUPLING THAT MAKES THIS UNCONDITIONAL RECORD SOUND, named because it lives in another
    // method and a future edit could break it silently: neither call site records a cell first at a
    // number below the mark. `openRow` throws `stale_cell` on `env.seq < knownSeq` BEFORE it reaches
    // here, and `remember` observes only after the endpoint accepted a write at the number after the
    // mark its edit was checked against; a newer version read while that answer was on its way has
    // recorded the cell already, and `admit` ignores the lower number. Weaken the read-path rollback
    // guard and this line stops being safe -- the test
    // named for a replayed envelope below the mark is the one that says so. A third source, a cell a
    // recall answers from the copy, is marked only at the number the copy's own authenticated version
    // carries and the listing states (or leaves unstated, for that very version), and never when a mark above it is
    // held (`atListedVersion`, `overtaken`).
    this.observedLive.add(cellId);
    if (this.hwm.admit(this.agentIdHashHex, cellId, seq)) {
      this.cellIds.add(cellId);
      if (commitmentHash !== undefined) this.commitments.set(cellId, commitmentHash);
      else this.commitments.delete(cellId);
      this.persist();
    }
  }

  /** The cells a mark is held for here: every one this device has read or saved, from this process or its marks file. */
  marked(): ReadonlySet<string> {
    return this.cellIds;
  }
}

/**
 * The memories this process knows to be erased, so that an edit of one is refused here, before anything is asked of the
 * endpoint. The endpoint keeps an erased memory's sequence number but stores a write past it, so an edit from a device
 * that had read the last version would save the memory again, without anyone being asked. A memory is known erased
 * when this process erased it, when this device's erasure feed names it in a line written since this process started
 * (a forget in another session here, or one made elsewhere and reported to it), or when an answer showed it
 * gone: a read by id, a share's read, an edit's own read or the read after a refused edit answering "no such cell", or
 * a recall's complete version listing leaving it out. A recall without the listing says nothing: it leaves out a
 * memory whose stored copy could not be read, as if it were gone.
 *
 * A record ends only when an answer shows the memory live and opens it, to a request sent after the record was made: a
 * read by id, a share's read, an edit's own read, an accepted write or a recall. Then the edit is checked against the
 * version seen, as any other. An answer to a request sent before the record was made shows a state that may predate
 * the erasure, so it ends nothing: what is in doubt is treated as erased, and the next read settles it. Records live in
 * this process only; a later session learns again from the feed, or from its edit's own read.
 */
class GoneRecords {
  /** Ordinal of the last request sent or record made in this process. */
  private turn = 0;
  /** cellId -> the turn at which it was last known gone. */
  private readonly at = new Map<string, number>();
  /** The feed's map as last read, and the newest line noted for each id it names. */
  private feedRead: ReadonlyMap<string, string> | undefined;
  private readonly feedLines = new Map<string, string>();

  /**
   * The feed's baseline is taken here, when the process starts, not at its first request: a memory this process saves
   * as new is seen with no request that would read the feed, and an erasure of it in another session before the
   * process's first such request would otherwise be taken for one from before the process (R17).
   */
  constructor(private readonly erasureFeed?: () => ReadonlyMap<string, string>) {
    this.noteFeed();
  }

  /** Taken just before a request whose answer may show a memory live. An erasure on the feed by then is noted first. */
  sent(): number {
    this.noteFeed();
    return ++this.turn;
  }

  /** A memory known gone from now on. */
  found(cellId: string): void {
    this.at.set(cellId, ++this.turn);
  }

  /** An answer to the request sent at `turn` opened a live version: a record made before that request ends. */
  live(cellId: string, turn: number): void {
    const t = this.at.get(cellId);
    if (t !== undefined && t < turn) this.at.delete(cellId);
  }

  /** The memories that have become known gone since `turn`, and that no later request showed live (0.18.0). */
  foundSince(turn: number): ReadonlySet<string> {
    this.noteFeed();
    const out = new Set<string>();
    for (const [id, t] of this.at) if (t > turn) out.add(id);
    return out;
  }

  /** Whether the memory is known gone here now. */
  has(cellId: string): boolean {
    this.noteFeed();
    return this.at.has(cellId);
  }

  /**
   * Each id the feed names in a line not noted before is known gone from now on. The lines already there when this
   * process starts are only noted: they record erasures from before it, and since then this device may
   * have read the memory saved again elsewhere, and edited it, in a session that has ended. An edit's own read, made
   * before every edit of a memory this process has not seen, tells those apart.
   */
  private noteFeed(): void {
    const named = this.erasureFeed?.();
    if (named === undefined || named === this.feedRead) return;
    const first = this.feedRead === undefined;
    for (const [id, line] of named) {
      if (this.feedLines.get(id) !== line) {
        this.feedLines.set(id, line);
        if (!first) this.found(id);
      }
    }
    this.feedRead = named;
  }
}

// ── recall copy (the recall delta cache; active when a recallCachePath is configured) ───────────────────────────────
// Persists this agent's OPENED cells keyed by cellId so a session start can ask the endpoint for only new or changed
// cells (delta) instead of a full recall-all fan-out. The MCP server turns it on by default for an identity booted from
// a key file (see `bootFromEnv`); a directly constructed client keeps none unless asked. A corrupt/absent file is treated
// as a cold start — the next recall repopulates it from a full or delta response.
//
// ENCRYPTED AT REST (0.16.0). Each entry's text is sealed under a key derived from this identity's key and bound to the
// entry's cellId, version and commitment, so the file gives none of it to a reader without the key, and an entry moved
// to another cellId or version does not open. Opened entries are held in this process's memory only. The file is still
// written mode 600 in a mode-700 folder, like the seq store. An entry that does not open is left out, as a corrupt file
// is: the next recall fetches it again.
//
// OLDER VERSIONS kept the copy unencrypted, in two places. Under the default name `recall.<first 16 of the agent ID>.json`,
// which this version no longer uses: that file and the temporary files its saves left are removed at EVERY start,
// whatever the copy setting (`removeLegacyRecallCopy`), once this copy has taken in what the file holds (0.18.0). And at an
// explicit SAIHM_RECALL_CACHE_PATH, which every version uses: an old-format file there is read again and re-sealed under
// the file's lock when it is loaded (`load`). An older client still running on the same key writes its unencrypted copy
// again at its next save, and the next start or save of this version removes or re-seals it; a copy written by this
// version is one an older client cannot open, so that client starts with a full recall.
//
// SELF-WRITE COHERENCE: a search asks only for what the copy lacks, so a client's own in-place UPDATE (remember with an
// existing cellId) or fresh create is put into the copy directly, and a forget takes the memory out of it (upsert /
// remove), keeping a client coherent with its OWN writes.
//
// OTHER WRITERS' VERSIONS: an update made by another computer, or by another session here since this
// one last took the file in, keeps the cell's id. So a search answers from the copy only the cells it holds
// at the version the endpoint's complete version listing states, commitment and sequence number
// (`atListedVersion`), and asks for every other one by its id. A version written after the listing was
// read is fetched by the next search. Without a listing the recall is a full one; a listing that
// cannot be used fails the recall.
const RECALL_CACHE_LOCK_WAIT_MS = 5_000;
/** The share map file is rewritten at least this often while the feed runs, so its `asOf` stays near the truth. */
const SHARE_STATES_WRITE_MS = 60_000;
/** The recall copy's seal (0.16.0): what its key is derived for, and what every entry's associated data starts with. */
const RECALL_COPY_DOMAIN = 'SAIHM recall copy v1';
/** The recall copy's key length in bytes. */
const RECALL_COPY_KEY_BYTES = 32;
/** The number a service sends to be signed at sign-in or checkout: exactly 32 bytes, in hex. Throws on anything else. */
function signInNumber(hex: string): Uint8Array {
  const bytes = fromHex(hex);
  if (bytes.length !== 32) throw new TypeError('a sign-in number is 32 bytes');
  return bytes;
}

/** A copy entry's nonce length in bytes: drawn at random for each entry sealed. */
const RECALL_COPY_IV_BYTES = 12;

/** True unless the process is known to be gone (EPERM means it exists under another user). */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What seals and opens one identity's recall copy: a key derived from its key, used for nothing else, and its agent ID. */
interface RecallCopyKey {
  readonly key: Uint8Array;
  readonly agentIdHash: Uint8Array;
}

/** The recall copy's key for this identity (0.16.0), derived from the identity's key under the copy's own domain. */
function recallCopyKey(kek: Uint8Array, agentIdHash: Uint8Array): RecallCopyKey {
  return {
    key: new Uint8Array(hkdfSync('sha256', kek, agentIdHash, utf8(RECALL_COPY_DOMAIN), RECALL_COPY_KEY_BYTES)),
    agentIdHash,
  };
}

/** What a copy entry's seal binds besides its text: the identity, the cell's id, version and commitment, and the erasure it postdates. */
const copyEntryAad = (k: RecallCopyKey, cellId: string, seq: string, commitmentHash: string, afterErasure: string): Uint8Array =>
  concatLP(utf8(RECALL_COPY_DOMAIN), k.agentIdHash, utf8(cellId), utf8(seq), utf8(commitmentHash), utf8(afterErasure));

/** One cell's text, sealed for the copy: its nonce and the sealed bytes, as base64url. */
function sealCopyEntry(k: RecallCopyKey, c: RecalledCell, afterErasure: string): string {
  const iv = randomBytes(RECALL_COPY_IV_BYTES);
  const sealed = gcmSeal(k.key, iv, copyEntryAad(k, c.cellId, c.seq, c.commitmentHash, afterErasure), utf8(c.plaintext));
  return Buffer.from(concat(iv, sealed)).toString('base64url');
}

/** One copy entry's text, or null when it does not open under this identity's copy key at this id and version. */
function openCopyEntry(k: RecallCopyKey, cellId: string, seq: string, commitmentHash: string, afterErasure: string, sealed: string): string | null {
  const raw = Buffer.from(sealed, 'base64url');
  if (raw.length < RECALL_COPY_IV_BYTES || raw.toString('base64url') !== sealed) return null;
  const text = gcmOpen(k.key, raw.subarray(0, RECALL_COPY_IV_BYTES), copyEntryAad(k, cellId, seq, commitmentHash, afterErasure), raw.subarray(RECALL_COPY_IV_BYTES));
  return text === null ? null : fromUtf8(text);
}

/**
 * `c` for a copy kept in memory alone (0.17.0), where no copy file is configured: its text sealed as a file's entry is, and
 * opened each time it is read. So a process that lives for hours holds the texts it has read no more openly than a
 * device's copy does.
 */
function sealedInMemory(k: RecallCopyKey, c: RecalledCell, sealed: string): RecalledCell {
  const { cellId, seq, commitmentHash, savedAt } = c;
  return {
    cellId,
    seq,
    commitmentHash,
    ...(savedAt === undefined ? {} : { savedAt }),
    get plaintext(): string {
      return openCopyEntry(k, cellId, seq, commitmentHash, '', sealed)!;
    },
  };
}

/**
 * How long a session waits for the next step of another one on this device that is loading what both lack, and how often it
 * looks. A little longer than a step takes that is asked for a second time: given up sooner, the same memories are read,
 * and counted, twice.
 */
const LOAD_WAIT_MS = 2 * REQUEST_TIMEOUT_MS + 5_000;
const LOAD_POLL_MS = 100;
/** How often the session that loads touches its lease while it waits for a step: well within the time after which it is taken over. */
const LOAD_BEAT_MS = 10_000;
/** How often in a row a step may fail, or bring nothing, before a load ends, and the pause before the next try. */
const STEP_TRIES = 3;
const STEP_PAUSE_MS = 1_000;
/** The bytes of ids one step names at the most, far under the 1 MiB a request may hold. */
const STEP_IDS_BYTES = 262_144;
/** Every memory takes more bytes of an answer than this: so many ids fill a step. */
const LEAST_ROW_BYTES = 8_192;
/** How often a search begins at the most: again only where a memory left while it was on its way (see `recallAnswer`). */
const SEARCH_ROUNDS = 3;
/** A load that took longer than this, or several steps, asks for the listing once more at its end (see `lastLook`). */
const LOOK_AGAIN_MS = 5_000;

/** Takes the size of a call's answer. */
interface AnswerSize {
  bytes?: number;
}

/** What a search keeps of the pointers to memories shared with this identity (see {@link RecallWithShared}). */
type Pointers = Pick<RecallWithShared, 'announcements' | 'announcementsTruncated' | 'announcementsSkipped' | 'announcementsOrder' | 'announcementsTotal'>;
/** A load of this identity's memories (see `SaihmProClient.runLoad`). */
class MemoryLoad extends Load<{ readonly v: ListedVersion; readonly since: number; readonly heard: number }> {
  /** The listing the last search that joined it found something missing by. */
  listed: ReadonlyMap<string, ListedVersion> = new Map();
  /** The pointers its last answer carried, from an endpoint that knows no steps. */
  beside: Pointers | undefined;
  /** The listing at its end, and when it was asked for (performance.now()): it says nothing to a search whose own is later. */
  last: { readonly versions: ReadonlyMap<string, ListedVersion>; readonly askedAt: number } | undefined;
}
/**
 * A step's answer as a load takes it. With `beside` it came from an endpoint that knows no steps, and may hold more than was
 * asked for; `live` names every memory there is, in the order they were first saved.
 */
type TakenStep = StepAnswer & { readonly beside?: Pointers; readonly live?: ReadonlySet<string> };
/** A complete version listing (see `SaihmProClient.checkedVersions`), and what it says of reading in steps. */
interface Listed {
  readonly kind: 'complete';
  readonly versions: Map<string, ListedVersion>;
  readonly asOf?: string;
  readonly steps?: StepsOffer;
  /** The highest number a page names of memories that only a newer version reads (0.18.0). */
  readonly needNewer?: number;
  /** Whether two listings were asked for, the second because the first left out a memory held here. */
  readonly twice: boolean;
  /** The copy's count when it was complete: what was asked for after that is the later word on a memory. */
  readonly heard: number;
}

/** Whether a recall's row is about a memory another agent shared: it says so, and is no memory found, with its envelope. */
const isPointer = (row: unknown): boolean => {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return false;
  const { shared, found, wire } = row as { shared?: unknown; found?: unknown; wire?: unknown };
  return shared === true && !(found && wire);
};

/**
 * A listing in the order the memories were first saved, where it states each one's place (0.18.0), else as it is, by id. A
 * load reads in this order, as a recall of everything always answered, so that the last one saved is the last to come here
 * and the first on the list of first lines.
 */
function inPlace(versions: Map<string, ListedVersion>): Map<string, ListedVersion> {
  const cells: ListedVersion[] = [];
  for (const [, c] of versions) cells.push(c);
  if (cells.some((c) => c.n === undefined)) return versions;
  return new Map(cells.sort((a, b) => a.n! - b.n!).map((c) => [c.cellId, c]));
}

/** What an endpoint without the version listing answers it with: every memory, read, and the copy's count from before it was asked. */
interface AllRead {
  readonly kind: 'recall-all';
  readonly rows: unknown[];
  readonly since: number;
}

/** An answer to a step that this client cannot take for one. */
const malformedStep = (what: string): SaihmEndpointError =>
  new SaihmEndpointError(502, 'malformed_response', `endpoint returned a malformed step of a recall (${what})`);

/**
 * Whether a step that failed so may be asked for again: a time limit, a connection that failed, an answer larger than this
 * client takes, or a service that was not there for a moment. `free`: asking again under the same number costs nothing. Where
 * it is counted once more, only what a smaller step can cure.
 */
function mayAskAgain(e: unknown, free: boolean): boolean {
  if (!(e instanceof SaihmEndpointError)) return false;
  if (e.status === 408 || e.code === 'response_too_large') return true;
  return free && (e.code === 'network' || (e.status >= 502 && e.status <= 504 && (e.code === undefined || e.code === 'bad_gateway' || e.code === 'upstream_unavailable')));
}

/** The most characters of sealed text a copy kept in memory alone holds (0.17.0), about 48 MB of memories. */
const SESSION_COPY_MAX_CHARS = 67_108_864;

/** The number of the version a cell is; below every number where an old file gives none that can be read. */
const numberOf = (c: RecalledCell): bigint => seqFromDecimal(c.seq) ?? -1n;

/** The number a listing states for a version, or above every number when it states none: nothing held is later than that. */
const numberListed = (v: ListedVersion): bigint => seqFromDecimal(v.seq) ?? MAX_SEQ;

/**
 * Whether a file is there and this account may not read it: one that a run under another account left. No later look
 * changes that, so it is taken for no copy, and the next save replaces it (0.18.0). Not on Windows, where the same code
 * can mean that another program holds the file for a moment.
 */
const notOurs = (e: unknown): boolean =>
  process.platform !== 'win32' && ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '');

/**
 * Which copy is at `path` now: every save puts a new file there. By identity, size and time, and by how it ends, which is
 * with the seal of the version that came last: an inode is used again and a clock is coarse. Undefined when there is none;
 * one that is there and cannot be read just now throws. One this account may not read has no end to go by (0.18.0).
 */
function stampOf(path: string): string | undefined {
  try {
    const stampReader = openSync(path, 'r');
    try {
      const st = fstatSync(stampReader, { bigint: true });
      const end = Buffer.alloc(128);
      const n = readSync(stampReader, end, 0, end.length, Math.max(0, Number(st.size) - end.length));
      return `${st.ino}:${st.size}:${st.mtimeNs}:${end.toString('latin1', 0, n)}`;
    } finally {
      closeSync(stampReader);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    if (!notOurs(e)) throw e;
    const st = statSync(path, { bigint: true });
    return `${st.ino}:${st.size}:${st.mtimeNs}`;
  }
}

/** One entry of the copy file as this version writes it (0.16.0). */
interface RecallCopyEntry {
  seq: string;
  commitmentHash: string;
  sealed: string;
  afterErasure?: string;
  /** When the version was saved ({@link RecalledCell.savedAt}), from 0.18.0. An older version leaves it out of what it writes. */
  savedAt?: string;
}

/**
 * A version of a cell the copy knows to be newer than an erasure of its id (0.16.0): the digest of the erasure line it
 * postdates, and the version, by sequence number and commitment. Only a version the endpoint served or listed AFTER that
 * line was in the feed gets one: the line is written once the endpoint has erased the cell, and the endpoint serves only
 * a current version, so what it serves for that id afterwards was written after the erasure (see `RecallCache.merge`).
 */
interface PostErasureVersion {
  readonly digest: string;
  readonly seq: string;
  readonly commitmentHash: string;
}

/**
 * Run `fn` holding `<path>.lock`, the cross-process lock every save of the copy at `path` takes (see
 * `RecallCache.withWriteLock`, which adds re-entrancy within one process). A lock whose holder process is gone, or that
 * has not been touched for 30 seconds, is taken over; a live holder past `waitMs` makes the call throw. The wait
 * holds up this whole process. Also taken, 0.16.0, around the removal of an older version's copy, whose saves take the
 * same lock.
 */
function withCopyFileLock<T>(path: string, fn: () => T, waitMs = RECALL_CACHE_LOCK_WAIT_MS): T {
  // Pinned like the directory the cache itself creates (see persistLocked).
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return withFileLock(`${path}.lock`, waitMs, fn, 'the recall cache');
}

/** The names of the temporary files saves of the copy at `path` left beside it (`<name>.tmp.<pid>.<ms>`). */
function copyTempNames(path: string): string[] {
  const prefix = `${basename(path)}.tmp.`;
  try {
    return readdirSync(dirname(path)).filter((n) => n.startsWith(prefix));
  } catch {
    return [];
  }
}

/**
 * Remove the temporary files a save of the copy at `path` left behind, with that file's lock HELD, so no save of it is
 * between its write and its rename (0.16.0). Every save writes its temporary file and renames it under the lock, so one
 * found here was left by a save that was killed or whose lock was taken over, and holds the copy as it was then: an
 * older version's holds it unencrypted, and nothing else removes it, since every later save writes `path`, not it.
 * Bounded like `sweepStaleIdentityTemps`: the exact prefix on listed names, regular files of this user only (lstat:
 * a link is never followed), each unlinked by its exact name; and the lock's own rule for an abandoned holder: its
 * process is gone, or the file is older than LOCK_STALE_MS. Returns how many were left in place.
 */
function sweepCopyTemps(path: string): number {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  let left = 0;
  for (const name of copyTempNames(path)) {
    const full = pathJoin(dirname(path), name);
    try {
      const st = lstatSync(full);
      if (!st.isFile() || (uid !== null && st.uid !== uid)) {
        left++;
        continue;
      }
      const pid = Number(name.slice(basename(path).length + '.tmp.'.length).split('.')[0]);
      const holderAlive = Number.isInteger(pid) && pid > 0 && pid !== process.pid && processAlive(pid);
      if (holderAlive && Date.now() - st.mtimeMs <= LOCK_STALE_MS) {
        left++;
        continue;
      }
      unlinkSync(full);
    } catch {
      left++;
    }
  }
  return left;
}

/** What a start did with a copy an older version wrote unencrypted (0.16.0), as `saihm_status` names it. */
export type OldRecallCopy = 'removed' | 'not-removed' | 'resealed' | 'not-resealed';

/**
 * The name versions before 0.16.0 kept the recall copy under, unencrypted, beside the key file: `recall.<first 16 of the
 * agent ID>.json`. This version never writes it (see {@link defaultRecallCachePath}) and removes it at every start.
 */
export function legacyRecallCachePath(agentIdHashHex: string): string {
  return pathJoin(dirname(defaultIdentityPath()), `recall.${agentIdHashHex.slice(0, 16)}.json`);
}

/**
 * Remove the copy an older version kept unencrypted under the default name, and the temporary files its saves left, at
 * EVERY start (0.16.0) and whatever the copy setting: SAIHM_RECALL_CACHE=0, a temporary home and an identity that keeps
 * no copy included, so no unencrypted copy outlives the first start of this version on the device. `inUse` is the copy
 * this process keeps: an explicit SAIHM_RECALL_CACHE_PATH naming this very file is the copy in use, which `load` re-seals
 * instead. `keep` takes in what the file holds before it goes (0.18.0; see `RecallCache.takeOld`): where it says false, the
 * file stays. Never throws. Null when there was nothing to remove.
 */
function removeLegacyRecallCopy(agentIdHashHex: string, inUse: string | undefined, keep?: (path: string) => boolean): 'removed' | 'not-removed' | null {
  let legacy: string;
  try {
    legacy = legacyRecallCachePath(agentIdHashHex);
  } catch {
    return null; // no identity folder can be named: there is no old copy to name either
  }
  if (inUse !== undefined && pathResolve(inUse) === pathResolve(legacy)) return null;
  return removeCopy(legacy, keep);
}

/**
 * Remove the copy at `path` and the temporary files saves of it left (0.16.0). Held under that file's own lock, which
 * every version's save takes, so a save of a client still running is either done before it or writes the file again after
 * it (and the next start removes that). Only a regular file of this user's is removed, never through a link. Never throws.
 * Null when there was nothing to remove.
 */
function removeCopy(path: string, keep?: (path: string) => boolean): 'removed' | 'not-removed' | null {
  const present = (): boolean => {
    try {
      lstatSync(path);
      return true;
    } catch {
      return false;
    }
  };
  if (!present() && copyTempNames(path).length === 0) return null;
  let left = 0;
  try {
    withCopyFileLock(path, () => {
      try {
        const st = lstatSync(path);
        const uid = typeof process.getuid === 'function' ? process.getuid() : null;
        if (st.isFile() && (uid === null || st.uid === uid) && keep?.(path) !== false) unlinkSync(path);
      } catch {
        /* gone already, or not ours to remove: counted below */
      }
      left = sweepCopyTemps(path);
    });
  } catch {
    /* the lock could not be taken: whatever is there stays, and is reported */
  }
  return present() || left > 0 || copyTempNames(path).length > 0 ? 'not-removed' : 'removed';
}

// WHAT A SESSION DOES NOT HOLD SAYS NOTHING (0.17.0): the rule of a partial copy. A session starts with the free list, so
// what it holds may be any part of what this device holds for as long as it runs; until 0.16.0 its first call read
// everything, and the save, the search and the overtaken recall went on taking the copy for whole. So a memory leaves the
// copy only by the service's word (erased or found gone here, or left out of a listing or an answer asked for after this
// process last saved or read it) or by the erasure feed's, and a version only for a newer one. It follows that:
// - a save goes on top of what the file holds by then, and a list, a search and an answer from the copy take that in
//   first (`takeIn`): what one session on this device has read, no other asks the service for again;
// - an answer is applied memory by memory (`apply`): what this process learnt of one after the request was sent stays,
//   so a recall is never run, or counted, a second time because of it;
// - before the service lists it again, what another session took out of the file is not put back (`withheld`), and what
//   the service said is gone here is not taken from the file (`left`).
class RecallCache {
  private cells = new Map<string, RecalledCell>();
  /** Counts the changes made here. Taken before a request is sent, it tells what this process learnt after that. */
  private count = 0;
  /** By cellId, the count at which this process last saved a memory, erased it or found it gone. */
  private readonly settled = new Map<string, number>();
  /** By cellId, the count at which the request of this process's last save of it was sent: it was stored after that. */
  private readonly saved = new Map<string, number>();
  /** By cellId, the count at which the version held came in any other way: read here, or taken from the file. */
  private readonly came = new Map<string, number>();
  /**
   * The memories the service said are gone, each with the highest number known of it: a version of it is there again only
   * past that, or once a listing states it (see {@link listed}).
   */
  private readonly left = new Map<string, bigint>();
  /**
   * Held here and not written: taken out of the file by another session, which may have erased it, named by the erasure
   * feed, or never saved there. With the count at which that was learnt: only an answer to a request sent after it can say
   * that the memory is still there.
   */
  private readonly withheld = new Map<string, number>();
  /** The memories the file held when this process last read or wrote it, and which file that was (see {@link stampOf}). */
  private onFile = new Set<string>();
  private fileKnown: string | undefined;
  /** The file holds what it should not, or lacks what is current: a save is due even when an answer changes nothing. */
  private due = false;
  /** Whether the last save failed (see {@link unsaved}). */
  private failed = false;
  /** By cellId, the count when the request was sent that brought the version held here, asked for by its id (0.18.0). */
  private readonly readHere = new Map<string, number>();
  /** The searches and loads on their way (0.18.0); see {@link underWay}. */
  private busy = 0;
  /** Cells whose version the copy knows to be newer than an erasure of their id (0.16.0); see {@link PostErasureVersion}. */
  private postErasure = new Map<string, PostErasureVersion>();
  /** The bound of a copy in memory alone (see {@link trim}). */
  private readonly maxChars = SESSION_COPY_MAX_CHARS;
  /** Each held cell's sealed entry, kept so a save re-seals only what changed (and an unchanged file keeps its bytes). */
  private sealedOf = new WeakMap<RecalledCell, { readonly afterErasure: string; readonly sealed: string }>();
  /** What loading did with an old-format (unencrypted) file at this path, for `saihm_status`; undefined when none was found. */
  private oldFormat: 'resealed' | 'not-resealed' | undefined;
  constructor(
    private readonly path?: string,
    private readonly erasedElsewhere?: () => ReadonlyMap<string, string>,
    private readonly copyKey?: RecallCopyKey,
    /** With no path: keep the copy in this process's memory, each text sealed as a file's entry is ({@link sealedInMemory}). */
    private readonly inMemory = false,
  ) {
    if (this.path) this.load();
  }

  /** A cell as the copy holds it: as it came for a copy with a file, sealed for one kept in memory alone. */
  private kept(c: RecalledCell): RecalledCell {
    if (this.path !== undefined || !this.inMemory) return c;
    const sealed = sealCopyEntry(this.copyKey!, c, '');
    const cell = sealedInMemory(this.copyKey!, c, sealed);
    this.sealedOf.set(cell, { afterErasure: '', sealed });
    return cell;
  }

  /**
   * Drop every cell this identity has erased in ANY session. `forget` appends to the identity's erasure
   * feed; a second running session that still holds the cell in memory would otherwise write it back
   * on its next save — after the endpoint's copy was crypto-shredded. Applied after load and before
   * every save. With the feed off (SAIHM_ERASURE_FEED=0) the next recall's live-cell list is what evicts
   * it. A cellId written again after its erasure is kept only at a version the copy knows to be newer than
   * that erasure (0.16.0, {@link PostErasureVersion}): one the endpoint served or listed after the erasure line
   * was in the feed, so the endpoint's own order decides. Any other version of an erased id is dropped, as before:
   * nothing erased is ever written back, and a newer version is recalled once a recall has read it after the erasure.
   *
   * A NEW LINE for a version known to be newer than an erasure (0.17.0) is a second erasure, or an older one's line that
   * came late or twice. It is not written any more, and {@link withheld} until the service's next list says which: dropped,
   * a live memory was missing from the very answer that had brought it, and was read once more after that.
   */
  private dropErased(): boolean {
    const erased = this.erasedElsewhere?.();
    if (!erased) return false;
    let dropped = false;
    for (const [id, digest] of erased) {
      const c = this.cells.get(id);
      if (c === undefined || this.postdates(id, c, digest)) continue;
      if (this.postErasure.get(id)?.commitmentHash === c.commitmentHash) {
        if (this.withheld.has(id)) continue;
        this.withheld.set(id, ++this.count);
      } else {
        this.cells.delete(id);
        this.postErasure.delete(id);
      }
      dropped = true;
    }
    return dropped;
  }

  /** Whether `c`, the version held for `id`, is the one the copy knows to be newer than the erasure line `digest` names. */
  private postdates(id: string, c: RecalledCell, digest: string): boolean {
    const v = this.postErasure.get(id);
    return v !== undefined && v.digest === digest && v.seq === c.seq && v.commitmentHash === c.commitmentHash;
  }

  /** The erasures this identity's feed records now, by cellId (a digest of the newest line naming each). Read before a recall's request. */
  erasedNow(): ReadonlyMap<string, string> | undefined {
    return this.erasedElsewhere?.();
  }

  get configured(): boolean {
    return this.path !== undefined || this.inMemory;
  }

  /** Whether what comes is held: in a copy, or while a search is on its way where no copy is kept (0.18.0). */
  get holding(): boolean {
    return this.configured || this.busy > 0;
  }

  /**
   * A search or a load begins; call what this returns once, when it ends (0.18.0). What is held stays until the last of them
   * has its answer: a copy in memory alone is brought back within its bound only then, and after each save (see
   * {@link trim}), and where no copy is kept, what a search has read is let go of then. What this process saved, erased or
   * found gone stays known: a read by id may still be on its way.
   */
  underWay(): () => void {
    this.busy++;
    return () => {
      this.busy--;
      if (this.busy > 0) return;
      if (this.configured) this.trim();
      else for (const m of [this.cells, this.readHere]) m.clear();
    };
  }

  /** The count of changes made here so far: take it before a request is sent (see {@link apply}). */
  get version(): number {
    return this.count;
  }

  /**
   * What this process knows now, just before it sends a request, with what other sessions have saved: its answer is
   * weighed against that. Counted itself.
   */
  before(): Before {
    this.takeIn();
    return { since: ++this.count, erased: this.erasedNow() };
  }

  /** Where the cache lives, for a residual message that tells the operator what to go and check. */
  get cachePath(): string | undefined {
    return this.path;
  }

  /** What loading did with an old-format (unencrypted) file at this path (0.16.0), or undefined when it found none. */
  get oldFormatFound(): 'resealed' | 'not-resealed' | undefined {
    return this.oldFormat;
  }

  /**
   * The file's entries, opened: each sealed entry that opens under this identity's copy key, and each old-format
   * (unencrypted) entry an older version wrote, with `legacy` set when there was one. Null when there is no file, it is
   * another account's, or it is not a JSON object (a cold start: a full recall rebuilds it). One that is there and cannot be
   * read just now throws (0.17.0): it is no empty copy. An entry this process holds as the file has it is not opened a second
   * time (0.18.0): a session that waits while another one loads takes in the file after each of its steps.
   */
  private readFile(path = this.path!): {
    cells: Map<string, RecalledCell>;
    postErasure: Map<string, PostErasureVersion>;
    sealedOf: Array<[RecalledCell, { afterErasure: string; sealed: string }]>;
    legacy: boolean;
  } | null {
    let raw: string;
    try {
      raw = readFileSync(path, 'utf-8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !notOurs(e)) throw e;
      return null; // no cache yet — cold start
    }
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch {
      return null; // corrupt/empty — cold start (a full recall will rebuild it)
    }
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const out = {
      cells: new Map<string, RecalledCell>(),
      postErasure: new Map<string, PostErasureVersion>(),
      sealedOf: [] as Array<[RecalledCell, { afterErasure: string; sealed: string }]>,
      legacy: false,
    };
    for (const [cellId, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v === null || typeof v !== 'object') continue;
      const e = v as Partial<RecallCopyEntry> & { plaintext?: unknown };
      if (typeof e.seq !== 'string' || typeof e.commitmentHash !== 'string') continue;
      if (typeof e.sealed === 'string') {
        const after = typeof e.afterErasure === 'string' ? e.afterErasure : '';
        const mine = this.cells.get(cellId);
        const known = mine === undefined ? undefined : this.sealedOf.get(mine);
        if (mine !== undefined && known?.sealed === e.sealed && known.afterErasure === after && mine.seq === e.seq && mine.commitmentHash === e.commitmentHash) {
          out.cells.set(cellId, mine);
          out.sealedOf.push([mine, known]);
          if (after !== '') out.postErasure.set(cellId, { digest: after, seq: e.seq, commitmentHash: e.commitmentHash });
          continue;
        }
        const text = this.copyKey === undefined ? null : openCopyEntry(this.copyKey, cellId, e.seq, e.commitmentHash, after, e.sealed);
        if (text === null) continue; // another identity's, moved, altered or torn: left out, and fetched again
        const cell: RecalledCell = { cellId, plaintext: text, seq: e.seq, commitmentHash: e.commitmentHash, ...savedAtOf(e.savedAt) };
        out.cells.set(cellId, cell);
        out.sealedOf.push([cell, { afterErasure: after, sealed: e.sealed }]);
        if (after !== '') out.postErasure.set(cellId, { digest: after, seq: e.seq, commitmentHash: e.commitmentHash });
      } else if (typeof e.plaintext === 'string') {
        // An older version's entry, unencrypted: kept, and the file re-sealed (see `load`).
        out.cells.set(cellId, { cellId, plaintext: e.plaintext, seq: e.seq, commitmentHash: e.commitmentHash });
        out.legacy = true;
      }
    }
    return out;
  }

  /** Hold what `readFile` returned as this copy's state. */
  private adopt(r: NonNullable<ReturnType<RecallCache['readFile']>>): void {
    this.cells = r.cells;
    this.postErasure = r.postErasure;
    this.sealedOf = new WeakMap(r.sealedOf);
    this.noteOnFile(r.cells);
  }

  private noteOnFile(cells: ReadonlyMap<string, RecalledCell> | undefined): void {
    this.onFile = new Set();
    for (const [id] of cells ?? []) this.onFile.add(id);
  }

  /**
   * Read the file once at construction. An OLD-FORMAT file (0.16.0) — one an older version wrote unencrypted at an
   * explicit SAIHM_RECALL_CACHE_PATH, which every version uses — is read AGAIN and re-sealed under `<path>.lock`, the lock
   * every older save takes: re-sealed from what was read before taking it, a cell a session of an older version forgot
   * in between (its save removes the cell under that lock) would come back, sealed (the 0.7.0 forget race). When the
   * lock cannot be taken or the file cannot be written, the copy is still used from the first read, and the next save
   * re-seals it. Temporary files earlier saves left beside the file are removed under the same lock (see
   * {@link sweepCopyTemps}). A cell the feed names erased is dropped from memory; the next save rewrites the file.
   */
  private load(): void {
    let first: ReturnType<RecallCache['readFile']> = null;
    try {
      const stamp = stampOf(this.path!); // before the read, so a save that lands between the two is not taken for read
      first = this.readFile();
      this.fileKnown = stamp;
      if (first === null && stamp !== undefined) this.due = true; // there, and no copy (cut short): it may hold what was erased, so it is replaced
    } catch {
      /* not read: the next call looks at it again, and no save replaces it before */
    }
    if (first !== null) this.adopt(first);
    if (first?.legacy === true) {
      try {
        withCopyFileLock(this.path!, () => {
          const fresh = this.readFile();
          if (fresh === null) {
            this.cells = new Map();
            this.postErasure = new Map();
            this.noteOnFile(undefined);
            return; // removed meanwhile: nothing to re-seal
          }
          this.adopt(fresh);
          if (fresh.legacy) {
            this.persistLocked();
            this.oldFormat = 'resealed';
          }
          sweepCopyTemps(this.path!);
        });
      } catch {
        this.oldFormat = 'not-resealed';
      }
    } else if (copyTempNames(this.path!).length > 0) {
      try {
        withCopyFileLock(this.path!, () => sweepCopyTemps(this.path!));
      } catch {
        /* left for the next start */
      }
    }
    // A save from the constructor happens only for an old-format file, above. Otherwise the next save rewrites the file,
    // and a forget of a cell dropped here does so even though memory no longer holds it (see `due`).
    if (this.dropErased()) this.due = true;
  }

  /**
   * Write the file, under its lock, on top of what another session has put there by now. When it cannot be written, or what
   * is there cannot be read, the copy in memory stays, and the save stays due. With the erasure feed off (see
   * {@link takeFile}) a memory the file never held is then held back: no file could show its erasure by another session.
   */
  private persist(gone: readonly string[] = []): void {
    try {
      this.withWriteLock(() => {
        this.takeFile();
        for (const id of gone) this.leave(id);
        this.persistLocked();
      });
      this.failed = false;
    } catch (e) {
      if (this.erasedElsewhere === undefined) {
        for (const [id] of this.cells) if (!this.onFile.has(id)) this.withheld.set(id, this.count);
      }
      if (this.lockWaitMs > 0) this.failed = true; // inside `withoutWaiting` a lock held for a moment says nothing
      throw e;
    }
  }

  /** What the last save left undone: `erased` where the file may still hold a memory that is gone, else `memories`; undefined after one that succeeded. */
  get unsaved(): 'memories' | 'erased' | undefined {
    if (!this.failed) return undefined;
    for (const id of this.onFile) if (!this.cells.has(id) || this.withheld.has(id)) return 'erased';
    return 'memories';
  }

  /** The entry this version writes for `c`: sealed once per version and tag, then reused by every later save. */
  private entryOf(id: string, c: RecalledCell): RecallCopyEntry {
    const v = this.postErasure.get(id);
    const afterErasure = v !== undefined && v.seq === c.seq && v.commitmentHash === c.commitmentHash ? v.digest : '';
    let s = this.sealedOf.get(c);
    if (s === undefined || s.afterErasure !== afterErasure) {
      s = { afterErasure, sealed: sealCopyEntry(this.copyKey!, c, afterErasure) };
      this.sealedOf.set(c, s);
    }
    return {
      seq: c.seq,
      commitmentHash: c.commitmentHash,
      sealed: s.sealed,
      ...(afterErasure === '' ? {} : { afterErasure }),
      ...(c.savedAt === undefined ? {} : { savedAt: c.savedAt }),
    };
  }

  private persistLocked(): void {
    this.dropErased();
    if (this.path === undefined) {
      this.due = false;
      return;
    }
    const obj: Record<string, RecallCopyEntry> = {};
    const ids = new Set<string>();
    for (const [id, c] of this.cells) {
      if (this.withheld.has(id)) continue;
      obj[id] = this.entryOf(id, c);
      ids.add(id);
    }
    // `mode` applies ONLY when the directory is CREATED — an existing one keeps its own
    // permissions, so this hardens the path we make and never re-permissions a shared one.
    // Pinned rather than left to the umask, matching the identity writer above: under a
    // umask of 0 the default is 0777.
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp.${process.pid}.${Date.now()}`;
    let mine = true;
    try {
      try {
        writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600, flag: 'wx' });
      } catch (e) {
        mine = (e as NodeJS.ErrnoException).code !== 'EEXIST'; // there already: not this save's, and not touched
        throw e;
      }
      // Taken from the file as written, before it has the name another session may replace: never another one's file.
      const written = stampOf(tmp);
      replaceFile(tmp, this.path); // atomic; inherits the tmp file's 0600 mode
      this.fileKnown = written;
      this.onFile = ids;
      this.due = false;
    } catch (e) {
      // The tmp holds the contents, whole or as far as a full disk let it get (0.18.0), and no later save reaches it:
      // `forget()` and a recall both rewrite `<path>`, which the tmp is not. Unlinked here because `wx` above proves THIS
      // process created it — an exact name, never a glob, so another process's in-flight tmp is never touched. A kill
      // between the write and the rename still leaves one, inherent to tmp-then-rename; the next start removes it (see
      // `sweepCopyTemps`).
      try {
        if (mine) unlinkSync(tmp);
      } catch {
        /* never created, or already gone */
      }
      throw e;
    }
  }

  // CROSS-PROCESS WRITE LOCK. Two sessions of one identity can share this file. Measured against 0.7.0 with two real
  // processes: a forget removed the cell and only then appended its erasure line, and a save by the other session that
  // landed between the two had read the feed before the line existed, so it wrote the forgotten cell's plaintext back
  // while the forget reported nothing. Every save now reads the feed and renames under `<path>.lock`, and `forget`
  // appends the line and removes the cell under the same lock, so a save either lands before the erasure (and the
  // forgetting session's own write replaces it) or reads the feed after the line exists (and drops the cell).
  // Re-entrant within one process (a forget holds it across the removal's own save). A lock whose holder process is
  // gone, or that is older than LOCK_STALE_MS, is taken over; a live holder past RECALL_CACHE_LOCK_WAIT_MS
  // makes the call throw, which every caller already reports as a residual. The lock itself is `withCopyFileLock`.
  private lockDepth = 0;
  /** How long a save waits for a live holder: not at all inside {@link withoutWaiting}. */
  private lockWaitMs = RECALL_CACHE_LOCK_WAIT_MS;

  /** Run `fn` with saves that fail at once where a live session holds the lock (0.17.0): for an edit, which may be refused. */
  withoutWaiting<T>(fn: () => T): T {
    this.lockWaitMs = 0;
    try {
      return fn();
    } finally {
      this.lockWaitMs = RECALL_CACHE_LOCK_WAIT_MS;
    }
  }

  withWriteLock<T>(fn: () => T): T {
    if (this.path === undefined) return fn();
    if (this.lockDepth > 0) {
      this.lockDepth++;
      try {
        return fn();
      } finally {
        this.lockDepth--;
      }
    }
    return withCopyFileLock(this.path, () => {
      this.lockDepth = 1;
      try {
        return fn();
      } finally {
        this.lockDepth = 0;
      }
    }, this.lockWaitMs);
  }

  /** How many cells the cache holds. */
  get size(): number {
    return this.cells.size;
  }

  /** The commitment of the version the cache holds for `cellId`, or undefined when it holds none. */
  commitmentOf(cellId: string): string | undefined {
    return this.cells.get(cellId)?.commitmentHash;
  }

  all(): RecalledCell[] {
    return [...this.cells.values()];
  }

  /** The version the cache holds for `cellId`, or undefined when it holds none. */
  held(cellId: string): RecalledCell | undefined {
    return this.cells.get(cellId);
  }

  /** Every cell, the one whose current version came here last first: every save and read puts a new version at the end. */
  newestHereFirst(): RecalledCell[] {
    return this.all().reverse();
  }

  /**
   * Put the cells named in `order` into that order, in the places they have among the others: a load that turned its queue round
   * (see `Load.turn`) brought the newest first, and the list of first lines would begin with the oldest from then on. Written,
   * it is so for the next session; unwritable, it stays due like any other save.
   */
  arrange(order: readonly string[]): void {
    const here = order.filter((id) => this.cells.has(id));
    if (here.length < 2) return; // nothing to put in order, and nothing to write
    const named = new Set(here);
    let n = 0;
    const cells: RecalledCell[] = [];
    for (const [id, c] of this.cells) cells.push(named.has(id) ? this.cells.get(here[n++]!)! : c);
    this.cells = new Map(cells.map((c) => [c.cellId, c]));
    this.due = true;
    try {
      this.save();
    } catch {
      /* see above */
    }
  }

  /**
   * Mark each held cell in `ids` that `erasedBefore` names as newer than that erasure (0.16.0): the endpoint served or
   * listed this version after the line was in the feed. Returns whether anything changed.
   */
  private notePostErasure(erasedBefore: ReadonlyMap<string, string> | undefined, ids: Iterable<string>): boolean {
    if (erasedBefore === undefined || erasedBefore.size === 0) return false;
    let changed = false;
    for (const id of ids) {
      const digest = erasedBefore.get(id);
      const c = this.cells.get(id);
      if (digest === undefined || c === undefined || this.postdates(id, c, digest)) continue;
      this.postErasure.set(id, { digest, seq: c.seq, commitmentHash: c.commitmentHash });
      changed = true;
    }
    return changed;
  }

  /**
   * Take in what another session on this device has put in the file since this one last read or wrote it, as {@link load}
   * takes in the whole file at the start (0.17.0). Nothing is asked of the service, and what is taken in is no more than
   * the copy ever is: an entry opens only under this identity's key at its own id and version, and is answered from only
   * where the service lists that very version. The newer version stays, wherever it is. An entry of a version that left
   * this copy by the service's word stays out, unless it is marked as newer than the erasure (see
   * {@link PostErasureVersion}). What this process read in the file and is no longer there was taken out by another
   * session, which may have erased it: held here, it is {@link withheld}. Under the lock before a save; elsewhere without
   * it, since a save replaces the file whole. Returns whether there was anything to take in.
   *
   * A FILE THAT IS MISSING OR CUT SHORT took nothing out: a session that erases a memory writes the rest. So what is held
   * here stays, and is due to be written. Not with the erasure feed off, where the file alone tells what another session
   * erased: there, what it held is held back like the rest until the service lists it.
   */
  private takeFile(): boolean {
    if (this.path === undefined) return false;
    const stamp = stampOf(this.path);
    if (stamp === this.fileKnown) return false;
    const file = this.readFile();
    const had = this.onFile;
    this.fileKnown = stamp;
    this.noteOnFile(file?.cells);
    this.count++;
    if (file === null && stamp !== undefined) this.due = true; // as in `load`
    if (file === null && this.erasedElsewhere !== undefined) this.due ||= this.cells.size > 0;
    else for (const id of had) if (!this.onFile.has(id) && this.cells.has(id)) this.withheld.set(id, this.count);
    const erased = this.erasedElsewhere?.();
    const sealed = new Map(file?.sealedOf);
    for (const [id, c] of file?.cells ?? []) {
      const mine = this.cells.get(id);
      const mark = file!.postErasure.get(id);
      const marked = mark !== undefined && mark.digest === erased?.get(id);
      if (mine?.commitmentHash === c.commitmentHash) {
        // Without the feed here no mark can be checked, and it is kept for the sessions that read the feed.
        if (mark !== undefined && (marked || erased === undefined)) this.postErasure.set(id, mark);
        this.withheld.delete(id);
        continue;
      }
      if (!marked && numberOf(c) <= (this.left.get(id) ?? -1n)) this.due = true;
      else if (this.put(c)) {
        this.withheld.delete(id);
        this.came.set(id, this.count);
        if (sealed.has(c)) this.sealedOf.set(c, sealed.get(c)!);
        if (mark !== undefined) this.postErasure.set(id, mark);
      }
    }
    // An entry an older version wrote unencrypted, or one the feed names erased: the file is due a save.
    if (this.dropErased() || file?.legacy === true) this.due = true;
    return true;
  }

  /**
   * Take in what a copy of an older version holds, unencrypted, at `path`, and save it here, encrypted (0.18.0): those
   * memories were read once, and a plan with no reads left could not read them again. They are like every entry of a copy:
   * answered from only where the service lists that very version, gone at the first list that does not name them, and never
   * taken in where the feed names them erased. Throws when they cannot be saved here.
   */
  takeOld(path: string): void {
    for (const [id, c] of this.readFile(path)?.cells ?? []) {
      const mine = this.cells.get(id);
      if ((mine === undefined || numberOf(c) > numberOf(mine)) && this.put(c)) this.due = true;
    }
    if (this.due) this.persist();
  }

  /** {@link takeFile}, for all but a save: a file that cannot be read just now says nothing, and is looked at again at the next call. */
  takeIn(): void {
    try {
      this.takeFile();
    } catch {
      /* see above */
    }
  }

  /** Which copy this one last took in or wrote (see {@link stampOf}). */
  get fileSeen(): string | undefined {
    return this.fileKnown;
  }

  /**
   * Hold `c`, last of all (see {@link newestHereFirst}), unless a newer version is held. Returns whether it is held now. A
   * memory held back stays so (see {@link stillThere}).
   */
  private put(c: RecalledCell): boolean {
    const mine = this.cells.get(c.cellId);
    if (mine !== undefined && numberOf(mine) > numberOf(c)) return false;
    this.cells.delete(c.cellId);
    this.postErasure.delete(c.cellId);
    this.left.delete(c.cellId);
    this.cells.set(c.cellId, this.kept(c));
    return true;
  }

  /** Let go of a memory, in this process's memory alone. */
  private drop(cellId: string): void {
    this.cells.delete(cellId);
    this.postErasure.delete(cellId);
    this.withheld.delete(cellId);
  }

  /** A memory leaves by the service's word, in this process's memory alone; `mark` is the newest version seen of it. */
  leave(cellId: string, mark?: bigint): void {
    const held = this.cells.get(cellId);
    const known = [mark ?? 0n, this.left.get(cellId) ?? 0n, held === undefined ? 0n : numberOf(held)];
    this.left.set(cellId, known.reduce((a, b) => (a > b ? a : b)));
    this.drop(cellId);
    this.settled.set(cellId, ++this.count);
    if (this.onFile.has(cellId)) this.due = true;
  }

  /** Whether this process saved a memory, erased it or found it gone after the count was `since`. */
  settledSince(cellId: string, since: number): boolean {
    return (this.settled.get(cellId) ?? 0) > since;
  }

  /**
   * Whether this process sent a save of a memory after the count was `since`: an answer asked for then may be older. One
   * sent before that and answered after it proves nothing: the memory may have been erased elsewhere in between.
   */
  savedSince(cellId: string, since: number): boolean {
    return (this.saved.get(cellId) ?? 0) > since;
  }

  /**
   * Whether a memory left so after the count was `since`: an answer asked for before that does not bring it back, also not
   * in a version not known here, which may be the one erased. The next answer tells.
   */
  leftSince(cellId: string, since: number): boolean {
    return this.settledSince(cellId, since) && this.left.has(cellId);
  }

  /**
   * Whether the version held here is the service's answer to a request for this memory by its id that was sent after the
   * count was `since` (0.18.0). One that was on its way by then may be older than a list that had just come.
   */
  readSince(cellId: string, since: number): boolean {
    return (this.readHere.get(cellId) ?? 0) > since;
  }

  /** Whether the version held came here, in any way, after the count was `since`. */
  changedSince(cellId: string, since: number): boolean {
    return this.settledSince(cellId, since) || (this.came.get(cellId) ?? 0) > since;
  }

  /**
   * Apply a recall's answer, in this process's memory, and return the memories to answer with, each a copy of its own.
   * `rows` are the memories it brought, `passed` those whose row was passed over because this process has a newer word on
   * them (see `SaihmProClient.overtaken`), `live` every memory it says there is, `known` those it was told are held here at
   * their current version, `since` the count when its request was sent, and `erasedBefore` the feed's erasures as read
   * before that (0.16.0): a cell one of them names that this answer carries, or was asked with as known, was written after
   * that erasure and is kept (see {@link dropErased}).
   *
   * MEMORY BY MEMORY (0.17.0). One this process sent a save of after the request is answered as saved, whatever the
   * answer says of it, and one it erased is not. Any other is answered where the answer says it is there, in the newest
   * version held. One that came here after the request, read by its id or taken from the file, stays in the copy
   * whatever the answer says: which of the two is newer is not known, and the next listing tells. The others leave the
   * copy when the answer says they are gone, or was asked for them and brought nothing (unreadable now, or no key held),
   * rather than being served at a version that is no longer there. Until 0.16.0 a recall that anything overtook was run
   * again, and the memories it had brought were read, and counted, once more.
   */
  apply(answer: RecallCopyAnswer): RecalledCell[] {
    const { rows, passed, live, known, since, erasedBefore } = answer;
    const served = new Set([...rows.map((c) => c.cellId), ...passed, ...known]);
    const answers = (id: string): boolean => this.savedSince(id, since) || (live.has(id) && served.has(id));
    for (const [id] of this.cells) if (!answers(id) && !this.changedSince(id, since)) this.leave(id);
    this.count++;
    for (const c of rows) {
      if (!this.put(c)) continue;
      this.came.set(c.cellId, this.count);
      this.due = true;
    }
    const there = [...rows.map((c) => c.cellId), ...[...known].filter((id) => live.has(id))];
    this.servedNow(there, since, erasedBefore);
    const named = this.erasedNow();
    if (this.dropErased()) this.due = true;
    const cells: RecalledCell[] = [];
    // Not one that an erasure line has named since the request was sent: it may have been erased meanwhile. Where that line is
    // of an earlier erasure, and the memory was written again, the next list or search has it, and reads it no second time.
    const erasedSince = (id: string): boolean => named?.has(id) === true && named.get(id) !== erasedBefore?.get(id);
    for (const [id, c] of this.cells) if (answers(id) && !erasedSince(id)) cells.push({ ...c });
    return cells;
  }

  /**
   * Take in one step of a load (0.18.0), in this process's memory: `rows` are the memories it brought, `gone` those the
   * service holds nothing of, `since` and `erasedBefore` what was known when it was asked for, as in {@link apply}. A step
   * says nothing of a memory it did not ask for, so no other one leaves, or is let in again, because of it.
   */
  step(answer: Pick<RecallCopyAnswer, 'rows' | 'since' | 'erasedBefore'> & { readonly gone: readonly string[] }): void {
    const { rows, gone, since, erasedBefore } = answer;
    for (const id of gone) if (!this.changedSince(id, since)) this.leave(id);
    this.count++;
    for (const c of rows) {
      if (!this.put(c)) continue;
      this.came.set(c.cellId, this.count);
      this.readHere.set(c.cellId, since);
      this.due = true;
    }
    this.servedNow(rows.map((c) => c.cellId), since, erasedBefore);
    if (this.dropErased()) this.due = true;
  }

  /**
   * The service had the versions held for `ids` after a request sent when the count was `since`: see {@link stillThere}; and
   * a line of the feed that names one by now may be an older erasure's.
   */
  private servedNow(ids: readonly string[], since: number, erasedBefore: ReadonlyMap<string, string> | undefined): void {
    this.stillThere(ids, since, erasedBefore);
    const named = this.erasedNow();
    for (const c of ids.map((id) => this.cells.get(id))) {
      if (c !== undefined && named?.has(c.cellId) && !this.postErasure.has(c.cellId)) {
        this.postErasure.set(c.cellId, { digest: '', seq: c.seq, commitmentHash: c.commitmentHash });
      }
    }
  }

  /** Write the file when a save is due (see {@link persist}). */
  save(): void {
    if (this.due) this.persist();
  }

  /** Let go of what an erasure line names by now, also in the file (see {@link dropErased}). */
  heedErasures(): void {
    if (this.dropErased()) this.due = true;
    if (this.due) this.persist();
  }

  /**
   * What a complete listing, asked for when the count was `since`, says of the copy: a version held here that it states is
   * current (see {@link stillThere}), and so is one that left before then and that it states all the same (one written
   * while the erasure was on its way, say): that one is let in again, and the file, which may hold it, looked at anew.
   */
  listed(versions: ReadonlyMap<string, ListedVersion>, since: number, erasedBefore: ReadonlyMap<string, string> | undefined): void {
    const current: string[] = [];
    for (const [id, v] of versions) {
      if (this.cells.get(id)?.commitmentHash === v.commitment) current.push(id);
      if (numberListed(v) > (this.left.get(id) ?? -1n) || this.settledSince(id, since)) continue;
      this.left.set(id, numberListed(v) - 1n);
      this.fileKnown = undefined;
    }
    this.stillThere(current, since, erasedBefore);
  }

  /**
   * The versions held for `ids` were there when the service answered a request sent when the count was `since`: what was
   * held back before that may be written again, and each is newer than an erasure in the feed before it (`erasedBefore`).
   */
  private stillThere(ids: readonly string[], since: number, erasedBefore: ReadonlyMap<string, string> | undefined): void {
    for (const id of ids) if ((this.withheld.get(id) ?? Infinity) <= since && this.withheld.delete(id)) this.due = true;
    if (this.notePostErasure(erasedBefore, ids)) this.due = true;
  }

  /**
   * Keep one version this process saved, or read by its id, in a request sent after `before`, and save the copy. When the
   * file cannot be written the version stays here all the same, and the failure is thrown: this session then reads it no
   * second time, and another one asks the service for it.
   */
  upsert(cell: RecalledCell, before: Before = this.before(), how: HowItCame = 'saved'): void {
    if (this.leftSince(cell.cellId, before.since) || (this.holding && !this.put(cell))) return;
    (how === 'saved' ? this.settled : this.came).set(cell.cellId, ++this.count);
    if (!this.holding) return; // noted all the same (0.18.0): the answer to a request sent before may be older
    if (how === 'saved') this.saved.set(cell.cellId, before.since);
    else this.readHere.set(cell.cellId, before.since);
    this.stillThere([cell.cellId], before.since, before.erased);
    this.due = true;
    this.trim();
    this.persist();
  }

  /**
   * Memories the service says are gone: erased here, or found gone. They leave this process's memory whatever becomes of
   * the file, and an answer on its way does not bring them back (0.17.0: also one that was not held). The file is written
   * when it holds one of them, read here or by another session, and when a save is due for any other reason.
   */
  remove(cellIds: ReadonlyArray<string>): void {
    let unread = false;
    try {
      this.takeFile(); // so that the newest version known on this device is the one that leaves
    } catch {
      unread = cellIds.length > 0; // the file is there and cannot be read: it may hold them, and the caller must hear it
    }
    for (const id of cellIds) this.leave(id);
    // A file that could not be read just now and can be by the save: what the save takes in from it leaves with it (0.18.0).
    if (this.due || unread) this.persist(unread ? cellIds : []);
  }

  /**
   * Keep a copy in memory alone within {@link SESSION_COPY_MAX_CHARS}: past it the memories that came first go, and the next
   * search reads them again. Never while a search is on its way (0.18.0): it would answer without them.
   */
  private trim(): void {
    if (this.path !== undefined || this.busy > 0) return;
    let chars = 0;
    for (const c of this.newestHereFirst()) {
      chars += this.sealedOf.get(c)?.sealed.length ?? 0;
      if (chars > this.maxChars) this.drop(c.cellId);
    }
  }
}

/** What a process knew when it sent a request: the copy's count, and the erasures the feed named (see `RecallCache.before`). */
interface Before {
  readonly since: number;
  readonly erased: ReadonlyMap<string, string> | undefined;
}

/** Whether a version came here as one this process saved, or as one it read by its id. */
type HowItCame = 'saved' | 'read';

/** A recall's answer, as the copy takes it (see `RecallCache.apply`). */
interface RecallCopyAnswer {
  readonly rows: readonly RecalledCell[];
  readonly passed: readonly string[];
  readonly live: ReadonlySet<string>;
  readonly known: ReadonlySet<string>;
  readonly since: number;
  readonly erasedBefore: ReadonlyMap<string, string> | undefined;
}

/** What this identity may use of warm start, as one call takes it (see `SaihmProClient.warmStartOffer`). */
export type WarmStartOffer = WarmStartLimits & WarmStartRoute;

/** One warm-start answer: its status, its body, its `Content-Digest` and the wait it asks for, all read by name. */
interface WarmStartAnswer {
  readonly status: number;
  readonly bytes: Uint8Array;
  readonly digest: string | undefined;
  readonly retryAfterS: number | null;
}

interface WarmStartRequestOpts {
  readonly body?: Uint8Array | string;
  readonly headers?: Readonly<Record<string, string>>;
  /** The most bytes the answer may hold. */
  readonly cap: number;
}

/** The most a warm-start answer other than a part or the listing may hold. */
const WARM_START_ANSWER_BYTES = 65_536;
/** The most a snapshot listing may hold. */
const WARM_START_LIST_BYTES = 1_048_576;
/** Room for a refusal's body where an answer is otherwise held to what a snapshot has left. */
const WARM_START_REFUSAL_BYTES = 4096;
/** How many times a part or a commit is sent before its refusal is the call's answer. */
const WARM_START_ATTEMPTS = 3;
/**
 * How many times an abort is sent: once, and once more only after a busy answer (503) or a connection refused or reset
 * before any answer. Never again after no answer in time.
 */
const WARM_START_ABORT_ATTEMPTS = 2;
/**
 * How long an abort may take in all, its second try included: the put's own failure is thrown no later than this after
 * it fails, whatever the endpoint does.
 */
export const WARM_START_ABORT_MS = 5_000;
/** The pause before an abort's second try, and never past the bound above. */
const WARM_START_ABORT_PAUSE_MS = 1_000;
/**
 * A commit's failures that do not say its snapshot was NOT stored: the upload gone (a commit sent again after an answer
 * that never came back finds it committed), the front unable to reach or relay the operator, or no answer at all.
 */
const COMMIT_FATE_UNKNOWN: ReadonlySet<string> = new Set(['upload_not_found', 'upstream_unavailable', 'bad_gateway', 'network', 'timeout']);

/** An answer's JSON, or undefined when it is not JSON. */
const parsedAnswer = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf-8'));
  } catch {
    return undefined;
  }
};

/** Wait the seconds an answer asks for, between 1 and 30, plus up to a second of jitter. */
const warmStartPause = (seconds: number): Promise<void> =>
  new Promise((r) => setTimeout(r, Math.min(30, Math.max(1, seconds)) * 1000 + Math.floor(Math.random() * 1000)));

export class SaihmProClient {
  private readonly endpoint: string;
  /** A static Authorization header (e.g. `"Bearer <JWT>"`), or `undefined` in self-onboard mode. */
  private readonly staticAuthHeader: string | undefined;
  /** Self-onboard only: the proof-of-entitlement rail sent to `/api/onboard`. Changes with a plan the endpoint reports. */
  private paymentMethod: string | undefined;
  /** WS-J discovery-attribution tag sent as `source` on self-onboard (optional). */
  private readonly discoverySource: string | undefined;
  /** Base origin for `/api/onboard*` + `/api/stripe/*` calls (defaults to the endpoint origin). */
  private readonly onboardBase: string;
  /** The one origin where this client signs the way versions before 0.18.0 do; see {@link SaihmProClientOpts.oldSignInAddress}. */
  private readonly oldSignInAt: string | undefined;
  private readonly identity: ClientIdentity;
  private readonly agentIdHashHex: string;
  private readonly seq: SeqState;
  /** Grants this process revoked, keyed JSON [cellId, recipientHex]: never re-issued, whatever the endpoint lists. */
  private readonly revokedGrants = new Set<string>();
  /** The share events feed, when started (SAIHM_EVENTS=1). Memory only: a new map and `since` at each start. */
  private shareFeed?: ShareEventsFeed;
  private shareStatesWriter?: { soon: () => void; stop: () => void };
  /** The writer of this identity's own-cell event files, when the feed runs and the erasure feed is on. */
  private ownChanges: ChangeFeedWriter | undefined;
  private lastFeedRenewAt = -Infinity;
  /**
   * The page size of the paged share listing, as the status last offered it; undefined until a status offers it, and
   * again after any answer to a page request that was not a page.
   */
  private sharesPagedMax: number | undefined;
  /** Until when the status's word that the paged listing is not offered is kept ({@link SHARES_PAGED_ABSENT_MS}). */
  private sharesPagedAbsentUntil = -Infinity;
  private readonly recallCache: RecallCache;
  /** The memories this process knows to be erased (see {@link GoneRecords}). */
  private readonly gone: GoneRecords;
  /**
   * The newest version of each own memory, by number, whose text this process returned to its caller (a recall's answer
   * after its query, a read by cellId) or wrote itself: what an edit may start from (0.17.0, see `editStart`). Apart
   * from the sequence marks, which also move with the reads this client makes for itself: a recall opens the memories its
   * query leaves out, and a share, an edit and a refused edit read the one they name. Taken for shown, those let an
   * edit made from older text replace a newer version nobody here had seen, and a replaced version's key is gone. In
   * memory only: a later session has shown nothing yet.
   */
  private readonly shown = new Map<string, bigint>();
  /**
   * The commitment of an edit's write that failed with no refusal as stale: it may be stored, its answer lost. A version
   * read later that carries it is this process's own text, so it counts as shown (see `openRow`). Every write is sealed
   * under a new key, so no other version can carry it.
   */
  private readonly unanswered = new Map<string, string>();
  /** What this process is reading for its searches, if anything (0.18.0), and the lease of the session that loads (see `turnToLoad`). */
  private loading: MemoryLoad | undefined;
  /** Whether that reading may go on without a search that waits for it (see {@link stopLoading}). */
  private readsOn = true;
  private loadLease: FileLease | undefined;
  /** The memories known here that the last complete listing left out and no other had yet (0.18.0; see `settledList`). */
  private absentOnce: ReadonlySet<string> = new Set();
  /** What was last said of a copy that could not be saved (see `copyNotice`), and of the marks (see `notSaved`). */
  private copySaid: 'memories' | 'erased' | undefined;
  private marksSaid: string | undefined;
  /** What the last list of first lines, or the last search (0.18.0), listed; undefined before the first one, and once the listing failed after it. */
  private lastList: ReadonlyMap<string, ListedVersion> | undefined;
  /** What this process was sent and could not open, by cellId, with its version: a search does not read that again; loadAll, `recall()` and a read by id do. */
  private readonly shut = new Map<string, { readonly commitment: string; readonly why: unknown }>();
  /** The orders of the last lists of first lines, by the name their cursors carry: `ids`, of which those from `rest` on had no line. */
  private readonly walks = new Map<string, { readonly ids: readonly string[]; readonly rest: number }>();
  /** The memories that list could name by their id alone, until a recall opens them (see {@link RecallWithShared.profiles}). */
  private idAloneAtList: Set<string> = new Set();
  /** The longest text a memory may hold here ({@link MAX_MEMORY_TEXT_BYTES}), or null: another endpoint states its own limit. */
  readonly maxMemoryBytes: number | null;
  /** The uncached-recall notice is written at most once per process. */
  private saidRecallIsUncached = false;
  /** What this start did with an older version's unencrypted copy under the default name (0.16.0); see `bootFromEnv`. */
  private oldDefaultCopy: 'removed' | 'not-removed' | null = null;
  private readonly requestTimeoutMs: number;
  private tier: string | undefined;
  /** Where `tier` came from (0.15.0): `server` for a plan the endpoint reported, saved earlier or found in this process. */
  private tierSource: PlanSource;
  /** The plan this client was given (0.15.0): what it goes back to when a plan the endpoint reported is refused. */
  private readonly givenPlan: { tier: string | undefined; paymentMethod: string | undefined; source: PlanSource };
  /** Follow the paid plan the endpoint reports (0.15.0); see {@link SaihmProClientOpts.detectPlan}. */
  private readonly detectPlan: boolean;
  /** Whether what a recall returns counts as shown (see {@link SaihmProClientOpts.recallsCountAsShown}). */
  private readonly recallsCountAsShown: boolean;
  /** The plan saved from the server (0.15.0), when on; see {@link PlanFile}. */
  private planFile: PlanFile | undefined;
  /** What `plan` says beside the plan after a switch did not complete or a plan lapsed (0.15.0); a switch clears it. */
  private planNote: string | undefined;
  /**
   * Until when each plan whose paid sign-in was refused for want of a subscription is not switched to again (0.15.0), by
   * plan and payment method ({@link heldPlanKey}): {@link PLAN_REFUSAL_HOLD_MS} after the refusal, or the scheduled
   * refresh of the free sign-in held beside it, whichever comes first ({@link signInOnPlan}).
   */
  private readonly planHolds = new Map<string, number>();
  /**
   * The paid plan refused last (0.17.0), until a plan is found or signs in: the one found from the server, refused
   * here or kept as ended by an earlier session ({@link PlanFile}), or the one the settings or a token name. With no free
   * plan to fall back to, every sign-in until then is refused as that, not as a free join waiting for approval (0.15.0).
   */
  private refusedPlan: RefusedPlan | undefined;
  /** Whether the last paid sign-in on this key was on a slot of a company Enterprise plan (0.17.0; see {@link noteSlot}). */
  private onEnterpriseSlot = false;
  /** Whether the last FREE answer named a paid plan on this key, taken or not (0.18.0; see {@link allowanceUsed}). */
  private planNamed = false;
  /** What the service last said of this key's allowance in this session (0.18.0), with the plan it said it of; see {@link allowance}. */
  private readonly allowanceSaid = new Map<AllowanceKind, AllowanceUse & { readonly tier: string | undefined }>();
  /** When this process last heard which plan the key has, for settings or a token that name a refused plan (0.15.0). */
  private lastFreeProbeAt = -Infinity;
  // Self-onboard token cache (single-flight via authInFlight). Written to disk only as the kept sign-in below.
  private cachedJwt: string | undefined;
  private cachedJwtRefreshAtMs = 0;
  private authInFlight: Promise<string> | null = null;
  /** The sign-in kept between sessions on this device (0.14.3), when on; see {@link SessionTokenFile}. */
  private sessionTokens: SessionTokenFile | undefined;
  /** After the endpoint refused a token, the next sign-in is a fresh one: no kept sign-in is used until one is made. */
  private keptSignInRefused = false;
  /** FREE-tier upgrade-nag callback (advisory; paid never fires it). */
  private readonly onQuotaNag: ((nag: QuotaNag) => void) | undefined;
  /** `${callType}:${threshold}` keys already nagged, so each nag fires at most once per client. */
  private readonly firedNagKeys = new Set<string>();

  constructor(
    endpoint: string,
    authHeader: string | undefined,
    masterSecret: Uint8Array,
    opts: SaihmProClientOpts = {},
  ) {
    assertEndpointUrl(endpoint);
    this.endpoint = endpoint;
    this.oldSignInAt = opts.oldSignInAddress === undefined ? undefined : oldSignInOrigin(opts.oldSignInAddress);
    this.maxMemoryBytes = isHostedService(endpoint) ? MAX_MEMORY_TEXT_BYTES : null;
    // deriveIdentity derives the KEK + ML-DSA/ML-KEM keys and does NOT retain `masterSecret`.
    this.identity = deriveIdentity(masterSecret);
    this.agentIdHashHex = toHex(this.identity.agentIdHash);
    this.tier = opts.tier;
    this.givenPlan = { tier: opts.tier, paymentMethod: opts.paymentMethod, source: opts.tierSource ?? 'settings' };
    this.tierSource = this.givenPlan.source;
    this.detectPlan = opts.detectPlan === true && !(typeof authHeader === 'string' && authHeader.trim());
    this.recallsCountAsShown = opts.recallsCountAsShown !== false;
    this.onQuotaNag = opts.onQuotaNag;
    this.discoverySource = opts.discoverySource;
    this.seq = new SeqState(
      this.agentIdHashHex,
      opts.seqStatePath,
      opts.persistSeqState === true,
    );
    const recallCachePath =
      opts.recallCachePath ??
      (opts.persistRecallCache === true ? defaultRecallCachePath(this.agentIdHashHex) : undefined);
    // One reader of this identity's erasure feed, for the copy (which drops what it names) and for the edits it refuses.
    const erasures = erasureFeedEnabled() ? erasedCellIdsReader(this.agentIdHashHex) : undefined;
    this.recallCache = new RecallCache(
      recallCachePath,
      recallCachePath !== undefined || opts.sessionRecallCopy === true ? erasures : undefined,
      recallCachePath !== undefined || opts.sessionRecallCopy === true ? recallCopyKey(this.identity.kek, this.identity.agentIdHash) : undefined,
      opts.sessionRecallCopy === true,
    );
    if (recallCachePath !== undefined) this.loadLease = new FileLease(`${recallCachePath}.load`);
    this.gone = new GoneRecords(erasures);
    // Create this identity's erasure-feed directory NOW, while the identity is being loaded, rather
    // than lazily at the first `forget`. A downstream consumer can arm a directory watch on a
    // directory that exists; a missing one leaves it polling until something appears, so an erasure
    // is applied late for no reason other than when the directory happened to be made. The file is
    // NOT created — an empty `erasures.ndjson` and a never-written one read identically, and the
    // directory alone carries "this identity is wired" without asserting a history that is not there.
    //
    // Never fatal. A client that cannot make a directory under its own home is a client with a
    // problem worth reporting, but refusing to CONSTRUCT over it would take away recall and remember
    // as well — a strictly larger outage than the one being prevented. A `forget` that cannot write
    // its line says so on its own receipt, which is where an operator is actually looking.
    //
    // OPT-IN, exactly like `persistSeqState` and for the identical reason. Doing this in the
    // constructor was measured: `new SaihmProClient(...)` created `tenants/` inside the caller's real
    // `$HOME`, and the suite said so — a library that touches `$HOME` as a side effect of a
    // constructor is intrusive on its own, and it makes an embedder's tests order-dependent through
    // a directory they never named. `bootFromEnv` turns it on because the MCP server is the surface
    // that actually erases and `~/.saihm` is already its home.
    if (opts.ensureErasureFeedDir === true && erasureFeedEnabled()) {
      try {
        ensureTenantDir(this.agentIdHashHex);
      } catch {
        /* reported per-erasure on the receipt via `feedResidual`, not at construction */
      }
    }
    this.requestTimeoutMs =
      typeof opts.requestTimeoutMs === 'number' && opts.requestTimeoutMs > 0
        ? opts.requestTimeoutMs
        : REQUEST_TIMEOUT_MS;

    // Base for /api/onboard* + /api/stripe/* — always available (the `join` flow + self-onboard need it).
    this.onboardBase = (
      opts.onboardBaseUrl ?? new URL(endpoint).origin
    ).replace(/\/+$/, '');

    const trimmedAuth =
      typeof authHeader === 'string' && authHeader.trim()
        ? authHeader
        : undefined;
    if (trimmedAuth) {
      this.staticAuthHeader = trimmedAuth;
    } else {
      // SELF-ONBOARD MODE: mint + auto-refresh the JWT from this identity. Requires the tier (it is
      // part of the onboard request). PAID tiers also require a payment method (the entitlement rail
      // the endpoint checks). The FREE tier carries NO payment: its entitlement is proven ONCE, out of
      // band, via `acquireFreeEntitlement` (bridge-proxied OAuth device flow) and bound to this sovereign
      // key; thereafter /api/onboard mints FREE JWTs with no paymentMethod and the same refresh loop runs.
      // The tier FIRST: with none, a FREE identity (self-join off) was told to set a payment method it does not need.
      if (this.tier === undefined) {
        throw new Error(
          'self-onboarding requires a tier (set SAIHM_TIER) when no auth header is supplied',
        );
      }
      if (this.tier !== 'FREE' && !opts.paymentMethod) {
        throw new Error(
          // A name that is no plan of SAIHM's (0.18.0): a payment method would not make it one.
          displayablePlan(this.tier) === null
            ? 'SAIHM_TIER is not a plan name this version knows. Set it to FREE, and SAIHM finds a plan paid by card.'
            : 'self-onboarding requires a paymentMethod (set SAIHM_PAYMENT_METHOD) when no auth header is supplied',
        );
      }
      this.paymentMethod = opts.paymentMethod;
      // A PLAN SAVED FROM THE SERVER (0.15.0) applies only where the plan would otherwise be FREE: a paid tier given here,
      // from SAIHM_TIER or an identity token, always wins. It is read after the checks above, so a saved plan never
      // excuses a configuration they refuse.
      if (this.detectPlan && opts.persistPlan === true) {
        this.planFile = new PlanFile(defaultPlanPath(this.agentIdHashHex), this.agentIdHashHex);
        const saved = this.tier === 'FREE' && opts.startFromSavedPlan !== false ? this.planFile.read() : undefined;
        if (saved !== undefined) {
          this.tier = saved.tier;
          this.paymentMethod = saved.paymentMethod;
          this.tierSource = 'server';
        }
        // A PLAN AN EARLIER SESSION SAW END (0.17.0) is never signed in on: it is said, until a plan is found. A customer
        // back on the free plan otherwise heard of the renewal in that one session's status, and nowhere else.
        const ended = this.tier === 'FREE' ? this.planFile.ended() : undefined;
        if (ended !== undefined) {
          this.refusedPlan = { ...ended, ended: true };
          this.planNote = planLapsedNote(this.endedPlan(this.refusedPlan));
        }
        if (this.tier !== 'FREE') this.onEnterpriseSlot = this.planFile.onSlot(this.planNow());
      }
      // Bound to what the token is for: a file kept for another endpoint, identity, plan or payment method is not used.
      if (opts.persistSessionToken === true) this.sessionTokens = this.sessionFile(originOf(this.onboardBase) === this.oldSignInAt ? 1 : 2);
    }
    // A CLIENT THAT KEEPS THE DEFAULT COPY removes the old unencrypted one beside it too (0.16.0), as every server
    // start does: built directly with `persistRecallCache`, it left `recall.<id>.json` in the clear for good. Last, so
    // only a client that is built does it.
    if (opts.persistRecallCache === true) this.removeOldCopy(opts.recallCachePath);
  }

  /** See {@link removeLegacyRecallCopy}. Where this client keeps a copy on the device, that one takes in what the old one holds. */
  private removeOldCopy(inUse: string | undefined): void {
    const kept = (path: string): boolean => {
      try {
        this.recallCache.takeOld(path);
        return true;
      } catch {
        return false; // what it holds is not lost: the status says that it is still there, and the next start tries again
      }
    };
    const old = removeLegacyRecallCopy(this.agentIdHashHex, inUse, this.recallCache.cachePath === undefined ? undefined : kept);
    if (old !== null) this.oldDefaultCopy = old;
  }

  /**
   * `savedPlan: false` (0.15.0) starts from the plan the settings give, whatever plan was saved from the server: the
   * free-join and upgrade paths need the FREE plan, and SAIHM_TIER=FREE would not reach it past a saved plan.
   * `recallsCountAsShown: false` (0.17.0): see {@link SaihmProClientOpts.recallsCountAsShown}.
   */
  static bootFromEnv(boot: { savedPlan?: boolean; recallsCountAsShown?: boolean } = {}): SaihmProClient {
    // Unset => the hosted operator declared as this var's default in server.json.
    // Explicitly empty is still a configuration error, not an opt-in to the default.
    const endpoint =
      process.env.SAIHM_ENDPOINT_URL === undefined
        ? DEFAULT_ENDPOINT
        : process.env.SAIHM_ENDPOINT_URL;
    const auth = process.env.SAIHM_AUTH_HEADER;
    if (!endpoint)
      throw new Error(
        'SAIHM_ENDPOINT_URL is set but empty: set it to an endpoint URL, or leave it out for the default.' +
          // The join hint only where a join would start an identity: one already configured has nothing to join.
          (selfJoinWouldMint() ? setupHint() : ''),
      );
    // Validate here, not only in the constructor: boot can throw on a missing
    // identity long before a client is ever constructed, which silently masked a
    // malformed or plain-http endpoint behind the join hint. The endpoint is
    // never contacted either way, so this is a diagnostic fix — it reports the
    // misconfiguration the operator actually has.
    assertEndpointUrl(endpoint);
    // A STATE DIRECTORY WITH THE SHAPE OF A SECRET is refused before anything is written under it: this
    // server's own writers create it - relative to the working directory when it is relative, which in a
    // hosted agent is a repository checkout an agent may commit. The join and the export refuse it too.
    for (const name of ['SAIHM_HOME', 'SAIHM_STATE_DIR'] as const) {
      const v = process.env[name];
      if (v && pathHoldsIdentitySecret(v))
        throw new SaihmConfigError(
          `${name} holds what looks like a key, passphrase or token rather than a directory, so nothing is ` +
            `written there. Fix ${name}, then start a new session.`,
          'path',
        );
    }
    // A RELATIVE STATE DIRECTORY is refused next, for the reason above: this server's writers would create it under
    // the working directory. After the secret check, so a secret pasted there is refused as one, unshown.
    const relativeDir = relativeDirSetting();
    if (relativeDir !== null)
      throw new SaihmConfigError(relativeDirRefusal(relativeDir, 'start a new session'), 'path');
    // A SECRET IN A PLAN OR PAYMENT FIELD - the fields beside the secret ones in an install form - is
    // refused rather than sent to the endpoint as the tier or the payment method.
    for (const name of ['SAIHM_TIER', 'SAIHM_PAYMENT_METHOD'] as const) {
      const v = process.env[name];
      if (v && looksLikeIdentitySecret(v))
        throw new SaihmConfigError(
          `${name} holds what looks like a key, passphrase or token, so it is not sent. Fix ${name}, then ` +
            'start a new session.',
          'path',
        );
    }
    const id = resolveIdentityFromEnv();
    const optTier = id.tier;
    const optSeqPath = process.env.SAIHM_SEQ_STATE_PATH;
    const optRecallCachePath = process.env.SAIHM_RECALL_CACHE_PATH;
    const optPaymentMethod = id.paymentMethod;
    const optDiscoverySource = process.env.SAIHM_DISCOVERY_SOURCE;
    const optOldSignInAddress = process.env.SAIHM_OLD_SIGN_IN_ADDRESS;
    const opts: SaihmProClientOpts = {};
    if (optTier) opts.tier = optTier;
    if (optSeqPath) opts.seqStatePath = optSeqPath;
    // THE SERVER OPTS IN. This is the boot path of the MCP server, where the rollback guard is worth
    // having across restarts and where `~/.saihm` already holds this identity's key. Constructing
    // `SaihmProClient` directly does not reach here and writes nothing.
    opts.persistSeqState = true;
    // THE SERVER OPTS IN here too, and only here. Same boundary as the line above: this is the
    // process that performs erasures, so this is the process whose consumer has something to watch.
    opts.ensureErasureFeedDir = true;
    // THE SERVER OPTS IN to the recall cache too, by default for an identity booted from a key FILE: the
    // self-join default in SAIHM_HOME, or the one SAIHM_MASTER_SECRET_FILE names (0.14.3, a privacy-default
    // change: before, only the default file). The copy goes in SAIHM_HOME beside the sequence marks, wherever
    // the key file is. An identity token or an inline secret is how hosted and CI environments carry an
    // identity, often with a home that is not kept, so the cache stays off there unless
    // SAIHM_RECALL_CACHE_PATH names a file. SAIHM_RECALL_CACHE=0 turns it off in every case, an explicit
    // path included.
    // ONLY WHERE THAT FOLDER CAN BE WRITTEN: a copy that cannot be written fails the recall it belongs to, and a
    // key file kept elsewhere is how a container mounts a secret beside a home it does not let anyone write. There,
    // 0.14.2 kept no copy and recalled; so does this. Measured: such a recall failed EACCES with the copy on.
    // NOR WHERE THE HOME IS TEMPORARY OR KEPT FOR LATER JOBS (0.14.3 review): a hosted session or a CI runner, as the
    // join reads it (ephemeralHomeSignal). A self-hosted runner keeps its home for the next job, so a default copy there
    // would leave every recalled memory for jobs that never asked for it (encrypted from 0.16.0, but any job given the key
    // opens it). A path set on purpose is kept,
    // and SAIHM_EPHEMERAL_HOME=0 declares the home kept.
    const recallCacheOff = process.env.SAIHM_RECALL_CACHE === '0';
    const temporaryHome = ephemeralHomeSignal() !== null;
    if (!recallCacheOff && optRecallCachePath) opts.recallCachePath = optRecallCachePath;
    else if (!recallCacheOff && id.keyFile && !temporaryHome && dirCanBeWritten(dirname(defaultIdentityPath()))) opts.persistRecallCache = true;
    // NO COPY ON THIS DEVICE (0.17.0): then one in this process's memory, sealed, gone when it ends. A hosted session or an
    // identity token read every memory again at each search, each read counted; now it does so once a session.
    else opts.sessionRecallCopy = true;
    if (optPaymentMethod) opts.paymentMethod = optPaymentMethod;
    if (optDiscoverySource) opts.discoverySource = optDiscoverySource;
    if (optOldSignInAddress) opts.oldSignInAddress = optOldSignInAddress;
    // THE SERVER FOLLOWS THE PLAN THE ENDPOINT REPORTS (0.15.0): after a payment, a FREE client switches to the paid plan
    // at its next sign-in, with no settings to edit, and keeps it in SAIHM_HOME beside the sequence marks for the next
    // session. Where the plan would otherwise be FREE only: a paid SAIHM_TIER, or a token's paid plan, is kept as given.
    opts.detectPlan = true;
    opts.persistPlan = true;
    if (boot.savedPlan === false) opts.startFromSavedPlan = false;
    if (boot.recallsCountAsShown === false) opts.recallsCountAsShown = false;
    opts.tierSource = id.tierFrom === 'SAIHM_IDENTITY' ? 'identity' : id.tierFrom === 'default' ? 'default' : 'settings';
    // THE SERVER OPTS IN to keeping its sign-in between sessions (0.14.3), for the DEFAULT key file only: the token file
    // then sits beside the key that can mint any number of them. A key file elsewhere (a removable or encrypted volume,
    // a mounted secret), an identity token and an inline secret sign in once per session, as before; so does any
    // identity where the home is temporary or kept for later jobs, as for the recall copy above.
    if (process.env.SAIHM_SESSION_CACHE !== '0' && id.defaultKey && !temporaryHome) opts.persistSessionToken = true;
    // SAIHM_AUTH_HEADER is OPTIONAL. Unset => self-onboard from SAIHM_MASTER_SECRET_HEX +
    // SAIHM_PAYMENT_METHOD + SAIHM_TIER (paste-once). Set => used verbatim, no self-onboarding.
    try {
      const client = new SaihmProClient(endpoint, auth, id.master, opts);
      // NO UNENCRYPTED COPY OUTLIVES THIS START (0.16.0): the copy an older version kept under the default name is removed
      // now, whatever the copy setting, and the status says so (see `removeLegacyRecallCopy`). With the default copy on,
      // the constructor has done it already: what it did is kept unless this finds the old copy again.
      client.removeOldCopy(opts.recallCachePath);
      // SAIHM_RECALL_CACHE=0 LEAVES NO COPY OF AN EARLIER SESSION (0.18.0): nothing here would take an erased memory out of it.
      // The default one; a file SAIHM_RECALL_CACHE_PATH names is the user's to remove. When: see `leaveNoCopy`.
      if (recallCacheOff) client.unwantedCopy = defaultRecallCachePath(client.agentIdHashHex);
      // SAIHM_SESSION_CACHE=0 LEAVES NO SIGN-IN ON DISK (0.14.3 review 3): a sign-in an earlier session kept for this
      // identity stayed until it expired, though the setting says memory only. It is removed now, as the identity
      // loads - that one file, and only while it holds this package's sign-in for this agent ID; never the key.
      if (process.env.SAIHM_SESSION_CACHE === '0') client.discardKeptSignIn();
      return client;
    } finally {
      id.master.fill(0); // scrub the decoded master secret; the identity holds only derived material
    }
  }

  /** The file this identity's sign-in of one kind is kept in (see {@link defaultSessionTokenPath}). */
  private sessionFile(signIn: SignInKind): SessionTokenFile {
    return new SessionTokenFile(defaultSessionTokenPath(this.agentIdHashHex, signIn), () => ({
      signIn,
      endpoint: this.endpoint,
      agentIdHash: this.agentIdHashHex,
      tier: this.tier,
      paymentMethod: this.paymentMethod,
    }));
  }

  /** With SAIHM_RECALL_CACHE=0, the copy an earlier session may have kept, until {@link leaveNoCopy} has removed it. */
  private unwantedCopy: string | undefined;

  /**
   * Remove that copy, before the first request about memories (0.18.0). Not at a status alone: a program that only asks for
   * the status, as SHM's service does, may set `0` beside a client that keeps its copy in the same folder. That one would
   * then read every memory again after each start, from the plan's allowance.
   */
  private leaveNoCopy(): void {
    const path = this.unwantedCopy;
    if (path === undefined) return;
    this.unwantedCopy = undefined;
    const sealed = removeCopy(path);
    if (sealed !== null && this.oldDefaultCopy !== 'not-removed') this.oldDefaultCopy = sealed;
  }

  /** Remove the sign-ins this identity kept on this device, of either kind (see {@link SessionTokenFile.discard}). */
  private discardKeptSignIn(): void {
    for (const signIn of [2, 1] as const) this.sessionFile(signIn).discard();
  }

  /**
   * Say once, on the first recall, that this client is fetching every memory each time.
   *
   * The cache is deliberately off for an identity whose key did not come from a key file (an identity token, or an
   * inline secret: how hosted and CI environments carry one), and from 0.14.3 where the home is temporary or kept for
   * later jobs — the copy would outlive the session there, so it is not switched on for them. What was
   * missing is that nobody was TOLD: the difference is a recall that fetches only what changed against one that
   * fetches everything, and a subscriber had no way to know which one they were paying for.
   *
   * To stderr, never stdout: stdout carries the tool protocol, and a line written there corrupts it.
   *
   * Silent when the cache was turned off deliberately (`SAIHM_RECALL_CACHE=0`): someone who chose that does not
   * need telling, and a notice they cannot act on is noise that teaches them to ignore the next one.
   */
  private noticeIfRecallIsUncached(): void {
    if (this.saidRecallIsUncached || this.recallCache.cachePath !== undefined) return;
    this.saidRecallIsUncached = true;
    if (process.env.SAIHM_RECALL_CACHE === '0') return;
    const session = this.recallCache.configured; // a copy in this process alone, see `sessionRecallCopy`
    process.stderr.write(
      `saihm: ${session ? 'each session fetches every memory once, at its first search' : 'recall fetches every memory on each call here'}, ` +
      'because this identity keeps no local copy: it comes ' +
      'from an identity token or an inline secret, SAIHM_HOME cannot be written, or the home is temporary or kept ' +
      `for later jobs. To fetch only what has changed since the last ${session ? 'session' : 'recall'}, point SAIHM_RECALL_CACHE_PATH at a ` +
      'file you own; it keeps your memories encrypted under your key, in a file only you can read, once every client ' +
      'using that file runs SAIHM 0.16.0 or later. SAIHM_RECALL_CACHE=0 ' +
      'keeps it off and silences this.\n',
    );
  }

  /**
   * This device's turn to load (0.17.0): the session that loads holds a lease beside the copy, and the others, such as
   * those of sub-agents started together, wait for it and take each of its steps from the file (0.18.0). They wait as long
   * as steps come, and {@link LOAD_WAIT_MS} after the last one: then this session goes on without the lease, and is not
   * held up by it again. False when there is nothing left to do here: others read it all, or nobody waits for it any more.
   * A lease that cannot be made, or whose holder is gone, holds nobody up.
   */
  private async turnToLoad(load: MemoryLoad): Promise<boolean> {
    const lease = this.loadLease;
    if (lease === undefined || lease.refresh()) return true;
    try {
      mkdirSync(dirname(lease.path), { recursive: true, mode: 0o700 }); // as the first save would
    } catch {
      /* then there is no lease either */
    }
    for (let heard = Date.now(), seen: string | undefined; ; ) {
      const busy = lease.acquire() === 'busy';
      this.recallCache.takeIn();
      // Also what another call of this session has taken in meanwhile.
      if (seen !== this.recallCache.fileSeen) {
        [heard, seen] = [Date.now(), this.recallCache.fileSeen];
        this.dropRead(load);
      }
      if (!busy || load.queue.size === 0 || !load.wanted) return !busy && load.queue.size > 0 && load.wanted;
      if (Date.now() - heard > LOAD_WAIT_MS) {
        this.loadLease = undefined;
        return true;
      }
      await new Promise((r) => setTimeout(r, LOAD_POLL_MS));
    }
  }

  /** This client's public agent identifier (hex) = sha256(ML-DSA pubkey) = the JWT sub. */
  get agentIdHash(): string {
    return this.agentIdHashHex;
  }

  /**
   * `null` while sequence marks are persisting; otherwise a short token saying why they are not.
   *
   * Reported because the alternative is a security control that stops working without saying so.
   * When this is non-null the rollback guard still holds for the life of THIS process and no longer
   * survives a restart, which is a real reduction the operator is entitled to see. It is LOCAL - it
   * describes this machine's filesystem, never anything the endpoint said.
   */
  get seqStateDegraded(): string | null {
    return this.seq.degraded;
  }

  /**
   * What this start did with a recall copy an older version wrote unencrypted (0.16.0), or `null` when it found none:
   * `removed` or `not-removed` for the copy under the old default name, whose memories the encrypted copy has taken in
   * where one is kept (0.18.0), `resealed` or `not-resealed` for an old-format file at the copy's own path (an explicit
   * SAIHM_RECALL_CACHE_PATH), both in that order, comma-separated, when both apply. With SAIHM_RECALL_CACHE=0, `removed` or
   * `not-removed` also of the encrypted copy an earlier session kept under the default name (0.18.0), from the first
   * request about memories on. LOCAL, like the
   * agent ID: what this machine's filesystem did, never anything the endpoint said. Each part is from a closed set.
   */
  get oldRecallCopy(): string | null {
    const said = [this.oldDefaultCopy, this.recallCache.oldFormatFound].filter((p): p is OldRecallCopy => p != null).join(',');
    return said === '' ? null : said;
  }

  /**
   * True while sequence marks are still reaching disk. Read WITH `seqStateDegraded`, never inferred
   * from it: a degradation is not the same event as persistence stopping, and reporting a run as
   * memory-only while its marks are demonstrably on disk is a false statement in a security line.
   * A warning that is sometimes false is one a reader learns to skip, which costs the cases where it
   * is true - the concern the status renderer states in its own words directly above that line.
   */
  get seqStatePersisting(): boolean {
    return this.seq.persisting;
  }

  /** This client's PUBLIC identity record (hex) to publish so others can share TO this agent. */
  get identityRecord(): WireIdentityRecord {
    return encodeIdentityRecord(this.identity.identityRecord);
  }

  /**
   * Resolve the Authorization header for a request. In static-auth mode this is the configured
   * header. In self-onboard mode it returns a cached JWT, transparently minting/refreshing one
   * (single-flight) when none is cached or it is within 60s of expiry.
   */
  private async currentAuthHeader(): Promise<string> {
    if (this.staticAuthHeader) return this.staticAuthHeader;
    if (this.cachedJwt && Date.now() < this.cachedJwtRefreshAtMs) {
      return 'Bearer ' + this.cachedJwt;
    }
    if (!this.authInFlight) {
      this.authInFlight = this.signIn().finally(() => {
        this.authInFlight = null;
      });
    }
    return 'Bearer ' + (await this.authInFlight);
  }

  /**
   * A token for the next request: the one an earlier session on this device kept, while it is good for more than the
   * refresh margin (0.14.3), else a fresh sign-in, which is then kept for the next session. A kept token is used only
   * as {@link SessionTokenFile} reads one; whether it is still good is read from the token's own expiry.
   */
  private async signIn(): Promise<string> {
    const kept = this.keptSignInRefused ? undefined : this.sessionTokens?.read();
    // The one an older version kept here is not used (0.18.0), but it, too, says whose plan this key was on.
    const older = kept === undefined && this.sessionTokens !== undefined ? this.sessionFile(1).read() : undefined;
    if (older !== undefined) this.noteSlot(older);
    if (kept !== undefined) {
      this.noteSlot(kept); // an expired one too: the client that kept it may be one that saved no slot (before 0.17.0)
      const expMs = jwtExpMs(kept);
      if (expMs !== undefined && Date.now() < expMs - JWT_REFRESH_SKEW_MS) {
        this.holdToken(kept, expMs);
        return kept;
      }
    }
    const jwt = await this.signInOnPlan();
    this.keptSignInRefused = false;
    // Only a token whose expiry can be read: the next session could not tell whether any other is still good. Nor a FREE
    // one while an upgrade waits for its plan (0.15.0): the next session's first sign-in then finds the plan.
    if (jwtExpMs(jwt) !== undefined && !(this.detectPlan && this.tier === 'FREE' && this.sessionTokens !== undefined && this.upgradePending()))
      this.sessionTokens?.keep(jwt);
    return jwt;
  }

  /**
   * The endpoint refused the token in `header` (a 401): drop it here and from the file that kept it, if it still holds
   * that token, and make the next sign-in a fresh one.
   */
  private tokenRefused(header: string): void {
    this.cachedJwt = undefined;
    if (this.sessionTokens === undefined) return;
    this.keptSignInRefused = true;
    if (header.startsWith('Bearer ')) this.sessionTokens.drop(header.slice('Bearer '.length));
  }

  /**
   * Whose plan the key is on, as a paid sign-in says it: a slot carries the company's plan. Its owner renews it, no
   * checkout does. A FREE sign-in says nothing of the plan before it.
   */
  private noteSlot(jwt: string): void {
    if (this.tier !== 'FREE') this.onEnterpriseSlot = jwtEnterprisePlan(jwt) !== null;
  }

  /**
   * Hold `jwt` in memory until shortly before it expires. The skew is clamped to at most half the remaining life, so a
   * short-lived token still yields a positive cache window (otherwise every call would sign in again).
   *
   * A TOKEN JUST RECEIVED (`fresh`) IS TIMED BY ITS OWN LIFE (0.16.0): `exp` minus `iat`, both the server's, counted from
   * now on this computer's clock, so the refresh comes shortly before the token expires whatever this clock says. Timed
   * by `exp` against this clock, a clock ahead by most of the token's life refreshed at once, on every call (an hour
   * ahead: a sign-in per call, which met the edge's sign-in limit), and a clock behind kept an expired token until the
   * endpoint refused it. A pooled token shorter than an hour is refreshed before it expires the same way. A token with
   * no `iat`, and one kept from an earlier session (whose arrival time is not known here), are timed by `exp`, as before.
   */
  private holdToken(jwt: string, expMs: number, fresh = false): void {
    this.cachedJwt = jwt;
    this.noteSlot(jwt);
    const now = Date.now();
    const life = fresh ? jwtLifeMs(jwt) : undefined;
    const until = life === undefined ? expMs : now + life;
    const skew = Math.min(JWT_REFRESH_SKEW_MS, Math.max(0, Math.floor((until - now) / 2)));
    this.cachedJwtRefreshAtMs = until - skew;
  }

  /**
   * A number from the service, signed for `purpose`: what a sign-in, a checkout and a free start send with it (0.18.0). The
   * signature covers the address this client calls, the purpose, the agent, the number and the hash of the agent's own
   * encryption key. An address that offers no such number is refused by name, with nothing signed; at the one address named
   * for it, the number alone is signed, as versions before 0.18.0 do.
   */
  private async signedNumber(purpose: SignInPurpose): Promise<SignedNumber> {
    const address = originOf(this.onboardBase);
    const old = address === this.oldSignInAt;
    let ch: Record<string, unknown>;
    try {
      ch = await this.onboardFetch<Record<string, unknown>>(
        this.onboardBase + '/api/onboard/challenge' + (old ? '' : '?v=2'),
        { method: 'GET' },
      );
    } catch (e) {
      if (!old && e instanceof SaihmEndpointError && SIGN_IN_NOT_OFFERED.has(e.status)) throw addressNotTaken(e.status, 'sign_in_not_offered', address);
      throw e;
    }
    if (!old && ch?.v !== 2) throw addressNotTaken(502, 'sign_in_not_offered', address);
    const nonce = ch.nonce;
    if (typeof nonce !== 'string' || nonce.length === 0) {
      throw new SaihmEndpointError(
        502,
        purpose === 'checkout' ? 'checkout_no_nonce' : 'onboard_no_nonce',
        'onboard challenge returned no nonce',
      );
    }
    let number: Uint8Array;
    try {
      number = signInNumber(nonce); // fail HERE on anything else, before anything is signed
    } catch {
      throw new SaihmEndpointError(
        502,
        purpose === 'checkout' ? 'checkout_bad_nonce' : 'onboard_bad_nonce',
        'onboard challenge nonce is not 32 bytes in hex',
      );
    }
    if (old) return { nonce, signature: toHex(signChallenge(this.identity.mldsaSecretKey, number)) };
    const key = createHash('sha256').update(this.identity.mlkemPubKey).digest('hex');
    const text = signInText({ address, purpose, agent: this.agentIdHashHex, number: nonce, key });
    return { nonce, signature: signText(this.identity.mldsaSecretKey, text, SIGN_IN_CONTEXT), v: 2, aud: address, key };
  }

  /**
   * Mint a fresh subscriber JWT: GET a challenge nonce, sign it with this identity's ML-DSA secret
   * key ({@link signedNumber}), and POST {pubkey, nonce, signature, tier, paymentMethod} to `/api/onboard`. The endpoint
   * verifies the signature + an active subscription and returns a short-lived JWT, which is cached
   * with its decoded expiry. The master secret / secret key never leave this process.
   */
  private async onboard(probe = false): Promise<{ jwt: string; paid: PaidPlan | undefined }> {
    const base = this.onboardBase;
    // Only a FREE onboard's answer reports a paid plan (0.15.0): its success, or its refusal for want of a free plan. A
    // PROBE is a FREE onboard made only to read that, whatever plan this client is on; its sign-in is not used.
    const free = probe || this.tier === 'FREE';
    const signed = await this.signedNumber('sign-in');
    // What a refusal said about the plan, read by the callback and kept beside the error (see onboardRefusals).
    const seen: { refusal?: { reason: 'no_free_entitlement' | 'no_active_subscription' | undefined; paid: PaidPlan | undefined } } = {};
    let out: { jwt?: unknown; paid?: unknown };
    try {
      out = await this.onboardFetch<{ jwt?: unknown; paid?: unknown }>(
        base + '/api/onboard',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            pubkey: toHex(this.identity.mldsaPubKey),
            ...signed,
            tier: probe ? 'FREE' : this.tier,
            paymentMethod: probe ? undefined : this.paymentMethod,
            ...(this.discoverySource ? { source: this.discoverySource } : {}),
          }),
        },
        (status, body) => {
          if (status !== 401 || body.error !== 'verification_failed') return;
          const reason = body.reason === 'no_free_entitlement' || body.reason === 'no_active_subscription' ? body.reason : undefined;
          seen.refusal = { reason, paid: free && reason === 'no_free_entitlement' ? paidPlanOf(body.paid) : undefined };
        },
      );
    } catch (e) {
      if (seen.refusal !== undefined && e instanceof SaihmEndpointError) onboardRefusals.set(e, seen.refusal);
      throw e;
    }
    if (typeof out.jwt !== 'string' || out.jwt.length === 0) {
      throw new SaihmEndpointError(
        502,
        'onboard_no_jwt',
        'onboard did not return a JWT',
      );
    }
    // Schedule proactive refresh BEFORE expiry. Honor the token's own `exp`; for an opaque token assume
    // a short conservative TTL.
    if (!probe) this.holdToken(out.jwt, jwtExpMs(out.jwt) ?? Date.now() + OPAQUE_TOKEN_TTL_MS, true);
    return { jwt: out.jwt, paid: free ? paidPlanOf(out.paid) : undefined };
  }

  /**
   * A fresh sign-in that follows the plan the endpoint reports (0.15.0; see {@link SaihmProClientOpts.detectPlan}).
   * Without that, it is one onboard on the plan given. With it, the plan changes at most twice per sign-in, each change
   * costs one onboard, and nothing here waits or polls:
   * - a plan found from the server, saved or switched to here, that the endpoint refuses for want of an active
   *   subscription has LAPSED or CHANGED (a plan or payment-provider change, a renewal gap, a store error): the client
   *   goes back to the plan it was given (FREE: a found plan applies only there), removes the saved plan, and signs in
   *   once on FREE, whose answer may name the new plan (not the refused plan on the same payment method, for
   *   {@link PLAN_REFUSAL_HOLD_MS}), or say that the plan ended ({@link onboardFollowingPlan}); with no free plan,
   *   `plan_inactive` until a sign-in succeeds ({@link planInactive});
   * - settings, or an identity token, that name a refused plan are kept, and the error says which plan the key has, or
   *   how to renew the one that ended ({@link givenPlanRefused});
   * - a FREE answer, or a FREE refusal for want of a free plan, that names a paid plan switches to it
   *   ({@link switchToPaidPlan}).
   */
  private async signInOnPlan(): Promise<string> {
    const jwt = await this.signInFollowingPlan();
    // ON THE FREE PLAN NOW: no hold outlasts the scheduled refresh of the sign-in just held (0.15.0 review 2). That
    // refresh time comes from the token's own expiry; the hold is counted on this computer's clock. Timed by `exp`
    // against this clock (0.15.0), a clock ahead of the server's by more than the few minutes between the hold's end and
    // that refresh put the first refresh inside the hold, and a plan back in force waited a second token period; from
    // 0.16.0 a fresh token is timed by its own life on this clock (see `holdToken`), so the two agree. Only a token's own
    // expiry ends a hold early: a token without one is refreshed on this clock after a short assumed life, and a refresh
    // time already past is no refresh at all, so in both cases each sign-in during the hold still costs one onboard, not
    // two.
    // KEPT AT A MEASURED COST (0.15.0 review 3): where that refresh comes less than 50 minutes after the refusal (a token
    // life of 50 minutes or less; before 0.16.0 also, with an hour's token, this clock more than 9 minutes ahead), a server that names a
    // plan and refuses it is asked again at every refresh, one extra onboard per sign-in at most. A floor under the
    // hold, or a hold cut only once, asks less often but skips a refresh at which a plan back in force would be taken,
    // so a fast clock would again cost a paying customer a token period or more.
    const refreshAt = this.cachedJwtRefreshAtMs;
    if (this.tier === 'FREE' && jwtExpMs(jwt) !== undefined && refreshAt > Date.now())
      for (const [key, until] of this.planHolds) if (refreshAt < until) this.planHolds.set(key, refreshAt);
    return jwt;
  }

  /** Hold `tier` on `paymentMethod`, whose paid sign-in was refused just now for want of a subscription (0.15.0). */
  private holdPlan(tier: string, paymentMethod: string | undefined): void {
    this.planHolds.set(heldPlanKey(tier, paymentMethod), Date.now() + PLAN_REFUSAL_HOLD_MS);
  }

  /** {@link signInOnPlan}'s sign-in, before what a success settles. */
  private async signInFollowingPlan(): Promise<string> {
    let jwt: string;
    try {
      jwt = await this.onboardFollowingPlan();
    } catch (e) {
      // The FREE plan is never refused for want of a subscription: an answer that says so is passed on, with no guess.
      if (!onboardRefusedFor(e, 'no_active_subscription') || this.tier === 'FREE') throw e;
      if (this.tierSource !== 'server') throw await this.givenPlanRefused();
      // THE PLAN FOUND FROM THE SERVER was refused: back to the plan given, FREE, whose answer says what the key has now.
      this.refusedPlan = this.refusedNow();
      this.holdPlan(this.tier ?? '', this.paymentMethod);
      this.tier = this.givenPlan.tier;
      this.paymentMethod = this.givenPlan.paymentMethod;
      this.tierSource = this.givenPlan.source;
      this.planFile?.discard();
      return this.signInFollowingPlan();
    }
    // Signed in on a paid plan: nothing said of a plan refused before is still so.
    if (this.tier !== 'FREE') {
      this.refusedPlan = undefined;
      this.planNote = undefined;
      // Saved when this plan is a slot and the file does not say so, or is none and the file says it is. Another plan saved
      // there stays: another client on this home is on it.
      const [now, saved] = [this.planNow(), this.planFile?.read()];
      const theirs = saved !== undefined && (saved.tier !== now.tier || saved.paymentMethod !== now.paymentMethod);
      if (!theirs && this.planFile !== undefined && this.planFile.onSlot(now) !== this.onEnterpriseSlot)
        this.planFile.keep(now, undefined, this.onEnterpriseSlot);
    }
    return jwt;
  }

  /** The plan this client is on, as {@link PlanFile} takes one. */
  private planNow(): PaidPlan {
    return { tier: this.tier ?? '', paymentMethod: this.paymentMethod ?? '' };
  }

  /**
   * The plan this client is on, just refused for want of an active subscription, before any answer says that it ended.
   * Whether it was a company's slot: from this session's sign-in, or saved by an earlier one ({@link PlanFile}).
   */
  private refusedNow(): RefusedPlan {
    return { tier: this.tier, paymentMethod: this.paymentMethod, slot: this.onEnterpriseSlot, ended: false };
  }

  /** What is said of `plan` once it is known to have ended: see {@link endedPlanSaid}. */
  private endedPlan(plan: RefusedPlan, brief = false): string {
    return endedPlanSaid(plan, this.tierSource, this.agentIdHashHex, brief);
  }

  /**
   * A plan was refused for want of an active subscription on a key with no free plan to fall back to (0.15.0): `said` of
   * it, in the note and in every sign-in until one succeeds. Returns the error to throw.
   */
  private planInactive(said: string): SaihmEndpointError {
    this.planNote = planInactiveSaid(said);
    return new SaihmEndpointError(401, 'plan_inactive', this.planNote);
  }

  /**
   * The settings, or an identity token, name a paid plan the endpoint refused for want of an active subscription (0.15.0).
   * It is never overridden: the client stays on that plan. At most once an hour per process, one FREE onboard asks which
   * plan the key has, and what it answers is said for that hour. Another plan, or the same plan on another payment method
   * (0.15.0 review), is named, with the way to it (SAIHM_TIER=FREE, which works with self-join off too; 0.18.0); this very plan is reported and refused, and that is said; no plan, and
   * the plan ended or was not found, and the error says how to renew it ({@link endedPlanSaid}). ONLY AN ANSWER SAYS SO
   * (0.17.0): with none, or in a client that does not follow the plan, nothing says that the plan ended, and the next
   * refusal asks again. For a token too, which was told "ended" while its key had another plan. Returns the error to throw.
   */
  private async givenPlanRefused(): Promise<SaihmEndpointError> {
    if (this.detectPlan && Date.now() - this.lastFreeProbeAt >= FREE_PROBE_INTERVAL_MS) {
      this.refusedPlan = undefined;
      this.planNote = undefined;
      try {
        const paid = await this.paidPlanOnKey('unanswered');
        this.lastFreeProbeAt = Date.now();
        if (paid === undefined) this.refusedPlan = { ...this.refusedNow(), ended: true };
        else this.planNote = this.planOnKeyNote(paid);
      } catch {
        /* no answer: not known, and asked again at the next refusal */
      }
    }
    const said =
      this.planNote !== undefined
        ? `SAIHM could not sign in (verification_failed: no_active_subscription). ${this.planNote}`
        : `SAIHM cannot sign in (no_active_subscription): ${this.refusedPlan?.ended ? this.endedPlan(this.refusedPlan) : PLAN_NOT_KNOWN}`;
    return new SaihmEndpointError(401, 'verification_failed', said);
  }

  /** What is said of the plan `paid` that a FREE answer names, where the settings or a token name a refused one (0.15.0). */
  private planOnKeyNote(paid: PaidPlan): string {
    if (paid.tier === this.tier && paid.paymentMethod === this.paymentMethod) return asSentence(reportedPlanSaid(paid.tier));
    // A token carries its plan whatever is unset here: FREE beside it is what lets the plan be found (0.17.0).
    if (this.tierSource === 'identity')
      return `This key's plan is ${paid.tier} by ${paid.paymentMethod}, not the one SAIHM_IDENTITY carries. Set SAIHM_TIER=FREE beside it, and SAIHM finds the plan.`;
    if (paid.tier !== this.tier) {
      const shown = this.tier === undefined ? null : displayablePlan(this.tier);
      return (
        `This key's plan is ${paid.tier}, but your settings say ${shown ?? 'another plan'}. ` +
        'Set SAIHM_TIER to FREE, and SAIHM finds the plan.'
      );
    }
    // The plan is right and the payment method is not: the method is named, from the closed set. The settings' own method
    // is not shown.
    return (
      `This key's ${paid.tier} plan is paid through ${paid.paymentMethod}: set SAIHM_PAYMENT_METHOD to ` +
      `${paid.paymentMethod}, or SAIHM_TIER to FREE, and SAIHM finds the plan.`
    );
  }

  /**
   * The plan a join finds before it starts the free activation (0.16.0): the plan saved from the server, else the paid
   * plan ONE FREE onboard reports, saved when found. Undefined when neither names one, which does not prove the key has
   * none (see `paidPlanOnKey`). With no saved-plan file (a client not built by `bootFromEnv`), only the onboard is asked.
   */
  async planBeforeJoin(): Promise<PaidPlan | undefined> {
    const saved = this.planFile?.read();
    if (saved !== undefined) return saved;
    const paid = await this.paidPlanOnKey();
    if (paid !== undefined) this.planFile?.keep(paid);
    return paid;
  }

  /**
   * The paid plan this key holds, as ONE FREE onboard reports it (0.15.0), whatever plan this client is on; its sign-in
   * is not used. Best effort: undefined when the answer names no plan or the onboard fails in any way, and never retried
   * here. The endpoint names only a plan paid through a payment provider (never a stablecoin plan), and only when its
   * lookup answers in time, so undefined does not prove the key has no plan. `throws` for {@link requestUpgradeUrl}: the
   * sign-in `limit` (429) is thrown instead, or `unanswered`, every failure but the refusal for want of a free plan.
   */
  private async paidPlanOnKey(throws?: 'limit' | 'unanswered'): Promise<PaidPlan | undefined> {
    try {
      return (await this.onboard(true)).paid;
    } catch (e) {
      const refused = e instanceof SaihmEndpointError ? onboardRefusals.get(e) : undefined;
      if (throws === 'limit' && e instanceof SaihmEndpointError && e.status === 429) throw e;
      if (throws === 'unanswered' && refused?.reason !== 'no_free_entitlement') throw e;
      return refused?.paid;
    }
  }

  /**
   * One onboard on the current plan, and a switch when its FREE answer names a paid plan this client may take. A FREE
   * answer that switches nothing SETTLES WHAT IS SAID OF A PLAN REFUSED BEFORE IT (0.17.0), whenever it comes: a plan it
   * still names is reported and refused; one it does not name has ended, and is kept as ended for the next session.
   */
  private async onboardFollowingPlan(): Promise<string> {
    let jwt: string | undefined;
    let paid: PaidPlan | undefined;
    let refused: SaihmEndpointError | undefined;
    try {
      ({ jwt, paid } = await this.onboard());
    } catch (e) {
      if (!onboardRefusedFor(e, 'no_free_entitlement')) throw e;
      refused = e as SaihmEndpointError;
      paid = onboardRefusals.get(refused)?.paid;
    }
    if (this.tier === 'FREE') this.planNamed = paid !== undefined;
    if (paid !== undefined && this.mayTakePlan(paid)) return this.switchToPaidPlan(paid, jwt);
    const plan = this.tier === 'FREE' ? this.refusedPlan : undefined;
    if (plan !== undefined) {
      if (paid === undefined && !plan.ended)
        this.planFile?.keep({ tier: plan.tier ?? '', paymentMethod: plan.paymentMethod ?? '' }, plan.slot ? 'slot' : 'plan');
      plan.ended = paid === undefined;
      if (jwt === undefined) throw this.planInactive(paid === undefined ? this.endedPlan(plan) : reportedPlanSaid(paid.tier));
      this.planNote = paid === undefined ? planLapsedNote(this.endedPlan(plan)) : reportedPlanNote(paid.tier);
    }
    if (jwt === undefined) throw refused;
    return jwt;
  }

  /**
   * Whether this client takes the paid plan a FREE answer named: only while it follows the plan and is FREE (a paid
   * SAIHM_TIER, or a token's paid plan, never switches), and not a plan, on that payment method, still held after its
   * paid sign-in was refused ({@link planHolds}).
   */
  private mayTakePlan(paid: PaidPlan): boolean {
    const heldUntil = this.planHolds.get(heldPlanKey(paid.tier, paid.paymentMethod));
    return this.detectPlan && this.tier === 'FREE' && (heldUntil === undefined || Date.now() >= heldUntil);
  }

  /**
   * Switch to `paid`, which a FREE answer named (0.15.0): set it in this process, save it, and sign in on it at once.
   * That one paid onboard is the only extra one, and its own answer is not read for a plan. `freeJwt` is the FREE
   * sign-in this client already holds, or undefined when the FREE onboard was refused for want of a free plan.
   * - Refused for want of an active subscription: the endpoint does not hold the plan its answer named. Back to the
   *   plan before, the saved plan removed and that plan, on that payment method, not taken again for the hold; the FREE
   *   sign-in is kept, or, with none, the caller meets `plan_inactive` (the key has no free plan: a free join is not
   *   what waits, so the free refusal's own words would mislead).
   * - Any other failure: back to FREE for now with the FREE sign-in, the saved plan kept, and the next sign-in (within
   *   the hour) tries again. With no FREE sign-in (the free plan was refused), the plan stays, so the next sign-in is one
   *   onboard on it, not two.
   */
  private async switchToPaidPlan(paid: PaidPlan, freeJwt: string | undefined): Promise<string> {
    const before = { tier: this.tier, paymentMethod: this.paymentMethod, source: this.tierSource };
    const restore = (): void => {
      this.tier = before.tier;
      this.paymentMethod = before.paymentMethod;
      this.tierSource = before.source;
    };
    this.tier = paid.tier;
    this.paymentMethod = paid.paymentMethod;
    this.tierSource = 'server';
    this.planNote = undefined;
    this.refusedPlan = undefined; // a plan is found
    this.planFile?.keep(paid);
    try {
      const { jwt } = await this.onboard();
      try {
        unlinkSync(defaultUpgradePendingPath(this.agentIdHashHex)); // the plan is found: sign-ins are kept again
      } catch {
        /* none was pending */
      }
      return jwt;
    } catch (e) {
      if (onboardRefusedFor(e, 'no_active_subscription')) {
        this.refusedPlan = this.refusedNow();
        this.holdPlan(paid.tier, paid.paymentMethod);
        this.planFile?.discard();
        restore();
        if (freeJwt === undefined) throw this.planInactive(reportedPlanSaid(paid.tier));
        this.planNote = reportedPlanNote(paid.tier);
        return freeJwt;
      }
      if (freeJwt === undefined) throw e;
      restore();
      this.planNote = `SAIHM found this key's ${paid.tier} plan but could not switch to it just now. It tries again within the hour.`;
      return freeJwt;
    }
  }

  /**
   * After `upgrade` prints a checkout link (0.15.0): remove the sign-in this identity kept on this device, and keep no
   * FREE sign-in here for a day or until a plan is found, so the first sign-in of the next session is a fresh one,
   * whose answer names the plan once it is paid: "restart it" switches a client on this device at once. Nothing waits
   * for the payment. Never throws.
   */
  markUpgradePending(): void {
    const marker = defaultUpgradePendingPath(this.agentIdHashHex);
    try {
      mkdirSync(dirname(defaultIdentityPath()), { recursive: true, mode: 0o700 });
      // NEVER WRITTEN THROUGH ITS NAME (0.15.0 review): the name is predictable (the agent ID is public) and sits
      // beside the key file, in a folder another user of the group may write, and writing to a path follows a link
      // planted there: planted as a link to the key file, the marker emptied the key, and with it the identity and
      // every memory. A new file, created here and nowhere else (`wx` refuses any name that exists, a link included),
      // renamed over the marker's name: the rename replaces that name itself, never a file a link at it points to.
      const tmp = `${marker}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, '', { mode: 0o600, flag: 'wx' });
      try {
        replaceFile(tmp, marker);
      } catch (e) {
        try {
          unlinkSync(tmp); // `wx` proves this process made it: only this exact name is removed
        } catch {
          /* already gone */
        }
        throw e;
      }
    } catch {
      /* a folder that cannot be written: a kept FREE sign-in may delay the switch until it expires, within the hour */
    }
    this.discardKeptSignIn();
  }

  /**
   * A FREE sign-in is not kept while an upgrade printed on this device in the last day waits for its plan (0.15.0): a
   * marker that is a regular file of this user's with one name, not a link, not a second name for another file (0.15.0
   * review 2, as {@link PlanFile} reads its file) and not another user's file, which could hold sign-ins back for a day.
   */
  private upgradePending(): boolean {
    try {
      const st = lstatSync(defaultUpgradePendingPath(this.agentIdHashHex));
      if (!st.isFile() || st.nlink !== 1 || Date.now() - st.mtimeMs >= UPGRADE_PENDING_MS) return false;
      const uid = process.getuid?.();
      return uid === undefined || st.uid === uid;
    } catch {
      return false;
    }
  }

  /**
   * The plan this client signs in on and where it came from (0.15.0), with a note after a plan lapsed or a switch did not
   * complete; undefined with a static `authHeader`, which signs in to nothing. `tier` is as configured: a reader shows it
   * through `displayablePlan`, since SAIHM_TIER is typed by hand.
   */
  /**
   * The company Enterprise plan this client's current sign-in is on (0.16.0), read from its token's `pool` claim: null
   * when the sign-in has none, or there is no sign-in yet (a static auth header never has one). See `jwtEnterprisePlan`.
   */
  get enterprisePlan(): { periodEnd: string | null } | null {
    return this.cachedJwt === undefined ? null : jwtEnterprisePlan(this.cachedJwt);
  }

  get plan(): { tier: string | undefined; source: PlanSource; note: string | undefined } | undefined {
    if (this.staticAuthHeader) return undefined;
    return { tier: this.tier, source: this.tierSource, note: this.planNote };
  }

  /**
   * How much of the plan's allowance is used, as the service last said it in this session (0.18.0): it says so with a save,
   * a read of one memory and a share, and by refusing one. Null for a kind it has said nothing of on the plan in use now.
   * A search and `loadAll` count too, and their answers do not say how much, so a number here can be out of date.
   */
  get allowance(): Readonly<Record<AllowanceKind, AllowanceUse | null>> {
    const said = (kind: AllowanceKind): AllowanceUse | null => {
      const s = this.allowanceSaid.get(kind);
      return s === undefined || s.tier !== this.tier ? null : { used: s.used, limit: s.limit, usedUp: s.usedUp };
    };
    return { saves: said('saves'), reads: said('reads'), shares: said('shares') };
  }

  /**
   * Self-serve operator join: request a Stripe HOSTED-checkout URL to subscribe THIS identity at the
   * configured tier (`SAIHM_TIER`). Open the URL in a browser to pay; afterwards the client
   * self-onboards on the next run. Only the PUBLIC key is sent; the master secret never leaves here.
   */
  async requestCheckoutUrl(): Promise<string> {
    if (this.tier === undefined) {
      throw new SaihmEndpointError(
        0,
        'no_tier',
        'join requires a tier (set SAIHM_TIER)',
      );
    }
    // FREE IS NOT BOUGHT (0.16.0). With SAIHM_TIER unset the self-join default makes the plan FREE, and a checkout for
    // FREE was sent and refused 400 `bad_tier`, which named none of the routes that work. Refused here instead, before
    // any request, with each route: the free plan, a card, stablecoin, and a company Enterprise plan.
    if (this.tier === 'FREE') throw new SaihmEndpointError(0, 'not_paid_tier', JOIN_ON_FREE_TEXT);
    return this.checkoutUrlForTier(this.tier);
  }

  /**
   * Upgrade, or renew: request a Stripe HOSTED-checkout URL to subscribe THIS SAME sovereign identity to a paid MONTHLY
   * tier (default `PRO`). It attaches billing to the SAME ML-DSA key, so `agentIdHash` is unchanged and every existing
   * memory persists — no migration, no re-onboard. After payment, a client that follows the plan (0.15.0) finds it at its
   * next sign-in. It refuses anything but a monthly subscription tier it sells. Only the PUBLIC key is sent; the master
   * secret never leaves here.
   *
   * PURCHASE SAFETY (0.15.0): before asking for a checkout, ONE FREE onboard asks whether the key already holds a paid
   * plan, and a key that does is refused with `already_subscribed` and no checkout: since 0.15.0 nothing changes in the
   * settings after paying, so running `upgrade` again is a normal thing to do. The check fails open: when that onboard
   * fails, the checkout is requested as before, with no second onboard. NOT ON A SIGN-IN LIMIT (429, 0.15.0 review):
   * runs close together are what meet it, and they are the case this check is for, so the limit's own error stops the
   * upgrade with no checkout, and a run after the wait checks again. It runs after the local checks, so a refused tier
   * still costs no network. A server that makes the same check when the checkout is requested refuses with 409
   * `already_subscribed` and the plan, which reads the same as this refusal ({@link checkoutUrlForTier}).
   *
   * A CLIENT ON A PAID PLAN, from its settings or an identity token, RENEWS HERE TOO (0.17.0). It was refused whatever that
   * plan's state, and the settings the join page gives name one, so the customer whose plan had ended was sent to a
   * command that never worked for them. That plan must be known to have ended first ({@link givenPlanEnded}), and here a
   * FREE onboard that FAILS stops the upgrade. An answer that names no plan does not: the endpoint leaves the plan out when
   * its own lookup is late, there and again at the checkout, and a key that holds ANOTHER plan than the settings name can
   * then buy a second one, as a client on the free plan always could.
   * With a static `authHeader`, or no tier at all, there is no plan to ask about: `not_free_tier`, before any request.
   */
  async requestUpgradeUrl(targetTier: string = 'PRO'): Promise<string> {
    const onPaidPlan = this.tier !== 'FREE';
    if (onPaidPlan && (this.tier === undefined || this.staticAuthHeader !== undefined)) {
      throw new SaihmEndpointError(
        0,
        'not_free_tier',
        'requestUpgradeUrl is the FREE->paid upgrade path (set SAIHM_TIER=FREE); a paid identity uses requestCheckoutUrl',
      );
    }
    const target = targetTier.trim();
    if (!SELF_SERVE_UPGRADE_TIERS.has(target)) {
      throw new SaihmEndpointError(
        0,
        'bad_upgrade_tier',
        `upgrade target must be a monthly paid tier (${[...SELF_SERVE_UPGRADE_TIERS].join(', ')}); got '${targetTier}'` +
          (MONTHLY_PAID_TIERS.has(target) ? `. ${ENTERPRISE_ROUTE}` : ''),
      );
    }
    if (onPaidPlan) await this.givenPlanEnded();
    const paid = await this.paidPlanOnKey(onPaidPlan ? 'unanswered' : 'limit');
    if (paid !== undefined) throw await this.alreadyHeld(paid.tier, paid.paymentMethod);
    return this.checkoutUrlForTier(target);
  }

  /** The refusal of a second plan for a key that holds `tier`, paid through `paymentMethod` (0.15.0): see {@link heldPlanText}. */
  private async alreadyHeld(tier: string, paymentMethod: string | undefined): Promise<SaihmEndpointError> {
    return new SaihmEndpointError(409, 'already_subscribed', heldPlanText(tier, await this.portalLoginUrl(paymentMethod)));
  }

  /**
   * Resolves only when the paid plan this client was given has ended (0.17.0), as ONE onboard on it says: refused for want
   * of an active subscription. Still active, it is refused as held; any other failure is thrown as it came. A plan paid in
   * stablecoin is refused before any request: no answer this client can get says whether it is active.
   */
  private async givenPlanEnded(): Promise<void> {
    if ((this.paymentMethod ?? '').trim().toLowerCase() === 'stablecoin')
      throw new SaihmEndpointError(0, 'plan_not_checked', STABLECOIN_UPGRADE_TEXT);
    try {
      await this.onboard();
    } catch (e) {
      if (onboardRefusedFor(e, 'no_active_subscription')) return;
      throw e;
    }
    throw await this.alreadyHeld(displayablePlan(this.tier ?? '') ?? 'a paid plan', this.paymentMethod);
  }

  /**
   * The billing portal's sign-in page, as the service's checkout settings name it (0.16.0), for a refusal that sends a
   * buyer there; undefined - and the address is named instead - when the settings cannot be read, name none, or name one
   * that is not a plain https address of at most {@link MAX_PORTAL_URL_CHARS} characters (no query, fragment, space or
   * control character, so it renders whole and cannot carry text of its own). Asked only when such a refusal is made, and
   * only for a plan paid through Stripe, whose page it is (0.18.0).
   */
  private async portalLoginUrl(paymentMethod: string | undefined): Promise<string | undefined> {
    if (paymentMethod !== 'stripe') return undefined;
    try {
      const cfg = await this.onboardFetch<{ portalLoginUrl?: unknown }>(this.onboardBase + '/api/stripe/config', { method: 'GET' });
      const u = cfg.portalLoginUrl;
      if (typeof u !== 'string' || u.length > MAX_PORTAL_URL_CHARS || !/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~\/-]*)?$/.test(u)) return undefined;
      return new URL(u).protocol === 'https:' ? u : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Shared checkout-URL request for a given billing `tier`, bound to THIS identity. Proof-of-possession:
   * `/api/stripe/checkout` requires a fresh server nonce signed by THIS identity's ML-DSA secret key (the
   * same gate `/api/onboard` uses), proving we hold the private key for the `mldsaPubKey` we send —
   * without it the route 401s. Underpins both {@link requestCheckoutUrl} and {@link requestUpgradeUrl}.
   */
  private async checkoutUrlForTier(tier: string): Promise<string> {
    const signed = await this.signedNumber('checkout');
    // A server that refuses a second checkout for a key that already pays answers 409 `already_subscribed` with the plan
    // (0.15.0 review 2): said as the check before the checkout says it, the plan named only from the closed set, and the
    // server's own words not shown.
    const refused: { held?: { tier: string | undefined; paymentMethod: string | undefined; reason: string; enterprise: boolean } } = {};
    let out: { url?: unknown };
    try {
      out = await this.onboardFetch<{ url?: unknown }>(
        this.onboardBase + '/api/stripe/checkout',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            tier,
            mldsaPubKey: toHex(this.identity.mldsaPubKey),
            ...signed,
            uiMode: 'hosted',
          }),
        },
        (status, body) => {
          if (status === 409 && body.error === 'already_subscribed')
            refused.held = {
              tier: typeof body.tier === 'string' && PAID_PLAN_TIERS.includes(body.tier) ? body.tier : undefined,
              paymentMethod: body.paymentMethod === 'stripe' ? 'stripe' : undefined,
              reason: typeof body.reason === 'string' ? body.reason : '',
              // An Enterprise key's refusal carries a reason and no tier (0.16.0); a plan bought with the key, its tier.
              enterprise: body.tier === undefined && typeof body.reason === 'string',
            };
        },
      );
    } catch (e) {
      if (refused.held === undefined || !(e instanceof SaihmEndpointError) || e.status !== 409) throw e;
      const { tier: held, paymentMethod, reason, enterprise } = refused.held;
      const said = HELD_PLAN_REASONS.find(([opening]) => reason.startsWith(opening))?.[1];
      const portal = enterprise ? undefined : await this.portalLoginUrl(paymentMethod);
      throw new SaihmEndpointError(
        409,
        'already_subscribed',
        enterprise ? ENTERPRISE_KEY_REFUSAL : held !== undefined && said !== undefined ? said(held, portal) : alreadySubscribedText(held, portal),
      );
    }
    if (typeof out.url !== 'string' || !out.url.startsWith('https://')) {
      throw new SaihmEndpointError(
        502,
        'checkout_no_url',
        'checkout did not return a hosted URL',
      );
    }
    return out.url;
  }

  /**
   * ONE-TIME FREE-tier onboarding via an OAuth-provider DEVICE FLOW (RFC 8628), bridge-proxied.
   *
   * Proves a real, Sybil-resistant human identity and binds it to THIS sovereign ML-DSA key so the
   * operator can write a durable FREE entitlement — WITHOUT this client ever holding the provider's
   * OAuth token (the device flow runs server-side on the bridge; the token is server-ephemeral). One
   * ML-DSA-signed challenge nonce is BOTH the proof-of-key-possession AND the identity-binding nonce:
   * it ties the provider identity to `agentIdHash` in a single, single-use step.
   *
   * Flow: `POST /api/free-onboard/start {pubkey, provider}` -> `{flowId, userCode, verificationUri, …}`;
   * surface the prompt to the human (open the URL, enter the code); then poll
   * `POST /api/free-onboard/claim {flowId, pubkey, nonce, signature}` until the bridge reports
   * `granted` (human authorized + Sybil gate admitted). After this resolves the entitlement is durable
   * (`endEpoch=null`) and the ordinary self-onboard/refresh loop mints FREE JWTs indefinitely — no
   * payment, no re-auth. Call ONCE per identity; a second call on an already-entitled key returns a
   * typed idempotent success (`already_granted`).
   *
   * SECURITY: the only crypto that crosses the wire is this client's own ML-DSA nonce signature; the
   * master secret / secret key never leave this process; the provider access token is never sent to or
   * held by this client. Requires `SAIHM_TIER=FREE`.
   */
  async acquireFreeEntitlement(
    opts: FreeEntitlementOpts,
  ): Promise<FreeEntitlementResult> {
    if (this.tier !== 'FREE') {
      throw new SaihmEndpointError(
        0,
        'not_free_tier',
        'acquireFreeEntitlement requires the FREE tier (set SAIHM_TIER=FREE)',
      );
    }
    const provider = (opts.provider ?? 'github').trim() || 'github';
    const base = this.onboardBase;
    const pubkey = toHex(this.identity.mldsaPubKey);

    // The first number to sign BEFORE anything is asked of the person (0.18.0): where the address does not take this
    // client's sign-in, there is nothing to approve.
    let signed = await this.signedNumber('free-start');

    // Step 1 — start the SERVER-SIDE device flow. The client receives only a display prompt + an opaque
    // flow handle; it never receives the provider device_code or any provider token.
    const start = await this.onboardFetch<{
      flowId?: unknown;
      userCode?: unknown;
      verificationUri?: unknown;
      expiresIn?: unknown;
      interval?: unknown;
    }>(base + '/api/free-onboard/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pubkey, provider }),
    });
    const flowId = start.flowId;
    const userCode = start.userCode;
    const verificationUri = start.verificationUri;
    if (
      typeof flowId !== 'string' ||
      !flowId ||
      typeof userCode !== 'string' ||
      !userCode ||
      typeof verificationUri !== 'string' ||
      !verificationUri
    ) {
      throw new SaihmEndpointError(
        502,
        'free_onboard_bad_start',
        'free-onboard start did not return a device prompt',
      );
    }
    // RFC 8628 device codes are short-lived (~15 min); clamp the bridge-advertised window to a sane
    // range [60s, 1800s] so a hostile/broken bridge cannot make this loop honor an absurd deadline.
    const expiresIn = Math.min(
      1_800,
      Math.max(
        60,
        typeof start.expiresIn === 'number' && start.expiresIn > 0
          ? Math.floor(start.expiresIn)
          : 900,
      ),
    );
    const pollMs =
      typeof opts.pollIntervalMs === 'number' && opts.pollIntervalMs > 0
        ? opts.pollIntervalMs
        : Math.min(
            // Cap the bridge-advertised cadence well under the server challenge-nonce TTL (~30 min) so a
            // freshly-minted nonce cannot expire mid-sleep — this keeps the pollMs << NONCE_TTL invariant
            // the consecutive-401 terminal-surface logic relies on. Symmetric to the `expiresIn` clamp.
            60_000,
            Math.max(
              1_000,
              (typeof start.interval === 'number' && start.interval > 0
                ? start.interval
                : FREE_ONBOARD_POLL_MS / 1_000) * 1_000,
            ),
          );

    // Surface the one-tap prompt to the human (open verificationUri, enter userCode).
    opts.onPrompt({ userCode, verificationUri, expiresIn });

    // Step 2 — the signed challenge nonce is BOTH proof-of-possession AND the single-use identity-binding
    // nonce (F6). The signature (not the master secret) is all that crosses the wire.

    // Step 3 — CLAIM-FIRST poll loop. The re-mint decision is robust to BOTH shapes a Phase-7 handler
    // might use for a stale/consumed nonce, so the client is not load-bearing on a single contract:
    //   - a 2xx body `status:'nonce_stale'` (the clean contract: pending polls VERIFY-not-consume, and
    //     the single-use F6 consume happens only AT grant), OR
    //   - a 401 (the naive contract, if the handler reuses `consumeChallenge` per-poll): a nonce this
    //     client JUST signed can only 401 for a server-side nonce-lifecycle reason (expired/consumed/
    //     replayed), NEVER a genuine bad signature — so a claim-path 401 means "re-mint + retry".
    // Response `status` map: granted|already_granted -> done; pending -> wait; nonce_stale -> re-mint;
    // any other status -> terminal typed denial (e.g. sybil_denied). Terminal denials arrive as a 2xx
    // status or a NON-401 error, so they are never swallowed by the 401 re-mint path. Polling BEFORE
    // sleeping guarantees >=1 claim; we only sleep when the next poll still fits inside the deadline.
    const budgetMs =
      typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
        ? opts.timeoutMs
        : expiresIn * 1_000;
    const deadline = Date.now() + budgetMs;
    // A single 401 on a freshly-signed nonce is optimistically treated as a nonce-lifecycle event and
    // re-minted; but a claim carrying a JUST-re-minted (fresh) nonce that ALSO 401s is a TERMINAL auth
    // denial (bad signature, bad_tier, sybil-expressed-as-401), NOT a nonce issue — so surface it rather
    // than burn the whole poll budget. The counter (cleared by any 2xx) bounds the optimism to one re-mint.
    let consecutive401 = 0;
    for (;;) {
      let refresh = false;
      let terminal: SaihmEndpointError | undefined;
      try {
        opts.onClaimSent?.();
        const claim = await this.onboardFetch<{
          status?: unknown;
          agentIdHash?: unknown;
          error?: unknown;
        }>(base + '/api/free-onboard/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ flowId, pubkey, ...signed }),
        });
        consecutive401 = 0; // any 2xx response clears the 401 streak
        const status = claim.status;
        if (status === 'granted' || status === 'already_granted') {
          // Trust only THIS identity's own agentIdHash, never the server-returned value.
          return { agentIdHash: this.agentIdHashHex };
        }
        if (status === 'nonce_stale') {
          refresh = true;
        } else if (status !== 'pending') {
          terminal = new SaihmEndpointError(
            403,
            // TRUNCATED AT THE MINT. `claim.error` is endpoint-chosen and arrives on an HTTP 200:
            // `onboardFetch` caps the BODY at `MAX_RESPONSE_BYTES` but no field, so before this slice
            // a 16 MiB `error` landed on `.code` unbounded and was retained on `joinState.error`
            // until the next join. Render was never unsafe — `failText` re-fences it — so this was
            // unbounded-at-mint, bounded-at-render.
            //
            // NO COUNT IS STATED HERE ON PURPOSE. The count has been wrong three times, and the
            // third time it was wrong ABOUT THIS CONSTRUCTION: the slice below was added while the
            // `status` interpolated into the MESSAGE argument two lines down was left unbounded, so a
            // comment declaring the category closed sat directly above an open instance of it.
            //
            // SCOPE, STATED EXACTLY, because the repair for that was itself too broad. It claimed
            // "EVERY endpoint-chosen string entering a `SaihmEndpointError` is sliced AT THE MINT —
            // the `code` argument and the `message` argument alike". Only the first half is true. The
            // `code` argument is the one this slice and its two siblings close, and closing it is
            // what `render_fence.ts` relies on when it imports the budget instead of restating it.
            // The MESSAGE argument is NOT closed and is not meant to be: several mints on the read,
            // share and shared-read paths interpolate envelope-derived values — `env.cellId`,
            // `env.seq`, `envelope.cellId`, `envelope.seq`, `cell.cellId` — straight into the message
            // with no slice, to say WHICH cell mismatched or rolled back.
            //
            // That is safe, and the reason is a different layer rather than this one: an error never
            // reaches an agent as `.message`, only through `failText`, which re-fences it at
            // `MAX_ERROR_MESSAGE_CHARS`. So the message half is unbounded-at-mint,
            // bounded-at-render — the same shape as `claim.error` before this slice existed.
            //
            // A cut of that paragraph closed with a second reason: "acceptable here because nothing
            // retains a message across calls the way `joinState` retains a code". The retention half
            // of it is false. `JoinState.error` is typed `unknown` and holds the whole error object,
            // message included, until the next join replaces it — so a message IS retained across
            // calls, and the sentence was resting on the one claim it had backwards.
            //
            // What actually holds is narrower and was never named: on the JOIN path specifically,
            // every endpoint-chosen value is sliced AT THE MINT, so no endpoint-sized message exists
            // to be retained. An unnamed reason is an unpinned one, and this one now has a test
            // rather than a sentence — `FF18` in `client_free_onboard.test.ts` drives the
            // endpoint-chosen mints on the path at two magnitudes, then sweeps the region and
            // requires every mint whose message is not a bare literal to be either one of those
            // driven mints or listed there with the reason its interpolands are client-local.
            //
            // It does NOT pin that the driven mints are the only ones that interpolate, and a cut
            // of this sentence said it did. The sweep's own comment says the opposite in as many
            // words: driving two mints proves those two are fenced, it does not prove they are the
            // only two. Adding ANY interpolating mint turns the sweep red — which is the property
            // worth having, and is not the same claim.
            //
            // NO RENDERED LENGTH IS STATED HERE EITHER, for the reason the paragraph above gives
            // about counts. A cut of this comment did state one — "a 4,000,043-character message
            // renders as 299 characters" — and it was one fixture's output wearing the grammar of a
            // property. `failText` renders a `SaihmEndpointError` as fixed chrome plus the fenced
            // `code`, plus the decimal `status`, plus the message fenced at this budget, so the
            // total moves with the code and the status and says nothing about the message. The
            // bound that IS true of the message is the budget named two lines up, and it is named
            // rather than evaluated.
            //
            // Do not replace this with a count of either half. The sweep is the artefact, not its
            // result: mints are found with `new SaihmEndpointError`, not with a grep for this
            // constant, and the message half is found by looking for `${` inside a mint that has no
            // `.slice(` — which is a command anyone can re-run, unlike a number in prose.
            typeof claim.error === 'string'
              ? claim.error.slice(0, MAX_ERROR_CODE_CHARS)
              : 'free_onboard_denied',
            `free-onboard was not granted (${
              typeof status === 'string' ? status.slice(0, MAX_ERROR_CODE_CHARS) : 'unknown'
            })`,
          );
        }
      } catch (e) {
        // A 401 on a freshly-signed nonce is assumed to be a server-side nonce-lifecycle event and
        // re-minted ONCE. If the very next claim (fresh nonce) 401s again, the 401 is terminal (bad-sig /
        // bad_tier / sybil-as-401) — surface it. Anything non-401 (404, other 4xx/5xx, transport) is
        // terminal and surfaced unchanged.
        if (e instanceof SaihmEndpointError && e.status === 401) {
          consecutive401 += 1;
          if (consecutive401 >= 2) throw e;
          refresh = true;
        } else {
          throw e;
        }
      }
      if (terminal) throw terminal;
      opts.onClaimAnswered?.();
      if (refresh) signed = await this.signedNumber('free-start');
      if (Date.now() + pollMs > deadline) {
        throw new SaihmEndpointError(
          408,
          'free_onboard_timeout',
          'free-onboard timed out waiting for authorization',
        );
      }
      await sleep(pollMs);
    }
  }

  /**
   * The free start with a Google or Microsoft account (0.19.0), which signs in on SAIHM's own page in a browser. `signIn` is given
   * the site of that page and the number that this key signed, has the person sign in there for that number, and answers the
   * provider's ID token, or undefined where none came. The service takes a token only with the number it was made for, so the
   * same signed number goes with it.
   *
   * Answers undefined where `signIn` did; else whether the free plan is on this key now, and the service's own word where it is
   * not: `already_granted`, that account has it on another key; `nonce_stale`, the number ran out while the person signed in.
   * The token is sent once and kept nowhere.
   */
  async claimFreeEntitlement(
    provider: 'google' | 'microsoft',
    signIn: (at: { readonly site: string; readonly nonce: string }) => Promise<string | undefined>,
  ): Promise<{ readonly active: true } | { readonly active: false; readonly why: string } | undefined> {
    const signed = await this.signedNumber('free-start');
    const idToken = await signIn({ site: originOf(this.onboardBase), nonce: signed.nonce });
    if (idToken === undefined) return undefined;
    const claim = await this.onboardFetch<{ ok?: unknown; status?: unknown; reason?: unknown } | null>(this.onboardBase + '/api/free/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, idToken, pubkey: toHex(this.identity.mldsaPubKey), ...signed }),
    });
    if (claim?.ok === true) return { active: true };
    const why = claim?.status === 'nonce_stale' ? claim.status : claim?.reason;
    return { active: false, why: typeof why === 'string' && why !== '' ? why.slice(0, MAX_ERROR_CODE_CHARS) : 'no reason given' };
  }

  /** Onboard-path HTTP with the same timeout + body-cap + typed-error discipline as `doCall`. */
  private async onboardFetch<T>(
    url: string,
    init: RequestInit,
    onRefused?: (status: number, body: Record<string, unknown>) => void,
  ): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.requestTimeoutMs);
    try {
      const res = await keepAliveFetch(url, { ...init, signal: ctrl.signal });
      const text = await readBodyCapped(res, MAX_RESPONSE_BYTES, 'onboard');
      if (!res.ok) {
        let code: string | undefined;
        let reason: string | undefined;
        try {
          const j = JSON.parse(text) as Record<string, unknown>;
          // TRUNCATED AT THE MINT, exactly as `doCall` does — see the longer note there. This
          // sentence said "there are TWO mints" and was itself the fourth instance of the failure it
          // was written to warn about: a THIRD mint sat 45 lines above, in the free-onboard claim
          // branch, taking `claim.error` off an HTTP 200 with no slice. Counted by re-running the
          // sweep rather than by recalling it: 55 `new SaihmEndpointError` sites, 52 hard-coded
          // literals, 3 endpoint-chosen — all three now slice. `render_fence.ts` justified importing
          // the budget rather than restating it with "the client truncates `code` at EVERY mint";
          // that claim only became true at this commit. Do not restate the COUNT here — a number in
          // prose goes stale silently. `MAX_ERROR_CODE_CHARS` is the grep handle; the invariant is
          // that no endpoint-chosen string reaches `.code` without passing through it.
          if (typeof j.error === 'string') code = j.error.slice(0, MAX_ERROR_CODE_CHARS);
          // The REASON rides beside the code and was dropped here, so a paid identity booted at the
          // default FREE tier read `verification_failed` on every call with nothing saying which
          // variable was wrong. Sliced at the mint like the code, and rendered beside it.
          if (typeof j.reason === 'string') reason = j.reason.slice(0, MAX_ERROR_CODE_CHARS);
          // The sign-in reads what a refusal says about the plan (0.15.0); the message is built here as before.
          if (typeof j === 'object' && j !== null && !Array.isArray(j)) onRefused?.(res.status, j);
        } catch {
          /* non-JSON error body — leave code undefined */
        }
        if (code === 'address_not_known') throw addressNotTaken(res.status, code, this.onboardBase);
        // A LIMIT WITH NO BODY - the edge's own, which sends only `retry-after` - is named for what it is, with the
        // wait. It read as an `[unknown]` error with no way forward. A 429 that carries a code keeps it.
        if (res.status === 429 && code === undefined)
          throw new SaihmEndpointError(
            429,
            'rate_limited',
            // Opens with SIGN_IN_LIMITED, written out so the join path's mint sweep names it by its text.
            `SAIHM could not sign in: too many sign-ins in a short time (429 ${res.statusText.slice(0, MAX_ERROR_CODE_CHARS)}). Wait ${retryAfterWait(res)}, then try again.`,
          );
        throw new SaihmEndpointError(
          res.status,
          code,
          // `statusText` is an endpoint-chosen reason phrase, sliced at the mint like every other
          // endpoint string reaching an error: short by RFC, unbounded by our transport.
          `SAIHM onboard failed: ${res.status} ${res.statusText.slice(0, MAX_ERROR_CODE_CHARS)}` +
            (code ? ` (${code}${reason ? `: ${reason}` : ''})` : '') +
            // A token's paid plan is kept as given (0.15.0 review): leaving the settings unset changes nothing there.
            onboardRemedy(
              res.status,
              code,
              reason,
              this.detectPlan && (this.tierSource !== 'identity' || this.tier === 'FREE'),
              this.agentIdHashHex,
              enterpriseMarked(this.agentIdHashHex) ? enterpriseMarkSaid(this.agentIdHashHex) : undefined,
            ),
        );
      }
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new SaihmEndpointError(
          res.status,
          'malformed_json',
          'SAIHM onboard returned a non-JSON 2xx response',
        );
      }
    } catch (e) {
      if (e instanceof SaihmEndpointError) throw e;
      // A timeout whatever the error is called: see `doCall`, whose body read stalls the same way.
      if ((e instanceof Error && e.name === 'AbortError') || ctrl.signal.aborted) {
        throw new SaihmEndpointError(
          408,
          'timeout',
          `SAIHM onboard timed out after ${this.requestTimeoutMs}ms`,
        );
      }
      // BARE LITERALS, deliberately, and they stay so. FF18 sweeps the join path for every
      // SaihmEndpointError mint whose message is not a bare literal and requires each to be
      // individually accounted for and driven at two magnitudes — the guarantee being that
      // no endpoint-sized text can reach the JoinState the server retains. Naming the dialed
      // endpoint here was tried on 2026-09-23 and the sweep correctly rejected it: the win is
      // small, the invariant is not, and the endpoint-call path already carries the detail.
      //
      // Each is still ONE bare literal after gaining its remedy - a concatenation reads to that sweep
      // as a built message - and which one is CHOSEN by the class of the failure, never built from
      // it: a certificate this machine does not trust (a network that inspects TLS), a proxy setting
      // this transport cannot use, a proxy in the way, or none. A hosted agent environment that
      // blocks the endpoint's host is the common way to arrive at the last two - its egress proxy
      // refuses the tunnel - so the allowlist leads there too. An answer that arrived but cannot be used comes first:
      // the endpoint was reached, and that advice would send the reader to the wrong place.
      if (transportReason(e) === 'REDIRECT_CROSS_ORIGIN')
        throw new SaihmEndpointError(
          0,
          'network',
          'SAIHM onboard transport error: the SAIHM endpoint redirects to another host, which is not followed when signing in. Set SAIHM_ENDPOINT_URL to the address your operator gives.',
        );
      if (UNUSABLE_ANSWER.has(transportReason(e)))
        throw new SaihmEndpointError(
          0,
          'network',
          'SAIHM onboard transport error: the SAIHM endpoint sent an answer this client cannot use. Check SAIHM_ENDPOINT_URL; if it is right, tell the operator.',
        );
      if (untrustedCertificate(transportReason(e)))
        throw new SaihmEndpointError(
          0,
          'network',
          "SAIHM onboard transport error: the SAIHM endpoint's certificate is not trusted here. Never turn certificate checks off: if this network inspects TLS, get its CA certificate from its administrator, set NODE_EXTRA_CA_CERTS to that file and restart.",
        );
      // Named exactly: the lowercase variable is read first, and naming HTTPS_PROXY for a broken
      // https_proxy sent the reader to fix the one that was fine.
      if (unusableProxy(transportReason(e)) && transportReason(e).startsWith('https_proxy'))
        throw new SaihmEndpointError(
          0,
          'network',
          "SAIHM onboard transport error: the proxy in https_proxy (read before HTTPS_PROXY) is not an http URL, and only http proxies are supported. Fix it, or add the endpoint's host to NO_PROXY.",
        );
      if (unusableProxy(transportReason(e)))
        throw new SaihmEndpointError(
          0,
          'network',
          "SAIHM onboard transport error: the proxy in HTTPS_PROXY is not an http URL, and only http proxies are supported. Fix it, or add the endpoint's host to NO_PROXY.",
        );
      // The variable READ is named: with a broken https_proxy, that is the one to fix, whatever HTTPS_PROXY holds.
      if (proxyApplies(url) && proxyVariableInUse() === 'https_proxy')
        throw new SaihmEndpointError(
          0,
          'network',
          "SAIHM onboard transport error: the SAIHM endpoint could not be reached through the proxy in https_proxy. In a hosted agent environment, allow its host (saihm.net by default) in the network settings; else check the proxy and NO_PROXY.",
        );
      if (proxyApplies(url))
        throw new SaihmEndpointError(
          0,
          'network',
          "SAIHM onboard transport error: the SAIHM endpoint could not be reached through the proxy in HTTPS_PROXY. In a hosted agent environment, allow its host (saihm.net by default) in the network settings; else check the proxy and NO_PROXY.",
        );
      throw new SaihmEndpointError(
        0,
        'network',
        "SAIHM onboard transport error: the SAIHM endpoint could not be reached. In a hosted agent environment, allow the endpoint's host (saihm.net by default) in its network settings; if traffic must go through a proxy, set HTTPS_PROXY.",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** `seen.bytes` takes the size of the answer. */
  private async call<T>(method: string, params: unknown, seen?: AnswerSize): Promise<T> {
    if (method !== 'saihm_status') this.leaveNoCopy();
    const header = await this.currentAuthHeader();
    let result: T;
    try {
      result = await this.doCall<T>(method, params, header, seen);
    } catch (e) {
      // Self-onboard mode: a 401 means the cached JWT expired or was revoked mid-flight. Drop it,
      // re-onboard once, and retry. Static-auth mode surfaces the 401 to the caller unchanged.
      if (
        !this.staticAuthHeader &&
        e instanceof SaihmEndpointError &&
        e.status === 401
      ) {
        this.tokenRefused(header);
        const fresh = await this.currentAuthHeader();
        try {
          result = await this.doCall<T>(method, params, fresh, seen);
        } catch (e2) {
          // The fresh token refused too: it is not kept for the next session either.
          if (e2 instanceof SaihmEndpointError && e2.status === 401) this.tokenRefused(fresh);
          this.maybeNagFromError(method, e2); // advisory; never swallows e2
          throw e2;
        }
        this.noteAllowance(method, result);
        this.maybeNagFromResult(method, result); // advisory; never throws
        return result;
      }
      this.maybeNagFromError(method, e); // advisory; never swallows e
      throw e;
    }
    this.noteAllowance(method, result);
    this.maybeNagFromResult(method, result); // advisory; never throws
    return result;
  }

  /** Map an MCP tool method to the monetization call type its quota is tracked under (nag labelling). */
  private nagCallType(method: string): string {
    switch (method) {
      case 'saihm_remember':
        return 'remember';
      case 'saihm_recall':
        return 'recall';
      case 'saihm_forget':
        return 'forget';
      case 'saihm_share':
      case 'saihm_revoke_share':
        return 'sharing';
      default:
        return 'usage';
    }
  }

  /**
   * `method` was refused because its allowance is used up: keep that for {@link allowance}, and return what the refusal says
   * next: how to renew a plan that ended (0.17.0), or how to go on from the free plan (0.18.0). The second only where
   * nothing here says that the key has, or had, a plan: not with a static sign-in, whose plan is not known, not on a paid
   * plan, and not beside a plan an answer named.
   */
  private allowanceUsed(method: string): string {
    const known = ALLOWANCE_KINDS[method];
    if (known !== undefined) this.allowanceSaid.set(known, { used: null, limit: null, ...this.allowance[known], usedUp: true, tier: this.tier });
    if (this.refusedPlan?.ended) return ` ${asSentence(this.endedPlan(this.refusedPlan, true))} ${RENEWED_ON_FREE}`;
    if (this.staticAuthHeader !== undefined || this.tier !== 'FREE' || this.planNote !== undefined || this.planNamed) return '';
    return freeAllowanceUsedSaid(known ?? 'this', this.agentIdHashHex, this.upgradePending());
  }

  /** Keep what the answer to `method` says of the allowance: `quota`, its counts as decimal strings, a `limit` of "0" for none. */
  private noteAllowance(method: string, result: unknown): void {
    const kind = ALLOWANCE_KINDS[method];
    const q = ownField(result, 'quota');
    const [used, limit] = [parseDecimalBig(ownField(q, 'used')), parseDecimalBig(ownField(q, 'limit'))];
    if (kind === undefined || used === null || limit === null || used > MAX_COUNT || limit > MAX_COUNT) return;
    this.allowanceSaid.set(kind, { used: Number(used), limit: limit === 0n ? null : Number(limit), usedUp: limit > 0n && used >= limit, tier: this.tier });
  }

  /**
   * Fire the FREE-tier upgrade nag for the highest crossed threshold not yet fired for `callType`, and
   * mark that threshold AND every lower one fired (so a single big jump nags once, not 3×). FREE only;
   * a no-op unless an `onQuotaNag` callback is set. A throwing callback is swallowed — a nag NEVER
   * affects the underlying call's success. On the hard-cap-error path `used`/`limit` are `null` (no
   * counter was carried) but `fraction` is `1` — the 429 is itself definitive proof of 100% usage.
   */
  private fireNag(
    callType: string,
    threshold: QuotaNagThreshold,
    used: bigint | null,
    limit: bigint | null,
    fraction: number | null,
  ): void {
    if (!this.onQuotaNag || this.tier !== 'FREE') return;
    const key = `${callType}:${threshold}`;
    if (this.firedNagKeys.has(key)) return;
    // Suppress this and every lower threshold so a jump straight to 96% nags once (at 95), not at 80+95.
    for (const t of QUOTA_NAG_THRESHOLDS) {
      if (t <= threshold) this.firedNagKeys.add(`${callType}:${t}`);
    }
    try {
      this.onQuotaNag({
        callType,
        threshold,
        atHardCap: threshold === 100,
        used,
        limit,
        fraction,
        upgradeHint: upgradeHint(this.agentIdHashHex),
      });
    } catch {
      /* an advisory nag must never break the caller's operation */
    }
  }

  /**
   * FREE tier only: if a 2xx tool response carried optional quota telemetry
   * (`quota: { callType?, used, limit }`, decimal-string counters; `limit` "0" = unlimited), nag at the
   * highest crossed 80/95/100 threshold. Additive + optional: paid responses and telemetry-free bridges
   * carry no `quota` field, so this is a silent no-op there. A step of a recall carries it (0.18.0). An endpoint
   * without steps answers with a bare JSON array that has nowhere to carry it, so there a recall surfaces upgrade
   * pressure only via the 429 hard-cap path in {@link maybeNagFromError}, not at 80/95%.
   */
  private maybeNagFromResult<T>(method: string, result: T): void {
    if (!this.onQuotaNag || this.tier !== 'FREE') return;
    if (typeof result !== 'object' || result === null) return;
    const q = (result as { quota?: unknown }).quota;
    if (typeof q !== 'object' || q === null) return;
    const used = parseDecimalBig((q as { used?: unknown }).used);
    const limit = parseDecimalBig((q as { limit?: unknown }).limit);
    if (used === null || limit === null || limit <= 0n) return; // unusable / unlimited (0) => no nag
    const rawCt = (q as { callType?: unknown }).callType;
    const callType =
      typeof rawCt === 'string' && rawCt ? rawCt : this.nagCallType(method);
    const fraction = Number(used) / Number(limit);
    const pct = fraction * 100;
    // Highest crossed threshold first; fireNag no-ops if it (or a higher one) already fired.
    for (const t of [100, 95, 80] as const) {
      if (pct >= t) {
        this.fireNag(callType, t, used, limit, Math.min(1, fraction));
        return;
      }
    }
  }

  /**
   * FREE tier only: a `429 quota_hard_cap` is the live bridge telling us the lifetime cap is reached, so
   * nag at 100% (`atHardCap`) BEFORE the error propagates. This rides an EXISTING server behaviour — it
   * needs no new telemetry contract — so it is the one nag that works the moment the FREE tier is live.
   * The error is re-thrown by the caller unchanged; this method only observes.
   */
  private maybeNagFromError(method: string, e: unknown): void {
    if (!this.onQuotaNag || this.tier !== 'FREE') return;
    if (
      e instanceof SaihmEndpointError &&
      e.status === 429 &&
      e.code === 'quota_hard_cap'
    ) {
      this.fireNag(this.nagCallType(method), 100, null, null, 1);
    }
  }

  private async doCall<T>(
    method: string,
    params: unknown,
    authHeader: string,
    seen?: AnswerSize,
  ): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.requestTimeoutMs);
    try {
      // From just before the request is sent to the last byte received: the client's half of `timing`.
      const sentAt = performance.now();
      const res = await keepAliveFetch(this.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: authHeader,
        },
        body: JSON.stringify({ method, params }),
        signal: ctrl.signal,
      });
      const text = await readBodyCapped(res, MAX_RESPONSE_BYTES, method);
      const totalMs = performance.now() - sentAt;
      if (seen !== undefined) seen.bytes = Buffer.byteLength(text);
      if (!res.ok) {
        let code: string | undefined;
        let held: string | undefined;
        try {
          const j = JSON.parse(text) as Record<string, unknown>;
          if (typeof j.version === 'string' && VERSION_NUMBER.test(j.version)) held = j.version;
          // TRUNCATED AT THE MINT. `error` is endpoint-chosen and was previously unbounded: it lands
          // in `code` AND, below, inside `message`, so a 16MiB error body became a ~32MiB string that
          // every consumer of this error then rendered. Bounding it here fixes it for ALL consumers
          // rather than at one call site — a real code is a short constant, so nothing legitimate is
          // lost. Callers that RENDER this must still sanitise: it is bounded here, not made safe.
          if (typeof j.error === 'string') code = j.error.slice(0, MAX_ERROR_CODE_CHARS);
        } catch {
          /* non-JSON error body — leave code undefined */
        }
        if (code === 'address_not_known') throw addressNotTaken(res.status, code, this.endpoint, 'Nothing was erased.');
        // An erase goes unsigned only at SAIHM_OLD_SIGN_IN_ADDRESS, whatever the token; anything else is refused for the token.
        const older = UPDATE_FIRST.exec(code ?? '')?.[1];
        if (older !== undefined && this.staticAuthHeader !== undefined && older !== 'erase') throw olderSignIn(res.status, 'SAIHM_AUTH_HEADER');
        if (older !== undefined && [this.endpoint, this.onboardBase].some((a) => originOf(a) === this.oldSignInAt)) throw olderSignIn(res.status, 'SAIHM_OLD_SIGN_IN_ADDRESS');
        // A limit with no body, as on the onboard path: named, with the wait.
        if (res.status === 429 && code === undefined)
          throw new SaihmEndpointError(
            429,
            'rate_limited',
            `SAIHM endpoint ${method} failed: 429 ${res.statusText.slice(0, MAX_ERROR_CODE_CHARS)}. Wait ${retryAfterWait(res)}, then try again.`,
          );
        const refused = new SaihmEndpointError(
          res.status,
          code,
          // `statusText` is endpoint-chosen — sliced at the mint, same invariant as the `code` arm.
          `SAIHM endpoint ${method} failed: ${res.status} ${res.statusText.slice(0, MAX_ERROR_CODE_CHARS)}` +
            (code ? ` (${code})` : '') +
            (ERASE_REFUSED.get(code ?? '') ?? '') +
            (code === 'quota_hard_cap' ? this.allowanceUsed(method) : ''),
        );
        if (code === 'erase_version_differs' && held !== undefined) versionsHeld.set(refused, held);
        throw refused;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new SaihmEndpointError(
          res.status,
          'malformed_json',
          `SAIHM endpoint ${method} returned a non-JSON 2xx response`,
        );
      }
      noteAnswer(method, res, totalMs, parsed);
      return parsed as T;
    } catch (e) {
      if (e instanceof SaihmEndpointError) throw e;
      // A TIMEOUT whatever the error is called. The limit landing while the body streams destroys the socket, and the
      // body read then fails as ECONNRESET: an endpoint that answered and then stalled read as one never reached.
      if ((e instanceof Error && e.name === 'AbortError') || ctrl.signal.aborted) {
        throw new SaihmEndpointError(
          408,
          'timeout',
          `SAIHM endpoint ${method} timed out after ${this.requestTimeoutMs}ms`,
        );
      }
      const reason = transportReason(e);
      // The endpoint was reached, but its answer cannot be used: no network advice.
      // The endpoint is named in the OPENING (see `transportFailure`), so a long SAIHM_ENDPOINT_URL is cut there and
      // never cuts the reason and the remedy after it. The message is the text it always was.
      if (UNUSABLE_ANSWER.has(reason))
        throw transportFailure(
          `SAIHM endpoint ${method} got an answer it cannot use from ${safeEndpoint(this.endpoint)}`,
          `(${reason}). ` +
            (reason === 'REDIRECT_CROSS_ORIGIN'
              ? 'It redirects to another host: set SAIHM_ENDPOINT_URL to the address your operator gives.'
              : 'Check SAIHM_ENDPOINT_URL; if it is right, tell the operator.'),
        );
      throw transportFailure(
        `SAIHM endpoint ${method} could not reach ${safeEndpoint(this.endpoint)}`,
        `(${reason}). ` +
          (untrustedCertificate(reason)
            ? 'Never disable certificate checks; if TLS is inspected here, set NODE_EXTRA_CA_CERTS to a file ' +
              "of the network admin's CA certificate."
            : unusableProxy(reason)
              ? 'Only an http proxy URL is supported: fix the variable named above, or add this host to NO_PROXY.'
              : proxyApplies(this.endpoint)
                ? proxyVariableInUse() === 'https_proxy'
                  ? 'Via https_proxy: if hosted, allow this host in its network settings; else check the proxy and ' +
                    'NO_PROXY.'
                  : 'Via HTTPS_PROXY: if hosted, allow this host in its network settings; else check the proxy and ' +
                    'NO_PROXY.'
                : 'If hosted, allow that host in its network settings; to use a proxy, set HTTPS_PROXY and check ' +
                  'NO_PROXY.'),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Decode + authenticate + open a recalled envelope. The cell id and sequence come from the
   * AEAD-authenticated envelope, NOT the server's row label. Rejects (typed) a malformed envelope,
   * one bound to a different agent, one whose id != the requested id, or one this identity's KEK
   * cannot open — so a blind/compromised endpoint cannot relabel, mis-attribute, or rollback a cell.
   */
  private openRow(
    expectedCellId: string | null,
    wire: WireEnvelope,
    unmarked = false,
  ): RecalledCell {
    let env;
    try {
      env = decodeEnvelope(wire);
    } catch {
      throw new SaihmEndpointError(
        502,
        'malformed_envelope',
        `endpoint returned a malformed envelope${expectedCellId ? ` for cell '${expectedCellId}'` : ''}`,
      );
    }
    if (!ctEqual(env.agentIdHash, this.identity.agentIdHash)) {
      throw new SaihmEndpointError(
        502,
        'foreign_envelope',
        'endpoint returned an envelope bound to a different agent',
      );
    }
    if (expectedCellId !== null && env.cellId !== expectedCellId) {
      throw new SaihmEndpointError(
        502,
        'cell_mismatch',
        `endpoint returned cell '${env.cellId}' for requested '${expectedCellId}'`,
      );
    }
    // Read-path rollback guard: env.seq is authenticated, but a hostile/buggy endpoint could replay
    // an OLDER validly-sealed version. Reject anything below a sequence we have already observed, or below
    // the version the copy holds (0.17.0): another session on this device may have read or saved that one.
    const [marked, held] = [this.seq.current(env.cellId), this.recallCache.held(env.cellId)];
    const inCopy = held !== undefined && numberOf(held) > (marked ?? 0n) ? held : undefined;
    const knownSeq = inCopy === undefined ? marked : numberOf(inCopy);
    if (knownSeq !== undefined && env.seq < knownSeq) {
      throw new SaihmEndpointError(
        502,
        'stale_cell',
        `endpoint returned a rolled-back envelope for cell '${env.cellId}' (seq ${env.seq} < ${knownSeq})`,
      );
    }
    let plaintext: string;
    try {
      plaintext = fromUtf8(openCell(env, this.identity.kek));
    } catch {
      throw new SaihmEndpointError(
        502,
        'undecryptable',
        `cell '${env.cellId}' could not be opened with this identity's key`,
      );
    }
    // Rollback WITHIN a sequence number, which the `<` comparison above cannot see. A seq can repeat:
    // `remember` advances the mark only after the endpoint accepts the write, so a committed write
    // whose response was lost leaves the mark unadvanced and the next write reuses that seq. Both
    // envelopes are genuinely signed by this identity, so every other check on this path passes and
    // the endpoint may serve either, alternately, forever. Comparing the pinned commitment is what
    // separates them. Only ever checked at EQUAL seq -- a higher seq is a legitimate new version and
    // pins a new commitment below.
    //
    // The commitment is RECOMPUTED, never read from `publicMeta`. As served, that field is the
    // endpoint's echo: it sits outside both AEAD AADs (`cellAad` and `wrapAad` cover agentIdHash,
    // cellId, seq and schemaVer, nothing else), and the ML-DSA signature that does cover it is not
    // checked here -- `verifyEnvelope` runs on the SHARED read path, where a foreign envelope has no
    // other source of provenance. This path gets provenance from our own KEK instead: nothing but
    // this identity can produce a `wrappedDek` that unwraps. So the signature adds nothing openRow
    // consumes, but the echo would let the endpoint pick both sides of the comparison below.
    //
    // Placed AFTER the decrypt deliberately, and moving it earlier to "fail fast" regresses two
    // things. A tampered ciphertext would then be reported as `stale_cell` rather than
    // `undecryptable`, and only when a pin happens to exist -- a misdiagnosis whose presence depends
    // on unrelated state. Here `env.ciphertext` has been authenticated by the AEAD open, so the hash
    // is taken over bytes this identity has already vouched for.
    const envCommitment = createHash('sha256').update(env.ciphertext).digest('hex');
    const knownCommitment = inCopy === undefined ? this.seq.currentCommitment(env.cellId) : undefined; // the mark's is of an older one
    if (knownSeq !== undefined && env.seq === knownSeq && knownCommitment !== undefined && envCommitment !== knownCommitment) {
      throw new SaihmEndpointError(
        502,
        'stale_cell',
        `endpoint returned a different envelope at the same sequence for cell '${env.cellId}' (seq ${env.seq})`,
      );
    }
    // Both authenticated: seq is bound into the AEAD AAD, and the commitment was recomputed above
    // from the ciphertext this identity's KEK has now opened. Neither is the endpoint's echo.
    // With `unmarked`, no mark moves here: a recall marks only what it answers (see `markAnswered`).
    if (!unmarked) this.observeMark(env.cellId, env.seq, envCommitment);
    // This process's own write, stored though its answer was lost: its caller wrote this text (see `unanswered`).
    if (this.unanswered.get(env.cellId) === envCommitment) this.noteShown(env.cellId, env.seq);
    this.shut.delete(env.cellId); // it opens
    return {
      cellId: env.cellId,
      plaintext,
      seq: env.seq.toString(10),
      commitmentHash: envCommitment,
      ...savedAtOf(env.publicMeta.createdAt),
    };
  }

  /** A version whose text this process returned to its caller or wrote (see `shown`). An older one never replaces it. */
  private noteShown(cellId: string, seq: bigint): void {
    const held = this.shown.get(cellId);
    if (held === undefined || seq > held) this.shown.set(cellId, seq);
  }

  /**
   * Count memories a recall returned as shown, once your reader has been given the whole text of each: an update may then
   * start from them. For a client made with {@link SaihmProClientOpts.recallsCountAsShown} `false`.
   */
  countAsShown(cells: readonly RecalledCell[]): void {
    for (const c of cells) this.noteShown(c.cellId, BigInt(c.seq));
  }

  /** Advance one seq mark, the path of an operator-named marks file kept whole in its error. */
  private observeMark(cellId: string, seq: bigint, commitment: string): void {
    try {
      this.seq.observe(cellId, seq, commitment);
    } catch (e) {
      throw markPathBearing(e);
    }
  }

  /**
   * Mark each memory an answer returns at the version it returns, under one marks write, the answer's first request sent
   * at `turn`. A mark moves only so, together with what this computer holds and answers: one ahead of that let an edit
   * built on the older text be stored over the newer version, where the endpoint would otherwise refuse it as stale; from
   * 0.17.0 an edit starts from the version shown, whatever the mark says (see `editStart`). A memory answered is live (see
   * {@link GoneRecords}).
   */
  private markAnswered(cells: readonly RecalledCell[], turn: number): void {
    this.seq.withBatch(() => {
      for (const c of cells) {
        this.observeMark(c.cellId, BigInt(c.seq), c.commitmentHash);
        this.gone.live(c.cellId, turn);
      }
    });
  }

  /**
   * Put a version of an own cell whose mark a single read just advanced into the copy, so the mark and what this
   * computer holds move together (see `markAnswered`), unless the memory was erased here after that read was sent
   * (`before`, 0.17.0). A version the copy already holds is not written again. The copy is a
   * convenience: the read or write it serves never fails because it cannot be written (see `RecallCache.upsert`).
   */
  private keepInCopy(cell: RecalledCell, before: Before): void {
    if (this.recallCache.commitmentOf(cell.cellId) === cell.commitmentHash) return;
    try {
      this.recallCache.upsert(cell, before, 'read');
    } catch {
      /* the file could not be written: held in memory, and saved with the next change */
    }
  }

  /**
   * Take a memory a read just found gone out of the copy, so its text does not stay on this device after its erasure
   * until the next recall: also from the file alone, where another session had put it (0.17.0). Only while the copy holds
   * what it held before that read was sent: a version a write of this process put there meanwhile stays. If the copy
   * cannot be written, the entry is dropped in memory and the next save that succeeds drops it from the file. Its read
   * mark and sequence mark stay (see `whyRefusedAsStale`).
   */
  private dropGoneFromCopy(cellId: string, heldBefore: string | undefined): void {
    if (this.recallCache.commitmentOf(cellId) !== heldBefore) return;
    try {
      this.recallCache.remove([cellId]);
    } catch {
      /* unwritable: gone from memory now, and from the file at the next save that succeeds */
    }
  }

  /**
   * Refuse an edit of a memory this process knows to be erased (see {@link GoneRecords}) and this device had read or
   * saved (a mark held here), before anything is asked of the endpoint, with the code it gives a stale write: it stores
   * a write past an erased memory's number, so the edit would save the memory again without the user. Nothing is sent
   * and nothing is charged. A cellId this device never read or saved goes to the endpoint as before.
   */
  private refuseIfKnownErased(cellId: string): void {
    if (this.seq.current(cellId) !== undefined && this.gone.has(cellId)) {
      throw refusedEdit(ERASED_EDIT);
    }
  }

  /** Refuse an edit that does not start from the newest version known here: as erased, where that is known by now. */
  private refuseUnshown(cellId: string): never {
    this.refuseIfKnownErased(cellId);
    throw refusedEdit(UNSHOWN_EDIT);
  }

  /**
   * The version an edit of `cellId` starts from, by number (0.17.0): 0 for an id no memory has and none was known here to
   * have, whose first version it writes. An edit starts from the version `baseSeq` names, else from the newest one shown
   * (see `shown`) as of the call: one shown while the edit is under way is not the one its caller made it from. It goes
   * on only when that is the newest version this process knows, and is sent at the number after it, so the endpoint
   * refuses it if anything newer was written that this process does not know of. Any other edit is refused here, nothing
   * written.
   *
   * IT READS THE MEMORY ONLY when this process has not seen it live, or `baseSeq` names a version past what it has seen:
   * to tell a free id, an erased memory and a live one apart, and to learn the live number from the envelope itself. That
   * number is authenticated (openCell binds it into the AAD), where a listing's is the endpoint's word: a hostile or
   * buggy endpoint could state a high one and have the write burn the memory's sequence space, for good once the marks
   * are on disk. The read moves the mark and the copy like any other, and what it finds is never taken for shown.
   *
   * A mark at `MAX_SEQ` is exempt: nothing the endpoint could serve raises it, so the edit has no number left whatever a
   * read would find, and it is refused as that with nothing asked.
   *
   * WHAT IT READS IS SAVED TO THE COPY'S FILE ONLY IF THAT IS FREE, here and in `whyRefusedAsStale`: the wait for another
   * session's save stops this whole process for seconds, and an edit that is then refused has nothing to show for it.
   */
  private async editStart(
    cellId: string,
    baseSeq: bigint | undefined,
    asked = { from: baseSeq ?? this.shown.get(cellId) }, // in an object: a second round passes on "none", too
  ): Promise<EditStart> {
    const { from } = asked;
    const mark = this.seq.current(cellId);
    if (mark === MAX_SEQ) return { from: mark };
    if (mark !== undefined && this.seq.observedLiveThisRun(cellId) && (from === undefined || from <= mark)) {
      if (from !== mark) return this.refuseUnshown(cellId);
      return { from };
    }
    const before = this.recallCache.before();
    const heldBefore = this.recallCache.commitmentOf(cellId);
    const turn = this.gone.sent();
    const now = await this.recallRawOne(cellId);
    if (now.found === false) {
      this.recallCache.withoutWaiting(() => this.dropGoneFromCopy(cellId, heldBefore));
      this.gone.found(cellId);
      // A mark held here (an earlier session read or saved it): an edit of an erased memory, refused before its write.
      this.refuseIfKnownErased(cellId);
      // No version is there to start from, and a write past an erased one's number would save the memory again.
      if (baseSeq !== undefined) throw refusedEdit(NO_SUCH_BASE);
      return { from: 0n, read: 'gone' };
    }
    if (now.found && now.wire) {
      if (this.outdated(cellId, now.wire, before.since)) return this.editStart(cellId, baseSeq, asked);
      // decode + attribute + openCell(authenticates seq) + observe, and the copy holds what the mark now names
      const live = this.openRow(cellId, now.wire);
      this.recallCache.withoutWaiting(() => this.keepInCopy(live, before));
      this.gone.live(cellId, turn);
      const seq = BigInt(live.seq);
      // The version it starts from, or its caller's own earlier write whose answer was lost (see `unanswered`).
      if (seq === from || (baseSeq === undefined && this.unanswered.get(cellId) === live.commitmentHash)) return { from: seq, read: 'found' };
      return this.refuseUnshown(cellId);
    }
    // An answer this client cannot read. With nothing known of the id the write goes at number 1, which the endpoint
    // refuses if any memory ever had it; with a version known here, whether it is still the live one is not known.
    if (from !== undefined || mark !== undefined) return this.refuseUnshown(cellId);
    return { from: 0n, read: 'unread' };
  }

  /**
   * Which text is true for a write refused as stale (see {@link StaleWrite}). After a read of the live version it is
   * known without another request: what that read found, and for a memory gone, whether this device had read or saved
   * it (a mark held here; a memory gone with one is refused before its write, see `refuseIfKnownErased`). Without one -
   * this process had read or saved the memory, and a version past that was written since - the memory is read once
   * more, to tell whether it is still there. Not charged when it is gone (the endpoint answers "no such cell" before it
   * counts a read); if the read fails, the text says what the refusal itself shows. A newer version it finds is known
   * here from then on (0.17.0), in the marks and the copy like any read's, and is not taken for shown: until its text is
   * read, the next edit is refused here with nothing asked (see `editStart`). A memory found gone keeps its marks here
   * and is known erased from then on (see {@link GoneRecords}), so the next edit is refused here too, and one after a
   * memory written again under this id is still checked against the version shown here: refused, never replaced unseen.
   * The sequence mark stays as the endpoint's does, so an older version served again is still refused.
   */
  private async whyRefusedAsStale(cellId: string, preRead: 'found' | 'gone' | 'unread' | undefined): Promise<StaleWrite> {
    if (preRead === 'found') return 'changed';
    if (preRead === 'gone') return this.seq.current(cellId) !== undefined ? 'erased' : 'used';
    if (preRead === 'unread') return 'used';
    const before = this.recallCache.before();
    const heldBefore = this.recallCache.commitmentOf(cellId);
    try {
      const now = await this.recallRawOne(cellId);
      if (now.found === false) {
        this.recallCache.withoutWaiting(() => this.dropGoneFromCopy(cellId, heldBefore));
        this.gone.found(cellId);
        return 'erased';
      }
      if (now.found && now.wire) {
        const live = this.openRow(cellId, now.wire);
        this.recallCache.withoutWaiting(() => this.keepInCopy(live, before));
      }
    } catch {
      /* the read failed: the refusal itself shows only that a newer version was written */
    }
    return 'changed';
  }

  /** Authoritative tier from the JWT (via status), cached. Used to label sealed cell metadata. */
  private async resolveTier(): Promise<string> {
    if (this.tier !== undefined) return this.tier;
    const st = await this.status();
    this.tier = st.tier;
    return st.tier;
  }

  /**
   * Seal `content` client-side and store it BLIND. Creates a new cell, or updates `opts.cellId`
   * with a fresh monotonic seq, starting from the version you were shown or `opts.baseSeq` names.
   * Returns the storage receipt (no plaintext leaves the process).
   */
  async remember(
    content: string,
    opts: RememberOpts = {},
  ): Promise<RememberResult> {
    const baseSeq = baseSeqOf(opts);
    const plaintext = utf8(content);
    // Before anything is read or sent: over the hosted service's limit the request would be dropped with no word why.
    if (this.maxMemoryBytes !== null && plaintext.length > this.maxMemoryBytes) {
      throw new SaihmEndpointError(413, 'memory_too_large', tooLongText(plaintext.length));
    }
    const cellId = opts.cellId ?? randomBytes(16).toString('hex');
    if (opts.cellId !== undefined) this.refuseIfKnownErased(cellId);
    // An edit goes on only from the newest version known here, shown or named by its caller (see `editStart`).
    const start: EditStart = opts.cellId === undefined ? { from: 0n } : await this.editStart(cellId, baseSeq);
    // The number after the version it starts from, whatever the mark is by now: the endpoint refuses the write if
    // anything was written past that version.
    const seq = start.from + 1n;
    if (seq > MAX_SEQ) {
      throw new SaihmEndpointError(
        0,
        'seq_exhausted',
        `cell '${cellId}' has exhausted its uint64 sequence space`,
      );
    }
    const tier = await this.resolveTier();
    // Known erased while this edit waited (a forget, or a read that found it gone, in this process): refused as above.
    if (opts.cellId !== undefined) this.refuseIfKnownErased(cellId);
    const env = sealCell({
      plaintext,
      kek: this.identity.kek,
      mldsaSecretKey: this.identity.mldsaSecretKey,
      mldsaPubKey: this.identity.mldsaPubKey,
      agentIdHash: this.identity.agentIdHash,
      cellId,
      seq,
      tier,
    });
    const wire = encodeEnvelope(env);
    let r: RememberResult;
    // A new memory's id is drawn here, so nothing is known of it: only an edit's write can end a record.
    const writeTurn = opts.cellId !== undefined ? this.gone.sent() : 0;
    const before = this.recallCache.before();
    try {
      r = await this.call<RememberResult>('saihm_remember', { wire });
    } catch (e) {
      // Any other failure may hide a write that was stored (see `unanswered`).
      if (opts.cellId !== undefined && !refusedAsStale(e)) this.unanswered.set(cellId, toHex(env.publicMeta.commitmentHash));
      // A new memory's id was drawn here at random, so a refusal of it as stale is the endpoint's word alone: passed on.
      if (!refusedAsStale(e) || opts.cellId === undefined) throw e;
      throw staleWriteRefusal(e, await this.whyRefusedAsStale(cellId, start.read));
    }
    // Stored: the memory is live at this version, whatever the marks file below says, and its text is the caller's own.
    if (opts.cellId !== undefined) this.gone.live(cellId, writeTurn);
    this.noteShown(cellId, seq);
    // Advance only after the endpoint accepted the write, and pin the commitment of the envelope
    // THIS process just sealed -- so a later read of a DIFFERENT envelope at this same seq, which a
    // lost response makes possible, is detectable rather than silently accepted.
    try {
      this.seq.observe(cellId, seq, toHex(env.publicMeta.commitmentHash));
    } catch (e) {
      // THE CELL IS STORED. Reaching here means the endpoint accepted the write and the local marks
      // file could not be updated - and only an OPERATOR-NAMED path throws at all, since a defaulted
      // one degrades to memory rather than break an accepted write. A bare `EACCES ... open '<path>'`
      // arriving out of `remember` reads as a failed write, which is the one thing it is not, and the
      // operator's repair for it -- write it again -- burns a second seq on a cell already holding
      // the content. Prefixed rather than replaced so the path Node named still reaches them.
      if (e instanceof Error) {
        try {
          e.message = `cell stored; local sequence marks could not be updated: ${e.message}`;
        } catch {
          /* frozen or getter-only message: the unprefixed error is still the right one to raise */
        }
      }
      throw markPathBearing(e);
    }
    // Delta-cache coherence: a delta recall SKIPS cellIds we already hold, so an in-place UPDATE (or a
    // fresh create) would otherwise be invisible to this client's next recall. Cache the CANONICAL
    // opened cell by re-opening OUR OWN just-sealed envelope — byte-identical to a future recall, with
    // seq + commitmentHash taken from the authenticated envelope, never the endpoint's echo. The cache
    // is a convenience: a successful write must never be reported as failed because of it. An open
    // failure, which only a newer version read while this write's answer was on its way brings about,
    // leaves that newer version in the cache.
    try {
      this.recallCache.upsert(this.openRow(cellId, wire), before, 'saved');
    } catch {
      // Nothing to recover: `upsert` holds in memory what it could not save, and the next save writes
      // it. A `remove` here used to persist again and fail identically. That second throw escaped, and
      // the tool reported a FAILED WRITE for a cell the endpoint had accepted and stored. The line
      // three comments up says a successful write must never be reported as failed because of the
      // cache; an empty catch is what enforces it rather than intending it. The agent's likely
      // response to a false failure is to write the content again, which is how a duplicate cell gets
      // created for a cell that was already there.
    }
    // The receipt is composed from what WE authenticated, not from `r`. Returning the endpoint's echo
    // was the wider mistake: the cache three lines up was already careful to take seq + commitmentHash
    // "from the authenticated envelope, never the endpoint's echo", so the distinction was understood —
    // and then the echo was handed straight to a caller that renders it into the agent's text block as
    // a RECEIPT for a write the agent explicitly asked for. That is a more credible channel than the
    // announcement list these caps were built for. All three values are ours already: `cellId` is
    // caller-supplied or client-generated, `seq` is this client's monotonic counter, and
    // `commitmentHash` is read off the envelope THIS process sealed. Taking them from the response
    // bought nothing and let the endpoint choose them.
    // Resolved ONCE into a local, then type-checked and returned — never read twice. The reason
    // recorded here before was that `r` is `JSON.parse` output and so carries only own data
    // properties, making a second read provably identical. That reason is FALSE, and in the exact
    // case the guard exists for: `r.shardId` is a PROTOTYPE-CHAIN lookup, so when the endpoint's
    // 200 body OMITS `shardId` the read resolves on `Object.prototype`, where an accessor can
    // return a different value on each read. No in-repo pollution vector was found, so this is
    // shape, not an active defect — but resolve-once is cheap and does not depend on that search
    // having been exhaustive, which is why it stays.
    const rawShardId: unknown = r?.shardId;
    const shardId = typeof rawShardId === 'string' ? rawShardId : '';
    // Resolved once, like `shardId`, and only a zoned time is kept: anything else is no time this client can compare.
    const at = isoTime((r as { at?: unknown } | undefined)?.at);
    // After the write, its marks and its cache entry: the grants it left on the previous version. Never throws.
    const shares = await this.reissueStaleShares(cellId, env, r);
    return {
      ...(shares ? { shares } : {}),
      cellId,
      seq: seq.toString(10),
      commitmentHash: toHex(env.publicMeta.commitmentHash),
      at,
      // The one field with no local authority — it names endpoint-side storage, so only the endpoint
      // can know it. Brought to the declared type rather than cast into a lie (an omitted field would
      // otherwise be `undefined` typed `string`), and fenced again at every render site.
      //
      // A `typeof` TEST, not `String(v)`, because `String` is not total: it recurses through nested
      // arrays, so a JSON array nested 4,000 deep — an 8 KB response body that `JSON.parse` accepts
      // without complaint — throws `RangeError: Maximum call stack size exceeded` from inside this
      // expression. That escaped the tool handler as a bare stack-overflow string with no SAIHM
      // prefix and no attribution, reading to the agent as a bug in its own client. The render fence
      // guards its own coercion for the same reason; this one is upstream of it and needed its own.
      // A shard id that is not a string is not a shard id, so there is nothing to salvage by
      // stringifying it.
      //
      // RESOLVED ONCE, above, not re-read here. Written inline as
      // `typeof r?.shardId === 'string' ? r.shardId : ''` this reads the property TWICE — once to
      // test it, once to take it — and the two reads are not guaranteed to agree. A getter that
      // returns a short string to the guard and 5,000 characters to the taker defeats it; that was
      // measured, not supposed. Unreachable today because `r` is `JSON.parse`d and so carries only
      // data properties, but the guard is written to be true of its own expression rather than of a
      // fact about a caller three frames away.
      shardId,
    };
  }

  /**
   * Read what a search found missing (0.18.0), with the load that is under way in this process or a new one. Searches made
   * at once thus read each memory once between them, and none waits for another where nothing is missing.
   */
  private loadOf(missing: readonly string[], listed: Listed, since: number): MemoryLoad {
    const under = this.loading;
    const load = under ?? new MemoryLoad();
    for (const id of missing) load.want(id, { v: listed.versions.get(id)!, since, heard: listed.heard });
    load.listed = listed.versions;
    if (under === undefined) {
      this.loading = load;
      // Begun once the search that asked for it waits for it. A step's answer is nobody's own: kept from the notes of the call
      // that began the load (see `answerNotes`). Where the endpoint knows no steps, its answer is that call's, as it always was.
      const run = (): void => queueMicrotask(() => void this.runLoad(load, listed.steps));
      if (listed.steps === undefined) run();
      else answerNotes.run(new Map(), run);
    }
    return load;
  }

  /**
   * Read the memories of `load`, a step at a time (0.18.0): each step is opened, put into the copy and saved before the next
   * one is asked for, so what was read, and counted, is here whatever comes after it. A step that did not come whole is
   * asked for again, half as large, under the same number, which costs nothing more. Never throws: how it ended is said
   * to the searches that wait.
   */
  private async runLoad(load: MemoryLoad, offer: StepsOffer | undefined): Promise<void> {
    const ended = this.recallCache.underWay();
    const size = new StepSize(offer?.maxBytes);
    const number = stepNumber();
    let byName = offer !== undefined;
    let [failures, barren] = [0, 0];
    let end: LoadEnd = 'done';
    let failure: unknown;
    try {
      if (!byName && load.queue.size > size.memories) await this.inOrder(load);
      for (;;) {
        if (!load.wanted) {
          end = 'unwanted';
          break;
        }
        if (load.queue.size === 0) {
          if (!load.looking) break;
          await this.lastLook(load);
          continue;
        }
        if (!(await this.turnToLoad(load))) continue;
        this.recallCache.takeIn();
        this.dropRead(load);
        if (load.queue.size === 0) continue;
        const ids = this.stepIds(load, byName ? Math.ceil(size.maxBytes / LEAST_ROW_BYTES) : size.memories);
        const before = this.asking();
        const seen: AnswerSize = {};
        const sentAt = performance.now();
        const beat = setInterval(() => this.loadLease?.refresh(), LOAD_BEAT_MS).unref();
        let step: TakenStep | null;
        try {
          step = byName ? await this.askStep(ids, size.maxBytes, number, seen) : await this.askDelta(ids, load.listed, seen);
        } catch (e) {
          failures++;
          if (failures >= STEP_TRIES || !mayAskAgain(e, byName) || (!size.failed() && !byName)) throw e;
          clearInterval(beat);
          if (failures > 1) load.defer(ids[0]!); // one too long for this connection holds up no other
          await new Promise((r) => setTimeout(r, failures * STEP_PAUSE_MS));
          continue;
        } finally {
          clearInterval(beat);
        }
        if (step === null) {
          byName = false; // switched off at the endpoint since it listed: nothing was read, and nothing counted
          continue;
        }
        failures = 0;
        this.loadLease?.refresh(); // fresh again for as long as opening and saving the step takes
        const brought = this.takeStep(load, ids, step, before);
        if (!brought) load.turn();
        size.came(performance.now() - sentAt, seen.bytes ?? 0);
        load.steps++;
        this.loadLease?.refresh();
        if (load.queue.size === 0) this.lookAgain(load);
        load.progress();
        if (step.stopped === 'allowance' && load.queue.size > 0) {
          end = 'allowance';
          break;
        }
        barren = brought ? 0 : barren + 1;
        if (barren >= STEP_TRIES) {
          end = 'unreadable';
          break;
        }
      }
    } catch (e) {
      end = 'failed';
      failure = e;
    } finally {
      if (load.order !== undefined) this.recallCache.arrange(load.order);
      this.loading = undefined;
      this.loadLease?.release();
      ended();
      load.finish(end, failure);
    }
  }

  /**
   * Put what is still to be read in the order the memories were first saved, from an endpoint whose listing does not state it:
   * its answer to a recall that reads nothing names every memory in that order.
   */
  private async inOrder(load: MemoryLoad): Promise<void> {
    const { live, beside } = await this.askDelta([], load.listed);
    load.beside = beside;
    const queued = new Map(load.queue);
    load.queue.clear();
    for (const id of live ?? []) if (queued.has(id)) load.queue.set(id, queued.get(id)!);
    for (const [id, w] of queued) load.queue.set(id, w); // the rest, where it was
  }

  /** The ids the next step names: `most` of them, and no more than a request carries. */
  private stepIds(load: MemoryLoad, most: number): string[] {
    const ids: string[] = [];
    let bytes = 0;
    for (const [id] of load.queue) {
      bytes += Buffer.byteLength(JSON.stringify(id)) + 1;
      if (ids.length > 0 && (ids.length >= Math.min(most, MAX_STEP_IDS) || bytes > STEP_IDS_BYTES)) break;
      ids.push(id);
    }
    return ids;
  }

  /** Whether a listing is due once nothing is left to read: after several steps, or some seconds (see {@link lastLook}). */
  private lookAgain(load: MemoryLoad): void {
    load.looking = load.steps > 1 || performance.now() - load.started > LOOK_AGAIN_MS;
  }

  /** Leave out of `load` what is here by now: read by another session on this device, or read or saved by another call of this one. */
  private dropRead(load: MemoryLoad): void {
    const n = load.queue.size;
    for (const [id, { v, since, heard }] of load.queue) {
      const held = this.recallCache.held(id);
      if (held !== undefined && this.currentHere(held, v, since, heard)) load.queue.delete(id);
    }
    if (load.queue.size === n) return;
    if (load.queue.size === 0) this.lookAgain(load);
    load.progress();
  }

  /**
   * The listing once more at the end of a load that took a while (0.18.0): a memory erased elsewhere meanwhile leaves the
   * copy before the searches that waited answer. When it cannot be had they answer as of their own listing.
   */
  private async lastLook(load: MemoryLoad): Promise<void> {
    try {
      const askedAt = performance.now();
      const before = this.recallCache.before();
      const marked = new Set(this.seq.marked());
      const listed = await this.checkedVersions(before, (cause) => cause);
      if (listed.kind === 'complete') load.last = { versions: this.settledList(listed, before, marked), askedAt };
    } catch {
      /* as of the listing each search began with */
    }
    load.steps = 0;
    load.looking = false;
    load.progress();
  }

  /** What is known when a step is asked for: as for any other read, and the turn (see {@link GoneRecords}). */
  private asking(): Before & { readonly turn: number } {
    return { ...this.recallCache.before(), turn: this.gone.sent() };
  }

  /** One step by the ids of the memories (0.18.0), or null from an endpoint that does not know steps. */
  private async askStep(ids: readonly string[], maxBytes: number, number: string, seen: AnswerSize): Promise<TakenStep | null> {
    const r = await this.call<unknown>('saihm_recall', { listOnly: true, cellIds: ids, maxBytes, step: number }, seen);
    return stepAnswerFrom(r, new Set(ids), malformedStep);
  }

  /**
   * The same from an endpoint that knows no steps: a recall that names every other memory as held here, so that it reads
   * these alone. With no ids it reads nothing, and answers with the pointers to memories shared with this identity. An
   * endpoint without that recall either answers with every memory, and that is taken as it is. One saved elsewhere since the
   * listing comes with it, was counted, and is kept.
   */
  private async askDelta(ids: readonly string[], listed: ReadonlyMap<string, ListedVersion>, seen?: AnswerSize): Promise<TakenStep> {
    const asked = new Set(ids);
    const known = new Set<string>();
    for (const [id] of listed) if (!asked.has(id)) known.add(id);
    for (const c of this.recallCache.all()) if (!asked.has(c.cellId)) known.add(c.cellId);
    const r = await this.call<unknown>('saihm_recall', { knownCellIds: [...known] }, seen);
    const o = r as { mode?: unknown; added?: unknown; liveCellIds?: unknown } | null;
    const delta = typeof o === 'object' && o !== null && !Array.isArray(o) && o.mode === 'delta' && Array.isArray(o.added) && Array.isArray(o.liveCellIds) ? o : undefined;
    const all: unknown = delta?.added ?? r;
    if (!Array.isArray(all)) throw new SaihmEndpointError(502, 'malformed_response', 'endpoint returned a malformed recall response');
    const live = delta === undefined ? undefined : new Set((delta.liveCellIds as unknown[]).filter((id): id is string => typeof id === 'string'));
    const rows = (all as unknown[]).filter((x) => !isPointer(x));
    const named = new Set(rows.map((x) => (x as { cellId?: unknown } | null)?.cellId));
    const absent = ids.filter((id) => !named.has(id));
    return {
      rows,
      gone: live === undefined ? [] : absent.filter((id) => !live.has(id)),
      unreadable: live === undefined ? absent : absent.filter((id) => live.has(id)),
      stopped: 'end',
      left: undefined,
      beside: { ...this.pointersFrom((all as unknown[]).filter(isPointer)), ...announcedAs(r) },
      ...(live !== undefined ? { live } : {}),
    };
  }

  /**
   * Take in what a step brought, in one run that nothing interrupts: its memories, opened, go into the copy, and the copy is
   * saved. An answer with a memory that was not asked for, or with one twice, is refused whole, as a recall's is: the endpoint
   * could put an older version next to the live one. A memory that does not open is kept from `load`'s searches, with its
   * error, and holds up no other. Returns whether anything came of the step.
   */
  private takeStep(load: MemoryLoad | undefined, ids: readonly string[], step: TakenStep, before: Before & { readonly turn: number }): boolean {
    const asked = new Set(ids);
    const cells: RecalledCell[] = [];
    const settled = new Set<string>(step.gone);
    const refused = new Map<string, unknown>();
    for (const raw of step.rows) {
      const label: unknown = (raw as { cellId?: unknown } | null)?.cellId;
      let id: string | undefined;
      try {
        const { cells: opened, passed } = this.openRecallRows([raw], before.since);
        id = opened[0]?.cellId ?? passed[0];
        if (id === undefined) continue; // no envelope in it: left out, as a recall's row is
        cells.push(...opened);
      } catch (e) {
        if (typeof label !== 'string' || !asked.has(label)) throw e;
        refused.set((id = label), alone(e));
      }
      if (settled.has(id) || (step.beside === undefined && !asked.has(id))) throw malformedStep('a memory not asked for, or sent twice');
      settled.add(id);
    }
    this.recallCache.step({ rows: cells, gone: step.gone, since: before.since, erasedBefore: before.erased });
    for (const id of step.gone) this.gone.found(id);
    this.markSearched(cells, before.turn); // whoever still waits: an older version sent after them is refused, also without a copy
    try {
      this.recallCache.save();
    } catch {
      // What it read stays here, and the save stays due: the next one tries it again (see `copyNotice`).
    }
    if (load === undefined) return settled.size > 0;
    if (step.beside !== undefined) load.beside = step.beside;
    // Not one that a search wants by a list that came after this step was sent, unless what the step brought is what that list
    // states: this answer may be older than the list, and the memory is asked for once more.
    const over = (id: string): boolean => {
      const [w, held] = [load.queue.get(id), this.recallCache.held(id)];
      return w !== undefined && (w.heard < before.since || (held !== undefined && this.currentHere(held, w.v, w.since, w.heard))) && load.queue.delete(id);
    };
    for (const id of settled) {
      const v = load.queue.get(id)?.v;
      if (v === undefined || !over(id) || !refused.has(id)) continue;
      load.refused.set(id, refused.get(id));
      this.shut.set(id, { commitment: v.commitment, why: refused.get(id) });
    }
    // Asked for, and at the end of the step neither sent nor gone: not readable just now, whether the endpoint names it or not.
    for (const id of step.stopped === 'end' ? ids : step.unreadable) if (!settled.has(id) && over(id)) load.unreadable.add(id);
    return settled.size > 0;
  }

  /**
   * End the reading that goes on after a search has answered with a part ({@link ReadOpts.withinMs}), before its next step
   * (0.18.0), and let none go on from here: a later search reads while its caller waits. What was read stays in the copy. The
   * MCP server calls it once its host has gone.
   */
  stopLoading(): void {
    this.readsOn = false;
    this.loading?.stop();
  }

  /** The listed memories this device does not hold in their current version, in the listing's order (see {@link currentHere}). */
  private lacking(versions: ReadonlyMap<string, ListedVersion>, since: number, heard: number): string[] {
    const out: string[] = [];
    for (const [id, v] of versions) {
      const held = this.recallCache.held(id);
      if (held === undefined || !this.currentHere(held, v, since, heard)) out.push(id);
    }
    return out;
  }

  /** The listed memories held here in their current version, each a copy of its own, in the order they came here. */
  private heldNow(versions: ReadonlyMap<string, ListedVersion>, since: number, heard: number): RecalledCell[] {
    const out: RecalledCell[] = [];
    for (const c of this.recallCache.all()) {
      const v = versions.get(c.cellId);
      if (v !== undefined && this.currentHere(c, v, since, heard)) out.push({ ...c });
    }
    return out;
  }

  /**
   * Whether `cell`, the version the copy holds, is current by a list asked for when the count was `since` and complete when it
   * was `heard`: the version `v` it states ({@link atListedVersion}); or a later word, never below a mark held here: the one
   * the service answered when it was asked for this memory once that list was here (0.18.0), or a newer one that came here
   * after it was asked for. One newer than listed that was here before is asked for again: an endpoint rolled back below what
   * this device holds is seen where its version is read.
   */
  private currentHere(cell: RecalledCell, v: ListedVersion, since: number, heard: number): boolean {
    if (this.atListedVersion(cell, v)) return true;
    if (numberOf(cell) < (this.seq.current(cell.cellId) ?? 0n)) return false;
    return this.recallCache.readSince(cell.cellId, heard) || (numberOf(cell) > numberListed(v) && this.recallCache.changedSince(cell.cellId, since));
  }

  /**
   * What an answer says when the copy on this device could not be saved (0.17.0): once, until a save succeeds or there is
   * worse to say, which is that an erased memory may still be in the file. No call fails for it.
   */
  private copyNotice(whole = true): CopyNotice {
    const now = this.recallCache.unsaved;
    if (now === undefined) this.copySaid = undefined;
    if (now === undefined || now === this.copySaid || this.copySaid === 'erased') return {};
    this.copySaid = now;
    const file = this.recallCache.cachePath ?? 'its file';
    return { localCacheResidual: now === 'erased' ? copyMayRemain('an erased memory', file) : copyUnsaved(file, whole) };
  }

  /**
   * What a search's answer says of what could not be saved here: the marks file the operator named (0.18.0), once until it
   * can be written, or else the copy. `whole`: every memory was looked at.
   */
  private notSaved(whole: boolean): CopyNotice {
    const code = this.seq.unsaved;
    const said = code === this.marksSaid;
    this.marksSaid = code;
    return said || code === undefined ? this.copyNotice(whole) : { localCacheResidual: marksUnsaved(code, whole) };
  }

  /**
   * Whether `cell`, the version the copy holds, is the very version `v` lists: its commitment AND a sequence number equal to
   * the copy's, with no mark here above it. Such a cell is answered from the copy, and marked with the answer, so an edit
   * built on it is checked as after a read: without the mark the edit re-read the live version and was stored over another
   * device's newer one, where with the copy off it is refused (measured). It cannot refuse a valid edit: the listing's
   * number is the one the endpoint's stale check compares (measured in its source), so an edit at the next number is
   * refused only if a write landed after the listing. A cell listed with a number other than the copy's, or one whose mark
   * here is higher (an endpoint rolled back below what this identity has seen), is asked for again: read and marked from its
   * own version, where the read path's rollback check sees it. No pin check is needed: every path that pins a version here
   * also puts that version in the copy (see `keepInCopy`), and the read path refuses a second envelope at a pinned number, so
   * the copy never holds another version at a number pinned here.
   */
  private atListedVersion(cell: RecalledCell, v: ListedVersion): boolean {
    // A version listed with no number is the copy's own version at the copy's number (0.14.3): the commitment is the
    // hash of its ciphertext, whose seal binds its number, and the copy took that number from the version it opened.
    // It was read at every recall instead, and charged each time, though nothing could be learnt from the read.
    const seq = seqFromDecimal(cell.seq);
    if (v.commitment !== cell.commitmentHash || seq === null || (v.seq !== null && v.seq !== cell.seq)) return false;
    return seq >= (this.seq.current(cell.cellId) ?? seq);
  }

  /**
   * The complete version listing of this identity's own cells, as cellId to its version: every page read until `next` is
   * null. `recall-all` when a page is answered with a recall-all array: an endpoint
   * without the listing, or with it switched off, ignores `listOnly` and answers with every cell, and that answer is
   * the full recall, returned with the copy's count from before it was asked for, so it is used once and never
   * asked twice. Anything else that is not a complete listing THROWS, with nothing more asked or charged: a refusal or
   * failure of any page, a page this client cannot read, a cell listed twice, a `next` that does not move forward, more
   * than {@link MAX_COPY_LISTING_PAGES} pages, or a pass that runs past the share pass's bound in time
   * ({@link SHARES_PASS_DEADLINE_MS}, checked when each page arrives: the time between pages is this client's own).
   * A full recall in its place would charge every memory, and past the answer size limit fail after that.
   * `failed` is what a failure is thrown as: for a recall with the copy on, one that says the copy was not used.
   * `steps` is what the last page says of reading in steps (0.18.0).
   */
  private async ownVersions(failed: (cause: unknown) => unknown): Promise<Omit<Listed, 'twice' | 'heard'> | AllRead> {
    const versions = new Map<string, ListedVersion>();
    const deadline = Date.now() + SHARES_PASS_DEADLINE_MS;
    const overdue = (): unknown =>
      failed(
        new SaihmEndpointError(408, 'timeout', `the service's list of your memories took more than ${SHARES_PASS_DEADLINE_MS / 60_000} minutes`),
      );
    let after: string | undefined;
    let asOf: string | undefined;
    let needNewer = 0;
    for (let pages = 0; pages < MAX_COPY_LISTING_PAGES; pages++) {
      const since = this.recallCache.version;
      let r: unknown;
      try {
        r = await this.call<unknown>('saihm_recall', after === undefined ? { listOnly: true } : { listOnly: true, after });
      } catch (e) {
        throw failed(e);
      }
      if (Array.isArray(r)) return { kind: 'recall-all', rows: r, since };
      if (Date.now() > deadline) throw overdue();
      let page: VersionListing;
      try {
        page = versionListingFrom(r);
      } catch (e) {
        throw failed(e);
      }
      if (pages === 0) asOf = page.asOf;
      needNewer = Math.max(needNewer, needNewerIn(r) ?? 0);
      for (const c of page.cells) {
        if (versions.has(c.cellId)) {
          throw failed(new SaihmEndpointError(502, 'malformed_response', "the service's list of your memories named one twice"));
        }
        versions.set(c.cellId, c);
      }
      if (page.next === null) {
        const steps = stepsOfferOf(r);
        return { kind: 'complete', versions: inPlace(versions), ...(asOf !== undefined ? { asOf } : {}), ...(steps !== undefined ? { steps } : {}), ...(needNewer > 0 ? { needNewer } : {}) };
      }
      if (after !== undefined && page.next <= after) {
        throw failed(
          new SaihmEndpointError(502, 'malformed_response', "the service's list of your memories did not move forward from one page to the next"),
        );
      }
      after = page.next;
    }
    throw failed(
      new SaihmEndpointError(502, 'malformed_response', `the service's list of your memories ran past ${MAX_COPY_LISTING_PAGES} pages`),
    );
  }

  /**
   * {@link ownVersions}, asked for a second time when the first one leaves out a memory this device holds (0.18.0): a page
   * that was lost on the endpoint's side reads like the erasure of every memory on it. A memory on either list is there, and
   * the later one has the word on its version. What both leave out is gone (see {@link settledList}).
   */
  private async checkedVersions(before: Before, failed: (cause: unknown) => unknown): Promise<Listed | AllRead> {
    const first = await this.ownVersions(failed);
    if (first.kind === 'recall-all') {
      this.lastList = undefined; // its listing is switched off: a read by id would be answered, and counted, with every memory
      return first;
    }
    const lacks = (c: RecalledCell): boolean => !first.versions.has(c.cellId) && !this.recallCache.changedSince(c.cellId, before.since);
    if (!this.recallCache.all().some(lacks)) return { ...first, twice: false, heard: this.recallCache.version };
    const second = await this.ownVersions(failed);
    if (second.kind === 'recall-all') {
      this.lastList = undefined;
      return second;
    }
    for (const [id, v] of second.versions) first.versions.set(id, v);
    return { ...second, versions: inPlace(first.versions), twice: true, heard: this.recallCache.version };
  }

  /**
   * One page of this identity's memories, each by its first line (0.17.0): what a caller that has read nothing chooses
   * from. IT READS NO MEMORY. It asks for the complete version listing, which the hosted service counts against no
   * allowance, and takes each line from this device's own copy, only where the copy holds the newest version the listing
   * and this device's marks know (see `holdsNewest`): an older version's line is never given. A memory without a line
   * says why (see {@link FirstLineRow.copy}). Nothing here counts as shown, so no update may start from a first line
   * (see {@link RememberOpts.cellId}).
   *
   * THE ORDER is made of what this device knows, since the listing carries no times: first the memories that start with
   * SAIHM-PROFILE, which every session looks for; then up to {@link NOT_LOADED_FIRST} that this device does not hold in
   * their current version, so what was written elsewhere is seen; then the others, the one whose current version came to
   * this device last before the one it has had longest; and last the rest of those it does not hold. Of these only the
   * ids can be shown, so a page never runs on from the first lines into them.
   *
   * Page with `after` (the previous page's `next`) until `next` is null. ONE ORDER FOR THE WHOLE WALK: it is worked out for
   * the first page and kept in this process, so each memory that was there then and still is, is named once, whatever is
   * saved, erased or read between two pages; each row says what is true when its page is made. A memory saved since is on
   * the next list. A cursor of a list this process did not make (some hosts start one for every call) goes on through all
   * the memories in the order of their ids, which needs nothing kept: each is then named, some a second time.
   *
   * Like a recall, a complete listing that leaves out a memory this device holds takes it out of the copy (see
   * `settledList`). An endpoint without the listing answers with every memory instead: that is a full recall,
   * returned as one ({@link FirstLinesUnlisted}) and never asked twice.
   */
  async firstLines(after?: string, opts: ReadOpts = {}): Promise<FirstLinesPage | FirstLinesUnlisted> {
    const turn = this.gone.sent();
    this.recallCache.takeIn();
    const before = this.recallCache.before();
    const marked = new Set(this.seq.marked());
    const listed = await this.checkedVersions(before, (cause) => cause);
    if (listed.kind === 'recall-all') {
      return { kind: 'recall', recall: await this.recallAnswer(undefined, opts, { rows: listed.rows, since: listed.since, turn, erasedBefore: before.erased }) };
    }
    // NOTHING BELOW AWAITS, so the page is one moment's.
    const versions = this.settledList(listed, before, marked);
    this.lastList = versions;
    const left = listed.steps?.left;
    return {
      ...this.firstLinesPage(versions, after, before.erased),
      ...(left === undefined ? {} : { readsLeft: left === null ? null : Number(left) }),
      ...(listed.asOf !== undefined ? { asOf: listed.asOf } : {}),
      ...(listed.needNewer !== undefined ? { needNewer: listed.needNewer } : {}),
      ...this.copyNotice(),
    };
  }

  /**
   * A complete listing with what this process has learnt since it was asked for (after `before`): a memory saved meanwhile
   * is on it, one erased meanwhile is not. It is read from the key records, which a storage fault leaves alone, so what two
   * listings leave out is gone (0.18.0: one alone may have lost a page). It leaves the copy, and is known erased here if this
   * device had read or saved it by then (`marked`; see {@link GoneRecords}). One held here is asked about twice at once
   * ({@link checkedVersions}); one this device only has a mark for is known erased at the second listing in a row that lacks
   * it, and until then an edit of it asks. A copy that cannot be written fails nothing: the text is gone from memory now, and
   * from the file at the next save that succeeds.
   */
  private settledList(
    { versions, twice, heard }: Listed,
    before: Before,
    marked: ReadonlySet<string>,
  ): Map<string, ListedVersion> {
    const { since } = before;
    this.upToDate(versions, before, heard);
    const gone: string[] = [];
    for (const c of this.recallCache.all()) if (!versions.has(c.cellId) && !this.recallCache.changedSince(c.cellId, since)) gone.push(c.cellId);
    const absent = new Set<string>();
    for (const id of marked) if (!versions.has(id) && !this.recallCache.changedSince(id, since)) absent.add(id);
    for (const id of absent) if (twice || this.absentOnce.has(id)) this.gone.found(id);
    this.absentOnce = absent;
    try {
      this.recallCache.remove(gone);
    } catch {
      /* unwritable: see above */
    }
    return versions;
  }

  /**
   * Put into a listing asked for after `before`, and complete when the count was `heard`, what this process has saved or erased
   * since it asked, or asked for by its id since it came: see {@link settledList}.
   */
  private upToDate(versions: Map<string, ListedVersion>, before: Before, heard: number): void {
    this.recallCache.listed(versions, before.since, before.erased);
    for (const [id] of versions) if (this.recallCache.leftSince(id, before.since)) versions.delete(id);
    for (const c of this.recallCache.all()) {
      const v = versions.get(c.cellId);
      const later = this.recallCache.savedSince(c.cellId, before.since) || this.recallCache.readSince(c.cellId, heard);
      if (later && (v === undefined || numberOf(c) > numberListed(v))) {
        versions.set(c.cellId, { cellId: c.cellId, seq: c.seq, commitment: c.commitmentHash });
      }
    }
  }

  /**
   * The order a page of the list goes by, and where in it the page starts (see {@link firstLines}): a new one for the first
   * page, that page's own for the later ones, and the order of the ids for a cursor of a list this process does not know.
   */
  private walkFrom(versions: ReadonlyMap<string, ListedVersion>, after: string | undefined): { name: string; ids: readonly string[]; rest: number; at: number } {
    const [, name = '', place = ''] = /^lines:([0-9a-f]{8}):([0-9]{1,9})$/.exec(after ?? '') ?? [];
    const kept = this.walks.get(name);
    if (kept !== undefined) return { name, ...kept, at: Number(place) };
    if (after !== undefined) {
      const ids: string[] = [];
      for (const [id] of versions) ids.push(id);
      ids.sort();
      const from = after.startsWith(BY_ID_CURSOR) ? after.slice(BY_ID_CURSOR.length) : undefined;
      const at = from === undefined ? 0 : ids.findIndex((id) => id > from);
      return { name: '', ids, rest: ids.length, at: at < 0 ? ids.length : at };
    }
    const profiles: string[] = [];
    const lines: string[] = [];
    const notHeld: string[] = [];
    const inCopy = new Set<string>();
    for (const cell of this.recallCache.configured ? this.recallCache.newestHereFirst() : []) {
      const v = versions.get(cell.cellId);
      if (v === undefined) continue;
      inCopy.add(cell.cellId);
      (startsAsProfile(cell.plaintext) ? profiles : this.holdsNewest(cell, v) ? lines : notHeld).push(cell.cellId);
    }
    const lacking: string[] = [];
    for (const [id] of versions) if (!inCopy.has(id)) lacking.push(id);
    // The last one saved first (0.18.0), where the listing says so, as among the lines.
    for (const id of lacking.length > 0 && versions.get(lacking[0]!)!.n !== undefined ? lacking.reverse() : lacking) notHeld.push(id);
    const first = [...profiles, ...notHeld.slice(0, NOT_LOADED_FIRST), ...lines];
    const walk = { ids: [...first, ...notHeld.slice(NOT_LOADED_FIRST)], rest: first.length };
    const fresh = randomBytes(4).toString('hex');
    this.walks.set(fresh, walk);
    for (const [old] of this.walks) if (this.walks.size > WALKS_KEPT) this.walks.delete(old);
    return { name: fresh, ...walk, at: 0 };
  }

  /** The page of the list of first lines after the cursor `after`, from the complete listing `versions` (see {@link firstLines}). */
  private firstLinesPage(versions: ReadonlyMap<string, ListedVersion>, after: string | undefined, erasedBefore: ReadonlyMap<string, string> | undefined): FirstLinesPage {
    const { name, ids, rest, at } = this.walkFrom(versions, after);
    // The memories whose newest version this device does not hold, each by its id and why: no first line can be shown. Those
    // whose id only the endpoint words, and longer than one is shown, are counted alone.
    const apart = new Map<string, FirstLineRow>();
    const unnamed = new Set<string>();
    const refused: Array<{ cellId: string; why: unknown }> = [];
    const idAlone = new Set<string>();
    // By its id alone, too: one an erasure line has named since the list was asked for (see `RecallCache.apply`); and every one
    // where no copy is kept, also while a search holds them for its own answer (0.18.0).
    const named = this.recallCache.erasedNow();
    for (const [cellId, v] of versions) {
      const apartOnly = !this.recallCache.configured || (named?.has(cellId) === true && named.get(cellId) !== erasedBefore?.get(cellId));
      const held = apartOnly ? undefined : this.recallCache.held(cellId);
      if (held !== undefined && this.holdsNewest(held, v)) continue;
      const profile = held !== undefined && startsAsProfile(held.plaintext);
      apart.set(cellId, { cellId, seq: v.seq, copy: held === undefined ? 'none' : 'older', ...(profile ? { profile } : {}) });
      if (!profile) idAlone.add(cellId);
      const shut = this.shut.get(cellId);
      if (held === undefined && cellId.length > FIRST_LINES_ID_MAX_CHARS) unnamed.add(cellId);
      else if (shut?.commitment === v.commitment) refused.push({ cellId, why: shut.why });
    }
    this.idAloneAtList = idAlone;
    const there = (id: string): boolean => versions.has(id) && !unnamed.has(id);
    const stop = ids.slice(at, rest).some(there) ? rest : ids.length;
    const rows: FirstLineRow[] = [];
    let bytes = 0;
    let next = at;
    for (; next < stop && rows.length < FIRST_LINES_PAGE_MAX; next++) {
      const id = ids[next]!;
      if (!there(id)) continue; // erased since the walk began, or counted alone
      const row = apart.get(id) ?? lineRowOf(this.recallCache.held(id)!);
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (rows.length > 0 && bytes > FIRST_LINES_PAGE_BYTES) break;
      rows.push(row);
    }
    const left = ids.slice(next).filter(there);
    return {
      kind: 'list',
      rows,
      total: versions.size,
      notLoaded: apart.size,
      next: left.length === 0 ? null : name === '' ? BY_ID_CURSOR + rows[rows.length - 1]!.cellId : `${FIRST_LINES_CURSOR}${name}:${next}`,
      linesFollow: left.some((id) => !apart.has(id)),
      unnamed: unnamed.size,
      ...(refused.length === 0 ? {} : { refused }),
    };
  }

  /**
   * Whether `cell`, the version the copy holds, is the newest one known of its memory: the one `v` lists, or a later one,
   * which this device saved or read after the page that lists it was made.
   */
  private holdsNewest(cell: RecalledCell, v: ListedVersion): boolean {
    const held = numberOf(cell);
    return this.atListedVersion(cell, v) || (held > numberListed(v) && held >= (this.seq.current(cell.cellId) ?? held));
  }

  private async recallRawOne(
    cellId: string,
  ): Promise<{ found: boolean; wire?: WireEnvelope }> {
    const r = await this.call<unknown>('saihm_recall', { cellId });
    if (typeof r !== 'object' || r === null || Array.isArray(r)) {
      throw new SaihmEndpointError(
        502,
        'malformed_response',
        'endpoint returned a malformed recall response',
      );
    }
    return r as { found: boolean; wire?: WireEnvelope };
  }

  /**
   * Recall + open ALL of this agent's cells, optionally keyword-filtered (client-side) by `query`.
   * All-or-nothing: a cell that fails read-integrity (malformed / foreign / undecryptable) throws a
   * typed {@link SaihmEndpointError} naming it, rather than being silently dropped (silent drops
   * would hide data loss). `forget` such a cell to exclude it. So does a recall that could not look at every memory
   * (0.18.0): `quota_hard_cap` when the plan has no reads left, `memories_unreadable` when the service could not read some
   * just now, or the failure that stopped the reading. What was read stays on this device, and is not counted again.
   */
  async recall(query?: string): Promise<RecalledCell[]> {
    return (await this.recallWithShared(query)).cells;
  }

  /**
   * {@link recall}, but also returning the share announcements the SAME response carried — pointers to
   * cells OTHER agents have granted to this one.
   *
   * The announcements are bound to the RESPONSE, never to the client: there is no accessor and no
   * instance state to go stale, so concurrent recalls cannot cross-attribute their announcement sets
   * (a hostile endpoint controls interleaving simply by delaying a response) and a FAILED recall
   * cannot leave a previous set readable. A caller that wants only its own memories should keep
   * calling {@link recall}, whose contract is unchanged.
   *
   * `announcements` is `[]` — never absent — when the endpoint announced none, which is also what an
   * endpoint with shared discovery switched off returns and what every endpoint predating the feature
   * returns. UNAUTHENTICATED POINTERS, NOT MEMORIES: read {@link SharedAnnouncement} before surfacing
   * them. To actually read one, obtain the sharer's agent ID out-of-band (from the user, never from
   * the announcement) and call {@link recallShared} — that path, and only that path,
   * authenticates the grant.
   */
  async recallWithShared(query?: string, opts: ReadOpts = {}): Promise<RecallWithShared> {
    return this.recallAnswer(query, opts);
  }

  /**
   * {@link recallWithShared}. `given` is every memory already read: what an endpoint without the version listing answered
   * when the list of first lines asked for one (see {@link firstLines}), with what was noted before that request.
   *
   * THE FREE LIST FIRST, THEN ONLY WHAT IS MISSING HERE (0.18.0). The list says which memories there are and in which version,
   * and costs no read. What this device holds in that version is answered from here; the rest is read by its ids, a step at a
   * time ({@link runLoad}), however many there are. Until 0.17.0 it was asked for in one answer, which failed past some 1,300
   * memories and was counted at every try. The list is asked for afresh by every search: `remember`, `forget`, a read by id
   * and other sessions change the copy at any moment, and the endpoint picks the interleaving simply by choosing when to
   * answer, so what the answer holds is worked out at the end, in one run that nothing interrupts, against what this
   * process has learnt since it asked.
   */
  private async recallAnswer(query: string | undefined, opts: ReadOpts, given?: Omit<AllRead, 'kind'> & AskedWith, round = 1): Promise<RecallWithShared> {
    this.noticeIfRecallIsUncached();
    const until = performance.now() + (opts.withinMs ?? Infinity);
    const matches = recallQueryMatcher(query);
    // The memories the answer holds: these and no others are shown to the caller by it (see `shown`), so it is made last.
    const answer = (cells: RecalledCell[]): Pick<RecallWithShared, 'cells' | 'searched' | 'words' | 'profiles'> => {
      const kept = matches === undefined ? cells : cells.filter((c) => matches(c.plaintext));
      const words = kept.length > 0 || cells.length === 0 ? [] : wordCounts(query, cells);
      const profiles =
        matches === undefined ? [] : cells.filter((c) => this.idAloneAtList.has(c.cellId) && startsAsProfile(c.plaintext) && !matches(c.plaintext));
      if (opts.signal?.aborted !== true) {
        if (this.recallsCountAsShown) this.countAsShown(kept);
        for (const c of cells) this.idAloneAtList.delete(c.cellId);
      }
      return { cells: kept, searched: cells.length, ...(words.length > 0 ? { words } : {}), ...(profiles.length > 0 ? { profiles: profiles.map(lineRowOf) } : {}) };
    };
    const ended = this.recallCache.underWay();
    try {
      if (given !== undefined) return this.allAtOnce(given, answer);
      opts.signal?.throwIfAborted();
      const turn = this.gone.sent();
      const before = this.recallCache.before();
      const marked = new Set(this.seq.marked());
      const listed = await this.checkedVersions(before, this.recallCache.configured ? copyCheckFailed : (cause) => cause);
      if (listed.kind === 'recall-all') return this.allAtOnce({ rows: listed.rows, since: listed.since, turn, erasedBefore: before.erased }, answer);
      opts.signal?.throwIfAborted();
      const listedAt = performance.now();
      const versions = this.settledList(listed, before, marked);
      this.lastList = versions; // a read by id after a search asks as one after the list does (0.18.0)
      let missing = this.lacking(versions, before.since, listed.heard);
      // What another search has asked for, such as a loadAll, is on its way and not this one's to weigh.
      const coming = this.loading?.wanted === true ? this.loading.queue : undefined;
      const shut = (id: string): unknown => (opts.parts === true && opts.readAll !== true && this.shut.get(id)?.commitment === versions.get(id)?.commitment ? this.shut.get(id)?.why : undefined);
      const ask = missing.filter((id) => shut(id) === undefined);
      const tooMany = opts.parts === true && opts.readAll !== true ? tooManyReads(ask.filter((id) => coming?.has(id) !== true).length, listed.steps) : undefined;
      const pointers = listed.steps === undefined ? undefined : this.pointersAlone();
      pointers?.catch(() => undefined); // heard below, once the memories are here
      let load: MemoryLoad | undefined;
      if (ask.length > 0 && tooMany === undefined) {
        const asked = ask;
        load = this.loadOf(asked, listed, before.since);
        await load.settled(asked, until, () => this.readsOn && this.recallCache.configured, opts.signal);
        if (opts.parts !== true && load.end === 'failed' && asked.some((id) => load!.queue.has(id))) throw load.failure;
      }
      const beside = (await pointers) ?? load?.beside ?? (await this.pointersByDelta(versions));
      opts.signal?.throwIfAborted();
      // NOTHING BELOW AWAITS. First, what has become of the listed memories since: erased while the load ran, by its last
      // listing; saved or erased by this process; or named by an erasure line since the list was asked for, which may be of
      // now. Where that line is of an earlier erasure, and the memory was written again, the next list or search has it, and
      // reads it no second time.
      const last = load?.last;
      if (last !== undefined && last.askedAt > listedAt) for (const [id] of versions) if (!last.versions.has(id)) versions.delete(id);
      this.upToDate(versions, before, listed.heard);
      try {
        this.recallCache.heedErasures();
      } catch {
        // The answer is whole all the same (0.17.0), and says it (see `copyNotice`). The save stays due.
      }
      const [named, gone] = [this.recallCache.erasedNow(), this.gone.foundSince(turn)];
      for (const [id] of versions) if ((named?.has(id) === true && named.get(id) !== before.erased?.get(id)) || gone.has(id)) versions.delete(id);
      missing = this.lacking(versions, before.since, listed.heard);
      // One that is not here, though everything was read, came and has left again: another session erased it, or an earlier
      // version of it, while this search was on its way. Whether it is there says the list, asked for once more.
      const left = (id: string): boolean => load?.refused.has(id) !== true && load?.unreadable.has(id) !== true && shut(id) === undefined;
      if (round < SEARCH_ROUNDS && tooMany === undefined && (load === undefined || load.end === 'done') && missing.some(left)) {
        const now = performance.now();
        if (now < until) return await this.recallAnswer(query, { ...opts, withinMs: until - now }, undefined, round + 1);
      }
      const here = this.heldNow(versions, before.since, listed.heard);
      let part: Pick<RecallWithShared, 'complete' | 'missing' | 'reason' | 'tooMany' | 'moreReads' | 'failure' | 'refused' | 'notRead'> = { complete: true, missing: 0 };
      if (missing.length > 0) {
        // ONE THAT DOES NOT OPEN HOLDS UP NO OTHER: a part names it, and the rest is answered.
        const refused = missing.map((cellId) => ({ cellId, why: load?.refused.get(cellId) ?? shut(cellId) })).filter((r) => r.why !== undefined);
        const closed = new Set(refused.map((r) => r.cellId));
        const others = missing.filter((id) => !closed.has(id));
        const reason: Unsearched =
          others.length === 0
            ? 'refused'
            : tooMany !== undefined
              ? listed.steps?.left === 0n
                ? 'allowance'
                : 'not-loaded'
              : load?.end === 'allowance' || load?.end === 'failed' || load?.end === 'unreadable'
                ? load.end
                : others.every((id) => load?.unreadable.has(id) === true)
                  ? 'unreadable'
                  : 'loading';
        const failure = reason === 'refused' ? refused[0]!.why : reason === 'failed' ? load!.failure : this.notWhole(reason, others.length, here.length + missing.length);
        if (opts.parts !== true) throw refused[0]?.why ?? failure;
        if (here.length === 0 && (reason === 'failed' || (reason === 'refused' && opts.readAll !== true))) throw failure;
        part = { complete: false, missing: missing.length, reason, ...(reason === 'allowance' ? { moreReads: this.moreReads() } : {}), ...(reason === 'not-loaded' ? { tooMany: tooMany! } : {}), ...(reason === 'not-loaded' ? {} : { failure }), ...(refused.length > 0 ? { refused } : {}), ...(others.length > 0 ? { notRead: others } : {}) };
      }
      this.markSearched(here, turn);
      return { ...answer(here), ...beside, ...part, ...(listed.needNewer === undefined ? {} : { needNewer: listed.needNewer }), ...this.notSaved(part.complete) };
    } finally {
      ended();
    }
  }

  /**
   * The answer to a recall that an endpoint without the version listing answered with every memory it could read (see
   * {@link ownVersions}), in one run that nothing interrupts. A memory it leaves out is not taken for gone (see
   * {@link GoneRecords}): such an endpoint leaves out one whose stored copy could not be read.
   */
  private allAtOnce(
    { rows, since, turn, erasedBefore }: Omit<AllRead, 'kind'> & AskedWith,
    answer: (cells: RecalledCell[]) => Pick<RecallWithShared, 'cells' | 'searched' | 'profiles'>,
  ): RecallWithShared {
    const { cells, passed, announcements, announcementsTruncated, announcementsSkipped } = this.openRecallRows(rows, since);
    let own: RecalledCell[] = cells;
    if (this.recallCache.configured) {
      const live = new Set([...cells.map((c) => c.cellId), ...passed]);
      own = this.recallCache.apply({ rows: cells, passed, live, known: new Set(), since, erasedBefore });
      try {
        this.recallCache.save();
      } catch {
        // The answer is whole all the same (0.17.0), and says it (see `copyNotice`). What it read stays here with its
        // marks, and the save stays due: the next call tries it again, and reads none of it a second time.
      }
    }
    this.markSearched(own, turn);
    return { ...answer(own), announcements, announcementsTruncated, announcementsSkipped, complete: true, missing: 0, ...this.notSaved(true) };
  }

  /**
   * {@link markAnswered} for a search (0.18.0). A marks file the operator named and that cannot be written fails no search:
   * its memories are read, and counted, by then. They are marked in this process, and the answer says what could not be saved
   * (see {@link notSaved}).
   */
  private markSearched(cells: readonly RecalledCell[], turn: number): void {
    try {
      this.markAnswered(cells, turn);
    } catch {
      /* said with the answer */
    }
  }

  /**
   * How this key gets more reads (0.18.0): as the refusal of a single read says it, so that a plan that ended is renewed, a
   * free key finds its command, and a company's key its owner; {@link MORE_READS} where there is nothing closer to say.
   */
  private moreReads(): string {
    return this.allowanceUsed('saihm_recall').trim() || MORE_READS;
  }

  /** What a search that must look at every memory fails with when it could not (0.18.0): what is so, and the way forward. */
  private notWhole(reason: Unsearched, missing: number, total: number): SaihmEndpointError {
    const [n, here, all] = [missing, total - missing, total].map((x) => x.toLocaleString('en-US'));
    const [only, one] = [total === 1, missing === 1];
    if (reason === 'loading') {
      const loaded = `${here} of your ${all} memories are loaded`;
      const text = !this.recallCache.configured
        ? `Allow more time: ${only ? 'your one memory was not' : `${here} of your ${all} memories were`} read, and this client keeps no copy to go on from.`
        : only
          ? `Call again${this.readsOn ? ' in a minute: your one memory is on its way' : ': your one memory is not loaded yet'}.`
          : this.readsOn
            ? `Call again in a minute: ${loaded}, and ${one ? 'the other one is on its way' : 'the others are on their way'}.`
            : `Call again: ${loaded}, and the next call goes on from there.`;
      return new SaihmEndpointError(0, 'still_loading', text);
    }
    if (reason === 'allowance')
      return new SaihmEndpointError(
        429,
        'quota_hard_cap',
        `${only ? 'Your one memory is' : one ? `One of your ${all} memories is` : `${n} of your ${all} memories are`} not loaded: no reads are left for ${one ? 'it' : 'them'}. ${this.moreReads()}`,
      );
    return new SaihmEndpointError(0, 'memories_unreadable', `Try again later: SAIHM could not read ${only ? 'your one memory' : `${n} of your ${all} memories`} just now.`);
  }

  /**
   * The pointers to memories shared with this identity, from an endpoint that knows steps (0.18.0): asked for alone, in a
   * step that names no memory, so nothing is read or counted. Undefined where steps were switched off since the listing.
   */
  private async pointersAlone(): Promise<Pointers | undefined> {
    const r = await this.call<unknown>('saihm_recall', { listOnly: true, cellIds: [], maxBytes: 1, step: stepNumber(), shares: MAX_SHARED_ANNOUNCEMENTS });
    if (stepAnswerFrom(r, new Set(), malformedStep) === null) return undefined;
    const { shared, sharedTotal } = r as { shared?: unknown; sharedTotal?: unknown };
    const rows: unknown[] = Array.isArray(shared) ? shared : [];
    const told = this.pointersFrom(rows.filter(isPointer));
    return {
      announcements: told.announcements,
      announcementsTruncated: told.announcementsTruncated || (typeof sharedTotal === 'number' && sharedTotal > rows.length),
      announcementsSkipped: told.announcementsSkipped || rows.some((x) => !isPointer(x)),
      ...announcedAs(r),
    };
  }

  /** The same from an endpoint that knows none, where nothing had to be read: a recall that names every memory as held here. */
  private async pointersByDelta(versions: ReadonlyMap<string, ListedVersion>): Promise<Pointers> {
    const before = this.asking();
    const step = await this.askDelta([], versions);
    this.takeStep(undefined, [], step, before);
    return step.beside!;
  }

  private pointersFrom(rows: unknown[]): Pointers {
    const { announcements, announcementsTruncated, announcementsSkipped } = this.openRecallRows(rows);
    return { announcements, announcementsTruncated, announcementsSkipped };
  }

  /**
   * `openRecallRowsUnbatched` under ONE marks write instead of one per row - see
   * {@link SeqState.withBatch}. Every caller goes through here; the inner name exists so the batch
   * cannot be bypassed by accident, and the docblock below stays with the logic it describes rather
   * than with this delegation.
   */
  private openRecallRows(rows: unknown[], since?: number) {
    return this.seq.withBatch(() => this.openRecallRowsUnbatched(rows, since));
  }

  /**
   * Whether an answer's row is of a memory this process erased, or got in a newer version, after the request was sent
   * (`since`): the answer is the older word on it, so the row is passed over unopened. Opened, the older version would fail
   * the rollback check in `openRow`, and the whole recall with it. What is answered in its place is never older than a
   * version seen here: a version held that is older than that leaves the row to that check.
   */
  private overtaken(cellId: string, wire: WireEnvelope, since: number): boolean {
    const seq = seqFromDecimal(wire.seq);
    if (seq === null || !this.recallCache.changedSince(cellId, since)) return false;
    const [held, mark] = [this.recallCache.held(cellId), this.seq.current(cellId) ?? 0n];
    if (held === undefined) return this.recallCache.leftSince(cellId, since) || seq < mark;
    return seq < numberOf(held) && numberOf(held) >= mark;
  }

  /** Whether a newer version than the one just read is known here by now (see {@link overtaken}): the read is made again. */
  private outdated(cellId: string, wire: WireEnvelope, since: number): boolean {
    return !this.recallCache.leftSince(cellId, since) && this.overtaken(cellId, wire, since);
  }

  /**
   * Open + attribute + de-duplicate a recall row set (full recall-all OR a delta `added` list),
   * splitting it into this agent's OWN opened cells and the endpoint's SHARE ANNOUNCEMENTS.
   *
   * An honest endpoint stores exactly one current envelope per (tenant, cellId), so a set never
   * repeats a cellId. A repeat — even of two individually-authentic envelopes — is the endpoint
   * controlling cardinality: it could re-present a superseded version next to the live one (the
   * per-row rollback guard only rejects a DESCENDING seq) or duplicate a row to skew a caller's
   * aggregate. Reject the whole ambiguous response (all-or-nothing), keyed on the AUTHENTICATED
   * cellId from openRow, never the server's row label. Query-filtering is applied by the caller.
   *
   * That rejection covers OWN cells only. Announcement rows are a separate, unauthenticated channel
   * and are handled under weaker rules — see the comment at the `row.shared` branch. The two streams
   * never share a key: a shared cellId may equal one this agent owns, and both must survive.
   */
  private openRecallRowsUnbatched(rows: unknown[], since?: number): Pointers & { readonly cells: RecalledCell[]; readonly passed: readonly string[] } {
    const out: RecalledCell[] = [];
    const passed: string[] = [];
    const announcements: SharedAnnouncement[] = [];
    let announcementsTruncated = false;
    // A row this client cannot carry is skipped WHEREVER it stands; before the cut, that makes the kept list something
    // other than one end of the endpoint's order (see RecallWithShared.announcementsSkipped). After the cut it is part
    // of the end the cut already dropped.
    let announcementsSkipped = false;
    let announcedChars = 0; // running total across KEPT announcements; see MAX_ANNOUNCEMENT_TOTAL_CHARS
    const seen = new Set<string>();
    const seenShared = new Set<string>();
    for (const raw of rows) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new SaihmEndpointError(
          502,
          'malformed_response',
          'endpoint returned a malformed recall row',
        );
      }
      const row = raw as {
        cellId: string;
        found?: boolean;
        wire?: WireEnvelope;
        shared?: boolean;
        sharer?: string;
        scope?: string;
        // DECIMAL STRING or null — never a number. The endpoint stringifies the epoch and defaults it
        // to null (a grant with no expiry). Typing this `number` made the whole feature inert.
        expiryEpoch?: string | null;
      };

      // SHARE ANNOUNCEMENT — must be taken BEFORE the found/wire skip below, because an announcement
      // row carries NEITHER field and would otherwise be dropped on `!row.found`. It is metadata only:
      // a claim that `sharer` granted `cellId`, with no envelope and no signature to check it against.
      // It is deliberately NOT opened, NOT cached and NOT counted as a cell — resolving it requires a
      // sharer agent ID pinned out-of-band (see `recallShared`), which an announcement can name but
      // never vouch for.
      //
      // A malformed or repeated announcement is SKIPPED, never thrown on: these rows are unauthenticated
      // by construction, so letting one abort the response would hand a hostile endpoint a way to deny
      // this agent its OWN memories. The all-or-nothing rejection below is reserved for own cells, whose
      // rows ARE authenticated and where ambiguous cardinality is a real integrity signal.
      // ONE EXCEPTION, deliberate: a `shared:true` row that ALSO carries `wire` is not an announcement
      // at all, so it falls through to be handled as an own cell. If it also carries `found`, it is
      // opened — and an own cell that fails to open does throw; if `found` is absent or false it is
      // dropped by the `!row.found` skip below, silently, like any other unusable row. (An earlier
      // cut of this comment stated the throw unconditionally; it holds only on the `found` path.)
      // Either way that grants no new denial capability — the identical row without the flag behaves
      // identically — and it is the price of making the two streams unconflatable.
      if (row.shared === true) {
        // An announcement carries NO envelope. Refusing a row that has one is what keeps the two
        // streams unconflatable: without this, appending `shared:true` to a GENUINE {found, wire} row
        // would divert an authenticated own-cell into the announcement list, making it VANISH — and on
        // the cached full path replaceAll would then delete it from the on-disk cache too, a route from
        // this unauthenticated branch into PERSISTED own-cell state. Fall through instead, so such a
        // row is opened and counted as the own cell it actually is.
        if (row.wire === undefined) {
          // `expiryEpoch` is a DECIMAL STRING or null — the endpoint stringifies it and null is its
          // DEFAULT (no expiry). Absent normalises to null so an older endpoint that omits the field
          // still announces. Never coerced to a number — see `SharedAnnouncement.expiryEpoch`.
          if (
            typeof row.sharer !== 'string' ||
            typeof row.cellId !== 'string' ||
            typeof row.scope !== 'string' ||
            !(typeof row.expiryEpoch === 'string' || row.expiryEpoch == null)
          ) {
            announcementsSkipped ||= !announcementsTruncated;
            continue;
          }
          // FIELD CAP. A row with an over-long field is dropped outright and does NOT set
          // `truncated`: it is a malformed row like any other, and flagging it would let the endpoint
          // make every listing claim to be incomplete.
          const epochChars = row.expiryEpoch == null ? 0 : row.expiryEpoch.length;
          if (
            row.sharer.length > MAX_ANNOUNCEMENT_FIELD_CHARS ||
            row.cellId.length > MAX_ANNOUNCEMENT_FIELD_CHARS ||
            row.scope.length > MAX_ANNOUNCEMENT_FIELD_CHARS ||
            epochChars > MAX_ANNOUNCEMENT_FIELD_CHARS
          ) {
            announcementsSkipped ||= !announcementsTruncated;
            continue;
          }
          // DEDUP FIRST, ahead of both caps. Injective in (sharer, cellId): a plain
          // `${sharer}:${cellId}` collapses ("a:b","c") onto ("a","b:c"), which an endpoint choosing
          // both fields could use to suppress an announcement. (sharer, cellId) IS the identity of a
          // grant, so two rows differing only in scope or expiry are one pointer, not two — the
          // resolved grant is whatever the endpoint honours at read.
          //
          // Ordering it first is what makes a repeat FREE. A duplicate cannot withhold anything — the
          // grant it names is already in the list — so it must not set `truncated`, and it must not
          // be weighed against a budget it will never be added to. Both caps used to be TESTED
          // against it before dedup was consulted, with one measured consequence and one latent one:
          //
          //  - MEASURED: a repeat arriving on a full budget set `announcementsTruncated` on a listing
          //    from which nothing had been withheld. The server renders that flag as `(LIST
          //    TRUNCATED: the endpoint announced more)` — an assertion to the agent, in the trusted
          //    channel, that grants exist beyond what it can see, raised at the endpoint's choosing.
          //  - LATENT: the budget was never actually CONSUMED by a repeat, because `announcedChars +=`
          //    has always sat after the dedup check. That made the safe behaviour an accident of
          //    statement order rather than a property: moving that one line above this one turns a
          //    repeated announcement into real suppression — spend the whole budget on copies of one
          //    legal row, and every genuine grant arriving later is dropped behind that same banner.
          //
          // The budget is a bound on DISTINCT unauthenticated rows. Enforcing it by ORDER, and
          // pinning both halves in tests, is what stops that from being one refactor away.
          const key = JSON.stringify([row.sharer, row.cellId]); // opaque; never parsed back apart
          if (seenShared.has(key)) continue;
          // ONE END, ONCE CUT. After either cap below has cut the list, no later announcement is kept, so what is kept
          // is always the FRONT of the endpoint's order: the end a result can name (`sharedKept`). The byte axis used to
          // go on keeping a later, smaller row after dropping a larger one, which left a gap no end could describe.
          if (announcementsTruncated) continue;
          const rowChars =
            row.sharer.length + row.cellId.length + row.scope.length + epochChars;
          // BYTE AXIS. This said it is checked before the row cap "because a single row can exceed the
          // whole budget", which the field cap above refutes: every one of the four summed fields is
          // already bounded at MAX_ANNOUNCEMENT_FIELD_CHARS, so `rowChars` cannot exceed 256 against a
          // 32,768 budget — unreachable by a factor of 128. The ordering is inert either way (both
          // axes set `announcementsTruncated` and `continue`); only the reason was false. Kept in this
          // order because the byte axis is the cheaper test, and flagged because the two neighbouring
          // orderings in this block ARE argued from measurement, which is what made this one read as
          // if it had been.
          // `continue`, never `break`: the scan must keep running to reach this agent's OWN cells,
          // which arrive interleaved with announcements and whose loss would be silent — and, on the
          // cached path, would then be written through to the on-disk cache by replaceAll.
          if (announcedChars + rowChars > MAX_ANNOUNCEMENT_TOTAL_CHARS) {
            announcementsTruncated = true;
            continue;
          }
          // ROW AXIS. Both caps sit BEFORE the `seenShared` insert, so the key set is bounded by what
          // is KEPT and not by what was announced: inserting first would let a 16MiB body of unique
          // announcements retain ~270k keys to keep 256 of them, which is the very memory flood the
          // cap exists to stop.
          if (announcements.length >= MAX_SHARED_ANNOUNCEMENTS) {
            announcementsTruncated = true;
            continue;
          }
          seenShared.add(key);
          announcedChars += rowChars;
          announcements.push({
            sharer: row.sharer,
            cellId: row.cellId,
            scope: row.scope,
            expiryEpoch: row.expiryEpoch ?? null,
            verified: false,
          });
          continue;
        }
      }

      if (!row.found || !row.wire) {
        // A row that said it was shared and is neither a pointer this client keeps nor an own cell it opens is a
        // skipped announcement like any other (see announcementsSkipped).
        if (row.shared !== undefined) announcementsSkipped ||= !announcementsTruncated;
        continue;
      }
      // By the row's label: an endpoint that words it wrongly leaves a memory out, as it can by sending no row at all.
      if (since !== undefined && this.overtaken(row.cellId, row.wire, since)) {
        passed.push(row.cellId);
        continue;
      }
      const cell = this.openRow(null, row.wire, true); // trusts env.cellId/seq, not the server row label
      // Own cells only. An announcement never reaches this set, which is precisely why a shared cellId
      // may collide with one this agent owns without tripping the duplicate check.
      if (seen.has(cell.cellId)) {
        throw new SaihmEndpointError(
          502,
          'malformed_response',
          `endpoint returned cell '${cell.cellId}' more than once in a recall response`,
        );
      }
      seen.add(cell.cellId);
      out.push(cell);
    }
    return { cells: out, passed, announcements, announcementsTruncated, announcementsSkipped };
  }

  /**
   * One page of the version listing of this identity's own cells: ids, sequence numbers and commitments from the
   * endpoint's index, no content. Page with `after` (the previous page's `next`) until `next` is null.
   */
  async listVersions(after?: string): Promise<VersionListing> {
    // Alone, as the endpoint requires: a listing request carries nothing but `listOnly` and `after`.
    const r = await this.call<unknown>('saihm_recall', after === undefined ? { listOnly: true } : { listOnly: true, after });
    const needNewer = needNewerIn(r);
    return { ...versionListingFrom(r), ...(needNewer === undefined ? {} : { needNewer }) };
  }

  /**
   * One page of the share listing, in key order (sharer, then cell id): pass `after` (the previous page's `next`) until
   * `next` is null. Requested only while the identity's status offers the paged listing (`features.sharesPaged`), at
   * most `max` rows and never more than it offers. `shares_paging_unsupported` when it is not offered, or when the answer
   * is not a page (the listing was switched off between the status and the request): fall back to the default recall's
   * listing. A page longer than `max`, a `next` over `maxNextChars` or outside the wire's characters, or a row this
   * client cannot read is `malformed_response`, the whole page refused. UNAUTHENTICATED POINTERS, as announcements are.
   */
  async listSharesPage(after?: string, max: number = SHARES_PAGE_MAX, maxNextChars: number = MAX_SHARES_CURSOR_CHARS): Promise<SharesPage> {
    const offered = await this.sharesPagedOfferRead();
    if (offered === null) throw sharesPagingUnsupported('the status offers no paged share listing');
    const ask = withinBound(Math.floor(max), 1, offered);
    try {
      // Alone, as the endpoint requires: a page request carries nothing but `sharesOnly`, `paged`, `after` and `max`.
      const r = await this.call<unknown>(
        'saihm_recall',
        after === undefined ? { sharesOnly: true, paged: true, max: ask } : { sharesOnly: true, paged: true, after, max: ask },
      );
      return sharesPageFrom(r, ask, maxNextChars);
    } catch (e) {
      // Any answer that is not a page, a refusal included: the offer is read again before the next page is asked for.
      // An answer that is not a page is dropped unread.
      this.sharesPagedMax = undefined;
      throw e;
    }
  }

  /**
   * Every share made to this identity, read page by page (see {@link sharesPass}): the whole list, where a recall shows
   * a capped view. `complete` only when the pass vouches for every live share; an incomplete pass ends no share, and
   * `incomplete` says why: `unsupported` when the endpoint does not page the listing, and `unread` when the status that
   * says whether it does could not be read (read `recallWithShared` instead in both cases).
   * Bounded by the share map's 4,096 entries and 64 pages, and asks for no page once 10 minutes have passed, or less when
   * asked. Never throws.
   */
  async listAllShares(
    opts: { maxEntries?: number; maxPages?: number; deadlineMs?: number; now?: () => number; signal?: AbortSignal } = {},
  ): Promise<SharesPass> {
    // The offer is read before every page (from what is kept, at no cost while kept), so a status that cannot be read is
    // told apart from a page that failed: it ends the pass `unread`, and is never taken for an offer.
    let unread = false;
    const p = await sharesPass(
      async (after) => {
        try {
          await this.sharesPagedOfferRead();
        } catch (e) {
          unread = true;
          throw e;
        }
        return this.listSharesPage(after);
      },
      {
        maxEntries: opts.maxEntries ?? SHARE_MAP_MAX_ENTRIES,
        maxPages: opts.maxPages ?? SHARES_PASS_MAX_PAGES,
        deadlineMs: opts.deadlineMs ?? SHARES_PASS_DEADLINE_MS,
        now: opts.now ?? Date.now,
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      },
    );
    return unread && !p.complete ? { ...p, incomplete: 'unread' } : p;
  }

  /**
   * The page size the paged share listing is offered at, or null when the status says it is not offered. An offer is
   * kept until an answer to a page request is not a page, and a status's word that there is none for
   * {@link SHARES_PAGED_ABSENT_MS}; otherwise the status is read. A status that cannot be read throws its own failure,
   * which is neither an offer nor an absence and is not kept.
   */
  private async sharesPagedOfferRead(): Promise<number | null> {
    if (this.sharesPagedMax !== undefined) return this.sharesPagedMax;
    if (Date.now() < this.sharesPagedAbsentUntil) return null;
    const s = await this.status();
    const read = sharesPagedOffer(featuresOf((s as { features?: unknown } | null | undefined)?.features).features);
    if (read === null) {
      this.sharesPagedAbsentUntil = Date.now() + SHARES_PAGED_ABSENT_MS;
      return null;
    }
    this.sharesPagedAbsentUntil = -Infinity;
    return (this.sharesPagedMax = read);
  }

  /** Recall + open a single cell. Returns `null` if it does not exist. */
  async recallOne(cellId: string, opts: ReadOpts = {}): Promise<(RecalledCell & CopyNotice) | null> {
    const cell = await this.readOne(cellId, opts);
    return cell === null ? null : { ...cell, ...this.copyNotice() };
  }

  /**
   * One of this identity's own memories, for its owner to be shown before it is erased (0.18.0): its current version, from the
   * copy on this device where that is the current one, else read. It does not count as shown to the caller, so no update
   * starts from it. A memory the service cannot give just now is `unread`, with the last version this device held, if any:
   * it can still be erased. Only what is not about this memory throws.
   */
  async lookAt(cellId: string): Promise<MemoryLook> {
    let cell: RecalledCell | null;
    try {
      cell = await this.readOne(cellId, NOT_SHOWN);
    } catch (e) {
      if (notAboutOneMemory(e)) throw e;
      const held = this.recallCache.held(cellId);
      return { cellId, state: 'unread', ...(held === undefined ? {} : { cell: { ...held } }) };
    }
    if (cell === null) return { cellId, state: 'gone' };
    if (cell.savedAt === undefined) {
      // A copy made before 0.18.0 does not hold when a version was saved: its envelope says it, and the copy then keeps it.
      try {
        const { wire } = await this.recallRawOne(cellId);
        const held = this.recallCache.held(cellId);
        if (wire?.seq === cell.seq) for (const c of [cell, held]) if (c?.seq === cell.seq) Object.assign(c, savedAtOf(decodeEnvelope(wire).publicMeta.createdAt));
      } catch {
        /* the text is here, and the day stays unsaid */
      }
    }
    return { cellId, state: 'current', cell };
  }

  /**
   * How many agents each of these own memories is shared with (0.18.0), as far as the service says: its number for each where
   * it gives one, else 0 for all of them when it says that this identity shares nothing. One it says nothing of is left out. It
   * is asked for ids of up to 64 characters alone: one longer, and it would answer for none.
   */
  async sharedWith(cellIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const s = await this.call<unknown>('saihm_status', { sharesOf: cellIds.filter((id) => id.length <= 64) });
    const nothingShared = ownField(s, 'activeSharingContracts') === 0;
    const counts = new Map<string, number>();
    for (const id of cellIds) {
      const n = nothingShared ? 0 : ownField(ownField(s, 'sharesOf'), id);
      if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) counts.set(id, n);
    }
    return counts;
  }

  private async readOne(cellId: string, opts: ReadOpts): Promise<RecalledCell | null> {
    const kept = await this.fromCopyIfNewest(cellId);
    if (kept !== undefined) {
      if (opts.signal?.aborted !== true) this.noteShown(cellId, BigInt(kept.seq));
      return kept;
    }
    const before = this.recallCache.before();
    const heldBefore = this.recallCache.commitmentOf(cellId);
    const turn = this.gone.sent();
    const r = await this.recallRawOne(cellId);
    // `found: false` is the endpoint's own "no such cell". Anything else without an envelope is an answer this client
    // cannot read: calling it "not found" would put a plausible answer where the endpoint gave a malformed one.
    if (r.found === false) {
      this.dropGoneFromCopy(cellId, heldBefore);
      this.gone.found(cellId);
      return null;
    }
    if (r.found !== true || !r.wire) {
      throw new SaihmEndpointError(502, 'malformed_response', 'endpoint returned a malformed read of one of your cells');
    }
    if (this.overtaken(cellId, r.wire, before.since)) {
      // Saved, erased or read again here after this read was sent: what the copy holds by now is the newer word (0.17.0).
      const newer = this.recallCache.held(cellId);
      // Erased here; or no longer held for another reason, and then the service is asked again.
      if (newer === undefined) return this.recallCache.leftSince(cellId, before.since) ? null : this.readOne(cellId, opts);
      this.markAnswered([newer], turn);
      if (opts.signal?.aborted !== true) this.noteShown(cellId, BigInt(newer.seq));
      return { ...newer };
    }
    const cell = this.openRow(cellId, r.wire);
    this.keepInCopy(cell, before); // the answer, its mark and the copy at one version
    this.gone.live(cellId, turn);
    if (opts.signal?.aborted !== true) this.noteShown(cellId, BigInt(cell.seq));
    return cell;
  }

  /**
   * A memory held here at the newest version known, answered from the copy when that still is its newest, or undefined: then
   * the read is made. The version listing says so NOW, from the page that starts at this memory, and reads nothing, so an
   * agent that starts with the list and then reads a few memories by id uses no more of its allowance than the recall of
   * everything that it replaces (0.17.0), which answered an unchanged memory from the copy too. One that this session, or
   * another on this device, has read or saved since the list counts as held. The answer is checked and marked exactly as a
   * recall's. Only after a list, or a search that began with one (0.18.0): it showed that this endpoint has the version
   * listing, without which this question would be answered, and counted, with a read of every memory.
   */
  private async fromCopyIfNewest(cellId: string): Promise<RecalledCell | undefined> {
    if (this.lastList === undefined) return undefined;
    this.recallCache.takeIn();
    const held = this.recallCache.held(cellId);
    const last = this.lastList.get(cellId);
    if (held === undefined || (last !== undefined && !this.holdsNewest(held, last))) return undefined;
    let before: string | undefined;
    for (const [id] of this.lastList) if (id < cellId && (before === undefined || id > before)) before = id;
    const turn = this.gone.sent();
    let page: VersionListing;
    try {
      page = await this.listVersions(before);
    } catch {
      // Whatever is wrong, the read itself meets it and says it. Not asked again before the next list: an endpoint whose
      // listing was switched off meanwhile answers this question with every memory, each one counted.
      this.lastList = undefined;
      return undefined;
    }
    const v = page.cells.find((c) => c.cellId === cellId);
    const cell = this.recallCache.held(cellId);
    if (v === undefined || cell === undefined || !this.atListedVersion(cell, v)) return undefined;
    this.markAnswered([cell], turn);
    return { ...cell };
  }

  /**
   * Whether an erase is signed for one version of a memory (0.18.0), so that the service refuses it once another has been saved:
   * everywhere but at the one address where this client signs in as versions before it did (SAIHM_OLD_SIGN_IN_ADDRESS).
   */
  get signsErases(): boolean {
    return originOf(this.endpoint) !== this.oldSignInAt;
  }

  /**
   * The erase, signed with the agent's own key (0.18.0), beside a token pasted into the settings too: for this memory at the
   * version this device knows, 0 when it knows none. The service erases that version and no other; where it holds another it
   * says which, and that one is signed for, twice at most: the order is to erase this memory, whatever was last saved in it.
   * With `only`, the order is for one version alone (see {@link forget}), and no other is signed for.
   */
  private async sendErase(cellId: string, only: string | undefined): Promise<ForgetResult> {
    if (!this.signsErases) return this.call<ForgetResult>('saihm_forget', { id: cellId });
    const address = originOf(this.endpoint);
    let version = only === undefined || only === 'known' ? String(this.seq.current(cellId) ?? 0n) : only;
    for (let again = only === undefined ? 2 : 0; ; again--) {
      const text = eraseText({ address, agent: this.agentIdHashHex, version, memory: cellId });
      const sig = signText(this.identity.mldsaSecretKey, text, ERASE_CONTEXT);
      try {
        return await this.call<ForgetResult>('saihm_forget', { id: cellId, seq: version, aud: address, pubkey: toHex(this.identity.mldsaPubKey), sig });
      } catch (e) {
        const held = e instanceof SaihmEndpointError ? versionsHeld.get(e) : undefined;
        if (held === undefined || again === 0) throw e;
        version = held;
      }
    }
  }

  /**
   * Crypto-shred a cell (GDPR Art.17): the endpoint destroys the wrapped DEK + tombstones. With `version`, only that version
   * of it, a `seq`, or "known" for the newest one this device knows: when the service knows another, nothing is erased and
   * `erase_version_differs` is thrown.
   */
  async forget(cellId: string, opts: { readonly version?: string } = {}): Promise<ForgetResult> {
    const r = await this.sendErase(cellId, opts.version);
    // Known erased in this process from here on, feed or no feed: an edit of it is refused before its write.
    this.gone.found(cellId);
    // Out of this process's copy too, whatever becomes of the file below: a recall's answer that was on its way does not
    // bring it back, held here before or not (0.17.0).
    this.recallCache.leave(cellId, this.seq.current(cellId));
    // PAST THIS LINE THE ERASURE HAS HAPPENED AND IS IRREVERSIBLE. The cache purge below is local
    // bookkeeping, and it used to run unguarded: any I/O failure threw, the server rendered
    // `fail(e)`, and the operator was told the forget FAILED on a cell whose DEK was already
    // destroyed — the worst possible direction to be wrong in on this tool.
    //
    // Swallowing it is NOT the fix and was rejected: that reports plain success while the cell's
    // memory is still sitting in the on-disk cache, which is the opposite lie about the one
    // promise this tool makes. Both halves are reported instead. The in-memory delete has already
    // happened, so the residual is bounded — the next successful persist rewrites the file without
    // this cell — but "it will probably fix itself" is not something to leave unsaid on an erasure.
    //
    // THE SENTENCE SPEAKS OF THE COPY ONLY (0.17.0). It also said that the key was destroyed, whatever the endpoint had
    // answered: beside an id it did not find, or an erasure it could not make durable, that was a claim of an erasure.
    // Whether there was one is the outcome's to say. One sentence for a save that failed and a lock that could not be
    // taken: the reader does the same about both, and the saved copy is only a copy, so it can go.
    let mayRemain = false;
    const purgeCache = (): void => {
      try {
        this.recallCache.remove([cellId]);
      } catch {
        mayRemain = true;
      }
    };
    // Tell anything downstream that derived from this cell. The erasure is ALREADY irreversible, so
    // this cannot be allowed to throw: the pre-erase ordering that makes an append failure fatal is
    // only constructible where the erasure is performed, and it is performed remotely. Report both
    // halves instead, exactly as the cache purge above does.
    //
    // `complete` is TRUE only when the receipt says so AND carries a `destructionAnchor` of the agreed shape,
    // which is copied verbatim; otherwise FALSE. False means this client cannot point at the destruction, not
    // that none happened. An endpoint's bare `complete` is a post-condition that also holds for an id that
    // never existed, and a consumer refuses `complete:true` without an anchor: forwarding a bare `true` would
    // produce a line the consumer discards, which purges nothing and looks like a delivered erasure. Both
    // fields are read ONCE, below, from the unvalidated body.
    //
    // GATED ON THE ID'S LENGTH, and the reason is the RENDER rather than the feed. `cellId` is a
    // caller argument and free-form, so it is the only value on this wire a caller chooses. Emitting
    // an over-long one makes `buildFeedLine` refuse, which sets a residual, which renders a SECOND
    // line in a tool result whose structure is pinned at one — handing a caller a lever over the
    // shape of a render, which is exactly what every fence in this package exists to deny. This
    // package's posture for a hostile caller argument is to render it INERTLY, never to change shape
    // around it, so the id is checked here and the emit is skipped rather than allowed to fail.
    //
    // THE RESIDUAL OF THAT CHOICE, WRITTEN DOWN RATHER THAN CLAIMED AWAY: a cell whose id is longer
    // than the pointer ceiling gets no feed line AND no sentence saying so. Such an id is already
    // unusable through every other surface here — it renders cut, it cannot be kept in an
    // announcement, it cannot be fed back to resolve a grant — so the feed is the last place it stops
    // working, not the first. That does not make the silence free, and if a downstream consumer ever
    // needs to hear about this class, the honest fix is a field on the line the receipt ALREADY
    // renders, never a second conditional line.
    //
    // THE RECEIPT IS RESOLVED HERE, ONCE, and the raw claims are REPLACED in the result below, so the erasure line, the
    // change feed's record of this erasure and the tool result (its text and its structured content) state the same
    // thing. `complete` follows the line: a boolean claim is TRUE only with the anchor (an endpoint whose own-cell events
    // are off states the post-condition `complete: true` with no anchor, even for an id that never existed); a claim
    // that is not even a boolean is left for the tool to name as malformed. `reason` says why a `complete: false` is
    // false, so it travels only beside one, and only as one of the two it may be: `not-found` (no such cell: never
    // written, or erased already) or `not-attested` (the destruction could not be made durable: forget the id again
    // later); an older server names none, a hostile one could name anything. The line carries this same `reason`, so a
    // reader can tell "nothing (more) to erase" from an erasure not yet durable; a forget answered `not-found` is still
    // recorded, because for an id erased before, the line lets a reader drop what it still derives from it. `at` is the
    // endpoint's time of the erasure when it states a zoned time, re-serialised, else null — the convention of
    // `remember`'s `at`.
    const claim: { complete?: unknown; destructionAnchor?: unknown; reason?: unknown; at?: unknown } =
      typeof r === 'object' && r !== null ? r : {};
    const anchor =
      claim.complete === true && typeof claim.destructionAnchor === 'string' && DESTRUCTION_ANCHOR.test(claim.destructionAnchor)
        ? claim.destructionAnchor
        : null;
    const reason =
      claim.complete === false && (claim.reason === 'not-found' || claim.reason === 'not-attested') ? claim.reason : undefined;
    const at = isoTime(claim.at);
    let feedResidual: string | undefined;
    const appendFeed = (): void => {
      if (erasureFeedEnabled() && cellId.length > 0 && cellId.length <= MAX_FEED_CELL_ID_CHARS) {
        // The event feed's report of this very erasure can come before this answer. Its line is then in already, and it
        // is the erasure's one line: a second would make a reader count one erasure twice.
        if (this.ownChanges?.takeReported(cellId, anchor)) return;
        feedResidual = emitErasureLineReporting({
          cellId,
          agentIdHash: this.agentIdHashHex,
          at: new Date().toISOString(),
          complete: anchor !== null,
          ...(reason !== undefined ? { reason } : {}),
          ...(anchor !== null ? { destructionAnchor: anchor } : {}),
          source: 'mcp-client',
        });
        // Recorded here: the event feed's report of this erasure is then not written a second time.
        if (feedResidual === undefined) this.ownChanges?.noteOwnErasure(cellId, anchor);
      }
    };
    // ORDER AND LOCK: the erasure line first, then the removal, both under the recall cache's cross-process write lock
    // (see RecallCache.withWriteLock for the two-session measurement this closes). If another live session holds the
    // lock past the wait, the erasure line is still written (so every later save, including this session's, drops the
    // cell), the file is not rewritten (that needs the lock), and the receipt says the plaintext may still be on disk.
    let erasedLocally = false;
    try {
      this.recallCache.withWriteLock(() => {
        erasedLocally = true;
        appendFeed();
        purgeCache();
      });
    } catch {
      if (!erasedLocally) {
        appendFeed();
        mayRemain = true;
      }
    }

    // The endpoint's claim is DELETED before ours is set, not merely overwritten. `r` is an
    // unvalidated cast of the endpoint's body, so a hostile endpoint can put `localCacheResidual` in
    // its 200 and would otherwise be writing a sentence straight into a rendered erasure receipt —
    // the same channel the announcement caps and `failText`'s fences exist to close, on the one tool
    // where an operator is most likely to act on what it says. `delete` rather than assigning
    // `undefined` because `exactOptionalPropertyTypes` makes absent and present-but-undefined
    // different things, and absent is the one that means "this client had nothing to report".
    // `feedResidual` is the same channel and gets the same treatment.
    // `complete`, `reason` and `destructionAnchor` are the endpoint's fields resolved above, and replaced the same way.
    const out: ForgetResult = { ...r, at };
    if (typeof claim.complete === 'boolean') out.complete = anchor !== null;
    delete out.localCacheResidual;
    delete out.feedResidual;
    delete out.reason;
    delete out.destructionAnchor;
    if (mayRemain) {
      out.localCacheResidual = copyMayRemain('this memory', this.recallCache.cachePath ?? 'its file');
      this.copySaid = 'erased'; // no later answer repeats it
    }
    if (feedResidual !== undefined) out.feedResidual = feedResidual;
    if (reason !== undefined) out.reason = reason;
    if (anchor !== null) out.destructionAnchor = anchor;
    return out;
  }

  /** Non-custodial status: operator-observable metadata only (no plaintext). */
  async status(): Promise<StatusSnapshot> {
    const s = await this.call<StatusSnapshot>('saihm_status', {});
    // What this identity may use, told to the event feed, which reads the server's offer only at start and daily.
    const events = (s as { features?: { events?: { kinds?: unknown } } } | null | undefined)?.features?.events;
    this.shareFeed?.noteStatusOffer(Array.isArray(events?.kinds) ? (events.kinds as unknown[]) : undefined);
    return s;
  }

  /**
   * GRANT a cell to another agent, end-to-end authenticated. The DEK is re-wrapped to the grantee's
   * pinned ML-KEM key client-side; the endpoint blind-stores the share envelope. `shareCell` rejects
   * a directory record that does not match the out-of-band pin (throws `KeySubstitutionError` before
   * any secret is bound). The grantee reads it with {@link SaihmProClient.recallShared}.
   */
  async share(grant: ShareGrant): Promise<ShareResult> {
    const before = this.recallCache.before();
    const heldBefore = this.recallCache.commitmentOf(grant.cellId);
    const turn = this.gone.sent();
    const own = await this.recallRawOne(grant.cellId);
    if (!own.found || !own.wire) {
      if (own.found === false) {
        this.dropGoneFromCopy(grant.cellId, heldBefore);
        this.gone.found(grant.cellId);
      }
      throw new SaihmEndpointError(
        404,
        'cell_not_found',
        `cannot share unknown cell '${grant.cellId}'`,
      );
    }
    // ONE authority for what a served envelope must satisfy, and it is the read path's. This block
    // used to re-implement a SUBSET of `openRow` inline - structural decode, agentIdHash, cellId,
    // and `seq <` - and the two checks it left out are the two that decide this case: the AEAD open
    // that authenticates the envelope, and the equal-seq commitment comparison.
    //
    // A seq legitimately REPEATS. `remember` advances the mark only after the endpoint accepts the
    // write, so a committed write whose response was lost leaves the mark unadvanced and the next
    // write reuses that seq - measured, and the reason the commitment pin exists at all. Both
    // envelopes at that seq are genuinely signed by this identity, so `seq <` is false for BOTH and
    // the endpoint could hand `share` whichever it preferred. The superseded one was then re-wrapped
    // to the GRANTEE, who has no pin, no history, and no way to know they are reading a version the
    // sharer replaced. The caller saw nothing either: `share` returned success.
    //
    // That is why this is not a duplicate-code cleanup. A guard copied into a second site is a guard
    // that can be missing from one of them; a guard CALLED cannot be. The read path grew the
    // commitment check and this copy did not, and nothing existed to notice.
    //
    // Side effects are intended, not tolerated: `openRow` observes the seq and pins the commitment
    // exactly as a read would, so sharing a cell this session has not read establishes the same pin
    // a read would have. It also tightens two error paths - an undecryptable envelope now surfaces
    // as a typed `undecryptable` here rather than as whatever `shareCell` threw on the unwrap.
    // And the copy is kept at the version whose mark this read advanced (see `keepInCopy`).
    if (this.outdated(grant.cellId, own.wire, before.since)) return this.share(grant);
    this.keepInCopy(this.openRow(grant.cellId, own.wire), before);
    this.gone.live(grant.cellId, turn);
    // The SAME bytes `openRow` just authenticated. `decodeEnvelope` is a pure function of `own.wire`,
    // so this is that envelope and not a second opinion; it is re-derived only because `openRow`
    // returns the plaintext and `shareCell` needs the envelope.
    const envelope = decodeEnvelope(own.wire);
    // Caller-supplied grant inputs: surface a malformed record / pinned hash as a TYPED error rather
    // than leaking client-pro's raw WireFormatError / hex Error past this client's error contract.
    // (shareCell's KeySubstitutionError below is intentionally distinct — it is a security signal.)
    let recipientRecord;
    let recipientPinnedAgentIdHash;
    try {
      recipientRecord = decodeIdentityRecord(grant.recipientRecord);
      recipientPinnedAgentIdHash = fromHex(grant.recipientPinnedAgentIdHashHex);
    } catch {
      throw new SaihmEndpointError(
        0,
        'bad_recipient',
        'recipient identity record or pinned agentIdHash is malformed',
      );
    }
    const shareEnv = shareCell({
      envelope,
      sharerKek: this.identity.kek,
      sharerMldsaSecretKey: this.identity.mldsaSecretKey,
      sharerAgentIdHash: this.identity.agentIdHash,
      recipientRecord,
      recipientPinnedAgentIdHash,
    });
    const params: {
      shareWire: ReturnType<typeof encodeShareEnvelope>;
      scope: string;
      expiryEpoch?: string;
    } = {
      shareWire: encodeShareEnvelope(shareEnv),
      scope: grant.scope ?? 'read',
    };
    if (grant.expiryEpoch !== undefined && grant.expiryEpoch !== null) {
      params.expiryEpoch = grant.expiryEpoch.toString(10);
    }
    // The record is public (two public keys and a self-signature) and already verified against the pin above. An
    // endpoint that supports re-issuing keeps it, so this grant can be re-issued after a later write of the cell;
    // one that does not ignores the field.
    const result: ShareResult = await this.call('saihm_share', { ...params, recipientRecord: grant.recipientRecord });
    this.revokedGrants.delete(JSON.stringify([grant.cellId, toHex(recipientPinnedAgentIdHash)]));
    return result;
  }

  /** Revoke a prior grant to `recipientHex` for `cellId` (deletes the share envelope). */
  async revokeShare(
    cellId: string,
    recipientHex: string,
  ): Promise<RevokeResult> {
    // Recorded before the call: a revocation whose response was lost must still stop a later re-issue.
    this.revokedGrants.add(JSON.stringify([cellId, recipientHex.toLowerCase()]));
    return this.call('saihm_revoke_share', { cellId, recipient: recipientHex });
  }

  /**
   * Re-issue the grants a write left on the previous version. The endpoint lists them (`staleShares`), and nothing in
   * the list is trusted:
   *  - a grant is re-issued only when its share is signed by THIS identity for this cell and names that recipient, so
   *    an endpoint cannot add a recipient to the list;
   *  - the new share is built by `shareCell`, which refuses a recipient record that does not verify against the
   *    recipient, so an endpoint cannot substitute keys;
   *  - a grant this process revoked is not re-issued.
   * The new shares wrap the key of `env`, the version just written, and name its commitment, so an endpoint that has
   * a newer write refuses them. Never throws: the write is already stored, and what could not be re-issued is reported.
   */
  private async reissueStaleShares(
    cellId: string,
    env: ReturnType<typeof sealCell>,
    written: unknown,
  ): Promise<ShareReissueReport | undefined> {
    const first = staleGrantsPage(written);
    if (!first) return undefined;
    let page: { grants: unknown[]; after: string | null; stuck: boolean } = first;
    const report: ShareReissueReport = { reissued: 0, notReissued: [], incomplete: false };
    const commitment = toHex(env.publicMeta.commitmentHash);
    const handled = new Set<string>();
    for (let n = 0; ; n++) {
      if (n === MAX_REISSUE_PAGES) {
        report.incomplete = true;
        break;
      }
      const wires: unknown[] = [];
      const built: string[] = [];
      for (const g of page.grants) {
        const p = this.prepareReissue(cellId, env, g);
        if (p.recipient !== null) {
          if (handled.has(p.recipient)) continue;
          handled.add(p.recipient);
        }
        if (p.skip !== undefined) report.notReissued.push({ recipient: p.recipient, reason: p.skip });
        else {
          wires.push(p.wire);
          built.push(p.recipient);
        }
      }
      const after: string | null = page.after;
      const more = after !== null || page.stuck;
      // The next page comes back with a re-issue request, so a page with nothing to send ends the walk.
      if (wires.length === 0) {
        report.incomplete = more;
        break;
      }
      let res: unknown;
      try {
        res = await this.call<unknown>('saihm_share', {
          rewrap: true, cellId, commitment, shareWires: wires, ...(after ? { after } : {}),
        });
      } catch {
        for (const recipient of built) report.notReissued.push({ recipient, reason: 'unavailable' });
        report.incomplete = more;
        break;
      }
      const accepted = new Set<string>();
      const results = ownField(res, 'results');
      if (Array.isArray(results)) {
        for (const x of results) {
          const recipient = ownField(x, 'recipient');
          if (ownField(x, 'ok') === true && typeof recipient === 'string') accepted.add(recipient);
        }
      }
      for (const recipient of built) {
        if (accepted.has(recipient)) report.reissued++;
        else report.notReissued.push({ recipient, reason: 'refused' });
      }
      if (!more) break;
      const next: { grants: unknown[]; after: string | null; stuck: boolean } | undefined =
        after === null ? undefined : staleGrantsPage(res);
      // A next page must move forward: an endpoint that repeats a page, moves back or sends none ends the walk.
      if (!next || after === null || (next.after !== null && next.after <= after)) {
        report.incomplete = true;
        break;
      }
      page = next;
    }
    return report;
  }

  /** One listed grant: a new share for the version just written, or the reason there is none. */
  private prepareReissue(
    cellId: string,
    env: ReturnType<typeof sealCell>,
    g: unknown,
  ): { wire: unknown; recipient: string; skip?: undefined } | { wire?: undefined; recipient: string | null; skip: ShareReissueSkip } {
    const listed = ownField(g, 'recipient');
    let share;
    try {
      share = decodeShareEnvelope(ownField(g, 'share') as WireShareEnvelope);
    } catch {
      return { recipient: null, skip: 'unverified' };
    }
    if (
      typeof listed !== 'string' ||
      !HEX64_RE.test(listed) ||
      share.cellId !== cellId ||
      !ctEqual(share.sharerAgentIdHash, this.identity.agentIdHash) ||
      toHex(share.recipientAgentIdHash) !== listed ||
      !verifyShareSig(share, this.identity.mldsaPubKey)
    ) {
      return { recipient: null, skip: 'unverified' };
    }
    // From here the recipient is authenticated: this identity signed a grant of this cell to it.
    const recipient = listed;
    if (this.revokedGrants.has(JSON.stringify([cellId, recipient]))) return { recipient, skip: 'revoked' };
    const record = ownField(g, 'recipientRecord');
    if (record === null || record === undefined) return { recipient, skip: 'no_record' };
    try {
      const next = shareCell({
        envelope: env,
        sharerKek: this.identity.kek,
        sharerMldsaSecretKey: this.identity.mldsaSecretKey,
        sharerAgentIdHash: this.identity.agentIdHash,
        recipientRecord: decodeIdentityRecord(record as WireIdentityRecord),
        recipientPinnedAgentIdHash: share.recipientAgentIdHash,
      });
      return { wire: encodeShareEnvelope(next), recipient };
    } catch {
      return { recipient, skip: 'unverified' };
    }
  }

  /**
   * Recipient READ of a cell shared TO this agent. Fetches the opaque ML-KEM share envelope and the
   * sharer's content ciphertext, authenticates the grant against the OUT-OF-BAND-pinned sharer key,
   * unwraps the content DEK with this agent's ML-KEM secret, and opens the content. Returns `null`
   * when no live grant exists (never shared, revoked, or expired) or the content was forgotten.
   *
   * WHERE THE SHARER KEY COMES FROM (0.14.3). The pin is the sharer's agentIdHash, the SHA-256 of
   * their ML-DSA public key, so any copy of that key is checkable against it and the source need not
   * be trusted. With `sharerRecord`, the record is verified against the pin before any request, as
   * before. Without it, the key is the one the sharer's own signed envelope carries (`contentWire`),
   * which every shared read already returns: the envelope is decoded and checked FIRST (signed under
   * the pinned agentIdHash, for the cell asked for, its key hashing to the pin, its signature valid),
   * and only then is that key used to authenticate the share and unwrap the DEK. A different key with
   * the same hash would be a second preimage. The record's other half (the ML-KEM key and its
   * self-signature) is never used to READ; it matters only when sharing TO that agent. With both a
   * record and an envelope, the two signing keys must be the same (`sharer_key_mismatch`).
   *
   * The pin authenticates the KEY, not the PERSON: it proves the holder of that agentIdHash wrote the
   * cell, never who that holder is. That is the out-of-band step, and it is why the pin must come from
   * the user, never from a {@link SharedAnnouncement}, whose `sharer` the endpoint chose.
   *
   * Trust model (the endpoint is blind + assumed hostile): it never holds the DEK, so it cannot forge
   * content — a tampered ciphertext fails the AEAD open, a substituted cell fails the id/attribution
   * checks, and an unauthenticated share fails `verifyShareSig`. `verifyEnvelope` additionally proves
   * the sharer's ML-DSA signature over the exact content (non-repudiation). The recipient's tier must
   * be sharing-capable; otherwise the endpoint rejects the fetch (`BLIND_SHARE_TIER_REQUIRED`, 402).
   *
   * TWO PROPERTIES ARE ENDPOINT-ENFORCED, NOT CRYPTOGRAPHIC, and the paragraph above used to be read
   * as covering them. It does not, and the distinction is the same one `SharedAnnouncement.expiryEpoch`
   * already draws for its own fields:
   *
   *   - FRESHNESS. An OLDER envelope the sharer genuinely signed for this same cellId passes every
   *     check listed above: the ciphertext is untampered, the cell is not substituted, the share is
   *     authenticated. `recall` and `share` both carry an explicit rollback guard against exactly this
   *     (`stale_cell`, on `this.seq.current(cellId)`); this path has none and cannot cheaply gain one,
   *     because `this.seq` is THIS agent's own write counter and a recipient holds no authenticated
   *     high-water mark for a foreign cell — the first read of one is unprotectable in principle. What
   *     the caller DOES get is `seq` on the returned row, taken off the verified envelope: a caller
   *     that remembers the highest seq it has seen per (sharer, cellId) can enforce monotonicity
   *     itself. Nothing here does that for it.
   *   - REVOCATION. `null` for a revoked grant is the HONEST endpoint declining to serve it. A hostile
   *     one replays the share envelope and content it served before the revocation, and every check
   *     above still passes. Revocation is a server-side authorization decision, so it is exactly as
   *     strong as the party this paragraph assumes hostile — state it that way rather than reading the
   *     `null` return as a cryptographic guarantee.
   */
  async recallShared(grant: SharedReadGrant): Promise<(RecalledCell & { sharer: string }) | null> {
    // 1) The pin, checked for its shape before anything else: 64 lowercase hex, the only form an agentIdHash takes, so a
    //    short or padded one is refused here rather than sent. A record, when given, is pinned now (defeats
    //    key-substitution) and supplies the sharer's ML-DSA key; without one the key comes with the cell, at step 3.
    //    Each refusal names only what it refuses (0.14.3 review 3): the agent ID's shape, or a record that was given.
    const pin: unknown = grant.sharerPinnedAgentIdHashHex;
    if (typeof pin !== 'string' || !HEX64_RE.test(pin)) {
      throw new SaihmEndpointError(
        0,
        'bad_sharer',
        "the sharer's agent ID (sharerPinnedAgentIdHashHex) must be 64 lowercase hex characters, 0-9 and a-f, with no spaces and no 0x",
      );
    }
    const sharerPinned = fromHex(pin);
    let sharerRecord;
    try {
      // null is a JavaScript caller's "no record", as absent is.
      sharerRecord = grant.sharerRecord == null ? undefined : decodeIdentityRecord(grant.sharerRecord);
    } catch {
      throw new SaihmEndpointError(
        0,
        'bad_sharer',
        "the sharer's identity record given with the agent ID (sharerRecord) is malformed; it is optional, so it can be left out",
      );
    }
    if (sharerRecord !== undefined) verifyIdentityRecord(sharerRecord, sharerPinned); // throws KeySubstitutionError on a pin mismatch
    const recordKey = sharerRecord?.mldsaPubKey;
    const sharerHex = toHex(sharerPinned);

    // 2) Fetch {share envelope, content ciphertext} for (sharer, cellId), keyed to THIS recipient.
    const r = await this.call<unknown>('saihm_recall', {
      sharer: sharerHex,
      cellId: grant.cellId,
    });
    if (typeof r !== 'object' || r === null || Array.isArray(r)) {
      throw new SaihmEndpointError(
        502,
        'malformed_response',
        'endpoint returned a malformed shared-recall response',
      );
    }
    const res = r as {
      found?: boolean;
      wire?: WireShareEnvelope;
      contentWire?: WireEnvelope;
      grant?: unknown;
    };
    const servingGrant = typeof res.grant === 'string' && /^[0-9a-f]{64}$/.test(res.grant) ? res.grant : undefined;
    if (!res.found || !res.wire || !res.contentWire) return null; // no live grant / content unavailable

    // 3) The sharer's signing key. With a record, the record's (pinned at step 1); the envelope is checked at step 5, as
    //    before. Without one, the key the sharer's own envelope carries, and the envelope is checked NOW, in full, so
    //    the key is bound to the pin before it is used for anything (see the note above on where the key comes from).
    let env: BlindEnvelope | undefined;
    let sharerKey: Uint8Array;
    if (recordKey !== undefined) sharerKey = recordKey;
    else {
      env = checkedSharedEnvelope(res.contentWire, grant.cellId, sharerPinned, undefined);
      sharerKey = env.mldsaPubKey;
    }

    // 4) Authenticate the grant + unwrap the content DEK with this agent's ML-KEM secret.
    let share;
    try {
      share = decodeShareEnvelope(res.wire);
    } catch {
      throw new SaihmEndpointError(
        502,
        'malformed_share',
        `endpoint returned a malformed share envelope for cell '${grant.cellId}'`,
      );
    }
    if (!ctEqual(share.recipientAgentIdHash, this.identity.agentIdHash)) {
      throw new SaihmEndpointError(
        502,
        'foreign_share',
        'endpoint returned a share addressed to a different recipient',
      );
    }
    if (
      !ctEqual(share.sharerAgentIdHash, sharerPinned) ||
      share.cellId !== grant.cellId
    ) {
      throw new SaihmEndpointError(
        502,
        'share_mismatch',
        `endpoint returned a share for the wrong sharer/cell`,
      );
    }
    if (!verifyShareSig(share, sharerKey)) {
      throw new SaihmEndpointError(
        502,
        'bad_share_sig',
        'share envelope signature does not verify against the pinned sharer key',
      );
    }
    let dek;
    try {
      dek = unwrapSharedDek({
        share,
        recipientAgentIdHash: this.identity.agentIdHash,
        sharerPinnedMldsaPubKey: sharerKey,
        recipientMlkemSecretKey: this.identity.mlkemSecretKey,
      });
    } catch {
      this.shareFeed?.markOpenFailed(grant.sharerPinnedAgentIdHashHex, grant.cellId);
      throw new SaihmEndpointError(
        502,
        'undecryptable_share',
        `share DEK for cell '${grant.cellId}' could not be unwrapped with this identity`,
      );
    }

    // 5) The sharer-signed content envelope, decoded and verified (with a record: here, as before; without one: already,
    //    at step 3), then opened with the unwrapped DEK.
    try {
      if (env === undefined) env = checkedSharedEnvelope(res.contentWire, grant.cellId, sharerPinned, recordKey);
      let plaintext;
      try {
        plaintext = fromUtf8(openCellWithDek(env, dek));
      } catch {
        // Typically a key envelope that wraps an earlier version of the cell: the share is stale until it is re-issued.
        this.shareFeed?.markOpenFailed(grant.sharerPinnedAgentIdHashHex, grant.cellId);
        throw new SaihmEndpointError(
          502,
          'undecryptable',
          `shared cell '${grant.cellId}' could not be opened with the unwrapped DEK`,
        );
      }
      // The sharer's signatures were checked above with the key the pin binds, from the record or from the envelope: the
      // feed may say so.
      this.shareFeed?.markSenderVerified(grant.sharerPinnedAgentIdHashHex, grant.cellId);
      return {
        cellId: env.cellId,
        plaintext,
        seq: env.seq.toString(10),
        commitmentHash: toHex(env.publicMeta.commitmentHash),
        ...(servingGrant !== undefined ? { grant: servingGrant } : {}),
        // Whose memory this is: the pin the signing key was just checked against, carried on the result itself.
        sharer: sharerHex,
      };
    } finally {
      dek.fill(0); // scrub the unwrapped DEK regardless of outcome
    }
  }

  // ── warm start ────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * What this identity may use of warm start now: its offer from `saihm_status` (`features.warmStart`) and the
   * endpoint's route and part size from its info document. Every warm-start call takes one, so none runs without an
   * offer; with none, `warm_start_unavailable`, and the caller starts cold. Limits are read here, never assumed.
   */
  async warmStartOffer(): Promise<WarmStartOffer> {
    const s = await this.status();
    const limits = warmStartLimits(featuresOf((s as { features?: unknown } | null | undefined)?.features).features);
    if (limits === null)
      throw new SaihmEndpointError(0, 'warm_start_unavailable', 'warm start is not offered to this identity now: start cold');
    const route = await this.warmStartRouteFromInfo();
    if (route === null)
      throw new SaihmEndpointError(0, 'warm_start_unavailable', 'the endpoint does not describe warm start now: start cold');
    return { maxBytes: limits.maxBytes, url: route.url, partBytes: route.partBytes };
  }

  /**
   * Seal `payload` here and store it as a snapshot covering `coversThrough`: begin, every part, then commit. A part or
   * the commit is sent again after a limit or a busy endpoint, so an upload once begun is not lost to a moment's load.
   * A commit whose answer never arrives may have been stored: the listing says whether it was. An upload that fails for
   * good is aborted, best-effort and within {@link WARM_START_ABORT_MS}, so it does not hold the identity's room until it
   * expires; the failure thrown is always the upload's own.
   */
  async warmStartPut(offer: WarmStartOffer, payload: Uint8Array, coversThrough: string): Promise<WarmStartSnapshot> {
    if (!COVERS_THROUGH_PATTERN.test(coversThrough))
      throw new SaihmEndpointError(0, 'invalid_input', 'coversThrough is a position of the change feed: 1 to 64 printable characters');
    const sealed = sealSnapshot(payload, offer.partBytes, {
      kek: this.identity.kek,
      agentIdHash: this.identity.agentIdHash,
      coversThrough,
    });
    if (sealed.bytes > offer.maxBytes)
      throw new SaihmEndpointError(0, 'snapshot_too_large', `the sealed snapshot is ${sealed.bytes} bytes; this identity's snapshots hold at most ${offer.maxBytes}`);
    const begin = await this.warmStartRequest('begin', 'POST', offer.url, {
      body: JSON.stringify({
        v: 1,
        bytes: sealed.bytes,
        parts: sealed.parts.length,
        digest: sealed.digest,
        keyEnvelope: sealed.keyEnvelope,
        coversThrough,
        nonce: sealed.nonce,
      }),
      headers: { 'content-type': 'application/json' },
      cap: WARM_START_ANSWER_BYTES,
    });
    if (begin.status !== 201) throw this.warmStartRefusal('begin', begin).error;
    const begun = parsedAnswer(begin.bytes);
    const upload = begunUpload(begun);
    if (upload === null || upload.partBytes !== offer.partBytes) {
      // An upload this client cannot fill is abandoned at once, when its answer names one.
      const abandoned = begunUploadId(begun);
      if (abandoned !== null) await this.warmStartAbort(offer, abandoned);
      throw new SaihmEndpointError(502, 'malformed_response', 'SAIHM warm start began an upload this client cannot fill');
    }
    const at = `${offer.url}/uploads/${upload.uploadId}`;
    let commit: WarmStartAnswer;
    try {
      for (let n = 0; n < sealed.parts.length; n++) {
        const part = sealed.parts[n] as Uint8Array;
        await this.warmStartPersisting('part', 'PUT', `${at}/parts/${n}`, 204, {
          body: part,
          headers: { 'content-type': 'application/octet-stream', 'content-digest': contentDigestOf(part) },
          cap: WARM_START_ANSWER_BYTES,
        });
      }
      // Only once every part has answered: a part still in flight would race the commit.
      try {
        commit = await this.warmStartPersisting('commit', 'POST', `${at}/commit`, 201, { body: '', cap: WARM_START_ANSWER_BYTES });
      } catch (e) {
        // A failure that does not say the snapshot was not stored: the listing decides, BEFORE any abort. Ours is the
        // entry with this digest and nonce (random per snapshot), at this size and position; any other answer keeps the
        // failure.
        if (!(e instanceof SaihmEndpointError) || e.code === undefined || !COMMIT_FATE_UNKNOWN.has(e.code)) throw e;
        const stored = await this.warmStartListing(offer).then(
          (listed) => listed.find((x) => x.digest === sealed.digest && x.nonce === sealed.nonce && x.bytes === sealed.bytes && x.coversThrough === coversThrough),
          () => undefined,
        );
        if (stored === undefined) throw e;
        return { snapshotId: stored.snapshotId, createdAt: stored.createdAt, bytes: stored.bytes, coversThrough: stored.coversThrough };
      }
    } catch (e) {
      // Failed for good, and not shown stored: free the upload now rather than when it expires. An abort never touches a
      // stored snapshot (the endpoint answers 404 for an upload already committed), never throws, and never replaces
      // this failure, which is the call's answer.
      await this.warmStartAbort(offer, upload.uploadId);
      throw e;
    }
    const snapshot = committedSnapshot(parsedAnswer(commit.bytes), { bytes: sealed.bytes, parts: sealed.parts.length, coversThrough });
    if (snapshot === null)
      throw new SaihmEndpointError(502, 'malformed_response', 'SAIHM warm start committed a snapshot other than the one sent');
    return snapshot;
  }

  /**
   * Restore the newest snapshot: the first of the listing, every part fetched and checked against its own digest, all
   * of them against the snapshot's, every part opened, and only then the payload returned. Null when there is no
   * snapshot. Any failure throws and returns nothing of the snapshot: the caller starts cold.
   */
  async warmStartLatest(offer: WarmStartOffer): Promise<{ readonly snapshot: WarmStartSnapshot; readonly payload: Uint8Array } | null> {
    const newest = (await this.warmStartListing(offer))[0];
    if (newest === undefined) return null;
    if (newest.bytes > offer.maxBytes)
      throw new SaihmEndpointError(0, 'snapshot_too_large', `the newest snapshot is ${newest.bytes} bytes; this identity's snapshots hold at most ${offer.maxBytes}`);
    const binding = { kek: this.identity.kek, agentIdHash: this.identity.agentIdHash, coversThrough: newest.coversThrough };
    const key = openSnapshotKey(newest.keyEnvelope, newest.nonce, binding);
    if (key === null) throw new SaihmEndpointError(502, 'undecryptable', "the newest snapshot's key does not open under this identity");
    try {
      const parts: Uint8Array[] = [];
      let total = 0;
      for (let n = 0; n < newest.parts; n++) {
        // At most what the snapshot has left, or room for a refusal's body: the total is checked after the last part.
        const cap = Math.max(newest.bytes - total, WARM_START_REFUSAL_BYTES);
        const a = await this.warmStartRequest('read', 'GET', `${offer.url}/${newest.snapshotId}/parts/${n}`, { cap });
        if (a.status !== 200) throw this.warmStartRefusal('read', a).error;
        const stated = contentDigestSha256(a.digest);
        if (stated === null || !ctEqual(stated, createHash('sha256').update(a.bytes).digest()))
          throw new SaihmEndpointError(502, 'digest_mismatch', `part ${n} of the newest snapshot does not match its Content-Digest`);
        total += a.bytes.length;
        parts.push(a.bytes);
      }
      if (total !== newest.bytes || partsDigest(parts) !== newest.digest)
        throw new SaihmEndpointError(502, 'digest_mismatch', "the newest snapshot's parts do not match its digest");
      const payload = openSnapshotParts(key, parts, newest.nonce, binding);
      if (payload === null) throw new SaihmEndpointError(502, 'undecryptable', 'a part of the newest snapshot does not open under its key');
      return {
        snapshot: { snapshotId: newest.snapshotId, createdAt: newest.createdAt, bytes: newest.bytes, coversThrough: newest.coversThrough },
        payload,
      };
    } finally {
      key.fill(0);
    }
  }

  /** This identity's snapshots, newest first, as the endpoint lists them: metadata only. */
  async warmStartList(offer: WarmStartOffer): Promise<WarmStartSnapshot[]> {
    return (await this.warmStartListing(offer)).map((e) => ({
      snapshotId: e.snapshotId,
      createdAt: e.createdAt,
      bytes: e.bytes,
      coversThrough: e.coversThrough,
    }));
  }

  /** Destroy one snapshot, its key first. One that no longer exists is `snapshot_not_found`. */
  async warmStartDelete(offer: WarmStartOffer, snapshotId: string): Promise<void> {
    if (!SNAPSHOT_ID_PATTERN.test(snapshotId))
      throw new SaihmEndpointError(0, 'invalid_input', 'a snapshot id is 64 lowercase hex characters');
    const a = await this.warmStartRequest('delete', 'DELETE', `${offer.url}/${snapshotId}`, { cap: WARM_START_ANSWER_BYTES });
    if (a.status !== 204) throw this.warmStartRefusal('delete', a).error;
  }

  /**
   * Abort an upload this client began and will not finish: best-effort, and over within {@link WARM_START_ABORT_MS}
   * whatever the endpoint does, so it never holds back the upload's own failure, which is the caller's answer. Its parts
   * go and its room is freed at once, instead of when it expires. 204 (aborted), 404 (unknown, expired, aborted or
   * committed: never a stored snapshot), 409 (an erasure aborted it already), 410 and every other answer are final; a
   * busy answer (503) or a connection refused or reset before any answer is tried once more; no answer in time is never
   * tried again. A 401 is final too: the abort renews no credential. Never throws.
   */
  private async warmStartAbort(offer: WarmStartOffer, uploadId: string): Promise<void> {
    const url = `${offer.url}/uploads/${uploadId}`;
    const deadline = Date.now() + WARM_START_ABORT_MS;
    const tries = async (): Promise<void> => {
      for (let attempt = 1; attempt <= WARM_START_ABORT_ATTEMPTS; attempt++) {
        const left = deadline - Date.now();
        if (left <= 0) return;
        const a = await this.warmStartAbortOnce(url, left);
        if (a !== 503 && a !== 'refused') return;
        const pause = Math.min(WARM_START_ABORT_PAUSE_MS, deadline - Date.now());
        if (attempt >= WARM_START_ABORT_ATTEMPTS || pause <= 0) return;
        await new Promise<void>((r) => setTimeout(r, pause));
      }
    };
    // The bound holds even where a step has no timeout of its own (a credential being renewed): the caller stops waiting
    // at it, and whatever is still in flight ends on its own.
    let bound: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([tries().catch(() => undefined), new Promise<void>((r) => (bound = setTimeout(r, WARM_START_ABORT_MS)))]);
    clearTimeout(bound);
  }

  /**
   * One abort request: the answer's status, `refused` when the connection was refused or reset before any answer, or
   * `failed` for anything else, no answer within `timeoutMs` included. Never throws.
   */
  private async warmStartAbortOnce(url: string, timeoutMs: number): Promise<number | 'refused' | 'failed'> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      let res: Response;
      try {
        res = await keepAliveFetch(url, { method: 'DELETE', headers: { authorization: await this.currentAuthHeader() }, signal: ctrl.signal });
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        return !ctrl.signal.aborted && (code === 'ECONNREFUSED' || code === 'ECONNRESET') ? 'refused' : 'failed';
      }
      // Read within the cap, so the connection can be used again; the status alone decides.
      await readBytesCapped(res, WARM_START_ANSWER_BYTES, 'warm_start_abort').catch(() => undefined);
      return res.status;
    } catch {
      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }

  /** The listing, every entry checked; one it cannot read refuses the listing whole. */
  private async warmStartListing(offer: WarmStartOffer): Promise<ListedSnapshot[]> {
    const a = await this.warmStartRequest('list', 'GET', offer.url, { cap: WARM_START_LIST_BYTES });
    if (a.status !== 200) throw this.warmStartRefusal('list', a).error;
    const listed = listedSnapshots(parsedAnswer(a.bytes));
    if (listed === null) throw new SaihmEndpointError(502, 'malformed_response', 'SAIHM warm start listed snapshots this client cannot read');
    return listed;
  }

  /** The info document's `warmStart`, or null when the endpoint describes none now (or answers no info). */
  private async warmStartRouteFromInfo(): Promise<WarmStartRoute | null> {
    const base = this.endpoint.endsWith('/') ? this.endpoint : `${this.endpoint}/`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.requestTimeoutMs);
    try {
      const res = await keepAliveFetch(new URL('info', base).toString(), { method: 'GET', signal: ctrl.signal });
      const bytes = await readBytesCapped(res, WARM_START_ANSWER_BYTES, 'warm_start_info');
      return res.ok ? warmStartRoute(parsedAnswer(bytes), base) : null;
    } catch (e) {
      throw this.warmStartTransportError('info', e, ctrl.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One request with this identity's credential, renewed once on a 401 when this client mints its own. */
  private async warmStartRequest(
    label: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    opts: WarmStartRequestOpts,
  ): Promise<WarmStartAnswer> {
    const send = async (auth: string): Promise<WarmStartAnswer> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.requestTimeoutMs);
      try {
        const res = await keepAliveFetch(url, {
          method,
          headers: { ...opts.headers, authorization: auth },
          ...(opts.body !== undefined ? { body: opts.body } : {}),
          signal: ctrl.signal,
        });
        const bytes = await readBytesCapped(res, opts.cap, `warm_start_${label}`);
        const ra = res.headers.get('retry-after');
        return { status: res.status, bytes, digest: answerDigests.get(res), retryAfterS: ra !== null && /^[0-9]{1,5}$/.test(ra) ? Number(ra) : null };
      } catch (e) {
        throw this.warmStartTransportError(label, e, ctrl.signal);
      } finally {
        clearTimeout(timer);
      }
    };
    const header = await this.currentAuthHeader();
    const first = await send(header);
    if (first.status !== 401 || this.staticAuthHeader) return first;
    this.tokenRefused(header);
    return send(await this.currentAuthHeader());
  }

  /**
   * A request an upload cannot afford to lose, sent again, at most WARM_START_ATTEMPTS times in all, after a limit
   * (429), an endpoint busy or failing to write (503 `busy` or `retry`), or a connection that dropped. It waits as the
   * answer asks, with jitter. A part may be sent again: it replaces the earlier copy.
   */
  private async warmStartPersisting(
    label: string,
    method: 'POST' | 'PUT',
    url: string,
    want: number,
    opts: WarmStartRequestOpts,
  ): Promise<WarmStartAnswer> {
    for (let attempt = 1; ; attempt++) {
      let a: WarmStartAnswer;
      try {
        a = await this.warmStartRequest(label, method, url, opts);
      } catch (e) {
        const dropped = e instanceof SaihmEndpointError && (e.code === 'network' || e.code === 'timeout');
        if (!dropped || attempt >= WARM_START_ATTEMPTS) throw e;
        await warmStartPause(1);
        continue;
      }
      if (a.status === want) return a;
      const refusal = this.warmStartRefusal(label, a);
      const again =
        a.status === 429 ||
        (a.status === 503 && refusal.error.code === 'warm_start_unavailable' && (refusal.reason === 'busy' || refusal.reason === 'retry'));
      if (!again || attempt >= WARM_START_ATTEMPTS) throw refusal.error;
      await warmStartPause(a.retryAfterS ?? (a.status === 429 ? 10 : 5));
    }
  }

  /** An answer this client did not ask for, as the typed error it is: the endpoint's code and reason, never its prose. */
  private warmStartRefusal(label: string, a: WarmStartAnswer): { readonly error: SaihmEndpointError; readonly reason: string | undefined } {
    const j = parsedAnswer(a.bytes) as { error?: unknown; reason?: unknown } | null | undefined;
    const code = typeof j?.error === 'string' ? j.error.slice(0, MAX_ERROR_CODE_CHARS) : undefined;
    const reason = typeof j?.reason === 'string' ? j.reason.slice(0, MAX_ERROR_CODE_CHARS) : undefined;
    if (a.status === 429 && code === undefined)
      return {
        error: new SaihmEndpointError(429, 'rate_limited', `SAIHM warm start ${label} failed: 429. Wait ${a.retryAfterS ?? 10} seconds, then try again.`),
        reason,
      };
    return {
      error: new SaihmEndpointError(a.status, code, `SAIHM warm start ${label} failed: ${a.status}` + (code ? ` (${code}${reason ? `, ${reason}` : ''})` : '')),
      reason,
    };
  }

  /** A request that got no usable answer, as the typed error the rest of this client raises for one. */
  private warmStartTransportError(label: string, e: unknown, signal: AbortSignal): SaihmEndpointError {
    if (e instanceof SaihmEndpointError) return e;
    if ((e instanceof Error && e.name === 'AbortError') || signal.aborted)
      return new SaihmEndpointError(408, 'timeout', `SAIHM warm start ${label} timed out after ${this.requestTimeoutMs}ms`);
    return new SaihmEndpointError(0, 'network', `SAIHM warm start ${label} could not reach ${safeEndpoint(this.endpoint)} (${transportReason(e)})`);
  }

  /**
   * Start the share events feed, when the endpoint offers one. Opt-in (SAIHM_EVENTS=1). The feed long-polls the
   * endpoint's events route and reconciles against this client's own shared listing; nothing it learns opens content.
   */
  startShareEvents(): void {
    if (this.shareFeed) return;
    const base = this.endpoint.endsWith('/') ? this.endpoint : `${this.endpoint}/`;
    const origin = new URL(base).origin;
    // A request ends with the feed or after `ms`, whichever is first; `done` releases the timer and the listener.
    const bounded = (feed: AbortSignal, ms: number): { signal: AbortSignal; done: () => void } => {
      const ctrl = new AbortController();
      const abort = (): void => ctrl.abort();
      const timer = setTimeout(abort, ms);
      feed.addEventListener('abort', abort, { once: true });
      return { signal: ctrl.signal, done: () => { clearTimeout(timer); feed.removeEventListener('abort', abort); } };
    };
    const transport: ShareEventsTransport = {
      info: async (feed) => {
        const r = bounded(feed, this.requestTimeoutMs);
        try {
          const res = await keepAliveFetch(new URL('info', base).toString(), { method: 'GET', signal: r.signal });
          const text = await readBodyCapped(res, 65_536, 'events_info');
          // An endpoint without the info route offers no feed. Any other non-success is no answer yet: the feed retries.
          if (res.status === 404) return null;
          if (!res.ok) throw new Error(`events info answered ${res.status}`);
          return (JSON.parse(text) as { events?: unknown }).events ?? null;
        } finally {
          r.done();
        }
      },
      poll: async (path, body, timeoutMs, feed) => {
        // The advertised path is honoured on this endpoint's own origin only: the request carries the credential.
        const url = new URL(path, base);
        if (url.origin !== origin) throw new Error('events path is not on the endpoint origin');
        const r = bounded(feed, timeoutMs);
        try {
          const send = async (auth: string): Promise<Response> => keepAliveFetch(url.toString(), {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify(body), signal: r.signal,
          });
          const header = await this.currentAuthHeader();
          let res = await send(header);
          if (res.status === 401 && !this.staticAuthHeader && Date.now() - this.lastFeedRenewAt >= FEED_RENEW_INTERVAL_MS) {
            await readBodyCapped(res, 65_536, 'events_poll').catch(() => '');
            this.lastFeedRenewAt = Date.now();
            this.tokenRefused(header);
            res = await send(await this.currentAuthHeader());
          }
          const text = await readBodyCapped(res, 1_048_576, 'events_poll');
          let parsed: unknown = {};
          try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = {}; }
          const ra = res.headers.get('retry-after');
          return { status: res.status, body: parsed, ...(ra && /^[0-9]{1,5}$/.test(ra) ? { retryAfterS: Number(ra) } : {}) };
        } finally {
          r.done();
        }
      },
      // The share listing alone: an endpoint that offers the feed answers without reading any own cell. One that does
      // not answers with the full listing, which the feed reads for shares only and never opens.
      listing: async () => this.call<unknown>('saihm_recall', { sharesOnly: true }),
      // The whole list by pages where the endpoint offers paging, timed and dated by the feed's clock. Where it does not,
      // where a page answer shows it no longer does, or where the status that says so cannot be read, null: the feed then
      // reads the one-answer listing above, as before paging.
      pass: async (feed, bounds) => {
        const p = await this.listAllShares({ maxEntries: bounds.maxEntries, now: bounds.now, signal: feed });
        return p.incomplete === 'unsupported' || p.incomplete === 'unread' ? null : p;
      },
    };
    // The map for other processes: written soon after a change, at least once a minute, and once more when the feed
    // stops. A root that cannot be resolved means no file, which asserts nothing.
    let path: string | undefined;
    try { path = shareStatesPath(this.agentIdHashHex); } catch { path = undefined; }
    let pending: ReturnType<typeof setTimeout> | undefined;
    const write = (): void => {
      pending = undefined;
      // While another process writes this tenant directory's event files, the map file is that process's to write.
      if (path === undefined || !this.shareFeed || !this.shareFeed.mayWriteMap()) return;
      try { writeShareStates(path, this.shareFeed.snapshot()); } catch { /* a lost lock or a full disk: the next change or minute tries again */ }
    };
    const every = setInterval(write, SHARE_STATES_WRITE_MS);
    every.unref();
    this.shareStatesWriter = {
      soon: () => { if (pending === undefined && path !== undefined) { pending = setTimeout(write, 250); pending.unref(); } },
      stop: () => { clearInterval(every); if (pending !== undefined) clearTimeout(pending); write(); },
    };
    // Where the feed's position survives a restart. `off` keeps it in memory, and so does a root that cannot be
    // resolved: a subscriber with nowhere to write is never broken by this and sets nothing. The cost of memory-only
    // is the listing this client fetched at every start before 0.11.0.
    let store: FeedStore | undefined;
    if ((process.env.SAIHM_SHARE_MAP_STORE ?? 'file') !== 'off') {
      try { store = new FileFeedStore(feedStatePath(this.agentIdHashHex)); } catch { store = undefined; }
    }
    // The own-cell event files (changes.ndjson and the feed's erasure lines), written by one process per tenant
    // directory. Only with the erasure feed on: a change file whose erasures went unrecorded would mislead its reader.
    // The feed uses the writer only while the endpoint offers both own-cell kinds; otherwise nothing here is touched.
    let own: ChangeFeedWriter | undefined;
    if (erasureFeedEnabled()) {
      try { own = new ChangeFeedWriter({ agentIdHash: this.agentIdHashHex }); } catch { own = undefined; }
    }
    this.ownChanges = own;
    this.shareFeed = new ShareEventsFeed({
      transport, ...(store ? { store } : {}), ...(own ? { own } : {}), onChange: () => this.shareStatesWriter?.soon(),
    });
    // Outside every tool call's answer record: started from inside one (the first call boots the client), the feed's own
    // recall listings would otherwise land in that call's record as if they were its answer.
    const feed = this.shareFeed;
    answerNotes.exit(() => feed.start());
  }

  /** Stop the share events feed, including a poll in flight, so nothing keeps the process running. */
  async stopShareEvents(): Promise<void> {
    // The last write of the share map happens before the writer's lease is given up.
    if (this.shareFeed) await this.shareFeed.stop(() => this.shareStatesWriter?.stop());
    else this.shareStatesWriter?.stop();
  }

  /**
   * The share map from the events feed, or undefined when the feed is not running. A process waiting for another to
   * write this tenant directory reports that writer's map, from the file it writes.
   */
  shareStates(): ShareStates | undefined {
    const feed = this.shareFeed;
    if (!feed) return undefined;
    if (feed.role === 'waiting') {
      let path: string | undefined;
      try { path = shareStatesPath(this.agentIdHashHex); } catch { path = undefined; }
      const fromFile = path === undefined ? undefined : readShareStates(path);
      if (fromFile) return fromFile;
    }
    return feed.snapshot();
  }

  /**
   * Governance is served as a clean unavailable at launch (the endpoint returns a 403 stub). These
   * bindings exist for surface parity. The endpoint's 403 makes `call()` throw a typed
   * {@link SaihmEndpointError} (`code === 'governance_unavailable'`); the explicit throw below is an
   * unreachable fallback should a future deployment ever return 2xx for governance.
   */
  async governancePropose(args: {
    scope: 'emission_param' | 'protocol_upgrade';
    paramKey: string | null;
    proposedValue: string | null;
  }): Promise<never> {
    await this.call('saihm_governance_propose', args);
    throw new SaihmEndpointError(
      403,
      'governance_unavailable',
      'governance unavailable',
    );
  }

  async governanceVote(args: {
    proposalId: string;
    approve: boolean;
  }): Promise<never> {
    await this.call('saihm_governance_vote', args);
    throw new SaihmEndpointError(
      403,
      'governance_unavailable',
      'governance unavailable',
    );
  }
}
