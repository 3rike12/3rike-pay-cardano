import { describe, it, expect, vi } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent" } }));

import { parseStockRequest, parseGiftWelcome } from "@/utils/stockNlu";

const buy = (query: string, amount: number, currency?: string) => ({ intent: "buy", query, amount, ...(currency ? { currency } : {}) });

describe("buying", () => {
  it.each([
    ["buy 5000 of tesla", buy("tesla", 5000)],
    ["Buy 5000 of Tesla", buy("tesla", 5000)],
    ["buy tsla 5000", buy("tsla", 5000)],
    ["buy 5k of nvda", buy("nvda", 5000)],
    ["buy 1.5k apple", buy("apple", 1500)],
    ["buy ₦5k nvda", buy("nvda", 5000, "NGN")],
    ["buy $20 of apple", buy("apple", 20, "USD")],
    ["buy 20 dollars of apple", buy("apple", 20, "USD")],
    ["buy 2,500 kes of microsoft", buy("microsoft", 2500, "KES")],
    ["invest 3000 in tesla", buy("tesla", 3000)],
    ["invest 20 dollars in apple stock", buy("apple", 20, "USD")],
    ["I want to buy 2000 worth of amazon", buy("amazon", 2000)],
    ["can you buy 1000 of meta for me", buy("meta", 1000)],
    ["please purchase 7500 naira of google", buy("google", 7500, "NGN")],
    ["get me 1000 of AMZN", buy("amzn", 1000)],
    ["put 4000 into microstrategy", buy("microstrategy", 4000)],
    ["buy five thousand of tesla", buy("tesla", 5000)],
    ["buy 500 tzs of nvidia", buy("nvidia", 500, "TZS")],
    ["Buy 40tsla", buy("tsla", 40)],
    ["buy 40 TSLA", buy("tsla", 40)],
    ["buy 0.5usd of tesla", buy("tesla", 0.5, "USD")],
  ])("%s", (text, expected) => {
    expect(parseStockRequest(text)).toEqual(expected);
  });

  it("reads an amount glued to the ticker but never a multiplier as one", () => {
    expect(parseStockRequest("buy 2x tsla")).toBeNull(); // 2x leverage talk, not an order
    expect(parseStockRequest("how much will 0.5usd get me")).toEqual({
      intent: "research", question: "how much will 0.5usd get me", queries: [],
    });
  });

  it("has nothing safe to propose without an amount", () => {
    expect(parseStockRequest("buy tesla")).toBeNull();
    expect(parseStockRequest("I want to buy apple stock")).toBeNull();
  });

  it("has nothing to buy without a stock", () => {
    expect(parseStockRequest("buy 5000")).toBeNull();
    expect(parseStockRequest("buy 5000 of")).toBeNull();
  });
});

describe("recurring buys", () => {
  it.each([
    ["buy 2000 of apple every friday", { intent: "recurring_buy", query: "apple", amount: 2000, schedule: { frequency: "weekly", weekday: 5 } }],
    ["every monday buy 1000 nvda", { intent: "recurring_buy", query: "nvda", amount: 1000, schedule: { frequency: "weekly", weekday: 1 } }],
    ["buy ₦5,000 of tsla every week", { intent: "recurring_buy", query: "tsla", amount: 5000, currency: "NGN", schedule: { frequency: "weekly" } }],
    ["buy 500 of microsoft daily", { intent: "recurring_buy", query: "microsoft", amount: 500, schedule: { frequency: "daily" } }],
    ["invest 3000 in amazon every day", { intent: "recurring_buy", query: "amazon", amount: 3000, schedule: { frequency: "daily" } }],
    ["buy 10k of apple every month", { intent: "recurring_buy", query: "apple", amount: 10000, schedule: { frequency: "monthly" } }],
    ["buy 10k of apple monthly on the 1st", { intent: "recurring_buy", query: "apple", amount: 10000, schedule: { frequency: "monthly", dayOfMonth: 1 } }],
    ["buy 10k of apple every month on the 15th", { intent: "recurring_buy", query: "apple", amount: 10000, schedule: { frequency: "monthly", dayOfMonth: 15 } }],
    ["2000 of apple every friday", { intent: "recurring_buy", query: "apple", amount: 2000, schedule: { frequency: "weekly", weekday: 5 } }],
    ["put $50 into tesla each week", { intent: "recurring_buy", query: "tesla", amount: 50, currency: "USD", schedule: { frequency: "weekly" } }],
    ["buy 1000 of nvda every wednesday", { intent: "recurring_buy", query: "nvda", amount: 1000, schedule: { frequency: "weekly", weekday: 3 } }],
    ["buy 1000 of nvda every sunday", { intent: "recurring_buy", query: "nvda", amount: 1000, schedule: { frequency: "weekly", weekday: 0 } }],
  ])("%s", (text, expected) => {
    expect(parseStockRequest(text)).toEqual(expected);
  });

  it("does not let a day-of-month number be mistaken for the amount", () => {
    const r: any = parseStockRequest("buy 7000 of apple monthly on the 3rd");
    expect(r.amount).toBe(7000);
    expect(r.schedule.dayOfMonth).toBe(3);
  });

  it("refuses day 29 to 31, which do not exist every month, instead of silently skipping months", () => {
    const r: any = parseStockRequest("buy 7000 of apple monthly on the 31st");
    expect(r.schedule).toEqual({ frequency: "monthly" });
  });

  it("a recurring request without an amount is not understood", () => {
    expect(parseStockRequest("buy apple every friday")).toBeNull();
  });
});

