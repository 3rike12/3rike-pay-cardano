import { parseAmountFromText } from "@/utils/helpers";

// ============================================
// Natural language for stocks
//
// Turns "buy 5k of tesla", "put 2000 into apple every friday", "sell half my
// nvda", "how is msft doing", "my stocks", "stop my apple buys" into a
// structured request. It is deterministic on purpose, like the transfer and
// invoice parsers: the same message always gives the same answer, it runs
// offline, and it can be tested exhaustively.
//
// It ONLY understands. It never resolves a stock, never moves money, and never
// decides that a request is safe to carry out. The caller looks the stock up in
// the catalogue, then shows the person exactly what will happen and waits for
// "yes" before anything is debited. A misread therefore costs a re-ask, never
// money.
//
// It returns null for anything that is not clearly about stocks, so other
// handlers (invoices, transfers, top-ups) are never hijacked.
// ============================================

export type Frequency = "daily" | "weekly" | "monthly";

export interface Schedule {
  frequency: Frequency;
  /** 0 = Sunday .. 6 = Saturday, for weekly schedules that name a day. */
  weekday?: number;
  /** 1..28 for monthly schedules that name a day. */
  dayOfMonth?: number;
}

/** A currency the person named. Absent means "my balance currency". */
export type NamedCurrency = "USD" | "NGN" | "KES" | "TZS";

export type StockRequest =
  | { intent: "buy"; query: string; amount: number; currency?: NamedCurrency }
  | { intent: "recurring_buy"; query: string; amount: number; currency?: NamedCurrency; schedule: Schedule }
  | { intent: "sell"; query: string; amount?: number; currency?: NamedCurrency; fraction?: number }
  | { intent: "holdings" }
  /** The friend tapped "My gift" on the gift message: welcome them and show what they hold. */
  | { intent: "gift_welcome" }
  /** "gift half my Tesla to 08012345678": give shares to another person on 3riKE. */
  | { intent: "gift"; query: string; to: string; amount?: number; currency?: NamedCurrency; fraction?: number; /** "2 shares": a number of shares, not money. */ shares?: number; anonymous?: boolean }
  /** A question that needs the research assistant. `queries` are the stocks named, in the person's words. */
  | { intent: "research"; question: string; queries: string[] }
  /** "I have 5000 a week, what should I buy?": a budget and no particular stock. */
  | { intent: "plan"; question: string; budget?: number; currency?: NamedCurrency; frequency?: Frequency }
  /** "keep me 40% nvidia, 35% microsoft, 25% apple": the mix the person wants to hold. */
  /** "rebalance my portfolio": check the mix against the target and propose trades. */
  /** "invest 10% of my sales in nvidia": put a share of every paid invoice into stocks. */
  /** "how do stocks work": explain what they can say. */
  | { intent: "stocks_help" }
  /** They want to buy or sell but did not say how much (or what): a nudge, never an order. */
  | { intent: "buy_hint"; query?: string }
  | { intent: "sell_hint"; query?: string }
  | { intent: "quote"; query: string }
  /** "watch tesla", "follow nvidia 3%": tell me when it moves. */
  | { intent: "watch"; query: string; thresholdPct?: number }
  | { intent: "unwatch"; query?: string; all?: boolean }
  | { intent: "watchlist" }
  /** "send me a morning brief" / "stop my morning brief". */
  | { intent: "brief"; on: boolean }
  | { intent: "list" }
  /** "how much is in my stocks wallet": the balance, and how to add to it. */
  | { intent: "wallet" }
  /** "move 5000 to my stocks wallet": convert from the business balance into the (USD) stocks wallet. */
  | { intent: "fund"; amount?: number; currency?: NamedCurrency }
  /** "add $20 to my stocks wallet": pay dollars in directly (a top-up that lands in the stocks wallet). */
  | { intent: "deposit"; amount?: number; currency?: NamedCurrency }
  /** A short question back to the person, written by the intent engine, when it cannot go on without an answer. */
  | { intent: "say"; text: string };

const WEEKDAYS: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

