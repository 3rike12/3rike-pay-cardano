import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", stocks: { blockUs: true } }));
vi.mock("@/config", () => ({ config: cfg }));

import { createStockBot, CONFIRM_TTL_MS, type StockBotDeps } from "@/bot/stocks";
import type { StockToken } from "@/services/stocks";
import { OrderRefused } from "@/services/orderErrors";
import { parseStockRequest } from "@/utils/stockNlu";

const ONE = 100_000_000n;
const tok = (symbol: string, name: string, n: number, multiplier = 1): StockToken => ({
  address: `0x${n.toString(16).padStart(40, "0")}`, symbol: `${symbol}c`, ticker: symbol, name, decimals: 8, multiplier, navPrice: null, navUpdatedAt: null, isin: null,
});
const TSLA = tok("TSLA", "Tesla, Inc.", 1);
const NVDA = tok("NVDA", "NVIDIA Corporation", 2);
const MSFT = tok("MSFT", "Microsoft Corporation", 3);
const MSTR = tok("MSTR", "MicroStrategy Incorporated", 4);
const CATALOGUE = [TSLA, NVDA, MSFT, MSTR];

const NG = { id: "u1", business: { country: "NG" } };
const PHONE = "2348012345678";

let sent: string[];
let charts: string[];
let chartWorks: boolean;
let session: Record<string, any> | null;
let now: number;
let nextId: number;
let held: Map<string, bigint>;
let balance: number;
let placed: any[];
let funded: any[] = [];
let deposits: number[] = [];
let asked: any[];
let researchReply: any;
let briefs: Array<[string, boolean]>;
let remembered: Map<string, string>;
let costsUsd: Record<string, number>;
let watches: any[];
let watchPrice: number | null;
let venuePrice: { usdPerShare: number } | null;
let marketReply: any;
const last = () => sent[sent.length - 1] ?? "";

