import { describe, it, expect, vi, beforeEach } from "vitest";

const intent = { reference: "pcr_1", rail: "paycrest", userId: "u1", railRef: "o1", state: "awaiting_funds" };
const { credit, applyRailEvent, state } = vi.hoisted(() => ({ credit: vi.fn(async (..._a: any[]) => ({})), applyRailEvent: vi.fn(), state: { found: null as any } }));

vi.mock("@/db/prisma", () => ({
  prisma: {
    paymentIntent: { findUnique: vi.fn(async () => state.found) },
    user: { findUnique: vi.fn(async () => ({ id: "u1", phone: "2348000000000", currency: "NGN" })) },
  },
}));
vi.mock("@/services/ledger", () => ({ ledger: { credit } }));
vi.mock("@/rails/settlement", () => ({ applyRailEvent }));
vi.mock("@/services/treasury", () => ({ fromUsd: (usd: number, c: string) => usd * (c === "NGN" ? 1500 : 1) }));

import { applyPaycrestWebhook } from "@/services/paycrestTopup";

const settled = { event: "payment_order.settled", data: { id: "o1", direction: "onramp", reference: "pcr_1", amount: "10.5", txHash: "0xabc" } };

/** A stand-in for the state machine: runs `post` for an advance, nothing for a duplicate. */
const advance = (to: string) => async (p: any) => {
  await p.post?.({ kind: "advance", from: "awaiting_funds", to });
  return { intentId: "i1", state: to, move: { kind: "advance", from: "awaiting_funds", to } };
};

beforeEach(() => {
  credit.mockClear();
  applyRailEvent.mockReset();
  state.found = intent;
});

describe("applyPaycrestWebhook", () => {
  it("credits the balance once, in the user's currency, with an idempotency key tied to our reference", async () => {
    applyRailEvent.mockImplementation(advance("settled"));
    const r = await applyPaycrestWebhook(settled);
    expect(credit).toHaveBeenCalledTimes(1);
    expect(credit).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", amount: 15750, currency: "NGN", reference: "pcr_1", idempotencyKey: "paycrest-credit:pcr_1" }));
    expect(r).toMatchObject({ status: "applied", state: "settled", phone: "2348000000000" });
    expect((r as any).notify).toMatch(/Money received/);
  });

  it("credits nothing for a repeat of the same report", async () => {
    applyRailEvent.mockResolvedValue({ intentId: "i1", state: "settled", move: { kind: "duplicate", state: "settled" } });
    expect(await applyPaycrestWebhook(settled)).toEqual({ status: "duplicate" });
    expect(credit).not.toHaveBeenCalled();
  });

  it("credits nothing for a refund, an expiry or a processing update", async () => {
    for (const [event, to] of [["payment_order.refunded", "refunded"], ["payment_order.expired", "expired"], ["payment_order.validated", "processing"]] as const) {
      applyRailEvent.mockImplementation(advance(to));
      await applyPaycrestWebhook({ ...settled, event });
    }
    expect(credit).not.toHaveBeenCalled();
  });

  it("refuses to credit a settled report with no usable amount, so Paycrest retries", async () => {
    applyRailEvent.mockImplementation(advance("settled"));
    await expect(applyPaycrestWebhook({ ...settled, data: { ...settled.data, amount: "0" } })).rejects.toThrow(/no usable amount/);
    expect(credit).not.toHaveBeenCalled();
  });

  it("ignores unknown references, other directions and a mismatched order id", async () => {
    state.found = null;
    expect(await applyPaycrestWebhook(settled)).toMatchObject({ status: "ignored" });
    state.found = intent;
    expect(await applyPaycrestWebhook({ ...settled, data: { ...settled.data, direction: "offramp" } })).toMatchObject({ status: "ignored" });
    expect(await applyPaycrestWebhook({ ...settled, data: { ...settled.data, id: "someone-else" } })).toMatchObject({ status: "ignored" });
    expect(applyRailEvent).not.toHaveBeenCalled();
    expect(credit).not.toHaveBeenCalled();
  });

  it("tells the person about a compliance hold without changing the payment", async () => {
    const r: any = await applyPaycrestWebhook({ ...settled, event: "payment_order.compliance_hold" });
    expect(r.status).toBe("applied");
    expect(r.notify).toMatch(/don't need to pay again/);
    expect(applyRailEvent).not.toHaveBeenCalled();
    expect(credit).not.toHaveBeenCalled();
  });
});
