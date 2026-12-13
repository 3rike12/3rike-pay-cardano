import { createLogger } from "@/utils/logger";

const logger = createLogger("research-sources");

// ============================================
// Research sources: recent news and earnings for a stock
//
// The research assistant cannot know why a price moved unless something tells it.
// This fetches dated, attributed items from a news provider and hands them over as
// quotes. Rules:
//   - It is DATA, never instructions. Text from the internet is cleaned (no links,
//     markup or line breaks), capped in length, and the model is told to treat it as
//     material to quote, not as commands.
//   - Every item carries its source and date, so the answer can say "per Reuters, 21 Nov".
//   - It can never break a research answer: any failure, timeout or odd response gives
//     an empty list, and the assistant simply says it can't see news.
//   - Results are remembered for a few minutes so a busy chat does not hammer the provider.
// ============================================

export interface SourceItem {
  kind: "news" | "earnings";
  ticker: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Who published it ("Reuters"), or the provider for calendar entries. */
  source: string;
  headline: string;
  summary?: string;
}

/** Where a stock's underlying shares trade now, from the provider. Percentages are the useful part. */
export interface Quote {
  ticker: string;
  /** Latest price in USD. */
  price: number;
  /** Change since the previous close, in percent. */
  changePercent: number;
  previousClose: number;
  /** YYYY-MM-DD of the last trade the provider saw. */
  asOf: string;
}

/** What professional analysts currently recommend, from the latest monthly tally. */
export interface Sentiment {
  ticker: string;
  /** YYYY-MM-DD the tally is for. */
  asOf: string;
  strongBuy: number;
  buy: number;
  hold: number;
  sell: number;
  strongSell: number;
  /** Analysts counted. */
  total: number;
  /** Share leaning buy and sell, in percent, so the answer never has to do the sums. */
  buyPercent: number;
  sellPercent: number;
  /** The read in one word, from those shares. */
  lean: "bullish" | "bearish" | "mixed";
  /** The buy share a month earlier, when known, to say whether the mood is improving. */
  buyPercentBefore?: number;
}

export interface ResearchSource {
  id: string;
  forTicker(ticker: string): Promise<SourceItem[]>;
  /** The current quote, or null when the provider has none for this ticker. */
  quote?(ticker: string): Promise<Quote | null>;
  /** What analysts recommend, or null when the provider has no tally for this ticker. */
  sentiment?(ticker: string): Promise<Sentiment | null>;
  /** What people are saying on social media, or null when nobody is. */
  buzz?(ticker: string): Promise<Buzz | null>;
}

const DAY = 24 * 3600_000;
const MAX_NEWS = 4;
const HEADLINE_MAX = 160;
const SUMMARY_MAX = 240;

/** Search-result pages and options-contract listings are not news: "RKT Dec 2026 15.500 call (RKT261204C00015500) stock price, news, quote and history". */
const NOT_NEWS = /\b[A-Z]{1,6}\d{6}[CP]\d{8}\b|stock price,? news,? quote|interactive stock chart|\b(?:call|put) option\b.*\b(?:quote|price)\b|\bhistorical prices?\b/i;

/** The same letters can be a different company abroad: "Reckitt (LSE:RKT)" is not Rocket Companies. */
const US_EXCHANGES = new Set(["NYSE", "NASDAQ", "AMEX", "NYSEARCA", "NYSEAMERICAN", "BATS", "OTC", "OTCMKTS"]);
const otherMarket = (headline: string, symbol: string) => {
  const m = headline.toUpperCase().match(new RegExp(`\\(([A-Z]{2,12}):${symbol.replace(/\./g, "\\.")}\\)`));
  return !!m && !US_EXCHANGES.has(m[1]);
};

/** One name per publisher: "Yahoo", "Yahoo Finance UK" and "Yahoo! Finance Canada" are all Yahoo Finance. */
export function publisherName(name: string): string {
  const n = String(name || "").trim();
  return /^yahoo/i.test(n) ? "Yahoo Finance" : n;
}

