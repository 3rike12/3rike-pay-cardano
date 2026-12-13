import type { IntentEngine, Turn } from "@/services/stockIntentModel";
import { parseStockRequest, parseGiftRequest, parseGiftWelcome, parseBareAmount, type StockRequest, type NamedCurrency } from "@/utils/stockNlu";
import { parseStockRequestSmart, looksLikeFollowUp, refersBack, isInterjection, mentionsStocks } from "@/nlp/stockIntents";
import { findStock, knownStockWords, type StockToken } from "@/services/stocks";
import { createLogger } from "@/utils/logger";

const logger = createLogger("stocks-bot");
import { checkStockEligibility, eligibilityMessage } from "@/services/stockEligibility";
import type { BuyPreview, SellPreview, StockOrderRow } from "@/services/stockOrders";
import { OrderRefused } from "@/services/orderErrors";
import { DEFAULT_THRESHOLD_PCT, MAX_WATCHES, MIN_THRESHOLD_PCT, MAX_THRESHOLD_PCT, validThreshold, type Watch } from "@/services/stockWatch";

// ============================================
// Stocks in WhatsApp
//
// Understands what a person types ("buy 5k of tesla", "sell half my nvda", "how
// is apple doing", "my stocks") and walks them through it.
//
// Rules this module keeps:
//   - NOTHING is debited until the person says yes to a message that shows the
//     exact cost, what they get, and the worst price they could get.
//   - Pressing yes twice is safe: each confirmation carries one fixed order
//     reference, so a second yes resumes the same order, never makes another.
//   - A quote is only good for a few minutes; after that it is asked again.
//   - A message that is not clearly about stocks is not handled here, so invoices,
//     transfers and top-ups are never hijacked.
//
// Everything it needs from the outside is passed in, so it can be tested without
// WhatsApp or a database.
// ============================================

/** What people can say. Shown by /stocks, "how do stocks work", and the menu. */
export const STOCKS_HELP = [
  "*Stocks*",
  "Buy tokenized stocks from your *stocks wallet* (dollars), in your own words:",
  "",
  "• *my stocks wallet*: your dollar balance for stocks, and how to add to it",
  "• *move 5000 to my stocks wallet*: from your business balance, converted to dollars",
  "• *add $20 to my stocks wallet*: pay dollars in from any wallet or chain",
  "• *buy $20 of Nvidia*: buy with $20 (or *buy 5000 naira of Nvidia*)",
  "• *price of Tesla*: price, chart and the month's move",
  "• *my stocks*: what you hold, and what it's worth",
  "• *sell half my Tesla*",
  "• *gift half my Tesla to 08012345678*: give shares to someone on 3riKE",
  "• *watch Tesla*: a message when it moves 5% (or *watch Tesla 3%*)",
  "• *my watchlist* and *unwatch Tesla*",
  "• *morning brief*: your stocks' prices each morning (*stop my morning brief* to end it)",
  "• *why is Nvidia up?*: ask the research assistant",
  "• *I have 5000, what should I buy?*: get a plan",
  "",
  "You always see the details and confirm before anything is bought.",
].join("\n");

export const CONFIRM_TTL_MS = 5 * 60_000;

export interface PendingStockOrder {
  id: string;
  kind: "buy" | "sell" | "gift";
  token: StockToken;
  currency: string;
  /** buy: what the person pays, in their currency. */
  cashAmount?: number;
  /** sell and gift: raw token units, as a string (session data is JSON). */
  units?: string;
  /** gift: who receives it. */
  toUserId?: string;
  toPhone?: string;
  /** gift: that number is not on 3riKE yet, so the shares are held for it. */
  newMember?: boolean;
  /** gift: the sender chose not to be named. */
  anonymous?: boolean;
  expiresAt: number;
}

/** Waiting for YES: moving money from a business wallet into the stocks wallet. */
export interface PendingFund {
  id: string;
  kind: "fund";
  fromCurrency: string;
  /** What leaves the business wallet, in its own currency. */
  sourceAmount: number;
  /** What arrives in the stocks wallet, in dollars. */
  usd: number;
  expiresAt: number;
}

export interface StockBotDeps {
  send(phone: string, text: string): Promise<unknown>;
  /** Text with tap-to-reply buttons. Resolves true when sent; anything else and the typed YES/NO prompt is used instead. */
  sendButtons?(phone: string, body: string, buttons: Array<{ id: string; title: string }>): Promise<unknown>;
  /** Reads what a message means with a model. Absent, or undefined in reply: the pattern parser decides. */
  understand?: IntentEngine | null;
  stocks(): Promise<StockToken[]>;
  setSession(userId: string, data: Record<string, unknown>): Promise<unknown>;
  resetSession(userId: string): Promise<unknown>;
  currencyFor(user: any): string;
  money(amount: number, currency: string): string;
  convert(amount: number, from: string, to: string): number;
  balanceOf(userId: string, currency: string): Promise<number>;
  /** The currency of their business wallet (invoices and top-ups): where stocks money comes from. */
  businessCurrencyFor(user: any): string;
  /** The stocks wallet is dollars, kept apart from the business wallet. */
  wallet: {
    previewFund(p: { fromCurrency: string; amount: number }): { fromCurrency: string; sourceAmount: number; usd: number };
    fund(p: { reference: string; userId: string; fromCurrency: string; amount: number }): Promise<{ usd: number; balance: number; fromCurrency: string; sourceAmount: number }>;
  };
  /** Start paying dollars straight into the stocks wallet: sends a payment link. */
  deposit(phone: string, user: any, usd: number): Promise<unknown>;
  /** Sends the gift picture with a caption. Resolves true when it was sent; false (or absent) and the text goes alone. */
  giftCard?(phone: string, card: { from: string | null; shares: string; ticker: string; company: string; iconUrl?: string | null; claim?: boolean }, caption: string): Promise<boolean>;
  /** Gifting shares to another person on 3riKE. Absent: gifting is off. */
  gift?: {
    findUser(phone: string): Promise<{ id: string; phone: string } | null>;
    give(p: { reference: string; fromUserId: string; toUserId: string; tokenAddress: string; units: bigint }): Promise<unknown>;
    /** Keep shares for a number that is not on 3riKE yet. Throws an error named GiftRefused (with a message for the person) over the daily limit. */
    hold?(p: { reference: string; fromUserId: string; toPhone: string; tokenAddress: string; units: bigint; anonymous: boolean; senderName: string | null }): Promise<unknown>;
  };
  orders: {
    previewBuy(p: { token: StockToken; cashAmount: number; currency: string }): Promise<BuyPreview>;
    previewSell(p: { token: StockToken; units: bigint; currency: string }): Promise<SellPreview>;
    placeBuy(p: { reference: string; userId: string; token: StockToken; cashAmount: number; currency: string }): Promise<StockOrderRow>;
    placeSell(p: { reference: string; userId: string; token: StockToken; units: bigint; currency: string }): Promise<StockOrderRow>;
    indicativePrice(token: StockToken): Promise<{ usdPerShare: number } | null>;
    unitsForCash(token: StockToken, cashAmount: number, currency: string): Promise<bigint | null>;
  };
  positions: {
    list(userId: string): Promise<Array<{ tokenAddress: string; units: bigint }>>;
    get(userId: string, tokenAddress: string): Promise<bigint>;
  };
  /** The stock each person last talked about, so "why is it up?" has something to be about. */
  recent: {
    get(userId: string): string | null;
    set(userId: string, tokenAddress: string): void;
  };
  /** A market quote for the company's shares (not the trading venue). Null when there is none. */
  market: {
    quote(ticker: string): Promise<{ price: number; changePercent: number; asOf: string } | null>;
  };
  /** What they paid for what they hold, in USD, by ticker. Only where it can be trusted: a missing ticker has no known cost. */
  costs(userId: string): Promise<Record<string, number>>;
  /** Following stocks for price alerts. */
  watch: {
    list(userId: string): Promise<Watch[]>;
    add(p: { userId: string; token: StockToken; thresholdPct: number; refPrice: number | null }): Promise<unknown>;
    remove(userId: string, tokenAddress?: string): Promise<number>;
    /** The current price per share in USD, or null. */
    price(ticker: string): Promise<number | null>;
  };
  /** A message to send instead of an order when the person has to prove they are an adult first (Concordium). Null when they may go on. */
  gate?: (user: any) => Promise<string | null>;
  /** The morning brief, on or off. */
  brief: { set(userId: string, on: boolean): Promise<unknown> };
  /** A price chart as a picture with its numbers underneath. False when there is none, so the caller can say it in words. */
  chart: {
    send(phone: string, ticker: string, label: string): Promise<boolean>;
  };
  research: {
    /**
     * Put a question to the research assistant. It is given the stocks (never anything about the person), and
     * a budget for "what should I buy" questions. Returns the message to send, or why there is none.
     */
    ask(p: {
      userId: string;
      question: string;
      stocks: StockToken[];
      budget?: { amount: number; currency: string; frequency?: "daily" | "weekly" | "monthly" };
      /** The person's balance currency, which plan amounts are in. */
      currency: string;
      /** False when the stocks are just what's available, not stocks the person named. Defaults to true. */
      named?: boolean;
    }): Promise<{ kind: "text"; text: string; /** Orders the assistant suggests, as messages the person could send (each goes through the normal confirm step). */ suggestions?: string[] } | { kind: "off" } | { kind: "limit" }>;
  };
  newId(): string;
  now(): number;
}

