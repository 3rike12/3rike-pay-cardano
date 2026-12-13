/**
 * Mints the test NGN T-bill token on Cardano preprod: a native asset whose policy only the operator key can mint under.
 * Test money only. Prints the policy id and unit. Usage: npx tsx scripts/mint-tbill.ts [amountBills=1000000]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const realFetch = globalThis.fetch;
globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
  const res = await realFetch(...a);
  const t = (await res.text())
    .replace(/"inline_datum":\s*\{\s*"bytes":\s*null,\s*"value":\s*null\s*\}/g, '"inline_datum":null')
    .replace(/"asset_list":\s*"\[\]"/g, '"asset_list":[]')
    .replace(/"reference_script":\s*\{\s*"hash":\s*null[^}]*\}/g, '"reference_script":null');
  return new Response(t, { status: res.status, headers: res.headers });
}) as typeof fetch;

async function main() {
  const L: any = await import("@lucid-evolution/lucid");
  const bills = BigInt(process.argv[2] || "1000000");
  const lucid = await L.Lucid(new L.Koios("https://preprod.koios.rest/api/v1"), "Preprod");
  const key = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".3rike-cardano-preprod.key"), "utf8"));
  lucid.selectWallet.fromPrivateKey(key.ed25519_sk);
  const addr = await lucid.wallet().address();
  const keyHash = L.getAddressDetails(addr).paymentCredential.hash;
  const policy = L.scriptFromNative({ type: "sig", keyHash });
  const policyId = L.mintingPolicyToId(policy);
  const unit = policyId + Buffer.from("tNGNBILL").toString("hex");
  const tx = await lucid.newTx().mintAssets({ [unit]: bills * 1_000_000n }).attach.MintingPolicy(policy).complete();
  const hash = await (await tx.sign.withWallet().complete()).submit();
  console.log(JSON.stringify({ policyId, unit, name: "tNGNBILL", decimals: 6, minted: String(bills), tx: hash }));
  await lucid.awaitTx(hash, 3000);
  console.log("confirmed");
}
main().catch((e) => { console.error(String(e?.message || e).slice(0, 600)); process.exit(1); });
