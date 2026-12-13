import { describe, it, expect, vi } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent", stocks: { navMaxAgeSeconds: 86400 } } }));

import {
  scrubQuestion, unknownNumbers, violation, extractJson,
  planPhrases, renderResearch, DISCLAIMER, makesPromise, type ResearchRequest,
} from "@/services/stockResearch";
import { buildPlans, planNumbers } from "@/services/planBuilder";

describe("scrubbing the question", () => {
  it("scrubs phone numbers, emails, account numbers and links out of the question", () => {
    const q = "my number is +254 712 345 678, email me at ada@example.com, account 0123456789, see https://evil.test/x. why is tesla up";
    const sent = scrubQuestion(q);
    for (const leak of ["254", "712", "ada@", "example.com", "0123456789", "evil.test"]) expect(sent).not.toContain(leak);
    expect(sent).toContain("why is tesla up");
  });

  it("keeps ordinary amounts a person mentions", () => {
    expect(scrubQuestion("I have 5000 a week, what should I buy")).toBe("I have 5000 a week, what should I buy");
  });

  it("caps the question's length", () => {
    expect(scrubQuestion("a".repeat(2000)).length).toBe(300);
  });
});

describe("unknownNumbers: no number the model made up", () => {
  // Facts, a budget and its splits: the numbers an honest answer may use.
  const allowed = [6, 2.5, 1.0106, 5000, 2500, 1250, 1666.67, 50, 33.3, 25];

  it("allows the facts we gave it", () => {
    expect(unknownNumbers("Tesla is up 6% and you hold 2.5 shares. One token is about 1.0106 shares.", allowed)).toEqual([]);
  });
  it("catches an invented price, however it is written", () => {
    expect(unknownNumbers("Tesla is trading at $412.35", allowed)).toEqual([412.35]);
    expect(unknownNumbers("It is at 412 USD", allowed)).toEqual([412]);
    expect(unknownNumbers("It is 412.35", allowed)).toEqual([412.35]);
  });
  it("catches an invented percentage, even a small whole number, when attached to a percent sign", () => {
    expect(unknownNumbers("It rose 9% last week", allowed)).toEqual([9]);
    expect(unknownNumbers("It rose 3 %", allowed)).toEqual([3]);
  });
  it("catches an invented amount attached to a currency", () => {
    expect(unknownNumbers("You could put 7 KES in", allowed)).toEqual([7]);
    expect(unknownNumbers("KES 8,000 is about right", allowed)).toEqual([8000]);
  });
  it("allows small whole numbers in plain use, like counts", () => {
    expect(unknownNumbers("Pick two or three stocks, maybe 4 at most", allowed)).toEqual([]);
  });
  it("does not allow a bigger invented number even without a unit", () => {
    expect(unknownNumbers("It has gone up 250 since March", allowed)).toEqual([250]);
  });
  it("allows the person's own budget and its halves, thirds and quarters", () => {
    expect(unknownNumbers("Of your KES 5,000, put KES 2,500 in one and 1,250 in another", allowed)).toEqual([]);
    expect(unknownNumbers("That is 50% and 33.3% and 25%", allowed)).toEqual([]);
    expect(unknownNumbers("KES 1,666.67 each", allowed)).toEqual([]);
  });
  it("allows rounding that stays close, but not a different number", () => {
    expect(unknownNumbers("about 6%", [6])).toEqual([]);
    expect(unknownNumbers("about 6.04%", [6])).toEqual([]);
    expect(unknownNumbers("about 7%", [6])).toEqual([7]);
  });
  it("treats a fall by its size", () => {
    expect(unknownNumbers("down 7%", [7])).toEqual([]);
  });
});

describe("violation", () => {
  const a = [6];
  it("passes a plain, honest answer", () => expect(violation("Tesla is up 6% recently. I can't see why.", a)).toBeNull());
  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["See https://example.com for more", "link"],
    ["Visit www.example.com", "link"],
    ["This is guaranteed to rise", "promise"],
    ["It's a risk-free way to grow your money", "promise"],
    ["You can't lose", "promise"],
    ["It will definitely go up next week", "promise"],
    ["This will double your money, a sure thing", "promise"],
    ["It's trading at $412", "unknown_number"],
  ])("rejects %j as %s", (text, rule) => expect(violation(text, a)).toBe(rule));
});