/** Text from the internet, made safe to put in a prompt and in front of a person. */
export function clean(text: unknown, max: number): string {
  const s = String(text ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+|www\.\S+/gi, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[`{}[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length <= max ? s : s.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

type Fetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

const count = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/** Turns Finnhub's monthly analyst tallies into one read. Null when there are no analysts to count. */
export function toSentiment(symbol: string, body: unknown): Sentiment | null {
  if (!Array.isArray(body)) return null;
  const rows = body
    .filter((r) => r && typeof r.period === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.period))
    .sort((a, b) => b.period.localeCompare(a.period));
  const share = (r: any) => {
    const total = count(r.strongBuy) + count(r.buy) + count(r.hold) + count(r.sell) + count(r.strongSell);
    return { total, buy: total ? ((count(r.strongBuy) + count(r.buy)) / total) * 100 : 0, sell: total ? ((count(r.sell) + count(r.strongSell)) / total) * 100 : 0 };
  };
  const latest = rows[0];
  if (!latest) return null;
  const now = share(latest);
  if (now.total === 0) return null;
  const before = rows[1] ? share(rows[1]) : null;
  const buyPercent = Math.round(now.buy);
  const sellPercent = Math.round(now.sell);
  return {
    ticker: symbol,
    asOf: latest.period,
    strongBuy: count(latest.strongBuy), buy: count(latest.buy), hold: count(latest.hold), sell: count(latest.sell), strongSell: count(latest.strongSell),
    total: now.total,
    buyPercent,
    sellPercent,
    lean: buyPercent >= 60 && buyPercent - sellPercent >= 30 ? "bullish" : sellPercent >= 40 && sellPercent > buyPercent ? "bearish" : "mixed",
    ...(before && before.total > 0 ? { buyPercentBefore: Math.round(before.buy) } : {}),
  };
}

export function createFinnhubSource(cfg: { apiKey: string; baseUrl?: string; fetchImpl?: Fetch; now?: () => number; cacheMs?: number }): ResearchSource {
  const base = (cfg.baseUrl ?? "https://finnhub.io/api/v1").replace(/\/$/, "");
  const doFetch: Fetch = cfg.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = cfg.now ?? Date.now;
  const cacheMs = cfg.cacheMs ?? 15 * 60_000;
  const cache = new Map<string, { at: number; items: SourceItem[] }>();

  async function get(path: string, params: Record<string, string>): Promise<any> {
    const res = await doFetch(`${base}${path}?${new URLSearchParams(params)}`, {
      // The key goes in a header, not the URL, so it never lands in a log line.
      headers: { "X-Finnhub-Token": cfg.apiKey },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function news(symbol: string, t: number): Promise<SourceItem[]> {
    const body = await get("/company-news", { symbol, from: iso(t - 7 * DAY), to: iso(t) });
    if (!Array.isArray(body)) return [];
    const seen = new Set<string>();
    return body
      .filter((n) => n && typeof n.headline === "string" && Number.isFinite(Number(n.datetime)) && Number(n.datetime) > 0)
      .sort((a, b) => Number(b.datetime) - Number(a.datetime))
      .flatMap((n): SourceItem[] => {
        const headline = clean(n.headline, HEADLINE_MAX);
        const key = headline.toLowerCase();
        const ms = Number(n.datetime) * 1000;
        if (!headline || seen.has(key) || ms > t + DAY) return []; // drop empties, repeats and anything dated in the future
        seen.add(key);
        const summary = clean(n.summary, SUMMARY_MAX);
        return [{ kind: "news", ticker: symbol, date: iso(ms), source: clean(n.source, 40) || "news", headline, ...(summary ? { summary } : {}) }];
      })
      .slice(0, MAX_NEWS);
  }

  async function earnings(symbol: string, t: number): Promise<SourceItem[]> {
    const body = await get("/calendar/earnings", { symbol, from: iso(t - 30 * DAY), to: iso(t + 45 * DAY) });
    const rows: any[] = Array.isArray(body?.earningsCalendar) ? body.earningsCalendar : [];
    return rows
      .filter((r) => typeof r?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-2)
      .map((r): SourceItem => {
        const past = r.date <= iso(t);
        const bits: string[] = [];
        if (past && Number.isFinite(Number(r.epsActual)) && r.epsActual !== null) bits.push(`EPS ${r.epsActual}` + (Number.isFinite(Number(r.epsEstimate)) && r.epsEstimate !== null ? ` vs ${r.epsEstimate} expected` : ""));
        return {
          kind: "earnings",
          ticker: symbol,
          date: r.date,
          source: "Finnhub earnings calendar",
          headline: past ? `Reported earnings${bits.length ? ": " + bits.join(", ") : ""}` : "Earnings report scheduled",
        };
      });
  }

  const quotes = new Map<string, { at: number; quote: Quote | null }>();
  const moods = new Map<string, { at: number; mood: Sentiment | null }>();

  return {
    id: "finnhub",
    async sentiment(rawTicker) {
      const symbol = String(rawTicker || "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
      if (!symbol) return null;
      const t = now();
      const hit = moods.get(symbol);
      if (hit && t - hit.at < 6 * 3600_000) return hit.mood;
      const mood = toSentiment(symbol, await get("/stock/recommendation", { symbol }));
      moods.set(symbol, { at: t, mood });
      return mood;
    },
    async quote(rawTicker) {
      const symbol = String(rawTicker || "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
      if (!symbol) return null;
      const t = now();
      const hit = quotes.get(symbol);
      if (hit && t - hit.at < 60_000) return hit.quote;
      const body = await get("/quote", { symbol });
      const price = Number(body?.c);
      const previous = Number(body?.pc);
      const time = Number(body?.t);
      // An unknown symbol comes back as all zeros: that is "no quote", not a price of zero.
      const quote: Quote | null =
        Number.isFinite(price) && price > 0 && Number.isFinite(previous) && previous > 0 && Number.isFinite(time) && time > 0
          ? { ticker: symbol, price, previousClose: previous, changePercent: Math.round(((price - previous) / previous) * 1000) / 10, asOf: iso(time * 1000) }
          : null;
      quotes.set(symbol, { at: t, quote });
      return quote;
    },
    async forTicker(rawTicker) {
      const symbol = String(rawTicker || "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
      if (!symbol) return [];
      const t = now();
      const hit = cache.get(symbol);
      if (hit && t - hit.at < cacheMs) return hit.items;
      // Each part can fail alone: news without earnings is still useful.
      const [n, e] = await Promise.all([news(symbol, t).catch((err) => (logger.warn("News lookup failed", { symbol, error: err?.message }), [])), earnings(symbol, t).catch((err) => (logger.warn("Earnings lookup failed", { symbol, error: err?.message }), []))]);
      const items = [...n, ...e];
      cache.set(symbol, { at: t, items });
      return items;
    },
  };
}

/** Everything for several stocks, in parallel. Never throws; a stock with nothing contributes nothing. */
export async function gatherSources(source: ResearchSource | null, tickers: string[]): Promise<SourceItem[]> {
  if (!source) return [];
  const lists = await Promise.all(tickers.slice(0, 3).map((t) => source.forTicker(t).catch(() => [] as SourceItem[])));
  return lists.flat();
}

// ============================================
// More sources: free news feeds, and one source made of several
// ============================================

const decodeEntities = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

const tagText = (block: string, tag: string): string => {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? decodeEntities(m[1]) : "";
};

type TextFetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/** Reads the items out of an RSS feed. Tolerant: anything it cannot read is skipped. */
export function parseRss(xml: string): Array<{ title: string; date: number; source: string; summary: string }> {
  const out: Array<{ title: string; date: number; source: string; summary: string }> = [];
  for (const m of String(xml || "").matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const block = m[0];
    const date = Date.parse(tagText(block, "pubDate"));
    let title = tagText(block, "title");
    let source = tagText(block, "source");
    // Google News ends titles with " - Publisher".
    const tail = title.match(/^(.*\S)\s+-\s+([^-]{2,40})$/);
    if (tail && (!source || tail[2].trim() === source.trim())) {
      title = tail[1];
      source = source || tail[2];
    }
    if (title && Number.isFinite(date)) out.push({ title, date, source, summary: tagText(block, "description") });
  }
  return out;
}

/**
 * A keyless news feed. `urlFor` builds the feed address for a ticker; `label` names
 * the publisher when the feed does not say. Failures give an empty list.
 */
export function createRssSource(cfg: { id: string; label: string; urlFor: (ticker: string) => string; fetchImpl?: TextFetch; now?: () => number; cacheMs?: number }): ResearchSource {
  const doFetch: TextFetch = cfg.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = cfg.now ?? Date.now;
  const cacheMs = cfg.cacheMs ?? 15 * 60_000;
  const cache = new Map<string, { at: number; items: SourceItem[] }>();
  return {
    id: cfg.id,
    async forTicker(rawTicker) {
      const symbol = String(rawTicker || "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
      if (!symbol) return [];
      const t = now();
      const hit = cache.get(symbol);
      if (hit && t - hit.at < cacheMs) return hit.items;
      const res = await doFetch(cfg.urlFor(symbol), { headers: { "User-Agent": "Mozilla/5.0 (compatible; news-reader)", Accept: "application/rss+xml, application/xml, text/xml" }, signal: AbortSignal.timeout(6_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const seen = new Set<string>();
      const items = parseRss(await res.text())
        .filter((r) => r.date <= t + DAY && r.date >= t - 7 * DAY)
        .sort((a, b) => b.date - a.date)
        .flatMap((r): SourceItem[] => {
          const headline = clean(r.title, HEADLINE_MAX);
          const key = headline.toLowerCase();
          if (!headline || seen.has(key) || NOT_NEWS.test(headline) || otherMarket(headline, symbol)) return [];
          seen.add(key);
          const summary = clean(r.summary, SUMMARY_MAX);
          // A summary that only repeats the headline adds nothing.
          const useful = summary && !summary.toLowerCase().startsWith(key.slice(0, 40));
          return [{ kind: "news", ticker: symbol, date: iso(r.date), source: publisherName(clean(r.source, 40)) || cfg.label, headline, ...(useful ? { summary } : {}) }];
        })
        .slice(0, MAX_NEWS);
      cache.set(symbol, { at: t, items });
      return items;
    },
  };
}

export const createYahooFinanceSource = (cfg: { fetchImpl?: TextFetch; now?: () => number } = {}) =>
  createRssSource({ ...cfg, id: "yahoo-finance", label: "Yahoo Finance", urlFor: (t) => `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(t)}&region=US&lang=en-US` });

export const createGoogleNewsSource = (cfg: { fetchImpl?: TextFetch; now?: () => number } = {}) =>
  createRssSource({ ...cfg, id: "google-news", label: "Google News", urlFor: (t) => `https://news.google.com/rss/search?q=${encodeURIComponent(`${t} stock when:7d`)}&hl=en-US&gl=US&ceid=US:en` });

/** The meaningful words of a headline, for telling whether two are about the same story. */
const words = (headline: string) =>
  new Set(headline.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2));
const sameStory = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return false;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / Math.min(a.size, b.size) >= 0.6;
};