/** Words that carry no meaning for finding the stock. */
export const FILLER = new Set([
  "of", "in", "into", "on", "to", "for", "with", "from", "at", "the", "a", "an", "some", "my", "me", "i", "please", "pls",
  "stock", "stocks", "share", "shares", "worth", "now", "today", "balance", "using", "use", "it", "and", "then", "just",
  "can", "you", "could", "would", "want", "wanna", "need", "like", "lets", "let's", "us", "tokenized", "token",
  "current", "currently", "latest", "price", "prices", "quote", "about", "how",
  // Question scaffolding ("how much will X get me"): never a stock's name.
  "will", "much", "many",
  // Money slang ("purse", "pocket"): what they hold, never a stock's name.
  "purse", "pocket",
  // Chat and Pidgin: they are never part of a stock's name.
  "abeg", "wan", "wetin", "dey", "oya", "plz", "biko", "wey", "na", "sef", "chart", "charts", "graph", "be", "o",
  "make", "fit", "help", "comot", "una", "dem",
  // Reactions and pointers: never part of a stock's name.
  "hm", "hmm", "hmmm", "hmmmm", "ok", "okay", "lol", "wow", "omg", "eh", "ehh", "oh", "ah", "damn", "huh", "wtf", "haha", "this", "that", "these", "those",
]);

const NUMBER_WORDS = new Set([
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
  "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "sixty",
  "seventy", "eighty", "ninety", "hundred", "thousand", "million",
]);

/**
 * A digit glued to letters ("0.5usd", "40tsla"): split it so the words and
 * amounts read normally. Single trailing letters are left alone ("2x" stays
 * "2x", so multipliers are never read as amounts), as are ordinals ("1st",
 * "2nd") that schedules read.
 */
export function unglueGlued(text: string): string {
  return text.replace(/(\d)(?!(?:st|nd|rd|th)\b)([a-zA-Z]{2,})/g, "$1 $2");
}

/** Pull a currency out of the text and remove the words that named it. */
export function takeCurrency(text: string): { text: string; currency?: NamedCurrency } {
  let currency: NamedCurrency | undefined;
  const rules: Array<[RegExp, NamedCurrency]> = [
    [/\$|\busd\b|\bdollars?\b|\bbucks?\b/gi, "USD"],
    [/₦|\bngn\b|\bnaira\b/gi, "NGN"],
    [/\bkes\b|\bksh\b|\bkshs\b|\bshillings? kenyan\b|\bkenyan shillings?\b/gi, "KES"],
    [/\btzs\b|\btsh\b|\btshs\b|\btanzanian shillings?\b/gi, "TZS"],
  ];
  let out = unglueGlued(text);
  for (const [re, code] of rules) {
    if (re.test(out)) {
      currency = currency ?? code;
      out = out.replace(re, " ");
    }
    re.lastIndex = 0;
  }
  return { text: out, currency };
}

function takeSchedule(text: string): { text: string; schedule?: Schedule } {
  let out = text;
  let schedule: Schedule | undefined;

  // "every friday", "each monday", "fridays"
  const day = out.match(/\b(?:every|each|on)\s+(sun|mon|tue|tues|wed|wednes|thu|thur|thurs|fri|sat|satur)(?:day)?s?\b/i)
    ?? out.match(/\b(sun|mon|tues?|wednes|wed|thu(?:rs?)?|fri|satur|sat)days?\b(?=.*\bevery\b|$)/i);
  if (day && /\b(every|each)\b/i.test(out)) {
    const key = day[1].toLowerCase().slice(0, 3);
    if (key in WEEKDAYS) {
      schedule = { frequency: "weekly", weekday: WEEKDAYS[key] };
      out = out.replace(day[0], " ");
    }
  }

  if (!schedule && /\b(every ?day|everyday|daily|each day)\b/i.test(out)) {
    schedule = { frequency: "daily" };
    out = out.replace(/\b(every ?day|everyday|daily|each day)\b/gi, " ");
  }

  if (!schedule && /\b(every ?week|weekly|each week)\b/i.test(out)) {
    schedule = { frequency: "weekly" };
    out = out.replace(/\b(every ?week|weekly|each week)\b/gi, " ");
  }

  if (!schedule && /\b(every ?month|monthly|each month)\b/i.test(out)) {
    schedule = { frequency: "monthly" };
    out = out.replace(/\b(every ?month|monthly|each month)\b/gi, " ");
    const dom = out.match(/\bon (?:the )?(\d{1,2})(?:st|nd|rd|th)?\b/i);
    if (dom) {
      const n = Number(dom[1]);
      // 29 to 31 do not exist every month; refuse rather than silently skip months.
      if (n >= 1 && n <= 28) schedule.dayOfMonth = n;
      out = out.replace(dom[0], " ");
    }
  }
  return { text: out, schedule };
}

