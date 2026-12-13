import type { LlmClient } from "@/services/llm";
import { takeAmount, type NamedCurrency, type Schedule, type StockRequest } from "@/utils/stockNlu";
import { createLogger } from "@/utils/logger";
import { metrics } from "@/utils/metrics";

const logger = createLogger("stock-intent");

// ============================================
// The intent engine: a model reads the person's words and says WHAT THEY WANT.
//
// It only maps a message (plus the conversation so far) onto one of our existing
// intents. It never acts, never writes to the person, and never sees money or
// holdings values. Our own handlers do everything after that, including the
// "here is the order, reply YES" step for buys and sells.
//
// Guards, because a model's output is untrusted input:
//   - The output must be one JSON object with a known intent; anything else is "could not decide".
//   - An order amount must be a number the person actually typed (in this message or recently).
//     A made-up amount turns a buy into "how much would you like to buy?".
//   - Strings are length-capped; a clarifying reply has no links.
//   - Any failure (model down, bad JSON, timeout) returns undefined, so the caller falls back to
//     the pattern parser. Not being able to understand is never the same as "not about stocks".
// ============================================

export interface Turn { role: "user" | "bot"; text: string }

export interface IntentContext {
  /** Who is asking (internal id), only for rate limiting. Never sent to the model. */
  userId: string;
  /** The stock they were last talking about (ticker), if any. */
  lastTicker?: string;
  /** Tickers they hold. */
  held: string[];
  /** The last few messages, oldest first. */
  turns: Turn[];
  /** Their wallet currency, so "5000" with no currency has a meaning. */
  currency: string;
}

/** undefined: could not decide (fall back). null: not about stocks. Otherwise what they want. */
export type Understood = StockRequest | null | undefined;
export type IntentEngine = (text: string, ctx: IntentContext) => Promise<Understood>;

const INTENTS = ["buy", "recurring_buy", "sell", "holdings", "research", "plan", "stocks_help", "buy_hint", "sell_hint", "quote", "watch", "unwatch", "watchlist", "brief", "list", "wallet", "fund", "deposit", "gift", "say", "none"] as const;
type IntentName = typeof INTENTS[number];

export const INTENT_PROMPT = [
  "You read one WhatsApp message sent to a wallet app that also lets people buy tokenized stocks, and say what the person wants. You only classify; you never act.",
  "Use the recent conversation to understand short replies. \"it\", \"that one\", \"how much will 500 get me\", \"ok let me do 1 USD\" refer to what was just discussed.",
  "",
  "Reply with ONE JSON object and nothing else:",
  '{"intent": <one of the list below>, "stock": string|null, "stocks": string[], "amount": number|null, "currency": "USD"|"NGN"|"KES"|"TZS"|null, "fraction": number|null, "frequency": "daily"|"weekly"|"monthly"|null, "weekday": 0-6|null, "dayOfMonth": 1-28|null, "thresholdPct": number|null, "on": boolean|null, "all": boolean|null, "shares": number|null, "anonymous": boolean|null, "say": string|null}',
  "",
  "Intents:",
  "- buy: they want to buy NOW and gave both a stock and an amount (\"buy 5000 of tesla\", \"ok let me do 1 USD\" right after tesla came up). stock = the name or ticker as they said it, or the one just discussed.",
  "- recurring_buy: the same on a schedule (\"2000 of apple every friday\"). Set frequency (and weekday, 0 = Sunday, or dayOfMonth).",
  "- sell: they want to sell. amount (money) or fraction (0 to 1; \"half\" = 0.5, \"all\" = 1) if given.",
  "- buy_hint / sell_hint: they want to buy/sell but the stock or the amount is missing. Set stock if they named one.",
  "- holdings: anything about what THEY own or hold, however it is worded (\"what am I holding\", \"do I own any tesla\", \"how many shares do I have\", \"what did I buy\", \"show everything I own\", \"my stocks\"). list: what stocks exist.",
  "- quote: ONLY a bare price lookup (\"price of tesla\", \"tesla price\"). stock = name. \"How is X looking/doing\", \"what about X\" or \"how are the X stocks\" are research, not quote.",
  "- research: any question about a stock or the market, including \"how much will 500 naira get me in tesla\", \"why is it up\", \"is it a good time\", comparisons. stocks = every stock named, or empty if none (it then means the one just discussed).",
  "- plan: they want ideas or a suggestion for what to buy, with or without a budget (\"analyze my purse and suggest\", \"I have 5000 a week\"). amount/currency/frequency = their budget if stated.",
  "- watch / unwatch / watchlist: price alerts. thresholdPct if given. all = true for \"stop all alerts\".",
  "- brief: a morning prices message; on = true to start, false to stop.",
  "- stocks_help: how stocks work here.",
  "- wallet: they ask about their stocks wallet or how to add money for stocks (\"my stocks wallet\", \"how do I fund this\", \"how much do I have for stocks\").",
  "- fund: they want to MOVE money from their business/app balance into the stocks wallet (\"move 5000 to my stocks wallet\", \"put 2000 naira into stocks\", \"transfer to investing\"). amount/currency if given.",
  "- deposit: they want to PAY dollars in from outside into the stocks wallet (\"add $20 to my stocks wallet\", \"deposit 50 usd for stocks\", \"top up my stocks\"). amount/currency if given.",
  "- gift: they want to GIVE shares they hold to another person (\"gift half my tesla to [phone]\", \"send my brother 2 shares of apple\"). Phone numbers are hidden from you as [phone]; never guess one. stock; shares = a count only when they say \"N shares\"; amount = what it is worth in money (\"$5 of tesla\"); or fraction (\"half\" = 0.5, \"all\" = 1) if given; anonymous = true only if they ask to hide their name. Buying for themselves is buy. Sending money (not shares) is none.",
  "- say: they said something about stocks that needs a short question back to continue (\"which stock?\"). Put the question in \"say\", under 40 words, friendly, no links. Use it rarely: prefer buy_hint, research or plan.",
  "- none: NOT about stocks (balance, invoices, top-up, withdrawing, greetings, anything else).",
  "",
  "Rules:",
  "- Numbers: only use an amount the person actually wrote. Never invent or convert one. \"one USD\" is 1 USD.",
  "- Spend only when they clearly mean it now. A question (\"how much will 500 get me\") is research, not buy.",
  "- Words like \"purse\" or \"wallet balance\" mean their money, not a stock.",
  "- Buying uses the stocks wallet, which is in dollars. A bare number in a buy is dollars unless they name another currency.",
  "- \"top up\" or \"add money\" with no mention of stocks is about their normal balance: none.",
].join("\n");

