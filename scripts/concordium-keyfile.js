#!/usr/bin/env node
// Builds the Concordium account key file the verifier reads, from a bare private (sign) key and the account address.
//
//   read -rsp "Private key (64 hex): " CCD_SIGN_KEY; echo
//   read -rp  "Account address: "      CCD_ADDRESS
//   export CCD_SIGN_KEY CCD_ADDRESS
//   node scripts/concordium-keyfile.js /home/ubuntu/concordium/private.export
//
// The key is read from the environment (so it is not in your shell history or in `ps`) and is never printed.
// The public key is worked out from the private key. The file is the "genesis account" shape of the Concordium
// Rust SDK: accountKeys { keys { 0 { keys { 0 { signKey, verifyKey } }, threshold 1 } }, threshold 1 } + address.
const crypto = require("node:crypto");
const fs = require("node:fs");

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function publicKeyHex(signKeyHex) {
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(signKeyHex, "hex")]), format: "der", type: "pkcs8" });
  return crypto.createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
}

function buildKeyFile(signKeyRaw, addressRaw) {
  const signKey = String(signKeyRaw || "").trim().replace(/^0x/i, "").toLowerCase();
  const address = String(addressRaw || "").trim();
  if (!/^[0-9a-f]{64}$/.test(signKey)) throw new Error("The private key must be 64 hexadecimal characters.");
  if (!/^[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(address)) throw new Error("The account address should be the base58 address from your wallet (about 50 characters).");
  const verifyKey = publicKeyHex(signKey);
  return { accountKeys: { keys: { 0: { keys: { 0: { signKey, verifyKey } }, threshold: 1 } }, threshold: 1 }, address };
}

module.exports = { buildKeyFile, publicKeyHex };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) {
    console.error("Usage: CCD_SIGN_KEY=... CCD_ADDRESS=... node scripts/concordium-keyfile.js <output file>");
    process.exit(2);
  }
  try {
    const file = buildKeyFile(process.env.CCD_SIGN_KEY, process.env.CCD_ADDRESS);
    fs.writeFileSync(out, JSON.stringify(file, null, 2) + "\n", { mode: 0o644 });
    console.log(`Wrote ${out}`);
    console.log(`Public key (safe to share): ${file.accountKeys.keys[0].keys[0].verifyKey}`);
    console.log(`Address: ${file.address}`);
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
}
