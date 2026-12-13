// ============================================
// What config.yaml may contain.
//
// Every setting the file can set is listed here with its type. Anything else is an error: a typo
// ("STOCKS_MIN_ORDR_USD") would otherwise be silently ignored, and a secret in a committed file is a leak.
// To make a new setting tunable from the file, add it here.
// ============================================

type Rule =
  | { t: "number"; min?: number; max?: number }
  | { t: "int"; min?: number; max?: number }
  | { t: "bool" }
  | { t: "string" }
  | { t: "url" }
  | { t: "enum"; values: string[] }
  | { t: "currencies" }
  | { t: "addresses" };

const n = (min?: number, max?: number): Rule => ({ t: "number", min, max });
const i = (min?: number, max?: number): Rule => ({ t: "int", min, max });
const e = (...values: string[]): Rule => ({ t: "enum", values });

export const RULES: Record<string, Rule> = {
  // stocks
  STOCKS_MIN_ORDER_USD: n(0.01, 100000),
  STOCKS_MAX_ORDER_USD: n(0.01, 1000000),
  STOCKS_MAX_SLIPPAGE_BPS: i(0, 1000),
  STOCKS_MAX_PRICE_IMPACT_BPS: i(0, 5000),
  STOCKS_NAV_MAX_AGE_SECONDS: i(1),
  STOCKS_BLOCK_US: { t: "bool" },
  // Buying needs the Concordium adult proof first ("verify me"). Off until the verifier is set up.
  CONCORDIUM_REQUIRE_FOR_STOCKS: { t: "bool" },
  CONCORDIUM_NETWORK: e("testnet", "mainnet"),
  CONCORDIUM_VERIFIER_URL: { t: "url" },
  // The assistant's registry badge (the token address from the Concordium Agent Registry). Public.
  CONCORDIUM_AGENT_BADGE: { t: "string" },
  STOCKS_VENUE: e("", "demo"),
  // Naira T-bills (test money only, Cardano branch). Off until a Cardano venue is registered (see CARDANO.md).
  // "sim" = the pilot bill: priced by the clock at BILLS_RATE_PERCENT a year, test money only.
  BILLS_VENUE: e("", "sim"),
  BILLS_RATE_PERCENT: n(0, 100),
  BILLS_MIN_NGN: n(1, 10000000),
  CARDANO_TBILL_UNIT: { t: "string" },
  // Purses: the yearly yield on the money in a shared fund.
  PURSE_YIELD_PERCENT: n(0, 100),
  // Purses on Cardano. The key files (CARDANO_KEY_FILE, CARDANO_MASTER_FILE) are secrets: environment only.
  CARDANO_NETWORK: e("preprod", "mainnet"),
  CARDANO_ASSET: e("usdm", "usdcx", "ada"),
  CARDANO_NGN_PER_USD: n(1, 100000),
  CARDANO_MAX_UNITS: i(1),
  CARDANO_LOAN_DAYS: i(1, 3650),
  PURSE_YIELD_SOURCE: e("", "liqwid"),
  PURSE_STAKE_PERCENT: n(0, 95),
  LIQWID_MARKET: { t: "string" },
  BILLS_LTV_PERCENT: n(1, 95),
  BILLS_LOAN_RATE_PERCENT: n(0, 200),
  // assistant
  STOCKS_LLM_PROVIDER: e("meta", "groq"),
  STOCKS_LLM_MODEL: { t: "string" },
  STOCKS_LLM_BASE_URL: { t: "url" },
  STOCKS_LLM_REASONING_EFFORT: e("", "minimal", "low", "medium", "high", "xhigh"),
  STOCKS_LLM_DAILY_LIMIT: i(0, 100000),
  STOCKS_AGENT_ENGINE: e("custom", "langgraph"),
  // money
  WITHDRAW_MIN_USD: n(0),
  WITHDRAW_MAX_USD: n(0),
  PAYCREST_MIN_USD: n(0),
  PAYCREST_CURRENCIES: { t: "currencies" },
  RELAY_SLIPPAGE_BPS: i(0, 1000),
  FX_CACHE_SECONDS: i(0),
  FX_MAX_AGE_SECONDS: i(0),
  FX_MAX_DEVIATION: n(0, 1),
  // app
  APP_NAME: { t: "string" },
  CORS_ORIGINS: { t: "string" },
  APP_CURRENCY: { t: "currencies" },
  LOG_LEVEL: e("debug", "info", "warn", "error"),
  LOG_FORMAT: e("json", "pretty"),
  ADMIN_METRICS_URL: { t: "url" },
  ADMIN_PORT: i(1, 65535),
};

