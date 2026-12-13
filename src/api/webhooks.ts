import { transcribe, isConfirmation, isCancellation } from "@/services/transcribe";
import { createDailyLimiter } from "@/services/dailyLimit";
import { Router, Request, Response } from "express";
import { config } from "@/config";
import { createLogger, maskPhone, newTraceId, withLogContext } from "@/utils/logger";
import { metrics } from "@/utils/metrics";

const logger = createLogger("webhook");
import { handleMessage } from "@/bot";
import { whatsapp } from "@/services/whatsapp";
import { prisma, logWebhookEvent } from "@/services/database";
import { autoramp } from "@/services/autoramp";
import { flutterwave } from "@/services/flutterwave";
import { ledger } from "@/services/ledger";
import { markInbound } from "@/services/whatsappWindow";
import { returnUndeliverableGifts } from "@/services/pendingGifts";
import { cleanPhone, formatAmount, formatCurrency, redactPhone, redactSensitiveText } from "@/utils/helpers";
import { applyOfframpEvent } from "@/services/cashout";
import { verifyTodenWebhook } from "@/services/toden";
import { processTodenEvent } from "@/services/kyc";
import { verifyPaycrestSignature } from "@/services/paycrest";
import { applyPaycrestWebhook } from "@/services/paycrestTopup";
import { failInvoicePayment, getInvoiceByReference, settleInvoicePayment } from "@/services/invoice";
import { MESSAGES, KYC_STATUS } from "@/config/constants";

const router = Router();
// The database guard below handles retries after the first delivery finishes.
// Claim the message id synchronously as well, so simultaneous Meta retries
// cannot both pass the read-before-insert check and run the bot flow.
const inFlightWhatsAppMessages = new Set<string>();

// ============================================
// WhatsApp Webhook - Verification (GET)
// ============================================
router.get("/whatsapp", (req: Request, res: Response) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === config.whatsapp.verifyToken) {
    logger.info("WhatsApp webhook verified");
    res.status(200).send(challenge);
  } else {
    logger.warn("WhatsApp webhook verification failed", { mode, token });
    res.sendStatus(403);
  }
});