describe("selling", () => {
  it.each([
    ["sell 2000 of tsla", { intent: "sell", query: "tsla", amount: 2000 }],
    ["sell all my nvda", { intent: "sell", query: "nvda", fraction: 1 }],
    ["sell everything in apple", { intent: "sell", query: "apple", fraction: 1 }],
    ["sell half of my tesla", { intent: "sell", query: "tesla", fraction: 0.5 }],
    ["sell a quarter of msft", { intent: "sell", query: "msft", fraction: 0.25 }],
    ["sell $30 of amazon", { intent: "sell", query: "amazon", amount: 30, currency: "USD" }],
  ])("%s", (text, expected) => {
    expect(parseStockRequest(text)).toEqual(expected);
  });

  it("asks how much when the person did not say", () => {
    expect(parseStockRequest("sell my tesla")).toEqual({ intent: "sell", query: "tesla" });
  });

  it("is not triggered by 'cash out', which is the bank cash-out command", () => {
    expect(parseStockRequest("cash out 5000")).toBeNull();
  });
});

describe("research questions", () => {
  it.each([
    ["why is nvidia down", ["nvidia"]],
    ["why did tesla go up today", ["tesla"]],
    ["explain apple to me", ["apple"]],
    ["analyze nvidia", ["nvidia"]],
    ["should i buy tesla", ["tesla"]],
    ["should i sell my microsoft", ["microsoft"]],
    ["should i keep my nvda", ["nvda"]],
    ["is tesla a good buy", ["tesla"]],
    ["is apple worth buying", ["apple"]],
    ["how risky is amazon", ["amazon"]],
    ["compare tesla and nvidia", ["tesla", "nvidia"]],
    ["tesla vs apple", ["tesla", "apple"]],
    ["apple versus microsoft", ["apple", "microsoft"]],
    ["what do you think of meta", ["meta"]],
  ])("%s", (text, queries) => {
    expect(parseStockRequest(text)).toEqual({ intent: "research", question: text, queries });
  });

  it("how much an amount gets you is a conversion question, never an order", () => {
    expect(parseStockRequest("How much will 0.5 USD get me")).toEqual({
      intent: "research", question: "How much will 0.5 USD get me", queries: [],
    });
    expect(parseStockRequest("how much tesla will 5000 get me")).toEqual({
      intent: "research", question: "how much tesla will 5000 get me", queries: ["tesla"],
    });
    expect(parseStockRequest("how many shares will $10 get me in nvda")).toEqual({
      intent: "research", question: "how many shares will $10 get me in nvda", queries: ["nvda"],
    });
    expect(parseStockRequest("what will 2000 get me in apple")).toEqual({
      intent: "research", question: "what will 2000 get me in apple", queries: ["apple"],
    });
    // Ordinary "get me" orders are untouched.
    expect(parseStockRequest("get me 1000 of AMZN")).toMatchObject({ intent: "buy", query: "amzn", amount: 1000 });
    expect(parseStockRequest("how much will it get me")).toBeNull();
  });

  it("with no stock named, still a research question, with no stock", () => {
    expect(parseStockRequest("should i sell")).toEqual({ intent: "research", question: "should i sell", queries: [] });
    expect(parseStockRequest("why is it down")).toEqual({ intent: "research", question: "why is it down", queries: [] });
  });

  it("a number, email or link pasted into a question is never taken for a stock", () => {
    expect((parseStockRequest("why is tesla down 0788000111 ada@example.com https://x.test/a") as any).queries).toEqual(["tesla"]);
    const withPhone = (parseStockRequest("why is tesla down, call me on +254 712 345 678") as any).queries as string[];
    expect(withPhone[0]).toBe("tesla");
    expect(withPhone.join(" ")).not.toMatch(/\d/); // no part of the number survives as a "stock"
  });

  it("at most three stocks", () => {
    expect((parseStockRequest("compare tesla, nvidia, apple, meta and amazon") as any).queries).toHaveLength(3);
  });

  it("does not steal ordinary buys, sells, prices or the list", () => {
    expect(parseStockRequest("buy 5000 of tesla")).toMatchObject({ intent: "buy" });
    expect(parseStockRequest("sell half my nvda")).toMatchObject({ intent: "sell" });
    expect(parseStockRequest("price of tesla")).toEqual({ intent: "quote", query: "tesla" });
    expect(parseStockRequest("how is apple doing")).toMatchObject({ intent: "research", queries: ["apple"] });
    expect(parseStockRequest("my stocks")).toEqual({ intent: "holdings" });
    expect(parseStockRequest("what stocks can i buy")).toEqual({ intent: "list" });
    expect(parseStockRequest("buy 2000 of apple every friday")).toMatchObject({ intent: "recurring_buy" });
  });
});

