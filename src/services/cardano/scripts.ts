import { bech32 } from "@scure/base";

// The addresses of our Aiken validators. One purse script serves every purse (each purse's members live in its datum),
// and one loan script serves every loan. The hashes are copied from cardano/plutus.json (the Docker build only has src/);
// tests/cardanoScripts.test.ts fails if they ever stop matching the compiled blueprint.

type Network = "preprod" | "mainnet";

export const SCRIPT_HASHES = {
  "purse.purse.spend": "8bcc673d7331df0f03e9b457394d8cbb291d59ace33fca0f09f7b566",
  "loan.loan.spend": "60c0aea982ffea05355352254f47672fdc21e8f31c8110cc07e86a81",
} as const;

const scriptHash = (title: keyof typeof SCRIPT_HASHES) => SCRIPT_HASHES[title];

/** An enterprise script address: header 0x70 (testnet) / 0x71 (mainnet) + the 28-byte script hash. */
export function scriptAddress(title: "purse.purse.spend" | "loan.loan.spend", network: Network): string {
  const bytes = Uint8Array.from([network === "mainnet" ? 0x71 : 0x70, ...Buffer.from(scriptHash(title), "hex")]);
  return bech32.encode(network === "mainnet" ? "addr" : "addr_test", bech32.toWords(bytes), 200);
}

export const purseAddress = (network: Network) => scriptAddress("purse.purse.spend", network);
export const loanAddress = (network: Network) => scriptAddress("loan.loan.spend", network);
