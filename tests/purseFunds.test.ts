import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", bills: { ltvPercent: 50, loanRatePercent: 12 }, purse: { yieldPercent: 12 } }));
vi.mock("@/config", () => ({ config: cfg }));

const W = vi.hoisted(() => {
  const cash = new Map<string, bigint>();
  const seen = new Set<string>();
  const users: any[] = [];
  const t: Record<string, any[]> = { purse: [], purseMember: [], purseProposal: [], purseVote: [], purseLoan: [] };
  let id = 0;
  const match = (r: any, w: any): boolean => Object.entries(w).every(([k, v]: [string, any]) => (v instanceof Date ? +r[k] === +v : r[k] === v));
  const apply = (r: any, data: any) => { for (const [k, v] of Object.entries<any>(data)) r[k] = v && typeof v === "object" && "increment" in v ? r[k] + v.increment : v; };
  const table = (name: string, defaults: any, uniq: string[] = []) => ({
    create: async ({ data }: any) => {
      for (const u of uniq) if (t[name].some((r) => r[u] === data[u])) throw Object.assign(new Error("dup"), { code: "P2002" });
      if (name === "purseVote" && t[name].some((r) => r.proposalId === data.proposalId && r.userId === data.userId)) throw Object.assign(new Error("dup"), { code: "P2002" });
      const r = { id: `${name}${++id}`, ...defaults, ...data }; t[name].push(r); return r;
    },
    findUnique: async ({ where, include }: any) => { const r = t[name].find((x) => match(x, where)); return r && include ? { ...r, members: t.purseMember.filter((m) => m.purseId === r.id) } : r ?? null; },
    findMany: async ({ where }: any) => t[name].filter((r) => match(r, where)),
    findFirst: async ({ where }: any) => t[name].find((r) => match(r, where)) ?? null,
    updateMany: async ({ where, data }: any) => { const hit = t[name].filter((r) => match(r, where)); hit.forEach((r) => apply(r, data)); return { count: hit.length }; },
  });
  return {
    cash, seen, users, t,
    prisma: {
      user: { findUnique: async ({ where }: any) => users.find((u) => match(u, where)) ?? null },
      purse: table("purse", { state: "active" }), purseMember: table("purseMember", {}),
      purseProposal: table("purseProposal", { status: "open" }, ["code"]), purseVote: table("purseVote", {}), purseLoan: table("purseLoan", { status: "open", openedAt: new Date() }),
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
    W.cash.set(p.userId, next); W.seen.add(p.key); return { duplicate: false };
  },
}));

import * as funds from "@/services/purseFunds";

const N = (n: number) => BigInt(n * 100);
const T0 = new Date("2026-01-01T00:00:00Z");
const YEAR = 365 * 24 * 3600 * 1000;

beforeEach(() => {
  W.cash.clear(); W.seen.clear(); W.users.length = 0;
  for (const k of Object.keys(W.t)) W.t[k].length = 0;
  W.users.push({ id: "a", phone: "+2341" }, { id: "b", phone: "+2342" }, { id: "c", phone: "+2343" }, { id: "z", phone: "+2349" });
  // an open purse of three, each put in 5000: pool 15000, majority = 2
  W.t.purse.push({ id: "p1", name: "Trip", creatorId: "a", threshold: 2, contribution: N(5000), state: "active", poolKobo: N(15000), rateBps: 1200, accruedAt: T0 });
  for (const u of ["a", "b", "c"]) W.t.purseMember.push({ id: `m${u}`, purseId: "p1", userId: u, phone: `+234${u}`, status: "approved", lockedKobo: N(5000) });
  for (const u of ["a", "b", "c", "z"]) W.cash.set(u, N(1000));
});

describe("yield", () => {
  it("adds simple yearly yield to the pool, once per moment", async () => {
    const later = new Date(T0.getTime() + YEAR);
    await funds.accrue("p1", later);
    expect(W.t.purse[0].poolKobo).toBe(N(16800)); // +12% of 15000
    await funds.accrue("p1", later);
    expect(W.t.purse[0].poolKobo).toBe(N(16800));
  });
});

