import fs from "node:fs";
import { config } from "@/config";
import { TAG_LABEL, tagMeta } from "@/services/cardano/tag";
import { logger } from "@/utils/logger";
import { deriveUserKey, userAddress } from "@/services/cardano/keys";

// ============================================
// tNGN on Cardano (test money). The bill's price and yield come from the clock (venues/simBills.ts, 12%); this mirrors a
// person's bills as tNGN in their own derived address: a buy sends tNGN from the operator wallet, a sell sends it back.
// The operator pays every fee and the ADA a token output needs, and gets that ADA back when tokens return. Off unless
// the environment is set up; a chain failure is logged and never undoes the bot's answer (the test ledger is the record).
//
//   CARDANO_NETWORK / CARDANO_KEY_FILE / CARDANO_MASTER_SECRET|FILE   as in purseOnChain.ts
//   CARDANO_TBILL_UNIT     in config.yaml: policy id + hex name of tNGN
// ============================================

const env = process.env;
const net = () => (env.CARDANO_NETWORK === "mainnet" ? "mainnet" : "preprod");
const sk = (): string | null => env.CARDANO_SECRET_KEY || (env.CARDANO_KEY_FILE && fs.existsSync(env.CARDANO_KEY_FILE) ? JSON.parse(fs.readFileSync(env.CARDANO_KEY_FILE, "utf8")).ed25519_sk : null);
const master = (): string | null => env.CARDANO_MASTER_SECRET || (env.CARDANO_MASTER_FILE && fs.existsSync(env.CARDANO_MASTER_FILE) ? fs.readFileSync(env.CARDANO_MASTER_FILE, "utf8").trim() : null);
export const tbillChainEnabled = () => !!(sk() && master() && config.bills.tbillUnit);

const loadLucid = (): Promise<any> => new Function("m", "return import(m)")("@lucid-evolution/lucid");
function koiosFetch(): typeof fetch {
  const real = globalThis.fetch;
  return (async (...a: Parameters<typeof fetch>) => {
    const res = await real(...a);
    const t = (await res.text())
      .replace(/"inline_datum":\s*\{\s*"bytes":\s*null,\s*"value":\s*null\s*\}/g, '"inline_datum":null')
      .replace(/"asset_list":\s*"\[\]"/g, '"asset_list":[]')
      .replace(/"reference_script":\s*\{\s*"hash":\s*null[^}]*\}/g, '"reference_script":null');
    return new Response(t, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as typeof fetch;
}
const shim = async <T>(fn: () => Promise<T>): Promise<T> => {
  const prev = globalThis.fetch;
  globalThis.fetch = koiosFetch();
  try { return await fn(); } finally { globalThis.fetch = prev; }
};

let lucidP: Promise<{ L: any; lucid: any }> | null = null;
const get = () =>
  (lucidP ??= shim(async () => {
    const L = await loadLucid();
    const url = env.KOIOS_URL || (net() === "mainnet" ? "https://api.koios.rest/api/v1" : "https://preprod.koios.rest/api/v1");
    const lucid = await L.Lucid(new L.Koios(url), net() === "mainnet" ? "Mainnet" : "Preprod");
    lucid.selectWallet.fromPrivateKey(sk()!);
    return { L, lucid };
  }));

/** Send `units` of tNGN to this person's address. Returns the tx hash, or null if chain is off or it failed. */
export async function deliverBills(userId: string, units: bigint): Promise<string | null> {
  if (!tbillChainEnabled() || units <= 0n) return null;
  try {
    return await shim(async () => {
      const { lucid } = await get();
      const to = userAddress(master()!, userId, net());
      const tx = await lucid.newTx().attachMetadata(TAG_LABEL, tagMeta("tngn-buy")).pay.ToAddress(to, { [config.bills.tbillUnit]: units, lovelace: 1_500_000n }).complete();
      return (await tx.sign.withWallet().complete()).submit();
    });
  } catch (e: any) {
    logger.error("tNGN delivery failed", { userId, error: e?.message });
    return null;
  }
}

/** Send `units` of tNGN from this person's address to any Cardano address (their key signs; the operator pays the fee). Throws on failure. */
export async function sendBillsTo(userId: string, units: bigint, to: string): Promise<string> {
  if (!tbillChainEnabled()) throw new Error("chain off");
  return shim(async () => {
    const { lucid } = await get();
    const key = deriveUserKey(master()!, userId);
    const from = userAddress(master()!, userId, net());
    const utxos = (await lucid.utxosAt(from)).filter((u: any) => (u.assets[config.bills.tbillUnit] ?? 0n) > 0n);
    const have = utxos.reduce((s: bigint, u: any) => s + u.assets[config.bills.tbillUnit], 0n);
    if (have < units) throw new Error(`holds ${have} tNGN on chain, asked for ${units}`);
    const tx = await lucid.newTx().attachMetadata(TAG_LABEL, tagMeta("tngn-send")).collectFrom(utxos).addSignerKey(key.keyHash).pay.ToAddress(to, { [config.bills.tbillUnit]: units, lovelace: 1_500_000n }).complete();
    return (await tx.sign.withWallet().sign.withPrivateKey(key.sk).complete()).submit();
  });
}

/** Take `units` of tNGN back to the operator (a sell). Best effort: null if chain is off or it failed. */
export async function collectBills(userId: string, units: bigint): Promise<string | null> {
  if (!tbillChainEnabled() || units <= 0n) return null;
  try {
    const { lucid } = await get();
    return await sendBillsTo(userId, units, await lucid.wallet().address());
  } catch (e: any) {
    logger.error("tNGN collection failed", { userId, error: e?.message });
    return null;
  }
}

/** The address where this person's tNGN lives on Cardano. */
export const billsAddress = (userId: string): string | null => (tbillChainEnabled() ? userAddress(master()!, userId, net()) : null);
