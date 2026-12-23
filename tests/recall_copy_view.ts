// The recall copy file as its owner reads it (0.16.0): each entry opened INDEPENDENTLY of the client, by the format as
// specified - the key derived from the identity's key under the copy's domain, each entry AES-256-GCM with its nonce
// first and its id, version, commitment and erasure tag as associated data. Tests that asked whether the copy file holds
// a memory's text ask this instead, since the file itself holds none. Not a test file: the tests that use it import it.
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { concatLP, deriveIdentity, utf8 } from '@saihm/client-pro';

const DOMAIN = 'SAIHM recall copy v1';

type Entry = { seq: string; commitmentHash: string; sealed: string; afterErasure?: string };

/** Each master's agent id and copy key, derived once: a model opens the copy thousands of times. */
const keys = new Map<string, { agentIdHash: Uint8Array; key: Buffer }>();
function keyOf(master: Uint8Array): { agentIdHash: Uint8Array; key: Buffer } {
  const known = keys.get(Buffer.from(master).toString('hex'));
  if (known !== undefined) return known;
  const id = deriveIdentity(Uint8Array.from(master));
  const made = { agentIdHash: id.agentIdHash, key: Buffer.from(hkdfSync('sha256', id.kek, id.agentIdHash, utf8(DOMAIN), 32)) };
  keys.set(Buffer.from(master).toString('hex'), made);
  return made;
}

/** cellId -> the entry's text. Throws when an entry does not open under `master`'s copy key. */
export function openIndependently(path: string, master: Uint8Array): Map<string, string> {
  const { agentIdHash, key } = keyOf(master);
  const out = new Map<string, string>();
  const file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Entry>;
  for (const [cellId, e] of Object.entries(file)) {
    const raw = Buffer.from(e.sealed, 'base64url');
    const body = raw.subarray(12);
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(concatLP(utf8(DOMAIN), agentIdHash, utf8(cellId), utf8(e.seq), utf8(e.commitmentHash), utf8(e.afterErasure ?? '')));
    d.setAuthTag(body.subarray(body.length - 16));
    out.set(cellId, Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]).toString('utf8'));
  }
  return out;
}

/**
 * The copy's content as one string, for an `includes` check where a test read the file's text before 0.16.0: every
 * entry's id, version, commitment and text, opened with `master`.
 */
export function copyText(path: string, master: Uint8Array): string {
  const file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Entry>;
  const texts = openIndependently(path, master);
  return JSON.stringify(Object.fromEntries(Object.entries(file).map(([id, e]) => [id, { seq: e.seq, commitmentHash: e.commitmentHash, plaintext: texts.get(id) }])));
}
