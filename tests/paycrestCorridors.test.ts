import { describe, it, expect, vi, beforeEach } from "vitest";

const { marketBook } = vi.hoisted(() => ({ marketBook: vi.fn() }));
vi.mock("@/services/paycrest", () => ({ paycrest: { marketBook } }));

import { checkCorridor, corridorStatus, judgeCorridor, findCorridor } from "@/services/paycrestCorridors";

const ngn = findCorridor("NGN")!;
const row = (fiat: string, rate: string, balanceUsd?: string, side = "buy") => ({ providerId: "ABCDEFGH", side, fiat, rate, ...(balanceUsd ? { balanceUsd } : {}) });

beforeEach(() => marketBook.mockReset());

describe("judgeCorridor", () => {
  it("is available at the lowest rate among funded providers, with an estimate of the USDC", () => {
    const r = judgeCorridor(ngn, [row("NGN", "1560", "500"), row("NGN", "1540", "500"), row("KES", "129", "500")], 154_000);
    expect(r).toEqual({ status: "available", currency: "NGN", rate: 1540, estimatedUsdc: 100, providers: 2 });
  });
  it("says no provider when nobody quotes the corridor (other currencies do not count)", () => {
    const r = judgeCorridor(ngn, [row("KES", "129", "500")], 5000);
    expect(r).toMatchObject({ status: "unavailable", reason: "no_provider" });
  });
  it("says no liquidity when every provider's balance is below what the order needs, but not when only one is", () => {
    expect(judgeCorridor(ngn, [row("NGN", "1500", "10")], 1_500_000)).toMatchObject({ status: "unavailable", reason: "no_liquidity" });
    const r = judgeCorridor(ngn, [row("NGN", "1500", "10"), row("NGN", "1600", "5000")], 1_500_000);
    expect(r).toMatchObject({ status: "available", rate: 1600, providers: 1 });
  });
  it("does not rule out a provider that states no balance, and ignores sell-side rows", () => {
    expect(judgeCorridor(ngn, [row("NGN", "1500")], 1_500_000)).toMatchObject({ status: "available" });
    expect(judgeCorridor(ngn, [row("NGN", "1500", "999", "sell")], 5000)).toMatchObject({ status: "unavailable" });
  });
  it("judges without an amount: available, no estimate", () => {
    expect(judgeCorridor(ngn, [row("NGN", "1500", "1")])).toMatchObject({ status: "available", estimatedUsdc: null });
  });
});

describe("checkCorridor", () => {
  it("passes through an available corridor and an unavailable one", async () => {
    marketBook.mockResolvedValueOnce([row("NGN", "1500", "900")]);
    expect(await checkCorridor("ngn", 15_000)).toMatchObject({ status: "available" });
    marketBook.mockResolvedValueOnce([]);
    expect(await checkCorridor("NGN", 15_000)).toMatchObject({ status: "unavailable", reason: "no_provider" });
  });
  it("fails OPEN (unknown) when Paycrest cannot be reached or answers in a shape we do not know", async () => {
    marketBook.mockRejectedValueOnce(new Error("boom"));
    expect(await checkCorridor("NGN", 15_000)).toEqual({ status: "unknown", currency: "NGN" });
    marketBook.mockResolvedValueOnce(null);
    expect(await checkCorridor("NGN", 15_000)).toEqual({ status: "unknown", currency: "NGN" });
  });
  it("refuses a currency Paycrest or we do not serve, without asking Paycrest", async () => {
    expect(await checkCorridor("USD", 10)).toMatchObject({ status: "unsupported" });
    expect(marketBook).not.toHaveBeenCalled();
  });
});

describe("corridorStatus", () => {
  it("reads the book once and reports each corridor", async () => {
    marketBook.mockResolvedValueOnce([row("NGN", "1500", "900"), row("GHS", "15")]);
    const all = await corridorStatus();
    expect(marketBook).toHaveBeenCalledTimes(1);
    expect(all.find((c) => c.currency === "NGN")).toMatchObject({ available: true, rate: 1500 });
    expect(all.find((c) => c.currency === "GHS")).toMatchObject({ available: true });
    expect(all.find((c) => c.currency === "KES")).toMatchObject({ available: false });
    expect(all).toHaveLength(7);
  });
  it("reports unknown for all of them when the book cannot be read", async () => {
    marketBook.mockRejectedValueOnce(new Error("down"));
    expect((await corridorStatus()).every((c) => c.available === null)).toBe(true);
  });
});
