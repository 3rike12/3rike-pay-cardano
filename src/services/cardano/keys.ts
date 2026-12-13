import { createHmac } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { bech32 } from "@scure/base";

// One key per WhatsApp user, derived from a single master secret held on the server, so the bot can sign a member's
// approval when they reply "approve". This is custodial: whoever holds the master secret can sign for everyone.

export interface UserKey {
  /** bech32 `ed25519_sk1…`, the form Lucid takes. */
  sk: string;
  /** Payment key hash (28 bytes, hex): what goes in a purse datum's `owners` and a transaction's required signers. */
  keyHash: string;
}

export function deriveUserKey(master: Uint8Array | string, userId: string): UserKey {
  const secret = createHmac("sha256", typeof master === "string" ? Buffer.from(master, "hex") : Buffer.from(master))
    .update(`3rike/cardano/user/${userId}`)
    .digest();
  const keyHash = Buffer.from(blake2b(ed25519.getPublicKey(secret), { dkLen: 28 })).toString("hex");
  return { sk: bech32.encode("ed25519_sk", bech32.toWords(secret), 200), keyHash };
}
