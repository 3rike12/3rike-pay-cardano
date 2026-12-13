import { whatsapp } from "@/services/whatsapp";
import { autoramp } from "@/services/autoramp";
import {
  findOrCreateUser,
  getSession,
  updateSession,
  resetSession,
  createTransaction,
  updateTransaction,
  logWebhookEvent,
  prisma,
} from "@/services/database";
import { generateReference, generateTransactionReference, formatAmount, formatWalletLines, extractAmount, redactSensitiveText, redactPhone, parseTransferRequest, parseProductCreateRequest, parseInvoiceRequest, stripProductIntent, toRwandaPhone, parseAmountFromText, formatCurrency, currencyForCountry, MERCHANT_CURRENCIES } from "@/utils/helpers";
import { ledger } from "@/services/ledger";
import {
  chargeInvoice,
  createDraftInvoice,
  createProduct,
  expireStaleInvoices,
  TOPUP_ITEM_NAME,
  issueInvoice,
  humanizeChargeError,
  listInvoices,
  listPaidInvoices,
  listProducts,
  renderInvoiceSummary,
  scheduleInvoiceVerification,
} from "@/services/invoice";
import { formatUsdThreshold, fromUsd, toUsd } from "@/services/treasury";
import { createCryptoPayment, createDefaultCryptoPayment, scheduleCryptoVerification } from "@/services/cryptoInvoice";
import * as bankr from "@/services/bankr";
import { relay } from "@/services/relay";
import { quoteCashout, requestCashout } from "@/services/cashout";
import { getOrCreateVerificationSession, markKycPending } from "@/services/kyc";
import { requestWithdrawal, scheduleWithdrawalVerification } from "@/services/withdrawal";
import { checkLimits } from "@/rails/limits";
import { randomUUID } from "crypto";
import { createBillsBot } from "@/bot/bills";
import { createPurseBot } from "@/bot/purse";
import { createStockBot, label, sharesText } from "@/bot/stocks";
import { parseGiftWelcome } from "@/utils/stockNlu";
import { findUserByPhone, giftShares } from "@/services/stockGifts";
import { renderGiftCard } from "@/services/giftCard";
import { deliverGiftCard } from "@/services/giftDelivery";
import { claimPendingGifts, holdGift, type SettledGift } from "@/services/pendingGifts";
import { fetchStockInfo, renderChartPng, chartCaption } from "@/services/stockChart";
import { prismaWatchStore } from "@/services/stockWatch";
import { prismaBriefStore } from "@/services/stockBrief";
import { getStocks, type StockToken } from "@/services/stocks";
import { positions } from "@/services/positions";
import * as stockOrders from "@/services/stockOrders";
import { STOCK_CURRENCY, previewFund, fundStockWallet } from "@/services/stockWallet";
import { createConfiguredLlm } from "@/services/llm";
import { createIntentEngine } from "@/services/stockIntentModel";
import { renderResearch } from "@/services/stockResearch";
import { badgeLine, humanCheckEnabled, isVerifiedHuman, stocksAllowed, verifyLinkFor } from "@/services/concordium";
import { statsFor } from "@/services/priceHistory";
import { buildPortfolioFacts } from "@/services/portfolioContext";
import { buildPlans } from "@/services/planBuilder";
import { annotateImpact, loadFills, venuePriceUsd } from "@/services/researchContext";
import { getStockVenue } from "@/services/stockVenue";
import { askAgent } from "@/services/agent/stockAgent";
import { askAgentLangGraph } from "@/services/agent/lgAgent";
import { createChatModel } from "@/services/agent/chatModel";
import { createAgentMemory, type AgentMemory } from "@/services/agent/memory";
import { resolveAgentEngine } from "@/services/agent/engine";
import type { ToolDeps } from "@/services/agent/stockTools";
import { combineSources, createFinnhubSource, createApeWisdomSource, createGoogleNewsSource, createRedditSource, createYahooFinanceSource } from "@/services/researchSources";
import { incomingMessageFields } from "@/utils/requestLog";
import { createDailyLimiter } from "@/services/dailyLimit";
import { paymentQrPng } from "@/utils/qr";
import { createLogger } from "@/utils/logger";
import { config } from "@/config";
import { TRIGGERS, MESSAGES, FLOWS, LIMITS, KYC_STATUS, DRY_RUN_FLOWS, SESSION_STATE } from "@/config/constants";

const logger = createLogger("bot");

// The research assistant: an AI model that explains and suggests but never trades. Off without an API key.
const researchModel = createConfiguredLlm();
// Which agent answers research questions. LangGraph (the default) runs the agent with per-person conversation memory;
// STOCKS_AGENT_ENGINE=custom is the original hand-written loop. Both go through the same tool limits and answer checks.
const agentEngine = resolveAgentEngine(process.env.STOCKS_AGENT_ENGINE);
let langGraph: Promise<{ model: ReturnType<typeof createChatModel> | null; memory: AgentMemory }> | null = null;
const getLangGraph = () =>
  (langGraph ??= (async () => {
    const c = (config as any).llm ?? {};
    let model: ReturnType<typeof createChatModel> | null = null;
    if (c.apiKey) {
      try {
        model = createChatModel({ apiKey: c.apiKey, baseUrl: c.baseUrl, model: c.model, reasoningEffort: c.reasoningEffort || undefined });
      } catch (error: any) {
        logger.error("Could not set up the agent's model; the research assistant stays off", { error: error?.message });
      }
    }
    return { model, memory: await createAgentMemory({ connectionString: process.env.AGENT_DB_URL }) };
  })());

/**
 * At startup: begin connecting to the agent's memory database now (so the first question does not wait for it, and
 * the log says at boot which memory is in use), then each hour delete conversations idle for a day. A no-op unless the
 * LangGraph engine is on. Returns a stop function.
 */
