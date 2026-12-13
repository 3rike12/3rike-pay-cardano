import { relay, type BridgeQuote, type BridgeStatus, type BridgeStatusResponse } from "@/services/relay";
import { configuredLimits } from "@/rails/limitConfig";
import type { IntentState, Rail, RailEventInput, RailInstruction, RailQuote, RailRequest, SwapRequest } from "@/rails/types";

// ============================================
// Relay as a rail
//
// Relay has no webhooks, so completion is learned by polling its status
// endpoint. Every quote mints its own deposit address and money sent to
// ANY of them is a real payment, so a payment is judged by all of its
// addresses together (`summariseQuoteStatuses`).
// ============================================

/** The payment status vocabulary in canonical terms. */
export function mapBridgeStatus(status: BridgeStatus | string): IntentState {
  switch (status) {
    case "SUCCESS":
      return "settled";
    case "REFUNDED":
      return "refunded";
    case "FAILED":
      return "failed";
    case "PROCESSING":
      return "processing";
    case "PENDING_DEPOSIT":
    default:
      return "awaiting_funds";
  }
}

export interface QuoteStatusSummary {
  /** The payment's state across all its deposit addresses. Never "created" or "expired". */
  state: IntentState;
  /** The status that decided it (for display and audit). */
  providerStatus?: string;
  /** Index (into the quotes that were polled) of the address that was paid. Only when settled. */
  paidIndex?: number;
}

/**
 * Combine the status of every deposit address a payment ever minted.
 *
 * `results` is aligned with the quotes that were polled; `null` means that
 * poll failed. Order of precedence:
 *   1. any address settled          -> settled (that address is `paidIndex`)
 *   2. any address mid-swap          -> processing
 *   3. every address answered and every one is dead -> refunded if any was
 *      refunded, otherwise failed. One unused or expired quote must never
 *      fail a payment that still has a live address, and a failed poll is not
 *      evidence of anything.
 *   4. otherwise                     -> awaiting_funds
 */
export function summariseQuoteStatuses(results: Array<BridgeStatusResponse | null>): QuoteStatusSummary {
  const paidIndex = results.findIndex((r) => r?.status === "SUCCESS");
  if (paidIndex >= 0) return { state: "settled", providerStatus: "SUCCESS", paidIndex };

  const answered = results.filter((r): r is BridgeStatusResponse => r !== null);

  const inFlight = answered.find((r) => mapBridgeStatus(r.status) === "processing");
  if (inFlight) return { state: "processing", providerStatus: inFlight.status };

  const allDead =
    answered.length > 0 &&
    answered.length === results.length &&
    answered.every((r) => r.status === "REFUNDED" || r.status === "FAILED");
  if (allDead) {
    const refunded = answered.some((r) => r.status === "REFUNDED");
    return { state: refunded ? "refunded" : "failed", providerStatus: refunded ? "REFUNDED" : "FAILED" };
  }

  return { state: "awaiting_funds", providerStatus: answered[answered.length - 1]?.status };
}

/** One canonical event for a single deposit address's status. */
export function bridgeEvent(status: BridgeStatusResponse, dedupeKey?: string): RailEventInput {
  return {
    type: mapBridgeStatus(status.status),
    providerStatus: status.providerStatus ?? status.status,
    dedupeKey,
    detail: status.swapDetails ? { swapDetails: status.swapDetails } : undefined,
  };
}

const EVM_ORIGIN_CHAINS = ["eth", "base", "arb", "op", "pol", "avax", "gnosis"];

function asSwap(req: RailRequest): SwapRequest {
  if (req.kind !== "swap") throw new Error("Relay swaps crypto; it cannot make a bank payout.");
  return req;
}

function quoteFrom(q: BridgeQuote, rail: string): RailQuote {
  return {
    rail,
    amountIn: q.amountIn,
    amountInFormatted: q.amountInFormatted ?? null,
    amountOut: q.amountOut,
    deadline: q.deadline,
  };
}

function swapBody(req: SwapRequest) {
  return {
    amount: req.amount,
    swapType: req.swapType,
    originAsset: req.originAsset,
    destinationAsset: req.destinationAsset,
    recipient: req.recipient,
    refundTo: req.refundTo,
    deadline: req.deadline,
  };
}

async function initiateSwap(req: RailRequest, id: string): Promise<RailInstruction> {
  const { quote } = await relay.requestQuote(swapBody(asSwap(req)));
  return {
    ...quoteFrom(quote, id),
    rail: id,
    railRef: quote.requestId,
    requestId: quote.requestId,
    depositAddress: quote.depositAddress,
    depositMemo: null,
    raw: quote,
  };
}

/** Money in: a customer pays from any chain and token, the treasury receives USDC on Base. */
export const relayRail: Rail = {
  id: "relay",
  direction: "in",
  priority: 10,
  capabilities: () => ({ kinds: ["swap"], chains: EVM_ORIGIN_CHAINS, ...configuredLimits("relay") }),
  // Relay has no dry-run quote that avoids minting an address, so a quote is an initiate; callers that only
  // want a price should not use it for payments.
  quote: async (req) => quoteFrom((await relay.requestQuote(swapBody(asSwap(req)))).quote, "relay"),
  initiate: (req) => initiateSwap(req, "relay"),
};

/** Money out to a crypto address: the treasury's USDC is swapped to the user's chosen token and chain. */
export const relayPayoutRail: Rail = {
  id: "relay-payout",
  direction: "out",
  priority: 20,
  capabilities: () => ({ kinds: ["swap"], chains: EVM_ORIGIN_CHAINS, requiresKyc: true, ...configuredLimits("relay-payout") }),
  quote: async (req) => quoteFrom((await relay.requestQuote(swapBody(asSwap(req)))).quote, "relay-payout"),
  initiate: (req) => initiateSwap(req, "relay-payout"),
};
