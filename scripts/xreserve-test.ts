// Testnet check of the xReserve on-ramp: Ethereum Sepolia USDC -> USDCx on Cardano preprod.
//   npx ts-node -r tsconfig-paths/register --transpile-only scripts/xreserve-test.ts <addr_test1...> <usdc> [--send]
// Without --send it only checks balances and prints what it would do. The key is read from a file, never printed.
import fs from "fs";
import os from "os";
import { createPublicClient, createWalletClient, http, parseAbi, formatUnits, parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { buildDeposit, USDCX_ASSET, XRESERVE } from "../src/services/xreserve";

const [addr, amount, flag] = process.argv.slice(2);
if (!addr || !amount) throw new Error("usage: xreserve-test.ts <addr_test1...> <usdc> [--send]");
const keyFile = process.env.TESTNET_KEY_FILE || `${os.homedir()}/.3rike-testnet-deployer.key`;
const account = privateKeyToAccount(fs.readFileSync(keyFile, "utf8").trim() as Hex);
const rpc = process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com";
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpc) });
const units = parseUnits(amount, 6);

async function usdcxBalance(a: string): Promise<bigint> {
  const r = await fetch("https://preprod.koios.rest/api/v1/address_assets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ _addresses: [a] }),
  });
  const rows: any[] = await r.json();
  const unit = USDCX_ASSET.preprod;
  for (const row of rows) for (const as of row.asset_list ?? []) if (as.policy_id + as.asset_name === unit) return BigInt(as.quantity);
  return 0n;
}

(async () => {
  const usdc = await pub.readContract({ address: XRESERVE.testnet.usdc as Hex, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [account.address] });
  const eth = await pub.getBalance({ address: account.address });
  console.log(`wallet ${account.address}: ${formatUnits(eth, 18)} ETH, ${formatUnits(usdc, 6)} USDC`);
  const before = await usdcxBalance(addr);
  console.log(`USDCx at ${addr}: ${formatUnits(before, 6)}`);
  const calls = buildDeposit({ network: "testnet", usdcUnits: units, cardanoAddress: addr });
  if (flag !== "--send") return console.log(`dry run: would deposit ${amount} USDC. Add --send to do it.`);
  if (usdc < units) throw new Error("Not enough test USDC in the wallet yet");
  const h1 = await wallet.sendTransaction({ to: calls.approve.to, data: calls.approve.data });
  await pub.waitForTransactionReceipt({ hash: h1 });
  console.log("approved:", h1);
  const h2 = await wallet.sendTransaction({ to: calls.deposit.to, data: calls.deposit.data });
  const rc = await pub.waitForTransactionReceipt({ hash: h2 });
  console.log("deposit:", h2, rc.status);
  console.log("waiting for USDCx on Cardano preprod (can take several minutes)...");
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 20_000));
    const now = await usdcxBalance(addr);
    if (now > before) return console.log(`arrived: +${formatUnits(now - before, 6)} USDCx`);
  }
  console.log("not arrived yet; check the address again later");
})();
