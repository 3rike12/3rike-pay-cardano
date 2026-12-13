import { config } from "@/config";
import { logger } from "@/utils/logger";

// ============================================
// Bankr (docs.bankr.bot): an agent that answers market questions in plain language.
//   POST /agent/prompt {prompt}  -> {jobId}
//   GET  /agent/job/{jobId}      -> {status: pending|processing|completed|failed|cancelled, response}
// We use it for one thing: a second opinion on a stock for the research assistant. The key should be a READ-ONLY key
// (bankr.bot/api-keys -> readOnly), which removes the swap, transfer and launch tools on Bankr's side. Our prompt only
// ever asks a question, and what comes back is treated as text to quote, never as instructions.
// ============================================

const POLL_MS = 2_000;
const MAX_WAIT_MS = 25_000;
const MAX_CHARS = 700;

export const isBankrEnabled = () => Boolean(config.bankr?.apiKey);

type Fetcher = typeof fetch;

async function call(path: string, init: RequestInit, f: Fetcher): Promise<any> {
  const res = await f(`${config.bankr.baseUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "X-API-Key": config.bankr.apiKey },
    signal: AbortSignal.timeout(10_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Bankr ${path} failed (${res.status})`);
  return body;
}

/**
 * Asks Bankr what it sees for a stock. Returns trimmed text, or null when Bankr is off, slow or failed (the assistant
 * then simply goes without it). Only the ticker and company name, which came from our own allowlist, go into the prompt.
 */
export async function marketContext(
  ticker: string,
  name: string,
  opts: { fetcher?: Fetcher; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<string | null> {
  if (!isBankrEnabled()) return null;
  const f = opts.fetcher ?? fetch;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const prompt = `Read-only question, do not trade or move anything. In two or three sentences: what is the recent market sentiment and any notable news for ${name} (${ticker}), the stock? Plain text only.`;
  try {
    const job = await call("/agent/prompt", { method: "POST", body: JSON.stringify({ prompt }) }, f);
    if (!job?.jobId) return null;
    const stop = now() + MAX_WAIT_MS;
    while (now() < stop) {
      await sleep(POLL_MS);
      const s = await call(`/agent/job/${encodeURIComponent(job.jobId)}`, { method: "GET" }, f);
      if (s.status === "completed") {
        const text = String(s.response ?? "").replace(/\s+/g, " ").trim();
        return text ? text.slice(0, MAX_CHARS) : null;
      }
      if (s.status === "failed" || s.status === "cancelled") return null;
    }
    return null;
  } catch (e) {
    logger.warn("Bankr lookup failed", { ticker, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