/** First money amount in the text, and the text with it removed. Handles 5000, 5,000, 5k, 1.5k, "five thousand" and glued "40tsla". */
export function takeAmount(text: string): { text: string; amount?: number } {
  const numeric = unglueGlued(text).match(/\d[\d,]*(?:\.\d+)?\s?(?:k|kay|m|mil|milla)?\b/i);
  if (numeric) {
    // Trimmed: the match may end in the space unglueing inserted, which the original text lacks.
    const found = numeric[0].trim();
    const amount = parseAmountFromText(found);
    if (amount !== null && amount > 0) return { text: text.replace(found, " "), amount };
  }
  const words = text.split(/\s+/).filter((w) => NUMBER_WORDS.has(w.replace(/[^a-z]/gi, "").toLowerCase()));
  if (words.length) {
    const amount = parseAmountFromText(words.join(" "));
    if (amount !== null && amount > 0) {
      const rest = text.split(/\s+/).filter((w) => !NUMBER_WORDS.has(w.replace(/[^a-z]/gi, "").toLowerCase())).join(" ");
      return { text: rest, amount };
    }
  }
  return { text };
}

export function cleanQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.\s]/g, " ")
    .replace(/\bh+m+\b/g, " ") // "hmm", however stretched
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w) && !NUMBER_WORDS.has(w))
    .join(" ")
    .trim();
}

/** Words that make a question a research question, and the words around a stock name that are not part of it. */
const RESEARCH_RE = /\b(why (is|are|did|does|has|have|was|were)|explain|should i (buy|sell|hold|keep|get)|worth (buying|it|holding)|good (buy|investment|stock|time)|bad (buy|investment|stock)|how risky|risks?\b|risky|compare|versus|analy[sz]e|analysis|what do you think|is it (a )?(good|bad|safe)|is .{1,30} (a )?(good|bad|safe|worth))|\bvs\.?\b|\bwhich (one )?(is|are|looks) (better|best|stronger|safer)\b/i;
const PLAN_RE = /\b(what|which|where)\b.{0,25}\bshould i (buy|invest|put|start|get)\b|\b(build|make|create|suggest|recommend|plan|draw up)\b.{0,25}\b(portfolio|plan)\b|\bi have (?:[$₦]|usd|ngn|kes|tzs)?\s?\d[\d,.]*\s?(k|m)?\b.{0,20}\b(a|per|each|every) (day|week|month)\b.{0,40}\b(buy|invest|put|stocks?)|\bwhat can i (buy|invest in) with\b|\b(suggest\w*|recommend\w*)\b.{0,60}\b(stocks?|shares?|invest\w*)\b|\b(stocks?|shares?|invest\w*)\b.{0,80}\b(suggest\w*|recommend\w*)\b|\bhelp me (pick|choose)\b.{0,30}\b(stocks?|shares?)\b/i;
export const RESEARCH_FILLER = new Set([
  "why", "is", "are", "did", "does", "has", "have", "was", "were", "up", "down", "going", "good", "bad", "worth", "buying", "holding", "hold", "keep", "buy", "sell",
  "get", "risk", "risks", "risky", "safe", "how", "compare", "versus", "vs", "explain", "analyze", "analyse", "analysis", "think", "about", "price", "prices", "time",
  "investment", "should", "what", "which", "one", "do", "you", "or", "than", "better", "best", "stronger", "move", "moved", "moving", "happening", "dropped", "fallen", "rising", "falling", "go", "went", "goes", "gone", "doing", "today", "lately", "so", "much", "wrong",
  // Money slang and asking-for-advice words: never part of a stock's name.
  "purse", "pocket", "wallet", "suggest", "suggests", "suggested", "suggesting", "suggestion", "suggestions",
  "recommend", "recommends", "recommended", "recommending", "recommendation", "recommendations",
]);