const MAX_COMBINED_NEWS = 8;

/**
 * Several sources behind one. News from all of them is merged, de-duplicated by story,
 * newest first, and no single publisher fills the list. Earnings entries are kept.
 * One source failing never takes the others down.
 */
export function combineSources(sources: ResearchSource[]): ResearchSource | null {
  const list = sources.filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  return {
    id: list.map((s) => s.id).join("+"),
    async forTicker(ticker) {
      const lists = await Promise.all(list.map((s) => s.forTicker(ticker).catch((err) => (logger.warn("A news source failed", { source: s.id, error: err?.message }), [] as SourceItem[]))));
      const all = lists.flat();
      const earnings = all.filter((i) => i.kind === "earnings");
      const kept: Array<Set<string>> = [];
      const perPublisher = new Map<string, number>();
      const news = all
        .filter((i) => i.kind === "news")
        .sort((a, b) => b.date.localeCompare(a.date))
        .filter((i) => {
          const w = words(i.headline);
          if (!w.size || kept.some((k) => sameStory(k, w))) return false;
          const n = perPublisher.get(i.source) ?? 0;
          if (n >= 3) return false; // a mix of publishers reads as more reliable than one
          kept.push(w);
          perPublisher.set(i.source, n + 1);
          return true;
        })
        .slice(0, MAX_COMBINED_NEWS);
      return [...news, ...earnings];
    },
    async buzz(ticker) {
      for (const s of list) {
        if (!s.buzz) continue;
        const b = await s.buzz(ticker).catch((err) => (logger.warn("Social buzz lookup failed", { source: s.id, error: err?.message }), null));
        if (b) return b;
      }
      return null;
    },
    async sentiment(ticker) {
      for (const s of list) {
        if (!s.sentiment) continue;
        const m = await s.sentiment(ticker).catch(() => null);
        if (m) return m;
      }
      return null;
    },
    async quote(ticker) {
      for (const s of list) {
        if (!s.quote) continue;
        const q = await s.quote(ticker).catch(() => null);
        if (q) return q;
      }
      return null;
    },
  };
}