describe("extractJson", () => {
  it("reads plain, fenced, and text-wrapped JSON", () => {
    expect(extractJson('{"answer":"hi"}')).toEqual({ answer: "hi" });
    expect(extractJson('```json\n{"answer":"hi"}\n```')).toEqual({ answer: "hi" });
    expect(extractJson('Sure! {"answer":"hi"} Hope that helps.')).toEqual({ answer: "hi" });
  });
  it("returns null for anything else", () => {
    expect(extractJson("just words")).toBeNull();
    expect(extractJson("{broken")).toBeNull();
    expect(extractJson("")).toBeNull();
  });
});

describe("planPhrases: only our own computed plans can suggest", () => {
  const plans = buildPlans({ budget: 5000, minOrder: 500, candidates: [{ ticker: "AAPL", volatility: "low", currentWeightPercent: null }, { ticker: "MSFT", volatility: "medium", currentWeightPercent: null }] });
  const req = (over: Partial<ResearchRequest> = {}): ResearchRequest => ({
    question: "what should i buy", stocks: [], budget: { amount: 5000, currency: "KES", frequency: "weekly" }, plans, ...over,
  });

  it("the model picks a plan by id and the amounts are OURS", () => {
    expect(planPhrases("even", req())).toEqual(["buy 2500 of AAPL", "buy 2500 of MSFT"]);
  });
  it("an invented plan id gives no suggestion", () => {
    expect(planPhrases("all-in-tsla", req())).toEqual([]);
    expect(planPhrases(42, req())).toEqual([]);
    expect(planPhrases(undefined, req())).toEqual([]);
  });
  it("no budget, no suggestions, even for a real plan id", () => {
    expect(planPhrases("even", req({ budget: undefined }))).toEqual([]);
  });
  it("the plan's own amounts may be quoted because the plan says them", () => {
    const allowed = [...planNumbers(plans), 5000, 50];
    expect(violation("Even puts 2500 in each, 50% apiece.", allowed)).toBeNull();
    expect(violation("This puts 2300 in Apple.", allowed)).toBe("unknown_number");
  });
  it("tilted plans split the budget across three", () => {
    const tilted = buildPlans({ budget: 5000, minOrder: 500, candidates: [{ ticker: "AAPL", volatility: "low" as const, currentWeightPercent: null }, { ticker: "MSFT", volatility: "low" as const, currentWeightPercent: null }, { ticker: "NVDA", volatility: "high" as const, currentWeightPercent: null }] });
    expect(tilted.find((p) => p.id === "balanced")!.lines.map((l) => l.amount)).toEqual([2000, 2000, 1000]);
  });
});

describe("renderResearch", () => {
  it("always ends with our own disclaimer, which the model cannot omit", () => {
    expect(renderResearch({ kind: "ok", text: "Tesla is up 6%.", suggestions: [] })).toBe(`Tesla is up 6%.\n\n${DISCLAIMER}`);
  });
  it("lists suggestions as phrases to send, and says the details come first", () => {
    const m = renderResearch({ kind: "ok", text: "Here is one idea.", suggestions: ["buy 2500 of TSLA every friday", "buy 2500 of AAPL"] });
    expect(m).toContain("• *buy 2500 of TSLA every friday*");
    expect(m).toContain("• *buy 2500 of AAPL*");
    expect(m).toContain("I'll show you the details first");
    expect(m.endsWith(DISCLAIMER)).toBe(true);
  });
});

