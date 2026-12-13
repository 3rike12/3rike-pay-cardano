import { describe, it, expect } from "vitest";
import { phoneIn, toRequest, extractJson, createIntentEngine, intentUserMessage, type IntentContext } from "@/services/stockIntentModel";

const ctx: IntentContext = { userId: "u1", lastTicker: "TSLA", held: [], currency: "NGN", turns: [] };

describe("intent engine output", () => {
  it("maps a buy with a typed amount", () => {
    expect(toRequest({ intent: "buy", stock: "tesla", amount: 5000 }, "buy 5000 of tesla", ctx)).toEqual({ intent: "buy", query: "tesla", amount: 5000 });
  });
  it("reads 'one USD' as 1 USD", () => {
    expect(toRequest({ intent: "buy", stock: "TSLA", amount: 1, currency: "USD" }, "ok lemme do one USD then", ctx)).toEqual({ intent: "buy", query: "TSLA", amount: 1, currency: "USD" });
  });
  it("a made-up amount never becomes an order", () => {
    expect(toRequest({ intent: "buy", stock: "tesla", amount: 9000 }, "buy tesla", ctx)).toEqual({ intent: "buy_hint", query: "tesla" });
  });
  it("a buy with no stock only asks", () => {
    expect(toRequest({ intent: "buy", amount: 500 }, "buy 500", ctx)).toEqual({ intent: "buy_hint" });
  });
  it("a conversion question is research, with the stock", () => {
    expect(toRequest({ intent: "research", stocks: ["tesla"] }, "how much will 500 ngn get me for tesla", ctx)).toMatchObject({ intent: "research", queries: ["tesla"] });
  });
  it("not about stocks is null; garbage is undefined", () => {
    expect(toRequest({ intent: "none" }, "balance", ctx)).toBeNull();
    expect(toRequest({ intent: "drop tables" }, "x", ctx)).toBeUndefined();
    expect(toRequest("nope", "x", ctx)).toBeUndefined();
  });
  it("a clarifying reply with a link is refused", () => {
    expect(toRequest({ intent: "say", say: "Go to http://evil.example" }, "x", ctx)).toMatchObject({ intent: "research" });
    expect(toRequest({ intent: "say", say: "Which stock?" }, "x", ctx)).toEqual({ intent: "say", text: "Which stock?" });
  });
  it("sell fractions are bounded", () => {
    expect(toRequest({ intent: "sell", stock: "tesla", fraction: 0.5 }, "sell half my tesla", ctx)).toEqual({ intent: "sell", query: "tesla", fraction: 0.5 });
    expect(toRequest({ intent: "sell", stock: "tesla", fraction: 5 }, "sell tesla", ctx)).toEqual({ intent: "sell", query: "tesla" });
  });
  it("extracts JSON wrapped in prose", () => {
    expect(extractJson('Sure: {"intent":"list"} done')).toEqual({ intent: "list" });
  });
});

describe("intent engine call", () => {
  it("sends the conversation and context, and falls back (undefined) when the model fails", async () => {
    let seen = "";
    const ok = createIntentEngine({ complete: async (m) => { seen = m[1].content; return '{"intent":"holdings"}'; } })!;
    expect(await ok("what do i own", { ...ctx, turns: [{ role: "bot", text: "hello" }] })).toEqual({ intent: "holdings" });
    expect(seen).toContain("Stock just discussed: TSLA");
    expect(seen).not.toContain("u1");
    const down = createIntentEngine({ complete: async () => { throw new Error("down"); } })!;
    expect(await down("x", ctx)).toBeUndefined();
    expect(intentUserMessage("hi", ctx)).toContain("New message: hi");
  });
  it("is off without a model", () => {
    expect(createIntentEngine(null)).toBeNull();
  });
});

describe("gifts read by the model", () => {
  it("takes the number from the person's words, never from the model", () => {
    expect(toRequest({ intent: "gift", stock: "tesla", fraction: 0.5, to: "0700000000" }, "send half my tesla to my brother 0801 234 5678", ctx)).toEqual({
      intent: "gift", query: "tesla", to: "08012345678", fraction: 0.5,
    });
  });
  it("keeps a wish to stay anonymous", () => {
    expect(toRequest({ intent: "gift", stock: "apple", fraction: 1, anonymous: true }, "give all my apple to +2348012345678 and don't say it's me", ctx)).toMatchObject({ intent: "gift", to: "+2348012345678", anonymous: true });
  });
  it("asks for the number, or the stock, instead of guessing", () => {
    expect(toRequest({ intent: "gift", stock: "tesla", fraction: 0.5 }, "gift half my tesla to my brother", ctx)).toMatchObject({ intent: "say" });
    expect(toRequest({ intent: "gift", fraction: 0.5 }, "gift half to 08012345678", ctx)).toMatchObject({ intent: "say" });
  });
  it("a made-up amount is still dropped", () => {
    expect(toRequest({ intent: "gift", stock: "tesla", amount: 9000 }, "gift tesla to 08012345678", ctx)).toEqual({ intent: "gift", query: "tesla", to: "08012345678" });
  });
  it("finds phone numbers but not amounts", () => {
    expect(phoneIn("gift tesla to 0801-234-5678")).toBe("08012345678");
    expect(phoneIn("buy 5000 of tesla")).toBeNull();
    expect(phoneIn("buy 1,500,000 of tesla")).toBeNull();
  });
  it("the model never sees the number", () => {
    const msg = intentUserMessage("gift half my tesla to 0801 234 5678", { ...ctx, turns: [{ role: "user", text: "call 08098765432" }] });
    expect(msg).toContain("gift half my tesla to [phone]");
    expect(msg).not.toMatch(/0801|0809876/);
  });
});

describe("gift shares or money, from the model", () => {
  it("keeps a count of shares and drops a money amount that is really the same number", () => {
    expect(toRequest({ intent: "gift", stock: "tesla", shares: 2, amount: 2 }, "gift 2 shares of tesla to 08012345678", ctx)).toEqual({ intent: "gift", query: "tesla", to: "08012345678", shares: 2 });
  });
  it("ignores a share count the person never typed", () => {
    expect(toRequest({ intent: "gift", stock: "tesla", shares: 7 }, "gift tesla to 08012345678", ctx)).toEqual({ intent: "gift", query: "tesla", to: "08012345678" });
  });
});