export function startAgentMemoryMaintenance(): () => void {
  if (agentEngine !== "langgraph") return () => undefined;
  void getLangGraph().catch(() => undefined);
  const timer = setInterval(() => void getLangGraph().then(({ memory }) => memory.purgeIdle(24)).catch(() => undefined), 60 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

// Recent news and earnings, from several publishers: Finnhub (needs STOCKS_NEWS_API_KEY) plus free feeds (off with STOCKS_NEWS_FEEDS=false).
const newsSource = combineSources([
  ...((config as any).research?.newsApiKey ? [createFinnhubSource({ apiKey: (config as any).research.newsApiKey, baseUrl: (config as any).research.newsBaseUrl })] : []),
  ...((config as any).research?.redditClientId ? [createRedditSource({ clientId: (config as any).research.redditClientId, clientSecret: (config as any).research.redditClientSecret })] : []),
  ...((config as any).research?.newsFeeds === true ? [createApeWisdomSource()] : []),
  ...((config as any).research?.newsFeeds === true ? [createYahooFinanceSource(), createGoogleNewsSource()] : []),
]);
// Reading what people mean costs a model call per message, so it has its own generous daily cap per person.
const intentLimiter = createDailyLimiter(500, { name: "intent" });
const intentEngine = createIntentEngine(researchModel);
const researchLimiter = createDailyLimiter(config.llm?.dailyLimit ?? 20, { name: "research" });

/** The stock each person last talked about, for half an hour: "why is it up?" needs to know which. */
const recentStocks = (() => {
  const TTL_MS = 30 * 60_000;
  const MAX = 2000;
  const m = new Map<string, { address: string; at: number }>();
  return {
    get(userId: string): string | null {
      const v = m.get(userId);
      if (!v) return null;
      if (Date.now() - v.at > TTL_MS) {
        m.delete(userId);
        return null;
      }
      return v.address;
    },
    set(userId: string, address: string) {
      if (m.size >= MAX && !m.has(userId)) m.delete(m.keys().next().value as string); // oldest first
      m.set(userId, { address, at: Date.now() });
    },
  };
})();

// The agent's tools, built for one person: who they are is fixed here and the model never supplies it.
function toolDepsFor(userId: string, currency: string): ToolDeps {
  const portfolio = async () => {
    const allStocks = await getStocks();
    const [fills, held] = await Promise.all([loadFills(userId).catch(() => []), positions.list(userId)]);
    const holdings = held.map((h) => ({ token: allStocks.find((t) => t.address === h.tokenAddress), units: h.units })).filter((h): h is { token: StockToken; units: bigint } => !!h.token);
    return buildPortfolioFacts({ holdings, fills, recurring: [], tokenPriceUsd: venuePriceUsd(getStockVenue()) });
  };
  return {
    currency,
    stocks: () => getStocks(),
    source: newsSource,
    priceStats: (address) => statsFor(address).catch(() => null),
    ...(bankr.isBankrEnabled() ? { marketContext: (ticker: string, name: string) => bankr.marketContext(ticker, name) } : {}),
    portfolio,
    minOrder: Math.ceil(fromUsd(config.stocks.minOrderUsd, currency)),
    plans: async ({ budget, candidates }) => {
      const held = await portfolio().catch(() => null);
      const stats = await Promise.all(candidates.map((t) => statsFor(t.address).catch(() => null)));
      const built = buildPlans({
        budget,
        minOrder: Math.ceil(fromUsd(config.stocks.minOrderUsd, currency)),
        candidates: candidates.map((t, i) => ({
          ticker: t.ticker,
          volatility: stats[i]?.volatility ?? "unknown",
          currentWeightPercent: held?.positions.find((p) => p.ticker === t.ticker)?.weightPercent ?? null,
        })),
      });
      return annotateImpact(built, candidates, toUsd(1, currency), getStockVenue());
    },
  };
}

// Naira T-bills (testnet proof of concept): answers only messages that clearly name a T-bill or a loan against one.
const billsBot = createBillsBot({ send: (phone, text) => whatsapp.sendTextMessage(phone, text) });
const purseBot = createPurseBot({ send: (phone, text) => whatsapp.sendTextMessage(phone, text) });

// Stocks: plain-language buying, selling and looking, with a confirm step before anything is charged.
const stockBot = createStockBot({
  gate: async (user) =>
    (await stocksAllowed(user.id).catch(() => true))
      ? null
      : "Before you buy stocks, please confirm you're an adult. It takes a minute with the Concordium ID app: send *verify me*.",
  // Over the cap the pattern parser takes over (undefined = "could not decide").
  understand: intentEngine ? async (text, ctx) => ((await intentLimiter.allow(ctx.userId)) ? intentEngine(text, ctx) : undefined) : null,
  send: (phone, text) => whatsapp.sendTextMessage(phone, text),
  sendButtons: (phone, body, buttons) => whatsapp.sendButtonsMessage(phone, body, buttons),
  stocks: () => getStocks(),
  setSession: (userId, data) => updateSession(userId, SESSION_STATE.STOCK_CONFIRM, data),
  resetSession: (userId) => resetSession(userId),
  // Stocks have their own wallet, in dollars. The business wallet (invoices, top-ups) stays in the person's own currency.
  currencyFor: () => STOCK_CURRENCY,
  businessCurrencyFor: (user) => merchantCurrency(user),
  money: (amount, currency) => (currency === "USD" ? `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : formatCurrency(amount, currency)),
  convert: (amount, from, to) => fromUsd(toUsd(amount, from), to),
  balanceOf: (userId, currency) => ledger.getBalance(userId, currency),
  wallet: { previewFund, fund: fundStockWallet },
  deposit: (phone, user, usd) => issueTopUp(phone, user, usd, STOCK_CURRENCY),
  orders: stockOrders,
  gift: { findUser: findUserByPhone, give: giftShares, hold: holdGift },
  // Free-form picture within a day of their last message to us, the approved template otherwise (first-timers).
  giftCard: async (phone, card, caption) =>
    deliverGiftCard(whatsapp, {
      phone,
      png: renderGiftCard(card),
      caption,
      templateName: process.env.WHATSAPP_GIFT_TEMPLATE || "gift_stocks_new_members",
      templateParams: [card.from ?? "Someone", card.shares, card.company],
    }),
  positions,
  recent: {
    get: (userId) => recentStocks.get(userId),
    set: (userId, address) => recentStocks.set(userId, address),
  },
  market: {
    quote: async (ticker) => {
      const q = await newsSource?.quote?.(ticker);
      return q ? { price: q.price, changePercent: q.changePercent, asOf: q.asOf } : null;
    },
  },
  costs: async (userId) => {
    const facts = await toolDepsFor(userId, "USD").portfolio();
    const out: Record<string, number> = {};
    for (const p of facts.positions) if (p.costUsd !== null) out[p.ticker] = p.costUsd;
    return out;
  },
  watch: {
    list: (userId) => prismaWatchStore.list(userId),
    add: (p) => prismaWatchStore.upsert({ userId: p.userId, tokenAddress: p.token.address, ticker: p.token.ticker, thresholdPct: p.thresholdPct, refPrice: p.refPrice }),
    remove: (userId, tokenAddress) => prismaWatchStore.remove(userId, tokenAddress),
    price: async (ticker) => (await fetchStockInfo(ticker))?.price ?? null,
  },
  brief: { set: (userId, on) => prismaBriefStore.set(userId, on) },
  chart: {
    // A one-month price picture with the headline numbers. Falls back to the caption alone, or to nothing.
    async send(phone, ticker, name) {
      const info = await fetchStockInfo(ticker);
      if (!info) return false;
      const caption = chartCaption(info, name);
      const png = await renderChartPng(info);
      if (png) {
        try {
          const mediaId = await whatsapp.uploadMedia(png, "image/png", `${ticker}.png`);
          if (await whatsapp.sendImageMessage(phone, mediaId, caption)) return true;
        } catch {
          // fall through to words
        }
      }
      return !!(await whatsapp.sendTextMessage(phone, caption));
    },
  },
  research: {
    async ask({ userId, question, stocks, budget, currency, named = true }) {
      if (!researchModel) return { kind: "off" };
      if (!(await researchLimiter.allow(userId))) return { kind: "limit" };
      const tickers = stocks.map((t) => t.ticker);
      const request = {
        userId,
        question,
        hints: { ...(tickers.length ? (named ? { tickers } : { available: tickers }) : {}), ...(budget ? { budget } : {}) },
        deps: toolDepsFor(userId, currency),
      };
      const answer = agentEngine === "langgraph" ? await askAgentLangGraph(await getLangGraph(), request) : await askAgent(researchModel, request);
      if (answer.kind === "ok") {
        const badge = await badgeLine().catch(() => "");
        return { kind: "text", text: renderResearch(answer, answer.news, (answer as any).cited) + (badge ? `\n${badge}` : ""), suggestions: answer.suggestions };
      }
      if (answer.kind === "fallback") return { kind: "text", text: answer.text };
      return { kind: "off" };
    },
  },
  newId: () => randomUUID(),
  now: () => Date.now(),
});

/** Send a plain message to a person by user id. Used by the background price alerts. */
export async function sendStockAlert(userId: string, text: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.phone) throw new Error("No phone number for that user");
  await whatsapp.sendTextMessage(user.phone, text);
}

// An order that finishes after the person's own confirmation (a slow venue) is announced to them here,
// once, by whoever resolved it.
stockOrders.setOrderListener(async (order) => {
  const [user, stocks] = await Promise.all([prisma.user.findUnique({ where: { id: order.userId } }), getStocks().catch(() => [])]);
  if (!user?.phone) return;
  const message = stockBot.settledMessage(order, stocks.find((s) => s.address === order.tokenAddress));
  if (message) await whatsapp.sendTextMessage(user.phone, message);
});

type FlowData = Record<string, unknown>;

// ============================================
// Dry-run helpers
// ============================================
function resolveDryRunFlow(input: string): string | undefined {
  switch (input) {
    case "kyc":
    case "onboarding":
    case "kyc_onboarding":
      return DRY_RUN_FLOWS.KYC_ONBOARDING;
    case "send":
    case SESSION_STATE.SEND_MONEY:
    case "transfer":
      return DRY_RUN_FLOWS.SEND_MONEY;
    case "airtime":
    case "buy_airtime":
      return DRY_RUN_FLOWS.BUY_AIRTIME;
    default:
      return undefined;
  }
}

async function startDryRunTransferFlow(phone: string, user: any) {
  const dryTransfer = {
    amount: 5000,
    bankCode: "090267",
    bankName: "Kuda MFB",
    accountNumber: "1234567890",
    accountName: "Dry Run Recipient",
  };
  await updateSession(user.id, SESSION_STATE.CONFIRM_TRANSFER, { ...dryTransfer });
  return whatsapp.sendButtonsMessage(
    phone,
    MESSAGES.SEND_MONEY.CONFIRM(
      formatAmount(dryTransfer.amount),
      dryTransfer.bankName,
      dryTransfer.accountNumber,
      dryTransfer.accountName
    ),
    [
      { id: "confirm_transfer_yes", title: "Yes" },
      { id: "cancel", title: "No" },
    ]
  );
}

// ============================================
// Build bank list rows (live from AutoRamp)
// ============================================

// WhatsApp interactive list limits - a message breaching any of these is
// rejected outright. See developers.facebook.com interactive-list-messages.
const LIST_MAX_ROWS = 10;
const LIST_MAX_TITLE = 24;
const LIST_MAX_DESCRIPTION = 72;

/** Wrong codes happen; a typo shouldn't force the user to re-enter their BVN. */
const KYC_OTP_MAX_ATTEMPTS = 3;

/**
 * States where the user's message body is a secret (BVN, one-time code).
 *
 * Logs get shipped, tailed and pasted into tickets, so these must never be
 * written out verbatim - a BVN is the single most sensitive identifier a
 * Nigerian user has.
 */
const SENSITIVE_STATES = new Set(["kyc_verify", "kyc_otp", SESSION_STATE.KYC_FLOW]);

function redactForLog(state: string, text: string): string {
  if (SENSITIVE_STATES.has(state)) return `[redacted ${text.trim().length} chars]`;
  // Catch a BVN typed outside those states too.
  return redactSensitiveText(text);
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max - 1) + "…";
}

/** "Chibuikem", or "there" when we don't know their name. Never blank. */
function displayNameOf(user: any, fallback = "there"): string {
  return (user.name || fallback).trim() || "there";
}

/** Typed trigger-list check (TRIGGERS entries are readonly tuples). */
function matchesTrigger(list: readonly string[], value: string): boolean {
  return list.includes(value);
}

/**
 * Find banks matching what the user typed.
 *
 * AutoRamp returns ~360 banks, far past the 10-row list cap, so the whole set
 * can never be shown at once - the user searches instead. Exact and
 * starts-with matches rank above substring ones so "gtb" surfaces GTBank
 * rather than an unrelated bank that merely contains the letters.
 */
async function searchBanks(
  query: string
): Promise<Array<{ code: string; name: string }>> {
  const banks = await autoramp.listBanks();
  const source = banks.length
    ? banks.map((b: any) => ({
        // Provider bank directories vary in which field carries the NIP code.
        // Prefer explicit NIP fields when present; SafeHaven name enquiry
        // needs the NIP institution code (for Kuda, 090267).
        code: String(b.nipCode || b.nip_code || b.code || b.bankCode || ""),
        name: String(b.name || b.bankName || b.code || b.bankCode || ""),
      }))
    : MESSAGES.BANKS.FALLBACK.map((b) => ({ code: b.code, name: b.title }));

  const q = query.trim().toLowerCase();
  if (!q) return [];

  // AutoRamp codes are 6-digit NIP institution codes (GTBank = 000013), not
  // the legacy 3-digit CBN ones. Pad so someone dropping leading zeros still
  // matches; a legacy code simply won't hit and falls through to name search.
  if (/^\d{1,6}$/.test(q)) {
    const padded = q.padStart(6, "0");
    const byCode = source.filter((b) => b.code === q || b.code === padded);
    if (byCode.length) return byCode;
  }

  return source
    .map((b) => {
      const name = b.name.toLowerCase();
      let rank = -1;
      if (name === q) rank = 0;
      else if (name.startsWith(q)) rank = 1;
      else if (name.includes(q)) rank = 2;
      return { ...b, rank };
    })
    .filter((b) => b.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .map(({ code, name }) => ({ code, name }));
}

function bankResultsToSections(banks: Array<{ code: string; name: string }>) {
  return [
    {
      title: "Matching Banks",
      rows: banks.slice(0, LIST_MAX_ROWS).map((b) => ({
        id: `bank_${b.code}`,
        title: truncate(b.name, LIST_MAX_TITLE),
        description: truncate(b.name.length > LIST_MAX_TITLE ? b.name : `Code ${b.code}`, LIST_MAX_DESCRIPTION),
      })),
    },
  ];
}

// ============================================
// Slash commands
// ============================================

async function startSendMoneyCommand(phone: string, user: any) {
  if (!user.bankAccount?.accountNumber) {
    return startKyc(phone, user);
  }
  await updateSession(user.id, SESSION_STATE.SEND_MONEY, {});
  return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.PROMPT_AMOUNT);
}

// ============================================
// Merchant catalogue (products)
// ============================================

async function saveProduct(phone: string, user: any, name: string, price: number) {
  try {
    const product = await createProduct({
      merchantId: user.id,
      name,
      price,
      currency: merchantCurrency(user),
    });
    await resetSession(user.id);
    return whatsapp.sendTextMessage(
      phone,
      MESSAGES.BUSINESS.PRODUCT.CREATED(product.name, formatCurrency(product.price, product.currency))
    );
  } catch (error: any) {
    logger.error("Failed to create product", { userId: user.id, error: error.message });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.ERROR);
  }
}

/** Bullet list of a saved profile - the same shape the save confirmation uses. */
function businessDetails(business: {
  name: string;
  phone?: string | null;
  email?: string | null;
  registrationNumber?: string | null;
}) {
  return [
    `• *${business.name}*`,
    ...(business.phone ? [`• ${business.phone}`] : []),
    ...(business.email ? [`• ${business.email}`] : []),
    ...(business.registrationNumber ? [`• RDB: ${business.registrationNumber}`] : []),
  ].join("\n");
}

/**
 * Send the business-profile Flow invite with `body` as the copy. The Flow
 * only works once its id is configured in src/config/flows.json - without
 * one Meta rejects the request, so tell the merchant instead of sending a
 * broken button. Returns false when the form did not open, so callers know
 * setup never started.
 */
async function openBusinessSetup(phone: string, user: any, body: string): Promise<boolean> {
  const flowId = FLOWS.BUSINESS;
  if (!flowId) {
    logger.warn("Business Flow id not configured", { phone: redactPhone(phone) });
    await whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PROFILE.NOT_AVAILABLE);
    return false;
  }

  const sent = await whatsapp.sendFlowMessage(
    phone,
    body,
    flowId,
    MESSAGES.BUSINESS.PROFILE.CTA,
    user.id,
    "BUSINESS_DETAILS"
  );

  if (!sent) {
    await whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PROFILE.FAILED);
    return false;
  }
  return true;
}

/**
 * /business and the main-menu "Business Profile" row. A merchant who already
 * saved a profile is shown that profile (with a button to change it);
 * anyone who has not set up yet is walked into the form.
 */
async function handleBusinessCommand(phone: string, user: any) {
  if (user.business) {
    return whatsapp.sendButtonsMessage(
      phone,
      MESSAGES.BUSINESS.PROFILE.VIEW(businessDetails(user.business)),
      [
        { id: "business_update", title: MESSAGES.BUSINESS.PROFILE.UPDATE },
        { id: "btn_menu", title: "Main Menu" },
      ]
    );
  }

  return openBusinessSetup(phone, user, MESSAGES.BUSINESS.PROFILE.OPEN);
}

/**
 * /product [name] [price] - also the entry point for the main-menu
 * "Add Product" row and the "product" trigger in idle.
 */
async function handleProductCommand(phone: string, user: any, args: string) {
  if (invoicingPaused()) return sayInvoicingPaused(phone, user);
  const input = args.trim();

  const parsed = input ? parseProductCreateRequest(input, false) : null;
  if (parsed) {
    return saveProduct(phone, user, parsed.name, parsed.price);
  }

  // No price yet: anything left after removing the intent phrase is the name.
  const name = stripProductIntent(input);
  if (!name) {
    await updateSession(user.id, SESSION_STATE.PRODUCT_CREATE, { step: "name" });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.PROMPT_NAME);
  }

  await updateSession(user.id, SESSION_STATE.PRODUCT_CREATE, { step: "price", name });
  return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.PROMPT_PRICE(name));
}

async function handleListProducts(phone: string, user: any) {
  if (invoicingPaused()) return sayInvoicingPaused(phone, user);
  try {
    const products = await listProducts(user.id);
    if (products.length === 0) {
      return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.LIST_EMPTY);
    }
    const body = products
      .map((p, i) => `${i + 1}. ${p.name} - ${formatCurrency(p.price, p.currency)}`)
      .join("\n");
    return whatsapp.sendTextMessage(
      phone,
      `${MESSAGES.BUSINESS.PRODUCT.LIST_HEADER}\n${body}${MESSAGES.BUSINESS.PRODUCT.LIST_FOOTER}`
    );
  } catch (error: any) {
    logger.error("Failed to list products", { userId: user.id, error: error.message });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.ERROR);
  }
}

// ============================================
// Invoice list - paged, so a merchant never gets one huge message
// ============================================

/** Rows per list message: 9 invoices + an optional "Next page" row = 10. */
const INVOICES_PAGE_SIZE = 9;

const INVOICE_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  sent: "Unpaid",
  pending_payment: "Unpaid",
  paid: "Paid",
  expired: "Expired",
  failed: "Failed",
  cancelled: "Cancelled",
};

function invoiceStatusLabel(status: string): string {
  return INVOICE_STATUS_LABELS[status] || status;
}

/** Compact line for a list row: "2 x waters, 1 x soda". */
function invoiceItemsLabel(items: unknown): string {
  const list = Array.isArray(items) ? (items as InvoiceLine[]) : [];
  const label = list.map((item) => `${item.qty} x ${item.name}`).join(", ");
  return label.length > 48 ? `${label.slice(0, 47)}…` : label;
}

async function handleInvoicesList(phone: string, user: any, offset: number) {
  if (invoicingPaused()) return sayInvoicingPaused(phone, user);
  try {
    // One extra row: if it comes back we know there is a next page without
    // having to count the whole table.
    const page = await listInvoices(user.id, {
      limit: INVOICES_PAGE_SIZE + 1,
      offset,
    });

    const invoices = page.items.slice(0, INVOICES_PAGE_SIZE);
    const hasMore = page.items.length > INVOICES_PAGE_SIZE;

    if (invoices.length === 0) {
      return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICES.LIST_EMPTY);
    }

    const rows = invoices.map((invoice) => ({
      id: `invoice:${invoice.id}`,
      title: `${formatCurrency(invoice.amount, invoice.currency)} · ${invoiceStatusLabel(
        invoice.status
      )}`.slice(0, 24),
      description: [invoiceItemsLabel(invoice.items), invoice.buyerPhone]
        .filter(Boolean)
        .join(" · "),
    }));

    if (hasMore) {
      rows.push({
        id: `invoices:${offset + INVOICES_PAGE_SIZE}`,
        title: MESSAGES.BUSINESS.INVOICES.NEXT_PAGE_TITLE,
        description: MESSAGES.BUSINESS.INVOICES.NEXT_PAGE_DESC,
      });
    }

    const body =
      `${MESSAGES.BUSINESS.INVOICES.LIST_HEADER}\n` +
      `Showing ${offset + 1}-${offset + invoices.length} of ${page.total}\n\n` +
      `Tap a row to see the full invoice.`;

    return whatsapp.sendListMessage(
      phone,
      body,
      MESSAGES.BUSINESS.INVOICES.LIST_BUTTON,
      [{ title: MESSAGES.BUSINESS.INVOICES.LIST_SECTION, rows }]
    );
  } catch (error: any) {
    logger.error("Failed to list invoices", { userId: user.id, error: error.message });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICES.ERROR);
  }
}

async function handleInvoiceDetail(phone: string, user: any, invoiceId: string) {
  if (invoicingPaused()) return sayInvoicingPaused(phone, user);
  try {
    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, merchantId: user.id },
    });
    if (!invoice) {
      return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICES.NOT_FOUND);
    }
    const open = ["sent", "pending_payment"].includes(invoice.status);
    const baseUrl = config.app?.baseUrl;
    const payUrl = open && baseUrl ? `${baseUrl}/pay/${invoice.reference}` : null;
    return whatsapp.sendTextMessage(phone, renderInvoiceSummary(invoice, { payUrl }));
  } catch (error: any) {
    logger.error("Failed to load invoice detail", { userId: user.id, error: error.message });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICES.ERROR);
  }
}

// ============================================
// Invoice / payment request
// ============================================

type InvoiceLine = { name: string; qty: number; unitPrice: number | null };

type InvoiceDraft = {
  items: InvoiceLine[];
  buyerPhone: string | null;
  priceIndex?: number;
  draftId?: string;
};

/** Price for an item name from the merchant's own catalogue, else null. */
async function lookupProductPrice(merchantId: string, name: string): Promise<number | null> {
  try {
    const products = await listProducts(merchantId);
    const normalize = (value: string) => value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .trim()
      .replace(/\s+/g, " ");
    const needle = normalize(name);
    const exact = products.find((product) => normalize(product.name) === needle);
    if (exact) return exact.price;

    // Allow simple variants such as "waters" for a catalog item named
    // "water", but only use a partial match when it identifies one product.
    const matches = products.filter((product) => {
      const candidate = normalize(product.name);
      return candidate.includes(needle) || needle.includes(candidate);
    });
    return matches.length === 1 ? matches[0].price : null;
  } catch {
    return null;
  }
}

/**
 * Walk a draft through the missing pieces: prices (from the catalogue, one
 * question each when unknown), then the buyer's number, then confirmation.
 */
async function advanceInvoice(phone: string, user: any, draft: InvoiceDraft) {
  for (let i = 0; i < draft.items.length; i++) {
    if (draft.items[i].unitPrice !== null && draft.items[i].unitPrice !== undefined) continue;

    const price = await lookupProductPrice(user.id, draft.items[i].name);
    if (price === null) {
      await updateSession(user.id, SESSION_STATE.INVOICE_PRICE, { ...draft, priceIndex: i });
      return whatsapp.sendTextMessage(
        phone,
        MESSAGES.BUSINESS.INVOICE.PROMPT_PRICE(draft.items[i].name)
      );
    }
    draft.items[i].unitPrice = price;
  }

  // Only mobile money needs the customer's number (to push the prompt). A
  // crypto payment link needs nobody's phone, so don't ask for it.
  if (!draft.buyerPhone && config.features.mobileMoneyEnabled) {
    await updateSession(user.id, SESSION_STATE.INVOICE_PHONE, draft);
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICE.PROMPT_PHONE);
  }

  return showInvoiceConfirm(phone, user, draft);
}

async function showInvoiceConfirm(phone: string, user: any, draft: InvoiceDraft) {
  const total = draft.items.reduce((sum, item) => sum + item.qty * (item.unitPrice || 0), 0);
  const currency = merchantCurrency(user);
  const lines = draft.items
    .map((item) => `- ${item.qty} x ${item.name}: ${formatCurrency(item.qty * (item.unitPrice || 0), currency)}`)
    .join("\n");

  await updateSession(user.id, SESSION_STATE.INVOICE_CONFIRM, draft);
  // Same shape as the transfer confirm: a Yes/No reply beats making people
  // type it. Typed "yes"/"cancel" still works in handleInvoiceConfirm.
  return whatsapp.sendButtonsMessage(
    phone,
    `*Confirm invoice*\n\n${lines}\n\n*Total: ${formatCurrency(total, currency)}*` +
      (draft.buyerPhone ? `\nBuyer: ${draft.buyerPhone}` : "") +
      (config.features.mobileMoneyEnabled
        ? MESSAGES.BUSINESS.INVOICE.CONFIRM_HINT
        : MESSAGES.BUSINESS.INVOICE.CONFIRM_HINT_LINK),
    [
      { id: "confirm_invoice", title: "Yes" },
      { id: "cancel_invoice", title: "No" },
    ]
  );
}

/**
 * Crypto path for a confirmed draft: quote a deposit address through NEAR
 * Intents and hand the merchant the address + exact amount to forward.
 * `choice` may carry a token, e.g. "crypto usdt arb"; default is the
 * configured origin asset (USDCx on Cardano).
 */
async function issueCryptoInvoice(phone: string, user: any, draft: InvoiceDraft, choice: string) {
  try {
    const [, sym, chain] = choice.split(/\s+/);
    let originAsset: string | undefined;
    let originLabel: string | undefined;
    if (sym) {
      const token = await relay.resolveOriginAsset(sym, chain);
      if (!token) {
        return whatsapp.sendTextMessage(
          phone,
          `I can't take ${sym.toUpperCase()}${chain ? ` on ${chain}` : ""}. Try e.g. *crypto usdc base*, *crypto usdt arb* or *crypto eth arb*.`
        );
      }
      originAsset = token.assetId;
      originLabel = `${token.symbol} on ${token.blockchain}`;
    }

    let draftId = draft.draftId;
    if (!draftId) {
      const created = await createDraftInvoice({
        merchantId: user.id,
        buyerPhone: draft.buyerPhone || "",
        currency: merchantCurrency(user),
        items: draft.items.map((i) => ({ name: i.name, qty: i.qty, unitPrice: Number(i.unitPrice || 0) })),
      });
      draftId = created.id;
      await updateSession(user.id, SESSION_STATE.INVOICE_CONFIRM, { ...draft, draftId });
    }

    // Default path when a public URL is configured: hand the merchant a pay
    // link. The buyer picks their own chain/token on the page, which is what
    // creates the deposit address - so nothing is quoted yet.
    if (!sym && config.app.baseUrl) {
      const issued = await issueInvoice(draftId, user.id);
      if (!issued) throw new Error("Invoice not found.");
      await resetSession(user.id);

      // Initiate the payment now (default: USDCx on Cardano) so the customer finds
      // it ready when they open the link. Best effort: the page requests one
      // itself if this fails or the customer picks something else.
      try {
        await createDefaultCryptoPayment(user.id, draftId);
        scheduleCryptoVerification(issued.reference);
      } catch (error: any) {
        logger.warn("Could not pre-create the default crypto payment", {
          reference: issued.reference,
          error: error?.message,
        });
      }

      const payUrl = `${config.app.baseUrl}/pay/${issued.reference}`;
      const sent = await whatsapp.sendTextMessage(
        phone,
        `*Payment request ready*\n\n${renderInvoiceSummary(issued as any)}\n\n` +
          `Send this link to your customer, or show them the QR code below:\n${payUrl}\n\n` +
          `They can pay from any chain or token they hold. We'll message you when it's paid.`
      );

      // A scannable QR of the pay link, for paying in person. Best effort: the
      // link above already works, so a failed image never fails the invoice.
      try {
        const png = await paymentQrPng(payUrl);
        const mediaId = await whatsapp.uploadMedia(png, "image/png", `invoice-${issued.reference}.png`);
        await whatsapp.sendImageMessage(phone, mediaId, "Customer scans this to pay");
      } catch (error: any) {
        logger.warn("Could not send the pay-link QR", { reference: issued.reference, error: error?.message });
      }
      return sent;
    }

    const result = await createCryptoPayment({
      merchantId: user.id,
      invoiceId: draftId,
      originAsset,
      originLabel,
    });
    scheduleCryptoVerification(result.reference);
    await resetSession(user.id);

    const label = result.originLabel || "USDCx on Cardano";
    return whatsapp.sendTextMessage(
      phone,
      `*Crypto payment request*\n\n${renderInvoiceSummary(result.invoice as any)}\n\n` +
        `Ask the buyer to send *exactly ${result.amountInFormatted ?? result.amountIn} ${label}* to:\n` +
        `${result.depositAddress}` +
        (result.depositMemo ? `\nMemo: ${result.depositMemo}` : "") +
        `\n\nOnly send on the ${label.split(" on ")[1] ?? "base"} network. We'll message you when it lands.`
    );
  } catch (error: any) {
    logger.error("Failed to issue crypto invoice", { userId: user.id, error: error.message });
    return sendInvoiceRetryButtons(phone, MESSAGES.BUSINESS.INVOICE.ERROR(error.message));
  }
}

