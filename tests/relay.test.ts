import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/config", () => ({
  config: {
    logLevel: "silent",
    relay: {
      baseUrl: "https://api.relay.link",
      apiKey: "",
      recipient: "0x879cC279991D86e1B38CdAbF069632ECb32cD4FF",
      refundTo: "0x879cC279991D86e1B38CdAbF069632ECb32cD4FF",
      originAsset: "8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      destinationAsset: "8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      destinationDecimals: 6,
      slippageBps: 100,
    },
    fx: { rates: { USD: 1, NGN: 1550, RWF: 1450 } },
  },
}));

import { mapRelayStatus, requestQuote, getStatus, listPayableTokens, resolveOriginAsset, resolveDefaultOrigin, fiatToDestinationUnits, parseAsset, isRelayEnabled } from "@/services/relay";

const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ZERO = "0x0000000000000000000000000000000000000000";

let calls: Array<{ url: string; init: any }>;
const reply = (body: unknown, status = 200) => {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }));
};

beforeEach(() => {
  calls = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("Relay's statuses in our words", () => {
  it.each([
    ["waiting", "PENDING_DEPOSIT"],
    ["depositing", "PROCESSING"],
    ["pending", "PROCESSING"],
    ["submitted", "PROCESSING"],
    ["success", "SUCCESS"],
    ["refund", "REFUNDED"],
  ])("%s is %s", (relay, ours) => {
    expect(mapRelayStatus(relay)).toBe(ours);
  });

  it("a failure is still processing, because Relay retries or refunds it", () => {
    expect(mapRelayStatus("failure")).toBe("PROCESSING");
  });

  it("a failure with no refund coming is final", () => {
    expect(mapRelayStatus("failure", "NO_REFUND_ROUTE")).toBe("FAILED");
  });

  it("an unknown word means keep waiting, never settle", () => {
    expect(mapRelayStatus("something-new")).toBe("PENDING_DEPOSIT");
    expect(mapRelayStatus(undefined)).toBe("PENDING_DEPOSIT");
  });
});

describe("requestQuote", () => {
  const quoteBody = {
    steps: [{ id: "deposit", requestId: "0xreq", depositAddress: "0x01d675248B37Fb1101681226EFcF74B38138f60b" }],
    details: { currencyIn: { amount: "2029445", amountFormatted: "2.029445" }, currencyOut: { amount: "2000000" }, timeEstimate: 1 },
  };
  const deadline = new Date("2030-01-01T00:00:00Z");

  it("asks for an exact-output strict deposit address into the treasury, and returns what the payer must send", async () => {
    reply(quoteBody);
    const { quote } = await requestQuote({ amount: "2000000", swapType: "EXACT_OUTPUT", originAsset: `42161:${ARB_USDC}`, deadline });
    expect(quote).toMatchObject({ depositAddress: "0x01d675248B37Fb1101681226EFcF74B38138f60b", requestId: "0xreq", amountIn: "2029445", amountInFormatted: "2.029445", amountOut: "2000000" });
    const sent = JSON.parse(calls[0].init.body);
    expect(calls[0].url).toBe("https://api.relay.link/quote/v2");
    expect(sent).toMatchObject({
      originChainId: 42161,
      destinationChainId: 8453,
      originCurrency: ARB_USDC,
      destinationCurrency: BASE_USDC.toLowerCase(),
      amount: "2000000",
      tradeType: "EXACT_OUTPUT",
      recipient: "0x879cC279991D86e1B38CdAbF069632ECb32cD4FF",
      useDepositAddress: true,
      strict: true,
    });
  });

  it("sends the payer's own refund address when there is one", async () => {
    reply(quoteBody);
    const refund = "0x1111111111111111111111111111111111111111";
    await requestQuote({ amount: "2000000", originAsset: `42161:${ARB_USDC}`, refundTo: refund, deadline });
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ refundTo: refund, user: refund });
  });

  it("sends no API key header unless one is configured", async () => {
    reply(quoteBody);
    await requestQuote({ amount: "1", originAsset: `42161:${ARB_USDC}`, deadline });
    expect(calls[0].init.headers["x-api-key"]).toBeUndefined();
  });

  it("refuses an answer with no deposit address, so nothing is promised to a payer", async () => {
    reply({ steps: [{ id: "deposit" }], details: quoteBody.details });
    await expect(requestQuote({ amount: "1", originAsset: `42161:${ARB_USDC}`, deadline })).rejects.toThrow("no deposit address");
  });

  it("refuses an answer with no amounts", async () => {
    reply({ steps: quoteBody.steps, details: {} });
    await expect(requestQuote({ amount: "1", originAsset: `42161:${ARB_USDC}`, deadline })).rejects.toThrow("no amounts");
  });

  it("fails clearly when Relay says no", async () => {
    reply({ message: "No routes found" }, 400);
    await expect(requestQuote({ amount: "1", originAsset: `42161:${ARB_USDC}`, deadline })).rejects.toThrow(/failed \(400\)/);
  });
});