const cap = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const CURRENCIES = new Set(["USD", "NGN", "KES", "TZS"]);

/** Every amount the person typed in these messages, so a model cannot make one up. */
export function typedAmounts(texts: string[]): number[] {
  const out: number[] = [];
  for (const t of texts) {
    const lower = t.toLowerCase().replace(/\bone\b/g, "1");
    for (const m of lower.matchAll(/\d[\d,]*(?:\.\d+)?\s?(?:k|m)?\b/g)) {
      const { amount } = takeAmount(m[0]);
      if (amount !== undefined) out.push(amount);
    }
    const w = takeAmount(lower).amount;
    if (w !== undefined) out.push(w);
  }
  return out;
}

/** A phone number in the person's words (9 to 15 digits, with the usual spaces, dashes and a leading +), or null. */
export function phoneIn(text: string): string | null {
  for (const m of text.matchAll(/\+?\d[\d\s-]{7,18}\d/g)) {
    const digits = m[0].replace(/[^\d]/g, "").length;
    if (digits >= 9 && digits <= 15) return m[0].replace(/[\s-]/g, "");
  }
  return null;
}

/** Another person's number is not the model's business: it sees "[phone]" instead. */
const hidePhones = (t: string) => t.replace(/\+?\d[\d\s-]{7,18}\d/g, (m) => (m.replace(/[^\d]/g, "").length >= 9 ? "[phone]" : m));

const sameAmount = (a: number, list: number[]) => list.some((b) => Math.abs(a - b) < 1e-9 * Math.max(1, b));

