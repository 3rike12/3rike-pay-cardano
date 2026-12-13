/**
 * Mainnet dry run with a small amount of REAL ADA: lock it in a 2-of-3 purse, then spend part of it with two approvals.
 * Run it on the server that holds the keys. Nothing is sent unless you pass --yes.
 *
 *   CARDANO_NETWORK=mainnet CARDANO_KEY_FILE=/path/key.json CARDANO_MASTER_FILE=/path/master.hex \
 *     npx tsx scripts/mainnet-dryrun.ts            (shows addresses and balance only)
 *     npx tsx scripts/mainnet-dryrun.ts --yes      (locks 3 ADA, spends 1 ADA; at most 10 ADA is ever allowed)
 */
import fs from "node:fs";
import { purseChain } from "../src/services/cardano/purseChain";

async function main() {
  if (process.env.CARDANO_NETWORK !== "mainnet") throw new Error("set CARDANO_NETWORK=mainnet");
  const sk = JSON.parse(fs.readFileSync(process.env.CARDANO_KEY_FILE!, "utf8")).ed25519_sk;
  const master = fs.readFileSync(process.env.CARDANO_MASTER_FILE!, "utf8").trim();
  const c = await purseChain({ network: "Mainnet", koiosUrl: "https://api.koios.rest/api/v1", operatorSk: sk, masterSecret: master });
  const ids = ["dryrun-1", "dryrun-2", "dryrun-3"];
  console.log("operator wallet:", c.operator);
  console.log("purse script address:", c.address);
  const held = await c.balance(ids, 2);
  console.log("dry-run purse holds:", held.lovelace ?? 0n, "lovelace");
  if (!process.argv.includes("--yes")) return console.log("Nothing sent. Add --yes to lock 3 ADA and spend 1 ADA.");
  if (!held.lovelace) {
    const h = await c.lock(ids, 2, { lovelace: 3_000_000n });
    console.log("locked 3 ADA: https://cardanoscan.io/transaction/" + h);
    await c.awaitTx(h);
  }
  const h = await c.spend(ids, 2, [ids[0], ids[2]], c.operator, { lovelace: 1_000_000n });
  console.log("spent 1 ADA with two approvals: https://cardanoscan.io/transaction/" + h);
  await c.awaitTx(h);
  console.log("left in the purse:", (await c.balance(ids, 2)).lovelace, "lovelace");
}
main().catch((e) => { console.error(String(e?.message || e).slice(0, 600)); process.exit(1); });
