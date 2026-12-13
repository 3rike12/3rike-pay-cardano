import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import express from "express";

vi.mock("@/config", () => ({
  config: { logLevel: "debug", redis: {}, app: { baseUrl: "https://pay.example.com" }, walletConnect: { projectId: "" }, relay: {} },
}));
const invoiceFind = vi.fn();
const txFind = vi.fn();
vi.mock("@/db/prisma", () => ({
  prisma: { invoice: { findUnique: (...a: any[]) => invoiceFind(...a) }, transaction: { findUnique: (...a: any[]) => txFind(...a) } },
}));
const resolveOriginAsset = vi.fn();
vi.mock("@/services/relay", () => ({
  EVM_ADDRESS_RE: /^0x[a-fA-F0-9]{40}$/,
  walletChainIds: () => [8453],
  relay: {
    isRelayEnabled: () => true,
    listPayableTokens: async () => [{ symbol: "USDT", blockchain: "base" }, { symbol: "USDC", blockchain: "arb" }],
    resolveOriginAsset: (...a: any[]) => resolveOriginAsset(...a),
  },
}));
const createCryptoPayment = vi.fn();
vi.mock("@/services/cryptoInvoice", () => ({
  originMetaFor: (t: any) => ({ symbol: t.symbol, chain: t.blockchain, tokenAddress: t.contractAddress ?? null, decimals: t.decimals }),
  createCryptoPayment: (...a: any[]) => createCryptoPayment(...a),
  getCryptoPaymentState: vi.fn(),
  scheduleCryptoVerification: vi.fn(),
}));
const getInvoiceByReference = vi.fn();
vi.mock("@/services/invoice", () => ({ getInvoiceByReference: (...a: any[]) => getInvoiceByReference(...a), settleInvoicePayment: vi.fn(), isTopUpInvoice: (items: any) => Array.isArray(items) && items.length === 1 && items[0]?.name === "Wallet top-up" }));

import { config } from "@/config";
import { payApiRouter } from "@/api/pay";

describe("pay API: payment-link QR", () => {
  it("serves a PNG QR of the Vercel payment link", async () => {
    const app = express();
    app.use("/api/pay", payApiRouter);
    const res = await request(app).get("/api/pay/3RIKE-TEST-1/qr.png");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.body.length).toBeGreaterThan(500);
    expect(res.body.subarray(0, 4).toString("hex")).toBe("89504e47");
  });
});

describe("pay API: merchant details", () => {
  const invoice = {
    reference: "3RIKE-TEST-1", merchantId: "SECRET-USER-ID", id: "SECRET-INVOICE-ID", buyerPhone: "0781234567",
    amount: 5000, currency: "RWF", items: [], status: "pending_payment", expiresAt: new Date(Date.now() + 600_000),
    createdAt: new Date("2026-11-12T08:00:00Z"), paidAt: null,
    merchant: {
      name: "Owner Name",
      business: { name: "Kigali Corner Shop", country: "RW", phone: "+250788123456", email: "hello@shop.example", registrationNumber: "RDB-1" },
    },
  };
  const app = () => { const a = express(); a.use(express.json()); a.use("/api/pay", payApiRouter); return a; };

  it("returns the merchant's saved business profile", async () => {
    invoiceFind.mockResolvedValue(invoice); txFind.mockResolvedValue(null);
    const res = await request(app()).get("/api/pay/3RIKE-TEST-1");
    expect(res.status).toBe(200);
    expect(res.body.merchant).toBe("Kigali Corner Shop");
    expect(res.body.merchantInfo).toEqual({
      name: "Kigali Corner Shop", country: "RW", phone: "+250788123456", email: "hello@shop.example", registrationNumber: "RDB-1",
    });
  });

  it("never leaks internal ids or the buyer's phone", async () => {
    invoiceFind.mockResolvedValue(invoice); txFind.mockResolvedValue(null);
    const body = JSON.stringify((await request(app()).get("/api/pay/3RIKE-TEST-1")).body);
    expect(body).not.toContain("SECRET-USER-ID");
    expect(body).not.toContain("SECRET-INVOICE-ID");
    expect(body).not.toContain("0781234567");
  });

  it("falls back to the owner's name when no business profile exists", async () => {
    invoiceFind.mockResolvedValue({ ...invoice, merchant: { name: "Owner Name", business: null } }); txFind.mockResolvedValue(null);
    const res = await request(app()).get("/api/pay/3RIKE-TEST-1");
    expect(res.body.merchant).toBe("Owner Name");
    expect(res.body.merchantInfo.phone).toBeNull();
  });

  it("a wallet top-up shows no shop details, only the person's own name", async () => {
    invoiceFind.mockResolvedValue({ ...invoice, items: [{ name: "Wallet top-up", qty: 1, unitPrice: 20 }], merchant: { name: "Ada", business: { name: "Kigali Corner Shop", country: "RW", phone: "+250788123456" } } });
    txFind.mockResolvedValue(null);
    const res = await request(app()).get("/api/pay/3RIKE-TEST-1");
    expect(res.body.topUp).toBe(true);
    expect(res.body.merchant).toBe("Ada");
    expect(res.body.merchantInfo).toEqual({});
    expect(JSON.stringify(res.body)).not.toContain("Kigali Corner Shop");
  });
});