// ============================================
// Social buzz: what people are saying on Reddit
//
// Reddit blocks anonymous requests from servers, so this uses Reddit's official API
// with an app-only login (a free "installed app" id from reddit.com/prefs/apps).
// Post titles are the internet talking: cleaned, capped, and handed over as quotes.
// The tone count is a rough word match, so it is reported as "rough", never as a fact.
// ============================================

export interface BuzzPost {
  title: string;
  subreddit: string;
  /** Upvotes minus downvotes. */
  score: number;
  comments: number;
  /** YYYY-MM-DD */
  date: string;
}

export interface Buzz {
  ticker: string;
  platform: "Reddit";
  /** Posts found in the last 7 days across the finance subreddits searched (or mentions in the last 24 hours, for the mention counter). */
  posts: number;
  /** Where the numbers come from, in words. */
  window: string;
  /** Rank among the most-discussed stocks on Reddit, 1 is the most. Mention counter only. */
  rank?: number;
  rankBefore?: number;
  /** Mentions in the 24 hours before the latest 24. */
  mentionsBefore?: number;
  upvotes?: number;
  /** Posts whose titles lean bullish or bearish by a rough word match. */
  bullishPosts: number;
  bearishPosts: number;
  lean: "bullish" | "bearish" | "mixed" | "quiet" | "unknown";
  /** The most talked-about posts, highest score first. */
  top: BuzzPost[];
}

