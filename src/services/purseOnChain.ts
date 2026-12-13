import fs from "node:fs";
import { prisma } from "@/db/prisma";
import { logger } from "@/utils/logger";
import { purseChain, owedUnits } from "@/services/cardano/purseChain";
import { registerHandler, runJob, setChainOps } from "@/services/chainOutbox";
import { userAddress } from "@/services/cardano/keys";

// ============================================
// The Cardano side of a purse. When a purse opens its money is locked at the purse script address; when a spend or loan
// is approved by enough members, the same amount moves on chain, signed with those members' keys. The operator wallet
// pays every fee. The test-naira ledger stays the record the bot reads; this mirrors it on chain. Off unless the
// environment is set up, and a chain failure is logged without undoing the bot's answer.
//
//   CARDANO_NETWORK        preprod | mainnet
//   CARDANO_KEY_FILE       JSON with `ed25519_sk` (the operator wallet), or CARDANO_SECRET_KEY
//   CARDANO_MASTER_SECRET  or CARDANO_MASTER_FILE: 32 bytes hex, member keys are derived from it
//   CARDANO_ASSET         usdm (default) | usdcx | ada: ada holds test ADA and works on preprod only; there is no USDM on preprod, so usdm on preprod also holds test ADA
//   CARDANO_NGN_PER_USD    naira to the dollar when sizing the on-chain amount (default 1500)
//   CARDANO_MAX_UNITS      cap on one purse lock, in the asset's smallest unit (mainnet safety)
//   CARDANO_LOAN_DAYS      loan term in days (30); collateral is principal / BILLS_LTV_PERCENT (50%: twice the principal)
// ============================================

const env = process.env;
export const network = () => (env.CARDANO_NETWORK === "mainnet" ? "mainnet" : "preprod");
const readSk = (): string | null => {
  if (env.CARDANO_SECRET_KEY) return env.CARDANO_SECRET_KEY;
  if (env.CARDANO_KEY_FILE && fs.existsSync(env.CARDANO_KEY_FILE)) return JSON.parse(fs.readFileSync(env.CARDANO_KEY_FILE, "utf8")).ed25519_sk;
  return null;
};
export const readMaster = (): string | null => env.CARDANO_MASTER_SECRET || (env.CARDANO_MASTER_FILE && fs.existsSync(env.CARDANO_MASTER_FILE) ? fs.readFileSync(env.CARDANO_MASTER_FILE, "utf8").trim() : null);

export const chainEnabled = () => !!(readSk() && readMaster());
export const explorerUrl = (tx: string) => `https://${network() === "mainnet" ? "" : "preprod."}cardanoscan.io/transaction/${tx}`;

/** Kobo of test naira -> the on-chain asset's smallest unit (6 decimals, one dollar = one unit of the asset). */
export function koboToUnits(kobo: bigint): bigint {
  const rate = BigInt(Math.max(1, Math.floor(Number(env.CARDANO_NGN_PER_USD || 1500))));
  return (kobo * 10_000n) / rate;
}

/** USDCx (policy + name) on each network. Purses hold nothing else. */
export const USDCX = {
  mainnet: "1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e345553444378",
  preprod: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf665553444378",
} as const;
/** USDM (Moneta), Cardano's fiat-backed dollar. Mainnet only: there is no USDM on preprod. Name is CIP-68 prefix 0014df10 + "USDM". */
export const USDM = { mainnet: "c48cbb3d5e57ed56e276bc45f99ab39abe94e6cd7ac39fb402da47ad0014df105553444d" } as const;
/** What a purse holds. USDM by default, USDCx if set. On the testnet (no USDM, no USDCx faucet) test ADA stands in. Mainnet ignores "ada". */
export const assetFor = (net: "preprod" | "mainnet", setting?: string) => {
  const s = (setting || "usdm").toLowerCase();
  if (net === "preprod") return s === "usdcx" ? USDCX.preprod : "lovelace";
  return s === "usdcx" ? USDCX.mainnet : USDM.mainnet;
};
export const asset = () => assetFor(network(), env.CARDANO_ASSET);
/** A purse UTxO also carries ~2 ADA (the ledger requires it); the operator pays it, and it stays with the purse. */
const withMinAda = (units: bigint): Record<string, bigint> => (asset() === "lovelace" ? { lovelace: units } : { [asset()]: units, lovelace: 2_000_000n });

