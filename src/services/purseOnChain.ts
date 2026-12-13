import fs from "node:fs";
import { prisma } from "@/db/prisma";
import { logger } from "@/utils/logger";
import { purseChain } from "@/services/cardano/purseChain";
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
//   (the asset is always USDCx; there is no setting for it)
//   CARDANO_NGN_PER_USD    naira to the dollar when sizing the on-chain amount (default 1500)
//   CARDANO_MAX_UNITS      cap on one purse lock, in the asset's smallest unit (mainnet safety)
// ============================================

const env = process.env;
const network = () => (env.CARDANO_NETWORK === "mainnet" ? "mainnet" : "preprod");
const readSk = (): string | null => {
  if (env.CARDANO_SECRET_KEY) return env.CARDANO_SECRET_KEY;
  if (env.CARDANO_KEY_FILE && fs.existsSync(env.CARDANO_KEY_FILE)) return JSON.parse(fs.readFileSync(env.CARDANO_KEY_FILE, "utf8")).ed25519_sk;
  return null;
};
const readMaster = (): string | null => env.CARDANO_MASTER_SECRET || (env.CARDANO_MASTER_FILE && fs.existsSync(env.CARDANO_MASTER_FILE) ? fs.readFileSync(env.CARDANO_MASTER_FILE, "utf8").trim() : null);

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
const asset = () => USDCX[network()];
/** A purse UTxO also carries ~2 ADA (the ledger requires it); the operator pays it, and it stays with the purse. */
const withMinAda = (units: bigint) => ({ [asset()]: units, lovelace: 2_000_000n });

let chain: ReturnType<typeof purseChain> | null = null;
const get = () =>
  (chain ??= purseChain({
    network: network() === "mainnet" ? "Mainnet" : "Preprod",
    koiosUrl: env.KOIOS_URL || (network() === "mainnet" ? "https://api.koios.rest/api/v1" : "https://preprod.koios.rest/api/v1"),
    operatorSk: readSk()!,
    masterSecret: readMaster()!,
  }));

const members = async (purseId: string) => {
  const p: any = await prisma.purse.findUnique({ where: { id: purseId }, include: { members: true } });
  return { purse: p, ids: (p?.members ?? []).map((m: any) => m.userId as string).sort() as string[] };
};

/** Lock a freshly opened purse's money on chain. Returns the tx hash, or null if chain is off or failed. */
export async function lockPurse(purseId: string): Promise<string | null> {
  if (!chainEnabled()) return null;
  try {
    const { purse, ids } = await members(purseId);
    const units = koboToUnits(ids.length ? (purse.poolKobo as bigint) : 0n);
    const cap = env.CARDANO_MAX_UNITS ? BigInt(env.CARDANO_MAX_UNITS) : null;
    if (cap && units > cap) throw new Error(`purse is above the on-chain cap (${units} > ${cap})`);
    const c = await get();
    const tx = await c.lock(ids, purse.threshold, withMinAda(units));
    await prisma.purse.update({ where: { id: purseId }, data: { chainAddress: c.address, chainTx: tx } });
    return tx;
  } catch (e: any) {
    logger.error("purse lock on chain failed", { purseId, error: e?.message });
    return null;
  }
}

/** Move an approved proposal's money on chain, signed by the members who approved it. */
export async function spendProposal(prop: any): Promise<string | null> {
  if (!chainEnabled()) return null;
  try {
    const { purse, ids } = await members(prop.purseId);
    const votes: any[] = await prisma.purseVote.findMany({ where: { proposalId: prop.id, approve: true } });
    const approvers = votes.map((v) => v.userId as string);
    const master = readMaster()!;
    const c = await get();
    const to =
      prop.kind === "loan" ? userAddress(master, prop.proposerId, network())
      : prop.destination === "wallet" && prop.toAddress ? prop.toAddress
      : prop.destination === "member" && prop.toUserId ? userAddress(master, prop.toUserId, network())
      : c.operator; // fiat: to the operator wallet, which cashes out
    const units = koboToUnits(prop.amount as bigint);
    const tx = await c.spend(ids, purse.threshold, approvers, to, { [asset()]: units });
    await prisma.purseProposal.update({ where: { id: prop.id }, data: { chainTx: tx } });
    return tx;
  } catch (e: any) {
    logger.error("purse spend on chain failed", { code: prop?.code, error: e?.message });
    return null;
  }
}