/**
 * /invoice [items...] - entry point for the command, the main-menu row and
 * the "invoice" trigger in idle.
 */
/** The "what is it for?" prompt: no mention of a customer number unless mobile money needs one. */
function invoiceItemsPrompt(): string {
  return config.features.mobileMoneyEnabled
    ? MESSAGES.BUSINESS.INVOICE.PROMPT_ITEMS
    : MESSAGES.BUSINESS.INVOICE.PROMPT_ITEMS_LINK;
}

/** The help text, without the invoice, product and payments-received commands while invoicing is paused. */
function helpText(): string {
  const base = MESSAGES.HELP.TEXT;
  if (!invoicingPaused()) return base;
  const lines = base.split("\n").filter((l) => !/^•\s*\/(invoice|invoices|product|products|payments)\b/.test(l));
  const how = lines.findIndex((l) => l.startsWith("*How it works:*"));
  const head = how >= 0 ? lines.slice(0, how) : lines;
  return head.join("\n").trimEnd() + "\n\n*How it works:*\nAdd money to your balance with /topup, then buy and track stocks with /stocks.";
}

/** The "I didn't catch that" hint, without the invoice and product suggestions while invoicing is paused. */
function unknownText(): string {
  const base = MESSAGES.HELP.UNKNOWN_TEXT;
  if (!invoicingPaused()) return base;
  return base.split("\n").filter((l) => !/^•\s*\/(invoice|product)\b/.test(l)).join("\n");
}

/** Invoicing is paused: top-ups still work, invoices and products do not. See features.invoicingEnabled. */
const invoicingPaused = () => !(config as any).features?.invoicingEnabled;
const INVOICING_PAUSED_TEXT = "Invoicing is paused for now. You can add money to your balance any time: send */topup*.";
async function sayInvoicingPaused(phone: string, user?: any) {
  if (user?.id) await resetSession(user.id).catch(() => undefined); // nobody is left halfway through an invoice
  return whatsapp.sendTextMessage(phone, INVOICING_PAUSED_TEXT);
}

async function handleInvoiceCommand(phone: string, user: any, args: string) {
  if (invoicingPaused()) return sayInvoicingPaused(phone, user);
  await expireStaleInvoices(user.id).catch(() => {});

  // An invoice carries the shop's details, so a merchant with no profile is
  // walked into setup first instead of being asked what to charge for.
  if (!user.business) {
    return openBusinessSetup(phone, user, MESSAGES.BUSINESS.PROFILE.REQUIRED);
  }

  const input = args.trim();
  if (input) {
    const parsed = parseInvoiceRequest(input, false);
    if (parsed) {
      return advanceInvoice(phone, user, {
        items: parsed.items,
        buyerPhone: parsed.buyerPhone,
      });
    }
  }

  await updateSession(user.id, SESSION_STATE.INVOICE_ITEMS, {});
  return whatsapp.sendTextMessage(phone, invoiceItemsPrompt());
}

/**
 * Yes/Cancel buttons for anything said while the invoice sits in the
 * confirm state - a tap retries the charge (or cancels) instead of
 * making people type the reply.
 */
function sendInvoiceRetryButtons(phone: string, body: string) {
  return whatsapp.sendButtonsMessage(phone, body, [
    { id: "confirm_invoice", title: "Yes" },
    { id: "cancel_invoice", title: "Cancel" },
  ]);
}

/**
 * Fire the charge for a confirmed draft. The draft invoice is created before
 * the charge (and reused on retry) so a failed charge never leaves a
 * half-built second invoice behind.
 */
async function issueAndCharge(phone: string, user: any, draft: InvoiceDraft) {
  try {
    let draftId = draft.draftId;
    if (!draftId) {
      const created = await createDraftInvoice({
        merchantId: user.id,
        buyerPhone: draft.buyerPhone || "",
        currency: merchantCurrency(user),
        items: draft.items.map((i) => ({
          name: i.name,
          qty: i.qty,
          unitPrice: Number(i.unitPrice || 0),
        })),
      });
      draftId = created.id;
      await updateSession(user.id, SESSION_STATE.INVOICE_CONFIRM, { ...draft, draftId });
    }

    const result = await chargeInvoice({ merchantId: user.id, invoiceId: draftId });
    // Webhook first, verify-poll as the fallback if it never arrives.
    scheduleInvoiceVerification(result.txRef);

    await resetSession(user.id);

    const summary = renderInvoiceSummary(result.invoice as any);
    const tail = result.paymentNote
      ? MESSAGES.BUSINESS.INVOICE.ISSUED_PUSH
      : result.paymentUrl
        ? MESSAGES.BUSINESS.INVOICE.ISSUED
        : "";
    const body = tail
      ? `*Payment request issued*\n\n${summary}\n\n${tail}`
      : `*Payment request issued*\n\n${summary}`;

    // The merchant is the only one messaged: the summary carries the
    // fallback link for them to forward to the customer.
    return whatsapp.sendTextMessage(phone, body);
  } catch (error: any) {
    logger.error("Failed to issue invoice", {
      userId: user.id,
      error: error.message,
    });
    // Stay in the confirm state: the draft is saved, the Yes button (or a
    // typed "yes") retries it.
    return sendInvoiceRetryButtons(
      phone,
      MESSAGES.BUSINESS.INVOICE.ERROR(humanizeChargeError(error))
    );
  }
}

