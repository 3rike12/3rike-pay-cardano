import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent" } }));
vi.mock("@/db/prisma", () => ({ prisma: {} }));

import { runWatchPass, alertText, validThreshold, COOLDOWN_MS, type Watch, type WatchStore } from "@/services/stockWatch";

let rows: Watch[];
const store = (): WatchStore => ({
  list: async (u) => rows.filter((r) => r.userId === u),
  all: async () => rows,
  upsert: async () => undefined,
  remove: async () => 0,
  update: async (id, data) => {
    const r = rows.find((x) => x.id === id)!;
    r.refPrice = data.refPrice;
    if (data.lastAlertAt) r.lastAlertAt = data.lastAlertAt;
  },
});
const w = (over: Partial<Watch> = {}): Watch => ({ id: "w1", userId: "u1", tokenAddress: "0x1", ticker: "TSLA", thresholdPct: 5, refPrice: 100, lastAlertAt: null, ...over });
let notified: Array<{ userId: string; text: string }>;
const notify = async (userId: string, text: string) => void notified.push({ userId, text });
const NOW = 10_000_000;

beforeEach(() => {
  rows = [w()];
  notified = [];
});

describe("price alerts", () => {
  it("tells them once when the move reaches their threshold, and moves the reference price", async () => {
    const n = await runWatchPass({ store: store(), price: async () => 106, notify, now: () => NOW });
    expect(n).toBe(1);
    expect(notified[0].text).toContain("*TSLA is up 6.0%*");
    expect(notified[0].text).toContain("$100.00 → $106.00");
    expect(rows[0].refPrice).toBe(106);
    const again = await runWatchPass({ store: store(), price: async () => 106, notify, now: () => NOW + 1 });
    expect(again).toBe(0);
  });

  it("says down for a fall", async () => {
    await runWatchPass({ store: store(), price: async () => 90, notify, now: () => NOW });
    expect(notified[0].text).toContain("*TSLA is down 10.0%*");
  });

  it("says nothing for a smaller move", async () => {
    expect(await runWatchPass({ store: store(), price: async () => 103, notify, now: () => NOW })).toBe(0);
    expect(rows[0].refPrice).toBe(100);
  });

  it("does not announce a move that happened before they followed: the first price is the reference", async () => {
    rows = [w({ refPrice: null })];
    expect(await runWatchPass({ store: store(), price: async () => 200, notify, now: () => NOW })).toBe(0);
    expect(rows[0].refPrice).toBe(200);
  });

  it("waits out the cooldown after a message", async () => {
    rows = [w({ lastAlertAt: new Date(NOW - 1000) })];
    expect(await runWatchPass({ store: store(), price: async () => 150, notify, now: () => NOW })).toBe(0);
    expect(await runWatchPass({ store: store(), price: async () => 150, notify, now: () => NOW + COOLDOWN_MS })).toBe(1);
  });

  it("skips a stock that cannot be priced", async () => {
    expect(await runWatchPass({ store: store(), price: async () => null, notify, now: () => NOW })).toBe(0);
    expect(await runWatchPass({ store: store(), price: async () => { throw new Error("down"); }, notify, now: () => NOW })).toBe(0);
  });

  it("prices each ticker once however many people follow it", async () => {
    rows = [w({ id: "a", userId: "u1" }), w({ id: "b", userId: "u2" })];
    const price = vi.fn(async () => 110);
    expect(await runWatchPass({ store: store(), price, notify, now: () => NOW })).toBe(2);
    expect(price).toHaveBeenCalledTimes(1);
  });

  it("keeps the old reference when a message cannot be delivered, so it is tried again", async () => {
    const fail = async () => { throw new Error("no phone"); };
    expect(await runWatchPass({ store: store(), price: async () => 120, notify: fail, now: () => NOW })).toBe(0);
    expect(rows[0].refPrice).toBe(100);
  });
});

describe("thresholds and wording", () => {
  it("accepts 1 to 50 percent only", () => {
    expect([0.5, 1, 5, 50, 51, NaN].map(validThreshold)).toEqual([false, true, true, true, false, false]);
  });
  it("points back to the chart and how to stop", () => {
    const t = alertText({ ticker: "NVDA", from: 100, to: 94, changePercent: -6 });
    expect(t).toContain("price of NVDA");
    expect(t).toContain("unwatch NVDA");
  });
});