export function researchQueries(raw: string): string[] {
  // Numbers, emails and links a person pasted in are never part of a stock's name.
  const lower = raw
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, " ")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b\d{4,}\b/g, " ");
  const parts = lower.split(/\b(?:vs\.?|versus|and|or|with|compared to|against)\b|,/);
  const out: string[] = [];
  for (const part of parts) {
    const q = cleanQuery(part).split(" ").filter((w) => w && !RESEARCH_FILLER.has(w)).join(" ").trim();
    if (q && !out.includes(q)) out.push(q);
  }
  return out.slice(0, 3);
}

/** Words for other parts of the app. "buy airtime for 500" is not a stock called airtime. */
const NOT_A_STOCK = new Set([
  "airtime", "data", "bundle", "bundles", "electricity", "cable", "tv", "bill", "bills", "invoice", "invoices", "product", "products",
  "customer", "customers", "wallet", "purse", "pocket", "bank", "account", "cashout", "withdraw", "withdrawal", "money", "funds", "usdc", "usdt", "crypto", "eth", "btc", "bitcoin",
]);
const notAStock = (query: string) => query.split(" ").every((w) => NOT_A_STOCK.has(w));

const BUY = /\b(buy|buying|purchase|invest|investing|put)\b|\bget me\b|\bpick up\b|\bstack up on\b|\btop up my\b/i;
const SELL = /\b(sell|selling|dump|exit)\b|\bcash ?out\b|\boffload\b/i;

/**
 * Read a message as a stock request. Null when it is not clearly about stocks.
 * The stock named is returned as the person's own words (`query`), for the
 * caller to resolve.
 */
/** The label of the gift message's button, as it comes back when tapped (or typed). */
export function parseGiftWelcome(input: string): Extract<StockRequest, { intent: "gift_welcome" }> | null {
  return /^\s*(?:my gifts?|claim (?:my )?gifts?)\s*[.!]?\s*$/i.test(input || "") ? { intent: "gift_welcome" } : null;
}

// Many ways to ask what they hold: "what am I holding", "do I own any tesla", "how many shares do I have",
// "what did I buy", "show everything I own". Never a buy or a sell, and never "what should I buy".
const HOLDINGS_RE = new RegExp(
  [
    String.raw`\b(?:what|which)\b.{0,25}\b(?:am i|do i|have i|i am|i'?m|i)\b.{0,12}\b(?:hold(?:ing)?|own(?:ing)?|have|got|bought|purchased|invested)\b`,
    String.raw`\bwhat\b.{0,12}\b(?:did|have) i\b.{0,12}\b(?:buy|bought|purchase[d]?)\b`,
    String.raw`\bhow (?:many|much)\b.{0,25}\b(?:shares?|stocks?)\b.{0,25}\b(?:do i|have i|am i|i)\b.{0,10}\b(?:have|own|hold|holding|got)\b`,
    String.raw`\bhow much\b.{0,12}\b(?:do i|have i)\b.{0,8}\b(?:have|own|hold)\b.{0,12}\b(?:in|of)\b`,
    String.raw`\b(?:do i|am i)\b.{0,12}\b(?:own|hold|holding|have)\b.{0,20}\b(?:any|a |some|stocks?|shares?|anything)\b`,
    String.raw`\b(?:stocks?|shares?|holdings?|portfolio|investments?)\b.{0,10}\b(?:i own|i hold|i have|i'?m holding|i currently (?:own|hold|have))\b`,
    String.raw`\b(?:show|list|see|view|check|tell)\b.{0,15}\b(?:me )?(?:everything|all|what)\b.{0,12}\b(?:i own|i hold|i have|i'?m holding)\b`,
  ].join("|"),
  "i"
);

const GIFT_RE = /^(?:(?:please|pls|abeg|oya|can you|i want to|i wanna|let me)\s+)*(gift|give|send|transfer)\s+(.+?)\s+(?:to|for)\s+(\+?\d[\d\s-]{6,18}\d)\s*[.!]?$/i;