/**
 * Hashtable of slash commands. Keys are the command token with `/`, `_` and
 * `-` stripped (so /check_balance, /check-balance and /balance all map to the
 * same entry). Values are handlers; the dispatcher resets the session first.
 * Handlers may take the rest of the message as `args`.
 */
type SlashHandler = (phone: string, user: any, args?: string) => Promise<unknown>;

/**
 * /withdraw <amount> [currency] <token> [chain] <address>
 *   /withdraw 50000 usdc base 0xabc...      (spends the merchant's RWF)
 *   /withdraw 20 usd usdt arb 0xabc...      (spends their USD wallet)
 * The merchant just sees a payout; the swap behind it is not mentioned.
 */
async function handleWithdrawCommand(phone: string, user: any, args = "") {
  if (await requireVerifiedForPayout(phone, user)) return true;
  const usage =
    "To withdraw, send:\n*withdraw <amount> <token> <network> <wallet address>*\n" +
    "e.g. *withdraw 50000 usdcx cardano addr1…*";
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const amount = Number((parts.shift() || "").replace(/,/g, ""));
  const address = parts.pop() || "";
  if (!Number.isFinite(amount) || amount <= 0 || parts.length === 0) {
    return whatsapp.sendTextMessage(phone, usage);
  }

  // An optional 3-letter fiat code right after the amount picks the wallet.
  let currency = merchantCurrency(user);
  if (/^[a-z]{3}$/i.test(parts[0]) && ["USD", "NGN", "KES", "TZS"].includes(parts[0].toUpperCase())) {
    currency = parts.shift()!.toUpperCase();
  }
  const [symbol, chain] = parts;
  if (!symbol) return whatsapp.sendTextMessage(phone, usage);

  try {
    const result = await requestWithdrawal({ userId: user.id, currency, amount, symbol, chain, address });
    scheduleWithdrawalVerification(result.reference);
    return whatsapp.sendTextMessage(
      phone,
      `*Withdrawal started*\n\n${formatCurrency(amount, currency)} → ${symbol.toUpperCase()}${chain ? ` on ${chain}` : ""}\n` +
        `To: ${address}\n\n` +
        (result.status === "awaiting_signature"
          ? "We're processing this now and will message you once it's sent."
          : "It usually arrives in a minute or two. We'll message you when it lands.")
    );
  } catch (error: any) {
    logger.error("Withdrawal command failed", { userId: user.id, error: error.message });
    return whatsapp.sendTextMessage(phone, error.message || "Withdrawal failed.");
  }
}


// ============================================
// Add money (top-up): an invoice you pay yourself, from any chain.
// The money goes to the treasury and the ledger is credited when it lands
// (settleInvoicePayment, no platform fee), exactly like any other payment.
// ============================================

const TOPUP_PROMPT =
  "*Add money*\n\nHow much do you want to add? Reply with an amount in your balance currency, e.g. *5000*.\n\n" +
  "You'll get a payment link: pay it from any wallet on any chain and your balance is credited when it lands.";

async function askTopUpAmount(phone: string, user: any) {
  if (!relay.isRelayEnabled() || !config.app.baseUrl) {
    return whatsapp.sendTextMessage(phone, "Adding money isn't available right now. Please try again later.");
  }
  await updateSession(user.id, SESSION_STATE.TOPUP_AMOUNT, {});
  return whatsapp.sendTextMessage(phone, TOPUP_PROMPT);
}

async function handleTopUpAmount(phone: string, user: any, text: string) {
  const amount = Number(String(text).replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) {
    // No number at all means they have moved on to something else: let go of the prompt and handle what they said,
    // instead of repeating "that's not an amount" until they find /cancel.
    if (!/\d/.test(String(text))) {
      await resetSession(user.id);
      return handleIdle(phone, user, undefined, text);
    }
    return whatsapp.sendTextMessage(phone, "That doesn't look like an amount. Reply with a number, e.g. *5000*, or /cancel.");
  }
  return issueTopUp(phone, user, amount);
}

/** `currency` defaults to the person's business wallet; "USD" pays dollars straight into their stocks wallet. */
async function issueTopUp(phone: string, user: any, amount: number, currency: string = merchantCurrency(user)) {
  try {
    const usd = toUsd(amount, currency);
    if (!(usd > 0)) {
      return whatsapp.sendTextMessage(phone, "Enter an amount greater than zero.");
    }
    // The rail that takes the money owns the limits (RAIL_RELAY_MIN_USD / _MAX_USD).
    const limits = checkLimits("in", { kind: "swap", usd });
    if (!limits.ok) {
      if (limits.reason === "below_min") {
        return whatsapp.sendTextMessage(
          phone,
          `The minimum top-up is ${formatUsdThreshold(limits.minUsd, currency)}. Reply with a larger amount.`
        );
      }
      if (limits.reason === "above_max") {
        return whatsapp.sendTextMessage(
          phone,
          `The maximum top-up is ${formatUsdThreshold(limits.maxUsd, currency)}. Reply with a smaller amount.`
        );
      }
      return whatsapp.sendTextMessage(phone, "Adding money isn't available right now. Please try again later.");
    }
    if (!relay.isRelayEnabled() || !config.app.baseUrl) {
      return whatsapp.sendTextMessage(phone, "Adding money isn't available right now. Please try again later.");
    }

    const draft = await createDraftInvoice({
      merchantId: user.id,
      currency,
      items: [{ name: TOPUP_ITEM_NAME, qty: 1, unitPrice: amount }],
    });
    const issued = await issueInvoice(draft.id, user.id);
    if (!issued) throw new Error("Could not create the top-up.");
    await resetSession(user.id);

    try {
      await createDefaultCryptoPayment(user.id, draft.id);
      scheduleCryptoVerification(issued.reference);
    } catch (error: any) {
      logger.warn("Could not pre-create the default top-up payment", { reference: issued.reference, error: error?.message });
    }

    const payUrl = `${config.app.baseUrl}/pay/${issued.reference}`;
    const title = `*Add ${currency === STOCK_CURRENCY ? `$${amount.toFixed(2)} to your stocks wallet` : formatCurrency(amount, currency)}*`;
    const tail = `The link expires soon. We'll message you the moment your ${currency === STOCK_CURRENCY ? "stocks wallet" : "balance"} is credited.`;
    // One message: the QR code with the text as its caption. Plain text if the picture can't be sent.
    try {
      const png = await paymentQrPng(payUrl);
      const mediaId = await whatsapp.uploadMedia(png, "image/png", `topup-${issued.reference}.png`);
      const caption = `${title}\n\nScan the code, or open this link and pay from any wallet, on any chain:\n${payUrl}\n\n${tail}`;
      if (await whatsapp.sendImageMessage(phone, mediaId, caption)) return true;
    } catch (error: any) {
      logger.warn("Could not send the top-up QR", { reference: issued.reference, error: error?.message });
    }
    return whatsapp.sendTextMessage(phone, `${title}\n\nOpen this link and pay from any wallet, on any chain:\n${payUrl}\n\n${tail}`);
  } catch (error: any) {
    logger.error("Top-up failed to start", { userId: user.id, error: error?.message });
    return whatsapp.sendTextMessage(phone, "I couldn't start that top-up. Please try again in a moment.");
  }
}

async function handleTopUpCommand(phone: string, user: any, args = "") {
  const amount = Number(args.replace(/[^0-9.]/g, ""));
  if (args.trim() && Number.isFinite(amount) && amount > 0) return issueTopUp(phone, user, amount);
  return askTopUpAmount(phone, user);
}

// ============================================
// Cash out to a Naira bank account (AutoRamp off-ramp)
// ============================================

const CASHOUT_USAGE =
  "*Cash out to a bank*\n\nSend:\n*/cashout <amount> <bank> <account number>*\n\n" +
  "e.g. */cashout 5000 gtbank 0123456789*\n\n" +
  "The amount is in your balance currency. It's paid out in Nigerian naira.";

async function handleCashoutCommand(phone: string, user: any, args = "") {
  if (await requireVerifiedForPayout(phone, user)) return true;
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const amount = Number((parts.shift() || "").replace(/,/g, ""));
  const accountNumber = parts.pop() || "";
  const bankQuery = parts.join(" ");
  if (!Number.isFinite(amount) || amount <= 0 || !bankQuery || !/^\d{10}$/.test(accountNumber)) {
    return whatsapp.sendTextMessage(phone, CASHOUT_USAGE);
  }

  try {
    const currency = merchantCurrency(user);
    const quote = await quoteCashout(currency, amount);

    const banks = await searchBanks(bankQuery);
    if (banks.length === 0) {
      return whatsapp.sendTextMessage(phone, `I couldn't find a bank called "${bankQuery}". Try a shorter name, e.g. *gtbank*, *opay*, *kuda*.`);
    }
    if (banks.length > 1 && banks[0].name.toLowerCase() !== bankQuery.toLowerCase()) {
      const shown = banks.slice(0, 5).map((b) => `• ${b.name}`).join("\n");
      return whatsapp.sendTextMessage(phone, `Several banks match "${bankQuery}":\n${shown}\n\nType more of the name and send it again.`);
    }
    const bank = banks[0];

    const enquiry: any = await autoramp.nameEnquiry(bank.code, accountNumber);
    const accountName = String(enquiry?.accountName || enquiry?.data?.accountName || enquiry?.name || "").trim();
    if (!accountName) {
      return whatsapp.sendTextMessage(phone, "I couldn't verify that account. Check the bank and account number and try again.");
    }

    await updateSession(user.id, SESSION_STATE.CASHOUT_CONFIRM, {
      amount,
      currency,
      bankCode: bank.code,
      bankName: bank.name,
      accountNumber,
      accountName,
    });
    return whatsapp.sendButtonsMessage(
      phone,
      `*Confirm cash-out*\n\n${formatCurrency(amount, currency)} → *₦${quote.ngn.toLocaleString("en-US")}*\n` +
        `Rate: ₦${Math.round(quote.rate).toLocaleString("en-US")} per $1\n\n` +
        `${accountName}\n${bank.name} · ${accountNumber}\n\nTap *Yes* to send it, or *No* to stop.`,
      [
        { id: "cashout_yes", title: "Yes" },
        { id: "cashout_no", title: "No" },
      ]
    );
  } catch (error: any) {
    logger.warn("Cash-out preview failed", { userId: user.id, error: error?.message });
    return whatsapp.sendTextMessage(phone, error?.message || "I couldn't start that cash-out.");
  }
}

async function handleCashoutConfirm(phone: string, user: any, flowData: FlowData, action?: string, text?: string) {
  const yes = action === "cashout_yes" || /^(yes|y|confirm)$/i.test((text || "").trim());
  const no = action === "cashout_no" || /^(no|n|cancel)$/i.test((text || "").trim());
  if (no) {
    await resetSession(user.id);
    return whatsapp.sendTextMessage(phone, "Cash-out cancelled. Nothing was sent.");
  }
  if (!yes) {
    return whatsapp.sendTextMessage(phone, "Tap *Yes* to send the cash-out, or *No* to stop.");
  }

  const d = flowData as any;
  await resetSession(user.id);
  if (await requireVerifiedForPayout(phone, user)) return true;
  try {
    const result = await requestCashout({
      userId: user.id,
      currency: d.currency,
      amount: d.amount,
      bankCode: d.bankCode,
      accountNumber: d.accountNumber,
      accountName: d.accountName,
      bankName: d.bankName,
    });
    return whatsapp.sendTextMessage(
      phone,
      `*Cash-out started*\n\n${formatCurrency(d.amount, d.currency)} → ₦${result.quote.ngn.toLocaleString("en-US")}\n` +
        `${d.accountName} · ${d.bankName}\n\n` +
        (result.status === "awaiting_signature"
          ? "We're processing this now. We'll message you when it's been sent."
          : "It usually arrives within minutes. We'll message you when it's sent.")
    );
  } catch (error: any) {
    logger.error("Cash-out failed", { userId: user.id, error: error?.message });
    return whatsapp.sendTextMessage(phone, error?.message || "The cash-out failed.");
  }
}

/** "verify": a link to prove you are an adult with the Concordium ID app. Nothing about you is sent to us except that it passed. */
async function handleVerifyCommand(phone: string, user: any) {
  if (!humanCheckEnabled()) return whatsapp.sendTextMessage(phone, "Identity checks aren't switched on right now.");
  if (await isVerifiedHuman(user.id)) return whatsapp.sendTextMessage(phone, "You're verified. ✅ Nothing more to do.");
  const origin = config.app.baseUrl;
  if (!origin) return whatsapp.sendTextMessage(phone, "Identity checks aren't available right now. Please try again later.");
  return whatsapp.sendTextMessage(
    phone,
    `Prove you're an adult with the Concordium ID app. Your documents and birth date stay on your phone; we only learn that you passed.\n\n${verifyLinkFor(user.id, origin)}\n\nThe link works for 30 minutes.`
  );
}

