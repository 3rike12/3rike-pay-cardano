import dotenv from "dotenv";
import { applyFileConfig } from "./fileConfig";
dotenv.config();
// config.yaml fills in whatever the environment did not set. Not in tests, which set their own values.
if (!process.env.VITEST) applyFileConfig();

/**
 * True when FLUTTERWAVE_PRODUCTION=true - drives both the v3 SDK and the
 * v4 (OAuth) API base URL.
 */
const isFlutterwaveProduction = process.env.FLUTTERWAVE_PRODUCTION === "true";

import todenJson from "./toden.json";

/** Sandbox keys need the sandbox workflow; everything else uses the production one. */
const todenWorkflowId = /sandbox/i.test(process.env.TODEN_API_URL || "")
  ? todenJson.sandboxWorkflowId
  : todenJson.workflowId;

/**
 * Where customers' payments land. RELAY_RECIPIENT wins; otherwise the treasury address is used, so setting
 * TREASURY_ADDRESS alone is enough to turn crypto payments on (the treasury is the recipient).
 */
const relayRecipient = process.env.RELAY_RECIPIENT || process.env.TREASURY_ADDRESS || "";
const BASE_USDC = "8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

export const config = {
  port: parseInt(process.env.PORT || "3000", 10),
  nodeEnv: process.env.NODE_ENV || "development",

  db: {
    url: process.env.DATABASE_URL || "",
  },

  whatsapp: {
    apiVersion: process.env.WHATSAPP_API_VERSION || "v21.0",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || "",
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || "",
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "",
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "3rike_pay_verify_2024",
    get apiBase(): string {
      return `https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}`;
    },
  },

  webhook: {
    path: process.env.WEBHOOK_PATH || "/webhook/whatsapp",
    secret: process.env.WEBHOOK_SECRET || "",
  },

  autoramp: {
    apiKey: process.env.AUTORAMP_API_KEY || "",
    baseUrl: process.env.AUTORAMP_BASE_URL || "https://api-autoramp.thebuidl.xyz",
    webhookSecret: process.env.AUTORAMP_WEBHOOK_SECRET || "",
  },

  redis: {
    url: process.env.REDIS_URL || "",
  },

  flutterwave: {
    publicKey: process.env.FLUTTERWAVE_PUBLIC_KEY || "",
    secretKey: process.env.FLUTTERWAVE_SECRET_KEY || "",
    webhookSecret: process.env.FLUTTERWAVE_WEBHOOK_SECRET || "",
    /**
     * Defaults to false (sandbox). Set FLUTTERWAVE_PRODUCTION=true for live keys.
     */
    isProduction: isFlutterwaveProduction,

    /**
     * v4 API (OAuth client credentials). This is the API that can push a
     * payment prompt straight to the buyer's handset instead of sending a
     * link. The push charge flow only runs when both values are set - with
     * them missing we fall back to the v3 redirect charge.
     */
    clientId: process.env.FLUTTERWAVE_CLIENT_ID || "",
    clientSecret: process.env.FLUTTERWAVE_CLIENT_SECRET || "",
    /**
     * v4 API base URL. Sandbox for test keys; the docs call the live
     * environment "f4bexperience". Override with FLUTTERWAVE_API_BASE if
     * Flutterwave hands out a different production host.
     */
    apiBase:
      process.env.FLUTTERWAVE_API_BASE ||
      (isFlutterwaveProduction
        ? "https://f4bexperience.flutterwave.com"
        : "https://developersandbox-api.flutterwave.com"),
    /** OAuth token endpoint - same realm for sandbox and production. */
    tokenUrl:
      process.env.FLUTTERWAVE_TOKEN_URL ||
      "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token",
    /**
     * Sandbox testing aid, sent as `X-Scenario-Key` on charge requests only.
     * `scenario:auth_redirect` makes a test charge answer with a clickable
     * link to Flutterwave's mock page, where you can approve or decline it
     * (mock numbers never authorise a push). Leave unset in production.
     */
    scenarioKey: process.env.FLUTTERWAVE_SCENARIO_KEY || "",
  },

  /**
   * Relay - lets a buyer pay an invoice in crypto from any
   * supported chain; Relay swaps it into `destinationAsset` at `recipient`.
   * Enabled only when apiKey and recipient are both set.
   */
  relay: {
    baseUrl: (process.env.RELAY_BASE_URL || "https://api.relay.link").replace(/\/$/, ""),
    /** Optional. Quotes and status work without one; a key only raises the rate limit. */
    apiKey: process.env.RELAY_API_KEY || "",
    /** Platform-controlled address on Base that receives the swapped funds (the treasury). */
    recipient: relayRecipient,
    /** Where a failed payment's money goes when the payer gave no address. */
    refundTo: process.env.RELAY_REFUND_TO || relayRecipient,
    /** Default asset the payer pays with, as "<chainId>:<address>" (USDC on Base). */
    originAsset: (process.env.RELAY_ORIGIN_ASSET || BASE_USDC).toLowerCase(),
    /** Asset the platform receives (USDC on Base). */
    destinationAsset: (process.env.RELAY_DESTINATION_ASSET || BASE_USDC).toLowerCase(),
    /** Decimals of destinationAsset (USDC = 6). */
    destinationDecimals: parseInt(process.env.RELAY_DESTINATION_DECIMALS || "6", 10),
    slippageBps: parseInt(process.env.RELAY_SLIPPAGE_BPS || "100", 10),
  },

  /**
   * WalletConnect (Reown) project id for the buyer pay page's wallet picker.
   * Public by design (it is sent to browsers). Create one free at
   * https://dashboard.reown.com . Empty = the page offers installed browser
   * wallets only, with no mobile-wallet (QR / deep link) option.
   */
  walletConnect: {
    projectId: process.env.WALLETCONNECT_PROJECT_ID || "",
  },

  /**
   * Crypto treasury: the on-chain pool that backs merchant ledger balances.
   * Inbound crypto payments land here (RELAY_RECIPIENT should be this
   * address) and withdrawals are paid out of it.
   */
  treasury: {
    address: process.env.TREASURY_ADDRESS || process.env.RELAY_RECIPIENT || "",
    /** EVM JSON-RPC used to read the treasury's on-chain balance. */
    rpcUrl: process.env.TREASURY_RPC_URL || "https://mainnet.base.org",
    /** ERC-20 the treasury holds (USDC on Base). */
    tokenContract:
      process.env.TREASURY_TOKEN_CONTRACT || "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    tokenDecimals: parseInt(process.env.TREASURY_TOKEN_DECIMALS || "6", 10),
    minWithdrawUsd: Number(process.env.WITHDRAW_MIN_USD || 5),
    maxWithdrawUsd: Number(process.env.WITHDRAW_MAX_USD || 2000),
  },

  /**
   * Live FX sources. Only AutoRamp has one (USD/NGN); every other currency uses
   * the static table. FX_LIVE_SOURCES="" turns live rates off entirely.
   *   FX_CACHE_SECONDS      reuse a live rate this long (default 300)
   *   FX_MAX_AGE_SECONDS    never use a live rate older than this, even when the
   *                         source is down; fall back to the static table (default 900)
   *   FX_MAX_DEVIATION      reject a live rate this far from the static table, as a
   *                         fraction, because it is more likely bad data than a real move (default 0.25)
   */
  fx: {
    /**
     * Static FX: units of each currency per 1 USD, used to price fiat invoices in the (USD-pegged) destination asset.
     * Override the whole table with FX_RATES='{"RWF":1450,"NGN":1550}'. This is the fallback when no live rate is available.
     */
    rates: {
      USD: 1,
      RWF: 1450,
      NGN: 1550,
      KES: 129,
      TZS: 2600,
      GHS: 15,
      ...(JSON.parse(process.env.FX_RATES || process.env.NEAR_INTENTS_FX_RATES || "{}") as Record<string, number>),
    } as Record<string, number>,
    liveSources: (process.env.FX_LIVE_SOURCES ?? "autoramp").split(",").map((x) => x.trim()).filter(Boolean),
    cacheSeconds: Number(process.env.FX_CACHE_SECONDS || 300),
    maxAgeSeconds: Number(process.env.FX_MAX_AGE_SECONDS || 900),
    maxDeviation: Number(process.env.FX_MAX_DEVIATION || 0.25),
  },

  /**
   * Tokenized stocks on Base. Every country is open except the United States
   * (the Base quest excludes US trading, and the tokens' own terms are for people
   * outside the US).
   *   STOCKS_BLOCK_US=false     turn the US block off
   *   STOCKS_NAV_MAX_AGE_SECONDS  a price older than this is shown as stale (default 86400:
   *                               feeds run 24/5 and hold their last value off-hours)
   */
  /**
   * Voice notes: transcribed to text, then handled exactly like a typed message. Off unless there is a key.
   *   VOICE_API_KEY (or GROQ_API_KEY)   keep it on the server only
   *   VOICE_BASE_URL   default https://api.groq.com/openai/v1 (any OpenAI-compatible transcription endpoint)
   *   VOICE_MODEL      default whisper-large-v3-turbo
   *   VOICE_DAILY_LIMIT   voice notes per person per day (default 30)
   */
  voice: ((): { enabled: boolean; apiKey: string; baseUrl: string; model: string; dailyLimit: number } => {
    const apiKey = process.env.VOICE_API_KEY || process.env.GROQ_API_KEY || "";
    return {
      enabled: !!apiKey,
      apiKey,
      baseUrl: (process.env.VOICE_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, ""),
      model: process.env.VOICE_MODEL || "whisper-large-v3-turbo",
      dailyLimit: Number(process.env.VOICE_DAILY_LIMIT || 30),
    };
  })(),

  /**
   * The research assistant for stocks (an AI model that explains and suggests, never trades).
   * Off unless an API key is set. Any OpenAI-compatible Chat Completions API works; the default
   * is Meta's Model API. NEVER use a model SKU that trains on your inputs (Meta's "-contributor"
   * SKUs): the client refuses to.
   *   STOCKS_LLM_API_KEY (or MODEL_API_KEY)   keep it on the server only
   *   STOCKS_LLM_BASE_URL   default https://api.meta.ai/v1
   *   STOCKS_LLM_MODEL      default muse-spark-1.3
   *   STOCKS_LLM_REASONING_EFFORT   optional: minimal | low | medium | high | xhigh (omitted if unset)
   *   STOCKS_LLM_DAILY_LIMIT   questions per person per day (default 20)
   */
  llm: ((): { provider: string; apiKey: string; baseUrl: string; model: string; reasoningEffort: string; dailyLimit: number } => {
    // STOCKS_LLM_PROVIDER picks sensible defaults; every value can still be set on its own.
    //   meta (default)  Meta's Model API. A reasoning model: "low" effort keeps its thinking within the token limit.
    //   groq            Groq's OpenAI-compatible API. gpt-oss is a reasoning model, so "low" effort keeps its thinking within the
    //                   token limit. Groq retires models often (Llama 3.3 70B went on 2026-08-16): if you see a 404 "does not
    //                   exist", set STOCKS_LLM_MODEL to one from the startup log's list of available models.
    const presets: Record<string, { baseUrl: string; model: string; reasoningEffort: string }> = {
      meta: { baseUrl: "https://api.meta.ai/v1", model: "muse-spark-1.3", reasoningEffort: "low" },
      groq: { baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", reasoningEffort: "low" },
    };
    const provider = (process.env.STOCKS_LLM_PROVIDER || "meta").toLowerCase();
    const preset = presets[provider] ?? presets.meta;
    return {
      provider: presets[provider] ? provider : "meta",
      apiKey: process.env.STOCKS_LLM_API_KEY || (provider === "groq" ? process.env.GROQ_API_KEY : "") || process.env.MODEL_API_KEY || "",
      baseUrl: (process.env.STOCKS_LLM_BASE_URL || preset.baseUrl).replace(/\/$/, ""),
      model: process.env.STOCKS_LLM_MODEL || preset.model,
      reasoningEffort: process.env.STOCKS_LLM_REASONING_EFFORT ?? preset.reasoningEffort, // an explicit empty value turns it off
      dailyLimit: Number(process.env.STOCKS_LLM_DAILY_LIMIT || 20),
    };
  })(),

  /** Recent news and earnings for the research assistant (Finnhub). Off without a key; the assistant then says it cannot see news. */
  research: {
    newsApiKey: process.env.STOCKS_NEWS_API_KEY || "",
    newsBaseUrl: (process.env.STOCKS_NEWS_BASE_URL || "https://finnhub.io/api/v1").replace(/\/$/, ""),
    /** Reddit's official API (reddit.com/prefs/apps, "installed app"). Gives the assistant a read on retail chatter. Off without a client id. */
    redditClientId: process.env.REDDIT_CLIENT_ID || "",
    redditClientSecret: process.env.REDDIT_CLIENT_SECRET || "",
    /** Free news feeds (Yahoo Finance, Google News) read alongside Finnhub, so the assistant sees more than one publisher. On unless STOCKS_NEWS_FEEDS=false. */
    newsFeeds: (process.env.STOCKS_NEWS_FEEDS || "true").toLowerCase() !== "false",
  },

  /**
   * Naira T-bills, a testnet proof of concept: a mock bill priced and paid in a mock cNGN on Base Sepolia. On when both
   * contracts are set. The treasury wallet (Privy) signs on `caip2`; it must be a Base Sepolia wallet. People use TEST
   * naira from a separate test ledger (never the real money ledger); cNGN is only how the treasury settles. Loans lend
   * test naira against bills.
   */
  bills: {
    contract: process.env.BILLS_CONTRACT || "",
    cngn: process.env.BILLS_CNGN_CONTRACT || "",
    caip2: process.env.BILLS_CAIP2 || "eip155:84532",
    rpcUrl: process.env.BILLS_RPC_URL || "https://sepolia.base.org",
    minNgn: Number(process.env.BILLS_MIN_NGN || 100),
    /** A loan may be at most this percent of the bills' value. */
    ltvPercent: Number(process.env.BILLS_LTV_PERCENT || 50),
    /** Simple yearly interest on a loan, in percent. */
    loanRatePercent: Number(process.env.BILLS_LOAN_RATE_PERCENT || 12),
  },

  stocks: {
    /**
     * The trading venue. Off unless STOCKS_VENUE=0x AND every one of STOCKS_0X_API_KEY and
     * STOCKS_0X_ALLOWED_TARGETS (comma-separated contract addresses the treasury may call or
     * approve, from 0x's documentation) is set, with the Privy treasury wallet configured.
     */
    venue: {
      kind: process.env.STOCKS_VENUE || "",
      zeroExApiKey: process.env.STOCKS_0X_API_KEY || "",
      zeroExAllowedTargets: (process.env.STOCKS_0X_ALLOWED_TARGETS || "").split(",").map((a) => a.trim()).filter(Boolean),
      zeroExBaseUrl: process.env.STOCKS_0X_BASE_URL || "https://api.0x.org",
    },
    /** Smallest and largest single order, in USD. */
    minOrderUsd: Number(process.env.STOCKS_MIN_ORDER_USD || 1),
    maxOrderUsd: Number(process.env.STOCKS_MAX_ORDER_USD || 500),
    /** The price a buy may fill below its quote before the venue must refuse it, in basis points (100 = 1%). */
    maxSlippageBps: Number(process.env.STOCKS_MAX_SLIPPAGE_BPS || 100),
    /** An order whose quoted price impact is above this is refused before any money moves. */
    maxPriceImpactBps: Number(process.env.STOCKS_MAX_PRICE_IMPACT_BPS || 150),
    apiUrl: process.env.STOCKS_API_URL || "https://api.coinbase.com/v1/tokenized-stocks",
    /** Where the last good stock list is kept, so the app still has stocks when Coinbase cannot be reached. Empty turns it off. */
    snapshotPath: process.env.STOCKS_SNAPSHOT_PATH ?? "data/stocks.snapshot.json",
    cacheSeconds: Number(process.env.STOCKS_CACHE_SECONDS || 300),
    navMaxAgeSeconds: Number(process.env.STOCKS_NAV_MAX_AGE_SECONDS || 86400),
    blockUs: process.env.STOCKS_BLOCK_US !== "false",
  },

  /**
   * Which column balances are read from. "float" (default) is the original
   * column; "minor" reads whole minor units, which cannot accumulate float
   * error. Switch to "minor" only after `npm run money:minor` shows no drift:
   * a wallet that still disagrees is read from the float and logged.
   */
  money: {
    readsFrom: process.env.MONEY_READS === "minor" ? ("minor" as const) : ("float" as const),
  },

  /**
   * Per-rail limits, in USD. Every rail carries its own minimum and maximum
   * (a bank partner has its own; Relay has almost none). Unset means the rail's default applies: see
   * src/rails/limits.ts. Examples:
   *   RAIL_RELAY_MIN_USD=1   RAIL_AUTORAMP_MIN_USD=7   RAIL_AUTORAMP_MAX_USD=1500
   * The id is the rail's id in upper case with `-` as `_` (relay-payout is
   * RAIL_RELAY_PAYOUT_MIN_USD).
   */
  rails: Object.fromEntries(
    ["relay", "relay-payout", "autoramp"].map((id) => {
      const key = `RAIL_${id.toUpperCase().replace(/-/g, "_")}`;
      const read = (suffix: string) => {
        const raw = process.env[`${key}_${suffix}`];
        return raw !== undefined && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
      };
      return [id, { minUsd: read("MIN_USD"), maxUsd: read("MAX_USD") }];
    })
  ) as Record<string, { minUsd?: number; maxUsd?: number }>,

  /**
   * Concordium. Two independent pieces:
   *  - verified humans: a person proves they are an adult with the Concordium ID app, and we keep only
   *    that they passed (no documents). Needs a verifier service (CONCORDIUM_VERIFIER_URL) and a
   *    WalletConnect project id for the web page.
   *  - verified agent: the research assistant is registered in the Concordium Agent Registry, and its
   *    badge (CONCORDIUM_AGENT_BADGE) is shown under its answers once the registry confirms it.
   */
  concordium: {
    // An explicit CONCORDIUM_VERIFIER_URL wins. With only CONCORDIUM_KEY_FILE set, the verifier is the compose stack's
    // (CONCORDIUM_VERIFIER_DEFAULT_URL), or the local port outside Docker. Neither: the check is off.
    verifierUrl: (process.env.CONCORDIUM_VERIFIER_URL || (process.env.CONCORDIUM_KEY_FILE ? process.env.CONCORDIUM_VERIFIER_DEFAULT_URL || "http://localhost:8731" : "")).replace(/\/$/, ""),
    network: process.env.CONCORDIUM_NETWORK === "mainnet" ? "mainnet" : "testnet",
    walletConnectProjectId: process.env.CONCORDIUM_WALLETCONNECT_PROJECT_ID || process.env.WALLETCONNECT_PROJECT_ID || "",
    requiredAge: Number(process.env.CONCORDIUM_REQUIRED_AGE) || 18,
    linkSecret: process.env.CONCORDIUM_LINK_SECRET || "",
    requireForStocks: process.env.CONCORDIUM_REQUIRE_FOR_STOCKS === "true",
    badge: process.env.CONCORDIUM_AGENT_BADGE || "",
    registryApi: (process.env.CONCORDIUM_REGISTRY_API || "https://agent-registry-mcp.concordium.com").replace(/\/$/, ""),
    agentUri: process.env.CONCORDIUM_AGENT_URI || "",
  },

  app: {
    name: process.env.APP_NAME || "3rike Pay",
    /** Web pages that may call the API from a browser (comma separated; *.domain = any subdomain). */
    corsOrigins: process.env.CORS_ORIGINS || "*.3rike.com,3rike.com",
    /** Public origin used to build buyer pay links, e.g. https://pay.example.com */
    baseUrl: (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, ""),
    currency: process.env.APP_CURRENCY || "NGN",
    merchantEmail: process.env.MERCHANT_EMAIL || "",
    merchantName: process.env.MERCHANT_NAME || "",
  },

  /**
   * Privy server wallet that signs treasury payouts (USDC on Base). Privy
   * holds the key; this server only holds an authorization key that lets it
   * ask Privy to send. All of PRIVY_APP_ID, PRIVY_APP_SECRET,
   * PRIVY_AUTHORIZATION_KEY and PRIVY_TREASURY_WALLET_ID turn it on; without
   * them payouts stay manual (`npm run cashout:pending`).
   */
  /**
   * Base Builder Code (ERC-8021): marks the treasury's transactions on Base as ours. Register the project at
   * https://dashboard.base.org and copy Settings -> Project Settings -> Builder Code (it looks like bc_b7k3p9da).
   * Empty means no suffix is added. Attribution only: it changes nothing about what a transaction does.
   */
  builderCode: process.env.BASE_BUILDER_CODE || "",

  /**
   * Bankr (docs.bankr.bot), a Base Quest partner. Gives the research assistant a second source on a stock. Create the key at
   * https://bankr.bot/api-keys with readOnly ON. Empty means the assistant works without it.
   */
  bankr: {
    apiKey: process.env.BANKR_API_KEY || "",
    baseUrl: process.env.BANKR_BASE_URL || "https://api.bankr.bot",
  },

  privy: {
    appId: process.env.PRIVY_APP_ID || "",
    appSecret: process.env.PRIVY_APP_SECRET || "",
    /** The authorization key's private key (the `wallet-auth:...` value). */
    authorizationKey: process.env.PRIVY_AUTHORIZATION_KEY || "",
    walletId: process.env.PRIVY_TREASURY_WALLET_ID || "",
    /** Let Privy pay gas (needs app-pays sponsorship + credits in the dashboard). */
    sponsorGas: process.env.PRIVY_SPONSOR_GAS === "true",
    enabled: !!(
      process.env.PRIVY_APP_ID &&
      process.env.PRIVY_APP_SECRET &&
      process.env.PRIVY_AUTHORIZATION_KEY &&
      process.env.PRIVY_TREASURY_WALLET_ID
    ),
  },

  /**
   * Toden identity verification (basic KYC): a hosted link the merchant opens
   * on their phone (ID document + selfie + liveness). Set TODEN_SECRET_KEY to
   * turn it on; payouts then require a verified merchant. The workflow id
   * lives in toden.json (it is not a secret).
   * Use https://sandbox-api.toden.co with sandbox keys while testing.
   */
  toden: {
    baseUrl: (process.env.TODEN_API_URL || "https://api.toden.co").replace(/\/$/, ""),
    secretKey: process.env.TODEN_SECRET_KEY || "",
    workflowId: todenWorkflowId,
    webhookSecret: process.env.TODEN_WEBHOOK_SECRET || "",
    /** Previous webhook secret, accepted during a rotation. */
    webhookSecretPrevious: process.env.TODEN_WEBHOOK_SECRET_PREVIOUS || "",
    enabled: !!(process.env.TODEN_SECRET_KEY && todenWorkflowId),
  },

  /**
   * Paycrest: local money in (bank transfer or mobile money) and USDC out to the treasury on Base, per country.
   * Off until PAYCREST_API_KEY and PAYCREST_API_SECRET (the webhook signing secret) are both set.
   * Webhook URL to register in the Paycrest dashboard (Settings > Webhooks):
   *   https://api-pay.3rike.com/webhook/paycrest
   */
  paycrest: {
    baseUrl: (process.env.PAYCREST_API_URL || "https://api.paycrest.io/v2").replace(/\/$/, ""),
    apiKey: process.env.PAYCREST_API_KEY || "",
    apiSecret: process.env.PAYCREST_API_SECRET || "",
    /** Which fiat corridors to accept, comma-separated. Paycrest serves NGN, KES, UGX, TZS, GHS, RWF and ZMW. */
    currencies: (process.env.PAYCREST_CURRENCIES || "NGN,KES,UGX,TZS,GHS,RWF,ZMW").split(",").map((c) => c.trim().toUpperCase()).filter(Boolean),
    /** Smallest top-up we will start, in USD. Paycrest's own floor is about $0.50. Checked when the corridor's rate is known. */
    minUsd: Number(process.env.PAYCREST_MIN_USD || 1),
    enabled: !!(process.env.PAYCREST_API_KEY && process.env.PAYCREST_API_SECRET),
  },

  features: {
    /**
     * Global dry-run mode.
     * When true, KYC and transfer flows skip real third-party calls and
     * database side effects, returning mocked success responses.
     * KYC_DRY_RUN is still accepted as a legacy alias.
     */
    dryRun: process.env.DRY_RUN === "true" || process.env.KYC_DRY_RUN === "true",
    /**
     * Mobile money (Flutterwave) invoice collection. SWITCHED OFF for now, and no environment variable turns it
     * back on: new invoices are issued as crypto payments instead. The code is kept so it can be restored by
     * reading MOBILE_MONEY_ENABLED here again. Flutterwave webhooks stay live regardless, so charges already in
     * flight still settle.
     */
    mobileMoneyEnabled: false as boolean,
    /**
     * Merchant invoicing (/invoice, products, the invoice list, and paying someone else's invoice) is PAUSED for now:
     * users can add money to their own balance (a top-up is an invoice you pay yourself, and keeps working), and
     * that is the only way crypto comes in. No environment variable turns it back on; restore it by changing this
     * line. Payments already made to an existing invoice still settle.
     */
    invoicingEnabled: false as boolean,
    /**
     * The original Nigerian-banking features: BVN/NIN KYC, bank sub-accounts,
     * send-money-to-bank, airtime. OFF by default - the product now starts at
     * "set up your shop" and goes straight to invoicing. Set
     * LEGACY_BANKING_ENABLED=true to bring the old onboarding back.
     */
    legacyBanking: process.env.LEGACY_BANKING_ENABLED === "true",
    /**
     * Identity verification (BVN / NIN + OTP) through AutoRamp. OFF by
     * default: no identity number is requested or checked anywhere. Set
     * KYC_REQUIRED=true to turn the check back on - needed for bank
     * sub-accounts and send-money-to-bank (LEGACY_BANKING_ENABLED).
     */
    kycRequired: process.env.KYC_REQUIRED === "true",
  },

  logLevel: process.env.LOG_LEVEL || "debug",
  /** "json" (one object per line, for a log service) or "pretty" (a readable line). JSON by default in production. */
  logFormat: process.env.LOG_FORMAT || (process.env.NODE_ENV === "production" ? "json" : "pretty"),
  /** A scraper reads GET /metrics with this as a bearer token. Unset: the endpoint is off. A secret: env only. */
  metricsToken: process.env.METRICS_TOKEN || "",
  /**
   * The admin SERVICE (src/admin, started with `npm run start:admin`): a separate process from this API, with one login for
   * the people who run the app. The username, password hash and session secret are secrets, env only. Make the hash with
   * `npm run admin:hash -- "a long password"`; the session secret is any random 32+ characters. The service reads this
   * API's /metrics (metricsUrl, with METRICS_TOKEN), so the API itself carries no admin page.
   */
  admin: {
    username: process.env.ADMIN_USERNAME || "",
    passwordHash: process.env.ADMIN_PASSWORD_HASH || "",
    sessionSecret: process.env.ADMIN_SESSION_SECRET || "",
    /** Where the admin service reads the API's metrics, e.g. http://api:3000/metrics. */
    metricsUrl: process.env.ADMIN_METRICS_URL || "",
    port: parseInt(process.env.ADMIN_PORT || "4000", 10),
  },
  /** Include what people type in the "Incoming message" log line. Off by default: it is their financial questions. */
  logMessageText: process.env.LOG_MESSAGE_TEXT === "true",
} as const;
