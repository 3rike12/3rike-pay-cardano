/**
 * Runs the loan validator on preprod with test ADA: a repayment (and an underpayment that must fail), then a claim by the
 * purse after the due time (and a claim before it that must fail). Usage: npx tsx scripts/loan-chain-test.ts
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

const KOIOS = "https://preprod.koios.rest/api/v1";
async function main() {
  const L: any = await import("@lucid-evolution/lucid");
  const { Lucid, Koios, Data, Constr } = L;
  const home = os.homedir();
  const bp = JSON.parse(fs.readFileSync(path.join(__dirname, "../cardano/plutus.json"), "utf8"));
  const script = { type: "PlutusV3", script: bp.validators.find((v: any) => v.title === "loan.loan.spend").compiledCode };
  const lucid = await Lucid(new Koios(KOIOS), "Preprod");
  const op = JSON.parse(fs.readFileSync(path.join(home, ".3rike-cardano-preprod.key"), "utf8"));
  lucid.selectWallet.fromPrivateKey(op.ed25519_sk);
  const operator: string = await lucid.wallet().address();
  const keys: string[] = JSON.parse(fs.readFileSync(path.join(home, ".3rike-preprod-members.json"), "utf8"));
  const hashOf = async (sk: string) => {
    const l = await Lucid(new Koios(KOIOS), "Preprod");
    l.selectWallet.fromPrivateKey(sk);
    const a = await l.wallet().address();
    return { a, h: L.getAddressDetails(a).paymentCredential.hash as string };
  };
  const m = await Promise.all(keys.map(hashOf));
  const lenderHash = m[2].h; // a separate address, so the operator's change is not counted as the lender being paid
  const lender = new Constr(0, [new Constr(0, [lenderHash]), new Constr(1, [])]);
  const purse = new Constr(0, [m.map((x) => x.h), 2n]);
  const loanAddr: string = L.validatorToAddress("Preprod", script);
  const now = BigInt(Date.now());
  const principal = 2_000_000n;
  const mk = (due: bigint) => Data.to(new Constr(0, [m[0].h, lender, purse, "", "", principal, 1200n, now - 3_600_000n, due]));
  const fixed = async (fn: () => Promise<string>) => { try { await fn(); return false; } catch { return true; } };

  const lockLoan = async (datum: string) => {
    const tx = await lucid.newTx().pay.ToContract(loanAddr, { kind: "inline", value: datum }, { lovelace: 5_000_000n }).complete();
    const h = await (await tx.sign.withWallet().complete()).submit();
    await lucid.awaitTx(h, 3000);
    return h;
  };
  const find = async (datum: string) => (await lucid.utxosAt(loanAddr)).filter((u: any) => u.datum === datum);

  const claimOnly = process.argv.includes("--claim-only");
  // 1. Repay
  if (!claimOnly) {
  const dRepay = mk(now + 86_400_000n * 30n);
  console.log("locked collateral for repay test", await lockLoan(dRepay));
  const repay = async (pay: bigint) => {
    const us = await find(dRepay);
    const tx = await lucid.newTx().collectFrom(us, Data.to(new Constr(0, []))).attach.SpendingValidator(script)
      .pay.ToAddress(m[2].a, { lovelace: pay }).pay.ToAddress(m[0].a, { lovelace: 5_000_000n })
      .addSignerKey(m[0].h).validTo(Number(now) + 600_000).complete();
    return (await tx.sign.withWallet().sign.withPrivateKey(keys[0]).complete()).submit();
  };
  console.log(await fixed(() => repay(principal)) ? "ok: paying only the principal is rejected" : "FAIL: underpayment accepted");
  const h1 = await repay(principal + 100_000n);
  console.log("repaid with interest, collateral back to borrower, tx", h1);

  }
  // 2. Claim
  const dClaim = mk(now - 60_000n);
  console.log("locked collateral for claim test", await lockLoan(dClaim));
  const claim = async (signers: string[], from: number) => {
    const us = await find(dClaim);
    let tx = lucid.newTx().collectFrom(us, Data.to(new Constr(1, []))).attach.SpendingValidator(script).pay.ToAddress(operator, { lovelace: 5_000_000n }).validFrom(from);
    for (const s of signers) tx = tx.addSignerKey(m[keys.indexOf(s)].h);
    let sb = (await tx.complete()).sign.withWallet();
    for (const s of signers) sb = sb.sign.withPrivateKey(s);
    return (await sb.complete()).submit();
  };
  console.log(await fixed(() => claim([keys[0]], Number(now))) ? "ok: claim with one approval is rejected" : "FAIL: one approval claimed");
  console.log(await fixed(() => claim([keys[0], keys[1]], Number(now) - 3_600_000)) ? "ok: claim before the due time is rejected" : "FAIL: early claim accepted");
  const h2 = await claim([keys[0], keys[1]], Number(now));
  console.log("purse claimed the collateral after the due time, tx", h2);
}
main().catch((e) => { console.error(String(e?.message || e).slice(0, 600)); process.exit(1); });