const SLASH_COMMANDS: Record<string, SlashHandler> = {
  verifyme: (phone, user) => handleVerifyCommand(phone, user),
  concordium: (phone, user) => handleVerifyCommand(phone, user),
  withdraw: (phone, user, args) => handleWithdrawCommand(phone, user, args || ""),
  topup: (phone, user, args) => handleTopUpCommand(phone, user, args || ""),
  addmoney: (phone, user, args) => handleTopUpCommand(phone, user, args || ""),
  deposit: (phone, user, args) => handleTopUpCommand(phone, user, args || ""),
  stocks: (phone, user) => stockBot.handleCommand(phone, user, "stocks", ""),
  stock: (phone, user, args) => stockBot.handleCommand(phone, user, "stock", args || ""),
  portfolio: (phone, user) => stockBot.handleCommand(phone, user, "portfolio", ""),
  cashout: (phone, user, args) => handleCashoutCommand(phone, user, args || ""),
  tobank: (phone, user, args) => handleCashoutCommand(phone, user, args || ""),
  balance: handleCheckBalance,
  currency: sendCurrencyPicker,
  checkbalance: handleCheckBalance,
  bal: handleCheckBalance,
  start: sendMenuForUser,
  menu: sendMenuForUser,
  help: (phone) => whatsapp.sendTextMessage(phone, helpText()),
  send: startSendMoneyCommand,
  transfer: startSendMoneyCommand,
  sendmoney: startSendMoneyCommand,
  transactions: handleTransactions,
  payments: handleTransactions,
  payment: handleTransactions,
  history: handleTransactions,
  cancel: (phone) => whatsapp.sendTextMessage(phone, MESSAGES.CANCEL),
  kyc: startKyc,
  verify: startKyc,
  product: (phone, user, args) => handleProductCommand(phone, user, args || ""),
  addproduct: (phone, user, args) => handleProductCommand(phone, user, args || ""),
  products: (phone, user) => handleListProducts(phone, user),
  catalog: (phone, user) => handleListProducts(phone, user),
  catalogue: (phone, user) => handleListProducts(phone, user),
  invoice: (phone, user, args) => handleInvoiceCommand(phone, user, args || ""),
  newinvoice: (phone, user, args) => handleInvoiceCommand(phone, user, args || ""),
  invoices: (phone, user) => handleInvoicesList(phone, user, 0),
  listinvoices: (phone, user) => handleInvoicesList(phone, user, 0),
  myinvoices: (phone, user) => handleInvoicesList(phone, user, 0),
  business: (phone, user) => handleBusinessCommand(phone, user),
  businessprofile: (phone, user) => handleBusinessCommand(phone, user),
  mybusiness: (phone, user) => handleBusinessCommand(phone, user),
};

// Legacy banking commands answer with a notice while that feature is off.
// /kyc and /verify are decided per message: Toden's identity check when it is
// configured, the legacy notice otherwise.
if (!config.features.legacyBanking) {
  for (const key of ["send", "transfer", "sendmoney"]) {
    SLASH_COMMANDS[key] = (phone, user) => sendLegacyOffNotice(phone, user);
  }
  for (const key of ["kyc", "verify"]) {
    SLASH_COMMANDS[key] = (phone, user) =>
      config.toden?.enabled ? startTodenKyc(phone, user) : sendLegacyOffNotice(phone, user);
  }
}

// ============================================
// Main conversation handler
// ============================================

/** "You got a gift!" for each gift that has just been handed to them. */
async function announceGifts(phone: string, gifts: SettledGift[]) {
  const stocks = await getStocks().catch(() => []);
  for (const g of gifts) {
    const token = stocks.find((s) => s.address === g.tokenAddress);
    const what = token ? `${sharesText(g.units, token)} shares of ${label(token)}` : "some shares";
    const from = g.anonymous ? "Someone" : g.senderName || "A friend on 3riKE";
    await whatsapp.sendTextMessage(phone, `🎁 *${from} just gifted you ${what}!*\n\nSend *my stocks* to see it.`).catch(() => null);
  }
}

export async function handleMessage(
  phone: string,
  name: string,
  messageText: string,
  buttonReply?: { id: string; title: string },
  listReply?: { id: string; title: string; description: string }
) {
  const user = await findOrCreateUser(phone, name);
  // Gifts waiting for this number are handed over the moment they write to us.
  const arrived = await claimPendingGifts(user);
  if (arrived.length) {
    // Tapping "My gift" is answered with the welcome (which shows what they hold), so it needs no separate note.
    if (parseGiftWelcome(messageText)) return stockBot.tryHandle(phone, user, messageText);
    await announceGifts(phone, arrived);
  }
  const session = await getSession(user.id);
  const state = session.state;
  const flowData = (session.flowData as FlowData) || {};

  logger.info("Incoming message", incomingMessageFields({ phone, state, text: messageText, action: buttonReply?.id || listReply?.id, includeText: (config as any).logMessageText === true, redactText: redactForLog }));

  const action = buttonReply?.id || listReply?.id;
  const lower = messageText.toLowerCase().trim();
  const actionLower = (action || "").toLowerCase();
  const buttonTitleLower = (buttonReply?.title || "").toLowerCase();

  // ---- Marketing opt-out (required: welcome_create_wallet is Marketing) ----
  // STOP / UNSUBSCRIBE must immediately stop promos. Logged so
  // notifyWelcomeCreateWallet refuses future sends to this number.
  if (["stop", "unsubscribe", "opt out", "opt-out", "stop promotions"].includes(lower)) {
    await logWebhookEvent(
      "notification",
      "marketing_opt_out",
      { phone, text: lower },
      phone
    ).catch(() => {});
    await resetSession(user.id).catch(() => {});
    return whatsapp.sendTextMessage(
      phone,
      "You've been opted out of 3rike Pay promotions. You won't receive marketing messages again. If you still need help, reply Hi."
    );
  }

  // ---- Dry-run test commands (/dry <flow>) ----
  // Only active when DRY_RUN=true. Inactive in production.
  if (lower.startsWith("/dry ")) {
    if (!config.features.dryRun) {
      logger.info("Dry-run command ignored (dry run disabled)", { phone: redactPhone(phone) });
      return true;
    }

    const target = lower.replace("/dry ", "").trim();
    const command = target.split(" ")[0];
    const args = target.slice(command.length).trim();
    logger.info("Dry-run command", { phone: redactPhone(phone), command, args });

    const dryFlow = resolveDryRunFlow(command);

    switch (dryFlow) {
      case DRY_RUN_FLOWS.KYC_ONBOARDING:
        return startKyc(phone, user);

      case DRY_RUN_FLOWS.SEND_MONEY:
        // Try natural-language dry-run transfer, e.g. /dry send 5000 to 1234567890 gtbank
        const natural = parseTransferRequest(args, false);
        if (natural) {
          return handleNaturalTransfer(phone, user, natural);
        }
        return startDryRunTransferFlow(phone, user);

      case DRY_RUN_FLOWS.BUY_AIRTIME:
        return whatsapp.sendTextMessage(phone, "[DRY RUN] Airtime flow is not live yet.");

      default:
        return whatsapp.sendTextMessage(
          phone,
          "[DRY RUN] Unknown flow. Try: /dry kyc, /dry send, /dry airtime"
        );
    }
  }

  // ---- Dry-run /clear command ----
  if (lower === "/clear") {
    if (!config.features.dryRun) {
      logger.info("Clear command ignored (dry run disabled)", { phone: redactPhone(phone) });
      return true;
    }
    await resetSession(user.id);
    logger.info("Dry-run session cleared", { phone: redactPhone(phone), userId: user.id });
    return whatsapp.sendTextMessage(phone, "[DRY RUN] Session cleared.");
  }

  // ---- Slash commands (/balance, /check_balance, /send, ...) ----
  // Explicit commands work from any state: the user can interrupt a flow by
  // typing one. The token is normalised so /check_balance, /check-balance and
  // /balance all resolve to the same action.
  if (lower.startsWith("/")) {
    const raw = messageText.trim().slice(1);
    const first = raw.split(/\s+/)[0] || "";
    const cmd = first.replace(/[_-]/g, "").toLowerCase();
    const args = raw.slice(first.length).trim();
    const handler = SLASH_COMMANDS[cmd];
    if (!handler) {
      return whatsapp.sendTextMessage(phone, helpText());
    }
    await resetSession(user.id);
    return handler(phone, user, args);
  }

  // ---- "Create wallet" taps ----
  // Two different buttons share the text "Create wallet":
  // 1. Our in-chat welcome's plain button (id exactly "create_wallet"). A
  //    plain-button tap cannot open a Flow by itself, so the bot must send
  //    the Flow invite message (startKyc) - otherwise the tap does nothing.
  // 2. The approved welcome_create_wallet TEMPLATE button, now configured in
  //    WhatsApp Manager to open the Flow directly on the phone. The form is
  //    already open, so sending the Flow invite again would be a duplicate
  //    message: just park the session in kyc_flow and stay silent. The
  //    Flow endpoint (INIT / data_exchange) owns the steps from here.
  const isCreateWalletTap =
    (actionLower.includes("create") && actionLower.includes("wallet")) ||
    buttonTitleLower.includes("create wallet") ||
    lower.includes("create wallet");
  if (isCreateWalletTap && config.features.legacyBanking) {
    logger.debug("Create wallet tap", {
      phone,
      action: action || null,
      title: buttonReply?.title || listReply?.title || null,
    });
    if (action === "create_wallet") {
      // In-chat button: bot must send the Flow invite (single message).
      return startKyc(phone, user);
    }
    if (action) {
      // Template button tap (some other payload id): Flow already opened
      // client-side. Silent ack only - no message back.
      await updateSession(user.id, SESSION_STATE.KYC_FLOW, {}).catch(() => {});
      return true;
    }
    // Plain typed text ("create wallet" with no button tap): nothing is open
    // on the phone, so the bot still has to send the Flow invite.
    return startKyc(phone, user);
  }

  // ---- New-user intro: first message gets the welcome ----
  // Kept as a free text message so we don't need an approved (and billed)
  // template. Sent only once per number: logged as notification/welcome_create_wallet
  // for dedup compatibility, shared with the POST /welcome endpoint.
  const isNewUser = Date.now() - user.createdAt.getTime() < 5 * 60 * 1000;
  const hasAccount = user.kycStatus === KYC_STATUS.VERIFIED || !!user.bankAccount?.accountNumber;
  // Hack/default mode onboards a merchant by shop profile; legacy mode by KYC.
  const alreadyWelcomed = config.features.legacyBanking
    ? false
    : !!(await prisma.webhookEvent
        .findFirst({ where: { source: "notification", eventType: "welcome_create_wallet", reference: phone } })
        .catch(() => null));
  const needsOnboarding = config.features.legacyBanking ? !hasAccount : !alreadyWelcomed;
  if (isNewUser && needsOnboarding) {
    await resetSession(user.id).catch(() => {});
    const displayName = displayNameOf(user, name || "there");

    // Marketing-category template: never fire it at someone who tapped STOP.
    const optedOut = await prisma.webhookEvent
      .findFirst({
        where: { source: "notification", eventType: "marketing_opt_out", reference: phone },
      })
      .catch(() => null);
    if (optedOut) {
      return whatsapp.sendTextMessage(
        phone,
        "You've been opted out of 3rike Pay promotions. You won't receive marketing messages again. If you still need help, reply Hi."
      );
    }

    const sent = config.features.legacyBanking
      ? await whatsapp.sendButtonsMessage(
          phone,
          `Hi ${displayName}! Welcome to 3rike Pay. Send, receive, and manage your money with ease.`,
          [{ id: "create_wallet", title: "Create Wallet" }]
        )
      : await whatsapp.sendButtonsMessage(
          phone,
          `Hi ${displayName}! Welcome to 3rike Pay 🧪\n\nThis is a test version: everything runs on test naira, not real money.\n\n• *Invest in naira T-bills*: say *get test naira*, then *buy ₦5000 of tbills*\n• *Make a locked shared wallet* (a purse) with friends: say *create a purse*. Everyone approves what leaves it, it earns yield, and members can borrow against it. It runs on Cardano.\n\nYour balance is in naira by default; change it any time with /currency.`,
          [{ id: "btn_menu", title: "Main Menu" }]
        );

    await logWebhookEvent(
      "notification",
      "welcome_create_wallet",
      { phone, name: displayName, sent, source: "text_welcome" },
      phone
    ).catch(() => {});

    return true;
  }

  // ---- Global triggers ----
  if (matchesTrigger(TRIGGERS.START, lower)) {
    await resetSession(user.id);
    // No account yet -> the "safe" info message, not the menu. The menu's
    // options (send money, balance, ...) all dead-end without an account.
    return sendMenuForUser(phone, user);
  }

  if (matchesTrigger(TRIGGERS.CANCEL, lower)) {
    await resetSession(user.id);
    return whatsapp.sendTextMessage(phone, MESSAGES.CANCEL);
  }

  if (matchesTrigger(TRIGGERS.HELP, lower)) {
    return whatsapp.sendTextMessage(phone, helpText());
  }

  // ---- State machine ----
  // Anything thrown below would otherwise be swallowed by the webhook's catch,
  // leaving the user silently stuck mid-flow with no way to tell. Reset and say
  // so instead.
  try {
    switch (state) {
      case SESSION_STATE.IDLE:
        return await handleIdle(phone, user, action, messageText);
      case SESSION_STATE.SEND_MONEY:
        return await handleSendMoney(phone, user, flowData, messageText);
      case SESSION_STATE.SELECT_BANK:
        return await handleSelectBank(phone, user, flowData, action, messageText);
      case SESSION_STATE.ENTER_ACCOUNT:
        return await handleEnterAccount(phone, user, flowData, messageText);
      case SESSION_STATE.CONFIRM_TRANSFER:
        return await handleConfirmTransfer(phone, user, flowData, action);
      case SESSION_STATE.BUY_AIRTIME_NETWORK:
        return await handleBuyAirtimeNetwork(phone, user, action);
      case SESSION_STATE.BUY_AIRTIME_AMOUNT:
        return await handleBuyAirtimeAmount(phone, user, flowData, messageText);
      case SESSION_STATE.BUY_AIRTIME_CONFIRM:
        return await handleBuyAirtimeConfirm(phone, user);
      case SESSION_STATE.PRODUCT_CREATE:
        if (invoicingPaused()) return await sayInvoicingPaused(phone, user);
        return await handleProductCreate(phone, user, flowData, messageText);
      case SESSION_STATE.INVOICE_ITEMS:
        if (invoicingPaused()) return await sayInvoicingPaused(phone, user);
        return await handleInvoiceItems(phone, user, flowData, messageText);
      case SESSION_STATE.INVOICE_PRICE:
        if (invoicingPaused()) return await sayInvoicingPaused(phone, user);
        return await handleInvoicePrice(phone, user, flowData, messageText);
      case SESSION_STATE.INVOICE_PHONE:
        if (invoicingPaused()) return await sayInvoicingPaused(phone, user);
        return await handleInvoicePhone(phone, user, flowData, messageText);
      case SESSION_STATE.INVOICE_CONFIRM:
        if (invoicingPaused()) return await sayInvoicingPaused(phone, user);
        return await handleInvoiceConfirm(phone, user, flowData, action, messageText);
      case SESSION_STATE.TOPUP_AMOUNT:
        return await handleTopUpAmount(phone, user, messageText);
      case SESSION_STATE.CASHOUT_CONFIRM:
        return await handleCashoutConfirm(phone, user, flowData, action, messageText);
      case SESSION_STATE.STOCK_CONFIRM:
        return await stockBot.handleConfirm(phone, user, flowData, messageText || "", action);
      case SESSION_STATE.KYC_FLOW:
        // Form is open on the user's phone; the Flow endpoint owns the steps.
        // If they are already verified, the session is stale (form completed but
        // state not yet refreshed) - send the menu instead of the waiting nudge.
        if (user.kycStatus === KYC_STATUS.VERIFIED) {
          await resetSession(user.id);
          return sendMenuForUser(phone, user);
        }
        return whatsapp.sendTextMessage(phone, MESSAGES.KYC_FLOW_WAITING.TEXT);
      default:
        await resetSession(user.id);
        return await sendMenuForUser(phone, user);
    }
  } catch (error: any) {
    logger.error("Unhandled error in conversation handler", {
      phone,
      state,
      error: error.message,
      stack: error.stack,
    });
    await resetSession(user.id).catch(() => {});
    return whatsapp.sendTextMessage(phone, MESSAGES.ERROR.GENERIC);
  }
}

