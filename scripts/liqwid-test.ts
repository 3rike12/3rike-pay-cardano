// Liqwid on the preview testnet with the bot's preprod wallet.
//   npx ts-node -r tsconfig-paths/register --transpile-only scripts/liqwid-test.ts markets
//   npx ts-node -r tsconfig-paths/register --transpile-only scripts/liqwid-test.ts supply Ada 10        (10 ADA)
//   npx ts-node -r tsconfig-paths/register --transpile-only scripts/liqwid-test.ts withdraw Ada 10
// Reads the key from CARDANO_KEY_FILE (default ~/.3rike-cardano-preprod.key). Never prints it.
import os from "os";
import { loadWalletFromEnv } from "../src/services/cardano/wallet";
import { listMarkets, supply, withdraw, walletUtxos, getMarket } from "../src/services/liqwid";

const NET = process.env.CARDANO_NETWORK === "mainnet" ? "mainnet" : "preview";
(async () => {
  const [cmd, market, amount] = process.argv.slice(2);
  if (NET === "mainnet" && cmd !== "markets" && !process.argv.includes("--yes")) throw new Error("mainnet moves real money: add --yes, and keep the amount small");
  if (cmd === "markets") {
    for (const m of await listMarkets({ network: NET })) console.log(m.id.padEnd(14), `${m.supplyApyPercent.toFixed(2)}% supply`, m.delisting ? "(delisting)" : "");
    return;
  }
  const wallet = loadWalletFromEnv({ CARDANO_KEY_FILE: process.env.CARDANO_KEY_FILE || `${os.homedir()}/.3rike-cardano-preprod.key`, CARDANO_NETWORK: "preprod" } as any);
  if (!wallet) throw new Error("no wallet");
  const m = await getMarket(market, { network: NET });
  if (!m) throw new Error(`no market ${market}`);
  const units = BigInt(Math.round(Number(amount) * 10 ** m.decimals));
  const utxos = await walletUtxos(wallet.address, { network: NET }, wallet.addressBytes);
  console.log(`${cmd} ${amount} ${m.name} (${m.supplyApyPercent.toFixed(2)}% supply) from ${wallet.address}, ${utxos.length} utxos`);
  const r = await (cmd === "supply" ? supply : withdraw)({ marketId: m.id, amount: units, wallet, utxos, network: NET });
  console.log("submitted:", r);
})().catch((e) => { console.error("failed:", e.message); process.exit(1); });
