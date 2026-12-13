import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", money: { readsFrom: "float" }, stocks: { minOrderUsd: 1 }, fx: { rates: { USD: 1, NGN: 1500, RWF: 1450 } } }));
vi.mock("@/config", () => ({ config: cfg }));
vi.mock("@/utils/idempotency", () => ({ acquireLock: async () => ({ release: async () => {} }), withIdempotencyKey: async (_k: string, fn: () => Promise<unknown>) => fn() }));
vi.mock("@/db/prisma", async () => {
  const { makeLedgerDb } = await import("./helpers/fakeLedgerDb");
  const db = makeLedgerDb();
  return { __db: db, prisma: db };
});
const db = ((await import("@/db/prisma")) as any).__db;

const treasury = vi.hoisted(() => ({ assets: 100, throws: false }));
vi.mock("@/services/treasury", () => ({
  toUsd: (a: number, c: string) => a / ({ USD: 1, NGN: 1500, RWF: 1450 } as Record<string, number>)[c],
  onChainBalanceUsd: async () => {
    if (treasury.throws) throw new Error("rpc down");
    return treasury.assets;
  },
  // The real function adds up USD wallets; here it reads the fake db the same way.
  liabilities: async (only?: { currency: string }) => {
    let usd = 0;
    for (const w of db.wallets.values()) if (w.kind === "user" && (!only || w.currency === only.currency)) usd += Number(w.balanceMinor) / 100;
    return { totalUsd: usd, byCurrency: {} };
  },
}));

import { ledger } from "@/services/ledger";
import { fundStockWallet, previewFund, stockBalance, STOCK_CURRENCY } from "@/services/stockWallet";
import { OrderRefused } from "@/services/orderErrors";

const wallets = () => [...db.wallets.values()];
const totals = () => {
  const t: Record<string, bigint> = {};
  for (const w of wallets()) t[w.currency] = (t[w.currency] ?? 0n) + w.balanceMinor;
  return t;
};

beforeEach(async () => {
  db.reset();
  treasury.assets = 100;
  treasury.throws = false;
  await ledger.credit({ userId: "u1", amount: 15_000, currency: "NGN", reference: "seed" });
});

describe("previewFund", () => {
  it("converts to whole cents, rounding down", () => {
    expect(previewFund({ fromCurrency: "NGN", amount: 5000 })).toEqual({ fromCurrency: "NGN", sourceAmount: 5000, usd: 3.33 });
  });
  it("refuses dollars (already dollars), nothing, and a tiny amount", () => {
    expect(() => previewFund({ fromCurrency: "USD", amount: 5 })).toThrow(OrderRefused);
    expect(() => previewFund({ fromCurrency: "NGN", amount: 0 })).toThrow(OrderRefused);
    expect(() => previewFund({ fromCurrency: "NGN", amount: 100 })).toThrow(/smallest amount/);
  });
  it("refuses a currency with no rate", () => {
    expect(() => previewFund({ fromCurrency: "XYZ", amount: 50 })).toThrow(OrderRefused);
  });
});

describe("fundStockWallet", () => {
  it("moves the business balance into dollars in one journal, and every currency still balances", async () => {
    const r = await fundStockWallet({ reference: "f1", userId: "u1", fromCurrency: "NGN", amount: 3000 });
    expect(r.usd).toBe(2);
    expect(r.balance).toBe(2);
    expect(await ledger.getBalance("u1", "NGN")).toBe(12_000);
    expect(await stockBalance("u1")).toBe(2);
    expect(STOCK_CURRENCY).toBe("USD");
    for (const v of Object.values(totals())) expect(v).toBe(0n);
  });

  it("happens once for one reference", async () => {
    await fundStockWallet({ reference: "f2", userId: "u1", fromCurrency: "NGN", amount: 3000 });
    await fundStockWallet({ reference: "f2", userId: "u1", fromCurrency: "NGN", amount: 3000 });
    expect(await ledger.getBalance("u1", "NGN")).toBe(12_000);
    expect(await stockBalance("u1")).toBe(2);
  });

  it("refuses when the business balance cannot cover it, moving nothing", async () => {
    await expect(fundStockWallet({ reference: "f3", userId: "u1", fromCurrency: "NGN", amount: 30_000 })).rejects.toThrow(/enough/);
    expect(await ledger.getBalance("u1", "NGN")).toBe(15_000);
    expect(await stockBalance("u1")).toBe(0);
  });

  it("refuses when the treasury could not back the new dollars", async () => {
    treasury.assets = 1; // 1 USDC held, 2 more would be owed
    await expect(fundStockWallet({ reference: "f4", userId: "u1", fromCurrency: "NGN", amount: 3000 })).rejects.toThrow(/temporarily unavailable/);
    expect(await ledger.getBalance("u1", "NGN")).toBe(15_000);
  });

  it("counts dollars already in stock wallets, and ignores other currencies", async () => {
    treasury.assets = 2.5;
    await fundStockWallet({ reference: "f5", userId: "u1", fromCurrency: "NGN", amount: 3000 }); // owed 0 + 2 <= 2.5
    // the NGN balance (still 12,000) does not count; another $2 would make 4 > 2.5
    await expect(fundStockWallet({ reference: "f6", userId: "u1", fromCurrency: "NGN", amount: 3000 })).rejects.toThrow(/temporarily unavailable/);
  });

  it("fails closed when the treasury cannot be read", async () => {
    treasury.throws = true;
    await expect(fundStockWallet({ reference: "f7", userId: "u1", fromCurrency: "NGN", amount: 3000 })).rejects.toThrow(/temporarily unavailable/);
    expect(await stockBalance("u1")).toBe(0);
  });
});