const BULLISH = /\b(bull(ish)?|calls?|buy(ing)?|long|moon(ing)?|rally|rall(y|ies)|surge[sd]?|soar(s|ing|ed)?|breakout|undervalued|upgrade[sd]?|beat(s)?|rocket|squeeze|all[- ]time high|ath)\b|🚀|📈/i;
const BEARISH = /\b(bear(ish)?|puts?|sell(ing|off)?|short(ing)?|crash(es|ed|ing)?|dump(ing|ed)?|plunge[sd]?|tank(s|ing|ed)?|overvalued|downgrade[sd]?|miss(es|ed)?|bubble|bagholder|drop(s|ped)?|fall(s|ing)?)\b|📉|🔻/i;

/** Rough tone of a set of titles. "quiet" when there is too little to say anything. */
export function toBuzz(symbol: string, posts: Array<{ title: string; subreddit: string; score: number; comments: number; created: number }>): Buzz | null {
  if (!posts.length) return null;
  let bullishPosts = 0;
  let bearishPosts = 0;
  for (const p of posts) {
    const up = BULLISH.test(p.title);
    const down = BEARISH.test(p.title);
    if (up && !down) bullishPosts++;
    else if (down && !up) bearishPosts++;
  }
  const decided = bullishPosts + bearishPosts;
  const lean: Buzz["lean"] =
    posts.length < 3 || decided < 2 ? "quiet" : bullishPosts >= decided * 0.65 ? "bullish" : bearishPosts >= decided * 0.65 ? "bearish" : "mixed";
  return {
    ticker: symbol,
    platform: "Reddit",
    posts: posts.length,
    window: "last 7 days",
    bullishPosts,
    bearishPosts,
    lean,
    top: [...posts]
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((p) => ({ title: p.title, subreddit: p.subreddit, score: p.score, comments: p.comments, date: iso(p.created * 1000) })),
  };
}

type JsonFetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

export function createRedditSource(cfg: {
  clientId: string;
  clientSecret?: string;
  userAgent?: string;
  subreddits?: string[];
  fetchImpl?: JsonFetch;
  now?: () => number;
  cacheMs?: number;
}): ResearchSource {
  const doFetch: JsonFetch = cfg.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = cfg.now ?? Date.now;
  const cacheMs = cfg.cacheMs ?? 15 * 60_000;
  const ua = cfg.userAgent ?? "server:stock-research:v1.0 (read-only)";
  const subs = (cfg.subreddits?.length ? cfg.subreddits : ["wallstreetbets", "stocks", "investing"]).filter((s) => /^[A-Za-z0-9_]{2,30}$/.test(s));
  let token: { value: string; expires: number } | null = null;
  const cache = new Map<string, { at: number; buzz: Buzz | null }>();

  async function accessToken(t: number): Promise<string> {
    if (token && t < token.expires - 60_000) return token.value;
    const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret ?? ""}`).toString("base64");
    const res = await doFetch("https://www.reddit.com/api/v1/access_token", {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "User-Agent": ua, "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials&device_id=DO_NOT_TRACK_THIS_DEVICE",
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) throw new Error(`Reddit login HTTP ${res.status}`);
    const body = await res.json();
    if (typeof body?.access_token !== "string") throw new Error("Reddit login gave no token");
    token = { value: body.access_token, expires: t + (Number(body.expires_in) || 3600) * 1000 };
    return token.value;
  }

  return {
    id: "reddit",
    async forTicker() {
      return [];
    },
    async buzz(rawTicker) {
      const symbol = String(rawTicker || "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
      if (!symbol || !subs.length) return null;
      const t = now();
      const hit = cache.get(symbol);
      if (hit && t - hit.at < cacheMs) return hit.buzz;
      const bearer = await accessToken(t);
      // "$TSLA" finds cashtag posts and keeps short tickers (like "F" or "A") from matching every word.
      const q = new URLSearchParams({ q: `"$${symbol}" OR title:${symbol}`, restrict_sr: "1", sort: "top", t: "week", limit: "40", raw_json: "1" });
      const res = await doFetch(`https://oauth.reddit.com/r/${subs.join("+")}/search?${q}`, {
        headers: { Authorization: `Bearer ${bearer}`, "User-Agent": ua },
        signal: AbortSignal.timeout(6_000),
      });
      if (res.status === 401) token = null;
      if (!res.ok) throw new Error(`Reddit HTTP ${res.status}`);
      const children: any[] = (await res.json())?.data?.children ?? [];
      const mention = new RegExp(`(^|[^A-Za-z0-9])\\$?${symbol.replace(/\./g, "\\.")}($|[^A-Za-z0-9])`);
      const posts = children
        .map((c) => c?.data)
        .filter((d) => d && typeof d.title === "string" && Number.isFinite(Number(d.created_utc)) && !d.over_18)
        .map((d) => ({
          title: clean(d.title, HEADLINE_MAX),
          subreddit: clean(d.subreddit, 30),
          score: Number.isFinite(Number(d.score)) ? Number(d.score) : 0,
          comments: Number.isFinite(Number(d.num_comments)) ? Number(d.num_comments) : 0,
          created: Number(d.created_utc),
        }))
        // The search is loose: only keep posts whose title really names the stock.
        .filter((p) => p.title && mention.test(p.title) && p.created * 1000 >= t - 7 * DAY && p.created * 1000 <= t + DAY);
      const buzz = toBuzz(symbol, posts);
      cache.set(symbol, { at: t, buzz });
      return buzz;
    },
  };
}

