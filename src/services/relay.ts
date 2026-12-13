import { config } from "@/config";
import { createLogger } from "@/utils/logger";

const logger = createLogger("relay");

// ============================================
// Relay (relay.link): move money between chains.
//
// Money in:  a payer sends any supported token from any supported chain to a one-off deposit address; Relay delivers
//            USDC on Base to the treasury. Money out: the treasury sends USDC to a deposit address and Relay delivers the
//            token the person chose, on their chain.
//
// Flow: POST /quote/v2 (useDepositAddress, strict) -> a deposit address and a request id -> the payer sends funds ->
// poll GET /intents/status/v3 until success / refund. Relay has no webhooks, so polling is the only completion signal.
// No API key is needed to quote or poll; RELAY_API_KEY only raises the rate limit.
//
// Assets are written "<chainId>:<tokenAddress>", for example "8453:0x8335…2913" (the native coin uses the zero address).
// ============================================

/** What a payment is doing, in the words the rest of the code already uses. */
export type BridgeStatus = "PENDING_DEPOSIT" | "PROCESSING" | "SUCCESS" | "REFUNDED" | "FAILED";

export interface BridgeQuote {
  depositAddress: string;
  /** Relay's id for this order. The status endpoint needs it. */
  requestId: string;
  /** What the payer must send, in the origin token's smallest unit. */
  amountIn: string;
  amountInFormatted?: string;
  /** What arrives, in the destination token's smallest unit. */
  amountOut: string;
  deadline?: string;
  timeEstimate?: number;
}

export interface BridgeStatusResponse {
  status: BridgeStatus;
  /** What Relay called it, for audit. */
  providerStatus?: string;
  swapDetails?: Record<string, unknown>;
}

