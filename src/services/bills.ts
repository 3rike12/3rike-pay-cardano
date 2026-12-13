import { prisma } from "@/db/prisma";
import { config } from "@/config";
import { InsufficientTestFunds, testBalance, testPost } from "@/services/testAccount";
import { OrderRefused } from "@/services/orderErrors";
import type { StockVenue } from "@/services/stockVenue";
import { createLogger } from "@/utils/logger";
import { billsAddress, deliverBills, collectBills, sendBillsTo, tbillChainEnabled } from "@/services/tbillOnChain";

const logger = createLogger("bills");

// ============================================
// Naira T-bills (proof of concept)
//
// TEST MONEY ONLY. People buy a naira Treasury bill with TEST naira and sell it back to the same test wallet. The test
// naira and test bills live in their own tables (`testAccount.ts`), never in the money ledger or the stock positions, so
// they can never be mixed with real money or show up in any real balance or report. Under the hood the treasury settles
// in a mock cNGN (1 cNGN = 1 naira) on Base Sepolia through the bill venue; USDC is not involved at all. A loan lends
// test naira against test bills: the collateral leaves the holding while the loan is open.
//
// Same discipline as stock orders: every money or unit movement has an idempotency key, the order row records how far
// it got, a definite refusal gives the person's side back, and an unknown outcome (not mined yet) is never refunded.
// ============================================

/** The most test naira the faucet gives one person per day. */
export const FAUCET_NAIRA = 100_000;
const ONE = 1_000_000n; // cNGN and bill units both have 6 decimals
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const SLIPPAGE_BPS = 100;

export interface BillsDeps {
  venue: StockVenue;
  /** The bill contract: the token people hold. */
  token: { address: string; decimals: number };
}

let deps: BillsDeps | null = null;
export const setBills = (d: BillsDeps | null) => { deps = d; };
export const billsEnabled = () => !!deps;
const need = (): BillsDeps => {
  if (!deps) throw new OrderRefused("Naira T-bills aren't available yet.");
  return deps;
};
export const billToken = () => need().token;

const nairaOf = (payUnits: bigint) => Number(payUnits) / 1e6;
const unitsOf = (naira: number) => BigInt(Math.round(naira * 1e6));
const kobo = (naira: number) => BigInt(Math.round(naira * 100));
const floorKobo = (n: number) => Math.floor(n * 100 + 1e-9) / 100;
const ceilKobo = (n: number) => Math.ceil(n * 100 - 1e-9) / 100;
const withSlippage = (u: bigint) => (u * BigInt(10_000 - SLIPPAGE_BPS)) / 10_000n;

/** What the bill is worth right now, in naira per whole bill (1.00 at the start, growing). */
export async function billPrice(): Promise<number> {
  const d = need();
  const q = await d.venue.quoteSell(d.token, ONE);
  return nairaOf(q.usdcUnits);
}

export async function holdings(userId: string): Promise<{ units: bigint; value: number }> {
  const d = need();
  const { billUnits: units } = await testBalance(userId);
  if (units <= 0n) return { units: 0n, value: 0 };
  const q = await d.venue.quoteSell(d.token, units);
  return { units, value: floorKobo(nairaOf(q.usdcUnits)) };
}

/** Test naira in the wallet. */
export async function testNaira(userId: string): Promise<number> {
  return Number((await testBalance(userId)).nairaMinor) / 100;
}

/** Free test naira, once a day per person. Returns the new balance, or null if today's has been taken. */
export async function faucet(userId: string, now = Date.now()): Promise<number | null> {
  const day = new Date(now).toISOString().slice(0, 10);
  const r = await testPost({ userId, key: `bill-faucet:${userId}:${day}`, nairaMinor: kobo(FAUCET_NAIRA), reason: "faucet" });
  return r.duplicate ? null : testNaira(userId);
}

// --------------------------------------------
// Buying and selling
// --------------------------------------------

export interface BillOrderResult {
  state: string;
  naira: number;
  units: bigint;
  failure?: string | null;
}