export function extractJson(raw: string): any | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Turn the model's JSON into a request we handle, or undefined if it is unusable. Pure, so it can be tested. */
export function toRequest(raw: any, text: string, ctx: IntentContext): Understood {
  if (!raw || typeof raw !== "object" || !INTENTS.includes(raw.intent)) return undefined;
  const intent = raw.intent as IntentName;
  const typed = typedAmounts([text, ...ctx.turns.filter((t) => t.role === "user").slice(-3).map((t) => t.text)]);
  const stock = cap(raw.stock, 40);
  const stocks: string[] = Array.isArray(raw.stocks) ? raw.stocks.map((s: unknown) => cap(s, 40)).filter(Boolean).slice(0, 3) : [];
  let amount = num(raw.amount);
  if (amount !== undefined && !(amount > 0 && sameAmount(amount, typed))) amount = undefined;
  const currency = typeof raw.currency === "string" && CURRENCIES.has(raw.currency) ? (raw.currency as NamedCurrency) : undefined;
  const cur = currency ? { currency } : {};
  let fraction = num(raw.fraction);
  if (fraction !== undefined && !(fraction > 0 && fraction <= 1)) fraction = undefined;
  const freq = ["daily", "weekly", "monthly"].includes(raw.frequency) ? raw.frequency : undefined;
  const thresholdPct = num(raw.thresholdPct);

  switch (intent) {
    case "none":
      return null;
    case "buy":
      if (stock && amount !== undefined) return { intent: "buy", query: stock, amount, ...cur };
      return { intent: "buy_hint", ...(stock ? { query: stock } : {}) };
    case "recurring_buy": {
      if (!stock || amount === undefined || !freq) return { intent: "buy_hint", ...(stock ? { query: stock } : {}) };
      const schedule: Schedule = { frequency: freq };
      const wd = num(raw.weekday);
      if (freq === "weekly" && wd !== undefined && wd >= 0 && wd <= 6) schedule.weekday = Math.floor(wd);
      const dom = num(raw.dayOfMonth);
      if (freq === "monthly" && dom !== undefined && dom >= 1 && dom <= 28) schedule.dayOfMonth = Math.floor(dom);
      return { intent: "recurring_buy", query: stock, amount, ...cur, schedule };
    }
    case "sell":
      if (!stock) return { intent: "sell_hint" };
      return { intent: "sell", query: stock, ...(amount !== undefined ? { amount, ...cur } : {}), ...(fraction !== undefined ? { fraction } : {}) };
    case "buy_hint":
    case "sell_hint":
      return { intent: intent, ...(stock ? { query: stock } : {}) };
    case "wallet":
      return { intent: "wallet" };
    case "fund":
    case "deposit":
      return { intent, ...(amount !== undefined ? { amount } : {}), ...cur };
    case "holdings": case "list": case "watchlist": case "stocks_help":
      return { intent };
    case "quote":
      return stock ? { intent: "quote", query: stock } : { intent: "research", question: text, queries: [] };
    case "research":
      return { intent: "research", question: text, queries: stocks.length ? stocks : stock ? [stock] : [] };
    case "plan":
      return { intent: "plan", question: text, ...(amount !== undefined ? { budget: amount, ...cur } : {}), ...(freq ? { frequency: freq } : {}) };
    case "watch":
      return stock ? { intent: "watch", query: stock, ...(thresholdPct !== undefined && thresholdPct > 0 ? { thresholdPct } : {}) } : { intent: "research", question: text, queries: [] };
    case "unwatch":
      return { intent: "unwatch", ...(stock ? { query: stock } : {}), ...(raw.all === true ? { all: true } : {}) };
    case "brief":
      return { intent: "brief", on: raw.on !== false };
    case "gift": {
      // The number comes from the person's own words, never from the model, and it is checked.
      const to = phoneIn(text);
      let shares = num(raw.shares);
      if (shares !== undefined && !(shares > 0 && sameAmount(shares, typed))) shares = undefined;
      if (!stock) return { intent: "say", text: "Which stock do you want to gift, and to whom? For example: gift half my Tesla to 08012345678." };
      if (!to) return { intent: "say", text: `Who should get the ${stock}? Send the gift with their phone number, for example: gift half my ${stock} to 08012345678.` };
      return {
        intent: "gift", query: stock, to,
        ...(amount !== undefined && shares === undefined ? { amount, ...cur } : {}), ...(fraction !== undefined ? { fraction } : {}),
        ...(shares !== undefined ? { shares } : {}),
        ...(raw.anonymous === true ? { anonymous: true } : {}),
      };
    }
    case "say": {
      const reply = cap(raw.say, 300);
      if (!reply || /https?:|www\./i.test(reply)) return { intent: "research", question: text, queries: [] };
      return { intent: "say", text: reply };
    }
  }
}

/** The user message the model sees: the conversation, what we know, and the new message. */
export function intentUserMessage(text: string, ctx: IntentContext): string {
  const lines: string[] = [];
  if (ctx.turns.length) {
    lines.push("Recent conversation:");
    for (const t of ctx.turns.slice(-6)) lines.push(`${t.role === "user" ? "Person" : "App"}: ${hidePhones(t.text.replace(/\s+/g, " ").slice(0, 300))}`);
    lines.push("");
  }
  lines.push(`Their wallet currency: ${ctx.currency}`);
  if (ctx.lastTicker) lines.push(`Stock just discussed: ${ctx.lastTicker}`);
  if (ctx.held.length) lines.push(`Stocks they hold: ${ctx.held.slice(0, 10).join(", ")}`);
  lines.push("", `New message: ${hidePhones(text.replace(/\s+/g, " ").slice(0, 500))}`);
  return lines.join("\n");
}

export function createIntentEngine(llm: LlmClient | null): IntentEngine | null {
  if (!llm) return null;
  return async (text, ctx) => {
    const stop = metrics.intentSeconds;
    return stop.time({}, async () => {
      try {
        const reply = await llm.complete(
          [{ role: "system", content: INTENT_PROMPT }, { role: "user", content: intentUserMessage(text, ctx) }],
          // A reasoning model spends tokens thinking before the answer, and they count against the limit: 300 ran out before any JSON.
          // So leave room for the thinking as well as the short JSON answer.
          { maxTokens: 2000 }
        );
        const understood = toRequest(extractJson(reply), text, ctx);
        // Only the intent's NAME is recorded, never the words: what people ask about their money stays theirs.
        const result = understood === undefined ? "undecided" : understood === null ? "not_stocks" : "understood";
        metrics.intent.inc({ result, ...(understood ? { intent: understood.intent } : {}) });
        logger.debug("Intent read", { result, intent: understood?.intent });
        return understood;
      } catch (error: any) {
        metrics.intent.inc({ result: "error" });
        logger.warn("Intent model failed; using the pattern parser", { error: error?.message });
        return undefined;
      }
    });
  };
}
