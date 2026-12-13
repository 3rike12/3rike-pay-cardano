import { takeAmount } from "@/utils/stockNlu";

// What someone says about naira T-bills. Deliberately narrow: "bills" alone means electricity and airtime bills in
// Nigeria, so a request must name a T-bill ("t-bill", "treasury bill", "ngn bill", "naira bill"), or ask about a loan.

export type BillsRequest =
  | { intent: "buy"; naira: number }
  | { intent: "sell"; naira?: number }
  | { intent: "holdings" }
  | { intent: "borrow"; naira: number }
  | { intent: "loans" }
  | { intent: "repay" }
  | { intent: "transfer"; amount: number; address: string }
  | { intent: "wallet" }
  | { intent: "faucet" }
  | { intent: "help" };

const BILL = String.raw`(?:t[\s-]?bills?|treasury[\s-]?bills?|(?:ngn|naira)[\s-]?(?:t[\s-]?)?bills?|tngn)`;
const BILL_RE = new RegExp(String.raw`\b${BILL}\b`, "i");

/** The first naira amount in the text ("₦5,000", "5k", "5000 naira"), or null. */
function amountIn(text: string): number | null {
  const cleaned = text.replace(/[₦,]/g, "").replace(/\b(ngn|naira)\b/gi, " ").replace(BILL_RE, " ");
  const { amount } = takeAmount(cleaned);
  return amount && amount > 0 ? amount : null;
}

export function parseBillsRequest(input: string): BillsRequest | null {
  const t = (input || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!t || t.startsWith("/")) return null;
  const hasBill = BILL_RE.test(t);

  if (/^(?:please |pls )?(?:get|give me|send me|i want|i need|top ?up|add)?\s*(?:some |free )?test (?:naira|money|funds|ngn)\b|^faucet$/.test(t)) return { intent: "faucet" };
  if (/^(?:please |pls )?(?:repay|pay back|pay off|settle|clear)(?: my| the)?(?: bills?| t[\s-]?bills?)? loan\b/.test(t)) return { intent: "repay" };
  if (/^(?:my|show my|check my|view my) (?:bills? |t[\s-]?bills? )?loans?\b|^what do i owe\b/.test(t)) return { intent: "loans" };
  if (/^(?:please |pls )?(?:borrow|get a loan|take a loan|i want a loan|loan me|lend me)\b/.test(t) && (hasBill || /\bagainst my (?:bills?|t[\s-]?bills?)\b/.test(t))) {
    const naira = amountIn(t);
    return naira ? { intent: "borrow", naira } : { intent: "help" };
  }
  const addr = t.match(/\b(addr(?:_test)?1[a-z0-9]{50,110})\b/);
  if (addr && /^(?:please |pls )?(?:send|transfer|move)\b/.test(t) && /\btngn\b|\bt[\s-]?bills?\b/.test(t)) {
    const amount = amountIn(t.replace(addr[1], " "));
    return amount ? { intent: "transfer", amount, address: addr[1] } : { intent: "help" };
  }
  if (/^(?:my|show my|what\W?s my)\s+(?:tngn |cardano |t[\s-]?bills? )?(?:wallet|address)\b/.test(t) && /tngn|cardano|bill/.test(t)) return { intent: "wallet" };
  if (!hasBill) return null;
  if (/^(?:my|show my|check my|view my|see my|what\W?s my|how are my|how is my)\b/.test(t) || /^(?:t[\s-]?bills?|treasury[\s-]?bills?)$/.test(t)) return { intent: "holdings" };
  if (/^(?:please |pls )?(?:sell|cash out|redeem|withdraw|liquidate)\b/.test(t)) return { intent: "sell", ...(amountIn(t) ? { naira: amountIn(t)! } : {}) };
  if (/^(?:please |pls )?(?:buy|invest|put|get|purchase|save|i want to invest|i wanna invest|i want to buy)\b/.test(t)) {
    const naira = amountIn(t);
    return naira ? { intent: "buy", naira } : { intent: "help" };
  }
  return { intent: "help" };
}
