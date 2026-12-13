import { Router, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { config } from "@/config";
import { createLogger } from "@/utils/logger";
import { buildAgentCard, checkProof, createProofRequest, getBadgeBlock, humanCheckEnabled, isVerifiedHuman, notifyVerified, readLink } from "@/services/concordium";

const logger = createLogger("concordium-api");

// The page behind the link the bot sends ("verify me"). It never sees a phone number: the link
// holds a signed user id. The server builds the request itself, so the browser cannot ask for less
// than an adult proof, and the proof is checked against the request we stored.
//
//   GET  /api/concordium/session/:token            what the page needs (network, WalletConnect project)
//   POST /api/concordium/session/:token/request    {connectionId} -> {id, request}
//   POST /api/concordium/session/:token/verify     {id, presentation} -> {verified}
//   GET  /agent-card.json                          the assistant's registry card (see below)
// ============================================

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: "Too many requests. Please slow down." },
  standardHeaders: true,
  legacyHeaders: false,
});

export const concordiumApiRouter = Router();

function who(req: Request, res: Response): string | null {
  if (!humanCheckEnabled()) {
    logger.warn("Verify page used while the Concordium check is off");
    res.status(404).json({ error: "Not available" });
    return null;
  }
  const userId = readLink(String(req.params.token));
  if (!userId) {
    logger.info("Verify link expired or invalid");
    res.status(410).json({ error: "This link has expired. Send “verify” to the bot for a new one." });
    return null;
  }
  return userId;
}

concordiumApiRouter.get("/session/:token", limiter, async (req: Request, res: Response) => {
  const userId = who(req, res);
  if (!userId) return;
  const c = (config as any).concordium;
  res.json({
    network: c.network,
    walletConnectProjectId: c.walletConnectProjectId,
    requiredAge: c.requiredAge,
    verified: await isVerifiedHuman(userId),
  });
});

concordiumApiRouter.post("/session/:token/request", limiter, async (req: Request, res: Response) => {
  const userId = who(req, res);
  if (!userId) return;
  const connectionId = String(req.body?.connectionId || "");
  if (!connectionId || connectionId.length > 200) return void res.status(400).json({ error: "connectionId is required" });
  try {
    res.json(await createProofRequest(userId, connectionId));
  } catch (e: any) {
    logger.warn("Could not create the proof request", { error: e?.message });
    res.status(502).json({ error: "The verification service is not reachable. Try again in a moment." });
  }
});

concordiumApiRouter.post("/session/:token/verify", limiter, async (req: Request, res: Response) => {
  const userId = who(req, res);
  if (!userId) return;
  const id = String(req.body?.id || "");
  if (!id || !req.body?.presentation) return void res.status(400).json({ error: "id and presentation are required" });
  const { ok, first } = await checkProof(userId, id, req.body.presentation);
  res.status(ok ? 200 : 422).json({ verified: ok });
  if (ok && first) void notifyVerified(userId); // after answering the page; the WhatsApp message is best effort
});

/**
 * The agent card. The registry stores the SHA-256 of this file, so it is sent exactly as built.
 * Hash it with: curl -s <origin>/agent-card.json | sha256sum
 */
export async function agentCardHandler(req: Request, res: Response) {
  const origin = config.app.baseUrl || `${req.protocol}://${req.get("host")}`;
  const block = await getBadgeBlock();
  res.type("application/json").set("Cache-Control", "public, max-age=300").send(JSON.stringify(buildAgentCard(origin, block), null, 2));
}
