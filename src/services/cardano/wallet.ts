import fs from "node:fs";
import { ed25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { bech32 } from "@scure/base";
import { txBodyBytes, witnessSet, toHex } from "@/services/cardano/cbor";

// ============================================
// The bot's Cardano wallet: one key held on the server. It signs transactions the bot builds (a Liqwid supply, a purse
// spend). The key lives in a file or an environment variable, never in the repo and never in a log. Testnet first.
// ============================================

export interface CardanoWallet {
  address: string;
  /** The address as raw bytes (header + credentials). */
  addressBytes: Uint8Array;
  /** Sign a transaction (CBOR hex) and return the witness set (CBOR hex) that goes with it. */
  signTx(txCbor: string): string;
}

/** Build a wallet from a raw 32-byte ed25519 secret. The address is an enterprise address (payment key only). */
export function walletFromSecret(secret: Uint8Array, network: "preprod" | "mainnet"): CardanoWallet {
  const vkey = ed25519.getPublicKey(secret);
  const keyHash = blake2b(vkey, { dkLen: 28 });
  const addressBytes = Uint8Array.from([network === "mainnet" ? 0x61 : 0x60, ...keyHash]);
  const address = bech32.encode(network === "mainnet" ? "addr" : "addr_test", bech32.toWords(addressBytes), 200);
  return {
    address,
    addressBytes,
    signTx(txCbor: string) {
      const hash = blake2b(txBodyBytes(txCbor), { dkLen: 32 });
      return witnessSet(vkey, ed25519.sign(hash, secret));
    },
  };
}

/** Load the wallet from CARDANO_KEY_FILE (a JSON file with `ed25519_sk`) or CARDANO_SECRET_KEY (bech32 or hex). Null if neither is set. */
export function loadWalletFromEnv(env: NodeJS.ProcessEnv = process.env): CardanoWallet | null {
  const network = env.CARDANO_NETWORK === "mainnet" ? "mainnet" : "preprod";
  let raw = env.CARDANO_SECRET_KEY;
  if (!raw && env.CARDANO_KEY_FILE) raw = JSON.parse(fs.readFileSync(env.CARDANO_KEY_FILE, "utf8")).ed25519_sk;
  if (!raw) return null;
  const secret = raw.startsWith("ed25519_sk") ? Uint8Array.from(bech32.fromWords(bech32.decode(raw as `${string}1${string}`, 200).words)) : Uint8Array.from(Buffer.from(raw, "hex"));
  if (secret.length !== 32) throw new Error("The Cardano key must be 32 bytes");
  return walletFromSecret(secret, network);
}

export { toHex };