describe("plans", () => {
  it.each([
    ["I have 5000 a week, what should I buy", { budget: 5000, frequency: "weekly" }],
    ["what should i invest in with 10k a month", { budget: 10000, frequency: "monthly" }],
    ["build me a portfolio with 20000", { budget: 20000 }],
    ["I have $50 each week to put in stocks", { budget: 50, currency: "USD", frequency: "weekly" }],
    ["suggest a plan for 3000 daily", { budget: 3000, frequency: "daily" }],
    ["what can i buy with 2000", { budget: 2000 }],
    ["where should i put 5k", { budget: 5000 }],
    ["suggest a stock to buy", {}],
    ["recommend some stocks", {}],
    ["which stock do you suggest i buy", {}],
    ["help me pick stocks to buy", {}],
    ["I need to buy a stock so I need you to analyze my purse and suggest", {}],
  ])("%s", (text, extra) => {
    expect(parseStockRequest(text)).toEqual({ intent: "plan", question: text, ...extra });
  });

  it("a plan with no amount is still a plan, so the assistant can answer from their holdings", () => {
    expect(parseStockRequest("what should i buy")).toEqual({ intent: "plan", question: "what should i buy" });
  });

  it("money slang and advice words are never taken for a stock's name", () => {
    expect((parseStockRequest("analyze my purse") as any)?.queries ?? null).toEqual([]);
    expect((parseStockRequest("analyze my wallet") as any)?.queries ?? null).toEqual([]);
    expect(parseStockRequest("i suggest you buy milk")).not.toMatchObject({ intent: "plan" });
    expect(parseStockRequest("should i sell my purse")).not.toMatchObject({ intent: "sell" });
  });

  it("is not mistaken for a buy of a particular stock", () => {
    expect(parseStockRequest("invest 3000 in tesla")).toMatchObject({ intent: "buy", query: "tesla" });
  });
});

describe("looking", () => {
  it.each([
    "my stocks",
    "show my portfolio",
    "what do i own",
    "what stocks do i have",
    "my holdings",
  ])("%s is a holdings request", (text) => {
    expect(parseStockRequest(text)).toEqual({ intent: "holdings" });
  });

  it.each([
    ["how are the rkt stocks looking", "rkt"],
    ["how is apple doing", "apple"],
    ["how's msft doing today", "msft"],
    ["how has nvidia been doing", "nvidia"],
  ])("%s gets the full picture, not just a price", (text, query) => {
    expect(parseStockRequest(text)).toMatchObject({ intent: "research", queries: [query] });
  });

  it.each([
    ["price of tesla", "tesla"],
    ["what is the price of nvda", "nvda"],
    ["tell me about amazon", "amazon"],
    ["news on tesla", "tesla"],
    ["what's happening with meta", "meta"],
  ])("%s is a question about a stock", (text, query) => {
    expect(parseStockRequest(text)).toEqual({ intent: "quote", query });
  });

  it("lists what is available", () => {
    expect(parseStockRequest("what stocks can i buy")).toEqual({ intent: "list" });
    expect(parseStockRequest("list stocks")).toEqual({ intent: "list" });
    expect(parseStockRequest("stocks")).toEqual({ intent: "list" });
  });
});