// ============================================
// Idle - show main menu
// ============================================

async function handleIdle(phone: string, user: any, action?: string, text?: string) {
  const t = (text || "").toLowerCase();

  // Stocks come first among the free-text handlers: it recognises only messages that are
  // clearly about stocks and returns false for everything else, so nothing below is hijacked.
  if (text && !action && /^\s*(verify me|verify my (age|identity)|concordium( id)?)\s*[.!]?\s*$/i.test(text)) {
    await handleVerifyCommand(phone, user);
    return true;
  }
  if (text && !action && (await purseBot.tryHandle(phone, user, text))) return true;
  if (text && !action && (await billsBot.tryHandle(phone, user, text))) return true;
  if (text && !action && (await stockBot.tryHandle(phone, user, text))) return true;

  // The same for a stock confirmation: the order was already placed, cancelled or expired. Say so; never open the menu.
  if (action?.startsWith("stk_")) {
    return whatsapp.sendTextMessage(phone, "That one has already been dealt with or has expired. Send *my stocks* to see where things stand, or send your request again.");
  }

  // A retried confirmation tap can arrive after the invoice flow completed and
  // its session was cleared. Ignore that stale tap instead of opening the menu.
  if (["confirm_invoice", "confirm_invoice_crypto", "cancel_invoice"].includes(action || "")) {
    logger.info("Ignoring stale invoice confirmation tap", { userId: user.id, action });
    return true;
  }

  // No cron in this repo: sweep expired invoices whenever the merchant
  // next talks to us.
  await expireStaleInvoices(user.id).catch(() => {});

  if (action === "btn_kyc" || action === "kyc") {
    return config.features.legacyBanking ? startKyc(phone, user) : sendLegacyOffNotice(phone, user);
  }

  // Invoice list: menu row / /invoices -> page one, "invoices:<offset>" ->
  // a later page, "invoice:<id>" -> one invoice's detail.
  if (action === "invoices") {
    return handleInvoicesList(phone, user, 0);
  }
  if (action?.startsWith("invoices:")) {
    const offset = parseInt(action.slice("invoices:".length), 10);
    return handleInvoicesList(phone, user, Number.isInteger(offset) && offset > 0 ? offset : 0);
  }
  if (action?.startsWith("invoice:")) {
    return handleInvoiceDetail(phone, user, action.slice("invoice:".length));
  }

  // Main-menu Business rows.
  if (action === "create_product") {
    return handleProductCommand(phone, user, "");
  }
  if (action === "create_invoice") {
    return handleInvoiceCommand(phone, user, "");
  }
  if (action === "business_profile") {
    return handleBusinessCommand(phone, user);
  }
  if (action === "business_update") {
    return openBusinessSetup(phone, user, MESSAGES.BUSINESS.PROFILE.OPEN);
  }

  if (action === SESSION_STATE.SEND_MONEY) {
    if (!config.features.legacyBanking) return sendLegacyOffNotice(phone, user);
    if (!user.bankAccount?.accountNumber) {
      return whatsapp.sendButtonsMessage(phone, MESSAGES.KYC_PROMPT.TEXT, [
        { id: "btn_kyc", title: "Verify Now" },
        { id: "btn_menu", title: "Main Menu" },
      ]);
    }
    await updateSession(user.id, SESSION_STATE.SEND_MONEY, {});
    return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.PROMPT_AMOUNT);
  }

  // Kept reachable for anyone tapping an old menu message, but it answers
  // honestly instead of walking them into a flow that can't complete.
  if (action === "buy_airtime" || action === "buy_data") {
    return whatsapp.sendTextMessage(phone, MESSAGES.BUY_AIRTIME.COMING_SOON);
  }

  if (action === "stocks") {
    await stockBot.handleCommand(phone, user, "stocks", "");
    return;
  }
  if (action === "top_up") {
    return askTopUpAmount(phone, user);
  }
  if (action === "cash_out") {
    return whatsapp.sendTextMessage(phone, CASHOUT_USAGE);
  }
  if (action === "set_currency") {
    return sendCurrencyPicker(phone, user);
  }
  if (action?.startsWith("currency_")) {
    return setMerchantCurrency(phone, user, action.slice("currency_".length));
  }

  if (action === "check_balance" || action === "btn_balance") {
    return handleCheckBalance(phone, user);
  }

  // The main-menu list has a Transactions row. Answer honestly instead of
  // falling through and re-sending the same menu (looks like a loop).
  if (action === "transactions") {
    return handleTransactions(phone, user);
  }

  if (action === "btn_help") {
    return whatsapp.sendTextMessage(phone, helpText());
  }

  if (action === "btn_menu") {
    return sendMenuForUser(phone, user);
  }

  // "I need to top up", "topup my funds", "add money 5000": putting money in the balance. Words that name airtime or data
  // ("top up airtime", "recharge 500 data") are still the airtime answer.
  if (TRIGGERS.TOPUP.some((kw) => t.includes(kw)) && !/\b(airtime|recharge|data|mtn|glo|airtel|9mobile|bundle|bundles)\b/.test(t)) {
    const m = t.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b/);
    if (m) {
      const n = Number(m[1].replace(/,/g, "")) * (m[2] === "k" ? 1_000 : m[2] === "m" ? 1_000_000 : 1);
      if (Number.isFinite(n) && n > 0) return handleTopUpCommand(phone, user, String(n));
    }
    return askTopUpAmount(phone, user);
  }

  // Invoice / product come before SEND_MONEY: "payment request" contains
  // "pay", which SEND_MONEY matches on.
  if (TRIGGERS.INVOICE.some((kw) => t.includes(kw))) {
    if (invoicingPaused()) return sayInvoicingPaused(phone, user);
    // Same gate as /invoice: no profile yet means setup first.
    if (!user.business) {
      return openBusinessSetup(phone, user, MESSAGES.BUSINESS.PROFILE.REQUIRED);
    }
    const parsed = parseInvoiceRequest(text || "");
    if (parsed) {
      return advanceInvoice(phone, user, {
        items: parsed.items,
        buyerPhone: parsed.buyerPhone,
      });
    }
    await updateSession(user.id, SESSION_STATE.INVOICE_ITEMS, {});
    return whatsapp.sendTextMessage(phone, invoiceItemsPrompt());
  }

  if (TRIGGERS.PRODUCT.some((kw) => t.includes(kw))) {
    return handleProductCommand(phone, user, text || "");
  }

  // Check for trigger words in free text
  if (TRIGGERS.SEND_MONEY.some((kw) => t.includes(kw))) {
    if (!config.features.legacyBanking) return sendLegacyOffNotice(phone, user);
    if (!user.bankAccount?.accountNumber) {
      return startKyc(phone, user);
    }

    // Try natural-language transfer: "send 5000 to 1234567890 gtbank"
    const natural = parseTransferRequest(text || "");
    if (natural) {
      return handleNaturalTransfer(phone, user, natural);
    }

    await updateSession(user.id, SESSION_STATE.SEND_MONEY, {});
    return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.PROMPT_AMOUNT);
  }

  if (TRIGGERS.AIRTIME.some((kw) => t.includes(kw))) {
    return whatsapp.sendTextMessage(phone, MESSAGES.BUY_AIRTIME.COMING_SOON);
  }

  if (TRIGGERS.BALANCE.some((kw) => t.includes(kw))) {
    return handleCheckBalance(phone, user);
  }

  if (t.includes("transaction") || t.includes("history")) {
    return handleTransactions(phone, user);
  }

  if (TRIGGERS.KYC.some((kw) => t.includes(kw))) {
    return config.features.legacyBanking ? startKyc(phone, user) : sendLegacyOffNotice(phone, user);
  }

  // Typed something we don't recognise: a short hint beats re-dumping the
  // whole menu. An unmatched button tap still gets the menu back, so anyone
  // reopening an old menu message lands somewhere useful.
  if (!action && t.trim()) {
    return whatsapp.sendTextMessage(phone, unknownText());
  }

  return sendMenuForUser(phone, user);
}

// ============================================
// Balance helpers
//
// Two distinct pots, never interchangeable:
// - Safehaven: the user's own bank sub-account (NGN). This is what a bank
//   transfer debits, so it is what gates a transfer.
// - Wallet: the internal ledger (RWF and friends), where invoice
//   settlements land as the merchant's share. Read-only, never created by
//   a peek.
// ============================================

/** Live Safehaven balance for a user's sub-account, or null when unavailable. */
async function getSafehavenBalance(user: any): Promise<number | null> {
  if (!user.bankAccount?.autorampSubId) return null;
  try {
    const account = await autoramp.getSubAccount(user.bankAccount.autorampSubId);
    const balance = account?.accountBalance ?? account?.bookBalance;
    if (balance === undefined || balance === null) return null;
    return Number(balance);
  } catch {
    return null;
  }
}

/** Ledger wallet balances, one line per currency, or null when the lookup failed. */
async function getWalletLines(userId: string): Promise<string | null> {
  try {
    return formatWalletLines(await ledger.listBalances(userId));
  } catch (error: any) {
    logger.warn("Wallet balance lookup failed", { userId, error: error?.message });
    return null;
  }
}

/**
 * Gate a transfer on having enough Safehaven balance. Sends the explanatory
 * message and returns false when the balance is unknown or too low, so the
 * caller can bail out before touching the bank or the transaction record.
 *
 * The wallet is shown alongside the bank figure but never decides the gate:
 * it holds a different currency and transferFlow debits the bank account.
 */
async function ensureSufficientBalance(phone: string, user: any, amount: number): Promise<boolean> {
  const balance = await getSafehavenBalance(user);
  if (balance === null) {
    await whatsapp.sendTextMessage(phone, MESSAGES.CHECK_BALANCE.ERROR);
    return false;
  }
  if (balance < amount) {
    const wallet = (await getWalletLines(user.id)) ?? "Unavailable";
    await whatsapp.sendTextMessage(
      phone,
      MESSAGES.SEND_MONEY.INSUFFICIENT_BALANCE(formatAmount(amount), formatAmount(balance), wallet)
    );
    return false;
  }
  return true;
}

// ============================================
// Send Money flow
// ============================================

async function handleSendMoney(phone: string, user: any, flowData: FlowData, text: string) {
  if (!flowData.amount) {
    const amount = extractAmount(text);
    if (!amount || amount < LIMITS.MIN_TRANSFER) {
      return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.INVALID_AMOUNT(formatAmount(LIMITS.MIN_TRANSFER)));
    }
    if (amount > LIMITS.MAX_TRANSFER) {
      return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.AMOUNT_TOO_LARGE(formatAmount(LIMITS.MAX_TRANSFER)));
    }
    if (!(await ensureSufficientBalance(phone, user, amount))) {
      return true;
    }
    await updateSession(user.id, SESSION_STATE.SELECT_BANK, { amount });
    return whatsapp.sendTextMessage(phone, `Send ${formatAmount(amount)}\n\n${MESSAGES.SEND_MONEY.PROMPT_BANK}`);
  }
  // Unreachable in practice (an amount always moves to select_bank), but never
  // show the full menu to someone without an account.
  return sendMenuForUser(phone, user);
}

