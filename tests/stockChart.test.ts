import { describe, it, expect, vi } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent" } }));

import { fetchStockInfo, renderChartPng, chartCaption } from "@/services/stockChart";

const yahoo = (over: any = {}) => ({
  chart: {
    result: [
      {
        meta: { regularMarketPrice: 110, longName: "Tesla, Inc.", fiftyTwoWeekHigh: 150, fiftyTwoWeekLow: 80, ...over },
        timestamp: [1764000000, 1764086400, 1764172800],
        indicators: { quote: [{ close: [100, null, 110] }] },
      },
    ],
  },
});
const okJson = (body: any) => (async () => ({ ok: true, json: async () => body })) as any;

describe("reading a stock's prices", () => {
  it("gives the price, the moves and the range, skipping missing closes", async () => {
    const info = await fetchStockInfo("tsla", okJson(yahoo()));
    expect(info).toMatchObject({ ticker: "TSLA", name: "Tesla, Inc.", price: 110, monthChangePercent: 10, dayChangePercent: 10, high52: 150, low52: 80 });
    expect(info!.closes).toEqual([100, 110]);
  });

  it("is null for a feed with nothing, an error, or a strange ticker", async () => {
    expect(await fetchStockInfo("TSLA", okJson({ chart: { result: null } }))).toBeNull();
    expect(await fetchStockInfo("TSLA", (async () => ({ ok: false })) as any)).toBeNull();
    expect(await fetchStockInfo("TSLA", (async () => { throw new Error("down"); }) as any)).toBeNull();
    const f = vi.fn();
    expect(await fetchStockInfo("../etc", f as any)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});

describe("drawing the chart", () => {
  const info = { ticker: "TSLA", name: null, price: 110, dayChangePercent: 1, monthChangePercent: 10, high52: null, low52: null, closes: [100, 110], labels: ["1 Dec", "2 Dec"], asOf: "2026-12-02" };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(600)]);

  it("returns the picture when the service gives one", async () => {
    const f = vi.fn(async () => ({ ok: true, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) })) as any;
    const out = await renderChartPng(info, f);
    expect(out && out[0]).toBe(0x89);
    expect(JSON.parse((f.mock.calls[0] as any)[1].body).chart.data.datasets[0].borderColor).toBe("#16a34a");
  });

  it("is null when the service fails or returns something that is not a picture", async () => {
    expect(await renderChartPng(info, (async () => ({ ok: false })) as any)).toBeNull();
    expect(await renderChartPng(info, (async () => ({ ok: true, arrayBuffer: async () => Buffer.from("nope").buffer })) as any)).toBeNull();
  });
});

describe("the caption", () => {
  it("states the price, the moves and the range", () => {
    const c = chartCaption({ ticker: "TSLA", name: null, price: 110, dayChangePercent: -1.5, monthChangePercent: 10, high52: 150, low52: 80, closes: [], labels: [], asOf: "" }, "Tesla (TSLA)");
    expect(c).toContain("*Tesla (TSLA)*");
    expect(c).toContain("$110.00 per share");
    expect(c).toContain("Today ▼ 1.5%");
    expect(c).toContain("Past month ▲ 10%");
    expect(c).toContain("52-week range: $80.00 – $150.00");
  });
});
