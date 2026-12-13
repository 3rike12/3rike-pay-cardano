import type { BuyQuote, SellQuote, StockVenue, VenueResult, VenueStatus, VenueToken } from "@/services/stockVenue";

// ============================================
// Pilot naira T-bill venue (hackathon): no chain, no broker.
// One bill is worth ₦1.00 at the start and grows at a fixed yearly rate, like a discount bill rolling over.
// Prices are a pure function of the clock, so every quote is consistent. Test money only (see bills.ts).
// ============================================

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const ONE = 1_000_000n;

export function createSimBillsVenue(opts: { ratePercent: number; epochMs: number; now?: () => number }): StockVenue {
  const now = opts.now ?? Date.now;
  const done = new Map<string, VenueStatus>();
  /** naira (as 6-decimal units) per whole bill, right now. */
  const price = () => {
    const years = Math.max(0, now() - opts.epochMs) / YEAR_MS;
    return BigInt(Math.round((1 + (opts.ratePercent / 100) * years) * 1e6));
  };
  const remember = (ref: string, r: VenueResult): VenueResult => {
    done.set(ref, r.status === "filled" ? { state: "filled", tokenUnits: r.tokenUnits, usdcUnits: r.usdcUnits } : { state: "rejected", reason: r.reason });
    return r;
  };
  return {
    id: "sim-bills",
    async quoteBuy(_t: VenueToken, payUnits: bigint): Promise<BuyQuote> {
      return { tokenUnits: (payUnits * ONE) / price(), priceImpactBps: 0 };
    },
    async quoteSell(_t: VenueToken, units: bigint): Promise<SellQuote> {
      return { usdcUnits: (units * price()) / ONE, priceImpactBps: 0 };
    },
    async buy(req): Promise<VenueResult> {
      const seen = done.get(req.reference);
      if (seen?.state === "filled") return { status: "filled", tokenUnits: seen.tokenUnits, usdcUnits: seen.usdcUnits };
      const tokenUnits = (req.usdcUnits * ONE) / price();
      if (tokenUnits < req.minTokenUnits) return remember(req.reference, { status: "rejected", reason: "price moved" });
      return remember(req.reference, { status: "filled", tokenUnits, usdcUnits: req.usdcUnits });
    },
    async sell(req): Promise<VenueResult> {
      const seen = done.get(req.reference);
      if (seen?.state === "filled") return { status: "filled", tokenUnits: seen.tokenUnits, usdcUnits: seen.usdcUnits };
      const usdcUnits = (req.tokenUnits * price()) / ONE;
      if (usdcUnits < req.minUsdcUnits) return remember(req.reference, { status: "rejected", reason: "price moved" });
      return remember(req.reference, { status: "filled", tokenUnits: req.tokenUnits, usdcUnits });
    },
    async status(reference: string): Promise<VenueStatus> {
      return done.get(reference) ?? { state: "not_found" };
    },
  };
}
