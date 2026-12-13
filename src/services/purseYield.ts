import { prisma } from "@/db/prisma";
import { config } from "@/config";
import { logger } from "@/utils/logger";
import { registerHandler, runJob } from "@/services/chainOutbox";
import { deriveYieldKey } from "@/services/cardano/keys";
import { walletFromSecret } from "@/services/cardano/wallet";
import { getMarket, supply, withdraw, walletUtxos } from "@/services/liqwid";
import { chainEnabled, get, members, asset, network, readMaster } from "@/services/purseOnChain";

// ============================================
// Real yield: a purse's USDCx is supplied to Liqwid and earns the market's supply rate.
//
// Liqwid builds a supply from ONE wallet's own outputs, so it cannot be part of a purse's multi-signature spend. Each
// purse gets a yield wallet (a key derived from the master secret, so no new secret). The flow:
//   stake    purse -> yield wallet           (a normal purse spend, signed by members)
//   supply   yield wallet -> Liqwid          (the idle USDCx there goes into the market)
//   unstake  Liqwid -> yield wallet          (only what a spend or loan needs)
//   return   yield wallet -> purse           (back under the members' signatures)
// A share of the purse (PURSE_STAKE_PERCENT, default 70) is staked; the rest stays liquid for spends. A spend or loan
// that needs more than the liquid part waits while the shortfall is withdrawn (it retries on its own).
//
//   PURSE_YIELD_SOURCE=liqwid   turn it on (needs the Cardano setup in purseOnChain.ts)
//   PURSE_STAKE_PERCENT         share of the purse to stake (70)
//   LIQWID_MARKET               market id (USDCx)
// ============================================

const env = process.env;
export const liqwidMode = () => env.PURSE_YIELD_SOURCE === "liqwid" && chainEnabled();
const stakePercent = () => BigInt(Math.min(95, Math.max(0, Math.round(Number(env.PURSE_STAKE_PERCENT || 70)))));
const marketId = () => env.LIQWID_MARKET || "USDCx";
const liqNet = () => (network() === "mainnet" ? "mainnet" : "preview") as "mainnet" | "preview";
const yieldKey = (purseId: string) => deriveYieldKey(readMaster()!, purseId, network());
const idle = async (purseId: string) => ((await (await get()).held(yieldKey(purseId).address))[asset()] ?? 0n);

/** The yearly rate the ledger pays, in basis points: what the market pays, never more than the configured rate. */
export async function ledgerRateBps(): Promise<number> {
  const cap = Math.round(((config as any).purse?.yieldPercent ?? 12) * 100);
  if (!liqwidMode()) return cap;
  try {
    const m = await getMarket(marketId(), { network: liqNet() });
    if (!m) throw new Error("market not found");
    return Math.max(0, Math.min(cap, Math.round(m.supplyApyPercent * 100)));
  } catch (e: any) {
    logger.error("Liqwid rate unavailable, using the configured rate", { error: e?.message });
    return cap;
  }
}

const idOf = (refId: string) => refId.split(":")[0];

/** First `threshold` members: the bot signs for them. Joining a purse included agreeing that it earns yield on Liqwid. */
const signers = (ids: string[], threshold: number) => ids.slice(0, threshold);

async function topUpFees(purseId: string) {
  const c = await get();
  const held = (await c.held(yieldKey(purseId).address)).lovelace ?? 0n;
  if (held < 4_000_000n) await c.topUp(yieldKey(purseId).address, { lovelace: 5_000_000n });
}

async function doStake(refId: string): Promise<string> {
  const purseId = idOf(refId);
  const { purse, ids } = await members(purseId);
  const c = await get();
  if (!purse.chainTx) throw new Error("the purse is not on chain yet");
  if (!(await c.confirmed(purse.chainTx))) throw new Error("waiting for the purse to confirm on chain");
  const have = (await c.balance(ids, purse.threshold))[asset()] ?? 0n;
  const units = (have * stakePercent()) / 100n;
  if (units <= 0n) return "nothing-to-stake";
  await topUpFees(purseId);
  return c.spend(ids, purse.threshold, signers(ids, purse.threshold), yieldKey(purseId).address, { [asset()]: units });
}

async function doSupply(refId: string): Promise<string> {
  const purseId = idOf(refId);
  const amount = await idle(purseId);
  if (amount <= 0n) throw new Error("waiting for the staked USDCx to reach the yield wallet");
  const k = yieldKey(purseId);
  const wallet = walletFromSecret(k.secret, network());
  const utxos = await walletUtxos(k.address, { network: liqNet() }, wallet.addressBytes);
  const m = await getMarket(marketId(), { network: liqNet() });
  if (!m) throw new Error("Liqwid market not found");
  return String(await supply({ marketId: m.id, amount, wallet, utxos, network: liqNet() }));
}

async function doUnstake(refId: string): Promise<string> {
  const [purseId, unitsStr] = refId.split(":");
  const need = BigInt(unitsStr) - (await idle(purseId));
  if (need <= 0n) return "already-liquid";
  await topUpFees(purseId);
  const k = yieldKey(purseId);
  const wallet = walletFromSecret(k.secret, network());
  const utxos = await walletUtxos(k.address, { network: liqNet() }, wallet.addressBytes);
  const m = await getMarket(marketId(), { network: liqNet() });
  if (!m) throw new Error("Liqwid market not found");
  return String(await withdraw({ marketId: m.id, amount: need, wallet, utxos, network: liqNet() }));
}

async function doReturn(refId: string): Promise<string> {
  const [purseId, unitsStr] = refId.split(":");
  const { purse, ids } = await members(purseId);
  const c = await get();
  const have = await idle(purseId);
  if (have < BigInt(unitsStr)) throw new Error("waiting for the withdrawal to reach the yield wallet");
  return c.returnToPurse(ids, purse.threshold, yieldKey(purseId).sk, { [asset()]: have });
}

const later = (kind: "supply" | "return", refId: string) => void runJob(kind, refId).catch((e) => logger.error("yield follow-up failed", { kind, refId, error: e?.message }));

registerHandler("stake", { run: doStake, finalize: async (refId, tx) => { if (tx !== "nothing-to-stake") later("supply", `${idOf(refId)}:${tx}`); } });
registerHandler("supply", { run: doSupply, finalize: async () => undefined });
registerHandler("unstake", { run: doUnstake, finalize: async (refId, tx) => later("return", `${refId}:${tx}`) });
registerHandler("return", { run: doReturn, finalize: async () => undefined });

/** Start earning once a purse is on chain. Runs once per purse. */
export const stakePurse = (purseId: string) => (liqwidMode() ? runJob("stake", `${purseId}:first`) : Promise.resolve(null));

/**
 * Make sure a purse holds `needed` of liquid USDCx on chain. If not, withdraw the shortfall from Liqwid and throw, so
 * the caller's job retries once the money is back.
 */
export async function ensureLiquid(purseId: string, ids: string[], threshold: number, needed: bigint, tag: string): Promise<void> {
  if (!liqwidMode()) return;
  const have = (await (await get()).balance(ids, threshold))[asset()] ?? 0n;
  if (have >= needed) return;
  void runJob("unstake", `${purseId}:${needed - have}:${tag}`).catch((e) => logger.error("unstake failed", { purseId, error: e?.message }));
  throw new Error("waiting for yield to be withdrawn from Liqwid");
}
