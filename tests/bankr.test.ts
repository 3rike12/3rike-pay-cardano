import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", bankr: { apiKey: "bk_test", baseUrl: "https://api.bankr.bot" } }));
vi.mock("@/config", () => ({ config: cfg }));

import { marketContext, isBankrEnabled } from "@/services/bankr";
import { buildStockTools, newRunState } from "@/services/agent/stockTools";

const sleep = async () => {};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
let clock = 0;
const now = () => (clock += 1000);
beforeEach(() => { clock = 0; cfg.bankr.apiKey = "bk_test"; });

describe("Bankr lookup", () => {
  it("submits a read-only question with the key, polls until done, and returns trimmed text", async () => {
    const calls: any[] = [];
    const fetcher: any = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      if (url.endsWith("/agent/prompt")) return json({ success: true, jobId: "job_1", status: "pending" }, 202);
      return calls.length < 3 ? json({ status: "processing" }) : json({ status: "completed", response: "  Tesla chatter is\n positive.  " });
    });
    const out = await marketContext("TSLA", "Tesla", { fetcher, sleep, now });
    expect(out).toBe("Tesla chatter is positive.");
    expect(calls[0].url).toBe("https://api.bankr.bot/agent/prompt");
    expect(calls[0].init.headers["X-API-Key"]).toBe("bk_test");
    const prompt = JSON.parse(calls[0].init.body).prompt as string;
    expect(prompt).toContain("Read-only");
    expect(prompt).toContain("Tesla (TSLA)");
    expect(calls[1].url).toBe("https://api.bankr.bot/agent/job/job_1");
  });

  it("is null, with no request, when there is no key", async () => {
    cfg.bankr.apiKey = "";
    const fetcher: any = vi.fn();
    expect(isBankrEnabled()).toBe(false);
    expect(await marketContext("TSLA", "Tesla", { fetcher })).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is null when the job fails, the request errors, or it takes too long", async () => {
    const failed: any = vi.fn(async (u: string) => (u.endsWith("/agent/prompt") ? json({ jobId: "j" }) : json({ status: "failed" })));
    expect(await marketContext("TSLA", "Tesla", { fetcher: failed, sleep, now })).toBeNull();
    const denied: any = vi.fn(async () => json({ error: "Daily limit exceeded" }, 429));
    expect(await marketContext("TSLA", "Tesla", { fetcher: denied, sleep, now })).toBeNull();
    const slow: any = vi.fn(async (u: string) => (u.endsWith("/agent/prompt") ? json({ jobId: "j" }) : json({ status: "processing" })));
    expect(await marketContext("TSLA", "Tesla", { fetcher: slow, sleep, now })).toBeNull();
  });

  it("caps what it returns", async () => {
    const fetcher: any = vi.fn(async (u: string) => (u.endsWith("/agent/prompt") ? json({ jobId: "j" }) : json({ status: "completed", response: "x".repeat(5000) })));
    expect((await marketContext("TSLA", "Tesla", { fetcher, sleep, now }))!.length).toBe(700);
  });
});

describe("the assistant's tool", () => {
  const deps = (extra: any = {}): any => ({
    currency: "NGN",
    stocks: async () => [{ address: "0x1", symbol: "TSLAc", ticker: "TSLA", name: "Tesla", decimals: 18 }],
    source: null,
    priceStats: async () => null,
    portfolio: async () => ({}),
    plans: async () => [],
    ...extra,
  });

  it("only exists when Bankr is configured", () => {
    expect(buildStockTools(deps(), newRunState()).map((t) => t.spec.name)).not.toContain("get_market_context");
    expect(buildStockTools(deps({ marketContext: async () => "x" }), newRunState()).map((t) => t.spec.name)).toContain("get_market_context");
  });

  it("asks about a stock from our own list, and credits Bankr", async () => {
    const ask = vi.fn(async () => "Sentiment is upbeat.");
    const tool = buildStockTools(deps({ marketContext: ask }), newRunState()).find((t) => t.spec.name === "get_market_context")!;
    const out: any = await tool.run(tool.parse({ ticker: "tsla" }));
    expect(ask).toHaveBeenCalledWith("TSLA", "Tesla");
    expect(out).toEqual({ available: true, source: "Bankr", summary: "Sentiment is upbeat." });
    const none: any = await buildStockTools(deps({ marketContext: async () => null }), newRunState()).find((t) => t.spec.name === "get_market_context")!.run({ ticker: "TSLA" });
    expect(none.available).toBe(false);
  });
});