describe("spending", () => {
  const spend = (extra: any = {}) => funds.propose({ purseId: "p1", proposerId: "a", kind: "spend", amount: N(3000), destination: "member", toPhone: "+2349", now: T0, ...extra });
  it("runs when a majority approves, and pays the person", async () => {
    const { proposal, notify } = await spend();
    expect(notify.map((n) => n.userId).sort()).toEqual(["b", "c"]);
    expect(W.t.purse[0].poolKobo).toBe(N(15000));
    const r = await funds.vote({ code: proposal.code, userId: "b", approve: true, now: T0 });
    expect(r.outcome).toBe("executed");
    expect(W.t.purse[0].poolKobo).toBe(N(12000));
    expect(W.cash.get("z")).toBe(N(4000));
  });
  it("one approval is not enough, and a vote counts once", async () => {
    const { proposal } = await spend();
    expect(await funds.vote({ code: proposal.code, userId: "a", approve: true, now: T0 })).toEqual({ outcome: "ignored" });
    expect(W.t.purse[0].poolKobo).toBe(N(15000));
  });
  it("is rejected once it can no longer reach a majority", async () => {
    const { proposal } = await spend();
    expect((await funds.vote({ code: proposal.code, userId: "b", approve: false, now: T0 })).outcome).toBe("recorded");
    expect((await funds.vote({ code: proposal.code, userId: "c", approve: false, now: T0 })).outcome).toBe("rejected");
    expect(W.t.purse[0].poolKobo).toBe(N(15000));
    expect(W.cash.get("z")).toBe(N(1000));
  });
  it("to a wallet or to fiat takes the money out of the pool and credits nobody", async () => {
    const { proposal } = await funds.propose({ purseId: "p1", proposerId: "a", kind: "spend", amount: N(2000), destination: "wallet", toAddress: "addr_test1vqnjzxptrslrpavskaz3k0amkmwamn40w7gd5eh20v9cghstuflmk", now: T0 });
    await funds.vote({ code: proposal.code, userId: "c", approve: true, now: T0 });
    expect(W.t.purse[0].poolKobo).toBe(N(13000));
    expect(W.cash.get("z")).toBe(N(1000));
  });
  it("refuses more than the pool holds, strangers, non-members and bad addresses", async () => {
    await expect(spend({ amount: N(99999) })).rejects.toThrow(/doesn't have that much/);
    await expect(spend({ toPhone: "+2340000" })).rejects.toThrow(/can't find that person/);
    await expect(funds.propose({ purseId: "p1", proposerId: "z", kind: "spend", amount: N(1), destination: "fiat", now: T0 })).rejects.toThrow(/not in that purse/);
    await expect(funds.propose({ purseId: "p1", proposerId: "a", kind: "spend", amount: N(1), destination: "wallet", toAddress: "nope", now: T0 })).rejects.toThrow(/wallet address/);
  });
});

describe("borrowing", () => {
  it("a member may borrow up to half of their share, and pays it back with interest", async () => {
    const s = await funds.standing("p1", "a", T0);
    expect(s.shareKobo).toBe(N(5000));
    expect(s.borrowLimitKobo).toBe(N(2500));
    await expect(funds.propose({ purseId: "p1", proposerId: "a", kind: "loan", amount: N(2501), now: T0 })).rejects.toThrow(/borrow up to/);
    const { proposal } = await funds.propose({ purseId: "p1", proposerId: "a", kind: "loan", amount: N(2000), now: T0 });
    const r = await funds.vote({ code: proposal.code, userId: "b", approve: true, now: T0 });
    expect(r.outcome).toBe("executed");
    expect(W.cash.get("a")).toBe(N(3000));
    expect(W.t.purse[0].poolKobo).toBe(N(13000));
    // their share still counts the money lent out; the limit shrinks by what they owe
    const s2 = await funds.standing("p1", "a", T0);
    expect(s2.shareKobo).toBe(N(5000));
    expect(s2.borrowLimitKobo).toBe(N(500));
    // a year on: owes 2000 + 12% = 2240
    W.cash.set("a", N(5000));
    const paid = await funds.repayLoan({ purseId: "p1", userId: "a", now: new Date(T0.getTime() + YEAR) });
    expect(paid).toEqual({ paid: N(2240), interest: N(240) });
    expect(W.cash.get("a")).toBe(N(2760));
    expect(W.t.purseLoan[0].status).toBe("repaid");
    expect(await funds.repayLoan({ purseId: "p1", userId: "a" })).toBeNull();
  });
  it("cannot repay without the test naira", async () => {
    const { proposal } = await funds.propose({ purseId: "p1", proposerId: "a", kind: "loan", amount: N(2000), now: T0 });
    await funds.vote({ code: proposal.code, userId: "b", approve: true, now: T0 });
    W.cash.set("a", 0n);
    await expect(funds.repayLoan({ purseId: "p1", userId: "a", now: T0 })).rejects.toThrow(/don't have enough/);
    expect(W.t.purseLoan[0].status).toBe("open");
  });
});

describe("claiming an overdue loan", () => {
  const lend = async () => {
    const { proposal } = await funds.propose({ purseId: "p1", proposerId: "a", kind: "loan", amount: N(2000), now: T0 });
    await funds.vote({ code: proposal.code, userId: "b", approve: true, now: T0 });
  };
  const DAY = 86_400_000;

  it("refuses while nothing is overdue", async () => {
    await lend();
    await expect(funds.propose({ purseId: "p1", proposerId: "b", kind: "claim", amount: 0n, now: new Date(T0.getTime() + 5 * DAY) })).rejects.toThrow(/overdue/);
  });

  it("the members vote, then the loan closes and the borrower's share pays for it", async () => {
    await lend();
    const late = new Date(T0.getTime() + 40 * DAY);
    const { proposal } = await funds.propose({ purseId: "p1", proposerId: "b", kind: "claim", amount: 0n, now: late });
    await expect(funds.propose({ purseId: "p1", proposerId: "c", kind: "claim", amount: 0n, now: late })).rejects.toThrow(/already/);
    const r = await funds.vote({ code: proposal.code, userId: "c", approve: true, now: late });
    expect(r.outcome).toBe("executed");
    expect(W.t.purseLoan[0].status).toBe("claimed");
    expect(W.t.purseMember.find((m: any) => m.userId === "a").lockedKobo).toBe(N(5000) - N(4000)); // collateral = principal / 50%
    expect(await funds.repayLoan({ purseId: "p1", userId: "a", now: late })).toBeNull(); // nothing left to repay
  });
});