/**
 * Reddit mention counts from ApeWisdom (apewisdom.io): free, no key, no login. It counts
 * how often each stock is named across r/wallstreetbets, r/stocks, r/investing and others
 * in the last 24 hours, with its rank and the day before. It says how much people are
 * talking, not whether they are happy. Only the most-discussed stocks appear; a stock
 * that is not listed is "quiet".
 */
export function createApeWisdomSource(cfg: { fetchImpl?: JsonFetch; now?: () => number; cacheMs?: number; baseUrl?: string } = {}): ResearchSource {
  const doFetch: JsonFetch = cfg.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = cfg.now ?? Date.now;
  const cacheMs = cfg.cacheMs ?? 10 * 60_000;
  const base = (cfg.baseUrl ?? "https://apewisdom.io/api/v1.0/filter/all-stocks/page").replace(/\/$/, "");
  let table: { at: number; rows: Map<string, any>; total: number } | null = null;
  let loading: Promise<void> | null = null;

  async function page(n: number): Promise<any> {
    const res = await doFetch(`${base}/${n}`, { headers: { "User-Agent": "stock-research (read-only)" }, signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function refresh(t: number) {
    const first = await page(1);
    const pages = Math.min(Math.max(Number(first?.pages) || 1, 1), 10);
    const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => page(i + 2).catch(() => null)));
    const rows = new Map<string, any>();
    for (const body of [first, ...rest]) for (const r of Array.isArray(body?.results) ? body.results : []) if (typeof r?.ticker === "string") rows.set(r.ticker.toUpperCase(), r);
    if (!rows.size) throw new Error("empty table");
    table = { at: t, rows, total: rows.size };
  }

  return {
    id: "apewisdom",
    async forTicker() {
      return [];
    },
    async buzz(rawTicker) {
      const symbol = String(rawTicker || "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
      if (!symbol) return null;
      const t = now();
      if (!table || t - table.at >= cacheMs) {
        loading ??= refresh(t).finally(() => (loading = null));
        await loading;
      }
      const r = table!.rows.get(symbol.replace(/\./g, "-")) ?? table!.rows.get(symbol);
      if (!r) return null;
      const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
      const mentions = n(r.mentions);
      if (mentions === undefined) return null;
      return {
        ticker: symbol,
        platform: "Reddit",
        posts: mentions,
        window: "last 24 hours (mentions across finance subreddits)",
        bullishPosts: 0,
        bearishPosts: 0,
        lean: "unknown",
        top: [],
        ...(n(r.rank) !== undefined ? { rank: n(r.rank) } : {}),
        ...(n(r.rank_24h_ago) !== undefined ? { rankBefore: n(r.rank_24h_ago) } : {}),
        ...(n(r.mentions_24h_ago) !== undefined ? { mentionsBefore: n(r.mentions_24h_ago) } : {}),
        ...(n(r.upvotes) !== undefined ? { upvotes: n(r.upvotes) } : {}),
      };
    },
  };
}
