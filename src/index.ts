import { payApiRouter } from "@/api/pay";
import { concordiumApiRouter, agentCardHandler } from "@/api/concordium";
import { startCryptoSweeper } from "@/services/cryptoSweep";
import { startCryptoQueue, stopCryptoQueue } from "@/services/cryptoQueue";
import { relay } from "@/services/relay";
import { setTreasurySigner } from "@/services/withdrawal";
import { createPrivySigner } from "@/services/privySigner";
import { startStockScheduler } from "@/services/stockScheduler";
import { setBills } from "@/services/bills";
import { createSimBillsVenue } from "@/services/venues/simBills";
import { registerConfiguredVenue } from "@/services/stockVenueSetup";
import { verifyConfiguredModel } from "@/services/llm";
import { logConcordiumStatus } from "@/services/concordium";
import { sendStockAlert, startAgentMemoryMaintenance } from "@/bot";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { skipFromAccessLog } from "@/utils/requestLog";
import { isAllowedOrigin, parseOrigins } from "@/utils/cors";
import { config } from "@/config";
import { createLogger } from "@/utils/logger";
import { renderMetrics } from "@/utils/metrics";

const logger = createLogger("server");
import webhooksRouter from "@/api/webhooks";
import notifyRouter from "@/api/notify";
import flowRouter from "@/api/flow";
import transferFlowRouter from "@/api/transferFlow";
import revalidationFlowRouter from "@/api/revalidationFlow";
import businessFlowRouter from "@/api/businessFlow";
import { generalLimiter, transferPinLimiter } from "@/api/middleware/rateLimit";

const app = express();

// Requests reach us through a proxy (ngrok in dev, whatever terminates TLS in
// prod), which sets X-Forwarded-For. Without this express-rate-limit refuses to
// key off that header and throws ERR_ERL_UNEXPECTED_X_FORWARDED_FOR on every
// request - including Meta's webhook deliveries. One hop is all we trust, so a
// client can't spoof its way around the limiter by forging the header.
app.set("trust proxy", 1);

// ============================================
// Middleware
// ============================================
app.use(helmet({
  contentSecurityPolicy: false,
}));
// Browsers may call the API only from our own pages (config.yaml CORS_ORIGINS, default *.3rike.com). Webhooks and other
// server calls send no Origin and are unaffected.
const corsOrigins = parseOrigins(config.app.corsOrigins);
app.use(cors({
  origin: (origin, done) => done(null, isAllowedOrigin(origin, corsOrigins)),
  methods: ["GET", "HEAD", "POST", "OPTIONS"],
  allowedHeaders: ["content-type", "if-none-match"],
  exposedHeaders: ["etag", "ratelimit-limit", "ratelimit-remaining", "ratelimit-reset"],
  maxAge: 86400,
}));
app.use(morgan("combined", { skip: skipFromAccessLog })); // the container health check would otherwise add a line every few seconds
app.use(generalLimiter);

// Raw body for webhook signature verification.
// MUST be registered before express.json() - the first body parser to run wins,
// and the HMAC is computed over the exact bytes the sender sent.
app.use("/webhook/autoramp", express.raw({ type: "application/json" }));
// Flutterwave v4 signs the raw payload (HMAC-SHA256); v3 sends a plain
// secret-hash header. Raw covers both.
app.use("/webhook/flutterwave", express.raw({ type: "application/json" }));
// Toden signs the exact bytes too (HMAC-SHA256, X-Myaza-Signature-V2).
app.use("/webhook/toden", express.raw({ type: "application/json" }));
// Paycrest signs the exact bytes too (HMAC-SHA256, X-Paycrest-Signature).
app.use("/webhook/paycrest", express.raw({ type: "application/json" }));

// Parse JSON
app.use(express.json({ limit: "10mb" }));

