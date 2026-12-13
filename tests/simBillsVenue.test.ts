import { describe, expect, it } from "vitest";
import { createSimBillsVenue } from "@/services/venues/simBills";

const tok = { address: "0x0", decimals: 6 };
const YEAR = 365 * 24 * 3600 * 1000;

describe("pilot naira bill venue", () => {
  it("grows at the yearly rate and sells back more than it cost", async () => {
    let t = 0;
    const v = createSimBillsVenue({ ratePercent: 18, epochMs: 0, now: () => t });
    const buy = await v.buy({ reference: "a", token: tok, usdcUnits: 1_000_000_000n, minTokenUnits: 0n });
    expect(buy).toMatchObject({ status: "filled", tokenUnits: 1_000_000_000n });
    t = YEAR;
    const q = await v.quoteSell(tok, 1_000_000_000n);
    expect(q.usdcUnits).toBe(1_180_000_000n);
  });
  it("is idempotent on the reference", async () => {
    const v = createSimBillsVenue({ ratePercent: 18, epochMs: 0, now: () => 0 });
    const a = await v.buy({ reference: "r", token: tok, usdcUnits: 5_000_000n, minTokenUnits: 0n });
    const b = await v.buy({ reference: "r", token: tok, usdcUnits: 5_000_000n, minTokenUnits: 0n });
    expect(b).toEqual(a);
    expect(await v.status("r")).toMatchObject({ state: "filled" });
    expect(await v.status("x")).toEqual({ state: "not_found" });
  });
});
