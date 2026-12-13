import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent" } }));
vi.mock("@/utils/idempotency", () => ({
  acquireLock: async () => ({ release: async () => {} }),
  withIdempotencyKey: async (_k: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/db/prisma", async () => {
  const { makePositionDb } = await import("./helpers/fakePositionDb");
  const db: any = makePositionDb();
  // A small in-memory PendingGift table beside the positions.
  const rows: any[] = [];
  let n = 0;
  const match = (r: any, w: any): boolean =>
    Object.entries(w).every(([k, v]: [string, any]) => {
      if (k === "OR") return v.some((o: any) => match(r, o));
      if (v && typeof v === "object" && !(v instanceof Date)) {
        if ("gte" in v) return r[k] >= v.gte;
        if ("lt" in v) return r[k] < v.lt;
      }
      return r[k] === v;
    });
  db.pendingGift = {
    rows,
    findUnique: async ({ where }: any) => rows.find((r) => r.reference === where.reference) ?? null,
    count: async ({ where }: any) => rows.filter((r) => match(r, where)).length,
    create: async ({ data }: any) => {
      const row = { id: `g${++n}`, status: "pending", settledAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
      rows.push(row);
      return row;
    },
    findMany: async ({ where, take }: any) => rows.filter((r) => match(r, where)).slice(0, take ?? 1000).map((r) => ({ ...r })),
    updateMany: async ({ where, data }: any) => {
      const hit = rows.filter((r) => match(r, where));
      for (const r of hit) Object.assign(r, data, { updatedAt: new Date() });
      return { count: hit.length };
    },
  };
  const reset = db.reset.bind(db);
  db.reset = () => { reset(); rows.length = 0; };
  return { __db: db, prisma: db };
});
const db = ((await import("@/db/prisma")) as any).__db;

import { claimPendingGifts, GiftRefused, holdGift, NEW_MEMBER_GIFTS_PER_DAY, returnUndeliverableGifts, sweepGifts } from "@/services/pendingGifts";
import { positions } from "@/services/positions";

const TSLA = "0xb20000000000000000000016e38fd364d271ba28";
const ONE = 100_000_000n;
const base = { fromUserId: "ada", toPhone: "08033059673", tokenAddress: TSLA, units: ONE, anonymous: false, senderName: "Ada" };

beforeEach(async () => {
  db.reset();
  await positions.credit({ userId: "ada", tokenAddress: TSLA, units: 5n * ONE, reference: "buy" });
});

describe("holding a gift for someone not on 3riKE", () => {
  it("takes the shares from the sender and keeps a row for the number", async () => {
    await holdGift({ ...base, reference: "g1" });
    expect(await positions.get("ada", TSLA)).toBe(4n * ONE);
    expect(db.pendingGift.rows[0]).toMatchObject({ toKey: "2348033059673", status: "pending", units: ONE });
  });
  it("holding the same gift twice takes the shares once", async () => {
    await holdGift({ ...base, reference: "g1" });
    await holdGift({ ...base, reference: "g1" });
    expect(await positions.get("ada", TSLA)).toBe(4n * ONE);
    expect(db.pendingGift.rows).toHaveLength(1);
  });
  it("refuses more than the daily limit of gifts to new numbers", async () => {
    for (let i = 0; i < NEW_MEMBER_GIFTS_PER_DAY; i++) await holdGift({ ...base, reference: `g${i}`, units: 1n });
    await expect(holdGift({ ...base, reference: "extra", units: 1n })).rejects.toBeInstanceOf(GiftRefused);
  });
  it("cannot hold more than the sender has, and holds nothing", async () => {
    await expect(holdGift({ ...base, reference: "big", units: 9n * ONE })).rejects.toThrow(/Insufficient/);
    expect(db.pendingGift.rows).toHaveLength(0);
  });
});

describe("handing it over when they message us", () => {
  it("credits the friend, once, whichever way the number is written", async () => {
    await holdGift({ ...base, reference: "g1" });
    const got = await claimPendingGifts({ id: "kemi", phone: "2348033059673" });
    expect(got).toHaveLength(1);
    expect(await positions.get("kemi", TSLA)).toBe(ONE);
    expect(db.pendingGift.rows[0].status).toBe("claimed");
    expect(await claimPendingGifts({ id: "kemi", phone: "08033059673" })).toEqual([]);
    expect(await positions.get("kemi", TSLA)).toBe(ONE);
  });
  it("two messages at once still credit it once", async () => {
    await holdGift({ ...base, reference: "g1" });
    const [a, b] = await Promise.all([claimPendingGifts({ id: "kemi", phone: "08033059673" }), claimPendingGifts({ id: "kemi", phone: "08033059673" })]);
    expect(a.length + b.length).toBe(1);
    expect(await positions.get("kemi", TSLA)).toBe(ONE);
  });
  it("a different number gets nothing", async () => {
    await holdGift({ ...base, reference: "g1" });
    expect(await claimPendingGifts({ id: "tunde", phone: "08011112222" })).toEqual([]);
    expect(await positions.get("tunde", TSLA)).toBe(0n);
  });
  it("finishes a claim a crash left half done", async () => {
    await holdGift({ ...base, reference: "g1" });
    db.pendingGift.rows[0].status = "claiming";
    db.pendingGift.rows[0].updatedAt = new Date(Date.now() - 10 * 60_000);
    expect(await claimPendingGifts({ id: "kemi", phone: "08033059673" })).toHaveLength(1);
    expect(await positions.get("kemi", TSLA)).toBe(ONE);
  });
});

describe("a gift nobody claims", () => {
  it("goes back to the sender after 30 days, and then cannot be claimed", async () => {
    await holdGift({ ...base, reference: "g1" }, Date.now() - 31 * 24 * 3600_000);
    const back = await sweepGifts();
    expect(back).toHaveLength(1);
    expect(await positions.get("ada", TSLA)).toBe(5n * ONE);
    expect(await claimPendingGifts({ id: "kemi", phone: "08033059673" })).toEqual([]);
    expect(await positions.get("kemi", TSLA)).toBe(0n);
  });
  it("is left alone before then", async () => {
    await holdGift({ ...base, reference: "g1" });
    expect(await sweepGifts()).toEqual([]);
    expect(await positions.get("ada", TSLA)).toBe(4n * ONE);
  });
  it("a sweep sends it back only once", async () => {
    await holdGift({ ...base, reference: "g1" }, Date.now() - 31 * 24 * 3600_000);
    await sweepGifts();
    expect(await sweepGifts()).toEqual([]);
    expect(await positions.get("ada", TSLA)).toBe(5n * ONE);
  });
});

describe("a number that is not on WhatsApp", () => {
  it("gives a fresh gift straight back to the sender, once", async () => {
    await holdGift({ ...base, reference: "u1" });
    expect(await positions.get("ada", TSLA)).toBe(4n * ONE);
    const back = await returnUndeliverableGifts("2348033059673");
    expect(back.map((g) => g.fromUserId)).toEqual(["ada"]);
    expect(await positions.get("ada", TSLA)).toBe(5n * ONE);
    expect(await returnUndeliverableGifts("2348033059673")).toEqual([]);
    expect(await positions.get("ada", TSLA)).toBe(5n * ONE);
  });
  it("leaves old gifts and other numbers alone", async () => {
    await holdGift({ ...base, reference: "u2" });
    expect(await returnUndeliverableGifts("2349999999999")).toEqual([]);
    expect(await returnUndeliverableGifts("2348033059673", Date.now() + 60 * 60_000)).toEqual([]);
    expect(await positions.get("ada", TSLA)).toBe(4n * ONE);
  });
});
