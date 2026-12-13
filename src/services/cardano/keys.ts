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

/** The enterprise address of a user's derived key: where money sent to that user lands on chain. */
export function userAddress(master: Uint8Array | string, userId: string, network: "preprod" | "mainnet"): string {
  const bytes = Uint8Array.from([network === "mainnet" ? 0x61 : 0x60, ...Buffer.from(deriveUserKey(master, userId).keyHash, "hex")]);
  return bech32.encode(network === "mainnet" ? "addr" : "addr_test", bech32.toWords(bytes), 200);
}

export interface YieldKey {
  /** The raw 32-byte secret, for the Liqwid signer. */
  secret: Uint8Array;
  sk: string;
  keyHash: string;
  address: string;
}

/**
 * A purse's yield wallet: a key derived from the master secret, so it adds no new secret to keep. Liqwid builds a
 * supply from one wallet's own outputs, so a purse's money goes here, into Liqwid, and comes back to the purse address.
 */
export function deriveYieldKey(master: Uint8Array | string, purseId: string, network: "preprod" | "mainnet"): YieldKey {
  const secret = Uint8Array.from(createHmac("sha256", typeof master === "string" ? Buffer.from(master, "hex") : Buffer.from(master)).update(`3rike/cardano/yield/${purseId}`).digest());
  const keyHash = Buffer.from(blake2b(ed25519.getPublicKey(secret), { dkLen: 28 })).toString("hex");
  const bytes = Uint8Array.from([network === "mainnet" ? 0x61 : 0x60, ...Buffer.from(keyHash, "hex")]);
  return {
    secret,
    sk: bech32.encode("ed25519_sk", bech32.toWords(secret), 200),
    keyHash,
    address: bech32.encode(network === "mainnet" ? "addr" : "addr_test", bech32.toWords(bytes), 200),
  };
}
