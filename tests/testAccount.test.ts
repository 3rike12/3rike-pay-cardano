import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
vi.mock("@/config", () => ({ config: { logLevel: "silent" } }));

const db = vi.hoisted(() => {
  const accounts = new Map<string, any>();
  const entries = new Map<string, any>();
  const uniq = () => Object.assign(new Error("Unique"), { code: "P2002" });
  const tx = {
    testEntry: { findUnique: async ({ where }: any) => entries.get(where.key) ?? null, create: async ({ data }: any) => { if (entries.has(data.key)) throw uniq(); entries.set(data.key, data); return data; } },
    testAccount: {
      findUnique: async ({ where }: any) => accounts.get(where.userId) ?? null,
      upsert: async ({ where, create }: any) => { if (!accounts.has(where.userId)) accounts.set(where.userId, { nairaMinor: 0n, billUnits: 0n, ...create }); },
      updateMany: async ({ where, data }: any) => {
        const a = accounts.get(where.userId);
        if (!a || a.nairaMinor < where.nairaMinor.gte || a.billUnits < where.billUnits.gte) return { count: 0 };
        a.nairaMinor += data.nairaMinor.increment; a.billUnits += data.billUnits.increment; return { count: 1 };
      },
    },
  };
  return { accounts, entries, tx, prisma: { ...tx, $transaction: async (fn: any) => { const snap = new Map([...accounts].map(([k, v]) => [k, { ...v }])); const keys = new Set(entries.keys()); try { return await fn(tx); } catch (e) { accounts.clear(); snap.forEach((v, k) => accounts.set(k, v)); [...entries.keys()].filter((k) => !keys.has(k)).forEach((k) => entries.delete(k)); throw e; } } } };
});
vi.mock("@/db/prisma", () => ({ prisma: db.prisma }));

import { testBalance, testPost, InsufficientTestFunds } from "@/services/testAccount";

beforeEach(() => { db.accounts.clear(); db.entries.clear(); });

describe("test funds", () => {
  it("credits, debits, and refuses to go below zero", async () => {
    await testPost({ userId: "u", key: "a", nairaMinor: 5000n, reason: "t" });
    await testPost({ userId: "u", key: "b", nairaMinor: -2000n, billUnits: 0n, reason: "t" });
    expect(await testBalance("u")).toEqual({ nairaMinor: 3000n, billUnits: 0n });
    await expect(testPost({ userId: "u", key: "c", nairaMinor: -9000n, reason: "t" })).rejects.toBeInstanceOf(InsufficientTestFunds);
    await expect(testPost({ userId: "u", key: "d", billUnits: -1n, reason: "t" })).rejects.toBeInstanceOf(InsufficientTestFunds);
    expect(await testBalance("u")).toEqual({ nairaMinor: 3000n, billUnits: 0n });
  });
  it("a repeated key changes nothing, and a refused change leaves its key free", async () => {
    await testPost({ userId: "u", key: "k", nairaMinor: 100n, reason: "t" });
    expect((await testPost({ userId: "u", key: "k", nairaMinor: 100n, reason: "t" })).duplicate).toBe(true);
    expect((await testBalance("u")).nairaMinor).toBe(100n);
    await expect(testPost({ userId: "u", key: "x", nairaMinor: -500n, reason: "t" })).rejects.toThrow();
    await testPost({ userId: "u", key: "x", nairaMinor: 50n, reason: "t" });
    expect((await testBalance("u")).nairaMinor).toBe(150n);
  });
});

describe("test funds are separate from real money", () => {
  it("the bills code never touches the money ledger or the stock positions", () => {
    for (const f of ["src/services/bills.ts", "src/services/testAccount.ts", "src/bot/bills.ts"]) {
      const src = fs.readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/from "@\/services\/(ledger|positions|treasury|stockOrders)"/);
    }
  });
});
