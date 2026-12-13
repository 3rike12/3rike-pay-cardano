/** Drives src/services/cardano/purseChain.ts on preprod: lock 12 ADA for three users, spend 5 with two approvals, 1 approval fails. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { purseChain } from "../src/services/cardano/purseChain";

async function main() {
  const home = os.homedir();
  const mfile = path.join(home, ".3rike-preprod-master.hex");
  if (!fs.existsSync(mfile)) fs.writeFileSync(mfile, randomBytes(32).toString("hex"), { mode: 0o600 });
  const op = JSON.parse(fs.readFileSync(path.join(home, ".3rike-cardano-preprod.key"), "utf8"));
  const c = await purseChain({ network: "Preprod", koiosUrl: "https://preprod.koios.rest/api/v1", operatorSk: op.ed25519_sk, masterSecret: fs.readFileSync(mfile, "utf8").trim() });
  const ids = ["2348000000001", "2348000000002", "2348000000003"];
  console.log("purse address", c.address);
  if (!(await c.utxos(ids, 2)).length) {
    const h = await c.lock(ids, 2, { lovelace: 12_000_000n });
    console.log("locked, tx", h);
    await c.awaitTx(h);
  }
  console.log("on chain:", (await c.utxos(ids, 2)).map((u: any) => String(u.assets.lovelace)));
  try {
    await c.spend(ids, 2, [ids[0]], c.operator, { lovelace: 3_000_000n });
    console.log("FAIL: one approval spent");
    process.exit(1);
  } catch (e: any) {
    console.log("ok: one approval rejected");
  }
  const h = await c.spend(ids, 2, [ids[0], ids[2]], c.operator, { lovelace: 2_000_000n });
  console.log("spent 2 ADA with two approvals, tx", h);
  await c.awaitTx(h);
  console.log("left in purse:", (await c.utxos(ids, 2)).map((u: any) => String(u.assets.lovelace)));
}
main().catch((e) => { console.error(String(e?.message || e).slice(0, 800)); process.exit(1); });