/** "gift half my Tesla to 08012345678", "give 2 shares of Apple to +2348012345678". Null when it is not a gift of a stock. */
export function parseGiftRequest(input: string): Extract<StockRequest, { intent: "gift" }> | null {
  let text = (input || "").trim();
  if (!text || text.startsWith("/")) return null;
  // "...to 0801... anonymously": the sender stays hidden.
  const ANON_RE = /[\s,]+(?:and\s+)?(?:anonymous(?:ly)?|secretly|incognito|without (?:my )?name|don'?t (?:tell|say|show) (?:them )?(?:it'?s |who )?(?:me|it'?s from me|who))\s*[.!]?$|^(?:anonymous(?:ly)?|secretly)\s+/i;
  const anonymous = ANON_RE.test(text);
  if (anonymous) text = text.replace(ANON_RE, "").trim();
  const m = text.match(GIFT_RE);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  const thing = m[2];
  // "send" and "transfer" also mean money and invoices, so they only count when it is plainly about shares.
  if ((verb === "send" || verb === "transfer") && !/\b(shares?|stocks?|of)\b/i.test(thing)) return null;
  const { text: noCurrency0, currency } = takeCurrency(thing);
  // "2 shares of tesla": a number of shares. Anything else with a number ("$5 of tesla", "0.01 rkt") is money's worth.
  // "0.01 rkt": a number straight before the stock's name, with no money word, is an amount of that stock.
  const bare = !currency && !/\b(worth|of)\b/i.test(noCurrency0) ? noCurrency0.match(/^\s*(\d+(?:\.\d+)?)\s*(?=[a-z])(?!(?:k|m|kay|mil|milla)\b)/i) : null;
  const sharesMatch = noCurrency0.match(/(\d+(?:\.\d+)?)\s*shares?\b/i) ?? bare;
  const shares = sharesMatch ? Number(sharesMatch[1]) : undefined;
  const noCurrency = sharesMatch ? noCurrency0.replace(sharesMatch[0], " ") : noCurrency0;
  const fraction = shares !== undefined ? undefined : /\b(all|everything|entire|whole)\b/i.test(noCurrency) ? 1 : /\bhalf\b/i.test(noCurrency) ? 0.5 : /\bquarter\b/i.test(noCurrency) ? 0.25 : undefined;
  const { text: rest, amount } = fraction !== undefined || shares !== undefined ? { text: noCurrency, amount: undefined } : takeAmount(noCurrency);
  const query = cleanQuery(rest.replace(/\b(all|everything|entire|whole|half|quarter|my|of|worth|some|a|the|shares?|stocks?|in)\b/gi, " "));
  if (!query || notAStock(query)) return null;
  return {
    intent: "gift",
    query,
    to: m[3].replace(/[\s-]/g, ""),
    ...(amount !== undefined ? { amount, ...(currency ? { currency } : {}) } : {}),
    ...(fraction !== undefined ? { fraction } : {}),
    ...(shares !== undefined && shares > 0 ? { shares } : {}),
    ...(anonymous ? { anonymous: true } : {}),
  };
}

export function parseStockRequest(input: string): StockRequest | null {
  const text = (input || "").trim();
  if (!text || text.startsWith("/")) return null;
  const lower = text.toLowerCase();

  // The morning brief, on or off.
  if (/\b(morning|daily) (brief|briefing|briefs|updates?|summary|summaries|digest|news|report|message)\b/.test(lower) && lower.length < 60) {
    return { intent: "brief", on: !/\b(stop|off|cancel|no more|disable|unsubscribe|don'?t)\b/.test(lower) };
  }

  // Following a stock for price alerts. Only a message that STARTS with the verb, so ordinary sentences are never claimed.
  if (/^(my )?(watch ?list|watching|following)\??$/.test(lower) || /^(what|which stocks?) (am i|are we) (watching|following|tracking)\??$/.test(lower)) return { intent: "watchlist" };
  const unwatch = lower.match(/^(?:unwatch|unfollow|stop (?:watching|following|tracking))\b\s*(.*)$/);
  if (unwatch) {
    const q = cleanQuery(unwatch[1].replace(/\b(all|everything)\b/g, " "));
    return { intent: "unwatch", ...(q ? { query: q } : {}), ...(/\b(all|everything)\b/.test(unwatch[1]) ? { all: true } : {}) };
  }
  const watch = lower.match(/^(?:watch|follow|track)\b\s*(.*)$/);
  if (watch) {
    const pct = watch[1].match(/(\d+(?:\.\d+)?)\s*(?:%|percent)/);
    const q = cleanQuery(watch[1].replace(/(\d+(?:\.\d+)?)\s*(?:%|percent)/g, " ").replace(/\b(when|if|it|moves?|moving|by|over|than|more|price|alerts?|for|me)\b/g, " "));
    if (q && !notAStock(q)) return { intent: "watch", query: q, ...(pct ? { thresholdPct: Number(pct[1]) } : {}) };
  }

  // "tell me when tesla drops", "alert me if nvidia moves 3%": an alert, not a question.
  const alertMe = lower.match(/^(?:(?:please|pls|abeg|oya|help me|can you|make you|you fit) )*(?:tell|alert|notify|warn|ping|message|let)\s+me\b.*?\b(?:when|if)\b\s+(.*)$/);
  if (alertMe) {
    const pct = alertMe[1].match(/(\d+(?:\.\d+)?)\s*(?:%|percent)/);
    const q = cleanQuery(alertMe[1].replace(/(\d+(?:\.\d+)?)\s*(?:%|percent)/g, " ").replace(/\b(drops?|falls?|rises?|jumps?|moves?|moving|changes?|goes|go|up|down|dips?|crash(?:es)?|by|over|than|more|price|know|its|it|is|gets?)\b/g, " "));
    if (q && !notAStock(q)) return { intent: "watch", query: q, ...(pct ? { thresholdPct: Number(pct[1]) } : {}) };
  }

  // A budget and a question about what to buy: a plan, not an order.
  if (!PLAN_RE.test(lower)) {
    // The stocks wallet: its balance, moving money into it from the business balance, or paying dollars in.
    const wallet = parseWalletRequest(text, lower);
    if (wallet) return wallet;
  }
  if (PLAN_RE.test(lower)) {
    const { text: noCurrency, currency } = takeCurrency(text);
    const { amount } = takeAmount(noCurrency);
    const frequency: Frequency | undefined = /\b(a|per|each|every) day\b|\bdaily\b/.test(lower) ? "daily" : /\b(a|per|each|every) week\b|\bweekly\b/.test(lower) ? "weekly" : /\b(a|per|each|every) month\b|\bmonthly\b/.test(lower) ? "monthly" : undefined;
    return { intent: "plan", question: text, ...(amount !== undefined ? { budget: amount } : {}), ...(currency ? { currency } : {}), ...(frequency ? { frequency } : {}) };
  }

  // A question that needs thinking about, not looking up.
  if (RESEARCH_RE.test(lower)) return { intent: "research", question: text, queries: researchQueries(lower) };

  // "what did I buy", "what have I bought": about the past, so the word "buy" must not make it an order.
  if (/\bwhat\b.{0,12}\b(?:did|have) i\b.{0,12}\b(?:buy|bought|purchase[d]?)\b/.test(lower) && !SELL.test(lower)) return { intent: "holdings" };

  // What do I own.
  if (!SELL.test(lower) && !BUY.test(lower) && ((HOLDINGS_RE.test(lower) && !/\b(wallet|balance|purse|bank|account)\b/.test(lower)) || /\b(my (stocks?|gifts?|portfolio|holdings|shares|investments?)|portfolio|holdings|what (do i|stocks do i) (own|have|hold)|wetin i (get|own|hold)|how (is|are|my) (my )?(money|stocks?|portfolio|investments?|shares)( is| are| dey| doing)*|how much (have i|did i|i have) (made|make|gained|lost|earned)|am i (in )?(profit|loss|up|down)|(what\W?s |show )?my (profit|gains?|returns?|p ?(&|and) ?l|pnl))\b/.test(lower))) {
    return { intent: "holdings" };
  }

  // "how tesla dey": a price.
  const dey = lower.match(/^(?:abeg )?how\s+(.+?)\s+dey\b/);
  if (dey) {
    const q = cleanQuery(dey[1]);
    if (q && !notAStock(q)) return { intent: "quote", query: q };
  }

  const { text: noCurrency, currency } = takeCurrency(text);
  const { text: noSchedule, schedule } = takeSchedule(noCurrency);

  // Selling.
  if (SELL.test(lower) && !BUY.test(lower)) {
    const fraction = /\b(all|everything|entire|whole)\b/i.test(noSchedule)
      ? 1
      : /\bhalf\b/i.test(noSchedule)
        ? 0.5
        : /\b(quarter|a quarter)\b/i.test(noSchedule)
          ? 0.25
          : undefined;
    const { text: rest, amount } = fraction ? { text: noSchedule, amount: undefined } : takeAmount(noSchedule);
    const query = cleanQuery(rest.replace(/\b(sell|selling|dump|exit|offload|cash|cashout|out|all|everything|entire|whole|half|quarter)\b/gi, " "));
    // "sell everything" with no stock named: ask which one, never guess. Only for words that clearly mean selling.
    if (!query && /\b(sell|offload)\b/i.test(lower) && lower.length < 40) return { intent: "sell_hint" };
    if (!query || notAStock(query)) return null;
    if (fraction === undefined && amount === undefined) return { intent: "sell", query }; // asks how much
    return { intent: "sell", query, ...(amount !== undefined ? { amount, ...(currency ? { currency } : {}) } : {}), ...(fraction !== undefined ? { fraction } : {}) };
  }

  // "how much will 5000 get me in tesla": a conversion question (how many
  // shares would that buy), never an order — even though "get me" is a buy
  // phrase. With no stock named the handler answers from recent context.
  const getMe = lower.match(/\b(?:how\s+(?:much|many)|what)\b(.+?)\bget\s+me\b(.*)$/);
  if (getMe) {
    const { text: noCurr } = takeCurrency(`${getMe[1]} ${getMe[2]}`);
    const { text: rest, amount } = takeAmount(noCurr);
    const query = cleanQuery(rest);
    if (amount !== undefined && amount > 0 && (!query || !notAStock(query))) {
      return { intent: "research", question: text, queries: query ? [query] : [] };
    }
  }

  // Buying, once or on a schedule.
  if (BUY.test(lower)) {
    const { text: rest, amount } = takeAmount(noSchedule);
    const query = cleanQuery(rest.replace(BUY, " ").replace(/\b(buy|buying|purchase|invest|investing|put|get me|pick up|stack up on|top up my)\b/gi, " "));
    // With no stock or no amount there is nothing safe to propose. Fall through
    // rather than give up: "what stocks can i buy" contains "buy" but is a list request.
    if (query && !notAStock(query) && amount !== undefined) {
      if (schedule) return { intent: "recurring_buy", query, amount, ...(currency ? { currency } : {}), schedule };
      return { intent: "buy", query, amount, ...(currency ? { currency } : {}) };
    }
  }

  // A standing order phrased without a buy verb: "2000 of apple every friday".
  if (schedule) {
    const { text: rest, amount } = takeAmount(noSchedule);
    const query = cleanQuery(rest);
    if (amount !== undefined && query && !notAStock(query)) return { intent: "recurring_buy", query, amount, ...(currency ? { currency } : {}), schedule };
    return null;
  }

  // "How is Rocket looking / doing?" wants the full picture (price, what analysts think, news), not just a price.
  const looking = lower.match(/\bhow(?:'s| is| are| has| have)\s+(.+?)\s+(?:looking|doing|performing|holding up|trading|going|been doing)\b/);
  if (looking) {
    const query = cleanQuery(looking[1].replace(/\b(the|my|stock|stocks|shares?|share price|price)\b/g, " "));
    if (query && !notAStock(query)) return { intent: "research", question: text, queries: [query] };
  }

  // Asking about a stock.
  const ask = lower.match(/\b(?:price (?:of|for)|how(?:'s| is| are| has| have)|what(?:'s| is) (?:the )?(?:price (?:of|for)|happening with|going on with)|tell me about|news (?:on|about)|update (?:on|about)|analy[sz]e|analysis (?:of|on)|thoughts on|is .+ (?:up|down))\b(.*)$/);
  if (ask) {
    const query = cleanQuery(ask[1].replace(/\b(doing|going|performing|trading|today|lately|this week|looking|up|down)\b/g, " "));
    if (query && !notAStock(query)) return { intent: "quote", query };
  }

  // The bare list.
  if (/\b(what )?(stocks|shares) (can i|do you|are|is)\b|\b(list|show|see) (the |all |available )?(stocks|shares)\b|^stocks$|\bavailable stocks\b/.test(lower)) {
    return { intent: "list" };
  }
  return null;
}

const WALLET_NAME = /\b(?:stocks?|invest(?:ing|ments?)?)\s+(?:wallet|balance|account|money|funds?)\b/;
const MOVE_VERB = /\b(move|moving|transfer|send|convert|shift|swap)\b/;
const ADD_VERB = /\b(add|adding|fund|funding|top ?up|topup|deposit|depositing|load|put|pay)\b/;

/** Messages about the stocks wallet. Only fires when the wallet (or "to stocks") is named, so other money talk is left alone. */
function parseWalletRequest(text: string, lower: string): StockRequest | null {
  if (lower.length > 120) return null;
  const toStocks = /\b(?:to|into|in)\s+(?:my\s+)?(?:stocks?|invest(?:ing|ments?)?)(?:\s+(?:wallet|balance|account))?\s*[.!?]*$/.test(lower);
  const named = WALLET_NAME.test(lower);
  if (!named && !(toStocks && (MOVE_VERB.test(lower) || /\b(add|adding|fund|funding|top ?up|topup|deposit|depositing|load)\b/.test(lower)))) return null;
  // A buy/sell of a named company ("buy 5000 of tesla with my stock balance") is an order, not a wallet message.
  if (/\b(buy|sell|invest in|purchase)\b/.test(lower) && !MOVE_VERB.test(lower) && !ADD_VERB.test(lower)) return null;
  const { text: noCurrency, currency } = takeCurrency(text);
  const { amount } = takeAmount(noCurrency.replace(WALLET_NAME, " "));
  const extra = { ...(amount !== undefined ? { amount } : {}), ...(currency ? { currency } : {}) };
  const fromBalance = /\bfrom (?:my )?(?:wallet|balance|business|naira|ngn|kes|tzs|rwf|invoices?)\b/.test(lower);
  if (MOVE_VERB.test(lower) || fromBalance) return { intent: "fund", ...extra };
  if (ADD_VERB.test(lower)) return { intent: "deposit", ...extra };
  return { intent: "wallet" };
}

const BARE_AMOUNT_FILLER = new Set(["ok", "okay", "ok.", "so", "then", "well", "just", "fine", "fuck", "fucking", "it", "lemme", "let", "me", "i", "ill", "i'll", "do", "try", "use", "go", "with", "about", "how", "what", "for", "make", "its", "it's", "say", "like", "maybe", "only", "of", "the", "a", "an", "please", "pls", "then.", "is", "ill", "i'd", "id", "can", "could", "we", "my", "to", "put", "in", "on", "that", "this", "one"]);

/**
 * A message that is only an amount with a currency ("ok lemme do 1 USD then"):
 * an answer to "how much?". The caller applies it to the stock just discussed.
 * Needs a named currency, so a stray number never becomes an order.
 */
export function parseBareAmount(input: string): { amount: number; currency: NamedCurrency } | null {
  const lower = input.toLowerCase().trim();
  if (lower.length > 60) return null;
  const { text: noCurr, currency } = takeCurrency(lower);
  if (!currency) return null;
  const { text: rest, amount } = takeAmount(noCurr.replace(/\bone\b/g, "1"));
  if (amount === undefined || amount <= 0) return null;
  const left = rest.replace(/[^a-z' ]/g, " ").split(/\s+/).filter(Boolean);
  return left.every((w) => BARE_AMOUNT_FILLER.has(w)) ? { amount, currency } : null;
}