/** RAIL_<ID>_MIN_USD / _MAX_USD / _PAYOUT_MIN_USD for any rail. */
const RAIL_NAME = /^RAIL_[A-Z0-9]+_(MIN_USD|MAX_USD|PAYOUT_MIN_USD|PAYOUT_MAX_USD)$/;

export const ruleFor = (name: string): Rule | undefined => RULES[name] ?? (RAIL_NAME.test(name) ? n(0) : undefined);

/** Keys that must never be in a committed file, whatever else is true of them. */
export const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE|PRIVATE|DATABASE_URL|REDIS_URL|AGENT_DB_URL|AUTHORIZATION)/i;

/** Why a value is not acceptable for its rule, or null if it is. */
export function problemWith(rule: Rule, value: string): string | null {
  switch (rule.t) {
    case "string":
      return value.length > 0 && value.length <= 200 ? null : "must be 1 to 200 characters";
    case "bool":
      return value === "true" || value === "false" ? null : "must be true or false";
    case "enum":
      return rule.values.includes(value) ? null : `must be one of: ${rule.values.map((v) => v || '""').join(", ")}`;
    case "url":
      return /^https:\/\/[^\s/$.?#][^\s]*$/.test(value) && !/@/.test(value) ? null : "must be an https URL with no credentials in it";
    case "addresses":
      return value.split(",").every((a) => /^0x[0-9a-fA-F]{40}$/.test(a.trim())) ? null : "must be 0x contract addresses (0x + 40 hex characters), comma separated";
    case "currencies":
      return value.split(",").every((c) => /^[A-Za-z]{3}$/.test(c.trim())) ? null : "must be 3-letter currency codes, comma separated";
    case "int":
    case "number": {
      if (value.trim() === "" || !Number.isFinite(Number(value))) return "must be a number";
      const x = Number(value);
      if (rule.t === "int" && !Number.isInteger(x)) return "must be a whole number";
      if (rule.min !== undefined && x < rule.min) return `must be at least ${rule.min}`;
      if (rule.max !== undefined && x > rule.max) return `must be at most ${rule.max}`;
      return null;
    }
  }
}

/** Relations between settings that single-value rules cannot see. */
export function crossChecks(values: Record<string, string>): string[] {
  const out: string[] = [];
  const num = (k: string) => (values[k] !== undefined && Number.isFinite(Number(values[k])) ? Number(values[k]) : undefined);
  const pairs: Array<[string, string]> = [["STOCKS_MIN_ORDER_USD", "STOCKS_MAX_ORDER_USD"], ["WITHDRAW_MIN_USD", "WITHDRAW_MAX_USD"]];
  for (const [lo, hi] of pairs) {
    const a = num(lo), b = num(hi);
    if (a !== undefined && b !== undefined && a > b) out.push(`${lo} (${a}) is more than ${hi} (${b})`);
  }
  for (const k of Object.keys(values)) {
    const m = k.match(/^(RAIL_[A-Z0-9]+)_MIN_USD$/);
    if (!m) continue;
    const a = num(k), b = num(`${m[1]}_MAX_USD`);
    if (a !== undefined && b !== undefined && a > b) out.push(`${k} (${a}) is more than ${m[1]}_MAX_USD (${b})`);
  }
  return out;
}