// ============================================
// WhatsApp Webhook - Messages (POST)
// ============================================
router.post("/whatsapp", async (req: Request, res: Response) => {
  // Respond immediately
  res.sendStatus(200);

  try {
    const body = req.body;

    if (body.object !== "whatsapp_business_account") return;

    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        if (change.field !== "messages") continue;

        const value = change.value;

        // Handle incoming messages
        if (value.messages) {
          for (const msg of value.messages) {
            const phone = cleanPhone(msg.from);
            void markInbound(phone); // starts WhatsApp's 24-hour window for free-form messages to them
            const contact = value.contacts?.[0];
            const name = contact?.profile?.name || "";

            if (msg.id && inFlightWhatsAppMessages.has(msg.id)) {
              logger.info("Skipping concurrent duplicate WhatsApp delivery", { messageId: msg.id });
              continue;
            }
            if (msg.id) inFlightWhatsAppMessages.add(msg.id);

            try {

            // Check for button/list replies
            const buttonReply = msg.interactive?.button_reply;
            const listReply = msg.interactive?.list_reply;

            let text = "";
            if (msg.type === "text") {
              text = msg.text?.body || "";
            } else if (buttonReply) {
              text = buttonReply.title;
            } else if (listReply) {
              text = listReply.title;
            } else if (msg.type === "button") {
              // The tap on a template's quick-reply button (e.g. "My gift") arrives as its own message type, not as an
              // interactive reply: its text is the button's label. Without this the tap would be ignored.
              text = msg.button?.payload || msg.button?.text || "";
            }

            // Idempotency: Meta retries deliveries (same msg.id). Without this
            // guard a retried "Hi" or a retried "Create wallet" tap is
            // processed twice - the user gets the welcome / flow message twice.
            if (msg.id) {
              const duplicate = await prisma.webhookEvent
                .findFirst({
                  where: { source: "whatsapp", eventType: "message", reference: msg.id },
                })
                .catch(() => null);
              if (duplicate) {
                logger.info("Skipping duplicate WhatsApp delivery", { messageId: msg.id });
                continue;
              }
            }

            // A voice note becomes text and is then handled like anything typed. It can never confirm an order.
            // After the duplicate check, so a retried delivery is not transcribed (or answered) twice.
            if (msg.type === "audio" && msg.audio?.id) {
              const heard = await transcribeVoiceNote(phone, msg.audio.id);
              if (heard === null) {
                await logWebhookEvent("whatsapp", "message", { messageId: msg.id, from: phone, type: "audio" }, msg.id);
                continue;
              }
              text = heard;
            }

            // Log webhook event for idempotency. The body is scrubbed first -
            // this row is persisted, and a KYC step puts a BVN in it.
            await logWebhookEvent("whatsapp", "message", {
              messageId: msg.id,
              from: phone,
              type: msg.type,
              text: redactSensitiveText(text),
            }, msg.id);

            // Blue ticks + "typing..." while the bot works. One request does
            // both (read receipt carrying the typing indicator).
            // Fire-and-forget: the reply must never depend on this succeeding,
            // and the indicator auto-dismisses when the reply lands (or after
            // 25s).
            void whatsapp.markAsRead(msg.id).catch(() => {});

            // Process message
            // Everything logged while this message is handled carries the same trace id and the masked number.
            await withLogContext({ traceId: newTraceId(), user: maskPhone(phone), ...(msg.id ? { messageId: msg.id } : {}) }, () =>
              metrics.messageSeconds.time({}, async () => {
                try {
                  await handleMessage(
                    phone,
                    name,
                    text,
                    buttonReply ? { id: buttonReply.id, title: buttonReply.title } : undefined,
                    listReply ? { id: listReply.id, title: listReply.title, description: listReply.description } : undefined
                  );
                  metrics.messages.inc({ outcome: "ok" });
                } catch (error) {
                  metrics.messages.inc({ outcome: "error" });
                  throw error;
                }
              })
            );
            } finally {
              if (msg.id) inFlightWhatsAppMessages.delete(msg.id);
            }
          }
        }

        // Handle status updates
        if (value.statuses) {
          for (const status of value.statuses) {
            const error = status.errors?.[0];
            logger.info("WhatsApp status update", {
              messageId: status.id,
              status: status.status,
              recipientId: redactPhone(String(status.recipient_id ?? "")),
              errorCode: error?.code,
              errorTitle: error?.title,
              errorMessage: error?.message,
              errorDetails: error?.error_data?.details,
            });
            // 131026: the number is not on WhatsApp (or cannot get this message). A gift waiting for it can never be
            // claimed, so give it back now and tell the sender, instead of holding it for 30 days.
            if (status.status === "failed" && error?.code === 131026 && status.recipient_id) {
              try {
                for (const g of await returnUndeliverableGifts(String(status.recipient_id))) {
                  const sender = await prisma.user.findUnique({ where: { id: g.fromUserId }, select: { phone: true } });
                  if (sender?.phone) {
                    await whatsapp.sendTextMessage(
                      sender.phone,
                      `⚠️ We couldn't reach that number on WhatsApp, so your gift didn't go through. The shares are back with you. Check the number and try again. Send *my stocks* to see them.`
                    ).catch(() => {});
                  }
                }
              } catch (e: any) {
                logger.warn("Could not handle an undeliverable gift", { error: e?.message });
              }
            }
          }
        }
      }
    }
  } catch (error: any) {
    logger.error("WhatsApp webhook processing error", { error: error.message });
  }
});

