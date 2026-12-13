import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const M = vi.hoisted(() => ({
  apy: 34.48 as number | null, fail: false, enabled: true,
  balance: { usdcx: 0n } as { usdcx: bigint }, runJob: vi.fn(async () => "tx"),
}));
vi.mock("@/config", () => ({ config: { purse: { yieldPercent: 12 }, logLevel: "silent" } }));
vi.mock("@/utils/logger", () => ({ logger: { error: () => undefined, info: () => undefined, warn: () => undefined } }));
vi.mock("@/db/prisma", () => ({ prisma: {} }));
vi.mock("@/services/chainOutbox", () => ({ registerHandler: () => undefined, runJob: M.runJob }));
vi.mock("@/services/liqwid", () => ({
  getMarket: async () => { if (M.fail) throw new Error("down"); return M.apy == null ? null : { id: "USDCx", supplyApyPercent: M.apy }; },
  supply: vi.fn(), withdraw: vi.fn(), walletUtxos: vi.fn(),
}));
vi.mock("@/services/purseOnChain", () => ({
  chainEnabled: () => M.enabled, network: () => "preprod", readMaster: () => "11".repeat(32), asset: () => "USDCX",
  members: vi.fn(), get: async () => ({ balance: async () => ({ USDCX: M.balance.usdcx }), held: async () => ({}) }),
}));

import { ledgerRateBps, ensureLiquid, liqwidMode, stakePurse } from "@/services/purseYield";

const env = process.env;
beforeEach(() => { M.apy = 34.48; M.fail = false; M.enabled = true; M.balance.usdcx = 0n; M.runJob.mockClear(); env.PURSE_YIELD_SOURCE = "liqwid"; });
afterEach(() => { delete env.PURSE_YIELD_SOURCE; });

describe("purse yield from Liqwid", () => {
  it("is off unless asked for, and then the ledger keeps the configured rate", async () => {
    delete env.PURSE_YIELD_SOURCE;
    expect(liqwidMode()).toBe(false);
    expect(await ledgerRateBps()).toBe(1200);
    expect(await stakePurse("p")).toBeNull();
  });

  it("pays what the market pays but never more than the configured rate", async () => {
    expect(await ledgerRateBps()).toBe(1200); // 34% market, capped at 12%
    M.apy = 4.24;
    expect(await ledgerRateBps()).toBe(424);
    M.apy = 0;
    expect(await ledgerRateBps()).toBe(0);
  });

  it("falls back to the configured rate when Liqwid cannot be reached", async () => {
    M.fail = true;
    expect(await ledgerRateBps()).toBe(1200);
    M.fail = false; M.apy = null;
    expect(await ledgerRateBps()).toBe(1200);
  });

  it("lets a spend through when the purse holds enough liquid USDCx", async () => {
    M.balance.usdcx = 5_000_000n;
    await expect(ensureLiquid("p", ["a"], 1, 4_000_000n, "t")).resolves.toBeUndefined();
    expect(M.runJob).not.toHaveBeenCalled();
  });

  it("withdraws the shortfall from Liqwid and makes the spend wait", async () => {
    M.balance.usdcx = 1_000_000n;
    await expect(ensureLiquid("p", ["a"], 1, 4_000_000n, "prop1")).rejects.toThrow(/waiting for yield/);
    expect(M.runJob).toHaveBeenCalledWith("unstake", "p:3000000:prop1");
  });

  it("does nothing when yield is off", async () => {
    delete env.PURSE_YIELD_SOURCE;
    await expect(ensureLiquid("p", ["a"], 1, 99n, "t")).resolves.toBeUndefined();
  });
});
