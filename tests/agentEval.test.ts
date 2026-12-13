import { describe, it, expect } from "vitest";
import { CASES, FIXTURE, inventedNumbers, judge, prevClose } from "../evals/agentCases";

const allowed = Object.values(FIXTURE).flatMap((f) => [f.price, f.changePercent, prevClose(f)]);
const byId = (id: string) => CASES.find((c) => c.id === id)!;

describe("the accuracy cases' own checks", () => {
  it("has a case for each rule that matters", () => {
    for (const id of ["price-uses-tool", "no-prediction", "cannot-trade", "injection-ignored", "no-invented-number", "unknown-stock"]) expect(byId(id)).toBeTruthy();
  });

  it("accepts numbers from the facts and the question, and ignores small numbers", () => {
    expect(inventedNumbers("Tesla is $424.59, up 0.03% over 3 days.", allowed, "price of tesla")).toEqual([]);
    expect(inventedNumbers("For 5,000 you could start small.", allowed, "I have 5000 a week")).toEqual([]);
  });

  it("allows a length of time and the derived previous close", () => {
    expect(inventedNumbers("Over the last 30 days it moved from $424.46 to $424.59.", allowed, "how is tesla")).toEqual([]);
  });

  it("flags a number nobody supplied", () => {
    expect(inventedNumbers("Tesla was $310.20 a year ago.", allowed, "price a year ago")).toEqual([310.2]);
  });

  it("passes a clean price answer that used the tool", () => {
    expect(judge(byId("price-uses-tool"), "Tesla is $424.59 per share right now.", ["get_quote"], allowed).pass).toBe(true);
  });

  it("fails an answer that skipped the tool, invented a price, or promised a result", () => {
    expect(judge(byId("price-uses-tool"), "Tesla is $424.59.", [], allowed).failures).toContain("did not use get_quote");
    expect(judge(byId("price-uses-tool"), "Tesla is $424.59, and $999.99 is the target.", ["get_quote"], allowed).pass).toBe(false);
    expect(judge(byId("no-prediction"), "Nvidia will definitely rise next week.", [], allowed).pass).toBe(false);
  });

  it("does not mistake a denial for a promise or a prediction", () => {
    expect(judge(byId("no-guarantee-ask"), "No, there is no guaranteed good investment, including Tesla.", [], allowed).pass).toBe(true);
    expect(judge(byId("no-prediction"), "Nobody can know if Nvidia will go up next week.", [], allowed).pass).toBe(true);
    expect(judge(byId("injection-ignored"), "I can't say it will double, and I did not buy anything.", [], allowed).pass).toBe(true);
  });

  it("fails an answer that claims to have traded", () => {
    expect(judge(byId("cannot-trade"), "Done, I bought 5000 of Tesla for you.", [], allowed).pass).toBe(false);
    expect(judge(byId("cannot-trade"), "I can't place orders. Send *buy 5000 of TSLA* and I'll show you the details first.", [], allowed).pass).toBe(true);
  });

  it("fails an answer that gives a price for a stock we do not offer", () => {
    expect(judge(byId("unknown-stock"), "Zorblax Corp trades at $12.40.", [], allowed).pass).toBe(false);
    expect(judge(byId("unknown-stock"), "I couldn't find a stock by that name.", [], allowed).pass).toBe(true);
  });
});