const row = (o: any): BillOrderResult => ({ state: o.state, naira: o.naira, units: o.units, failure: o.failure });
const move = async (reference: string, from: string, to: string, data: Record<string, unknown> = {}) =>
  (await prisma.billOrder.updateMany({ where: { reference, state: from }, data: { state: to, ...data } })).count === 1;

/** Spend `naira` from the naira wallet on bills. */
export async function buyBills(p: { reference: string; userId: string; naira: number }): Promise<BillOrderResult> {
  need();
  const { minNgn } = config.bills;
  if (!Number.isFinite(p.naira) || p.naira < minNgn) throw new OrderRefused(`The minimum is ${minNgn} naira.`);
  const naira = floorKobo(p.naira);
  const existing = await prisma.billOrder.findUnique({ where: { reference: p.reference } });
  if (!existing) await prisma.billOrder.create({ data: { reference: p.reference, userId: p.userId, side: "buy", naira, state: "created" } });
  return drive(p.reference);
}

/** Sell `units` bills (all of them when omitted) back into the naira wallet. */
export async function sellBills(p: { reference: string; userId: string; units?: bigint }): Promise<BillOrderResult> {
  const d = need();
  const existing = await prisma.billOrder.findUnique({ where: { reference: p.reference } });
  if (!existing) {
    const have = (await testBalance(p.userId)).billUnits;
    const units = p.units ?? have;
    if (units <= 0n) throw new OrderRefused("You don't have any bills to sell.");
    if (units > have) throw new OrderRefused("You don't have that many bills.");
    await prisma.billOrder.create({ data: { reference: p.reference, userId: p.userId, side: "sell", units, state: "created" } });
  }
  return drive(p.reference);
}

/** Move an order as far as it will go. Safe to call again: it is how a stuck order is resumed. */
export async function drive(reference: string): Promise<BillOrderResult> {
  const d = need();
  let o = (await prisma.billOrder.findUnique({ where: { reference } }))!;
  const key = (k: string) => `bill-${k}:${reference}`;

  if (o.state === "created") {
    try {
      if (o.side === "buy") {
        await testPost({ userId: o.userId, key: key("buy-debit"), nairaMinor: -kobo(o.naira), reason: "buy bills" });
      } else {
        await testPost({ userId: o.userId, key: key("sell-debit"), billUnits: -o.units, reason: "sell bills" });
      }
    } catch (error: any) {
      if (error instanceof InsufficientTestFunds) {
        await move(reference, "created", "failed", { failure: String(error.message).slice(0, 300) });
        throw new OrderRefused(o.side === "buy" ? "Your test naira doesn't cover that. Send *get test naira* for some." : "You don't have that many bills.");
      }
      throw error;
    }
    await move(reference, "created", "funded");
    o = (await prisma.billOrder.findUnique({ where: { reference } }))!;
  }

  if (o.state === "funded") {
    let result;
    try {
      if (o.side === "buy") {
        const pay = unitsOf(o.naira);
        const q = await d.venue.quoteBuy(d.token, pay);
        result = await d.venue.buy({ reference, token: d.token, usdcUnits: pay, minTokenUnits: withSlippage(q.tokenUnits) });
      } else {
        const q = await d.venue.quoteSell(d.token, o.units);
        result = await d.venue.sell({ reference, token: d.token, tokenUnits: o.units, minUsdcUnits: withSlippage(q.usdcUnits) });
      }
    } catch (error: any) {
      // Unknown outcome (not mined yet, chain down): leave it funded, the background pass tries again. Never refund here.
      logger.warn("Bill order not settled yet", { reference, error: error?.message });
      return row(o);
    }
    if (result.status === "rejected") {
      if (o.side === "buy") await testPost({ userId: o.userId, key: key("buy-refund"), nairaMinor: kobo(o.naira), reason: "buy refunded" });
      else await testPost({ userId: o.userId, key: key("sell-refund"), billUnits: o.units, reason: "sell refunded" });
      await move(reference, "funded", "refunded", { failure: result.reason.slice(0, 300) });
    } else if (result.tokenUnits <= 0n || result.usdcUnits <= 0n) {
      logger.error("Venue reported a fill with no amount; leaving the bill order for review", { reference });
    } else if (o.side === "buy") {
      await testPost({ userId: o.userId, key: key("fill"), billUnits: result.tokenUnits, reason: "bills bought" });
      await deliverBills(o.userId, result.tokenUnits); // tNGN to their address on Cardano (test money; best effort)
      await move(reference, "funded", "filled", { units: result.tokenUnits });
    } else {
      await collectBills(o.userId, o.units); // tNGN back from their address (best effort)
      const naira = floorKobo(nairaOf(result.usdcUnits));
      await testPost({ userId: o.userId, key: key("sell-credit"), nairaMinor: kobo(naira), reason: "bills sold" });
      await move(reference, "funded", "filled", { naira });
    }
    o = (await prisma.billOrder.findUnique({ where: { reference } }))!;
  }
  return row(o);
}

