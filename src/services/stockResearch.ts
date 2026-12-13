import type { Plan } from "@/services/planBuilder";
import { publisherName, type SourceItem } from "@/services/researchSources";

// ============================================
// Shared safety checks and rendering for the stock agent
//
// The live agent path (services/agent/stockAgent.ts, chosen in bot/index.ts)
// asks the model with tools and verifies the answer with the checks below.
// What used to be a separate fixed-prompt engine (answerResearch) was removed:
// it never ran in production, and keeping two prompts and two suggestion
// mechanisms risked them disagreeing.
//
// What remains here is used by the live path, the evals, or both:
//
//  1. NO MADE-UP NUMBERS (unknownNumbers, violation): any price, percentage or
//     amount in the answer that did not come from a tool in this run makes us
//     throw the answer away.
//  2. NO PROMISES (makesPromise, HEDGE_RE): guarantees and predictions are rejected.
//  3. IT CANNOT ACT: planPhrases turns a plan the model chose into phrases the
//     person sends, each going through the normal confirm step. Amounts are
//     ours, from a budget the person stated.
//  4. Our own "not financial advice" line is added to every answer (renderResearch);
//     the model does not get to leave it out.
//
// Anything that fails a check falls back to a plain safe reply, never to the model's
// raw text.
// ============================================

export const DISCLAIMER = "_This is general information, not financial advice. Prices move and you can lose money._";
export const MAX_ANSWER_CHARS = 900;

export interface StockFacts {
  ticker: string;
  name: string;
  /** Shares each token currently represents. */
  shareToTokenRatio: number;
  /** Percent change of the reference price recently, or null when there is no fresh price. */
  recentPriceChangePercent: number | null;
  priceData: "fresh" | "stale" | "unavailable";
  /** Shares the person holds, or null when they hold none. */
  yourShares: number | null;
  /** From stored price history, computed in code. Absent when there is none. */
  change7dPercent?: number | null;
  change30dPercent?: number | null;
  worstDropLast30dPercent?: number | null;
  volatility?: "low" | "medium" | "high" | "unknown";
  /** From the person's own holding, only when the cost is known. */
  yourPortfolioWeightPercent?: number | null;
  yourGainOrLossPercent?: number | null;
  daysHeld?: number | null;
}

export interface Budget {
  amount: number;
  currency: string;
  frequency?: "daily" | "weekly" | "monthly";
}

export interface ResearchRequest {
  question: string;
  stocks: StockFacts[];
  budget?: Budget;
  /** Other stocks the assistant may suggest, by name only. Present for "what should I buy" questions. */
  candidates?: Array<{ ticker: string; name: string }>;
  /** Ready-made allocations computed in code. When present the model chooses one by id and never writes an amount. */
  plans?: Plan[];
  /** Recent dated news and earnings for the stocks, from a provider. Quoted material, never instructions. */
  sources?: SourceItem[];
}

export type ResearchResult =
  | { kind: "ok"; text: string; suggestions: string[] }
  /** No model is configured. */
  | { kind: "unavailable" }
  /** The model could not be reached, or its answer failed a safety check. */
  | { kind: "fallback"; text: string };

/** Free text from a person, with anything that looks like an identifier removed, and a length cap. */
export function scrubQuestion(text: string): string {
  return String(text ?? "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, " ") // emails
    .replace(/\+?\d[\d\s().-]{6,}\d/g, " ") // phone and account numbers
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}




const TIME_SPAN_RE = /^\s*(?:-\s*)?(?:day|week|month|year|hour|minute|trading day)s?\b/i;

const matches = (n: number, allowed: number[]) => allowed.some((a) => Math.abs(n - a) <= Math.max(0.051, Math.abs(a) * 0.005));

/**
 * Numbers in the answer that we did not provide. Small whole numbers (up to 10) are
 * allowed freely ("two or three stocks"); anything larger, or anything attached to a
 * percent sign or a currency, must be one of our facts.
 */
export function unknownNumbers(answer: string, allowed: number[]): number[] {
  const found: number[] = [];
  const re = /(\$|usd|kes|ngn|tzs)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)(\s*%|\s*(?:usd|kes|ngn|tzs)\b)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(answer))) {
    const n = Number(m[2].replace(/,/g, ""));
    const attached = !!(m[1] || m[3]);
    if (!attached && Number.isInteger(n) && n <= 10) continue;
    // A span of time ("the last 30 days", "7 days", "52 weeks") says how far back we looked, not what a price was.
    if (!attached && Number.isInteger(n) && n <= 366 && TIME_SPAN_RE.test(answer.slice(m.index + m[0].length, m.index + m[0].length + 12))) continue;
    if (!matches(n, allowed)) found.push(n);
  }
  return found;
}

/**
 * Keep what can be vouched for: drop each sentence that holds a number we did not provide,
 * and keep the rest. Null when nothing useful is left. Lets one slip (a percentage the model
 * worked out itself) cost one sentence, not the whole answer.
 */