let chain: ReturnType<typeof purseChain> | null = null;
export const get = () =>
  (chain ??= purseChain({
    network: network() === "mainnet" ? "Mainnet" : "Preprod",
    koiosUrl: env.KOIOS_URL || (network() === "mainnet" ? "https://api.koios.rest/api/v1" : "https://preprod.koios.rest/api/v1"),
    operatorSk: readSk()!,
    masterSecret: readMaster()!,
  }));

export const members = async (purseId: string) => {
  const p: any = await prisma.purse.findUnique({ where: { id: purseId }, include: { members: true } });
  return { purse: p, ids: (p?.members ?? []).map((m: any) => m.userId as string).sort() as string[] };
};

// ---- the steps. Each one throws on failure; chainOutbox retries it. ----

async function doLock(purseId: string): Promise<string> {
  const { purse, ids } = await members(purseId);
  if (purse.chainTx) return purse.chainTx;
  const units = koboToUnits(purse.poolKobo as bigint);
  const cap = env.CARDANO_MAX_UNITS ? BigInt(env.CARDANO_MAX_UNITS) : null;
  if (cap && units > cap) throw new Error(`purse is above the on-chain cap (${units} > ${cap})`);
  const c = await get();
  return c.lock(ids, purse.threshold, withMinAda(units));
}

async function doSpend(proposalId: string): Promise<string> {
  const prop: any = await prisma.purseProposal.findUnique({ where: { id: proposalId } });
  if (prop.chainTx) return prop.chainTx;
  const { purse, ids } = await members(prop.purseId);
  const votes: any[] = await prisma.purseVote.findMany({ where: { proposalId: prop.id, approve: true } });
  const master = readMaster()!;
  const c = await get();
  const to =
    prop.destination === "wallet" && prop.toAddress ? prop.toAddress
    : prop.destination === "member" && prop.toUserId ? userAddress(master, prop.toUserId, network())
    : c.operator; // fiat: to the operator wallet, which cashes out
  const units = koboToUnits(prop.amount as bigint);
  await (await import("@/services/purseYield")).ensureLiquid(prop.purseId, ids, purse.threshold, units, prop.id);
  return c.spend(ids, purse.threshold, votes.map((v) => v.userId), to, { [asset()]: units });
}

const loanDays = () => Number(env.CARDANO_LOAN_DAYS || 30);
// Same loan-to-value the bot lends against (BILLS_LTV_PERCENT), so chain collateral and the ledger cannot disagree.
const ltv = () => BigInt(Math.round(Number(env.BILLS_LTV_PERCENT || 50)));
const termsOf = (loan: any) => ({ borrowerId: loan.userId as string, unit: asset(), principal: loan.principalUnits as bigint, rateBps: loan.rateBps as number, startMs: loan.startMs as bigint, dueMs: loan.dueMs as bigint });

/** The chain terms for a new loan, filled in when it is created. */
export function loanTerms(principalKobo: bigint, now: Date) {
  const principalUnits = koboToUnits(principalKobo);
  return { principalUnits, startMs: BigInt(now.getTime()), dueMs: BigInt(now.getTime() + loanDays() * 86_400_000) };
}

/** Lend: principal to the borrower, collateral (principal / loan-to-value) locked at the loan script. */
async function doLoan(loanId: string): Promise<string> {
  const loan: any = await prisma.purseLoan.findUnique({ where: { id: loanId } });
  if (loan.chainTx) return loan.chainTx;
  if (!loan.principalUnits) throw new Error("loan has no chain terms");
  const { purse, ids } = await members(loan.purseId);
  const prop: any = await prisma.purseProposal.findFirst({ where: { purseId: loan.purseId, proposerId: loan.userId, kind: "loan", status: "executed" }, orderBy: { executedAt: "desc" } });
  const votes: any[] = prop ? await prisma.purseVote.findMany({ where: { proposalId: prop.id, approve: true } }) : [];
  const c = await get();
  const collateral = (loan.principalUnits * 100n) / ltv();
  await (await import("@/services/purseYield")).ensureLiquid(loan.purseId, ids, purse.threshold, loan.principalUnits + collateral, loan.id);
  return c.openLoan(ids, purse.threshold, votes.map((v) => v.userId), termsOf(loan), collateral);
}

