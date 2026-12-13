import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  createOnrampOrder: vi.fn(),
  checkCorridor: vi.fn(),
  applyRailEvent: vi.fn(async () => ({})),
  user: { id: "u1", name: "Ada Obi", phone: "2348000000000", currency: "NGN", profile: { firstName: "Ada", lastName: "Obi", birthDate: "1990-04-12" }, credentials: { bvn: "22212345678", nin: null } } as any,
}));

vi.mock("@/config", () => ({ config: { paycrest: { enabled: true, currencies: ["NGN", "KES", "GHS"], minUsd: 1 }, treasury: { address: "0x00000000000000000000000000000000000000aa" } } }));
vi.mock("@/db/prisma", () => ({ prisma: { user: { findUnique: vi.fn(async () => h.user) }, paymentIntent: { findUnique: vi.fn() } } }));
vi.mock("@/services/ledger", () => ({ ledger: { credit: vi.fn() } }));
vi.mock("@/rails/settlement", () => ({ applyRailEvent: h.applyRailEvent }));
vi.mock("@/services/treasury", () => ({ fromUsd: (usd: number) => usd }));
vi.mock("@/services/paycrestCorridors", async (orig) => ({ ...(await orig<any>()), checkCorridor: h.checkCorridor }));
vi.mock("@/services/paycrest", async (orig) => ({ ...(await orig<any>()), paycrest: { createOnrampOrder: h.createOnrampOrder } }));

import { startPaycrestTopup } from "@/services/paycrestTopup";
import { PaycrestError } from "@/services/paycrest";

const refundAccount = { institution: "GTBINGLA", accountIdentifier: "0123456789", accountName: "Ada Obi" };
const order = { id: "o1", status: "initiated", amount: "10", providerAccount: { institution: "X", accountIdentifier: "1", accountName: "P", amountToTransfer: "15000", currency: "NGN", validUntil: "2026-11-29T10:00:00Z" } };
const available = { status: "available", currency: "NGN", rate: 1500, estimatedUsdc: 10, providers: 1 };

beforeEach(() => {
  h.createOnrampOrder.mockReset().mockResolvedValue(order);
  h.checkCorridor.mockReset().mockResolvedValue(available);
  h.applyRailEvent.mockClear();
});

