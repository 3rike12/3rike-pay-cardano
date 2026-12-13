/**
 * Runs the purse validator end to end on Cardano preprod: lock test ADA at the purse address, show that one member's
 * signature cannot spend it, then spend it with two of three members. Members' keys are written to
 * ~/.3rike-preprod-members.json (mode 600) so funds are never stranded. Usage: npx tsx scripts/purse-chain-test.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KOIOS = "https://preprod.koios.rest/api/v1";
const MEMBERS = path.join(os.homedir(), ".3rike-preprod-members.json");

// Koios returns an empty datum as {bytes:null,value:null}; Lucid's schema wants null.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
  const res = await realFetch(...a);
  const text = await res.text();
  const fixed = text
    .replace(/"inline_datum":\s*\{\s*"bytes":\s*null,\s*"value":\s*null\s*\}/g, '"inline_datum":null')
    .replace(/"asset_list":\s*"\[\]"/g, '"asset_list":[]')
    .replace(/"reference_script":\s*\{\s*"hash":\s*null[^}]*\}/g, '"reference_script":null');
  return new Response(fixed, { status: res.status, statusText: res.statusText, headers: res.headers });
}) as typeof fetch;

async function main() {
  const L: any = await import("@lucid-evolution/lucid");
  const { Lucid, Koios, Data, Constr, generatePrivateKey, getAddressDetails, validatorToAddress, scriptFromNative } = L;
  const blueprint = JSON.parse(fs.readFileSync(path.join(__dirname, "../cardano/plutus.json"), "utf8"));
  const code = blueprint.validators.find((v: any) => v.title.startsWith("purse.purse.spend")).compiledCode;
  const script = { type: "PlutusV3", script: code };

  const lucid = await Lucid(new Koios(KOIOS), "Preprod");
  const wallet = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".3rike-cardano-preprod.key"), "utf8"));
  lucid.selectWallet.fromPrivateKey(wallet.ed25519_sk);
  const home = await lucid.wallet().address();

  let keys: string[];
  if (fs.existsSync(MEMBERS)) keys = JSON.parse(fs.readFileSync(MEMBERS, "utf8"));
  else {
    keys = [generatePrivateKey(), generatePrivateKey(), generatePrivateKey()];
    fs.writeFileSync(MEMBERS, JSON.stringify(keys), { mode: 0o600 });
  }
  const owners: string[] = [];
  for (const k of keys) {
    const l = await Lucid(new Koios(KOIOS), "Preprod");
    l.selectWallet.fromPrivateKey(k);
    owners.push(getAddressDetails(await l.wallet().address()).paymentCredential!.hash);
  }
  const datum = Data.to(new Constr(0, [owners, 2n]));
  const addr = validatorToAddress("Preprod", script);
  console.log("purse address", addr);

  let utxos = await lucid.utxosAt(addr);
  if (!utxos.length) {
    const tx = await lucid.newTx().pay.ToContract(addr, { kind: "inline", value: datum }, { lovelace: 10_000_000n }).complete();
    const hash = await (await tx.sign.withWallet().complete()).submit();
    console.log("locked 10 ADA, tx", hash);
    await lucid.awaitTx(hash, 3000);
    utxos = await lucid.utxosAt(addr);
  }
  console.log("utxos at purse:", utxos.length);

  const spend = async (signers: string[]) => {
    let tx = lucid.newTx().collectFrom(utxos, Data.void()).attach.SpendingValidator(script).pay.ToAddress(home, { lovelace: 9_000_000n });
    for (const k of signers) {
      const l = await Lucid(new Koios(KOIOS), "Preprod");
      l.selectWallet.fromPrivateKey(k);
      tx = tx.addSignerKey(getAddressDetails(await l.wallet().address()).paymentCredential!.hash);
    }
    const built = await tx.complete();
    let s = built.sign.withWallet();
    for (const k of signers) s = s.sign.withPrivateKey(k);
    return (await s.complete()).submit();
  };

  try {
    await spend([keys[0]]);
    console.log("FAIL: one signature spent a 2-of-3 purse");
    process.exit(1);
  } catch (e: any) {
    console.log("ok: one signature is rejected:", String(e?.message || e).slice(0, 160));
  }
  const hash = await spend([keys[0], keys[2]]);
  console.log("two of three spent it, tx", hash);
  await lucid.awaitTx(hash, 3000);
  console.log("done");
}
main().catch((e) => { console.error(e); process.exit(1); });
