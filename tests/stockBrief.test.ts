import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent" } }));
vi.mock("@/db/prisma", () => ({ prisma: {} }));

import { briefText, runBriefPass, type BriefStore } from "@/services/stockBrief";
import type { StockInfo } from "@/services/stockChart";

const info = (ticker: string, price: number, day: number | null): StockInfo => ({ ticker, name: null, price, dayChangePercent: day, monthChangePercent: null, high52: null, low52: null, closes: [], labels: [], asOf: "" });
const SEVEN = () => new Date("2026-12-04T07:10:00Z");

let rows: Array<{ userId: string; lastSentOn: string | null }>;
let notified: Array<{ userId: string; text: string }>;
const store = (): BriefStore => ({
  optedIn: async () => rows,
  set: async () => undefined,
  markSent: async (u, d) => void (rows.find((r) => r.userId === u)!.lastSentOn = d),
});
const notify = async (userId: string, text: string) => void notified.push({ userId, text });
const base = { store: store(), tickersFor: async () => ["TSLA", "NVDA"], info: async (t: string) => info(t, t === "TSLA" ? 424.59 : 180, t === "TSLA" ? 1.2 : -0.5), notify, now: SEVEN };

beforeEach(() => {
  rows = [{ userId: "u1", lastSentOn: null }];
  notified = [];
});

describe("the morning brief", () => {
  it("lists price and today's move from the feed, with how to see a chart and how to stop", () => {
    const t = briefText([info("TSLA", 424.59, 1.2), info("NVDA", 180, -0.5)])!;
    expect(t).toContain("• *TSLA* $424.59 ▲ 1.2%");
    expect(t).toContain("• *NVDA* $180.00 ▼ 0.5%");
    expect(t).toContain("price of TSLA");
    expect(t).toContain("stop my morning brief");
  });

  it("is nothing when there is nothing to report", () => {
    expect(briefText([])).toBeNull();
  });

  it("sends once at 07:00 UTC, then not again that day", async () => {
    expect(await runBriefPass({ ...base, store: store() })).toBe(1);
    expect(notified[0].text).toContain("TSLA");
    expect(rows[0].lastSentOn).toBe("2026-12-04");
    expect(await runBriefPass({ ...base, store: store() })).toBe(0);
  });

  it("does nothing at any other hour", async () => {
    expect(await runBriefPass({ ...base, store: store(), now: () => new Date("2026-12-04T12:00:00Z") })).toBe(0);
  });

  it("sends nothing to someone with no stocks held or followed", async () => {
    expect(await runBriefPass({ ...base, store: store(), tickersFor: async () => [] })).toBe(0);
    expect(rows[0].lastSentOn).toBeNull();
  });

  it("leaves out a stock that cannot be priced, and keeps the rest", async () => {
    await runBriefPass({ ...base, store: store(), info: async (t) => (t === "TSLA" ? info("TSLA", 400, 0) : null) });
    expect(notified[0].text).toContain("TSLA");
    expect(notified[0].text).not.toContain("NVDA");
  });

  it("tries again this hour when a message could not be sent", async () => {
    const fail = async () => { throw new Error("no phone"); };
    expect(await runBriefPass({ ...base, store: store(), notify: fail })).toBe(0);
    expect(rows[0].lastSentOn).toBeNull();
  });
});