describe("pay API: cross-origin use from a separately hosted page", () => {
  it("answers a browser preflight from another origin (the Vercel page)", async () => {
    const helmet = (await import("helmet")).default;
    const cors = (await import("cors")).default;
    const app = express();
    app.use(helmet({ contentSecurityPolicy: false }));
    app.use(cors());
    app.use(express.json());
    app.use("/api/pay", payApiRouter);

    const pre = await request(app)
      .options("/api/pay/3RIKE-TEST-1/quote")
      .set("Origin", "https://pay.3rike.com")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type");
    expect(pre.status).toBeLessThan(300);
    expect(pre.headers["access-control-allow-origin"]).toBeTruthy();
    expect(pre.headers["access-control-allow-headers"]).toMatch(/content-type/i);
  });
});

describe("pay API: payment options", () => {
  const TREASURY = "0x2527D02599Ba641c19FEa793cD0F167589a0f10D";
  const invoice = {
    reference: "3RIKE-TEST-1", merchantId: "m1", id: "inv1", amount: 5000, currency: "RWF", items: [], status: "pending_payment",
    expiresAt: new Date(Date.now() + 600_000), createdAt: new Date(), paidAt: null, merchant: { name: "Shop", business: null },
  };
  const app = () => { const a = express(); a.use(express.json()); a.use("/api/pay", payApiRouter); return a; };

  beforeEach(() => {
    vi.clearAllMocks();
    invoiceFind.mockResolvedValue(invoice);
    txFind.mockResolvedValue(null);
    getInvoiceByReference.mockResolvedValue(invoice);
    resolveOriginAsset.mockResolvedValue({ assetId: "nep141:usdt", symbol: "USDT", blockchain: "base" });
    (config as any).treasury = { address: TREASURY, tokenContract: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", tokenDecimals: 6 };
  });
  afterEach(() => {
    delete (config as any).treasury;
  });

  it("offers exactly the tokens Relay can bridge: no special USDC-on-Base entry", async () => {
    const res = await request(app()).get("/api/pay/3RIKE-TEST-1");
    expect(res.body.tokens.map((t: any) => `${t.symbol}/${t.chain}`)).toEqual(["USDT/base", "USDC/arb"]);
  });

  it("every token, USDC on Base included, is handed to Relay as a swap (Relay decides what it supports)", async () => {
    for (const [symbol, chain] of [["USDT", "base"], ["USDC", "arb"], ["USDC", "base"]]) {
      resolveOriginAsset.mockClear();
      await request(app()).post("/api/pay/3RIKE-TEST-1/quote").send({ symbol, chain });
      expect(resolveOriginAsset).toHaveBeenCalledWith(symbol, chain);
    }
    expect(createCryptoPayment).toHaveBeenCalledWith(expect.not.objectContaining({ direct: true }));
  });

  it("accepts a deposit hash from an older page and says ok: Relay sees the deposit itself", async () => {
    const res = await request(app()).post("/api/pay/3RIKE-TEST-1/submit").send({ txHash: "0x" + "a".repeat(64) });
    expect(res.body).toEqual({ ok: true });
    const bad = await request(app()).post("/api/pay/3RIKE-TEST-1/submit").send({ txHash: "nope" });
    expect(bad.status).toBe(400);
  });

});