// ============================================
// Health check
// ============================================
app.get("/health", (_req: express.Request, res: express.Response) => {
  res.json({
    status: "ok",
    service: config.app.name,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// ============================================
// Metrics: counts and timings for a scraper. Off unless METRICS_TOKEN is set; then it needs that token.
// ============================================
app.get("/metrics", (req: express.Request, res: express.Response) => {
  const token = (config as any).metricsToken as string;
  if (!token) return res.status(404).json({ error: "Not found" });
  if (req.headers.authorization !== `Bearer ${token}`) return res.status(401).json({ error: "Unauthorized" });
  res.type("text/plain; version=0.0.4").send(renderMetrics());
});

// ============================================
// API Routes
// ============================================
app.use("/api/pay", payApiRouter);
app.use("/api/concordium", concordiumApiRouter);
app.get("/agent-card.json", agentCardHandler);
app.use("/webhook", webhooksRouter);
app.use("/webhook/notify", notifyRouter);
app.use("/webhook/flow/kyc", flowRouter);
app.use("/webhook/flow/transfer", transferPinLimiter, transferFlowRouter);
app.use("/webhook/flow/revalidation", revalidationFlowRouter);
app.use("/webhook/flow/business", businessFlowRouter);

// ============================================
// API-only fallback. The website and /pay pages are hosted by Vercel.
// ============================================
app.use((req: express.Request, res: express.Response) => {
  res.status(404).json({ error: "Not found" });
});

// ============================================
// Error handler
// ============================================
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error("Unhandled error", { error: err.message, stack: err.stack });
  res.status(500).json({ error: "Internal server error" });
});

// ============================================
// Start server
// ============================================
async function main() {
  logger.info(`Starting ${config.app.name}...`);

  // Treasury payouts: Privy server wallet when configured, otherwise manual
  // (`npm run cashout:pending`).
  if (config.privy.enabled) {
    setTreasurySigner(createPrivySigner());
    logger.info("Treasury signer: Privy server wallet");
  } else {
    logger.info("Treasury signer: none (payouts are parked for manual funding)");
  }

  app.listen(config.port, () => {
    logger.info(`${config.app.name} running on port ${config.port}`);
    logger.info(`KYC page: http://localhost:${config.port}/kyc`);
    logger.info(`WhatsApp webhook: ${config.webhook.path}`);
    logger.info(`AutoRamp webhook: /webhook/autoramp`);
    logger.info(`Notify webhook: /webhook/notify`);
    logger.info(`Health check: /health`);

    // Relay has no webhooks, so payments are found by polling. This durable
    // background check covers payments whose customer closed the page and
    // survives restarts (the per-payment timers do not).
    if (relay.isRelayEnabled()) {
      // Durable BullMQ queue when Redis is configured; otherwise the in-process sweeper.
      startCryptoQueue()
        .then((started) => {
          if (!started) startCryptoSweeper();
        })
        .catch((error: any) => {
          logger.error("Crypto queue failed to start, using the in-process sweeper", { error: error?.message });
          startCryptoSweeper();
        });
    }
  });

  // Stocks need a trading venue; without a complete configuration they stay off.
  registerConfiguredVenue();
  if (config.bills.venue === "sim") {
    setBills({ venue: createSimBillsVenue({ ratePercent: config.bills.ratePercent, epochMs: Date.UTC(2026, 0, 1) }), token: { address: "0x0000000000000000000000000000000000000000", decimals: 6 } });
  }
  void logConcordiumStatus(); // one line at boot: adult check on/off, verifier health, badge
  void verifyConfiguredModel(); // logs a clear line at boot if the research model is not available to the key

  // Resolving any stock order left unfinished. Does nothing until a venue is configured.
  const stopStockScheduler = startStockScheduler({ notifyUser: sendStockAlert });
  const stopAgentMaintenance = startAgentMemoryMaintenance(); // deletes idle agent conversations hourly (LangGraph engine only)

  const shutdown = () => {
    stopStockScheduler();
    stopAgentMaintenance();
    stopCryptoQueue().finally(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((err) => {
  logger.error("Failed to start server", { error: err.message });
  process.exit(1);
});