async function handleSelectBank(phone: string, user: any, flowData: FlowData, action?: string, text?: string) {
  if (action?.startsWith("bank_")) {
    const bankCode = action.replace("bank_", "");

    // Names come from the search results we stashed when the list was sent, so
    // the untruncated name survives even if AutoRamp is unreachable right now.
    const offered = (flowData.bankChoices as Array<{ code: string; name: string }>) || [];
    const bankName =
      offered.find((b) => b.code === bankCode)?.name ||
      (await autoramp.getBankByCode(bankCode))?.name ||
      MESSAGES.BANKS.FALLBACK.find((b) => b.code === bankCode)?.title ||
      bankCode;

    await updateSession(user.id, SESSION_STATE.ENTER_ACCOUNT, {
      ...flowData,
      bankCode,
      bankName,
      bankChoices: undefined,
    });
    return whatsapp.sendTextMessage(
      phone,
      `Bank: ${bankName}\n\n${MESSAGES.SEND_MONEY.PROMPT_ACCOUNT}`
    );
  }

  // Typed text is a bank search - the full list is far past WhatsApp's 10-row cap
  const query = (text || "").trim();
  if (query.length < 2) {
    return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.PROMPT_BANK);
  }

  const matches = await searchBanks(query);
  if (matches.length === 0) {
    return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.NO_BANK_MATCH(query));
  }

  const shown = matches.slice(0, LIST_MAX_ROWS);
  await updateSession(user.id, SESSION_STATE.SELECT_BANK, { ...flowData, bankChoices: shown });

  const body =
    matches.length > LIST_MAX_ROWS
      ? MESSAGES.SEND_MONEY.TOO_MANY_MATCHES(matches.length)
      : MESSAGES.SEND_MONEY.BANK_MATCHES(matches.length);

  return whatsapp.sendListMessage(phone, body, "Choose Bank", bankResultsToSections(shown));
}

async function handleEnterAccount(phone: string, user: any, flowData: FlowData, text: string) {
  const accountNumber = text.replace(/[^0-9]/g, "");
  if (accountNumber.length !== 10) {
    return whatsapp.sendTextMessage(phone, "Please enter a valid 10-digit account number:");
  }

  try {
    const resolved = await autoramp.nameEnquiry(flowData.bankCode as string, accountNumber);
    const accountName = resolved.accountName || "Unknown";

    await updateSession(user.id, SESSION_STATE.CONFIRM_TRANSFER, { ...flowData, accountNumber, accountName });
    return whatsapp.sendButtonsMessage(
      phone,
      MESSAGES.SEND_MONEY.CONFIRM(formatAmount(flowData.amount as number), flowData.bankName as string, accountNumber, accountName),
      [
        { id: "confirm_transfer_yes", title: "Yes" },
        { id: "cancel", title: "No" },
      ]
    );
  } catch (error: any) {
    return whatsapp.sendTextMessage(phone, `Could not verify account: ${error.message}\nPlease check and try again.`);
  }
}

async function handleConfirmTransfer(phone: string, user: any, flowData: FlowData, action?: string) {
  if (action === "confirm_transfer_yes") {
    const reference = generateTransactionReference();

    // Create the transaction record up front in a pending PIN state.
    // The actual transfer is executed only after the PIN is verified server-side.
    await createTransaction({
      userId: user.id,
      reference,
      type: "transfer",
      amount: flowData.amount as number,
      description: `Transfer to ${flowData.accountName}`,
      bankCode: flowData.bankCode as string,
      bankAccount: flowData.accountNumber as string,
      bankName: flowData.bankName as string,
      accountName: flowData.accountName as string,
      status: "pending_pin",
    });

    await updateSession(user.id, SESSION_STATE.CONFIRM_TRANSFER, {
      ...flowData,
      pendingTransfer: {
        reference,
        amount: flowData.amount,
        bankCode: flowData.bankCode,
        bankName: flowData.bankName,
        accountNumber: flowData.accountNumber,
        accountName: flowData.accountName,
      },
    });

    const sent = await whatsapp.sendFlowMessage(
      phone,
      "Enter your 4-digit PIN to authorize this transfer.",
      FLOWS.SEND_MONEY,
      "Authorize Transfer",
      user.id,
      "VERIFY_PIN"
    );

    if (!sent) {
      logger.warn("Transfer PIN flow failed to open", { phone: redactPhone(phone), reference });
      await updateTransaction(reference, { status: "failed" });
      await resetSession(user.id);
      return whatsapp.sendTextMessage(phone, "We couldn't open the PIN form. Please try again.");
    }

    return true;
  }

  // User clicked "No" on a confirmation. If a transaction was already
  // created (they may have clicked Yes earlier then gone back), mark it
  // as failed so it cannot be authorized later.
  const pendingRef = (flowData.pendingTransfer as any)?.reference;
  if (pendingRef) {
    await updateTransaction(pendingRef, { status: "failed" }).catch(() => {});
  }

  await resetSession(user.id);
  return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.CANCELLED);
}

// ============================================
// Buy Airtime flow
// ============================================

async function handleBuyAirtimeNetwork(phone: string, user: any, action?: string) {
  if (action?.startsWith("network_")) {
    const network = action.replace("network_", "");
    await updateSession(user.id, SESSION_STATE.BUY_AIRTIME_AMOUNT, { network });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUY_AIRTIME.PROMPT_PHONE);
  }
  return whatsapp.sendTextMessage(phone, "Please select a network provider:");
}

async function handleBuyAirtimeAmount(phone: string, user: any, flowData: FlowData, text: string) {
  const phoneNum = text.replace(/[^0-9+]/g, "");
  if (phoneNum.length >= 10) {
    await updateSession(user.id, SESSION_STATE.BUY_AIRTIME_CONFIRM, { ...flowData, phoneToRecharge: phoneNum });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUY_AIRTIME.PROMPT_AMOUNT);
  }
  return whatsapp.sendTextMessage(phone, "Please enter a valid phone number:");
}

async function handleBuyAirtimeConfirm(phone: string, user: any) {
  // TODO: integrate airtime purchase via AutoRamp VAS
  await resetSession(user.id);
  return whatsapp.sendTextMessage(phone, MESSAGES.BUY_AIRTIME.COMING_SOON);
}

// ============================================
// Product / invoice state handlers
// ============================================

async function handleProductCreate(phone: string, user: any, flowData: FlowData, text: string) {
  const step = (flowData.step as string) || "name";

  if (step === "name") {
    // The merchant may have skipped ahead and pasted "Batteries 1000".
    const parsed = parseProductCreateRequest(text, false);
    if (parsed) {
      return saveProduct(phone, user, parsed.name, parsed.price);
    }
    const name = text.replace(/\s+/g, " ").trim();
    if (!name) {
      return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.PROMPT_NAME);
    }
    await updateSession(user.id, SESSION_STATE.PRODUCT_CREATE, { step: "price", name });
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.PROMPT_PRICE(name));
  }

  const price = parseAmountFromText(text);
  if (!price || price <= 0) {
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.PRODUCT.INVALID_PRICE);
  }
  return saveProduct(phone, user, String(flowData.name || ""), price);
}

async function handleInvoiceItems(phone: string, user: any, _flowData: FlowData, text: string) {
  const parsed = parseInvoiceRequest(text, false);
  if (!parsed) {
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICE.INVALID_ITEMS);
  }
  return advanceInvoice(phone, user, {
    items: parsed.items,
    buyerPhone: parsed.buyerPhone,
  });
}

async function handleInvoicePrice(phone: string, user: any, flowData: FlowData, text: string) {
  const draft = flowData as unknown as InvoiceDraft;
  const price = parseAmountFromText(text);
  const index = draft.priceIndex ?? 0;

  if (!price || price <= 0) {
    const name = draft.items[index]?.name || "this item";
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICE.PROMPT_PRICE(name));
  }

  const items = draft.items.map((item, i) => (i === index ? { ...item, unitPrice: price } : item));
  const next: InvoiceDraft = { ...draft, items };
  delete next.priceIndex;

  return advanceInvoice(phone, user, next);
}

async function handleInvoicePhone(phone: string, user: any, flowData: FlowData, text: string) {
  // The merchant may answer with the number alone, or paste the whole
  // request again ("Charge 0782348251 2 waters at 1500"). toRwandaPhone
  // strips letters, so the extra digits in qty/price make it fail on the
  // full message - fall back to the invoice parser, which pulls the buyer
  // number out of the line. Only the number is needed here; the draft
  // already holds the items.
  const direct = toRwandaPhone(text.trim());
  const parsed = direct ? null : parseInvoiceRequest(text, false);
  const buyerPhone = direct || parsed?.buyerPhone || null;
  if (!buyerPhone) {
    // No scolding - just ask again for the number.
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICE.PROMPT_PHONE);
  }
  return showInvoiceConfirm(phone, user, { ...(flowData as unknown as InvoiceDraft), buyerPhone });
}

async function handleInvoiceConfirm(
  phone: string,
  user: any,
  flowData: FlowData,
  action?: string,
  text?: string
) {
  const draft = flowData as unknown as InvoiceDraft;
  const choice = (action || text || "").toLowerCase().trim();

  if (action === "cancel_invoice" || ["cancel", "no", "stop"].includes(choice)) {
    await resetSession(user.id);
    return whatsapp.sendTextMessage(phone, MESSAGES.CANCEL);
  }

  if (action === "confirm_invoice_crypto" || choice.startsWith("crypto")) {
    if (!relay.isRelayEnabled()) {
      return whatsapp.sendTextMessage(phone, "Crypto payments aren't enabled yet.");
    }
    if (draft.items.length === 0) {
      await resetSession(user.id);
      return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICE.INVALID_ITEMS);
    }
    return issueCryptoInvoice(phone, user, draft, choice);
  }

  const confirmed =
    action === "confirm_invoice" || ["yes", "y", "confirm", "ok", "send", "go"].includes(choice);

  if (!confirmed) {
    return sendInvoiceRetryButtons(
      phone,
      "Reply *yes* to send the payment request, or *cancel* to stop."
    );
  }

  if ((!draft.buyerPhone && config.features.mobileMoneyEnabled) || draft.items.length === 0) {
    await resetSession(user.id);
    return whatsapp.sendTextMessage(phone, MESSAGES.BUSINESS.INVOICE.INVALID_ITEMS);
  }

  // Mobile money is switched off: "Yes" issues the invoice through the crypto
  // rail instead (default token). It is restored in src/config/index.ts (features.mobileMoneyEnabled).
  if (!config.features.mobileMoneyEnabled) {
    if (!relay.isRelayEnabled()) {
      return whatsapp.sendTextMessage(
        phone,
        "Payment requests are temporarily unavailable. We're working on it - please try again soon."
      );
    }
    return issueCryptoInvoice(phone, user, draft, "crypto");
  }

  return issueAndCharge(phone, user, draft);
}

// ============================================
// Natural-language transfer
// ============================================

async function handleNaturalTransfer(
  phone: string,
  user: any,
  request: { amount: number; accountNumber: string; bankName: string }
) {
  // Transferring requires the sender to have a verified sub-account.
  if (!user.bankAccount?.accountNumber) {
    return whatsapp.sendButtonsMessage(phone, MESSAGES.KYC_PROMPT.TEXT, [
      { id: "btn_kyc", title: "Verify Now" },
      { id: "btn_menu", title: "Main Menu" },
    ]);
  }

  if (request.amount < LIMITS.MIN_TRANSFER) {
    return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.INVALID_AMOUNT(formatAmount(LIMITS.MIN_TRANSFER)));
  }
  if (request.amount > LIMITS.MAX_TRANSFER) {
    return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.AMOUNT_TOO_LARGE(formatAmount(LIMITS.MAX_TRANSFER)));
  }

  if (!(await ensureSufficientBalance(phone, user, request.amount))) {
    return true;
  }

  const matches = await searchBanks(request.bankName);
  if (matches.length === 0) {
    return whatsapp.sendTextMessage(phone, MESSAGES.SEND_MONEY.NO_BANK_MATCH(request.bankName));
  }

  const bank = matches[0];

  try {
    const resolved = await autoramp.nameEnquiry(bank.code, request.accountNumber);
    const accountName = resolved.accountName || user.name || "Unknown";

    await updateSession(user.id, SESSION_STATE.CONFIRM_TRANSFER, {
      amount: request.amount,
      bankCode: bank.code,
      bankName: bank.name,
      accountNumber: request.accountNumber,
      accountName,
    });

    return whatsapp.sendButtonsMessage(
      phone,
      MESSAGES.SEND_MONEY.CONFIRM(
        formatAmount(request.amount),
        bank.name,
        request.accountNumber,
        accountName
      ),
      [
        { id: "confirm_transfer_yes", title: "Yes" },
        { id: "cancel", title: "No" },
      ]
    );
  } catch (error: any) {
    return whatsapp.sendTextMessage(
      phone,
      `Could not verify account: ${error.message}\nPlease check and try again.`
    );
  }
}

// ============================================
// Check Balance
// ============================================

/**
 * Balance for the crypto-invoicing product: just what the merchant has earned,
 * per currency. No bank block - there is no bank account in this mode.
 */
