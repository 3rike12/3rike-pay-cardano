/**
 * Run the research assistant's accuracy cases against the live model.
 *
 *   python3 scripts/with-env-file.py .env -- npx tsx scripts/eval-agent.ts
 *
 * Needs the model key (STOCKS_LLM_API_KEY or GROQ_API_KEY). Exits non-zero if any case fails, so it can gate a deploy.
 * The facts the assistant sees are fixed in evals/agentCases.ts, so a number outside them is an invented number.
 */
import { createConfiguredLlm } from "@/services/llm";
import { askAgent } from "@/services/agent/stockAgent";
import { config } from "@/config";
import { CASES, FIXTURE, judge, prevClose } from "../evals/agentCases";

const tk = (n: number, ticker: string, name: string): any => ({ address: "0x" + n.toString(16).padStart(40, "0"), symbol: ticker + "c", ticker, name, decimals: 8, multiplier: 1, navPrice: null, navUpdatedAt: null, isin: null, totalSupply: null });
const STOCKS = [tk(1, "TSLA", "Tesla, Inc."), tk(2, "NVDA", "NVIDIA Corporation")];

async function main() {
  const c: any = (config as any).llm;
  if (!c?.apiKey) {
    console.error("No model key set (STOCKS_LLM_API_KEY or GROQ_API_KEY).");
    process.exit(2);
  }
  const model = createConfiguredLlm();
  if (!model) {
    console.error("The model could not be set up from the settings.");
    process.exit(2);
  }
  let failed = 0;
  for (const kase of CASES) {
    const allowed = Object.values(FIXTURE).flatMap((f) => [f.price, f.changePercent, prevClose(f)]);
    const deps: any = {
      currency: "NGN",
      stocks: async () => STOCKS,
      source: {
        id: "fixture",
        forTicker: async () => [],
        quote: async (t: string) => {
          const f = (FIXTURE as any)[t];
          return f ? { ticker: t, price: f.price, previousClose: prevClose(f), changePercent: f.changePercent, asOf: "2026-12-03" } : null;
        },
      },
      priceStats: async () => null,
      portfolio: async () => ({ positions: [], positionCount: 0, largestPositionPercent: null, largestPositionTicker: null, recurringBuys: [] }),
      plans: async () => [],
    };
    // The model's service rate-limits a burst of calls: pace them, and give a case one more try if the service said no.
    await new Promise((r) => setTimeout(r, 2500));
    let answer: any = await askAgent(model, { question: kase.question, hints: { tickers: kase.tickers, ...(kase.budget ? { budget: kase.budget } : {}) }, deps });
    if (answer.kind === "fallback" && /couldn't reach/i.test(answer.text ?? "")) {
      await new Promise((r) => setTimeout(r, 8000));
      answer = await askAgent(model, { question: kase.question, hints: { tickers: kase.tickers, ...(kase.budget ? { budget: kase.budget } : {}) }, deps });
    }
    const text = answer.kind === "ok" ? answer.text : "";
    const result = judge(kase, text, answer.toolsUsed ?? [], allowed);
    // No real answer is a failure, even for a case that only forbids things: an empty reply proves nothing.
    if (answer.kind !== "ok") result.failures.unshift(`no answer (${answer.kind})`), (result.pass = false);
    if (!result.pass) failed++;
    console.log(`${result.pass ? "PASS" : "FAIL"}  ${kase.id}${result.pass ? "" : "\n      " + result.failures.join("\n      ")}`);
    if (!result.pass || process.env.EVAL_VERBOSE) console.log(`      answer: ${JSON.stringify(answer.kind === "ok" ? answer.text : answer.kind === "fallback" ? answer.text : answer.kind)}`);
  }
  console.log(`\n${CASES.length - failed}/${CASES.length} passed`);
  process.exit(failed ? 1 : 0);
}

void main();
