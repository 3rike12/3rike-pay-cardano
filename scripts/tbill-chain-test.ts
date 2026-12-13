/** On preprod: send 5 tNGN to a test user's derived address, then send it on to another Cardano wallet. Usage: npx tsx scripts/tbill-chain-test.ts */
import os from "node:os";
import path from "node:path";
process.env.CARDANO_NETWORK = "preprod";
process.env.CARDANO_KEY_FILE = path.join(os.homedir(), ".3rike-cardano-preprod.key");
process.env.CARDANO_MASTER_FILE = path.join(os.homedir(), ".3rike-preprod-master.hex");
process.env.CARDANO_TBILL_UNIT = "c51875749448bf240f294f3054eb1a894c83ab79bf7db8f6acfb348d744e474e";
import { deliverBills, sendBillsTo } from "../src/services/tbillOnChain";
import { userAddress } from "../src/services/cardano/keys";
import fs from "node:fs";

const wait = async (what: string, ok: () => Promise<boolean>) => { for (let i = 0; i < 20; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 6000)); } throw new Error("timed out: " + what); };
const held = async (addr: string) => {
  const r: any = await (await fetch("https://preprod.koios.rest/api/v1/address_assets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ _addresses: [addr] }) })).json();
  return BigInt((r.find((a: any) => a.policy_id + a.asset_name === process.env.CARDANO_TBILL_UNIT)?.quantity) ?? 0);
};
async function main() {
  const user = "tbill-test-user";
  const addr = userAddress(fs.readFileSync(process.env.CARDANO_MASTER_FILE!, "utf8").trim(), user, "preprod");
  console.log("user address", addr);
  const d = await deliverBills(user, 5_000_000n);
  console.log("delivered, tx", d);
  await wait("delivery", async () => (await held(addr)) >= 5_000_000n);
  console.log("user holds", String(await held(addr)));
  const outside = "addr_test1vqnjzxptrslrpavskaz3k0amkmwamn40w7gd5eh20v9cghstuflmk";
  const c = await sendBillsTo(user, 5_000_000n, outside);
  console.log("sent to an outside wallet, tx", c);
  await wait("collection", async () => (await held(addr)) === 0n);
  console.log("user holds", String(await held(addr)), "done");
}
main().catch((e) => { console.error(e?.message); process.exit(1); });