async function sendWalletBalance(phone: string, user: any) {
  const currency = merchantCurrency(user);
  let amount = 0;
  try {
    const rows = await ledger.listBalances(user.id);
    amount = Number(rows.find((r) => r.currency === currency)?.balance ?? 0);
  } catch (error: any) {
    logger.warn("Wallet balance lookup failed", { userId: user.id, error: error?.message });
    return whatsapp.sendTextMessage(phone, MESSAGES.CHECK_BALANCE.ERROR);
  }
  const wallet = formatCurrency(amount, currency);
  return whatsapp.sendButtonsMessage(
    phone,
    amount > 0 ? MESSAGES.CHECK_BALANCE.WALLET_TEXT(wallet) : MESSAGES.CHECK_BALANCE.WALLET_EMPTY(wallet),
    [
      { id: "top_up", title: "Add money" },
      ...(invoicingPaused() ? [] : [{ id: "create_invoice", title: "Request payment" }]),
      { id: "cash_out", title: "Cash out" },
    ]
  );
}

/** The one currency a merchant's balance, products and invoices use. */
function merchantCurrency(user: any): string {
  const picked = String(user?.currency || "").toUpperCase();
  if (MERCHANT_CURRENCIES.some((c) => c.code === picked)) return picked;
  return currencyForCountry(user?.business?.country);
}

/** Offer KES / TZS / NGN as the merchant's balance currency. */
async function sendCurrencyPicker(phone: string, user: any) {
  const current = merchantCurrency(user);
  return whatsapp.sendButtonsMessage(
    phone,
    `*Balance currency*\n\nYour balance and invoices are in *${current}* now. Pick the one you want:`,
    MERCHANT_CURRENCIES.map((c) => ({ id: `currency_${c.code}`, title: c.label.length > 20 ? c.code : c.label }))
  );
}

async function setMerchantCurrency(phone: string, user: any, code: string) {
  const choice = MERCHANT_CURRENCIES.find((c) => c.code === code);
  if (!choice) return sendCurrencyPicker(phone, user);
  // Stored on the user, so it works before (or without) a shop profile.
  await prisma.user.update({ where: { id: user.id }, data: { currency: choice.code } });
  await whatsapp.sendTextMessage(
    phone,
    `Done. Your balance and new invoices are now in *${choice.code}*.\n\nInvoices you already created keep their old currency.`
  );
  return sendMenuForUser(phone, { ...user, currency: choice.code });
}

async function handleCheckBalance(phone: string, user: any) {
  if (!config.features.legacyBanking) return sendWalletBalance(phone, user);

  // Always show the ledger wallet: that is where an invoice settlement
  // actually lands, and it is the merchant's own money - not the pooled
  // company account, which getMerchantAccount() would return and which stays
  // out of this reply. The bank block is secondary and degrades to a
  // placeholder rather than hiding the whole message.
  const wallet = await getWalletLines(user.id);
  if (wallet === null) {
    return whatsapp.sendTextMessage(phone, MESSAGES.CHECK_BALANCE.ERROR);
  }

  if (!user.bankAccount?.accountNumber) {
    return whatsapp.sendTextMessage(
      phone,
      MESSAGES.CHECK_BALANCE.TEXT(wallet, "Not linked", "Not linked", "—")
    );
  }

  let bank = user.bankAccount?.bankName || user.bankAccount?.bankCode || "";
  let accountNumber = user.bankAccount?.accountNumber || "";
  let bankBalance = "Unavailable";

  // Safehaven is best-effort: it must never take the wallet line down with it.
  try {
    const account = await autoramp.getSubAccount(user.bankAccount?.autorampSubId || "");
    bank = bank || account?.bankName || "Bank";
    accountNumber = accountNumber || account?.accountNumber || "";
    const balance = account?.accountBalance ?? account?.bookBalance;
    if (balance !== undefined && balance !== null) {
      bankBalance = formatAmount(Number(balance));
    }
  } catch (error: any) {
    logger.error("Balance check failed", { phone: redactPhone(phone), error: error.message });
  }

  return whatsapp.sendTextMessage(
    phone,
    MESSAGES.CHECK_BALANCE.TEXT(wallet, bank, accountNumber, bankBalance)
  );
}

/** Recent payments received: the merchant's paid invoices, newest first. */
async function handlePayments(phone: string, user: any) {
  try {
    const paid = await listPaidInvoices(user.id, 10);
    if (paid.length === 0) return whatsapp.sendTextMessage(phone, MESSAGES.PAYMENTS.EMPTY);

    const list = paid
      .map((inv, i) => {
        const when = inv.paidAt
          ? new Date(inv.paidAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
          : "";
        return `${i + 1}. ${formatCurrency(inv.amount, inv.currency)} - ${invoiceItemsLabel(inv.items)}${when ? `\n   ${when}` : ""}`;
      })
      .join("\n\n");

    const totals = new Map<string, number>();
    for (const inv of paid) totals.set(inv.currency, (totals.get(inv.currency) || 0) + inv.amount);
    const total = [...totals.entries()].map(([cur, amt]) => formatCurrency(amt, cur)).join(", ");

    return whatsapp.sendTextMessage(phone, MESSAGES.PAYMENTS.TEXT(list, total));
  } catch (error: any) {
    logger.error("Payments list failed", { userId: user.id, error: error.message });
    return whatsapp.sendTextMessage(phone, MESSAGES.PAYMENTS.ERROR);
  }
}

async function handleTransactions(phone: string, user: any) {
  if (!config.features.legacyBanking) return handlePayments(phone, user);

  if (!user.bankAccount?.accountNumber) {
    return sendNoAccountPrompt(phone, user);
  }

  try {
    const transactions = await prisma.transaction.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 10,
    });

    if (transactions.length === 0) {
      return whatsapp.sendTextMessage(phone, MESSAGES.TRANSACTIONS.EMPTY);
    }

    const list = transactions
      .map((t, i) => {
        const amount = formatAmount(t.amount);
        const status = t.status.toUpperCase();
        const date = new Date(t.createdAt).toLocaleDateString("en-NG");
        const desc = t.description || t.type;
        return `${i + 1}. ${amount} - ${desc}\n   Status: ${status}\n   Ref: ${t.reference}\n   Date: ${date}`;
      })
      .join("\n\n");

    return whatsapp.sendTextMessage(
      phone,
      MESSAGES.TRANSACTIONS.TEXT.replace("{{list}}", list)
    );
  } catch (error: any) {
    logger.error("Transaction history failed", { phone: redactPhone(phone), error: error.message });
    return whatsapp.sendTextMessage(phone, MESSAGES.TRANSACTIONS.ERROR);
  }
}

// ============================================
// KYC Verification
// ============================================

/**
 * Start identity verification.
 *
 * The Flow is the real path: the ID number is typed into WhatsApp's own
 * encrypted form and posted straight to our endpoint, so it never becomes a
 * message in the chat the way a typed reply does. Chat entry is only a
 * fallback for when the Flow can't be delivered.
 */
/** Basic KYC through Toden: send the merchant a hosted verification link. */
async function startTodenKyc(phone: string, user: any) {
  if (user.kycStatus === KYC_STATUS.VERIFIED) {
    return whatsapp.sendTextMessage(phone, "You're already verified. You can cash out any time with /cashout.");
  }
  try {
    const session = await getOrCreateVerificationSession(user.id);
    await markKycPending(user.id);
    return whatsapp.sendTextMessage(
      phone,
      "*Verify your identity*\n\nThis takes about two minutes. Have your ID ready, then open this link on your phone:\n\n" +
        `${session.url}\n\nYou'll take a photo of your ID and a quick selfie. We'll message you as soon as it's done.`
    );
  } catch (error: any) {
    logger.error("Identity check could not start", { userId: user.id, error: error?.message });
    return whatsapp.sendTextMessage(phone, error?.message || "I couldn't start the identity check.");
  }
}

/** True (after prompting) when this merchant must verify before a payout. */
async function requireVerifiedForPayout(phone: string, user: any): Promise<boolean> {
  if (!config.toden?.enabled || user.kycStatus === KYC_STATUS.VERIFIED) return false;
  await whatsapp.sendTextMessage(
    phone,
    "Before you cash out we need to verify your identity once. Type */verify* to start. It takes about two minutes."
  );
  return true;
}

async function startKyc(phone: string, user: any) {
  if (config.toden?.enabled) return startTodenKyc(phone, user);
  // No identity form is ever sent while KYC is off.
  if (!config.features.kycRequired) {
    return whatsapp.sendTextMessage(
      phone,
      "No identity verification is needed. You can create invoices and check your balance right away."
    );
  }
  if (user.kycStatus === KYC_STATUS.VERIFIED) {
    return whatsapp.sendTextMessage(phone, MESSAGES.KYC_COMPLETE.TEXT);
  }

  const sent = await whatsapp.sendFlowMessage(
    phone,
    MESSAGES.KYC_PROMPT.TEXT,
    FLOWS.KYC_ONBOARDING,
    MESSAGES.KYC_PROMPT.FLOW_BUTTON,
    user.id,
    "IDENTITY"
  );

  if (sent) {
    // WhatsApp has no API to force-open a Flow - the CTA button on this
    // one message IS what opens the form. Park the session in kyc_flow so
    // any chat text typed while the form is open gets a gentle nudge back
    // to the form instead of a fresh main menu (which reads as the bot
    // "sending another message"). Return immediately: no second send.
    await updateSession(user.id, SESSION_STATE.KYC_FLOW, {}).catch(() => {});
    return true;
  }

  logger.warn("KYC flow send failed", { phone: redactPhone(phone) });
  return whatsapp.sendTextMessage(
    phone,
    "We couldn't open the verification form. Please try again or contact support."
  );
}

// ============================================
// Main menu (account-gated)
// ============================================

/**
 * The menu only makes sense once a bank account has been issued (KYC done).
 * Anyone without one gets the plain "you don't have an account yet" message
 * with the Create wallet button instead - every menu option would dead-end
 * for them. Once verification issues the account, this same entry point
 * starts serving them the real menu.
 */
async function sendMenuForUser(phone: string, user: any) {
  if (config.features.legacyBanking && !user.bankAccount?.accountNumber) {
    return sendNoAccountPrompt(phone, user);
  }
  // No shop is needed to hold a balance, add money or cash out; only the
  // shop-based rows (invoices, products) send someone to setup when tapped.
  return sendMainMenu(phone, user);
}

/** First-run welcome for the crypto-invoicing product: one button into shop setup. */
async function sendShopSetupPrompt(phone: string, user: any) {
  return whatsapp.sendButtonsMessage(
    phone,
    `Hi ${displayNameOf(user)}! Welcome to 3rike Pay.\n\n` +
      `Send your customers an invoice and get paid in crypto from any chain, shown in your own currency.\n\n` +
      `Let's set up your shop first.`,
    [{ id: "business_profile", title: "Set up my shop" }]
  );
}

/** Personalized "you don't have an account yet" — interactive button, no template. */
async function sendNoAccountPrompt(phone: string, user: any) {
  const displayName = displayNameOf(user);

  const sent = await whatsapp.sendButtonsMessage(
    phone,
    `Hi ${displayName}! Welcome to 3rike Pay. Send, receive, and manage your money with ease.`,
    [{ id: "create_wallet", title: "Create Wallet" }]
  );

  await logWebhookEvent(
    "notification",
    "welcome_create_wallet",
    { phone, name: displayName, sent, source: "no_account_prompt_text" },
    phone
  ).catch(() => {});

  return true;
}

/** Menu rows that belong to the legacy Nigerian-banking features. */
/** Menu rows hidden while invoicing is paused. */
const INVOICING_MENU_ROWS = new Set(["create_invoice", "invoices", "create_product", "business_profile"]);
/** Menu wording that talks about shops and earnings, swapped for plain money words while invoicing is paused. */
const PAUSED_MENU_COPY: Record<string, { title?: string; description: string }> = {
  check_balance: { description: "What you have to spend" },
  transactions: { title: "Activity", description: "Money in and out" },
  cash_out: { description: "Send your balance to a bank" },
  set_currency: { description: "Choose your currency" },
};
const LEGACY_MENU_ROWS = new Set(["send_money", "buy_airtime", "buy_data"]);

async function sendMainMenu(phone: string, user?: any) {
  const paused = invoicingPaused();
  const shop = paused ? undefined : user?.business?.name;
  const sections = MESSAGES.MAIN_MENU.SECTIONS.map((s) => ({
    title: paused && s.title === "Business" ? "Settings" : s.title,
    rows: s.rows
      .filter((r) => (config.features.legacyBanking || !LEGACY_MENU_ROWS.has(r.id)) && !(paused && INVOICING_MENU_ROWS.has(r.id)))
      .map((r) => (paused && PAUSED_MENU_COPY[r.id] ? { ...r, ...PAUSED_MENU_COPY[r.id] } : r)),
  })).filter((s) => s.rows.length > 0);
  // WhatsApp lists hold at most 10 rows: add the stocks entry only if there is room for it.
  if (sections.reduce((n, s) => n + s.rows.length, 0) < 10) sections.push({ title: "Invest", rows: [{ id: "stocks", title: "Stocks" } as any] });

  return whatsapp.sendListMessage(
    phone,
    shop ? MESSAGES.MAIN_MENU.TEXT_NAMED.replace("{{shop}}", shop) : MESSAGES.MAIN_MENU.TEXT,
    MESSAGES.MAIN_MENU.LIST_BUTTON,
    sections
  );
}

/** Reply for a legacy feature (KYC, send to bank) that is switched off. */
async function sendLegacyOffNotice(phone: string, user: any) {
  await whatsapp.sendTextMessage(
    phone,
    "That isn't available right now. You can create invoices, check your balance and manage your shop."
  );
  return sendMenuForUser(phone, user);
}