// ============================================
// AutoRamp Webhook (POST)
// ============================================
router.post("/autoramp", async (req: Request, res: Response) => {
  // Verify signature
  const signature = req.headers["x-webhook-signature"] as string;
  const eventType = req.headers["x-webhook-event"] as string;

  if (!signature) {
    logger.warn("AutoRamp webhook missing signature");
    return res.status(401).json({ error: "Missing signature" });
  }

  // express.raw() gives us the untouched bytes AutoRamp signed
  const rawBody: Buffer = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(JSON.stringify(req.body));

  try {
    const isValid = autoramp.verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      logger.error("AutoRamp webhook invalid signature", { eventType });
      return res.status(401).json({ error: "Invalid signature" });
    }
  } catch (error: any) {
    logger.error("AutoRamp webhook signature verification error", { error: error.message });
    return res.status(401).json({ error: "Signature verification failed" });
  }

  // Acknowledge immediately
  res.status(200).json({ received: true });

  // Process async
  try {
    const payload = JSON.parse(rawBody.toString("utf8"));
    const { event, data } = payload;

    await logWebhookEvent("autoramp", event, payload, data?.reference);

    logger.info("AutoRamp webhook received", { event, reference: data?.reference });

    switch (event) {
      case "account.created":
        await handleAccountCreated(data);
        break;
      case "offramp.completed":
      case "offramp.updated":
      case "offramp.failed":
        await handleOfframpEvent(event, data);
        break;
      case "subaccount.inflow":
      case "account.credit":
        await handleInflow(data);
        break;
      case "bank_transfer.completed":
      case "transfer.completed":
      case "transfer.failed":
        await handleBankTransfer(event, data);
        break;
      case "swap.updated":
      case "vas.updated":
        await handleTransactionUpdated(data);
        break;
      default:
        logger.info("Unhandled AutoRamp event", { event });
    }
  } catch (error: any) {
    logger.error("AutoRamp webhook processing error", { error: error.message });
  }
});

// ============================================
// Flutterwave Webhook (POST)
// ============================================
// Toden identity verification result
// ============================================
router.post("/toden", async (req: Request, res: Response) => {
  const secrets = [config.toden.webhookSecret, config.toden.webhookSecretPrevious];
  let event: any;
  try {
    event = verifyTodenWebhook(
      Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {})),
      String(req.header("X-Myaza-Signature-V2") || ""),
      secrets
    );
  } catch (error: any) {
    logger.warn("Toden webhook rejected", { reason: error?.message });
    return res.status(401).send("Invalid signature");
  }

  // Applied exactly once in effect (see services/kyc.ts). A failure answers 5xx
  // so Toden retries; a repeat of a processed event is acknowledged and skipped.
  try {
    const result = await processTodenEvent(event);
    if (result.status === "busy") return res.status(409).send("Busy, retry");
    res.status(200).send("OK");
    if (result.status === "processed" && result.phone && result.notify) {
      await whatsapp.sendTextMessage(result.phone, result.notify).catch(() => {});
    }
  } catch (error: any) {
    logger.error("Toden webhook handling failed", { eventId: event?.id, error: error?.message });
    return res.status(500).send("Error");
  }
});

// ============================================
// Paycrest: naira top-up progress (X-Paycrest-Signature, HMAC-SHA256 over the raw body)
// ============================================
router.post("/paycrest", async (req: Request, res: Response) => {
  const rawBody: Buffer | null = Buffer.isBuffer(req.body) ? req.body : null;
  if (!rawBody || !verifyPaycrestSignature(rawBody, req.header("X-Paycrest-Signature"), config.paycrest.apiSecret)) {
    logger.warn("Paycrest webhook rejected: missing or invalid signature");
    return res.status(401).send("Invalid signature");
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return res.status(400).send("Bad JSON");
  }

  // Anything that fails to apply answers 5xx, so Paycrest retries (it keeps trying for 24 hours).
  // A repeat is harmless: the payment's state machine and the ledger's idempotency key make it a no-op.
  try {
    await logWebhookEvent("paycrest", String(payload?.event ?? "unknown"), payload, `${payload?.data?.id ?? ""}:${payload?.event ?? ""}`).catch(() => {});
    const result = await applyPaycrestWebhook(payload);
    logger.info("Paycrest webhook handled", { event: payload?.event, reference: payload?.data?.reference, result: result.status });
    res.status(200).send("OK");
    if (result.status === "applied" && result.phone && result.notify) {
      await whatsapp.sendTextMessage(result.phone, result.notify).catch(() => {});
    }
  } catch (error: any) {
    logger.error("Paycrest webhook handling failed", { event: payload?.event, error: error?.message });
    return res.status(500).send("Error");
  }
});