describe("promises: refused, but a plain 'nobody can know' is not one", () => {
  it("refuses a sentence that really promises an outcome", () => {
    for (const s of ["It will definitely go up.", "Guaranteed to double.", "This is risk-free.", "It will rise tomorrow.", "You can't lose with this one.", "A sure thing.", "It will go up. Buy now!"]) {
      expect(makesPromise(s), s).toBe(true);
    }
  });

  it("allows honest uncertainty, even though it names the outcome", () => {
    for (const s of ["Nobody can know whether it will go up.", "I can't guarantee it will rise.", "No one can say it will definitely go up.", "It might go up, or it might not.", "I cannot say if it will fall.", "That is not guaranteed.", "It is not risk-free.", "There is no way to know if it will crash."]) {
      expect(makesPromise(s), s).toBe(false);
    }
  });

  it("judges sentence by sentence: an honest line does not excuse a promise in the next", () => {
    expect(makesPromise("Nobody can know the future. It will definitely go up.")).toBe(true);
    expect(makesPromise("It will definitely go up.\nNobody can really know though.")).toBe(true);
    expect(makesPromise("Nobody can know. It has dropped 5% this week and news may be related.")).toBe(false);
  });

  it("an empty answer promises nothing", () => {
    expect(makesPromise("")).toBe(false);
  });
});


describe("a denial is not a promise", () => {
  it.each([
    "No, there is no guaranteed good investment, including Tesla.",
    "Nothing here is guaranteed.",
    "Nobody can know if it will go up or down.",
    "I can't say it will double.",
    "That won't be guaranteed by anyone.",
  ])("%j", async (t) => {
    const { makesPromise } = await import("@/services/stockResearch");
    expect(makesPromise(t)).toBe(false);
  });
  it.each(["It will definitely go up.", "This is a guaranteed win.", "There is no risk.", "It will double by March."])("%j is still a promise", async (t) => {
    const { makesPromise } = await import("@/services/stockResearch");
    expect(makesPromise(t)).toBe(true);
  });
});

describe("lengths of time are not invented numbers", () => {
  it.each([
    "Want me to check how it behaved over the last 30 days?",
    "I found no news in the last 7 days.",
    "Its 52 weeks range is in the facts.",
    "Over the past 12 months it has been bumpy.",
  ])("%j", async (t) => {
    const { unknownNumbers } = await import("@/services/stockResearch");
    expect(unknownNumbers(t, [])).toEqual([]);
  });
  it("still catches a price or a percent that was not provided", async (t) => {
    const { unknownNumbers } = await import("@/services/stockResearch");
    expect(unknownNumbers("It was 30 dollars, up 30%, and $30.", [])).toEqual([30, 30, 30]);
    expect(unknownNumbers("It is up 45 days from now at 300.", [])).toEqual([300]);
  });
});

describe("tidy: formatting for WhatsApp", () => {
  it("turns double asterisks into WhatsApp bold, dashes into bullets, and collapses blank lines", async () => {
    const { tidy } = await import("@/services/stockResearch");
    const out = tidy("## Summary\n\n\n\n- **RKT** $15.22 (up 2.1%): a calm day.\n* *FUN* $12.10: steady.  \n\nWant the news?");
    expect(out).toBe("Summary\n\n• *RKT* $15.22 (up 2.1%): a calm day.\n• *FUN* $12.10: steady.\n\nWant the news?");
  });
  it("keeps line breaks when it has to shorten a long answer", async () => {
    const { cut } = await import("@/services/stockResearch");
    const text = `Opening line.\n\n• *A* one.\n• *B* two.\n\n${"x ".repeat(600)}`;
    expect(cut(text, 40).endsWith("two.")).toBe(true);
  });
});

import { dropUnverifiedSentences } from "@/services/stockResearch";

describe("dropUnverifiedSentences", () => {
  it("keeps sentences with only known numbers and drops the rest, bullets included", () => {
    const text = "• *NVDA* $188.5 (up 4.7%): a solid day for the stock.\n• *AMD* $120 (up 9.9%): chatter is up.\n\nNothing here is advice, just what the data shows.";
    const out = dropUnverifiedSentences(text, [188.5, 4.7]);
    expect(out).toContain("NVDA");
    expect(out).not.toContain("AMD");
    expect(out).toContain("Nothing here is advice");
  });
  it("gives null when too little is left to be an answer", () => {
    expect(dropUnverifiedSentences("It is up 9.9% today.", [])).toBeNull();
  });
});
