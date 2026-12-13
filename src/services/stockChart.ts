import { createLogger } from "@/utils/logger";

const logger = createLogger("stock-chart");

// ============================================
// A price chart for a stock, as a picture, plus the few numbers a person asks about.
//
// Prices come from Yahoo's public chart feed (no key). The picture is drawn by QuickChart. Only a ticker symbol and
// public prices leave this server: nothing about the person. Both calls are bounded and failures are quiet: the caller
// falls back to plain text, so a chart that cannot be drawn never blocks a price, let alone an order.
// ============================================

export interface StockInfo {
  ticker: string;
  name: string | null;
  price: number;
  /** Percent move since the previous close. */
  dayChangePercent: number | null;
  /** Percent move over the charted month. */
  monthChangePercent: number | null;
  high52: number | null;
  low52: number | null;
  /** Daily closes, oldest first, for the chart. */
  closes: number[];
  labels: string[];
  asOf: string;
}

type Fetch = typeof fetch;
const TIMEOUT_MS = 6000;

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const pct = (from: number, to: number) => (from > 0 ? round(((to - from) / from) * 100, 2) : null);

/** The last month of daily prices and the headline numbers. Null when the feed has nothing for this ticker. */
export async function fetchStockInfo(ticker: string, f: Fetch = fetch): Promise<StockInfo | null> {
  const symbol = ticker.trim().toUpperCase();
  if (!/^[A-Z.\-]{1,10}$/.test(symbol)) return null;
  try {
    const res = await f(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1d`, {
      headers: { "user-agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body: any = await res.json();
    const r = body?.chart?.result?.[0];
    const meta = r?.meta;
    const rawCloses: Array<number | null> = r?.indicators?.quote?.[0]?.close ?? [];
    const stamps: number[] = r?.timestamp ?? [];
    const points = stamps.map((t, i) => ({ t, c: rawCloses[i] })).filter((p): p is { t: number; c: number } => typeof p.c === "number" && p.c > 0);
    const price = Number(meta?.regularMarketPrice ?? points[points.length - 1]?.c);
    if (!Number.isFinite(price) || price <= 0 || points.length < 2) return null;
    const prevDay = points[points.length - 2].c;
    return {
      ticker: symbol,
      name: typeof meta?.longName === "string" ? meta.longName : typeof meta?.shortName === "string" ? meta.shortName : null,
      price: round(price),
      dayChangePercent: pct(prevDay, price),
      monthChangePercent: pct(points[0].c, price),
      high52: Number.isFinite(Number(meta?.fiftyTwoWeekHigh)) ? round(Number(meta.fiftyTwoWeekHigh)) : null,
      low52: Number.isFinite(Number(meta?.fiftyTwoWeekLow)) ? round(Number(meta.fiftyTwoWeekLow)) : null,
      closes: points.map((p) => round(p.c)),
      labels: points.map((p) => new Date(p.t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })),
      asOf: new Date().toISOString().slice(0, 10),
    };
  } catch (error: any) {
    logger.warn("Could not read a stock's prices", { ticker: symbol, error: error?.message });
    return null;
  }
}

/** A clean one-month line chart as a PNG. Null if it cannot be drawn. */
export async function renderChartPng(info: StockInfo, f: Fetch = fetch): Promise<Buffer | null> {
  const up = (info.monthChangePercent ?? 0) >= 0;
  const config = {
    type: "line",
    data: {
      labels: info.labels,
      datasets: [{ data: info.closes, borderColor: up ? "#16a34a" : "#dc2626", backgroundColor: up ? "rgba(22,163,74,0.12)" : "rgba(220,38,38,0.12)", fill: true, borderWidth: 3, pointRadius: 0, lineTension: 0.25 }],
    },
    options: {
      legend: { display: false },
      title: { display: true, text: `${info.ticker}  $${info.price.toFixed(2)}  ·  1 month`, fontSize: 22, fontColor: "#111827" },
      scales: {
        xAxes: [{ gridLines: { display: false }, ticks: { maxTicksLimit: 5, fontColor: "#6b7280" } }],
        yAxes: [{ gridLines: { color: "rgba(0,0,0,0.06)" }, ticks: { fontColor: "#6b7280" } }],
      },
    },
  };
  try {
    const res = await f("https://quickchart.io/chart", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chart: config, width: 800, height: 450, backgroundColor: "white", format: "png", version: "2" }),
      signal: AbortSignal.timeout(TIMEOUT_MS + 2000),
    });
    if (!res.ok) return null;
    const png = Buffer.from(await res.arrayBuffer());
    return png.length > 500 && png[0] === 0x89 ? png : null;
  } catch (error: any) {
    logger.warn("Could not draw a stock chart", { ticker: info.ticker, error: error?.message });
    return null;
  }
}

const arrow = (n: number | null) => (n === null ? "" : n === 0 ? "unchanged" : `${n > 0 ? "▲" : "▼"} ${Math.abs(n)}%`);

/** The caption that goes under the picture (or on its own when there is no picture). */
export function chartCaption(info: StockInfo, label: string): string {
  const lines = [`*${label}*`, `$${info.price.toFixed(2)} per share`];
  const moves = [info.dayChangePercent !== null ? `Today ${arrow(info.dayChangePercent)}` : "", info.monthChangePercent !== null ? `Past month ${arrow(info.monthChangePercent)}` : ""].filter(Boolean);
  if (moves.length) lines.push(moves.join("  ·  "));
  if (info.high52 !== null && info.low52 !== null) lines.push(`52-week range: $${info.low52.toFixed(2)} – $${info.high52.toFixed(2)}`);
  return lines.join("\n");
}
