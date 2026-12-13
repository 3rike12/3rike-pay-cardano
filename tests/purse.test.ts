import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent" }));
vi.mock("@/config", () => ({ config: cfg }));

const W = vi.hoisted(() => {
  const cash = new Map<string, bigint>();
  const seen = new Set<string>();
  const purses: any[] = [];
  const members: any[] = [];
  const users: any[] = [];
  let id = 0;
  const match = (r: any, w: any): boolean => Object.entries(w).every(([k, v]) => r[k] === v);
  const purseRow = (r: any) => ({ ...r, members: members.filter((m) => m.purseId === r.id) });
  return {
    cash, seen, purses, members, users,
    prisma: {
      user: { findUnique: async ({ where }: any) => users.find((u) => match(u, where)) ?? null },
      purse: {
        create: async ({ data, include }: any) => {
          const { members: ms, ...rest } = data;
          const row = { updatedAt: new Date(), chainAddress: null, state: "pending", ...rest };
          purses.push(row);
          for (const m of ms.create) members.push({ id: `m${++id}`, status: "invited", lockedKobo: 0n, respondedAt: null, purseId: row.id, ...m });
          return include ? purseRow(row) : row;
        },
        findUnique: async ({ where }: any) => { const r = purses.find((p) => match(p, { id: where.id })); return r ? purseRow(r) : null; },
        updateMany: async ({ where, data }: any) => { const hit = purses.filter((r) => match(r, where)); hit.forEach((r) => Object.assign(r, data)); return { count: hit.length }; },
      },
      purseMember: {
        findMany: async ({ where }: any) => members.filter((m) => match(m, where)),
        updateMany: async ({ where, data }: any) => { const hit = members.filter((r) => match(r, where)); hit.forEach((r) => Object.assign(r, data)); return { count: hit.length }; },
      },
    },
  };
});
vi.mock("@/db/prisma", () => ({ prisma: W.prisma }));
vi.mock("@/services/stockGifts", () => ({ findUserByPhone: async (p: string) => W.users.find((u) => u.phone === p) ?? null }));
vi.mock("@/services/testAccount", () => ({
  InsufficientTestFunds: class InsufficientTestFunds extends Error {},
  testPost: async (p: any) => {
    if (W.seen.has(p.key)) return { duplicate: true };
    const next = (W.cash.get(p.userId) ?? 0n) + (p.nairaMinor ?? 0n);
    if (next < 0n) { const { InsufficientTestFunds } = await import("@/services/testAccount"); throw new InsufficientTestFunds("no"); }
    W.cash.set(p.userId, next); W.seen.add(p.key);
    return { duplicate: false };
  },
}));

import * as purse from "@/services/purse";

const NAIRA = (n: number) => BigInt(n * 100);
beforeEach(() => {
  W.cash.clear(); W.seen.clear(); W.purses.length = 0; W.members.length = 0; W.users.length = 0;
  W.users.push({ id: "a", phone: "+2348000000001" }, { id: "b", phone: "+2348000000002" }, { id: "c", phone: "+2348000000003" });
  for (const u of ["a", "b", "c"]) W.cash.set(u, NAIRA(10_000));
});

const start = () => purse.createPurse({ creatorId: "a", name: "Trip", memberPhones: ["+2348000000002", "+2348000000003"], contributionNaira: 5000 });

describe("purses", () => {
  it("locks the creator's share and invites the others", async () => {
    const { purse: p, invited } = await start();
    expect(p.state).toBe("pending");
    expect(invited.map((i) => i.userId).sort()).toEqual(["b", "c"]);
    expect(W.cash.get("a")).toBe(NAIRA(5000));
    expect(p.threshold).toBe(2);
  });
  it("opens only when everyone has approved, locking each share", async () => {
    const { purse: p } = await start();
    const r1 = await purse.respond({ userId: "b", purseId: p.id, approve: true });
    expect(r1).toMatchObject({ outcome: "approved", activated: false });
    expect(W.cash.get("b")).toBe(NAIRA(5000));
    const r2 = await purse.respond({ userId: "c", purseId: p.id, approve: true });
    expect(r2).toMatchObject({ outcome: "approved", activated: true });
    expect((r2 as any).purse.total).toBe(NAIRA(15000));
    expect((r2 as any).purse.state).toBe("active");
  });
  it("one decline cancels it and gives every locked share back", async () => {
    const { purse: p } = await start();
    await purse.respond({ userId: "b", purseId: p.id, approve: true });
    const r = await purse.respond({ userId: "c", purseId: p.id, approve: false });
    expect(r.outcome).toBe("declined");
    for (const u of ["a", "b", "c"]) expect(W.cash.get(u)).toBe(NAIRA(10_000));
    expect(W.purses[0].state).toBe("cancelled");
  });
  it("answering twice changes nothing twice", async () => {
    const { purse: p } = await start();
    await purse.respond({ userId: "b", purseId: p.id, approve: true });
    expect(await purse.respond({ userId: "b", purseId: p.id, approve: true })).toEqual({ outcome: "ignored" });
    expect(W.cash.get("b")).toBe(NAIRA(5000));
  });
  it("an approval without enough test naira is refused and stays open to answer", async () => {
    const { purse: p } = await start();
    W.cash.set("b", NAIRA(100));
    await expect(purse.respond({ userId: "b", purseId: p.id, approve: true })).rejects.toThrow(/enough test naira/);
    expect(W.members.find((m) => m.userId === "b").status).toBe("invited");
    expect(W.cash.get("b")).toBe(NAIRA(100));
  });
  it("refuses people who are not on 3riKE, and a creator who cannot afford their share", async () => {
    await expect(purse.createPurse({ creatorId: "a", name: "X", memberPhones: ["+2349999999999"], contributionNaira: 10 })).rejects.toThrow(/isn't on 3riKE/);
    W.cash.set("a", 0n);
    await expect(start()).rejects.toThrow(/enough test naira/);
    expect(W.purses.length).toBe(0);
  });
  it("the creator can cancel while it is pending, and not after it opens", async () => {
    const { purse: p } = await start();
    expect(await purse.cancelPurse({ userId: "b", purseId: p.id })).toBe(false);
    expect(await purse.cancelPurse({ userId: "a", purseId: p.id })).toBe(true);
    expect(W.cash.get("a")).toBe(NAIRA(10_000));
    const q = await start();
    await purse.respond({ userId: "b", purseId: q.purse.id, approve: true });
    await purse.respond({ userId: "c", purseId: q.purse.id, approve: true });
    expect(await purse.cancelPurse({ userId: "a", purseId: q.purse.id })).toBe(false);
  });
});