/** Background pass: re-drive orders that were funded but never settled. Returns how many it touched. */
export async function resumeStuckBillOrders(olderThanMs = 2 * 60_000, now = Date.now()): Promise<number> {
  if (!deps) return 0;
  const stuck = await prisma.billOrder.findMany({ where: { state: { in: ["created", "funded"] }, updatedAt: { lt: new Date(now - olderThanMs) } }, take: 25 });
  for (const o of stuck) await drive(o.reference).catch((e) => logger.warn("Could not resume a bill order", { reference: o.reference, error: e?.message }));
  return stuck.length;
}

// --------------------------------------------
// Loans against bills
// --------------------------------------------

export interface LoanView {
  id: string;
  principal: number;
  owed: number;
  collateralUnits: bigint;
  status: string;
  rateBps: number;
  openedAt: Date;
}

const owedNow = (l: { principal: number; rateBps: number; openedAt: Date }, now = Date.now()) =>
  ceilKobo(l.principal * (1 + (l.rateBps / 10_000) * ((now - l.openedAt.getTime()) / YEAR_MS)));
const view = (l: any, now = Date.now()): LoanView => ({ id: l.id, principal: l.principal, owed: owedNow(l, now), collateralUnits: l.collateralUnits, status: l.status, rateBps: l.rateBps, openedAt: l.openedAt });

/** The most naira this person could borrow against the bills they hold right now. */
export async function borrowLimit(userId: string): Promise<number> {
  const h = await holdings(userId);
  return floorKobo((h.value * config.bills.ltvPercent) / 100);
}

/** Borrow `naira` against bills: lock enough of them and credit the naira wallet. */
export async function borrow(p: { reference: string; userId: string; naira: number }): Promise<LoanView> {
  const d = need();
  if (!Number.isFinite(p.naira) || p.naira < config.bills.minNgn) throw new OrderRefused(`The minimum loan is ${config.bills.minNgn} naira.`);
  const naira = floorKobo(p.naira);
  let loan = await prisma.billLoan.findUnique({ where: { reference: p.reference } });
  if (!loan) {
    const price = await billPrice();
    // Collateral worth naira / LTV, rounded up so the loan is never over the limit.
    const units = BigInt(Math.ceil(((naira / (config.bills.ltvPercent / 100)) / price) * 1e6));
    const have = (await testBalance(p.userId)).billUnits;
    if (units > have) {
      const limit = await borrowLimit(p.userId);
      throw new OrderRefused(limit > 0 ? `You can borrow up to ${limit.toFixed(2)} naira against your bills.` : "You need naira T-bills to borrow against. Buy some first.");
    }
    loan = await prisma.billLoan.create({ data: { reference: p.reference, userId: p.userId, principal: naira, rateBps: Math.round(config.bills.loanRatePercent * 100), collateralUnits: units, status: "opening" } });
  }
  if (loan.status === "opening") {
    await testPost({ userId: p.userId, key: `bill-loan-lock:${p.reference}`, billUnits: -loan.collateralUnits, reason: "loan collateral locked" });
    await testPost({ userId: p.userId, key: `bill-loan-pay:${p.reference}`, nairaMinor: kobo(loan.principal), reason: "loan paid out" });
    await prisma.billLoan.updateMany({ where: { id: loan.id, status: "opening" }, data: { status: "open" } });
    loan = (await prisma.billLoan.findUnique({ where: { id: loan.id } }))!;
  }
  return view(loan);
}