export function isRelayEnabled(): boolean {
  return Boolean(config.relay?.recipient);
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = `${config.relay.baseUrl}${path}`;
  // A hung upstream must fail fast, not leave a customer on a spinner.
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(config.relay.apiKey ? { "x-api-key": config.relay.apiKey } : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    logger.error("Relay request failed", { path, status: res.status, body: body.slice(0, 300) });
    throw new Error(`Relay ${path.split("?")[0]} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

/**
 * Price a fiat amount in base units of the destination asset (USD-pegged).
 * Rounds UP so we never under-collect by a rounding hair.
 */
export function fiatToDestinationUnits(amount: number, currency: string): string {
  const { destinationDecimals } = config.relay;
  const rate = config.fx?.rates?.[currency.toUpperCase()];
  if (!Number.isFinite(rate) || !rate || rate <= 0) {
    throw new Error(`Crypto payments don't support ${currency} invoices yet.`);
  }
  return BigInt(Math.ceil((amount / rate) * 10 ** destinationDecimals)).toString();
}

// --------------------------------------------
// Chains and tokens
// --------------------------------------------

export interface PayableToken {
  /** "<chainId>:<address>". */
  assetId: string;
  symbol: string;
  /** Short chain name: eth, base, arb, op, pol, avax, gnosis. */
  blockchain: string;
  decimals: number;
  /** ERC-20 contract on the token's chain; absent for the native coin (ETH). */
  contractAddress?: string | null;
}

/** EVM chain ids for the origin chains we accept (wallet network switching). */
export const EVM_CHAIN_IDS: Record<string, number> = {
  eth: 1,
  base: 8453,
  arb: 42161,
  op: 10,
  pol: 137,
  avax: 43114,
  gnosis: 100,
};

const CHAIN_BY_ID: Record<number, string> = Object.fromEntries(Object.entries(EVM_CHAIN_IDS).map(([name, id]) => [id, name]));

export function evmChainIdFor(blockchain: string): number | null {
  return EVM_CHAIN_IDS[blockchain] ?? null;
}

export function walletChainIds(): number[] {
  return [8453, 1, 10, 137, 42161, 43114, 100];
}

export const CHAIN_NAMES: Record<string, string> = {
  eth: "Ethereum",
  base: "Base",
  arb: "Arbitrum",
  op: "Optimism",
  pol: "Polygon",
  avax: "Avalanche",
  gnosis: "Gnosis",
};

const EXPLORERS: Record<number, string> = {
  1: "https://etherscan.io/tx/",
  8453: "https://basescan.org/tx/",
  42161: "https://arbiscan.io/tx/",
  10: "https://optimistic.etherscan.io/tx/",
  137: "https://polygonscan.com/tx/",
  43114: "https://snowtrace.io/tx/",
  100: "https://gnosisscan.io/tx/",
};

/** "USDC on base" -> "USDC on Base". */
export function prettyOrigin(label?: string | null): string {
  if (!label) return "";
  const [token, chain] = label.split(" on ");
  return chain ? `${token} on ${CHAIN_NAMES[chain] ?? chain}` : label;
}

export const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const ZERO = "0x0000000000000000000000000000000000000000";

export const EVM_ORIGIN_CHAINS = Object.keys(EVM_CHAIN_IDS);
const PAYABLE_SYMBOLS = ["USDC", "USDT", "ETH"];

export const assetId = (chainId: number, address: string) => `${chainId}:${address.toLowerCase()}`;

export function parseAsset(id: string): { chainId: number; address: string } {
  const [chain, address] = id.split(":");
  const chainId = Number(chain);
  if (!Number.isInteger(chainId) || !EVM_ADDRESS_RE.test(address ?? "")) throw new Error(`Not a valid asset: ${id}`);
  return { chainId, address };
}

interface RelayCurrency {
  chainId: number;
  address: string;
  symbol: string;
  decimals: number;
}

/** Stablecoins Relay quotes but its default token list omits (checked with a live quote). */
const SUPPLEMENTAL: RelayCurrency[] = [
  { chainId: 8453, address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", symbol: "USDT", decimals: 6 },
  { chainId: 43114, address: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", symbol: "USDC", decimals: 6 },
  { chainId: 137, address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", symbol: "USDT", decimals: 6 },
];

let tokenCache: { at: number; tokens: PayableToken[] } | null = null;

export async function listPayableTokens(): Promise<PayableToken[]> {
  if (tokenCache && Date.now() - tokenCache.at < 10 * 60 * 1000) return tokenCache.tokens;
  // One request per chain: Relay caps a request at 100 tokens, and one shared cap would crowd out the smaller chains.
  const perChain = await Promise.all(
    Object.values(EVM_CHAIN_IDS).map((chainId) =>
      call<RelayCurrency[] | RelayCurrency[][]>("/currencies/v2", {
        method: "POST",
        body: JSON.stringify({ chainIds: [chainId], defaultList: true, verified: true, limit: 100 }),
      })
    )
  );
  const all = (perChain as any[]).flat(2) as RelayCurrency[];
  const tokens: PayableToken[] = [];
  const seen = new Set<string>();
  for (const t of all) {
    const blockchain = CHAIN_BY_ID[t.chainId];
    const symbol = String(t.symbol || "").toUpperCase();
    if (!blockchain || !PAYABLE_SYMBOLS.includes(symbol)) continue;
    // The native coin is ETH on the chains where it is ETH; other chains' native coins are not offered.
    const native = t.address.toLowerCase() === ZERO;
    if (native && symbol !== "ETH") continue;
    const id = assetId(t.chainId, t.address);
    // USDC on Base is offered too: Relay quotes it like any other token (a payer on Base just pays a little over the invoice).
    if (seen.has(id)) continue;
    seen.add(id);
    tokens.push({ assetId: id, symbol, blockchain, decimals: t.decimals, contractAddress: native ? null : t.address });
  }
  // Stablecoins people hold that Relay's default list leaves out.
  for (const x of SUPPLEMENTAL) {
    const id = assetId(x.chainId, x.address);
    if (seen.has(id)) continue;
    seen.add(id);
    tokens.push({ assetId: id, symbol: x.symbol, blockchain: CHAIN_BY_ID[x.chainId], decimals: x.decimals, contractAddress: x.address });
  }
  tokenCache = { at: Date.now(), tokens };
  return tokens;
}

/** "usdt arb" -> token. Chain optional; falls back to Base, then whichever chain has it. */
export async function resolveOriginAsset(symbol: string, chain?: string): Promise<PayableToken | null> {
  const tokens = await listPayableTokens();
  const sym = symbol.toUpperCase();
  const matches = tokens.filter((t) => t.symbol === sym);
  if (chain) return matches.find((t) => t.blockchain === chain.toLowerCase()) ?? null;
  return matches.find((t) => t.blockchain === "base") ?? matches[0] ?? null;
}

/** What a payment is pre-prepared in when the payer has not chosen yet, best first: a stablecoin on Base, then ETH on Base, then stablecoins elsewhere. */
export const DEFAULT_ORIGIN_PREFERENCE: ReadonlyArray<readonly [symbol: string, chain: string]> = [
  ["USDC", "base"],
  ["USDT", "base"],
  ["ETH", "base"],
  ["USDC", "arb"],
  ["USDC", "op"],
  ["USDC", "eth"],
  ["USDT", "eth"],
];

/** The token to pre-prepare a payment in: the first of the preferences that is on offer, else anything that is, else none. */
export async function resolveDefaultOrigin(): Promise<PayableToken | null> {
  const tokens = await listPayableTokens();
  for (const [symbol, chain] of DEFAULT_ORIGIN_PREFERENCE) {
    const hit = tokens.find((t) => t.symbol === symbol && t.blockchain === chain);
    if (hit) return hit;
  }
  return tokens[0] ?? null;
}

// --------------------------------------------
// Quotes
// --------------------------------------------

interface RelayQuoteResponse {
  requestId?: string;
  steps?: Array<{ depositAddress?: string | { address?: string }; requestId?: string }>;
  details?: {
    currencyIn?: { amount: string; amountFormatted?: string };
    currencyOut?: { amount: string };
    timeEstimate?: number;
  };
  message?: string;
}

/**
 * Request a quote with a one-off deposit address.
 *
 * `swapType` EXACT_OUTPUT (an invoice: the treasury gets exactly `amount` of the destination) or EXACT_INPUT (a payout:
 * the treasury sends exactly `amount` of the origin asset). Both use a strict address: it takes one deposit and refunds
 * any other, so an address is never a second way to pay.
 */
export async function requestQuote(params: {
  /** EXACT_OUTPUT: smallest units of the destination asset. EXACT_INPUT: smallest units of the origin asset. */
  amount: string;
  swapType?: "EXACT_INPUT" | "EXACT_OUTPUT";
  originAsset?: string;
  destinationAsset?: string;
  recipient?: string;
  /** Where a failed swap's money goes. */
  refundTo?: string;
  deadline: Date;
}): Promise<{ quote: BridgeQuote }> {
  const c = config.relay;
  const origin = parseAsset(params.originAsset || c.originAsset);
  const destination = parseAsset(params.destinationAsset || c.destinationAsset);
  const refundTo = params.refundTo || c.refundTo || ZERO;
  const body = {
    // The wallet that will send. Unknown for a deposit address, so the refund address stands in for it.
    user: EVM_ADDRESS_RE.test(refundTo) && refundTo !== ZERO ? refundTo : c.recipient,
    originChainId: origin.chainId,
    destinationChainId: destination.chainId,
    originCurrency: origin.address,
    destinationCurrency: destination.address,
    amount: params.amount,
    tradeType: params.swapType ?? "EXACT_OUTPUT",
    recipient: params.recipient || c.recipient,
    refundTo,
    useDepositAddress: true,
    strict: true,
    slippageTolerance: String(c.slippageBps),
  };
  const res = await call<RelayQuoteResponse>("/quote/v2", { method: "POST", body: JSON.stringify(body) });

  const step = res.steps?.find((s) => s.depositAddress);
  const dep = typeof step?.depositAddress === "string" ? step.depositAddress : step?.depositAddress?.address;
  const requestId = step?.requestId || res.requestId;
  if (!dep || !requestId) throw new Error(res.message || "Relay returned no deposit address.");

  const inAmount = res.details?.currencyIn?.amount;
  const outAmount = res.details?.currencyOut?.amount;
  if (!inAmount || !outAmount) throw new Error("Relay returned no amounts.");
  return {
    quote: {
      depositAddress: dep,
      requestId,
      amountIn: inAmount,
      amountInFormatted: res.details?.currencyIn?.amountFormatted,
      amountOut: outAmount,
      deadline: params.deadline.toISOString(),
      timeEstimate: res.details?.timeEstimate,
    },
  };
}

// --------------------------------------------
// Status
// --------------------------------------------

interface RelayStatusResponse {
  status?: string;
  inTxHashes?: string[];
  txHashes?: string[];
  originChainId?: number;
  destinationChainId?: number;
  refundFailReason?: string | null;
}

/**
 * Relay's words in ours. Only `success` and `refund` are final. A `failure` is usually retried or refunded, so it is
 * "still processing" unless Relay says no refund will follow.
 */
export function mapRelayStatus(status: string | undefined, refundFailReason?: string | null): BridgeStatus {
  switch ((status || "").toLowerCase()) {
    case "success":
      return "SUCCESS";
    case "refund":
    case "refunded":
      return "REFUNDED";
    case "failure":
      return refundFailReason ? "FAILED" : "PROCESSING";
    case "depositing":
    case "pending":
    case "submitted":
    case "delayed":
      return "PROCESSING";
    case "waiting":
    default:
      return "PENDING_DEPOSIT";
  }
}

export async function getStatus(requestId: string): Promise<BridgeStatusResponse> {
  const r = await call<RelayStatusResponse>(`/intents/status/v3?requestId=${encodeURIComponent(requestId)}`);
  const hash = (h: string, chainId?: number) => ({ hash: h, explorerUrl: chainId && EXPLORERS[chainId] ? `${EXPLORERS[chainId]}${h}` : null });
  return {
    status: mapRelayStatus(r.status, r.refundFailReason),
    providerStatus: r.status,
    swapDetails: {
      originChainTxHashes: (r.inTxHashes ?? []).map((h) => hash(h, r.originChainId)),
      destinationChainTxHashes: (r.txHashes ?? []).map((h) => hash(h, r.destinationChainId)),
    },
  };
}

export const relay = {
  isRelayEnabled,
  requestQuote,
  getStatus,
  fiatToDestinationUnits,
  listPayableTokens,
  resolveOriginAsset,
  resolveDefaultOrigin,
};
