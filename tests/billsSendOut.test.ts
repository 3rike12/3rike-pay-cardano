import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent", bills: { minNgn: 100, ltvPercent: 50, loanRatePercent: 12, tbillUnit: "unit" } } }));
vi.mock("@/db/prisma", () => ({ prisma: {} }));
const S = vi.hoisted(() => ({ units: 0n, posts: [] as any[], chainOn: true, chainFails: false }));
vi.mock("@/services/testAccount", () => ({
  InsufficientTestFunds: class InsufficientTestFunds extends Error {},
  testBalance: async () => ({ nairaMinor: 0n, billUnits: S.units }),
  testPost: async (p: any) => {
    if (S.units + (p.billUnits ?? 0n) < 0n) { const { InsufficientTestFunds } = await import("@/services/testAccount"); throw new InsufficientTestFunds("no"); }
    S.units += p.billUnits ?? 0n; S.posts.push(p); return { duplicate: false };
  },
}));
vi.mock("@/services/tbillOnChain", () => ({
  deliverBills: async () => null,
  collectBills: async () => null,
  billsAddress: () => "addr_test1x",
  tbillChainEnabled: () => S.chainOn,
  sendBillsTo: async () => { if (S.chainFails) throw new Error("boom"); return "txhash"; },
}));
import { setBills, sendOut } from "@/services/bills";

const to = "addr_test1vqnjzxptrslrpavskaz3k0amkmwamn40w7gd5eh20v9cghstuflmk";
beforeEach(() => { S.units = 5_000_000n; S.posts.length = 0; S.chainOn = true; S.chainFails = false; setBills({ venue: {} as any, token: { address: "x", decimals: 6 } }); });

describe("sending tNGN to a Cardano wallet", () => {
  it("debits the holding and returns the tx", async () => {
    expect(await sendOut({ reference: "r1", userId: "u", units: 2_000_000n, to })).toBe("txhash");
    expect(S.units).toBe(3_000_000n);
  });
  it("gives the tNGN back when the chain refuses", async () => {
    S.chainFails = true;
    await expect(sendOut({ reference: "r2", userId: "u", units: 2_000_000n, to })).rejects.toThrow(/still with you/);
    expect(S.units).toBe(5_000_000n);
  });
  it("refuses more than they hold, a bad address, and chain off", async () => {
    await expect(sendOut({ reference: "r3", userId: "u", units: 9_000_000n, to })).rejects.toThrow(/much/);
    await expect(sendOut({ reference: "r4", userId: "u", units: 1n, to: "0xabc" })).rejects.toThrow(/Cardano address/);
    S.chainOn = false;
    await expect(sendOut({ reference: "r5", userId: "u", units: 1n, to })).rejects.toThrow(/switched on/);
    expect(S.units).toBe(5_000_000n);
  });
});
