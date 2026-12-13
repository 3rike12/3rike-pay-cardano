import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", bills: { minNgn: 100, ltvPercent: 50, loanRatePercent: 12 } }));
vi.mock("@/config", () => ({ config: cfg }));

const W = vi.hoisted(() => {
  const cash = new Map<string, number>();
  const units = new Map<string, bigint>();
  const seen = new Set<string>();
  const orders: any[] = [];
  const loans: any[] = [];
  let id = 0;
  const match = (r: any, w: any): boolean => Object.entries(w).every(([k, v]: [string, any]) => (v && typeof v === "object" && "in" in v ? v.in.includes(r[k]) : v && typeof v === "object" && "lt" in v ? r[k] < v.lt : r[k] === v));
  const table = (rows: any[], defaults: any) => ({
    findUnique: async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
    findFirst: async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
    findMany: async ({ where }: any) => rows.filter((r) => match(r, where)),
    create: async ({ data }: any) => { const r = { id: `r${++id}`, ...defaults, updatedAt: new Date(), openedAt: new Date(), closedAt: null, ...data }; rows.push(r); return r; },
    updateMany: async ({ where, data }: any) => { const hit = rows.filter((r) => match(r, where)); hit.forEach((r) => Object.assign(r, data, { updatedAt: new Date() })); return { count: hit.length }; },
  });
  return {
    cash, units, seen, orders, loans,
    ledger: {
      async debit(p: any) { if (seen.has(p.idempotencyKey)) return; const k = `${p.userId}:${p.currency}`; if ((cash.get(k) ?? 0) < p.amount) throw new Error("Insufficient balance"); cash.set(k, (cash.get(k) ?? 0) - p.amount); seen.add(p.idempotencyKey); },
      async credit(p: any) { if (seen.has(p.idempotencyKey)) return; const k = `${p.userId}:${p.currency}`; cash.set(k, (cash.get(k) ?? 0) + p.amount); seen.add(p.idempotencyKey); },
    },
    positions: {
      async get(u: string, t: string) { return units.get(`${u}:${t}`) ?? 0n; },
      async debit(p: any) { if (seen.has(p.idempotencyKey)) return; const k = `${p.userId}:${p.tokenAddress}`; if ((units.get(k) ?? 0n) < p.units) throw new Error("Insufficient position"); units.set(k, (units.get(k) ?? 0n) - p.units); seen.add(p.idempotencyKey); },
      async credit(p: any) { if (seen.has(p.idempotencyKey)) return; const k = `${p.userId}:${p.tokenAddress}`; units.set(k, (units.get(k) ?? 0n) + p.units); seen.add(p.idempotencyKey); },
    },
    prisma: { billOrder: table(orders, { state: "created", naira: 0, units: 0n, failure: null }), billLoan: table(loans, { status: "opening" }) },
    reset() { cash.clear(); units.clear(); seen.clear(); orders.length = 0; loans.length = 0; },
  };
});
vi.mock("@/services/testAccount", () => ({
  InsufficientTestFunds: class InsufficientTestFunds extends Error {},
  testBalance: async (u: string) => ({ nairaMinor: BigInt(Math.round((W.cash.get(`${u}:NGN`) ?? 0) * 100)), billUnits: W.units.get(`${u}:B`) ?? 0n }),
  testPost: async (p: any) => {
    if (W.seen.has(p.key)) return { duplicate: true };
    const ck = `${p.userId}:NGN`, uk = `${p.userId}:B`;
    const dn = Number(p.nairaMinor ?? 0n) / 100, du = p.billUnits ?? 0n;
    if ((W.cash.get(ck) ?? 0) + dn < -1e-9 || (W.units.get(uk) ?? 0n) + du < 0n) { const { InsufficientTestFunds } = await import("@/services/testAccount"); throw new InsufficientTestFunds("Insufficient"); }
    W.cash.set(ck, (W.cash.get(ck) ?? 0) + dn); W.units.set(uk, (W.units.get(uk) ?? 0n) + du); W.seen.add(p.key);
    return { duplicate: false };
  },
}));
vi.mock("@/db/prisma", () => ({ prisma: W.prisma }));

import * as bills from "@/services/bills";
import type { StockVenue } from "@/services/stockVenue";

const TOKEN = { address: "0x" + "ab".repeat(20), decimals: 6 };
let nav = 1_050_000n; // 1.05 naira per bill
const rejectNext = { on: false };
const venue = (): StockVenue => ({
  id: "t",
  quoteBuy: async (_t, pay) => ({ tokenUnits: (pay * 1_000_000n) / nav, priceImpactBps: 0 }),
  quoteSell: async (_t, units) => ({ usdcUnits: (units * nav) / 1_000_000n, priceImpactBps: 0 }),
  buy: async (r) => (rejectNext.on ? { status: "rejected", reason: "price moved" } : { status: "filled", tokenUnits: (r.usdcUnits * 1_000_000n) / nav, usdcUnits: r.usdcUnits }),
  sell: async (r) => ({ status: "filled", tokenUnits: r.tokenUnits, usdcUnits: (r.tokenUnits * nav) / 1_000_000n }),
  status: async () => ({ state: "not_found" }),
});

beforeEach(() => {
  W.reset();
  nav = 1_050_000n;
  rejectNext.on = false;
  bills.setBills({ venue: venue(), token: TOKEN });
  W.cash.set("u1:NGN", 10_000);
});