router.post("/flutterwave", async (req: Request, res: Response) => {
  // v3 signs with a plain secret-hash header (`verif-hash`); v4 replaced it
  // with `flutterwave-signature`, an HMAC over the raw body. Accept either -
  // which one arrives tells us which API sent the event.
  const legacySignature = req.headers["verif-hash"] as string | undefined;
  const v4Signature = req.headers["flutterwave-signature"] as string | undefined;
  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(JSON.stringify(req.body));

  if (!legacySignature && !v4Signature) {
    logger.warn("Flutterwave webhook missing signature header");
    return res.status(401).json({ error: "Missing signature" });
  }

  const isValid = legacySignature
    ? flutterwave.verifyWebhookSignature(legacySignature)
    : flutterwave.verifyV4WebhookSignature(rawBody, v4Signature as string);
  if (!isValid) {
    logger.warn("Flutterwave webhook invalid signature");
    return res.status(401).json({ error: "Invalid signature" });
  }

  // Acknowledge immediately
  res.status(200).json({ received: true });

  try {
    const payload = JSON.parse(rawBody.toString("utf8"));
    // v3 calls it `event`, v4 calls it `type` - same switch handles both.
    const event = (payload.type || payload.event) as string;
    const data = payload.data ?? {};

    // Idempotency key: event + tx_ref/reference
    const webhookId = `${event}:${data.id || data.tx_ref || data.reference || Date.now()}`;
    await logWebhookEvent("flutterwave", event, payload, webhookId);

    logger.info("Flutterwave webhook received", { event, reference: data.tx_ref || data.reference });

    switch (event) {
      case "charge.completed":
        await handleFlutterwaveChargeCompleted(data);
        break;
      case "charge.failed":
        await handleFlutterwaveChargeFailed(data);
        break;
      case "transfer.completed":
        await handleFlutterwaveTransferCompleted(data);
        break;
      case "transfer.failed":
        await handleFlutterwaveTransferFailed(data);
        break;
      default:
        logger.info("Unhandled Flutterwave event", { event });
    }
  } catch (error: any) {
    logger.error("Flutterwave webhook processing error", { error: error.message });
  }
});

// ============================================
// Event handlers
// ============================================

async function handleAccountCreated(data: any) {
  logger.info("Account created webhook", { data });

  const accountNumber = String(data.accountNumber ?? "").replace(/[^0-9]/g, "");
  const reference = data.reference as string | undefined;

  if (!accountNumber && !reference) return;

  const bankAccount = await prisma.bankAccount.findFirst({
    where: {
      OR: [
        ...(accountNumber ? [{ accountNumber }] : []),
        ...(reference ? [{ reference }] : []),
      ],
    },
  });

  if (!bankAccount) {
    logger.warn("account.created for unknown account", { accountNumber, reference });
    return;
  }

  await prisma.bankAccount.update({
    where: { id: bankAccount.id },
    data: {
      accountNumber: data.accountNumber ?? bankAccount.accountNumber,
      accountName: data.accountName ?? bankAccount.accountName,
      bankCode: data.bankCode ?? bankAccount.bankCode,
      bankName: data.bankName ?? bankAccount.bankName,
    },
  });
  await prisma.user.update({
    where: { id: bankAccount.userId },
    data: { kycStatus: KYC_STATUS.VERIFIED },
  });
}

/**
 * Fires when money lands in an account:
 * - `subaccount.inflow` (SafeHaven) uses `data.accountNumber`
 * - `account.credit` uses `data.creditAccountNumber`
 * Notify the account holder in chat.
 */
