import { Router, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { prisma } from "@/db/prisma";
import { config } from "@/config";
import { relay, EVM_ADDRESS_RE, walletChainIds } from "@/services/relay";
import {
  createCryptoPayment,
  originMetaFor,
  getCryptoPaymentState,
  scheduleCryptoVerification,
} from "@/services/cryptoInvoice";
import { getInvoiceByReference, isTopUpInvoice } from "@/services/invoice";
import { paymentQrPng } from "@/utils/qr";
import { createLogger } from "@/utils/logger";

const logger = createLogger("pay-page");

// Public buyer-facing payment API. The HTML payment flow is hosted on Vercel.
//
//   GET  /api/pay/:reference          invoice + payable tokens (+ live quote if any)
//   POST /api/pay/:reference/quote    {symbol, chain} -> deposit address for that token
//   GET  /api/pay/:reference/status   poll -> awaiting_payment | processing | paid | refunded | failed | expired
//
// Deliberately exposes only what a buyer needs: never the merchant id, the
// buyer's phone, or the internal invoice id.
// ============================================

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  message: { error: "Too many requests. Please slow down." },
  standardHeaders: true,
  legacyHeaders: false,
});

export const payApiRouter = Router();

// QR image for a payment link. This remains an API endpoint; the page itself is
// served by Vercel at /pay/:reference.
payApiRouter.get("/:reference/qr.png", limiter, async (req: Request, res: Response) => {
  try {
    const origin = config.app.baseUrl || `${req.protocol}://${req.get("host")}`;
    const png = await paymentQrPng(`${origin}/pay/${encodeURIComponent(req.params.reference)}`);
    res.type("png").set("Cache-Control", "public, max-age=3600").send(png);
  } catch {
    res.status(500).json({ error: "Could not render the QR code" });
  }
});

async function publicView(reference: string) {
  const invoice = await prisma.invoice.findUnique({
    where: { reference },
    include: { merchant: { include: { business: true } } },
  });
  if (!invoice) return null;
  const topUp = isTopUpInvoice(invoice.items);

  const tx = await prisma.transaction.findUnique({ where: { reference } });
  const quote = (tx?.metadata as any)?.bridge ?? null;

  let qr: string | null = null;
  if (quote?.depositAddress) {
    qr = `data:image/png;base64,${(await paymentQrPng(quote.depositAddress)).toString("base64")}`;
  }

  return {
    reference: invoice.reference,
    // A top-up is the person adding money to their own balance, so it carries
    // no shop details: just their own name, if they have one.
    topUp,
    merchant: topUp ? invoice.merchant?.name || "" : invoice.merchant?.business?.name || invoice.merchant?.name || "Merchant",
    // The shop details the merchant saved in their business profile - the same
    // ones an invoice carries. Never the user id, the buyer's phone, or the
    // internal invoice id.
    merchantInfo: topUp ? {} : {
      name: invoice.merchant?.business?.name || invoice.merchant?.name || null,
      country: invoice.merchant?.business?.country ?? null,
      phone: invoice.merchant?.business?.phone ?? null,
      email: invoice.merchant?.business?.email ?? null,
      registrationNumber: invoice.merchant?.business?.registrationNumber ?? null,
    },
    issuedAt: invoice.createdAt,
    amount: invoice.amount,
    currency: invoice.currency,
    items: invoice.items,
    status: invoice.status,
    expiresAt: invoice.expiresAt,
    receipt:
      invoice.status === "paid"
        ? {
            paidAt: invoice.paidAt,
            paidWith: (tx?.metadata as any)?.receipt?.paidWith ?? null,
            txUrl: (tx?.metadata as any)?.receipt?.txUrl ?? null,
          }
        : null,
    quote: quote && {
      depositAddress: quote.depositAddress,
      amountIn: quote.amountIn,
      origin: quote.origin,
      refundTo: quote.refundTo,
      amountInFormatted: quote.amountInFormatted,
      originLabel: quote.originLabel,
      deadline: quote.deadline,
      qr,
    },
  };
}

payApiRouter.get("/:reference", limiter, async (req: Request, res: Response) => {
  try {
    const view = await publicView(req.params.reference);
    if (!view) return res.status(404).json({ error: "Invoice not found" });

    let tokens: Array<{ symbol: string; chain: string; label: string }> = [];
    try {
      tokens = (await relay.listPayableTokens()).map((t) => ({
        symbol: t.symbol,
        chain: t.blockchain,
        label: `${t.symbol} on ${t.blockchain}`,
      }));
    } catch (error: any) {
      logger.warn("Could not load token list", { error: error?.message });
    }
    res.json({
      ...view,
      tokens,
      enabled: relay.isRelayEnabled(),
      walletChainIds: walletChainIds(),
      walletConnectProjectId: config.walletConnect.projectId || null,
    });
  } catch (error: any) {
    logger.error("Pay view failed", { error: error?.message });
    res.status(500).json({ error: "Something went wrong" });
  }
});

payApiRouter.post("/:reference/quote", limiter, async (req: Request, res: Response) => {
  try {
    const invoice = await getInvoiceByReference(req.params.reference);
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });
    if (!relay.isRelayEnabled()) {
      return res.status(503).json({ error: "Crypto payments are not enabled on this server." });
    }

    const symbol = String(req.body?.symbol || "");
    const chain = req.body?.chain ? String(req.body.chain) : undefined;

    const token = await relay.resolveOriginAsset(symbol, chain);
    if (!token) return res.status(400).json({ error: "That token isn't supported." });

    // A failed swap refunds here, so it must be the buyer's own address.
    const refundTo = req.body?.refundTo ? String(req.body.refundTo).trim() : undefined;
    if (refundTo && !EVM_ADDRESS_RE.test(refundTo)) {
      return res.status(400).json({ error: "That refund address isn't a valid 0x address." });
    }

    await createCryptoPayment({
      merchantId: invoice.merchantId,
      invoiceId: invoice.id,
      originAsset: token.assetId,
      originLabel: `${token.symbol} on ${token.blockchain}`,
      refundTo,
      originMeta: originMetaFor(token),
    });
    scheduleCryptoVerification(invoice.reference);

    res.json(await publicView(invoice.reference));
  } catch (error: any) {
    logger.error("Pay quote failed", { error: error?.message });
    res.status(400).json({ error: error?.message || "Could not create the payment." });
  }
});

// Relay needs no deposit hash: it sees the deposit by itself. Kept so an older page that still posts it gets a plain "ok".
payApiRouter.post("/:reference/submit", limiter, async (req: Request, res: Response) => {
  const txHash = String(req.body?.txHash || "");
  if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) return res.status(400).json({ error: "Invalid transaction hash" });
  res.json({ ok: true });
});

payApiRouter.get("/:reference/status", limiter, async (req: Request, res: Response) => {
  try {
    const { state, bridgeStatus } = await getCryptoPaymentState(req.params.reference);
    if (state === "unknown") return res.status(404).json({ error: "Invoice not found" });
    res.json({ state, bridgeStatus });
  } catch (error: any) {
    res.status(500).json({ error: "Something went wrong" });
  }
});