describe("buying and selling bills", () => {
  it("takes the naira and credits the bills it received", async () => {
    const r = await bills.buyBills({ reference: "b1", userId: "u1", naira: 1050 });
    expect(r).toMatchObject({ state: "filled", units: 1_000_000_000n });
    expect(W.cash.get("u1:NGN")).toBe(8950);
    expect(W.units.get("u1:B")).toBe(1_000_000_000n);
  });
  it("the same reference twice buys once", async () => {
    await bills.buyBills({ reference: "b2", userId: "u1", naira: 1000 });
    await bills.buyBills({ reference: "b2", userId: "u1", naira: 1000 });
    expect(W.cash.get("u1:NGN")).toBe(9000);
  });
  it("refuses below the minimum and when the naira is not there", async () => {
    await expect(bills.buyBills({ reference: "b3", userId: "u1", naira: 10 })).rejects.toThrow(/minimum/);
    await expect(bills.buyBills({ reference: "b4", userId: "u1", naira: 50_000 })).rejects.toThrow(/test naira/);
    expect(W.cash.get("u1:NGN")).toBe(10_000);
  });
  it("gives the naira back when the venue refuses", async () => {
    rejectNext.on = true;
    const r = await bills.buyBills({ reference: "b5", userId: "u1", naira: 1000 });
    expect(r.state).toBe("refunded");
    expect(W.cash.get("u1:NGN")).toBe(10_000);
  });
  it("an unknown outcome leaves the order funded and the naira taken, never refunded", async () => {
    const v = venue();
    v.buy = async () => { throw new Error("not confirmed yet"); };
    bills.setBills({ venue: v, token: TOKEN });
    const r = await bills.buyBills({ reference: "b6", userId: "u1", naira: 1000 });
    expect(r.state).toBe("funded");
    expect(W.cash.get("u1:NGN")).toBe(9000);
    // later the chain answers: the background pass finishes it
    bills.setBills({ venue: venue(), token: TOKEN });
    W.orders[0].updatedAt = new Date(Date.now() - 10 * 60_000);
    expect(await bills.resumeStuckBillOrders()).toBe(1);
    expect(W.orders[0].state).toBe("filled");
    expect(W.units.get("u1:B")).toBeGreaterThan(0n);
  });
  it("sells everything back into the naira wallet at the current price", async () => {
    await bills.buyBills({ reference: "b7", userId: "u1", naira: 1050 });
    nav = 1_102_500n; // the bill grew 5%
    const r = await bills.sellBills({ reference: "s1", userId: "u1" });
    expect(r.state).toBe("filled");
    expect(W.cash.get("u1:NGN")).toBeCloseTo(8950 + 1102.5, 2);
    expect(W.units.get("u1:B")).toBe(0n);
  });
  it("cannot sell what is not held", async () => {
    await expect(bills.sellBills({ reference: "s2", userId: "u1" })).rejects.toThrow(/any bills/);
  });
});

describe("the test faucet", () => {
  it("gives test naira once a day", async () => {
    expect(await bills.faucet("u2", Date.parse("2026-12-12T10:00:00Z"))).toBe(100_000);
    expect(await bills.faucet("u2", Date.parse("2026-12-12T20:00:00Z"))).toBeNull();
    expect(await bills.faucet("u2", Date.parse("2026-12-13T08:00:00Z"))).toBe(200_000);
  });
});

describe("loans against bills", () => {
  beforeEach(async () => { await bills.buyBills({ reference: "seed", userId: "u1", naira: 2100 }); }); // 2000 bills, worth 2100

  it("limits a loan to the LTV and locks the collateral", async () => {
    expect(await bills.borrowLimit("u1")).toBe(1050);
    const loan = await bills.borrow({ reference: "l1", userId: "u1", naira: 1000 });
    expect(loan.status).toBe("open");
    expect(W.cash.get("u1:NGN")).toBe(7900 + 1000);
    // 1000 naira at 50% LTV needs 2000 naira of bills = 1904.76 bills
    expect(loan.collateralUnits).toBeGreaterThan(1_904_000_000n);
    expect(await bills.holdings("u1").then((h) => h.units)).toBeLessThan(100_000_000n);
  });
  it("refuses a loan above the limit and says the limit", async () => {
    await expect(bills.borrow({ reference: "l2", userId: "u1", naira: 5000 })).rejects.toThrow(/up to 1050/);
    expect(W.cash.get("u1:NGN")).toBe(7900);
  });
  it("the same reference twice lends once", async () => {
    await bills.borrow({ reference: "l3", userId: "u1", naira: 500 });
    await bills.borrow({ reference: "l3", userId: "u1", naira: 500 });
    expect(W.cash.get("u1:NGN")).toBe(7900 + 500);
  });
  it("repaying charges the principal plus simple interest and returns the bills", async () => {
    const loan = await bills.borrow({ reference: "l4", userId: "u1", naira: 1000 });
    const yearLater = Date.now() + 365 * 24 * 60 * 60 * 1000;
    const r = await bills.repay({ userId: "u1", now: yearLater });
    expect(r.owed).toBe(1120); // 12% for a year
    expect(r.status).toBe("repaid");
    expect(W.cash.get("u1:NGN")).toBe(7900 + 1000 - 1120);
    expect(W.units.get("u1:B")).toBe(2_000_000_000n);
    expect(loan.principal).toBe(1000);
  });
  it("cannot repay without the naira, and the loan stays open", async () => {
    await bills.borrow({ reference: "l5", userId: "u1", naira: 1000 });
    W.cash.set("u1:NGN", 10);
    await expect(bills.repay({ userId: "u1" })).rejects.toThrow(/doesn't cover/);
    expect((await bills.openLoans("u1")).length).toBe(1);
  });
  it("has nothing to repay with no loan", async () => {
    await expect(bills.repay({ userId: "u1" })).rejects.toThrow(/don't have a loan/);
  });
});