async function handleInflow(data: any) {
  const accountNumber = String(data.accountNumber ?? data.creditAccountNumber ?? "").replace(/[^0-9]/g, "");
  if (!accountNumber) {
    logger.warn("inflow event missing account number", { data: JSON.stringify(data) });
    return;
  }

  const bankAccount = await prisma.bankAccount.findFirst({
    where: { accountNumber },
    include: { user: true },
  });

  if (!bankAccount?.user) {
    logger.warn("inflow event for unknown account", { accountNumber });
    return;
  }

  const amount = Number(data.amount);
  const sender = data.debitAccountName || data.debitAccountNumber || "Bank deposit";

  await whatsapp.sendTextMessage(
    bankAccount.user.phone,
    `*Deposit Received*\n\nAmount: ${Number.isFinite(amount) ? formatAmount(amount) : "—"}\nFrom: ${sender}\nAccount: ${accountNumber}`
  );
}

/** Normalise AutoRamp statuses (PENDING/PROCESSING/COMPLETED/FAILED/CANCELLED) to our lowercase values. */
function normalizeStatus(event: string, data: any): string {
  const raw = String(data.status || "").toLowerCase();
  if (["pending", "processing", "completed", "failed", "cancelled"].includes(raw)) {
    return raw;
  }
  if (event.endsWith(".completed")) return "completed";
  if (event.endsWith(".failed")) return "failed";
  return "processing";
}

async function handleOfframpEvent(event: string, data: any) {
  logger.info("Offramp event", { event, reference: data.reference, status: data.status });

  // A merchant cash-out: settle (or reverse) it and tell them.
  if (data.reference && (event === "offramp.completed" || event === "offramp.failed")) {
    const done = await applyOfframpEvent(event, data.reference).catch((error: any) => {
      logger.error("Cash-out settle failed", { reference: data.reference, error: error?.message });
      return null;
    });
    if (done) {
      const user = await prisma.user.findUnique({ where: { id: done.userId } });
      if (user?.phone) {
        await whatsapp
          .sendTextMessage(
            user.phone,
            done.outcome === "completed"
              ? `*Cash-out sent*\n\n₦${done.ngn.toLocaleString("en-US")} is on its way to your bank account.`
              : `*Cash-out failed*\n\nWe couldn't complete it, and ${formatCurrency(done.amount, done.currency)} is back in your balance.`
          )
          .catch(() => {});
      }
      return;
    }
  }

  if (data.reference) {
    const transaction = await prisma.transaction.findFirst({
      where: { reference: data.reference },
    });

    if (transaction) {
      await prisma.transaction.update({
        where: { id: transaction.id },
        data: {
          status: normalizeStatus(event, data),
          metadata: { ...((transaction.metadata as any) || {}), autorampData: data },
        },
      });
    }
  }
}

/** Generic status sync for *.updated events we don't otherwise special-case. */
async function handleTransactionUpdated(data: any) {
  const reference = data.reference;
  if (!reference) return;

  const transaction = await prisma.transaction.findFirst({ where: { reference } });
  if (!transaction) return;

  await prisma.transaction.update({
    where: { id: transaction.id },
    data: {
      status: normalizeStatus("", data),
      metadata: { ...((transaction.metadata as any) || {}), autorampData: data },
    },
  });
}