/** Repay: the borrower pays principal plus interest to the purse and the collateral comes back. */
async function doRepay(loanId: string): Promise<string> {
  const loan: any = await prisma.purseLoan.findUnique({ where: { id: loanId } });
  if (loan.repayTx) return loan.repayTx;
  if (!loan.chainTx) throw new Error("the loan was never put on chain");
  const { purse, ids } = await members(loan.purseId);
  const c = await get();
  const t = termsOf(loan);
  // The borrower's address holds the principal they were lent; the interest is topped up from the operator wallet in the demo.
  const upper = BigInt(Date.now()) + 600_000n;
  const need = owedUnits(t.principal, t.rateBps, upper - t.startMs);
  const have = (await c.held(userAddress(readMaster()!, loan.userId, network())))[t.unit] ?? 0n;
  if (have < need) await c.topUp(userAddress(readMaster()!, loan.userId, network()), { [t.unit]: need - have });
  return c.repayLoan(ids, purse.threshold, t);
}

// What is written once the transaction is known (also when a crashed job is picked up again).
/** Overdue loan: the purse's members, by their threshold, take the collateral. */
async function doClaim(loanId: string): Promise<string> {
  const loan: any = await prisma.purseLoan.findUnique({ where: { id: loanId } });
  if (loan.claimTx) return loan.claimTx;
  if (!loan.chainTx) throw new Error("the loan was never put on chain");
  const { purse, ids } = await members(loan.purseId);
  const prop: any = await prisma.purseProposal.findFirst({ where: { purseId: loan.purseId, kind: "claim", toUserId: loan.userId, status: "executed" }, orderBy: { executedAt: "desc" } });
  const votes: any[] = prop ? await prisma.purseVote.findMany({ where: { proposalId: prop.id, approve: true } }) : [];
  return (await get()).claimLoan(ids, purse.threshold, votes.map((v) => v.userId), termsOf(loan));
}

registerHandler("lock", {
  run: doLock,
  finalize: async (id, tx) => {
    await prisma.purse.update({ where: { id }, data: { chainAddress: (await get()).address, chainTx: tx } });
    // Start earning on Liqwid (a no-op unless PURSE_YIELD_SOURCE=liqwid). Loaded late: purseYield builds on this file.
    void import("@/services/purseYield").then((m) => m.stakePurse(id)).catch((e) => logger.error("could not start yield", { purseId: id, error: e?.message }));
  },
});
registerHandler("spend", { run: doSpend, finalize: async (id, tx) => void (await prisma.purseProposal.update({ where: { id }, data: { chainTx: tx } })) });
registerHandler("loan", { run: doLoan, finalize: async (id, tx) => void (await prisma.purseLoan.update({ where: { id }, data: { chainTx: tx } })) });
registerHandler("repay", { run: doRepay, finalize: async (id, tx) => void (await prisma.purseLoan.update({ where: { id }, data: { repayTx: tx } })) });
registerHandler("claim", { run: doClaim, finalize: async (id, tx) => void (await prisma.purseLoan.update({ where: { id }, data: { claimTx: tx } })) });
setChainOps(async () => get());

/** Lock a freshly opened purse's money on chain. Returns the tx hash, or null if chain is off or the job is still retrying. */
export const lockPurse = (purseId: string) => (chainEnabled() ? runJob("lock", purseId) : Promise.resolve(null));
/** Move an approved spend on chain, signed by the members who approved it. */
export const spendProposal = (prop: any) => (chainEnabled() && prop.kind === "spend" ? runJob("spend", prop.id) : Promise.resolve(null));
export const lendOnChain = (loanId: string) => (chainEnabled() ? runJob("loan", loanId) : Promise.resolve(null));
export const repayOnChain = (loanId: string) => (chainEnabled() ? runJob("repay", loanId) : Promise.resolve(null));
export const claimOnChain = (loanId: string) => (chainEnabled() ? runJob("claim", loanId) : Promise.resolve(null));
