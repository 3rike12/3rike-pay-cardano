/** Drives the purse loan service on preprod with test ADA: lend from a purse, then repay with interest. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { purseChain } from "../src/services/cardano/purseChain";
import { userAddress } from "../src/services/cardano/keys";

async function main() {
  const home = os.homedir();
  const master = fs.readFileSync(path.join(home, ".3rike-preprod-master.hex"), "utf8").trim();
  const op = JSON.parse(fs.readFileSync(path.join(home, ".3rike-cardano-preprod.key"), "utf8"));
  const c = await purseChain({ network: "Preprod", koiosUrl: "https://preprod.koios.rest/api/v1", operatorSk: op.ed25519_sk, masterSecret: master });
  const ids = ["2348000000001", "2348000000002", "2348000000003"];
  if (((await c.balance(ids, 2)).lovelace ?? 0n) < 5_000_000n) {
    const l = await c.lock(ids, 2, { lovelace: 8_000_000n });
    console.log("topped the purse up with 8 ADA, tx", l);
    await c.awaitTx(l);
  }
  console.log("purse holds", await c.balance(ids, 2));
  const now = Date.now();
  const t = { borrowerId: ids[1], unit: "lovelace", principal: 1_000_000n, rateBps: 1200, startMs: BigInt(now), dueMs: BigInt(now + 30 * 86_400_000) };
  fs.writeFileSync(path.join(home, ".3rike-last-loan.json"), JSON.stringify({ ...t, principal: String(t.principal), startMs: String(t.startMs), dueMs: String(t.dueMs) }), { mode: 0o600 });
  const h1 = await c.openLoan(ids, 2, [ids[0], ids[2]], t, 2_000_000n);
  console.log("lent 1 ADA, collateral 2 ADA locked at the loan script, tx", h1);
  await c.awaitTx(h1);
  console.log("borrower holds", await c.held(userAddress(master, ids[1], "preprod")));
  const need = 1_000_000n + 200_000n;
  const h2 = await c.topUp(userAddress(master, ids[1], "preprod"), { lovelace: need });
  console.log("topped up the borrower for interest, tx", h2);
  await c.awaitTx(h2);
  const h3 = await c.repayLoan(ids, 2, t);
  console.log("repaid: principal plus interest to the purse, collateral released, tx", h3);
  await c.awaitTx(h3);
  console.log("purse holds", await c.balance(ids, 2));
}
main().catch((e) => { console.error(String(e?.message || e).slice(0, 700)); process.exit(1); });