async function handleBankTransfer(event: string, data: any) {
  logger.info("Transfer event", { event, reference: data.reference, status: data.status });

  // AutoRamp's `reference` ("bnk_…") is stored at initiation time on the
  // transaction as autorampRef. Fall back to our own reference for any
  // transaction that wasn't linked.
  const ref = data.reference as string | undefined;
  if (!ref) return;

  const transaction = await prisma.transaction.findFirst({
    where: { OR: [{ autorampRef: ref }, { reference: ref }] },
  });

  if (transaction) {
      const newStatus = normalizeStatus(event, data);
      await prisma.transaction.update({
        where: { id: transaction.id },
        data: {
          status: newStatus,
          metadata: { ...((transaction.metadata as any) || {}), autorampData: data },
        },
      });

      const { whatsapp } = await import("../services/whatsapp");
      const user = await prisma.user.findUnique({ where: { id: transaction.userId } });
      if (user) {
        if (newStatus === "completed") {
          const amount = formatAmount(transaction.amount);
          const recipient = transaction.accountName || "Recipient";
          const bank = transaction.bankName || "Bank";
          const account = transaction.bankAccount || "";

          const sent = await whatsapp.sendTextMessage(
            user.phone,
            MESSAGES.FALLBACK.TRANSFER_COMPLETE(amount, recipient, bank, account, transaction.reference)
          );
          if (!sent) {
            logger.warn("transfer_complete message send failed", { reference: transaction.reference });
          }
        } else {
          const name = (user.name || "there").trim() || "there";
          const sent = await whatsapp.sendTextMessage(
            user.phone,
            `Hi ${name}, your transfer of ${formatAmount(transaction.amount)} to ${transaction.accountName || "Recipient"} failed.\n\nReason: AutoRamp transfer failed.\n\nPlease try again or reply Hi to talk to support.`
          );
          if (!sent) {
            logger.warn("transfer_failed message send failed", { reference: transaction.reference });
          }
        }
      }
    }
}

// ============================================
// Flutterwave event handlers
// ============================================

/**
 * "New balance" line for a payment-received message, read after the credit
 * has landed so the merchant is quoted a real figure. Degrades to an
 * unavailable note rather than dropping the payment confirmation.
 */
async function newBalanceLine(userId: string, currency: string): Promise<string> {
  try {
    const balances = await ledger.listBalances(userId);
    const match = balances.find((row) => row.currency === currency);
    const amount = Number(match?.balance ?? 0);
    return `*New balance: ${formatCurrency(amount, currency)}*`;
  } catch (error: any) {
    logger.warn("Could not read the balance for a payment-received message", {
      userId,
      currency,
      error: error?.message,
    });
    return `*New balance:* unavailable right now`;
  }
}

async function handleFlutterwaveChargeCompleted(data: any) {
  // v3 calls the field tx_ref; v4 calls it reference. Both are our
  // invoice/transaction reference.
  const txRef = (data.tx_ref ?? data.reference) as string | undefined;
  const status = data.status as string | undefined;

  if (!txRef) {
    logger.warn("Flutterwave charge.completed missing reference", { data: JSON.stringify(data) });
    return;
  }

  const transaction = await prisma.transaction.findFirst({
    where: { reference: txRef },
    include: { user: true },
  });

  if (!transaction) {
    logger.warn("Flutterwave charge.completed for unknown transaction", { txRef });
    return;
  }

  if (transaction.status === "completed" || transaction.status === "failed") {
    logger.info("Flutterwave charge.completed already handled", { txRef, status: transaction.status });
    return;
  }

  // v3 answers "successful", v4 answers "succeeded".
  const normalised = status?.toLowerCase();
  const isSuccessful = normalised === "successful" || normalised === "succeeded";

  await prisma.transaction.update({
    where: { id: transaction.id },
    data: {
      status: isSuccessful ? "completed" : "failed",
      metadata: { ...((transaction.metadata as any) || {}), flutterwaveData: data },
    },
  });

  if (isSuccessful) {
    const invoice = await getInvoiceByReference(txRef);

    if (invoice) {
      // Invoice path: settle flips the invoice to paid, credits the merchant
      // (idempotency key shared with the generic path below, so a race
      // cannot double-credit) and sends the merchant their receipt.
      await settleInvoicePayment(txRef, { flutterwave: data });
    } else {
      await ledger.credit({
        userId: transaction.userId,
        amount: transaction.amount,
        currency: transaction.currency,
        reference: txRef,
        description: `Flutterwave payment ${txRef}`,
        metadata: { flutterwave: data },
        idempotencyKey: `fw-charge-credit:${txRef}`,
      });

      await whatsapp.sendTextMessage(
        transaction.user.phone,
        `*Payment Received*\n\nAmount: ${formatAmount(transaction.amount)}\nReference: ${txRef}\n\n${await newBalanceLine(transaction.userId, transaction.currency)}`
      );
    }
  } else {
    await failInvoicePayment(txRef, status);
  }
}