describe("startPaycrestTopup", () => {
  it("creates nothing when the corridor is down, and says why", async () => {
    h.checkCorridor.mockResolvedValue({ status: "unavailable", currency: "NGN", reason: "no_liquidity", message: "No liquidity right now." });
    const r = await startPaycrestTopup({ userId: "u1", amountFiat: 15000, refundAccount });
    expect(r).toEqual({ ok: false, reason: "corridor_down", message: "No liquidity right now.", detail: "no_liquidity" });
    expect(h.createOnrampOrder).not.toHaveBeenCalled();
    expect(h.applyRailEvent).not.toHaveBeenCalled();
  });

  it("refuses a currency that is not switched on, before asking Paycrest anything", async () => {
    const r = await startPaycrestTopup({ userId: "u1", amountFiat: 1000, currency: "UGX", refundAccount });
    expect(r).toMatchObject({ ok: false, reason: "unsupported_currency" });
    expect(h.checkCorridor).not.toHaveBeenCalled();
  });

  it("refuses an amount worth less than the USD minimum, naming the smallest in the payer's currency", async () => {
    h.checkCorridor.mockResolvedValue({ ...available, estimatedUsdc: 0.4 });
    const r: any = await startPaycrestTopup({ userId: "u1", amountFiat: 600, refundAccount });
    expect(r).toMatchObject({ ok: false, reason: "below_minimum" });
    expect(r.message).toMatch(/1,500/);
    expect(h.createOnrampOrder).not.toHaveBeenCalled();
  });

  it("goes ahead when availability is unknown (fail open)", async () => {
    h.checkCorridor.mockResolvedValue({ status: "unknown", currency: "NGN" });
    expect(await startPaycrestTopup({ userId: "u1", amountFiat: 15000, refundAccount })).toMatchObject({ ok: true });
  });

  it("starts an NGN order from the stored BVN, to the treasury on Base, and records the payment", async () => {
    const r: any = await startPaycrestTopup({ userId: "u1", amountFiat: 15000, refundAccount });
    expect(r).toMatchObject({ ok: true, currency: "NGN", order });
    expect(h.createOnrampOrder).toHaveBeenCalledWith(expect.objectContaining({
      currency: "NGN", country: "NG", amountFiat: 15000, recipient: "0x00000000000000000000000000000000000000aa", refundAccount,
      kyc: expect.objectContaining({ personDetails: expect.objectContaining({ fullName: "Ada Obi", idDocument: { type: "BVN", number: "22212345678", issuerCountry: "NG" } }) }),
    }));
    expect(h.applyRailEvent).toHaveBeenCalledWith(expect.objectContaining({ rail: "paycrest", kind: "topup", railRef: "o1", payload: expect.objectContaining({ currency: "NGN", amountFiat: 15000 }) }));
  });

  it("asks for what is missing by name, and does not call Paycrest for it", async () => {
    h.user = { ...h.user, profile: { ...h.user.profile, birthDate: null } };
    expect(await startPaycrestTopup({ userId: "u1", amountFiat: 15000, refundAccount })).toEqual({ ok: false, reason: "missing_kyc", missing: ["birthDate"] });
    h.user = { ...h.user, profile: { ...h.user.profile, birthDate: "1990-04-12" } };
    expect(await startPaycrestTopup({ userId: "u1", amountFiat: 5000, currency: "KES", refundAccount })).toEqual({ ok: false, reason: "missing_kyc", missing: ["idDocument", "phone"] });
    expect(h.createOnrampOrder).not.toHaveBeenCalled();
  });

  it("pays in the currency the user picked for their balance when none is given", async () => {
    h.user = { ...h.user, currency: "KES" };
    await startPaycrestTopup({ userId: "u1", amountFiat: 5000, refundAccount, phone: "+254712345678", idDocument: { type: "nationalID", number: "12345678", issuerCountry: "KE" } });
    expect(h.checkCorridor).toHaveBeenCalledWith("KES", 5000);
    expect(h.createOnrampOrder).toHaveBeenCalledWith(expect.objectContaining({ currency: "KES", country: "KE" }));
    h.user = { ...h.user, currency: null };
    await startPaycrestTopup({ userId: "u1", amountFiat: 15000, refundAccount });
    expect(h.createOnrampOrder).toHaveBeenLastCalledWith(expect.objectContaining({ currency: "NGN" }));
    h.user = { ...h.user, currency: "NGN" };
  });

  it("starts a Kenyan order with the client's document and phone", async () => {
    await startPaycrestTopup({ userId: "u1", amountFiat: 5000, currency: "kes", refundAccount, phone: "+254712345678", idDocument: { type: "nationalID", number: "12345678", issuerCountry: "KE" } });
    expect(h.createOnrampOrder).toHaveBeenCalledWith(expect.objectContaining({ currency: "KES", country: "KE", kyc: expect.objectContaining({ personDetails: expect.objectContaining({ contact: { phoneE164: "+254712345678" } }) }) }));
  });

  it("turns Paycrest refusing the order into a result, with nothing recorded", async () => {
    h.createOnrampOrder.mockRejectedValue(new PaycrestError("No provider available for this corridor", 503));
    expect(await startPaycrestTopup({ userId: "u1", amountFiat: 15000, refundAccount })).toMatchObject({ ok: false, reason: "unavailable" });
    h.createOnrampOrder.mockRejectedValue(new PaycrestError("Refund account name does not match the customer in source.kyc", 400));
    expect(await startPaycrestTopup({ userId: "u1", amountFiat: 15000, refundAccount })).toMatchObject({ ok: false, reason: "refused" });
    expect(h.applyRailEvent).not.toHaveBeenCalled();
  });
});