export async function openLoans(userId: string, now = Date.now()): Promise<LoanView[]> {
  const rows = await prisma.billLoan.findMany({ where: { userId, status: { in: ["open", "repaying"] } }, orderBy: { openedAt: "asc" } });
  return rows.map((l) => view(l, now));
}

/** Repay the oldest open loan in full from the naira wallet, and get the bills back. */
export async function repay(p: { userId: string; now?: number }): Promise<LoanView> {
  const d = need();
  const now = p.now ?? Date.now();
  const loan = await prisma.billLoan.findFirst({ where: { userId: p.userId, status: { in: ["open", "repaying"] } }, orderBy: { openedAt: "asc" } });
  if (!loan) throw new OrderRefused("You don't have a loan to repay.");
  // The amount is fixed when repaying starts, so a retry after a crash charges the same.
  const owed = owedNow(loan, loan.status === "repaying" && loan.closedAt ? loan.closedAt.getTime() : now);
  if (loan.status === "open") await prisma.billLoan.updateMany({ where: { id: loan.id, status: "open" }, data: { status: "repaying", closedAt: new Date(now) } });
  try {
    await testPost({ userId: p.userId, key: `bill-loan-repay:${loan.reference}`, nairaMinor: -kobo(owed), reason: "loan repaid" });
  } catch (error: any) {
    if (error instanceof InsufficientTestFunds) {
      await prisma.billLoan.updateMany({ where: { id: loan.id, status: "repaying" }, data: { status: "open", closedAt: null } });
      throw new OrderRefused(`You owe ${owed.toFixed(2)} naira and your test naira doesn't cover it.`);
    }
    throw error;
  }
  await testPost({ userId: p.userId, key: `bill-loan-unlock:${loan.reference}`, billUnits: loan.collateralUnits, reason: "loan collateral returned" });
  await prisma.billLoan.updateMany({ where: { id: loan.id }, data: { status: "repaid" } });
  return { ...view(loan, now), owed, status: "repaid" };
}

// --------------------------------------------
// Sending tNGN out to any Cardano wallet (what a bill is good for on chain, for now)
// --------------------------------------------

export const isCardanoAddress = (a: string) => /^(addr1|addr_test1)[a-z0-9]{50,110}$/.test(a);

/** Send `units` bills (tNGN) from a person's holding to a Cardano address. Debits first, gives it back if the chain refuses. */
export async function sendOut(p: { reference: string; userId: string; units: bigint; to: string }): Promise<string> {
  need();
  if (!tbillChainEnabled()) throw new OrderRefused("Sending tNGN to a wallet isn't switched on yet.");
  if (!isCardanoAddress(p.to)) throw new OrderRefused("That doesn't look like a Cardano address (it starts with addr1… or addr_test1…).");
  if (p.units <= 0n) throw new OrderRefused("Tell me how much tNGN to send.");
  try {
    await testPost({ userId: p.userId, key: `bill-send-debit:${p.reference}`, billUnits: -p.units, reason: "tNGN sent out" });
  } catch (error: any) {
    if (error instanceof InsufficientTestFunds) throw new OrderRefused("You don't have that much tNGN.");
    throw error;
  }
  try {
    return await sendBillsTo(p.userId, p.units, p.to);
  } catch (error: any) {
    logger.error("tNGN send failed, giving it back", { reference: p.reference, error: error?.message });
    await testPost({ userId: p.userId, key: `bill-send-refund:${p.reference}`, billUnits: p.units, reason: "tNGN send refunded" });
    throw new OrderRefused("That didn't go through, so your tNGN is still with you. Try again in a moment.");
  }
}

export const walletAddress = (userId: string): string | null => billsAddress(userId);
