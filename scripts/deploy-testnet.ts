/**
 * Publishes the purse and loan validators on Cardano preprod as reference scripts and prints a deployment record.
 * A Cardano script needs no deploy step to be usable; this makes them visible on chain at a known place and lets
 * later transactions point at them instead of carrying the code. Safe to repeat: it skips scripts already published.
 *   npx tsx scripts/deploy-testnet.ts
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
  return new Response(t, { status: res.status, statusText: res.statusText, headers: res.headers });
}) as typeof fetch;

async function main() {
  const L: any = await import("@lucid-evolution/lucid");
  const bp = JSON.parse(fs.readFileSync(path.join(__dirname, "../cardano/plutus.json"), "utf8"));
  const lucid = await L.Lucid(new L.Koios("https://preprod.koios.rest/api/v1"), "Preprod");
  const op = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".3rike-cardano-preprod.key"), "utf8"));
  lucid.selectWallet.fromPrivateKey(op.ed25519_sk);
  const operator: string = await lucid.wallet().address();
  console.log("operator", operator);
  const out: any = { network: "preprod", operator, scripts: {} };
  for (const title of ["purse.purse.spend", "loan.loan.spend"]) {
    const v = bp.validators.find((x: any) => x.title === title);
    const script = { type: "PlutusV3", script: v.compiledCode };
    const hash = L.validatorToScriptHash(script);
    const address = L.validatorToAddress("Preprod", script);
    const existing = (await lucid.utxosAt(operator)).find((u: any) => u.scriptRef && L.validatorToScriptHash(u.scriptRef) === hash);
    let ref = existing ? `${existing.txHash}#${existing.outputIndex}` : null;
    if (!ref) {
      const tx = await lucid.newTx().pay.ToAddressWithData(operator, undefined, { lovelace: 2_000_000n }, script).complete();
      const h = await (await tx.sign.withWallet().complete()).submit();
      console.log(title, "published, tx", h);
      for (let i = 0; i < 60; i++) {
        const r = await fetch("https://preprod.koios.rest/api/v1/tx_status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ _tx_hashes: [h] }) });
        if (Number(((await r.json()) as any[])[0]?.num_confirmations ?? 0) > 0) break;
        await new Promise((res) => setTimeout(res, 4000));
      }
      ref = `${h}#0`;
    }
    out.scripts[title] = { hash, address, bytes: v.compiledCode.length / 2, referenceScript: ref };
  }
  fs.writeFileSync(path.join(__dirname, "../cardano/deployment.preprod.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(String(e?.message || e).slice(0, 600)); process.exit(1); });
