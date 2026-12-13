import { config } from "@/config";
import { createLogger } from "@/utils/logger";
import { paycrest } from "@/services/paycrest";

const logger = createLogger("paycrest-corridors");

// ============================================
// Which countries we can take money from, and whether each one works RIGHT NOW
//
// Paycrest serves seven fiat corridors. A corridor can be down at any moment (a bank or mobile-money
// network having trouble, or no provider funded with USDC), so before an order is created we look at the
// live market book and say so plainly, instead of letting the person pay into a dead end.
//
// The check fails OPEN: if Paycrest cannot be reached, or answers in a shape we do not recognise, the
// answer is "unknown" and the order may go ahead. Creating an order that cannot be served returns an error
// and creates nothing, so letting it try costs nothing, while wrongly refusing everyone would stop all top-ups.
// ============================================

export interface Corridor {
  currency: string;
  country: string;
  name: string;
  /** How the payer's money moves: a bank transfer, mobile money, or both. */
  channels: Array<"bank" | "mobile">;
  /** NGN and KES have documented KYC rules; the rest take a client-supplied ID document and are untested. */
  kycDocumented: boolean;
}

export const CORRIDORS: Corridor[] = [
  { currency: "NGN", country: "NG", name: "Nigeria", channels: ["bank", "mobile"], kycDocumented: true },
  { currency: "KES", country: "KE", name: "Kenya", channels: ["bank", "mobile"], kycDocumented: true },
  { currency: "UGX", country: "UG", name: "Uganda", channels: ["bank", "mobile"], kycDocumented: false },
  { currency: "TZS", country: "TZ", name: "Tanzania", channels: ["bank", "mobile"], kycDocumented: false },
  { currency: "GHS", country: "GH", name: "Ghana", channels: ["bank", "mobile"], kycDocumented: false },
  { currency: "RWF", country: "RW", name: "Rwanda", channels: ["mobile"], kycDocumented: false },
  { currency: "ZMW", country: "ZM", name: "Zambia", channels: ["mobile"], kycDocumented: false },
];

/** The corridors switched on by PAYCREST_CURRENCIES (all of them by default). */
export function enabledCorridors(): Corridor[] {
  const on = config.paycrest.currencies;
  return CORRIDORS.filter((c) => on.includes(c.currency));
}

export function findCorridor(currency: string): Corridor | undefined {
  const code = currency.trim().toUpperCase();
  return enabledCorridors().find((c) => c.currency === code);
}

export type CorridorCheck =
  | { status: "available"; currency: string; /** Fiat per USDC at the best funded provider. */ rate: number; /** USDC the amount should buy, before fees. */ estimatedUsdc: number | null; providers: number }
  | { status: "unavailable"; currency: string; reason: "no_provider" | "no_liquidity"; message: string }
  /** Paycrest could not be asked, or answered unreadably. Proceed: an order that cannot be served creates nothing. */
  | { status: "unknown"; currency: string }
  | { status: "unsupported"; currency: string; message: string };

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

const fiatOf = (row: Record<string, any>) => String(row.fiat ?? row.currency ?? "").toUpperCase();

/** Judge one corridor from the rows of the live book. Pure. `amountFiat` (what the payer will send) is optional. */
export function judgeCorridor(corridor: Corridor, rows: Array<Record<string, any>>, amountFiat?: number): CorridorCheck {
  const mine = rows.filter((r) => fiatOf(r) === corridor.currency && (r.side === undefined || r.side === "buy"));
  if (mine.length === 0) {
    return { status: "unavailable", currency: corridor.currency, reason: "no_provider", message: `Top-ups from ${corridor.name} (${corridor.currency}) aren't available right now. Please try again shortly.` };
  }

  const priced = mine.map((r) => ({ rate: num(r.rate), balanceUsd: num(r.balanceUsd) })).filter((r): r is { rate: number; balanceUsd: number | null } => r.rate !== null && r.rate > 0);
  // A provider with no stated balance is not ruled out; one whose balance cannot cover the order is.
  const funded = priced.filter((r) => amountFiat === undefined || r.balanceUsd === null || r.balanceUsd >= amountFiat / r.rate);
  if (funded.length === 0) {
    return { status: "unavailable", currency: corridor.currency, reason: "no_liquidity", message: `There isn't enough liquidity for a ${corridor.currency} top-up of that size right now. Try a smaller amount, or try again later.` };
  }

  // Paying fiat to BUY USDC: the lowest rate is the best for the payer.
  const best = funded.reduce((a, b) => (b.rate < a.rate ? b : a));
  return { status: "available", currency: corridor.currency, rate: best.rate, estimatedUsdc: amountFiat === undefined ? null : amountFiat / best.rate, providers: funded.length };
}

/** Is this corridor working right now, for roughly this amount? Never throws. */
export async function checkCorridor(currency: string, amountFiat?: number): Promise<CorridorCheck> {
  const corridor = findCorridor(currency);
  if (!corridor) {
    return { status: "unsupported", currency: currency.toUpperCase(), message: `We can't take top-ups in ${currency.toUpperCase()}. Supported: ${enabledCorridors().map((c) => c.currency).join(", ")}.` };
  }
  try {
    const rows = await paycrest.marketBook({ fiat: corridor.currency });
    if (!rows) {
      logger.warn("Paycrest market book came back in an unrecognised shape; not blocking", { currency: corridor.currency });
      return { status: "unknown", currency: corridor.currency };
    }
    return judgeCorridor(corridor, rows, amountFiat);
  } catch (error: any) {
    logger.warn("Could not check Paycrest availability; not blocking", { currency: corridor.currency, error: error?.message });
    return { status: "unknown", currency: corridor.currency };
  }
}

export interface CorridorStatus extends Corridor {
  /** true: working; false: down or no liquidity; null: could not tell. */
  available: boolean | null;
  rate?: number;
}

/** Every enabled corridor with whether it works right now, from ONE call to Paycrest. For a country picker. */
export async function corridorStatus(): Promise<CorridorStatus[]> {
  let rows: Array<Record<string, any>> | null = null;
  try {
    rows = await paycrest.marketBook();
  } catch (error: any) {
    logger.warn("Could not read the Paycrest market book", { error: error?.message });
  }
  return enabledCorridors().map((c) => {
    if (!rows) return { ...c, available: null };
    const j = judgeCorridor(c, rows);
    return { ...c, available: j.status === "available", ...(j.status === "available" ? { rate: j.rate } : {}) };
  });
}
