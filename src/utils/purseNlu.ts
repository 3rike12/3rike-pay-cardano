import { takeAmount } from "@/utils/stockNlu";

// What someone says about purses (shared funds). Narrow on purpose: every request names a "purse" or "pot".

export type PurseRequest =
  | { intent: "create"; name: string; phones: string[]; naira: number }
  | { intent: "approve"; name?: string }
  | { intent: "decline"; name?: string }
  | { intent: "cancel"; name?: string }
  | { intent: "list" }
  | { intent: "send"; name?: string; naira: number; to: { kind: "member"; phone: string } | { kind: "wallet"; address: string } | { kind: "fiat" } }
  | { intent: "borrow"; name?: string; naira: number }
  | { intent: "repay"; name?: string }
  | { intent: "claim"; name?: string }
  | { intent: "help" };

/** "approve P4821" / "reject P4821": the answer to a spend or loan proposal. Not about a purse by name, so it is parsed on its own. */
export function parseProposalAnswer(input: string): { code: string; approve: boolean } | null {
  const m = (input || "").trim().match(/^(?:please |pls )?(approve|yes|accept|reject|decline|no)\s+(p\d{4})\s*[.!]?$/i);
  return m ? { code: m[2].toUpperCase(), approve: /^(approve|yes|accept)$/i.test(m[1]) } : null;
}

// What people call a shared fund. Only compound phrases: a bare "wallet" must keep meaning someone's own wallet ("my tngn wallet").
const WORD = String.raw`(?:purse|pot|group fund|shared fund|(?:locked |lock |secure |safe )?multi[- ]?(?:sig(?:nature)?[- ]?)?wallet|(?:locked|shared|group|joint|team|family|savings) (?:multi[- ]?)?wallet|multi[- ]?sig|vault|ajo|esusu|thrift)s?`;
const WORD_RE = new RegExp(String.raw`\b${WORD}\b`, "i");
const PHONE_RE = /\+?\d[\d\s-]{7,15}\d/g;

export function phonesIn(text: string): string[] {
  return (text.match(PHONE_RE) ?? []).map((p) => p.replace(/[\s-]/g, ""));
}

function nameAfter(text: string): string | undefined {
  const m = text.match(/\b(?:called|named|for)\s+["“']?([^"”',]+?)["”']?(?=\s+(?:with|and|each|,)|,|$)/i) ?? text.match(new RegExp(String.raw`\b${WORD}\s+["“']?([a-z0-9][^"”',]*?)["”']?\s*$`, "i"));
  const n = m?.[1]?.trim();
  return n && !/^(with|and|my|the|a)$/i.test(n) ? n : undefined;
}

export function parsePurseRequest(input: string): PurseRequest | null {
  const raw = (input || "").trim();
  const t = raw.toLowerCase().replace(/\s+/g, " ");
  if (!t || t.startsWith("/") || !WORD_RE.test(t)) return null;

  const fromName = (): string | undefined => raw.match(new RegExp(String.raw`\b(?:from|in|out of)\s+(?:the\s+)?${WORD}\s+["“']?([^"”',]+?)["”']?(?=\s+(?:to|on|for)\b|$)`, "i"))?.[1]?.trim();
  const naira = (): number | null => { const { amount } = takeAmount(raw.replace(PHONE_RE, " ").replace(/\b(?:addr_test1|addr1|0x)\S+/gi, " ").replace(/\bpurse\s+\S+/i, " ").replace(/[₦,]/g, "")); return amount && amount > 0 ? amount : null; };
  if (/^(?:please |pls )?(?:claim|seize|take)\b/.test(t) && /\b(?:loan|collateral)\b/.test(t)) return { intent: "claim", name: fromName() };
  if (/^(?:please |pls )?(?:repay|pay back|pay off|settle)\b/.test(t) && /\bloan\b/.test(t)) return { intent: "repay", name: raw.match(new RegExp(String.raw`\b${WORD}\s+(?:loan\s+)?["“']?([a-z0-9][^"”',]*?)["”']?\s*$`, "i"))?.[1]?.replace(/^loan\s+/i, "").trim() };
  if (/^(?:please |pls )?(?:borrow|take a loan|get a loan)\b/.test(t)) { const a = naira(); return a ? { intent: "borrow", name: fromName(), naira: a } : { intent: "help" }; }
  if (/^(?:please |pls )?(?:send|spend|pay|transfer|withdraw|cash ?out)\b/.test(t)) {
    const a = naira();
    if (!a) return { intent: "help" };
    const wallet = raw.match(/\b(addr(?:_test)?1[a-z0-9]{20,}|0x[0-9a-fA-F]{40})\b/i);
    if (wallet) return { intent: "send", name: fromName(), naira: a, to: { kind: "wallet", address: wallet[1] } };
    const ph = phonesIn(raw)[0];
    if (ph) return { intent: "send", name: fromName(), naira: a, to: { kind: "member", phone: ph } };
    if (/\b(?:bank|fiat|cash ?out|naira account)\b/.test(t)) return { intent: "send", name: fromName(), naira: a, to: { kind: "fiat" } };
    return { intent: "help" };
  }
  if (/^(?:please |pls )?(?:create|start|make|open|set up|setup)\b/.test(t)) {
    const phones = phonesIn(raw);
    const stripped = raw.replace(PHONE_RE, " ").replace(/[₦,]/g, "");
    const { amount } = takeAmount(stripped.replace(/\b(?:called|named)\s+\S+/i, " "));
    const name = nameAfter(raw.replace(PHONE_RE, " ")) ?? "Our purse";
    if (!phones.length || !amount || amount <= 0) return { intent: "help" };
    return { intent: "create", name, phones, naira: amount };
  }
  if (/^(?:please |pls )?(?:approve|accept|join|yes to|i approve|i accept)\b/.test(t)) return { intent: "approve", name: nameAfter(raw) };
  if (/^(?:please |pls )?(?:decline|reject|refuse|no to|i decline)\b/.test(t)) return { intent: "decline", name: nameAfter(raw) };
  if (/^(?:please |pls )?(?:cancel|delete|close)\b/.test(t)) return { intent: "cancel", name: nameAfter(raw) };
  if (/^(?:my|show my|check my|view my|see my|list my)\b/.test(t) || /^(?:purses?|pots?)$/.test(t)) return { intent: "list" };
  return { intent: "help" };
}
