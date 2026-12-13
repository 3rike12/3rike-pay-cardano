import { describe, it, expect, vi, beforeEach } from "vitest";

const W = vi.hoisted(() => {
  const jobs: any[] = [];
  let n = 0;
  const key = (w: any) => w.kind_refId;
  const prisma = {
    chainJob: {
      upsert: async ({ where, create }: any) => {
        let j = jobs.find((x) => x.kind === key(where).kind && x.refId === key(where).refId);
        if (!j) { j = { id: `j${++n}`, status: "pending", attempts: 0, lastError: null, txHash: null, nextAt: new Date(0), createdAt: new Date(n), ...create }; jobs.push(j); }
        return { ...j };
      },
      updateMany: async ({ where, data }: any) => {
        const hit = jobs.filter((j) => j.id === where.id && j.status === where.status && j.attempts === where.attempts);
        hit.forEach((j) => Object.assign(j, data));
        return { count: hit.length };
      },
      update: async ({ where, data }: any) => { const j = jobs.find((x) => x.id === where.id); Object.assign(j, data); return j; },
      findMany: async ({ where }: any) => jobs.filter((j) => j.status === where.status && +j.nextAt <= +where.nextAt.lte),
    },
  };
  return { jobs, prisma };
});
vi.mock("@/db/prisma", () => ({ prisma: W.prisma }));
vi.mock("@/utils/logger", () => ({ logger: { error: () => undefined, info: () => undefined, warn: () => undefined } }));

import { runJob, retryDue, registerHandler, backoffMs, MAX_ATTEMPTS } from "@/services/chainOutbox";

beforeEach(() => { W.jobs.length = 0; });

describe("chain outbox", () => {
  it("records the tx hash and never runs a finished job again", async () => {
    const h = vi.fn().mockResolvedValue("tx1");
    registerHandler("lock", h);
    expect(await runJob("lock", "p1")).toBe("tx1");
    expect(await runJob("lock", "p1")).toBe("tx1");
    expect(h).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed job pending with a wait, then retries it and finishes", async () => {
    const h = vi.fn().mockRejectedValueOnce(new Error("node down")).mockResolvedValue("tx2");
    registerHandler("spend", h);
    expect(await runJob("spend", "x")).toBeNull();
    expect(W.jobs[0]).toMatchObject({ status: "pending", attempts: 1, lastError: "node down" });
    expect(await retryDue(new Date())).toBe(0); // still waiting
    expect(await retryDue(new Date(Date.now() + 60_000))).toBe(1);
    expect(W.jobs[0]).toMatchObject({ status: "done", txHash: "tx2" });
  });

  it("gives up after too many failures", async () => {
    registerHandler("loan", vi.fn().mockRejectedValue(new Error("nope")));
    for (let i = 0; i < MAX_ATTEMPTS; i++) { await runJob("loan", "l1"); W.jobs[0].nextAt = new Date(0); }
    expect(W.jobs[0].status).toBe("failed");
    expect(await runJob("loan", "l1")).toBeNull();
  });

  it("waits longer after each failure, up to an hour", () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(20)).toBe(3_600_000);
  });
});