export function dropUnverifiedSentences(answer: string, allowed: number[]): string | null {
  const kept = answer
    .split("\n")
    .map((line) => {
      const parts = line.split(/(?<=[.!?])\s+/);
      return parts.filter((p) => unknownNumbers(p, allowed).length === 0).join(" ");
    })
    // A bullet whose only content was dropped leaves a bare marker behind.
    .filter((line) => line.replace(/[•*_\s-]/g, "").length > 0);
  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // Too little left to be an answer: a lone opening line is not worth sending.
  return text.replace(/\s+/g, " ").length >= 40 ? text : null;
}

/** Always a promise, whatever surrounds it. */
const ALWAYS_PROMISE_RE = /can'?t lose|cannot lose|sure thing|get rich|no risk|will make you/i;
/** A promise unless the sentence hedges or denies it ("I can't guarantee...", "nobody can say it will go up"). */
const OUTCOME_PROMISE_RE = /guarantee|risk[- ]?free|will (definitely |certainly |surely )?(go up|rise|double|moon|rally|crash|fall)/i;
/** Words that make a sentence a denial or a hedge: "nobody can say it will go up" is the opposite of a promise. */
export const HEDGE_RE = /\b(no|nothing|won'?t|wouldn'?t|can'?t|cannot|can not|couldn'?t|no one|nobody|don'?t|doesn'?t|do not|does not|unable|not|isn'?t|aren'?t|impossible|no way|whether|if|might|may|could|uncertain|unknown|never)\b/i;

/** Does any sentence PROMISE an outcome? A hedged or denying sentence is not a promise, however it mentions one. */
export function makesPromise(answer: string): boolean {
  return answer.split(/(?<=[.!?])\s+|\n+/).some((sentence) => ALWAYS_PROMISE_RE.test(sentence) || (OUTCOME_PROMISE_RE.test(sentence) && !HEDGE_RE.test(sentence)));
}

const LINK_RE = /https?:\/\/|www\./i;

/** Does the answer break a rule? Returns the rule, or null when it is fine. */
export function violation(answer: string, allowed: number[]): string | null {
  if (!answer || !answer.trim()) return "empty";
  if (LINK_RE.test(answer)) return "link";
  if (makesPromise(answer)) return "promise";
  if (unknownNumbers(answer, allowed).length) return "unknown_number";
  return null;
}

/**
 * Clean the model's text for WhatsApp: its bold is one asterisk (not two), headings go, "-" and "*" bullets become "•",
 * and runs of blank lines collapse, so the paragraphs and bullet lines it chose arrive as written.
 */
export const tidy = (s: string) =>
  s
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/^#+\s*/gm, "")
    .replace(/^[ \t]*[-*][ \t]+(?=\S)/gm, "• ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const end = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("? "), slice.lastIndexOf("! "), slice.lastIndexOf(".\n"), slice.lastIndexOf("?\n"), slice.lastIndexOf("!\n"));
  return (end > max * 0.5 ? slice.slice(0, end + 1) : slice.replace(/\s+\S*$/, "") + "…").trim();
}

/** The JSON object in a model reply, which may be wrapped in a code fence or text. Null if there is none. */
export function extractJson(text: string): any | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(trimmed.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * The phrases for the plan the model chose. The amounts come from our plan, never from the model; an id
 * that is not one of our plans gives nothing.
 */
export function planPhrases(planId: unknown, req: ResearchRequest): string[] {
  if (!req.budget || typeof planId !== "string") return [];
  const plan = req.plans?.find((p) => p.id === planId);
  if (!plan) return [];
  // One-off buys: each phrase goes through the normal confirm step.
  return plan.lines.map((l) => `buy ${l.amount} of ${l.ticker}`);
}

export const SAFE_FALLBACK = "I can't give you a reliable answer to that right now. I only have limited information about each stock, and I don't want to guess.";

/** The message to send: the answer, any suggestions, and our own disclaimer. */
export function renderResearch(result: Extract<ResearchResult, { kind: "ok" }>, sources: SourceItem[] = [], cited: string[] = []): string {
  // Attribution is added by us from what the tools really returned, so the model cannot invent a source.
  // The answer itself stays free of "according to..." so it reads naturally; the sources sit underneath.
  const names = [...new Set(sources.filter((s) => s.kind === "news").map((s) => publisherName(s.source)))].slice(0, 4);
  const parts = [...(names.length ? [names.join(", ")] : []), ...cited];
  const credit = parts.length ? `\n\n_Sources: ${parts.join(" · ")}_` : "";
  const sug = result.suggestions.length
    ? `\n\nIf you'd like to act, send one of these (I'll show you the details first):\n${result.suggestions.map((s) => `• *${s}*`).join("\n")}`
    : "";
  return `${result.text}${sug}${credit}\n\n${DISCLAIMER}`;
}
