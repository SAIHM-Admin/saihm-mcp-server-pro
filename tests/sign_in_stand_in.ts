/** What the stand-ins for the service check of a signed number (0.18.0): that it was signed for this address, this purpose, this agent and this key. */
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { fromHex, utf8 } from '@saihm/client-pro';
import { SIGN_IN_CONTEXT, signInText, type SignInPurpose } from '../src/signed-text.js';

/** The route a client asks for a number to sign. */
export const NUMBER_ROUTE = '/api/onboard/challenge?v=2';

/** Whether the body `b` of request `req` carries the number `nonce`, signed as the service of `req`'s address takes it. Never throws. */
export function signedHere(b: Record<string, any>, req: IncomingMessage, purpose: SignInPurpose, nonce: unknown = b.nonce): boolean {
  try {
    const address = `http://${req.headers.host}`;
    const pubkey = fromHex(b.pubkey ?? b.mldsaPubKey);
    const agent = createHash('sha256').update(pubkey).digest('hex');
    const text = signInText({ address, purpose, agent, number: b.nonce, key: b.key });
    return b.v === 2 && b.aud === address && b.nonce === nonce && ml_dsa65.verify(fromHex(b.signature), utf8(text), pubkey, { context: utf8(SIGN_IN_CONTEXT) });
  } catch {
    return false;
  }
}