describe("getStatus", () => {
  it("looks the order up by its request id and gives our word plus the transaction links", async () => {
    reply({ status: "success", inTxHashes: ["0xaaa"], txHashes: ["0xbbb"], originChainId: 42161, destinationChainId: 8453 });
    const r = await getStatus("0xreq");
    expect(calls[0].url).toBe("https://api.relay.link/intents/status/v3?requestId=0xreq");
    expect(r.status).toBe("SUCCESS");
    expect(r.providerStatus).toBe("success");
    expect((r.swapDetails as any).originChainTxHashes[0]).toEqual({ hash: "0xaaa", explorerUrl: "https://arbiscan.io/tx/0xaaa" });
    expect((r.swapDetails as any).destinationChainTxHashes[0].explorerUrl).toBe("https://basescan.org/tx/0xbbb");
  });

  it("is waiting before any deposit", async () => {
    reply({ status: "waiting" });
    expect((await getStatus("0xreq")).status).toBe("PENDING_DEPOSIT");
  });
});

describe("the token list", () => {
  const currencies = [
    { chainId: 42161, address: ARB_USDC, symbol: "USDC", decimals: 6 },
    { chainId: 42161, address: ZERO, symbol: "ETH", decimals: 18 },
    { chainId: 8453, address: ZERO, symbol: "ETH", decimals: 18 },
    { chainId: 8453, address: BASE_USDC, symbol: "USDC", decimals: 6 },
    { chainId: 137, address: ZERO, symbol: "POL", decimals: 18 },
    { chainId: 42161, address: "0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f", symbol: "WBTC", decimals: 8 },
  ];

  it("offers USDC, USDT and ETH on our chains, USDC on Base included, and adds the stablecoins the default list leaves out", async () => {
    reply([currencies]);
    const tokens = await listPayableTokens();
    expect(tokens.map((t) => `${t.symbol}/${t.blockchain}`).sort()).toEqual(["ETH/arb", "ETH/base", "USDC/arb", "USDC/avax", "USDC/base", "USDT/base", "USDT/pol"]);
    const eth = tokens.find((t) => t.symbol === "ETH" && t.blockchain === "base")!;
    expect(eth).toMatchObject({ assetId: `8453:${ZERO}`, contractAddress: null, decimals: 18 });
  });

  it("finds a token by symbol and chain, preferring Base", async () => {
    expect(await resolveOriginAsset("usdc", "arb")).toMatchObject({ blockchain: "arb", symbol: "USDC" });
    expect(await resolveOriginAsset("eth")).toMatchObject({ blockchain: "base" });
    expect(await resolveOriginAsset("usdc", "base")).toMatchObject({ blockchain: "base", symbol: "USDC" });
    expect(await resolveOriginAsset("usdt", "base")).toMatchObject({ blockchain: "base", symbol: "USDT" });
  });

  it("pre-prepares a payment in the first thing on offer: USDC on Base", async () => {
    expect(await resolveDefaultOrigin()).toMatchObject({ symbol: "USDC", blockchain: "base" });
  });
});

describe("pricing and addresses", () => {
  it("prices a fiat amount in USDC units, rounding up", () => {
    expect(fiatToDestinationUnits(1550, "NGN")).toBe("1000000");
    expect(fiatToDestinationUnits(1000, "NGN")).toBe("645162");
    expect(fiatToDestinationUnits(5, "USD")).toBe("5000000");
  });

  it("will not price a currency with no rate", () => {
    expect(() => fiatToDestinationUnits(5, "XYZ")).toThrow("don't support XYZ");
  });

  it("reads and rejects asset ids", () => {
    expect(parseAsset(`8453:${BASE_USDC}`)).toEqual({ chainId: 8453, address: BASE_USDC });
    expect(() => parseAsset("nep141:usdc.near")).toThrow("Not a valid asset");
  });

  it("is on when there is a treasury to pay into", () => {
    expect(isRelayEnabled()).toBe(true);
  });
});