async function handleFlutterwaveChargeFailed(data: any) {
  const txRef = (data.tx_ref ?? data.reference) as string | undefined;
  if (!txRef) return;

  const transaction = await prisma.transaction.findFirst({ where: { reference: txRef } });
  if (!transaction) return;

  await prisma.transaction.update({
    where: { id: transaction.id },
    data: { status: "failed", metadata: { ...((transaction.metadata as any) || {}), flutterwaveData: data } },
  });

  await failInvoicePayment(txRef, data.status || "failed");
}

async function handleFlutterwaveTransferCompleted(data: any) {
  const reference = data.reference as string | undefined;
  if (!reference) return;

  const transaction = await prisma.transaction.findFirst({
    where: { reference },
    include: { user: true },
  });

  if (!transaction) return;

  await prisma.transaction.update({
    where: { id: transaction.id },
    data: { status: "completed", metadata: { ...((transaction.metadata as any) || {}), flutterwaveData: data } },
  });

  await whatsapp.sendTextMessage(
    transaction.user.phone,
    `*Payout Completed*\n\nAmount: ${formatAmount(transaction.amount)}\nReference: ${reference}`
  );
}

async function handleFlutterwaveTransferFailed(data: any) {
  const reference = data.reference as string | undefined;
  if (!reference) return;

  const transaction = await prisma.transaction.findFirst({ where: { reference } });
  if (!transaction) return;

  await prisma.transaction.update({
    where: { id: transaction.id },
    data: { status: "failed", metadata: { ...((transaction.metadata as any) || {}), flutterwaveData: data } },
  });

  // Refund the ledger debit if we had already debited on initiation.
  // The ledger debit idempotency key should match the initiation key.
  // This is a safety net; ideally you only debit after confirming transfer success.
}

export default router;

// Voice notes: at most this many per person per day, so one chatty person cannot run up the transcription bill.
const voiceLimiter = createDailyLimiter(config.voice?.dailyLimit ?? 30, { name: "voice" });

/**
 * The words in a voice note, or null when the message has been fully dealt with here (no key, too many today, could
 * not be understood, or it was only a "yes", which has to be typed).
 */
async function transcribeVoiceNote(phone: string, mediaId: string): Promise<string | null> {
  if (!config.voice?.enabled) {
    await whatsapp.sendTextMessage(phone, "I can't listen to voice notes yet. Please type it, and I'll help.");
    return null;
  }
  if (!(await voiceLimiter.allow(phone))) {
    await whatsapp.sendTextMessage(phone, "That's a lot of voice notes for today. Please type it, or try again tomorrow.");
    return null;
  }
  try {
    const media = await whatsapp.downloadMedia(mediaId);
    const heard = await transcribe(media.buffer, media.mimeType);
    if (!heard) {
      await whatsapp.sendTextMessage(phone, "I couldn't make that out. Could you say it again, or type it?");
      return null;
    }
    if (isConfirmation(heard) || isCancellation(heard)) {
      await whatsapp.sendTextMessage(phone, `I heard "${heard}". For your safety, please *type* YES or NO to confirm or cancel.`);
      return null;
    }
    // Say what was heard, so a misheard word is seen before anything happens. Nothing is charged without a typed YES.
    await whatsapp.sendTextMessage(phone, `🎙 I heard: “${heard}”`);
    return heard;
  } catch (error: any) {
    logger.warn("Voice note failed", { error: error?.message });
    await whatsapp.sendTextMessage(phone, "I couldn't open that voice note. Please type it instead.");
    return null;
  }
}
