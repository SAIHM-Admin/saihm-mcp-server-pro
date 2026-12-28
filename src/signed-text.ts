/**
 * The two texts an agent signs with its own key (0.18.0): a sign-in, and the erase of one memory. Each names the address it
 * is made for, and each has a signing context of its own. The service builds the same texts; the test vectors both sides
 * share (tests/signed_text_vectors.json) hold them to the same bytes.
 *
 * One field a line, in a fixed order. Every field but the last has a form without line breaks; the memory's id, which may
 * hold any character, comes last. So one text can be read in one way only.
 */
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { toHex, utf8 } from '@saihm/client-pro';

/** What a signed number is for. The service takes a signature for the purpose it names, and for no other. */
export type SignInPurpose = 'sign-in' | 'checkout' | 'free-start';

export const SIGN_IN_CONTEXT = 'saihm/sign-in/2';
export const ERASE_CONTEXT = 'saihm/erase/1';

export interface SignInText {
  /** The origin this client calls, as `new URL(address).origin` gives it. */
  address: string;
  purpose: SignInPurpose;
  /** The agent ID, 64 hex characters. */
  agent: string;
  /** The number the service sent, 32 bytes in lowercase hex. */
  number: string;
  /** SHA-256 of the agent's own encryption key, in hex. */
  key: string;
}

export interface EraseText {
  address: string;
  agent: string;
  /** The version of the memory that is erased, in decimal; 0 when the signer knows of none. */
  version: string;
  /** The memory's id. */
  memory: string;
}

export const signInText = (t: SignInText): string =>
  `address: ${t.address}\npurpose: ${t.purpose}\nagent: ${t.agent}\nnumber: ${t.number}\nkey: ${t.key}`;

export const eraseText = (t: EraseText): string => `address: ${t.address}\nagent: ${t.agent}\nversion: ${t.version}\nmemory: ${t.memory}`;

/** The agent's signature of `text` in `context`, in hex. */
export const signText = (mldsaSecretKey: Uint8Array, text: string, context: string): string =>
  toHex(ml_dsa65.sign(utf8(text), mldsaSecretKey, { context: utf8(context) }));