describe("never hijacks the rest of the bot", () => {
  it.each([
    "2 waters at 1500",
    "send 5000 to 0123456789 gtbank",
    "add money",
    "/topup 5000",
    "/cashout 5000 gtbank 0123456789",
    "hello",
    "yes",
    "cancel",
    "how much is my balance",
    "balance",
    "I want to withdraw 3000",
    "create an invoice for 5000",
    "",
    "   ",
  ])("%j is not a stock request", (text) => {
    expect(parseStockRequest(text)).toBeNull();
  });

  it("a plain command is never read as language", () => {
    expect(parseStockRequest("/stocks")).toBeNull();
    expect(parseStockRequest("/buy 5000 tesla")).toBeNull();
  });

  it("words that merely look like a verb need a stock after them", () => {
    expect(parseStockRequest("put 500 on my balance")).toBeNull();
  });
});

describe("what the parser never does", () => {
  it("returns the person's own words, not a resolved stock or address", () => {
    const r: any = parseStockRequest("buy 5000 of 0x1234567890abcdef1234567890abcdef12345678");
    expect(r.intent).toBe("buy");
    expect(Object.keys(r).sort()).toEqual(["amount", "intent", "query"]);
  });

  it("is deterministic", () => {
    for (let i = 0; i < 5; i++) expect(parseStockRequest("buy 2000 of apple every friday")).toEqual(parseStockRequest("buy 2000 of apple every friday"));
  });
});

describe("comparisons read as research on each stock named", () => {
  it.each([
    ["tesla vs nvidia, which is better?", ["tesla", "nvidia"]],
    ["compare apple and microsoft", ["apple", "microsoft"]],
    ["nvidia or amd which one is better", ["nvidia", "amd"]],
  ])("%s", (text, queries) => {
    const r = parseStockRequest(text) as any;
    expect(r?.intent).toBe("research");
    expect(r.queries).toEqual(queries);
  });
});

describe("everyday and Pidgin phrasings", () => {
  const p = (t: string) => parseStockRequest(t);
  it.each([
    ["abeg buy me 2k worth of apple", { intent: "buy", query: "apple", amount: 2000 }],
    ["wetin i get", { intent: "holdings" }],
    ["how my money dey", { intent: "holdings" }],
    ["how much have i made", { intent: "holdings" }],
    ["am i in profit", { intent: "holdings" }],
    ["what is my profit", { intent: "holdings" }],
    ["cash out my apple", { intent: "sell", query: "apple" }],
    ["tell me when tesla drops", { intent: "watch", query: "tesla" }],
    ["alert me if nvidia moves 3%", { intent: "watch", query: "nvidia", thresholdPct: 3 }],
    ["let me know when apple falls 2 percent", { intent: "watch", query: "apple", thresholdPct: 2 }],
    ["send me morning updates", { intent: "brief", on: true }],
    ["stop the daily updates", { intent: "brief", on: false }],
  ])("%s", (text, want) => {
    expect(p(text)).toMatchObject(want as any);
  });

  it("Pidgin words are never taken for a stock name", () => {
    expect((p("wetin be tesla price") as any)?.query ?? "tesla").toBe("tesla");
    expect(p("i wan sell tesla")).toMatchObject({ intent: "sell", query: "tesla" });
  });

  it("an ordinary sentence is still left alone", () => {
    expect(p("tell me a joke")).toBeNull();
    expect(p("hi")).toBeNull();
  });
});

describe("the gift button's label", () => {
  it("\"my gift\" and \"claim my gift\" are the welcome, nothing else is", () => {
    expect(parseGiftWelcome("My gift")).toEqual({ intent: "gift_welcome" });
    expect(parseGiftWelcome("claim my gift")).toEqual({ intent: "gift_welcome" });
    expect(parseGiftWelcome("my gift is bigger than yours")).toBeNull();
    expect(parseGiftWelcome("gift my tesla")).toBeNull();
  });
});

describe("asking what they hold, in their own words", () => {
  const holdings = [
    "what am i holding", "what am I holding right now", "what do i have", "what shares do i own", "show me what i own",
    "how many shares do i have", "how many tesla shares do i have", "do i own any tesla", "what have i bought", "what did i buy",
    "am I holding anything", "do i hold any stocks", "how much stock do i have", "stocks i own", "which stocks do i hold",
    "what do I currently own", "show everything i own", "how much do I have in tesla", "my stocks", "wetin i get",
  ];
  for (const text of holdings) it(`"${text}" shows their stocks`, () => expect(parseStockRequest(text)?.intent).toBe("holdings"));

  const notHoldings = ["what should i buy", "buy tesla", "sell my tesla", "what is tesla", "how much is tesla", "how many shares can i buy with 5000", "why is nvidia up", "i have 5000 what should i buy"];
  for (const text of notHoldings) it(`"${text}" is not a holdings question`, () => expect(parseStockRequest(text)?.intent).not.toBe("holdings"));
});
