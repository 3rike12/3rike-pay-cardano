import { config } from "@/config";
import { ledger } from "@/services/ledger";
import { liabilities, onChainBalanceUsd, toUsd } from "@/services/treasury";
import { OrderRefused } from "@/services/orderErrors";
import { fromMinor, toMinor } from "@/utils/money";
import { createLogger } from "@/utils/logger";
import { metrics } from "@/utils/metrics";

const logger = createLogger("stock-wallet");

// ============================================
// The stock wallet: one USD wallet per person, only for stocks.
//
// It is kept apart from the business wallets (NGN, RWF, ... from invoices and top-ups) on purpose:
//   - stock orders buy and sell in USDC, so what people hold for stocks is dollars, with no
//     exchange-rate drift between what we owe and the USDC that backs it;
//   - the treasury check for stocks only looks at this wallet, so a balance in another
//     currency can never make stocks look under-covered.
//
// Money gets in two ways: moved from a business wallet (converted at today's rate, one journal),
// or paid in directly as a top-up in USD (the bot's deposit flow reuses the top-up invoice).
// ============================================

export const STOCK_CURRENCY = "USD";

const minFundUsd = (): number => (config as any).stocks?.minFundUsd ?? (config as any).stocks?.minOrderUsd ?? 1;

export interface FundPreview {
  fromCurrency: string;
  /** What leaves the business wallet, in its own currency. */
  sourceAmount: number;
  /** What arrives in the stock wallet, in dollars (whole cents, rounded down). */
  usd: number;
}

/** What moving `amount` of `fromCurrency` into the stock wallet would do. Throws OrderRefused for anything unusable. */
export function previewFund(p: { fromCurrency: string; amount: number }): FundPreview {
  const from = String(p.fromCurrency || "").toUpperCase();
  if (from === STOCK_CURRENCY) throw new OrderRefused("That's already dollars. To add dollars to your stocks wallet, pay in directly: *add $20 to my stocks wallet*.");
  if (!Number.isFinite(p.amount) || p.amount <= 0) throw new OrderRefused("Enter an amount above zero.");
  let usd: number;
  try {
    usd = toUsd(p.amount, from);
  } catch {
    throw new OrderRefused(`I can't convert ${from} to dollars yet.`);
  }
  usd = Math.floor(usd * 100) / 100;
  const min = minFundUsd();
  if (!(usd >= min)) throw new OrderRefused(`The smallest amount to move is about $${min}.`);
  return { fromCurrency: from, sourceAmount: fromMinor(toMinor(p.amount, from), from), usd };
}

/** What the stock wallet holds. */
export const stockBalance = (userId: string): Promise<number> => ledger.getBalance(userId, STOCK_CURRENCY);

/** What the treasury holds in USDC, and what it owes in stock wallets. */
export async function stockCover() {
  const [assetsUsd, owed] = await Promise.all([onChainBalanceUsd(), liabilities({ currency: STOCK_CURRENCY })]);
  return { assetsUsd, owedUsd: owed.totalUsd };
}

/**
 * Move money from a business wallet into the stock wallet: one journal, both sides or neither.
 * Safe to call again with the same `reference` (it happens once). Refuses, moving nothing, if the
 * treasury could not back the new dollars (it fails closed when the treasury cannot be read).
 */
export async function fundStockWallet(p: { reference: string; userId: string; fromCurrency: string; amount: number }): Promise<FundPreview & { balance: number }> {
  const preview = previewFund({ fromCurrency: p.fromCurrency, amount: p.amount });

  let covered = false;
  try {
    const { assetsUsd, owedUsd } = await stockCover();
    covered = assetsUsd >= owedUsd + preview.usd;
    if (!covered) logger.error("Treasury cannot back a stock wallet top-up", { assetsUsd, owedUsd, usd: preview.usd });
  } catch (error: any) {
    logger.error("Could not read the treasury; refusing a stock wallet top-up", { error: error?.message });
  }
  if (!covered) {
    metrics.walletFunds.inc({ result: "treasury_cannot_back" });
    throw new OrderRefused("Moving money to your stocks wallet is temporarily unavailable. Please try again shortly.");
  }

  try {
    await ledger.convert({
      userId: p.userId,
      from: { currency: preview.fromCurrency, amount: preview.sourceAmount },
      to: { currency: STOCK_CURRENCY, amount: preview.usd },
      reference: p.reference,
      description: "Move to stocks wallet",
      metadata: { type: "stock_wallet_fund", fromCurrency: preview.fromCurrency },
      idempotencyKey: `stock-fund:${p.reference}`,
    });
  } catch (error: any) {
    if (/Insufficient/i.test(String(error?.message))) {
      metrics.walletFunds.inc({ result: "insufficient_balance" });
      throw new OrderRefused(`You don't have enough in your ${preview.fromCurrency} balance for that.`);
    }
    metrics.walletFunds.inc({ result: "error" });
    throw error;
  }
  metrics.walletFunds.inc({ result: "ok" });
  metrics.walletFundedUsd.inc({}, preview.usd);
  logger.info("Moved money into a stocks wallet", { from: preview.fromCurrency, usd: preview.usd, reference: p.reference });
  return { ...preview, balance: await stockBalance(p.userId) };
}