/** What to say when something unexpected went wrong placing an order. Honest: money may have moved. */
const GENERIC_PLACE_ERROR =
  "Something went wrong while placing that order. If you were charged, the order will finish or be refunded automatically. Send *my stocks* in a few minutes to check.";
const GENERIC_PRICE_ERROR = "I couldn't price that right now. Please try again.";

const userSafe = (error: unknown, fallback: string) => (error instanceof OrderRefused ? error.message : fallback);

const YES = /^(y|yes|yep|yeah|confirm|ok|okay|sure|do it|go ahead|proceed)[.!]*$/i;
const NO = /^(n|no|nope|cancel|stop|abort|never ?mind|dont|don't)[.!]*$/i;

export const sharesText = (units: bigint, t: Pick<StockToken, "decimals" | "multiplier">) => {
  const n = (Number(units) / 10 ** t.decimals) * t.multiplier;
  return n >= 100 ? n.toFixed(2) : n.toFixed(4).replace(/\.?0+$/, "") || "0";
};
const exampleAmount = (currency: string) => (currency === "NGN" ? "5000" : currency === "KES" ? "1000" : currency === "TZS" ? "10000" : "20");
export const label = (t: StockToken) => `${t.name} (${t.ticker})`;
const FINE_PRINT = "_A tokenized stock follows the real share's price. It isn't the share itself._";

export function createStockBot(deps: StockBotDeps) {
  // The last few messages each person exchanged with us, so the intent engine can read short replies.
  const HISTORY_TTL_MS = 30 * 60_000;
  const history = new Map<string, { at: number; turns: Turn[] }>();
  const turnsFor = (phone: string): Turn[] => {
    const h = history.get(phone);
    return h && Date.now() - h.at < HISTORY_TTL_MS ? h.turns : [];
  };
  const remember = (phone: string, role: Turn["role"], text: string) => {
    if (!deps.understand) return;
    const turns = [...turnsFor(phone), { role, text: text.slice(0, 400) }].slice(-8);
    history.set(phone, { at: Date.now(), turns });
    if (history.size > 2000) history.delete(history.keys().next().value as string);
  };
  const say = (phone: string, text: string) => {
    remember(phone, "bot", text);
    return deps.send(phone, text);
  };

  /** The person's amount, in their own balance currency. */
  const inUserCurrency = (amount: number, named: NamedCurrency | undefined, userCurrency: string) =>
    named && named !== userCurrency ? deps.convert(amount, named, userCurrency) : amount;

  async function resolve(phone: string, stocks: StockToken[], query: string, userId?: string): Promise<StockToken | null> {
    const hit = findStock(stocks, query);
    if (hit.kind === "found") {
      if (userId) deps.recent.set(userId, hit.stock.address); // remembered for "why is it up?"
      // A misspelling was matched: say what we took it to mean, so a wrong guess is never silent.
      if (hit.fuzzy) await say(phone, `Assuming you mean ${hit.stock.name} (${hit.stock.ticker}).`);
      return hit.stock;
    }
    if (hit.kind === "ambiguous") {
      const options = hit.matches.slice(0, 5).map((s) => `• ${s.ticker}: ${s.name}`).join("\n");
      await say(phone, `That could be more than one stock:\n\n${options}\n\nSend the ticker you mean, e.g. *buy 5000 of ${hit.matches[0].ticker}*.`);
      return null;
    }
    await say(phone, `I couldn't find a stock called "${query}". Send *stocks* to see what's available.`);
    return null;
  }

  /**
   * Ask for the go-ahead. The buttons carry THIS quote's id, so a tap on an old message can never confirm a newer quote, and
   * the order's own reference is fixed per quote, so a second tap of the same button cannot place a second order. If buttons
   * cannot be sent the person can still type YES or NO.
   */
  async function askToConfirm(phone: string, id: string, body: string, yesTitle: string) {
    remember(phone, "bot", body);
    if (deps.sendButtons) {
      const sent = await deps.sendButtons(phone, `${body}\n\n_Good for 5 minutes._`, [
        { id: `stk_yes:${id}`, title: yesTitle },
        { id: `stk_no:${id}`, title: "No, cancel" }, // not just "Cancel": that word is the app-wide cancel command
      ]).catch(() => false);
      if (sent === true) return sent;
    }
    return deps.send(phone, `${body}\n\nReply *YES* to confirm or *NO* to cancel. Good for 5 minutes.`);
  }

  async function propose(phone: string, user: any, pending: PendingStockOrder, body: string) {
    await deps.setSession(user.id, { ...pending });
    return askToConfirm(phone, pending.id, `${body}\n\n${FINE_PRINT}`, pending.kind === "buy" ? "Yes, buy" : pending.kind === "gift" ? "Yes, gift" : "Yes, sell");
  }

  // ----- reading -----

  async function list(phone: string, stocks: StockToken[]) {
    if (stocks.length === 0) return say(phone, "No stocks are available right now. Please try again shortly.");
    const shown = stocks.slice(0, 20).map((s) => `• ${s.ticker}: ${s.name}`).join("\n");
    const more = stocks.length > 20 ? `\n…and ${stocks.length - 20} more.` : "";
    return say(phone, `*Stocks you can buy*\n\n${shown}${more}\n\nTry: *buy 5000 of ${stocks[0].ticker}*, or ask *how is ${stocks[0].ticker} doing*.`);
  }

  // Dollars keep their cents; other currencies are shown in whole units.
  const rnd = (n: number, currency: string) => (currency === "USD" ? Math.round(n * 100) / 100 : Math.round(n));
  const signed = (n: number, currency: string) => `${n >= 0 ? "+" : "-"}${deps.money(Math.abs(rnd(n, currency)), currency)}`;

  async function holdings(phone: string, user: any, stocks: StockToken[]) {
    const held = await deps.positions.list(user.id);
    if (held.length === 0) return say(phone, "You don't hold any stocks yet. Try: *buy 5000 of Tesla*.");
    const currency = deps.currencyFor(user);
    const costs = await deps.costs(user.id).catch(() => ({} as Record<string, number>));
    let total = 0;
    let totalCost = 0;
    let priced = true;
    let allCosts = true;
    let anyGain = false;
    const lines: string[] = [];
    for (const h of held) {
      const s = stocks.find((x) => x.address === h.tokenAddress);
      if (!s) {
        lines.push(`• ${h.units} units of ${h.tokenAddress.slice(0, 8)}…`);
        priced = false;
        continue;
      }
      const price = await deps.orders.indicativePrice(s).catch(() => null);
      const shares = (Number(h.units) / 10 ** s.decimals) * s.multiplier;
      if (!price) {
        priced = false;
        lines.push(`• *${s.ticker}*: ${sharesText(h.units, s)} shares`);
        continue;
      }
      const worth = deps.convert(shares * price.usdPerShare, "USD", currency);
      total += worth;
      const costUsd = costs[s.ticker];
      if (costUsd && costUsd > 0) {
        const cost = deps.convert(costUsd, "USD", currency);
        totalCost += cost;
        const gain = worth - cost;
        anyGain = true;
        lines.push(`• *${s.ticker}*: ${sharesText(h.units, s)} shares, about ${deps.money(rnd(worth, currency), currency)}\n   ${gain >= 0 ? "▲" : "▼"} ${signed(gain, currency)} (${gain >= 0 ? "+" : ""}${((gain / cost) * 100).toFixed(1)}%) on ${deps.money(rnd(cost, currency), currency)} paid`);
      } else {
        allCosts = false;
        lines.push(`• *${s.ticker}*: ${sharesText(h.units, s)} shares, about ${deps.money(rnd(worth, currency), currency)}`);
      }
    }
    let foot = "";
    if (priced) {
      foot = `\n\n*Total: about ${deps.money(rnd(total, currency), currency)}*`;
      if (allCosts && totalCost > 0) {
        const gain = total - totalCost;
        foot += `\n${gain >= 0 ? "▲" : "▼"} ${signed(gain, currency)} (${gain >= 0 ? "+" : ""}${((gain / totalCost) * 100).toFixed(1)}%) overall`;
      }
    }
    const first = stocks.find((x) => x.address === held[0].tokenAddress)?.ticker ?? "stock";
    return say(phone, `*Your stocks*\n\n${lines.join("\n")}${foot}${anyGain ? "\n\n_Profit and loss is against what you paid, before any sale costs._" : ""}\n\nSell any time: *sell half my ${first}*.`);
  }

  async function quote(phone: string, token: StockToken) {
    const venue = await deps.orders.indicativePrice(token).catch(() => null);
    // The picture and its numbers first. If there is none, the market price in words.
    const sent = await deps.chart.send(phone, token.ticker, label(token)).catch(() => false);
    const lines: string[] = [];
    if (!sent) {
      const market = await deps.market.quote(token.ticker).catch(() => null);
      if (market) {
        const move = market.changePercent === 0 ? "unchanged" : `${market.changePercent > 0 ? "up" : "down"} ${Math.abs(market.changePercent)}%`;
        lines.push(`*${label(token)}*`, `$${market.price.toFixed(2)} per share, ${move} since the previous close (as of ${market.asOf}).`);
      } else if (!venue) lines.push(`*${label(token)}*`, "Price: not available right now.");
      else lines.push(`*${label(token)}*`);
    }
    if (venue) lines.push(`You'd pay about $${venue.usdPerShare.toFixed(2)} per share to buy here right now.`);
    if (token.multiplier !== 1) lines.push(`1 token = ${token.multiplier.toFixed(4)} shares (this changes with dividends).`);
    // Only a short pointer, and only when the picture did not already say it all.
    lines.push("", `Buy: *buy 5000 of ${token.ticker}*`);
    return say(phone, lines.join("\n"));
  }

  // ----- buying and selling -----

  /** Every cost in one line, so nothing is hidden: our fee, the price impact, and the exchange rate used. */
  function costLine(p: { platformFee?: number; priceImpactBps: number }, _cash: number, currency: string): string {
    const fee = deps.money(p.platformFee ?? 0, currency);
    const impactPct = p.priceImpactBps / 100;
    const rate = currency === "USD" ? "" : ` · rate ${deps.money(Math.round(deps.convert(1, "USD", currency)), currency)} = $1`;
    return `Fee ${fee} · price impact about ${impactPct.toFixed(2)}%${rate}`;
  }

  async function buy(phone: string, user: any, token: StockToken, amount: number, named?: NamedCurrency) {
    const currency = deps.currencyFor(user);
    const cashAmount = inUserCurrency(amount, named, currency);
    let preview: BuyPreview;
    try {
      preview = await deps.orders.previewBuy({ token, cashAmount, currency });
    } catch (error) {
      return say(phone, userSafe(error, GENERIC_PRICE_ERROR));
    }
    const balance = await deps.balanceOf(user.id, currency);
    if (balance < cashAmount) {
      const short = cashAmount - balance;
      const biz = deps.businessCurrencyFor(user);
      const fromBiz = biz === currency ? "" : `\n• *move ${exampleAmount(biz)} to my stocks wallet*: from your ${biz} balance`;
      return say(phone, `Your stocks wallet has ${deps.money(balance, currency)} and this needs ${deps.money(cashAmount, currency)}, so you're ${deps.money(Math.ceil(short * 100) / 100, currency)} short.\n\nAdd money:${fromBiz}\n• *add $${Math.max(5, Math.ceil(short))} to my stocks wallet*: pay dollars in from any wallet or chain\n\nThen send the same request again.`);
    }
    const perShare = Number(preview.estimatedTokenUnits) > 0 ? preview.usd / ((Number(preview.estimatedTokenUnits) / 10 ** token.decimals) * token.multiplier) : null;
    return propose(
      phone, user,
      { id: deps.newId(), kind: "buy", token, currency, cashAmount, expiresAt: deps.now() + CONFIRM_TTL_MS },
      [
        `*Buy ${label(token)}*`,
        "",
        `You pay: *${deps.money(cashAmount, currency)}*${currency === "USD" ? "" : ` (about $${preview.usd.toFixed(2)})`}`,
        `You get: about *${sharesText(preview.estimatedTokenUnits, token)} shares*${perShare ? ` at $${perShare.toFixed(2)} each` : ""}`,
        `Worst case: ${sharesText(preview.minTokenUnits, token)} shares if the price moves`,
        costLine(preview, cashAmount, currency),
        `${currency === "USD" ? "Wallet" : "Balance"} after: ${deps.money(Math.max(0, balance - cashAmount), currency)}`,
      ].join("\n")
    );
  }

  // ----- the stocks wallet -----

  /** Their balance, and the two ways to add to it. */
  async function walletInfo(phone: string, user: any) {
    const currency = deps.currencyFor(user);
    const biz = deps.businessCurrencyFor(user);
    const have = await deps.balanceOf(user.id, currency).catch(() => null);
    const bizBal = biz === currency ? null : await deps.balanceOf(user.id, biz).catch(() => null);
    return say(phone, [
      "*Your stocks wallet*",
      have === null ? "" : `Balance: *${deps.money(have, currency)}*`,
      "",
      "Add money:",
      `• *add $20 to my stocks wallet*: pay dollars in from any wallet or chain`,
      biz === currency ? "" : `• *move ${exampleAmount(biz)} to my stocks wallet*: from your business balance${bizBal === null ? "" : ` (${deps.money(bizBal, biz)})`}`,
      "",
      "Then buy: *buy $10 of Tesla*.",
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n"));
  }

  /** Move money from the business wallet into the stocks wallet (asks for YES first). */
  async function fund(phone: string, user: any, req: Extract<StockRequest, { intent: "fund" }>) {
    const biz = deps.businessCurrencyFor(user);
    const from = req.currency && req.currency !== "USD" ? req.currency : biz;
    const bizBal = await deps.balanceOf(user.id, from).catch(() => 0);
    if (req.amount === undefined) {
      return say(phone, `How much would you like to move to your stocks wallet? You have ${deps.money(bizBal, from)} in your ${from} balance.\n\nFor example: *move ${exampleAmount(from)} to my stocks wallet*.`);
    }
    // "move $20": the person means dollars arriving, so work out what that costs in their balance currency.
    const amount = req.currency === "USD" ? Math.ceil(deps.convert(req.amount, "USD", from)) : req.amount;
    let preview: { fromCurrency: string; sourceAmount: number; usd: number };
    try {
      preview = deps.wallet.previewFund({ fromCurrency: from, amount });
    } catch (error) {
      return say(phone, userSafe(error, GENERIC_PRICE_ERROR));
    }
    if (bizBal < preview.sourceAmount) {
      return say(phone, `You have ${deps.money(bizBal, from)} in your ${from} balance and this needs ${deps.money(preview.sourceAmount, from)}.\n\nSend a smaller amount, or add money to your balance with */topup*.`);
    }
    const have = await deps.balanceOf(user.id, deps.currencyFor(user)).catch(() => 0);
    const pending: PendingFund = { id: deps.newId(), kind: "fund", fromCurrency: preview.fromCurrency, sourceAmount: preview.sourceAmount, usd: preview.usd, expiresAt: deps.now() + CONFIRM_TTL_MS };
    await deps.setSession(user.id, { ...pending });
    return askToConfirm(phone, pending.id, [
      "*Move to your stocks wallet*",
      "",
      `You move: *${deps.money(preview.sourceAmount, preview.fromCurrency)}* from your ${preview.fromCurrency} balance`,
      `You get: *${deps.money(preview.usd, "USD")}* in your stocks wallet`,
      `Rate: ${deps.money(Math.round(deps.convert(1, "USD", preview.fromCurrency)), preview.fromCurrency)} = $1`,
      `Stocks wallet after: ${deps.money(have + preview.usd, "USD")}`,
    ].join("\n"), "Yes, move it");
  }

  /** Pay dollars straight into the stocks wallet: a payment link, like a top-up. */
  async function deposit(phone: string, user: any, req: Extract<StockRequest, { intent: "deposit" }>) {
    if (req.amount === undefined) {
      return say(phone, "How much would you like to add, in dollars? For example: *add $20 to my stocks wallet*.\n\nYou'll get a link to pay from any wallet, on any chain.");
    }
    const usd = req.currency && req.currency !== "USD" ? deps.convert(req.amount, req.currency, "USD") : req.amount;
    return deps.deposit(phone, user, Math.round(usd * 100) / 100);
  }


  async function gift(phone: string, user: any, token: StockToken, req: Extract<StockRequest, { intent: "gift" }>) {
    if (!deps.gift) return say(phone, "Gifting isn't available right now.");
    const currency = deps.currencyFor(user);
    const held = await deps.positions.get(user.id, token.address);
    if (held <= 0n) return say(phone, `You don't hold any ${token.ticker}.`);
    const found = await deps.gift.findUser(req.to).catch(() => null);
    // Not on 3riKE yet: the gift is held for that number and they are messaged (only if holding is available).
    if (!found && !deps.gift.hold) return say(phone, "I couldn't find anyone on 3riKE with that number. Ask them to message the bot first, then try again.");
    const to = found ?? { id: "", phone: req.to };
    if (found && to.id === user.id) return say(phone, "That's your own number.");

    let units: bigint;
    let note = "";
    if (req.fraction !== undefined) {
      units = req.fraction >= 1 ? held : (held * BigInt(Math.round(req.fraction * 10_000))) / 10_000n;
    } else if (req.shares !== undefined) {
      // A number of shares, as they said it: shares -> token units (a token is `multiplier` shares).
      units = BigInt(Math.round((req.shares / token.multiplier) * 10 ** token.decimals));
      if (units > held) {
        units = held;
        note = "\n\nThat's more than you hold, so this gifts all of it.";
      }
    } else if (req.amount !== undefined) {
      const cash = inUserCurrency(req.amount, req.currency, currency);
      const priced = await deps.orders.unitsForCash(token, cash, currency);
      if (priced === null) return say(phone, "I couldn't price that right now. Please try again.");
      units = priced;
      if (units > held) {
        units = held;
        note = "\n\nThat's more than you hold, so this gifts all of it.";
      }
    } else {
      return say(phone, `How much ${token.ticker} do you want to gift? For example *gift half my ${token.ticker} to ${req.to}*, *gift 2 shares of ${token.ticker} to ${req.to}* or *gift $5 of ${token.ticker} to ${req.to}*.`);
    }
    if (units <= 0n) return say(phone, "That's too small to gift.");

    // What it is worth, so "0.01" (dollars) and "0.01 shares" can never be mistaken for each other.
    const px = await deps.orders.indicativePrice(token).catch(() => null);
    const worth = px ? (Number(units) / 10 ** token.decimals) * token.multiplier * px.usdPerShare : null;
    const worthText = worth !== null ? ` (about ${deps.money(Math.round(worth * 100) / 100, "USD")})` : "";

    return propose(
      phone, user,
      { id: deps.newId(), kind: "gift", token, currency, units: units.toString(), toUserId: found ? to.id : undefined, toPhone: to.phone, ...(found ? {} : { newMember: true }), ...(req.anonymous ? { anonymous: true } : {}), expiresAt: deps.now() + CONFIRM_TTL_MS },
      `*Gift ${label(token)}* 🎁\n\nYou give: ${sharesText(units, token)} shares${worthText}\nTo: *${to.phone}*\n\n⚠️ Check that number. ${found ? "It arrives straight away and can't be taken back." : "It can't be taken back once they claim it."}${found ? "" : "\n\n📩 That number isn't on 3riKE yet. We'll message them so they can claim it. If they haven't within 30 days, the shares come back to you."}\n${req.anonymous ? "They won't see your name." : "They'll see your name. To stay hidden, send it again with *anonymously* at the end."}${note}`
    );
  }

  async function sell(phone: string, user: any, token: StockToken, req: Extract<StockRequest, { intent: "sell" }>) {
    const currency = deps.currencyFor(user);
    const held = await deps.positions.get(user.id, token.address);
    if (held <= 0n) return say(phone, `You don't hold any ${token.ticker}.`);

    let units: bigint | null = null;
    let note = "";
    if (req.fraction !== undefined) {
      units = req.fraction >= 1 ? held : (held * BigInt(Math.round(req.fraction * 10_000))) / 10_000n;
    } else if (req.amount !== undefined) {
      const cash = inUserCurrency(req.amount, req.currency, currency);
      units = await deps.orders.unitsForCash(token, cash, currency);
      if (units === null) return say(phone, "I couldn't price that right now. Please try again.");
      if (units > held) {
        units = held;
        note = "\n\nThat's more than you hold, so this sells all of it.";
      }
    } else {
      return say(phone, `How much ${token.ticker} do you want to sell? For example *sell half my ${token.ticker}*, *sell all my ${token.ticker}* or *sell 2000 of ${token.ticker}*.`);
    }
    if (units <= 0n) return say(phone, "That's too small to sell.");

    let preview: SellPreview;
    try {
      preview = await deps.orders.previewSell({ token, units, currency });
    } catch (error) {
      return say(phone, userSafe(error, GENERIC_PRICE_ERROR));
    }
    const atLeast = deps.money(Math.floor(preview.estimatedCash * 0.99), currency);
    return propose(
      phone, user,
      { id: deps.newId(), kind: "sell", token, currency, units: units.toString(), expiresAt: deps.now() + CONFIRM_TTL_MS },
      `*Sell ${label(token)}*\n\nYou sell: about ${sharesText(units, token)} shares\nYou get: about *${deps.money(preview.estimatedCash, currency)}*\nWorst case: about ${atLeast} if the price moves\n${costLine(preview, preview.estimatedCash, currency)}${note}`
    );
  }

  // ----- the research assistant -----

  async function ask(phone: string, user: any, question: string, tokens: StockToken[], budget?: { amount: number; currency: string; frequency?: "daily" | "weekly" | "monthly" }, named = true) {
    try {
      const r = await deps.research.ask({ userId: user.id, question, stocks: tokens, budget, currency: deps.currencyFor(user), named });
      if (r.kind === "off") return say(phone, "The research assistant isn't available yet.");
      if (r.kind === "limit") return say(phone, "You've asked a lot of questions today, so I'll pause there. Please try again tomorrow.");
      await say(phone, r.text);
      // One clear suggestion is prepared for them: the real confirm message appears (cost, fees, worst case) and
      // nothing is charged until they type YES. The assistant proposes, the person decides.
      if (r.suggestions?.length === 1) {
        await say(phone, "I've set that up for you. Check the details:");
        await handleOne(phone, user, r.suggestions[0]);
      }
      return;
    } catch {
      // Never show an internal error. The assistant only explains, so nothing was charged or changed.
      return say(phone, "I couldn't answer that just now. Please try again in a moment.");
    }
  }

  const NO_RECURRING = "Repeat buys aren't available yet. To buy once, send *buy 5000 of Tesla*.";

  // ----- following stocks -----

  async function watch(phone: string, user: any, token: StockToken, thresholdPct: number | undefined) {
    const pct = thresholdPct ?? DEFAULT_THRESHOLD_PCT;
    if (!validThreshold(pct)) return say(phone, `Pick a move between ${MIN_THRESHOLD_PCT}% and ${MAX_THRESHOLD_PCT}%, for example *watch ${token.ticker} 3%*.`);
    const existing = await deps.watch.list(user.id);
    if (existing.length >= MAX_WATCHES && !existing.some((w) => w.tokenAddress === token.address)) {
      return say(phone, `You're following ${MAX_WATCHES} stocks, which is the most I can keep an eye on. Stop one first, for example *unwatch ${existing[0].ticker}*.`);
    }
    const refPrice = await deps.watch.price(token.ticker).catch(() => null);
    await deps.watch.add({ userId: user.id, token, thresholdPct: pct, refPrice });
    const now = refPrice ? ` It's $${refPrice.toFixed(2)} a share right now.` : "";
    return say(phone, `*Following ${label(token)}* 👀\n\nI'll message you when the price moves ${pct}% or more.${now}\n\nSee your list: *my watchlist*\nStop following: *unwatch ${token.ticker}*`);
  }

  async function watchlist(phone: string, user: any, stocks: StockToken[] = []) {
    const list = await deps.watch.list(user.id);
    if (list.length === 0) return say(phone, "You're not following any stocks yet.\n\nFollow one and I'll message you when its price moves: *watch Tesla*.");
    // Where each one is now, and how far it has moved since I last told them about it.
    const prices = await Promise.all(list.map((w) => deps.watch.price(w.ticker).catch(() => null)));
    const lines = list.map((w, i) => {
      const name = stocks.find((s) => s.address === w.tokenAddress)?.name;
      const price = prices[i];
      const head = `• *${w.ticker}*${name ? ` ${name}` : ""}${price ? `: $${price.toFixed(2)}` : ""}`;
      let move = "";
      if (price && w.refPrice && w.refPrice > 0) {
        const pct = ((price - w.refPrice) / w.refPrice) * 100;
        move = Math.abs(pct) < 0.05 ? " (no change yet)" : ` (${pct > 0 ? "▲" : "▼"} ${Math.abs(pct).toFixed(1)}% since I last told you)`;
      }
      return `${head}${move}\n   I'll message you at ${w.thresholdPct}%`;
    });
    return say(phone, `*Stocks you follow* 👀\n\n${lines.join("\n\n")}\n\nFollow another: *watch Nvidia*\nStop one: *unwatch ${list[0].ticker}*, or *unwatch all*`);
  }

  async function unwatch(phone: string, user: any, stocks: StockToken[], query: string | undefined, all: boolean | undefined) {
    if (all) {
      const n = await deps.watch.remove(user.id);
      return say(phone, n === 0 ? "You weren't following any stocks." : `Stopped following ${n === 1 ? "your stock" : `all ${n} stocks`}.`);
    }
    if (!query) return say(phone, "Which one? For example *unwatch Tesla*, or *unwatch all*.");
    const token = await resolve(phone, stocks, query, user.id);
    if (!token) return;
    const n = await deps.watch.remove(user.id, token.address);
    return say(phone, n === 0 ? `You weren't following ${token.ticker}.` : `Stopped following ${token.ticker}.`);
  }

  // ----- the entry points -----

  /**
   * Handle a message if it is about stocks. Returns false when it is not, so the
   * caller carries on with its other handlers.
   */
  /**
   * A message, or each line of a multi-line one ("how about TSLA, what's the price?" then "and can it go up?").
   * A multi-line message is split only when EVERY line is about stocks (a stock request, or after the first line a
   * follow-up); anything else is treated as one message, exactly as before, so other parts of the app are never
   * cut up or claimed.
   */
  async function tryHandle(phone: string, user: any, text: string): Promise<boolean> {
    // With the intent engine the whole message is read at once, in context: no splitting into lines.
    if (deps.understand) return handleOne(phone, user, text.trim());
    // Reactions on their own line ("Hmmmm") say nothing about a stock: set them aside.
    const said = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const lines = said.filter((l) => !isInterjection(l));
    if (lines.length === 0) return false;
    if (lines.length === 1 && said.length > 1) return handleOne(phone, user, lines[0]);
    if (lines.length > 1 && lines.length <= 4) {
      const talking = !!deps.recent.get(user.id);
      const allAboutStocks = lines.every((l, i) => parseStockRequestSmart(l) !== null || ((i > 0 || talking) && looksLikeFollowUp(l)));
      if (allAboutStocks) {
        for (const line of lines) await handleOne(phone, user, line);
        return true;
      }
    }
    return handleOne(phone, user, text.trim());
  }

  /** The pattern parser, used when there is no intent engine or it could not decide. */
  async function readByPatterns(user: any, text: string): Promise<StockRequest | null> {
    let req = parseStockRequestSmart(text);
    // "ok lemme do 1 USD": an amount alone, right after a stock came up, answers "how much?".
    // It goes through the normal buy step, which shows the order and waits for YES.
    const addr = deps.recent.get(user.id);
    if (!req && addr) {
      const bare = parseBareAmount(text);
      if (bare) {
        const last = (await deps.stocks().catch(() => [] as StockToken[])).find((x) => x.address === addr);
        if (last) return { intent: "buy", query: last.ticker, amount: bare.amount, currency: bare.currency };
      }
    }
    // "Can it go up?" means nothing alone, but right after talking about a stock it is a question about that stock.
    if (!req && deps.recent.get(user.id) && looksLikeFollowUp(text)) req = { intent: "research", question: text, queries: [] };
    return req;
  }

  async function handleOne(phone: string, user: any, text: string): Promise<boolean> {
    // A gift to a phone number is read by pattern first: it is exact, and the model might take it for a sale.
    let req: StockRequest | null | undefined = parseGiftRequest(text) ?? parseGiftWelcome(text) ?? undefined;
    if (req === undefined && deps.understand && text) {
      const addr = deps.recent.get(user.id);
      const held = await deps.positions.list(user.id).catch(() => [] as Array<{ tokenAddress: string }>);
      // The catalogue is only needed to name what they hold or just discussed.
      const all = addr || held.length ? await deps.stocks().catch(() => [] as StockToken[]) : [];
      const tickerOf = (a: string | null | undefined) => (a ? all.find((x) => x.address === a)?.ticker : undefined);
      req = await deps.understand(text, {
        userId: user.id,
        lastTicker: tickerOf(addr),
        held: held.map((h) => tickerOf(h.tokenAddress)).filter(Boolean) as string[],
        turns: turnsFor(phone),
        currency: deps.currencyFor(user),
      });
      remember(phone, "user", text);
      if (req === null) return false; // not about stocks: the rest of the app takes it
    }
    if (req === undefined) req = await readByPatterns(user, text);
    if (!req) {
      // A message about stocks that we could not read. Logged (the words only) so the phrasings people really use can be added.
      if (mentionsStocks(text, knownStockWords())) logger.info("Stock message not understood", { text: text.slice(0, 120) });
      return false;
    }

    const eligibility = checkStockEligibility({ phone, country: user?.business?.country });
    if (!eligibility.ok) {
      await say(phone, eligibilityMessage(eligibility));
      return true;
    }

    let stocks: StockToken[];
    try {
      stocks = await deps.stocks();
    } catch {
      await say(phone, "Stocks aren't available right now. Please try again shortly.");
      return true;
    }

    switch (req.intent) {
      case "list":
        await list(phone, stocks);
        return true;
      case "holdings":
        await holdings(phone, user, stocks);
        return true;
      case "gift_welcome": {
        // They tapped "My gift": this reply opens the chat with us, so say hello and show what they hold.
        const held = await deps.positions.list(user.id).catch(() => []);
        if (held.length === 0) {
          await say(phone, "🎁 *Got it!* Welcome to 3riKE.\n\nYour gift will show up under *my stocks* as soon as it arrives. Meanwhile, ask me about any stock, like *price of Tesla*.");
          return true;
        }
        await say(phone, "🎁 *Got it!* Your gift has landed. Welcome to 3riKE.\n\nHere's what you hold:");
        await holdings(phone, user, stocks);
        await say(phone, "Ask me anything about stocks, like *price of Tesla*, *buy $5 of Nvidia*, or *gift half my Tesla to 0801…*. Send *help* any time to see what I can do.");
        return true;
      }
      case "quote": {
        const token = await resolve(phone, stocks, req.query, user.id);
        if (token) await quote(phone, token);
        return true;
      }
      case "buy": {
        const blocked = deps.gate ? await deps.gate(user).catch(() => null) : null;
        if (blocked) {
          await say(phone, blocked);
          return true;
        }
        const token = await resolve(phone, stocks, req.query, user.id);
        if (token) await buy(phone, user, token, req.amount, req.currency);
        return true;
      }
      case "sell": {
        const token = await resolve(phone, stocks, req.query, user.id);
        if (token) await sell(phone, user, token, req);
        return true;
      }
      case "gift": {
        const blocked = deps.gate ? await deps.gate(user).catch(() => null) : null;
        if (blocked) {
          await say(phone, blocked);
          return true;
        }
        const token = await resolve(phone, stocks, req.query, user.id);
        if (token) await gift(phone, user, token, req);
        return true;
      }
      case "research": {
        const tokens: StockToken[] = [];
        const lastAddress = deps.recent.get(user.id);
        const lastStock = lastAddress ? stocks.find((x) => x.address === lastAddress) : undefined;
        for (const q of req.queries) {
          // "why is it this high": the words left over are not a stock, they point at the one just discussed.
          if (lastStock && refersBack(req.question) && findStock(stocks, q).kind === "none") {
            if (!tokens.includes(lastStock)) tokens.push(lastStock);
            continue;
          }
          const token = await resolve(phone, stocks, q, user.id);
          if (!token) return true; // resolve() has already said what is wrong
          tokens.push(token);
        }
        if (tokens.length === 0) {
          // No stock named ("why is it up?"): the one they were just talking about.
          if (lastStock) tokens.push(lastStock);
        }
        if (tokens.length === 0) {
          // Otherwise what they hold, so "should I sell?" has something to be about.
          for (const h of (await deps.positions.list(user.id)).slice(0, 3)) {
            const t = stocks.find((x) => x.address === h.tokenAddress);
            if (t) tokens.push(t);
          }
        }
        if (tokens.length === 0) {
          // A conversion question with no context ("how much will 5000 get me"):
          // ask for the stock in its own terms, not with an unrelated example.
          if (/\bget\s+me\b/i.test(req.question)) {
            await say(phone, "Which stock should I price that in? For example: *how much tesla will 5000 get me*.");
            return true;
          }
          await say(phone, "Which stock do you mean? For example: *why is Tesla down?* or *should I buy Nvidia?*");
          return true;
        }
        // A chart for each stock they asked about (up to three, so a comparison can be seen), then the answer.
        // Talking about it keeps it in mind for the next half hour.
        deps.recent.set(user.id, tokens[0].address);
        for (const t of tokens.slice(0, 3)) await deps.chart.send(phone, t.ticker, label(t)).catch(() => false);
        await ask(phone, user, req.question, tokens);
        return true;
      }
      case "plan": {
        // With no budget ("analyze my purse and suggest") the question still goes to the
        // assistant: it can see their portfolio and talk through options. It can only
        // propose a concrete order when a budget was stated, so nothing here can suggest
        // amounts out of thin air.
        const currency = deps.currencyFor(user);
        const budget = req.budget === undefined
          ? undefined
          : { amount: inUserCurrency(req.budget, req.currency, currency), currency, frequency: req.frequency };
        // The catalogue slice is what's available, not what they named: say so.
        await ask(phone, user, req.question, stocks.slice(0, 5), budget, false);
        // Remember what was discussed, so "why is it up?" and "how much will
        // 5000 get me?" afterwards have something to be about.
        if (stocks.length) deps.recent.set(user.id, stocks[0].address);
        return true;
      }
      case "say":
        await say(phone, req.text);
        return true;
      case "stocks_help":
        await say(phone, STOCKS_HELP);
        return true;
      case "wallet":
        await walletInfo(phone, user);
        return true;
      case "fund":
        await fund(phone, user, req);
        return true;
      case "deposit":
        await deposit(phone, user, req);
        return true;
      case "buy_hint": {
        // They want to buy but did not say how much: show how, never guess an order.
        // Name their wallet balance: "buy from my wallet balance" is exactly this question.
        const hit = req.query ? findStock(stocks, req.query) : null;
        const t = hit?.kind === "found" ? hit.stock : null;
        // Remember it: the next message ("how much will 500 get me?") is about this stock.
        if (t) deps.recent.set(user.id, t.address);
        const currency = deps.currencyFor(user);
        const bal = await deps.balanceOf(user.id, currency).catch(() => null);
        const have = bal === null ? "" : bal > 0 ? ` Your stocks wallet has ${deps.money(bal, currency)}.` : " Your stocks wallet is empty right now. Add money first: *add $20 to my stocks wallet*.";
        await say(phone, t ? `How much ${t.name} (${t.ticker}) would you like to buy? For example: *buy 5000 of ${t.ticker}*.${have}` : `Which stock, and how much? For example: *buy 5000 of Nvidia*. Send *stocks* to see how it works.${have}`);
        return true;
      }
      case "sell_hint": {
        const hit = req.query ? findStock(stocks, req.query) : null;
        const t = hit?.kind === "found" ? hit.stock : null;
        if (t) {
          deps.recent.set(user.id, t.address);
          await say(phone, `How much ${t.ticker} would you like to sell? For example: *sell half my ${t.ticker}* or *sell all my ${t.ticker}*.`);
          return true;
        }
        // No stock named: say which ones they hold, so the next message can be exact.
        const held = (await deps.positions.list(user.id).catch(() => [])).map((h: any) => stocks.find((x) => x.address === h.tokenAddress)?.ticker).filter(Boolean) as string[];
        await say(phone, held.length ? `Which one? You hold ${held.join(", ")}.\n\nFor example: *sell all my ${held[0]}* or *sell half my ${held[0]}*.` : "You don't hold any stocks yet. Try *buy 5000 of Tesla*.");
        return true;
      }
      case "watch": {
        const token = await resolve(phone, stocks, req.query, user.id);
        if (token) await watch(phone, user, token, req.thresholdPct);
        return true;
      }
      case "unwatch":
        await unwatch(phone, user, stocks, req.query, req.all);
        return true;
      case "watchlist":
        await watchlist(phone, user, stocks);
        return true;
      case "brief":
        await deps.brief.set(user.id, req.on);
        await say(phone, req.on ? "*Morning brief on* ☀️\n\nAbout 8am each day I'll send the prices of the stocks you hold or follow. Follow one with *watch Tesla*.\n\nStop any time: *stop my morning brief*." : "Morning brief off. Say *morning brief* any time to turn it back on.");
        return true;
      case "recurring_buy":
        await say(phone, NO_RECURRING);
        return true;
    }
  }

  /** The person is answering a pending order. */
  async function handleConfirm(phone: string, user: any, flowData: Record<string, unknown>, text: string, action?: string): Promise<unknown> {
    let answer = (text || "").trim();
    // A tap on a button. It only counts for the quote it was sent with: a tap on an older message is told so, and the
    // quote waiting now is left exactly as it is.
    const tap = /^stk_(yes|no):(.+)$/.exec(action ?? "");
    if (tap) {
      if (!(flowData as { id?: string })?.id || tap[2] !== (flowData as { id?: string }).id) {
        return say(phone, "That was an older quote, so I haven't done anything with it. Send your request again for a fresh one.");
      }
      answer = tap[1] === "yes" ? "yes" : "no";
    }
    if ((flowData as { kind?: string })?.kind === "fund") return handleFundConfirm(phone, user, flowData as unknown as PendingFund, answer);
    const pending = flowData as unknown as PendingStockOrder;

    if (!pending?.id || !pending.token) {
      await deps.resetSession(user.id);
      return say(phone, "There's nothing waiting for your confirmation.");
    }

    if (NO.test(answer)) {
      await deps.resetSession(user.id);
      return say(phone, "Cancelled. Nothing was charged.");
    }

    if (!YES.test(answer)) {
      // Something else: a new request replaces the old one; anything else is a nudge.
      if (parseStockRequest(answer)) {
        await deps.resetSession(user.id);
        if (await tryHandle(phone, user, answer)) return;
      }
      return say(phone, "Reply *YES* to confirm or *NO* to cancel.");
    }

    if (deps.now() > pending.expiresAt) {
      await deps.resetSession(user.id);
      return say(phone, "That quote has expired because prices move. Send your request again for a fresh one.");
    }

    // One fixed reference per confirmation: a second yes resumes this order, it never makes another.
    const reference = `stk:${pending.id}`;
    await deps.resetSession(user.id);

    if (pending.kind === "gift") return confirmGift(phone, user, pending, reference);

    try {
      const order =
        pending.kind === "buy"
          ? await deps.orders.placeBuy({ reference, userId: user.id, token: pending.token, cashAmount: pending.cashAmount!, currency: pending.currency })
          : await deps.orders.placeSell({ reference, userId: user.id, token: pending.token, units: BigInt(pending.units!), currency: pending.currency });
      return say(phone, await outcomeMessage(order, pending, user.id));
    } catch (error) {
      return say(phone, userSafe(error, GENERIC_PLACE_ERROR));
    }
  }

  /** A gift for a number not on 3riKE: hold the shares, then message that number (the template, since they have never written to us). */
  async function confirmNewMemberGift(phone: string, user: any, pending: PendingStockOrder, reference: string) {
    if (!deps.gift?.hold || !pending.toPhone || !pending.units) return say(phone, "Gifting isn't available right now.");
    const units = BigInt(pending.units);
    try {
      await deps.gift.hold({ reference, fromUserId: user.id, toPhone: pending.toPhone, tokenAddress: pending.token.address, units, anonymous: !!pending.anonymous, senderName: user.name ? String(user.name) : null });
    } catch (error) {
      if ((error as any)?.name === "GiftRefused") return say(phone, (error as Error).message);
      if (/Insufficient/i.test(String((error as Error)?.message))) return say(phone, `You no longer hold that much ${pending.token.ticker}, so nothing was sent.`);
      return say(phone, userSafe(error, "Something went wrong with that gift. If your shares moved, they are held safely and will be sorted automatically. Send *my stocks* to check."));
    }
    const shares = sharesText(units, pending.token);
    const from = pending.anonymous ? null : user.name ? String(user.name) : "A friend on 3riKE";
    const caption = `🎁 *${from ?? "Someone"} just gifted you ${shares} shares of ${label(pending.token)}!*\n\nSend *my gift* to unwrap it.`;
    // claim: the shares are held until they send "my gift", so the card says that and not "my stocks".
    const card = { from, shares, ticker: pending.token.ticker, company: pending.token.name, iconUrl: pending.token.iconUrl ?? null, claim: true };
    const told = deps.giftCard ? await deps.giftCard(pending.toPhone, card, caption).catch(() => false) : false;
    return say(
      phone,
      told
        ? `*Gifted* 🎁\n\n${shares} shares of ${label(pending.token)} are waiting for ${pending.toPhone}. They aren't on 3riKE yet, so we've messaged them to claim it. If nobody claims it in 30 days, it comes back to you.`
        : `*Gift held* 🎁\n\n${shares} shares of ${label(pending.token)} are waiting for ${pending.toPhone}. We couldn't message them just now. Ask them to message 3riKE Pay and send *my gift*. If nobody claims it in 30 days, it comes back to you.`
    );
  }

  async function confirmGift(phone: string, user: any, pending: PendingStockOrder, reference: string) {
    if (pending.newMember) return confirmNewMemberGift(phone, user, pending, reference);
    if (!deps.gift || !pending.toUserId || !pending.units) return say(phone, "Gifting isn't available right now.");
    try {
      await deps.gift.give({ reference, fromUserId: user.id, toUserId: pending.toUserId, tokenAddress: pending.token.address, units: BigInt(pending.units) });
    } catch (error) {
      if (/Insufficient/i.test(String((error as Error)?.message))) return say(phone, `You no longer hold that much ${pending.token.ticker}, so nothing was sent.`);
      return say(phone, userSafe(error, "Something went wrong with that gift. If your shares moved, they will be sorted automatically. Send *my stocks* to check."));
    }
    const shares = sharesText(BigInt(pending.units), pending.token);
    // Named: their name, or "a friend" when none is saved (never their number). Anonymous: no name at all.
    const from = pending.anonymous ? null : user.name ? String(user.name) : "A friend on 3riKE";
    if (pending.toPhone) {
      const caption = `🎁 *${from ?? "Someone"} just gifted you ${shares} shares of ${label(pending.token)}!*\n\nSend *my stocks* to see them.`;
      const card = { from, shares, ticker: pending.token.ticker, company: pending.token.name, iconUrl: pending.token.iconUrl ?? null };
      const withPicture = deps.giftCard ? await deps.giftCard(pending.toPhone, card, caption).catch(() => false) : false;
      if (!withPicture) await deps.send(pending.toPhone, caption).catch(() => null);
    }
    return say(phone, `*Gifted* 🎁\n\n${shares} shares of ${label(pending.token)} sent to ${pending.toPhone ?? "them"}. They've been told.`);
  }

  async function handleFundConfirm(phone: string, user: any, pending: PendingFund, answer: string): Promise<unknown> {
    if (NO.test(answer)) {
      await deps.resetSession(user.id);
      return say(phone, "Cancelled. Nothing was moved.");
    }
    if (!YES.test(answer)) {
      if (parseStockRequest(answer)) {
        await deps.resetSession(user.id);
        if (await tryHandle(phone, user, answer)) return;
      }
      return say(phone, "Reply *YES* to confirm or *NO* to cancel.");
    }
    if (deps.now() > pending.expiresAt) {
      await deps.resetSession(user.id);
      return say(phone, "That rate has expired. Send your request again for a fresh one.");
    }
    // One fixed reference per confirmation: a second yes finds the move already done.
    const reference = `stkfund:${pending.id}`;
    await deps.resetSession(user.id);
    try {
      const r = await deps.wallet.fund({ reference, userId: user.id, fromCurrency: pending.fromCurrency, amount: pending.sourceAmount });
      return say(phone, `*Moved* ✓\n\n${deps.money(r.sourceAmount, r.fromCurrency)} → *${deps.money(r.usd, "USD")}*\nStocks wallet: ${deps.money(r.balance, "USD")}\n\nNow buy something: *buy $10 of Tesla*.`);
    } catch (error) {
      return say(phone, userSafe(error, "Something went wrong moving that money. If your balance changed, it will be sorted automatically. Send *my stocks wallet* to check."));
    }
  }

  async function outcomeMessage(order: StockOrderRow, pending: PendingStockOrder, userId: string): Promise<string> {
    const t = pending.token;
    switch (order.state) {
      case "filled": {
        const balance = await deps.balanceOf(userId, order.currency).catch(() => null);
        const left = balance === null ? "" : `\nBalance: ${deps.money(balance, order.currency)}`;
        return order.side === "buy"
          ? `*Bought* ✓\n\n${sharesText(order.tokenUnits, t)} shares of ${label(t)}\nPaid: ${deps.money(order.cashAmount, order.currency)}${left}\n\nSee everything you hold: *my stocks*`
          : `*Sold* ✓\n\n${sharesText(order.tokenUnits, t)} shares of ${label(t)}\nReceived: ${deps.money(order.cashAmount, order.currency)}${left}`;
      }
      case "refunded":
        return order.side === "buy"
          ? `The trade couldn't be completed at an acceptable price, so ${deps.money(order.cashAmount, order.currency)} was returned to your balance. Nothing was lost.`
          : `The trade couldn't be completed at an acceptable price, so your shares were returned.`;
      case "failed":
        return `That order didn't go through, and nothing was charged. ${order.failure ?? ""}`.trim();
      default:
        return "Your order is being processed. We'll message you as soon as it's done.";
    }
  }

  /**
   * The message for an order that has now finished, sent to its owner. Used for
   * orders resolved later than the person's own confirmation (a slow venue).
   */
  function settledMessage(order: StockOrderRow, token: StockToken | undefined): string | null {
    if (order.state !== "filled" && order.state !== "refunded") return null;
    const name = token ? label(token) : "your stock";
    const shares = token ? sharesText(order.tokenUnits, token) : "";
    if (order.state === "filled") {
      return order.side === "buy"
        ? `Your order is complete. You bought about ${shares} shares of ${name} for ${deps.money(order.cashAmount, order.currency)}.`
        : `Your order is complete. You sold about ${shares} shares of ${name} and received ${deps.money(order.cashAmount, order.currency)}.`;
    }
    return order.side === "buy"
      ? `Your ${name} order couldn't be completed at an acceptable price, so ${deps.money(order.cashAmount, order.currency)} was returned to your balance.`
      : `Your ${name} sale couldn't be completed at an acceptable price, so your shares were returned.`;
  }

  /** `/stocks`, `/stock TSLA` and `/portfolio`. */
  async function handleCommand(phone: string, user: any, command: string, args: string): Promise<boolean> {
    const a = args.trim();
    if (command === "stocks" && !a) {
      await say(phone, STOCKS_HELP);
      return true;
    }
    const text = command === "portfolio" || command === "holdings" ? "my stocks" : command === "stock" && a ? `price of ${a}` : "list stocks";
    return tryHandle(phone, user, text);
  }

  return { tryHandle, handleConfirm, handleCommand, settledMessage };
}
