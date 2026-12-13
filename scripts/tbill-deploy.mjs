// Deploy the TESTNET mock naira bill and mock cNGN to Base Sepolia.
//   node scripts/tbill-deploy.mjs --key-file /path/to/key --treasury 0x... [--rate-bps 1800] [--reserve 1000000]
// The key file holds one funded Base Sepolia private key (0x...), read and never printed. The deployer owns the mock cNGN.
// With --treasury it also mints cNGN to the treasury wallet (what it buys bills with) and to the bill contract (what it
// pays interest from on redemption). --reserve is whole naira for each (default 1,000,000).
import fs from "node:fs";
import { createRequire } from "node:module";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const require = createRequire(import.meta.url);
const solc = require("solc");
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const keyFile = arg("key-file");
if (!keyFile) { console.error("Usage: node scripts/tbill-deploy.mjs --key-file <file> [--treasury 0x...] [--rate-bps 1800] [--reserve 1000000] [--rpc <url>]"); process.exit(1); }
const rate = BigInt(arg("rate-bps", "1800")); // about 18% a year, like a Nigerian bill
const reserve = BigInt(arg("reserve", "1000000")) * 1_000_000n;
const treasury = arg("treasury");
const rpc = arg("rpc", "https://sepolia.base.org");

const source = fs.readFileSync(new URL("../contracts/MockTBill.sol", import.meta.url), "utf8");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity", sources: { "MockTBill.sol": { content: source } },
  settings: { optimizer: { enabled: true, runs: 200 }, outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
})));
const errs = (out.errors ?? []).filter((e) => e.severity === "error");
if (errs.length) { console.error(errs.map((e) => e.formattedMessage).join("\n")); process.exit(1); }
const compiled = (name) => out.contracts["MockTBill.sol"][name];

const account = privateKeyToAccount(fs.readFileSync(keyFile, "utf8").trim());
const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const wallet = createWalletClient({ account, chain: baseSepolia, transport: http(rpc) });
async function deploy(name, args) {
  const c = compiled(name);
  const hash = await wallet.deployContract({ abi: c.abi, bytecode: `0x${c.evm.bytecode.object}`, args });
  return (await pub.waitForTransactionReceipt({ hash })).contractAddress;
}
const cngn = await deploy("MockCNGN", []);
const bill = await deploy("MockTBill", [cngn, rate, "Mock Nigerian Treasury Bill", "tNGNBILL"]);
const mintAbi = parseAbi(["function mint(address to, uint256 v)"]);
const mint = async (to) => pub.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: cngn, abi: mintAbi, functionName: "mint", args: [to, reserve] }) });
await mint(bill);
if (treasury) await mint(treasury);
console.log(`Mock cNGN:  ${cngn}`);
console.log(`Naira bill: ${bill} (${rate} bps a year, paid in cNGN)`);
console.log(`Minted ${reserve / 1_000_000n} cNGN to the bill (redemption reserve)${treasury ? ` and to the treasury ${treasury}` : ""}.`);
console.log(`Set BILLS_CNGN_CONTRACT=${cngn} and BILLS_CONTRACT=${bill}.`);