function makeBot(over: Partial<StockBotDeps> = {}) {
  const deps: StockBotDeps = {
    send: async (_p, t) => void sent.push(t),
    stocks: async () => CATALOGUE,
    setSession: async (_u, d) => void (session = d),
    resetSession: async () => void (session = null),
    currencyFor: () => "NGN",
    money: (a, c) => `${c} ${a.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
    convert: (a, from, to) => {
      const perUsd: Record<string, number> = { USD: 1, NGN: 1500, KES: 130 };
      return (a / perUsd[from]) * perUsd[to];
    },
    balanceOf: async () => balance,
    businessCurrencyFor: () => "NGN",
    wallet: {
      previewFund: ({ fromCurrency, amount }) => ({ fromCurrency, sourceAmount: amount, usd: Math.floor((amount / 1500) * 100) / 100 }),
      fund: async (p) => {
        funded.push(p);
        return { fromCurrency: p.fromCurrency, sourceAmount: p.amount, usd: Math.floor((p.amount / 1500) * 100) / 100, balance: 7 };
      },
    },
    deposit: async (_p, _u, usd) => void deposits.push(usd),
    orders: {
      previewBuy: async ({ cashAmount }) => ({
        usd: cashAmount / 1500, usdcUnits: 0n, estimatedTokenUnits: BigInt(Math.round((cashAmount / 1500 / 100) * 1e8)),
        estimatedShares: 0, minTokenUnits: BigInt(Math.round((cashAmount / 1500 / 100) * 1e8 * 0.99)), priceImpactBps: 10, fx: {} as any,
      }),
      previewSell: async ({ units }) => ({
        estimatedUsdcUnits: 0n, estimatedCash: (Number(units) / 1e8) * 100 * 1500, minUsdcUnits: 0n, priceImpactBps: 10, fx: {} as any,
      }),
      placeBuy: async (p) => (placed.push({ kind: "buy", ...p }), { state: "filled", side: "buy", tokenUnits: ONE, cashAmount: p.cashAmount, currency: p.currency } as any),
      placeSell: async (p) => (placed.push({ kind: "sell", ...p }), { state: "filled", side: "sell", tokenUnits: p.units, cashAmount: 150_000, currency: p.currency } as any),
      indicativePrice: async () => venuePrice,
      unitsForCash: async (_t, cash) => BigInt(Math.round((cash / 1500 / 100) * 1e8)),
    },
    positions: {
      list: async () => [...held.entries()].filter(([, u]) => u > 0n).map(([tokenAddress, units]) => ({ tokenAddress, units })),
      get: async (_u, t) => held.get(t) ?? 0n,
    },
    recent: { get: (u) => remembered.get(u) ?? null, set: (u, a) => void remembered.set(u, a) },
    brief: { set: async (u, on) => void briefs.push([u, on]) },
    costs: async () => costsUsd,
    watch: {
      list: async () => watches,
      add: async (p) => void (watches = [...watches.filter((w) => w.tokenAddress !== p.token.address), { id: `w${watches.length}`, userId: p.userId, tokenAddress: p.token.address, ticker: p.token.ticker, thresholdPct: p.thresholdPct, refPrice: p.refPrice, lastAlertAt: null }]),
      remove: async (_u, a) => { const n = a ? watches.filter((w) => w.tokenAddress === a).length : watches.length; watches = a ? watches.filter((w) => w.tokenAddress !== a) : []; return n; },
      price: async () => watchPrice,
    },
    market: { quote: async () => marketReply },
    chart: {
      send: async (_p, ticker, label) => {
        if (!chartWorks) return false;
        charts.push(ticker);
        sent.push(`[chart] ${label}`);
        return true;
      },
    },
    research: { ask: async (p) => (asked.push(p), researchReply) },
    newId: () => `id${++nextId}`,
    now: () => now,
    ...over,
  };
  return createStockBot(deps);
}

let bot = makeBot();

beforeEach(() => {
  sent = [];
  charts = [];
  chartWorks = true;
  session = null;
  now = 1_000_000;
  nextId = 0;
  held = new Map();
  balance = 100_000;
  placed = [];
  funded = [];
  deposits = [];
  asked = [];
  researchReply = { kind: "text", text: "Tesla is up 6% recently." };
  venuePrice = { usdPerShare: 412.3456 };
  costsUsd = {};
  briefs = [];
  remembered = new Map();
  watches = [];
  watchPrice = 250;
  marketReply = { price: 188.5, changePercent: 4.7, asOf: "2026-11-25" };
  cfg.stocks = { blockUs: true };
  bot = makeBot();
});

describe("messages that are not about stocks", () => {
  it.each(["hello", "balance", "2 waters at 1500", "send 5000 to 0123456789 gtbank", "add money", "/topup 5000", "yes", ""])("%j is left alone", async (text) => {
    expect(await bot.tryHandle(PHONE, NG, text)).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("looking", () => {
  it("lists what can be bought", async () => {
    await bot.tryHandle(PHONE, NG, "what stocks can i buy");
    expect(last()).toContain("TSLA");
    expect(last()).toContain("NVDA");
  });

  it("sends the chart first, then what buying costs here", async () => {
    await bot.tryHandle(PHONE, NG, "price of tesla");
    expect(charts).toEqual(["TSLA"]);
    expect(sent[0]).toContain("[chart]");
    expect(last()).toContain("$412.35 per share");
    expect(last()).toContain("buy 5000 of TSLA");
  });

  it("falls back to words when no chart can be drawn", async () => {
    chartWorks = false;
    await bot.tryHandle(PHONE, NG, "price of tesla");
    expect(charts).toEqual([]);
    expect(last()).toContain("$188.50 per share");
    expect(last()).toContain("up 4.7%");
  });

  it("says so, rather than inventing a price, when there is none", async () => {
    chartWorks = false;
    marketReply = null;
    venuePrice = null;
    await bot.tryHandle(PHONE, NG, "price of tesla");
    expect(last()).toContain("not available");
    expect(last()).not.toMatch(/\$\d/);
  });

  it("shows holdings with what each is worth now, and the total", async () => {
    held.set(TSLA.address, 3n * ONE);
    await bot.tryHandle(PHONE, NG, "my stocks");
    expect(last()).toContain("*TSLA*: 3 shares");
    // 3 shares x $412.3456 x 1500 = NGN 1,855,555
    expect(last()).toContain("NGN 1,855,555");
    expect(last()).toContain("Total: about NGN 1,855,555");
  });

  it("shows profit and loss against what they paid, per stock and overall", async () => {
    held.set(TSLA.address, 3n * ONE);
    costsUsd = { TSLA: 1000 }; // worth 3 x 412.3456 = $1,237.04, so +$237.04 = NGN +355,555 on NGN 1,500,000 paid (+23.7%)
    await bot.tryHandle(PHONE, NG, "my stocks");
    expect(last()).toContain("▲ +NGN 355,555 (+23.7%) on NGN 1,500,000 paid");
    expect(last()).toContain("overall");
  });

  it("shows a loss as a loss", async () => {
    held.set(TSLA.address, 3n * ONE);
    costsUsd = { TSLA: 1500 };
    await bot.tryHandle(PHONE, NG, "my stocks");
    expect(last()).toContain("▼ -NGN");
    expect(last()).toMatch(/\(-\d+\.\d%\)/);
  });

  it("shows no profit line for a stock whose cost is not known, and no overall figure", async () => {
    held.set(TSLA.address, 3n * ONE);
    costsUsd = {};
    await bot.tryHandle(PHONE, NG, "my stocks");
    expect(last()).not.toContain("paid");
    expect(last()).not.toContain("overall");
  });

  it("shows holdings without a total when a price is missing", async () => {
    held.set(TSLA.address, 3n * ONE);
    venuePrice = null;
    await bot.tryHandle(PHONE, NG, "my stocks");
    expect(last()).toContain("3 shares");
    expect(last()).not.toContain("Total");
  });

  it("says plainly when they hold nothing", async () => {
    await bot.tryHandle(PHONE, NG, "my stocks");
    expect(last()).toContain("don't hold any stocks");
  });
});

describe("buying: nothing is charged until they say yes", () => {
  it("shows the cost, what they get, the worst case and the balance after, then waits", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    const m = last();
    expect(m).toContain("*Buy Tesla, Inc. (TSLA)*");
    expect(m).toContain("You pay: *NGN 6,000* (about $4.00)");
    expect(m).toContain("Fee NGN 0 · price impact about 0.10% · rate NGN 1,500 = $1");
    expect(m).toContain("shares* at $100.00 each");
    expect(m).toContain("Worst case");
    expect(m).toContain("Balance after: NGN 94,000");
    expect(m).toContain("Reply *YES*");
    expect(placed).toEqual([]);
    expect(session?.kind).toBe("buy");
  });

  it("tells them how short they are and how to fix it", async () => {
    balance = 2_000;
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    expect(last()).toContain("NGN 4,000 short");
    expect(last()).toContain("add $");
    expect(last()).toContain("stocks wallet");
    expect(session).toBeNull();
  });

  it("understands an amount in dollars and converts it to their balance currency", async () => {
    await bot.tryHandle(PHONE, NG, "buy $10 of nvidia");
    expect(session?.cashAmount).toBe(15_000);
  });

  it("YES places the order once, with a stable reference, and reports it with the new balance", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    const pending = session!;
    await bot.handleConfirm(PHONE, NG, pending, "yes");
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ kind: "buy", reference: `stk:${pending.id}`, cashAmount: 6000, currency: "NGN" });
    expect(last()).toContain("*Bought*");
    expect(last()).toContain("Paid: NGN 6,000");
    expect(last()).toContain("Balance: NGN 100,000");
    expect(session).toBeNull();
  });

  it("a second YES for the same confirmation uses the same reference, never a new order", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    const pending = { ...session! };
    await bot.handleConfirm(PHONE, NG, pending, "yes");
    await bot.handleConfirm(PHONE, NG, pending, "yes");
    expect(new Set(placed.map((p) => p.reference)).size).toBe(1);
  });

  it("NO cancels and charges nothing", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    await bot.handleConfirm(PHONE, NG, session!, "no");
    expect(placed).toEqual([]);
    expect(last()).toContain("Nothing was charged");
  });

  it("an old quote is refused and asked again", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    now += CONFIRM_TTL_MS + 1;
    await bot.handleConfirm(PHONE, NG, session!, "yes");
    expect(placed).toEqual([]);
    expect(last()).toContain("expired");
  });

  it("a refused amount is explained in the venue's own words", async () => {
    const strict = makeBot({ orders: { ...(makeBot as any), previewBuy: async () => { throw new OrderRefused("The minimum order is about $5."); } } as any });
    await strict.tryHandle(PHONE, NG, "buy 100 of tesla");
    expect(last()).toContain("minimum order");
  });

  it("says so when the stock is not on the list, and charges nothing", async () => {
    await bot.tryHandle(PHONE, NG, "buy 5000 of zzzcorp");
    expect(last()).toContain("couldn't find a stock");
    expect(session).toBeNull();
  });

  it("a repeat buy is not available: it says so and offers a one-off", async () => {
    await bot.tryHandle(PHONE, NG, "buy 2000 of apple every friday");
    expect(placed).toEqual([]);
    expect(session).toBeNull();
  });

  it("reads an amount glued to the ticker", async () => {
    await bot.tryHandle(PHONE, NG, "Buy 40tsla");
    expect(placed).toEqual([]);
    expect(session).toMatchObject({ kind: "buy", cashAmount: 40 });
    expect(last()).toContain("TSLA");
  });

  it("names the wallet balance when asking which stock and how much", async () => {
    await bot.tryHandle(PHONE, NG, "I want to buy tsla");
    expect(last()).toContain("NGN 100,000");
    expect(last()).toContain("How much Tesla");
  });

  it("a plan leaves what was discussed in mind for follow-ups", async () => {
    await bot.tryHandle(PHONE, NG, "I have 5000 a week, what should I buy");
    await bot.tryHandle(PHONE, NG, "how much will 0.5 USD get me");
    expect(asked.at(-1)!.stocks.map((s: StockToken) => s.ticker)).toEqual(["TSLA"]);
  });

  it("a buy started for a stock stays in mind for 'how much will 500 naira get me'", async () => {
    await bot.tryHandle(PHONE, NG, "I want to buy tsla");
    await bot.tryHandle(PHONE, NG, "How much will 500 naira get me");
    expect(asked.at(-1)!.stocks.map((s: StockToken) => s.ticker)).toEqual(["TSLA"]);
    expect(sent.join("\n")).not.toContain("Which stock should I price that in?");
  });

  it("an amount alone after a stock came up is the answer to 'how much?'", async () => {
    await bot.tryHandle(PHONE, NG, "I want to buy tsla");
    await bot.tryHandle(PHONE, NG, "Okay fuck it lemme do one USD then");
    expect(sent.join("\n")).not.toContain("Stocks you can buy");
    expect(last()).toMatch(/TSLA|Tesla/);
    expect(last()).toMatch(/YES|confirm/i);
  });

  it("an amount alone with no stock in mind is left alone", async () => {
    expect(await bot.tryHandle(PHONE, NG, "lemme do 1 USD")).toBe(false);
  });

  it("a conversion question with no context asks for the stock in its own terms", async () => {
    await bot.tryHandle(PHONE, NG, "how much will 5000 get me");
    expect(last()).toContain("Which stock should I price that in?");
    expect(asked).toEqual([]);
  });
});

describe("selling", () => {
  it("shows what they sell and get, and YES sells the exact units shown", async () => {
    held.set(TSLA.address, 4n * ONE);
    await bot.tryHandle(PHONE, NG, "sell half my tesla");
    expect(last()).toContain("*Sell Tesla, Inc. (TSLA)*");
    expect(last()).toContain("2 shares");
    await bot.handleConfirm(PHONE, NG, session!, "yes");
    expect(placed[0]).toMatchObject({ kind: "sell", units: 2n * ONE });
    expect(last()).toContain("*Sold*");
  });

  it("will not sell what they do not hold", async () => {
    await bot.tryHandle(PHONE, NG, "sell all my tesla");
    expect(last()).toContain("don't hold any TSLA");
    expect(placed).toEqual([]);
  });
});

describe("gifting", () => {
  const gifts: any[] = [];
  const toldFriend: Array<[string, string]> = [];
  const giftBot = () => {
    gifts.length = 0;
    toldFriend.length = 0;
    return makeBot({
      send: async (p, t) => void (p === "08099990000" ? toldFriend.push([p, t]) : sent.push(t)),
      gift: {
        findUser: async (phone) => (phone === "08099990000" ? { id: "friend", phone: "08099990000" } : null),
        give: async (p) => void gifts.push(p),
      },
    });
  };

  it("shows the gift, and YES moves the shares and tells the friend", async () => {
    held.set(TSLA.address, 4n * ONE);
    bot = giftBot();
    await bot.tryHandle(PHONE, NG, "gift half my tesla to 08099990000");
    expect(last()).toContain("*Gift Tesla, Inc. (TSLA)*");
    expect(last()).toContain("2 shares");
    expect(last()).toContain("*08099990000*");
    expect(last()).toContain("Check that number");
    await bot.handleConfirm(PHONE, NG, session!, "yes");
    expect(gifts[0]).toMatchObject({ toUserId: "friend", units: 2n * ONE });
    expect(last()).toContain("*Gifted*");
    expect(toldFriend[0][1]).toContain("just gifted you");
  });

  it("a number of shares is gifted as shares, and the confirm shows what it is worth", async () => {
    held.set(TSLA.address, 4n * ONE);
    bot = giftBot();
    await bot.tryHandle(PHONE, NG, "gift 2 shares of tesla to 08099990000");
    expect(last()).toContain("You give: 2 shares (about USD 824.69)");
    await bot.handleConfirm(PHONE, NG, session!, "yes");
    expect(gifts[0]).toMatchObject({ units: 2n * ONE });
  });

  it("a dollar amount is gifted as its worth, and says how many shares that is", async () => {
    held.set(TSLA.address, 4n * ONE);
    bot = giftBot();
    await bot.tryHandle(PHONE, NG, "gift $100 of tesla to 08099990000");
    expect(last()).toMatch(/You give: [\d.]+ shares \(about USD [\d.]+\)/);
  });

  it("sends the picture with the gift, naming the sender, or hiding them when anonymous", async () => {
    held.set(TSLA.address, 4n * ONE);
    const cards: any[] = [];
    const make = () => makeBot({
      send: async (_p, t) => void sent.push(t),
      gift: { findUser: async () => ({ id: "friend", phone: "08099990000" }), give: async () => undefined },
      giftCard: async (_p, card, caption) => (cards.push({ card, caption }), true),
    });
    bot = make();
    await bot.tryHandle(PHONE, { ...NG, name: "Ada" }, "gift half my tesla to 08099990000");
    await bot.handleConfirm(PHONE, { ...NG, name: "Ada" }, session!, "yes");
    expect(cards[0].card).toMatchObject({ from: "Ada", shares: "2", ticker: "TSLA" });
    expect(cards[0].caption).toContain("Ada just gifted you");
    await bot.tryHandle(PHONE, { ...NG, name: "Ada" }, "gift half my tesla to 08099990000 anonymously");
    expect(last()).toContain("won't see your name");
    await bot.handleConfirm(PHONE, { ...NG, name: "Ada" }, session!, "yes");
    expect(cards[1].card.from).toBeNull();
    expect(cards[1].caption).toContain("Someone just gifted you");
    expect(cards[1].caption).not.toContain("Ada");
  });

  it("falls back to the text when the picture cannot be sent", async () => {
    held.set(TSLA.address, 4n * ONE);
    const told: string[] = [];
    bot = makeBot({
      send: async (p, t) => void (p === "08099990000" ? told.push(t) : sent.push(t)),
      gift: { findUser: async () => ({ id: "friend", phone: "08099990000" }), give: async () => undefined },
      giftCard: async () => false,
    });
    await bot.tryHandle(PHONE, NG, "gift half my tesla to 08099990000");
    await bot.handleConfirm(PHONE, NG, session!, "yes");
    expect(told[0]).toContain("just gifted you");
  });

  it("tapping My gift welcomes them and shows what they hold", async () => {
    held.set(TSLA.address, 2n * ONE);
    bot = giftBot();
    await bot.tryHandle(PHONE, NG, "My gift");
    const all = sent.join("\n---\n");
    expect(all).toContain("Got it!");
    expect(all).toContain("Your gift has landed");
    expect(all).toContain("TSLA");
    expect(all).toContain("Ask me anything about stocks");
  });

  it("tapping My gift with nothing held yet still says hello", async () => {
    bot = giftBot();
    await bot.tryHandle(PHONE, NG, "My gift");
    expect(last()).toContain("Welcome to 3riKE");
    expect(last()).toContain("price of Tesla");
  });

  describe("to a number that is not on 3riKE yet", () => {
    const held_: any[] = [];
    const cards: any[] = [];
    const make = (over: Partial<StockBotDeps> = {}) =>
      makeBot({
        send: async (_p, t) => void sent.push(t),
        gift: {
          findUser: async () => null,
          give: async () => undefined,
          hold: async (p) => void held_.push(p),
        },
        giftCard: async (p, card, caption) => (cards.push({ p, card, caption }), true),
        ...over,
      });

    it("shows that they will be messaged, and YES holds the gift and sends the message", async () => {
      held.set(TSLA.address, 4n * ONE);
      held_.length = 0;
      cards.length = 0;
      bot = make();
      await bot.tryHandle(PHONE, { ...NG, name: "Chibuikem" }, "gift half my tesla to 08033059673");
      expect(last()).toContain("*08033059673*");
      expect(last()).toContain("isn't on 3riKE yet");
      await bot.handleConfirm(PHONE, { ...NG, name: "Chibuikem" }, session!, "yes");
      expect(held_[0]).toMatchObject({ toPhone: "08033059673", units: 2n * ONE, anonymous: false, senderName: "Chibuikem" });
      expect(cards[0].p).toBe("08033059673");
      expect(cards[0].caption).toContain("Chibuikem just gifted you");
      expect(last()).toContain("we've messaged them");
    });

    it("tells the sender when the message could not be sent, and that the gift is kept", async () => {
      held.set(TSLA.address, 4n * ONE);
      bot = make({ giftCard: async () => false });
      await bot.tryHandle(PHONE, NG, "gift half my tesla to 08033059673 anonymously");
      await bot.handleConfirm(PHONE, NG, session!, "yes");
      expect(last()).toContain("*Gift held*");
      expect(last()).toContain("my gift");
    });

    it("says the daily limit in plain words", async () => {
      held.set(TSLA.address, 4n * ONE);
      bot = make({
        gift: {
          findUser: async () => null,
          give: async () => undefined,
          hold: async () => { throw Object.assign(new Error("You can gift to 5 new people a day. Please try again tomorrow."), { name: "GiftRefused" }); },
        },
      });
      await bot.tryHandle(PHONE, NG, "gift half my tesla to 08033059673");
      await bot.handleConfirm(PHONE, NG, session!, "yes");
      expect(last()).toContain("5 new people a day");
    });
  });

  it("says so when nobody on 3riKE has that number", async () => {
    held.set(TSLA.address, 4n * ONE);
    bot = giftBot();
    await bot.tryHandle(PHONE, NG, "gift half my tesla to 08011112222");
    expect(last()).toContain("couldn't find anyone");
    expect(gifts).toEqual([]);
  });

  it("will not gift what they do not hold", async () => {
    bot = giftBot();
    await bot.tryHandle(PHONE, NG, "gift all my tesla to 08099990000");
    expect(last()).toContain("don't hold any TSLA");
    expect(gifts).toEqual([]);
  });
});

describe("the research assistant", () => {
  it("shows the chart, then sends the question and the named stock to the assistant", async () => {
    await bot.tryHandle(PHONE, NG, "why is tesla up?");
    expect(charts).toEqual(["TSLA"]);
    expect(asked[0].stocks.map((s: StockToken) => s.ticker)).toEqual(["TSLA"]);
    expect(last()).toBe("Tesla is up 6% recently.");
  });

  it("a suggestion with no budget still goes to the assistant, which can see their holdings", async () => {
    await bot.tryHandle(PHONE, NG, "I need to buy a stock so I need you to analyze my purse and suggest");
    expect(asked).toHaveLength(1);
    expect(asked[0].budget).toBeUndefined();
    expect(asked[0].stocks.map((s: StockToken) => s.ticker)).toEqual(["TSLA", "NVDA", "MSFT", "MSTR"]);
    expect(asked[0].named).toBe(false);
    expect(last()).toBe("Tesla is up 6% recently.");
  });

  it("a suggestion with a budget sends the budget along", async () => {
    await bot.tryHandle(PHONE, NG, "I have 5000 a week, what should I buy");
    expect(asked[0].budget).toMatchObject({ amount: 5000, currency: "NGN", frequency: "weekly" });
    expect(asked[0].named).toBe(false);
    expect(last()).toBe("Tesla is up 6% recently.");
  });

  it("how much an amount gets you is answered from the stock just discussed, never as a missing stock", async () => {
    remembered.set("u1", TSLA.address);
    await bot.tryHandle(PHONE, NG, "How much will 0.5 USD get me");
    expect(asked).toHaveLength(1);
    expect(asked[0].stocks.map((s: StockToken) => s.ticker)).toEqual(["TSLA"]);
    expect(asked[0].named).toBe(true);
    expect(sent.join("\n")).not.toContain("couldn't find a stock");
    expect(last()).toBe("Tesla is up 6% recently.");
  });

  it("how much an amount gets you in a named stock asks about that stock", async () => {
    await bot.tryHandle(PHONE, NG, "how much tesla will 5000 get me");
    expect(asked).toHaveLength(1);
    expect(asked[0].stocks.map((s: StockToken) => s.ticker)).toEqual(["TSLA"]);
    expect(last()).toBe("Tesla is up 6% recently.");
  });

  it("says kindly when the assistant is off or the allowance is used", async () => {
    researchReply = { kind: "off" };
    await bot.tryHandle(PHONE, NG, "why is tesla up?");
    expect(last()).toContain("isn't available");
    researchReply = { kind: "limit" };
    await bot.tryHandle(PHONE, NG, "why is tesla up?");
    expect(last()).toContain("tomorrow");
  });

  it("never shows an internal error", async () => {
    const broken = makeBot({ research: { ask: async () => { throw new Error("boom: secret"); } } });
    await broken.tryHandle(PHONE, NG, "why is tesla up?");
    expect(last()).not.toContain("secret");
    expect(last()).toContain("couldn't answer");
  });
});

describe("following stocks", () => {
  it("follows a stock at the default 5%, says what it is now, and keeps it", async () => {
    await bot.tryHandle(PHONE, NG, "watch tesla");
    expect(last()).toContain("*Following Tesla, Inc. (TSLA)*");
    expect(last()).toContain("5% or more");
    expect(last()).toContain("$250.00 a share right now");
    expect(watches).toHaveLength(1);
    expect(watches[0]).toMatchObject({ ticker: "TSLA", thresholdPct: 5, refPrice: 250 });
  });

  it("takes the size of the move from the message", async () => {
    await bot.tryHandle(PHONE, NG, "watch nvidia 3%");
    expect(watches[0].thresholdPct).toBe(3);
    await bot.tryHandle(PHONE, NG, "follow tesla if it moves 10 percent");
    expect(watches.find((w) => w.ticker === "TSLA").thresholdPct).toBe(10);
  });

  it("refuses a move that is too small or too big", async () => {
    await bot.tryHandle(PHONE, NG, "watch tesla 0.2%");
    expect(last()).toContain("between 1% and 50%");
    expect(watches).toEqual([]);
  });

  it("still follows when no price can be had right now", async () => {
    watchPrice = null;
    await bot.tryHandle(PHONE, NG, "watch tesla");
    expect(watches[0].refPrice).toBeNull();
    expect(last()).not.toContain("now.");
  });

  it("stops at ten", async () => {
    watches = Array.from({ length: 10 }, (_, i) => ({ id: `w${i}`, userId: "u1", tokenAddress: `0x${i}`, ticker: `T${i}`, thresholdPct: 5, refPrice: 1, lastAlertAt: null }));
    await bot.tryHandle(PHONE, NG, "watch tesla");
    expect(last()).toContain("most I can keep an eye on");
    expect(watches).toHaveLength(10);
  });

  it("lists, stops one, and stops all", async () => {
    await bot.tryHandle(PHONE, NG, "watch tesla");
    await bot.tryHandle(PHONE, NG, "watch nvidia 3%");
    await bot.tryHandle(PHONE, NG, "my watchlist");
    expect(last()).toContain("*TSLA* Tesla, Inc.: $250.00 (no change yet)");
    expect(last()).toContain("I'll message you at 5%");
    expect(last()).toContain("*NVDA*");
    expect(last()).toContain("I'll message you at 3%");
    await bot.tryHandle(PHONE, NG, "unwatch tesla");
    expect(last()).toContain("Stopped following TSLA");
    expect(watches.map((w) => w.ticker)).toEqual(["NVDA"]);
    await bot.tryHandle(PHONE, NG, "unwatch all");
    expect(last()).toContain("Stopped following your stock");
    expect(watches).toEqual([]);
  });

  it("says so when nothing is followed", async () => {
    await bot.tryHandle(PHONE, NG, "my watchlist");
    expect(last()).toContain("not following any stocks");
    await bot.tryHandle(PHONE, NG, "unwatch tesla");
    expect(last()).toContain("weren't following TSLA");
  });

  it("does not claim ordinary sentences", async () => {
    for (const t of ["i will watch the game", "follow up on my invoice", "track my order", "stop watching tv"]) {
      sent = [];
      const handled = await bot.tryHandle(PHONE, NG, t);
      if (handled) expect(last()).toMatch(/couldn't find a stock/);
    }
  });
});

describe("the morning brief", () => {
  it("turns on and off in plain words", async () => {
    await bot.tryHandle(PHONE, NG, "send me a morning brief");
    expect(briefs).toEqual([["u1", true]]);
    expect(last()).toContain("Morning brief on");
    await bot.tryHandle(PHONE, NG, "stop my morning brief");
    expect(briefs[1]).toEqual(["u1", false]);
    expect(last()).toContain("Morning brief off");
  });
});

describe("keeping the thread of a conversation", () => {
  it("'Hmmmm / Why is it this highb' after a Tesla price is a question about Tesla", async () => {
    await bot.tryHandle(PHONE, NG, "How is Tesla doing");
    asked.length = 0;
    sent.length = 0;
    await bot.tryHandle(PHONE, NG, "Hmmmm\n\nWhy is it this highb");
    expect(sent.join("\n")).not.toContain("couldn't find a stock");
    expect(asked).toHaveLength(1);
    expect(asked[0].stocks.map((x: StockToken) => x.ticker)).toEqual(["TSLA"]);
  });

  it("a reaction on its own is left alone, not taken for a stock", async () => {
    await bot.tryHandle(PHONE, NG, "How is Tesla doing");
    sent.length = 0;
    expect(await bot.tryHandle(PHONE, NG, "Hmmmm")).toBe(false);
    expect(sent).toEqual([]);
  });

  it("with nothing discussed yet, an unknown name is still reported, not guessed", async () => {
    await bot.tryHandle(PHONE, NG, "why is zorblax up");
    expect(last()).toContain("couldn't find a stock");
  });

  it("a real stock name in the question wins over the one before", async () => {
    await bot.tryHandle(PHONE, NG, "How is Tesla doing");
    asked.length = 0;
    await bot.tryHandle(PHONE, NG, "why is nvidia up");
    expect(asked[0].stocks.map((x: StockToken) => x.ticker)).toEqual(["NVDA"]);
  });

  it("'sell everything' asks which stock, and says what they hold", async () => {
    held.set(NVDA.address, 100000000n);
    await bot.tryHandle(PHONE, NG, "sell everything");
    expect(last()).toContain("Which one? You hold NVDA");
    expect(session).toBeNull();
  });

  it("a bare stock name or ticker is a price request", async () => {
    await bot.tryHandle(PHONE, NG, "tesla");
    expect(charts).toEqual(["TSLA"]);
  });
});

describe("comparing stocks", () => {
  it("shows a chart for each stock named, then one answer about both", async () => {
    await bot.tryHandle(PHONE, NG, "compare tesla and nvidia");
    expect(charts).toEqual(["TSLA", "NVDA"]);
    expect(asked[0].stocks.map((x: StockToken) => x.ticker)).toEqual(["TSLA", "NVDA"]);
    expect(sent.filter((m) => m.startsWith("[chart]"))).toHaveLength(2);
  });
});

describe("the assistant prepares an order, the person decides", () => {
  it("one clear suggestion is turned into the real confirm message, and nothing is charged", async () => {
    researchReply = { kind: "text", text: "A small start in Nvidia fits.", suggestions: ["buy 2500 of NVDA"] };
    await bot.tryHandle(PHONE, NG, "I have 5000, what should I buy?");
    expect(last()).toContain("*Buy NVIDIA Corporation (NVDA)*");
    expect(last()).toContain("You pay: *NGN 2,500*");
    expect(last()).toContain("Reply *YES*");
    expect(session?.kind).toBe("buy");
    expect(placed).toEqual([]);
  });

  it("several suggestions are left as text: the person picks", async () => {
    researchReply = { kind: "text", text: "Two ideas.", suggestions: ["buy 2500 of NVDA", "buy 2500 of TSLA"] };
    await bot.tryHandle(PHONE, NG, "I have 5000, what should I buy?");
    expect(session).toBeNull();
    expect(last()).toBe("Two ideas.");
  });
});

describe("commands and eligibility", () => {
  it("/stocks explains, /stock X quotes, /portfolio shows holdings", async () => {
    await bot.handleCommand(PHONE, NG, "stocks", "");
    expect(last()).toContain("*Stocks*");
    expect(last()).toContain("price, chart");
    await bot.handleCommand(PHONE, NG, "stock", "TSLA");
    expect(charts).toEqual(["TSLA"]);
    held.set(TSLA.address, ONE);
    await bot.handleCommand(PHONE, NG, "portfolio", "");
    expect(last()).toContain("*Your stocks*");
  });

  it("a US number is told plainly and nothing starts", async () => {
    await bot.tryHandle("14155550123", { id: "u2", business: { country: "US" } }, "buy 5000 of tesla");
    expect(placed).toEqual([]);
    expect(session).toBeNull();
    expect(last().length).toBeGreaterThan(10);
  });
});

describe("with the intent engine", () => {
  it("the engine's reading decides, with the conversation and last stock passed in", async () => {
    const seen: any[] = [];
    bot = makeBot({
      understand: async (text: string, ctx: any) => {
        seen.push({ text, ctx });
        if (/1 usd|one usd/i.test(text)) return { intent: "buy", query: "TSLA", amount: 1, currency: "USD" };
        if (/tsla/i.test(text)) return { intent: "buy_hint", query: "tsla" };
        return null;
      },
    });
    await bot.tryHandle(PHONE, NG, "I want to buy tsla");
    expect(last()).toContain("How much Tesla");
    await bot.tryHandle(PHONE, NG, "Okay fuck it lemme do one USD then");
    expect(seen[1].ctx.lastTicker).toBe("TSLA");
    expect(seen[1].ctx.turns.map((t: any) => t.role)).toEqual(["user", "bot"]);
    expect(last()).toMatch(/YES/i);
  });

  it("not about stocks goes back to the rest of the app; 'could not decide' uses the patterns", async () => {
    bot = makeBot({ understand: async () => null });
    expect(await bot.tryHandle(PHONE, NG, "balance")).toBe(false);
    bot = makeBot({ understand: async () => undefined });
    await bot.tryHandle(PHONE, NG, "buy 5000 of tesla");
    expect(last()).toMatch(/YES/i);
  });

  it("a clarifying question from the engine is sent as is", async () => {
    bot = makeBot({ understand: async () => ({ intent: "say", text: "Which stock did you have in mind?" }) });
    await bot.tryHandle(PHONE, NG, "hmm what about that other one");
    expect(last()).toBe("Which stock did you have in mind?");
  });
});

describe("the stocks wallet", () => {
  it("shows the balance and both ways to add to it", async () => {
    balance = 12.5;
    await bot.tryHandle(PHONE, NG, "my stocks wallet");
    expect(last()).toContain("Your stocks wallet");
    expect(last()).toContain("add $20 to my stocks wallet");
  });

  it("asks how much when none is given", async () => {
    await bot.tryHandle(PHONE, NG, "move to my stocks wallet");
    expect(last()).toContain("How much");
    expect(session).toBeNull();
  });

  it("shows what leaves and what arrives, and moves nothing until YES", async () => {
    balance = 15_000;
    await bot.tryHandle(PHONE, NG, "move 3000 naira to my stocks wallet");
    expect(last()).toContain("NGN 3,000");
    expect(last()).toContain("YES");
    expect(session?.kind).toBe("fund");
    expect(funded).toEqual([]);
  });

  it("YES moves it once and says what the stocks wallet now holds", async () => {
    balance = 15_000;
    await bot.tryHandle(PHONE, NG, "move 3000 to stocks");
    await bot.handleConfirm(PHONE, NG, session!, "yes");
    expect(funded).toHaveLength(1);
    expect(funded[0]).toMatchObject({ fromCurrency: "NGN", amount: 3000 });
    expect(last()).toContain("Moved");
    expect(session).toBeNull();
  });

  it("NO cancels and moves nothing", async () => {
    balance = 15_000;
    await bot.tryHandle(PHONE, NG, "move 3000 to stocks");
    await bot.handleConfirm(PHONE, NG, session!, "no");
    expect(funded).toEqual([]);
    expect(last()).toContain("Cancelled");
  });

  it("says so when the business balance is too small", async () => {
    balance = 1000;
    await bot.tryHandle(PHONE, NG, "move 3000 to stocks");
    expect(last()).toContain("needs");
    expect(session).toBeNull();
  });

  it("an expired quote is refused", async () => {
    balance = 15_000;
    await bot.tryHandle(PHONE, NG, "move 3000 to stocks");
    now += 10 * 60_000;
    await bot.handleConfirm(PHONE, NG, session!, "yes");
    expect(funded).toEqual([]);
    expect(last()).toContain("expired");
  });

  it("paying in dollars starts a deposit, converting other currencies", async () => {
    await bot.tryHandle(PHONE, NG, "add $20 to my stocks wallet");
    await bot.tryHandle(PHONE, NG, "deposit 15000 naira to my stocks wallet");
    expect(deposits).toEqual([20, 10]);
  });

  it("asks how much for a deposit with no amount", async () => {
    await bot.tryHandle(PHONE, NG, "top up my stocks wallet");
    expect(deposits).toEqual([]);
    expect(last()).toContain("How much");
  });

  it("plain top-up talk is left to the normal top-up", async () => {
    for (const t of ["add money", "top up", "/topup 5000", "I have 5000 each week to put in stocks"]) {
      expect(parseStockRequest(t)?.intent).not.toBe("deposit");
      expect(parseStockRequest(t)?.intent).not.toBe("fund");
    }
  });
});

describe("confirming with buttons", () => {
  const sentButtons: Array<{ body: string; buttons: Array<{ id: string; title: string }> }> = [];
  let buttonsWork = true;
  beforeEach(() => {
    sentButtons.length = 0;
    buttonsWork = true;
    bot = makeBot({ sendButtons: async (_p, body, buttons) => (sentButtons.push({ body, buttons }), buttonsWork) });
  });

  it("asks with Yes and No buttons that carry this quote's id, and no typed-reply line", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    expect(sentButtons).toHaveLength(1);
    expect(sentButtons[0].buttons).toEqual([
      { id: `stk_yes:${session!.id}`, title: "Yes, buy" },
      { id: `stk_no:${session!.id}`, title: "No, cancel" },
    ]);
    expect(sentButtons[0].body).toContain("You pay");
    expect(sentButtons[0].body).not.toContain("Reply *YES*");
    expect(sent).toEqual([]);
  });

  it("every button title fits WhatsApp's 20-character limit and none is the app-wide cancel word", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    for (const b of sentButtons[0].buttons) {
      expect(b.title.length).toBeLessThanOrEqual(20);
      expect(b.title.toLowerCase()).not.toBe("cancel");
    }
  });

  it("falls back to the typed YES / NO prompt when the buttons cannot be sent", async () => {
    buttonsWork = false;
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    expect(last()).toContain("Reply *YES*");
    expect(session?.kind).toBe("buy");
  });

  it("tapping Yes places the order once, and the same tap again does nothing more", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    const pending = session!;
    await bot.handleConfirm(PHONE, NG, pending, "Yes, buy", `stk_yes:${pending.id}`);
    expect(placed).toHaveLength(1);
    expect(placed[0].reference).toBe(`stk:${pending.id}`);
    expect(last()).toContain("Bought");
    expect(session).toBeNull();
    // A retried or double tap arrives with no quote waiting.
    await bot.handleConfirm(PHONE, NG, {}, "Yes, buy", `stk_yes:${pending.id}`);
    expect(placed).toHaveLength(1);
  });

  it("tapping No cancels and charges nothing", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    const pending = session!;
    await bot.handleConfirm(PHONE, NG, pending, "No, cancel", `stk_no:${pending.id}`);
    expect(placed).toEqual([]);
    expect(last()).toContain("Cancelled");
    expect(session).toBeNull();
  });

  it("a tap on an OLDER quote does nothing and leaves the new quote waiting", async () => {
    await bot.tryHandle(PHONE, NG, "buy 6000 of tesla");
    const older = session!.id;
    await bot.tryHandle(PHONE, NG, "buy 3000 of nvidia");
    const current = session!;
    expect(current.id).not.toBe(older);
    await bot.handleConfirm(PHONE, NG, current, "Yes, buy", `stk_yes:${older}`);
    expect(placed).toEqual([]);
    expect(last()).toContain("older quote");
    expect(session).toBe(current); // still waiting, untouched
  });

  it("the wallet move uses the same buttons", async () => {
    balance = 15_000;
    await bot.tryHandle(PHONE, NG, "move 3000 to stocks");
    expect(sentButtons[0].buttons.map((b) => b.title)).toEqual(["Yes, move it", "No, cancel"]);
    await bot.handleConfirm(PHONE, NG, session!, "Yes, move it", sentButtons[0].buttons[0].id);
    expect(funded).toHaveLength(1);
  });
});
