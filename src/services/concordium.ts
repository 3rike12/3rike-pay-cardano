import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { prisma } from "@/db/prisma";
import { config } from "@/config";
import { createLogger } from "@/utils/logger";

const logger = createLogger("concordium");

// ============================================
// Concordium
//
// 1. Verified human. The person opens a link from the bot, proves in the Concordium ID app
//    that they are an adult (a zero-knowledge proof: no document and no date of birth leaves
//    their phone), and we keep that it passed. The proof is checked by a Concordium verifier
//    service, which also anchors an audit record on chain.
// 2. Verified agent. The research assistant is registered in the Concordium Agent Registry.
//    Its badge is shown under its answers only while the registry confirms it.
// ============================================

const c = () => (config as any).concordium as {
  verifierUrl: string;
  network: "testnet" | "mainnet";
  walletConnectProjectId: string;
  requiredAge: number;
  linkSecret: string;
  requireForStocks: boolean;
  badge: string;
  registryApi: string;
  agentUri: string;
};

export const humanCheckEnabled = () => !!c().verifierUrl && !!c().walletConnectProjectId && !!linkSecret();

const linkSecret = () => c().linkSecret || (config as any).whatsapp?.accessToken || "";

async function verifierHealth(): Promise<string> {
  try {
    const res = await fetch(`${c().verifierUrl}/health`, { signal: AbortSignal.timeout(5_000) });
    // Any answer below 500 means the service is up and talking, even a 404: the verifier (0.1.0) has no /health page on its API port.
    return res.status < 500 ? "healthy" : `HTTP ${res.status}`;
  } catch (e: any) {
    return `unreachable (${e?.name === "TimeoutError" ? "timed out" : e?.cause?.code || e?.message})`;
  }
}

/** One clear line at boot: is the adult check on, is the verifier reachable, is the badge set. Never throws. */
export async function logConcordiumStatus(retryWaitsMs: number[] = [15_000, 45_000, 120_000]): Promise<void> {
  const { verifierUrl, network, requireForStocks, badge } = c();
  if (!humanCheckEnabled()) {
    logger.info("Concordium adult check: off", {
      reason: !verifierUrl ? "no verifier (set CONCORDIUM_KEY_FILE)" : !c().walletConnectProjectId ? "no WALLETCONNECT_PROJECT_ID" : "no link secret",
      requireForStocks,
    });
  } else {
    // The bot often starts before the verifier does, so a first miss is not yet a problem: look again a few times.
    let health = await verifierHealth();
    for (const waitMs of retryWaitsMs) {
      if (health === "healthy") break;
      logger.info("Concordium verifier not ready yet, checking again", { health, inMs: waitMs });
      await new Promise((r) => setTimeout(r, waitMs));
      health = await verifierHealth();
    }
    const line = { verifierUrl, network, health, requireForStocks };
    if (health === "healthy") logger.info("Concordium adult check: on", line);
    else logger.error("Concordium adult check: ON but the verifier is not healthy. Buying will be blocked for everyone until it is.", line);
  }
  if (badge) {
    const b = await checkAgentBadge().catch(() => ({ valid: false, badge }));
    logger[b.valid ? "info" : "warn"](`Concordium agent badge: ${b.valid ? "valid" : "NOT confirmed by the registry"}`, { badge });
  }
}

// ---------- signed link ----------
// The link carries the user id (never the phone) and an expiry, signed so it cannot be forged.

const LINK_TTL_MS = 30 * 60 * 1000;
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const sign = (body: string) => createHmac("sha256", linkSecret()).update(body).digest("base64url");

export function signLink(userId: string, now = Date.now()): string {
  const body = b64(JSON.stringify({ u: userId, e: now + LINK_TTL_MS }));
  return `${body}.${sign(body)}`;
}

export function readLink(token: string, now = Date.now()): string | null {
  const [body, mac] = String(token || "").split(".");
  if (!body || !mac || !linkSecret()) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const { u, e } = JSON.parse(Buffer.from(body, "base64url").toString());
    return typeof u === "string" && typeof e === "number" && e > now ? u : null;
  } catch {
    return null;
  }
}

export function verifyLinkFor(userId: string, origin: string): string {
  logger.info("Concordium verify link issued", { userId });
  return `${origin.replace(/\/$/, "")}/verify/${signLink(userId)}`;
}

// ---------- what we ask the person's wallet to prove ----------

/** YYYYMMDD of the latest birth date that is still `age` or older today. */
export function dobUpperBound(age: number, today = new Date()): string {
  const d = new Date(Date.UTC(today.getUTCFullYear() - age, today.getUTCMonth(), today.getUTCDate()));
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

export function requestedClaims(age: number, network: "testnet" | "mainnet", today = new Date()) {
  return [
    {
      type: "identity",
      source: ["identityCredential"],
      issuers: [0, 1, 2, 3].map((i) => `did:ccd:${network}:idp:${i}`),
      statements: [{ type: "AttributeInRange", attributeTag: "dob", lower: "19000101", upper: dobUpperBound(age, today) }],
    },
  ];
}

async function verifierPost(path: string, body: unknown, timeoutMs = 20_000): Promise<any> {
  const res = await fetch(`${c().verifierUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    logger.warn("Verifier returned an error", { path, status: res.status, body: text.slice(0, 300) });
    throw new Error(`Verifier answered ${res.status}${json?.message ? `: ${json.message}` : ""}`);
  }
  return json;
}

/** Ask the verifier for a presentation request for this person's wallet session, and remember it. */
/**
 * The app only accepts a request whose on-chain record is final, and the verifier answers as soon as the record is
 * submitted. Wait (up to maxMs) until the chain says finalized before handing the request to the phone. Never throws:
 * on a timeout or an unreachable lookup it carries on, as before.
 */
export async function waitForAnchor(ref: string, network: "testnet" | "mainnet", maxMs = 60_000, pollMs = 2_000): Promise<boolean> {
  const started = Date.now();
  const base = `https://wallet-proxy.${network}.concordium.com/v0/submissionStatus/`;
  let last = "unknown";
  while (Date.now() - started < maxMs) {
    try {
      const res = await fetch(base + encodeURIComponent(ref), { signal: AbortSignal.timeout(5_000) });
      const body: any = await res.json().catch(() => ({}));
      last = body?.status ?? `HTTP ${res.status}`;
      if (last === "finalized") {
        logger.info("Concordium request record finalized", { waitedMs: Date.now() - started });
        return true;
      }
    } catch (e: any) {
      last = e?.name || "error";
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  logger.warn("Concordium request record not final in time, sending anyway", { waitedMs: Date.now() - started, last });
  return false;
}

export async function createProofRequest(userId: string, connectionId: string) {
  const { network, requiredAge } = c();
  const out = await verifierPost("/verifiable-presentations/create-verification-request", {
    connectionId,
    resourceId: "3rike-stocks",
    contextString: "3riKE Pay: confirm you are an adult",
    public_info: { merchant: (config as any).app?.name || "3rike Pay" },
    requestedClaims: requestedClaims(requiredAge, network),
  });
  // The verifier (0.1.0) answers with the verification request itself (type, context, subjectClaims, transactionRef);
  // Concordium's tutorial describes {id, request}. Accept both. When it gives no id, the audit record id is ours.
  const request = out?.request ?? (out?.transactionRef || out?.subjectClaims ? out : null);
  const id = out?.id ?? out?.auditRecordId ?? (request ? randomUUID() : null);
  if (!id || !request) {
    logger.warn("Verifier gave no usable request", { keys: Object.keys(out || {}) });
    throw new Error("The verifier did not return a request");
  }
  if ((request as any)?.transactionRef) await waitForAnchor(String((request as any).transactionRef), network);
  await prisma.concordiumProof.create({
    data: { userId, network, requiredAge, auditRecordId: String(id), request, status: "pending" },
  });
  logger.info("Concordium proof requested", { userId, auditRecordId: String(id), network });
  return { id: String(id), request };
}

const VERIFY_ATTEMPTS = 3;
let VERIFY_RETRY_MS = 2_000;
export const setVerifyRetryDelay = (ms: number) => { VERIFY_RETRY_MS = ms; };

/** Check the wallet's proof against the request WE stored. Marks the person verified when it passes. */
/** Tell the person on WhatsApp that they passed (the web page only says so on the page). Best effort: never throws. */
export async function notifyVerified(userId: string): Promise<boolean> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true } });
    if (!user?.phone) return false;
    const { whatsapp } = await import("@/services/whatsapp");
    const sent = await whatsapp.sendTextMessage(
      user.phone,
      c().requireForStocks
        ? "✅ You're verified as an adult. Thank you! You can now buy stocks: just tell me what you'd like to buy."
        : "✅ You're verified as an adult. Thank you!",
    );
    logger.info("Sent the verified message", { userId, sent });
    return !!sent;
  } catch (e: any) {
    logger.warn("Could not send the verified message", { userId, error: e?.message });
    return false;
  }
}

/** `first` is true only the first time this person passes, so the confirmation is sent once. */
export async function checkProof(userId: string, auditRecordId: string, presentation: unknown): Promise<{ ok: boolean; first?: boolean }> {
  const row = await prisma.concordiumProof.findUnique({ where: { auditRecordId } });
  if (!row || row.userId !== userId) {
    logger.warn("Concordium proof rejected: unknown request or not this person's", { userId, auditRecordId, known: !!row });
    return { ok: false };
  }
  if (row.status === "verified") return { ok: true, first: false };
  // Some wallets wrap the presentation.
  logger.info("Concordium proof received, checking", { userId, auditRecordId });
  const vp = (presentation as any)?.verifiablePresentationJson ?? presentation;
  let out: any;
  // Checking a proof can wait for the chain, so it gets longer than the other calls. The verifier asks a Concordium
  // node and that call sometimes times out (an HTTP 500); the phone's answer is still good, so ask again a few times.
  for (let attempt = 1; ; attempt++) {
    try {
      out = await verifierPost("/verifiable-presentations/verify", { auditRecordId, presentation: vp, verificationRequest: row.request }, 60_000);
      break;
    } catch (e: any) {
      const retryable = /answered 5\d\d|timeout|timed out|unreachable|fetch failed/i.test(String(e?.message));
      if (retryable && attempt < VERIFY_ATTEMPTS) {
        logger.warn("Concordium verify failed, trying again", { attempt, error: e?.message });
        await new Promise((r) => setTimeout(r, VERIFY_RETRY_MS));
        continue;
      }
      logger.warn("Concordium verify failed", { attempt, error: e?.message });
      return { ok: false };
    }
  }
  const result = out?.result;
  const passed = result === "verified" || result?.type === "verified" || result?.status === "verified";
  if (!passed) {
    logger.warn("Concordium proof did not pass", { userId, auditRecordId, result: JSON.stringify(result ?? null).slice(0, 200) });
    await prisma.concordiumProof.update({ where: { auditRecordId }, data: { status: "failed" } });
    return { ok: false };
  }
  await prisma.concordiumProof.update({
    where: { auditRecordId },
    data: { status: "verified", verifiedAt: new Date(), anchorTx: out?.verificationAuditRecord?.anchorTransactionHash ?? null },
  });
  logger.info("Concordium proof verified", { userId, auditRecordId, anchorTx: out?.verificationAuditRecord?.anchorTransactionHash ?? null });
  return { ok: true, first: true };
}

export async function isVerifiedHuman(userId: string): Promise<boolean> {
  const row = await prisma.concordiumProof.findFirst({ where: { userId, status: "verified" }, select: { id: true } });
  return !!row;
}

/** Stocks need a proof only when CONCORDIUM_REQUIRE_FOR_STOCKS is on and the check is set up. */
export async function stocksAllowed(userId: string): Promise<boolean> {
  if (!c().requireForStocks || !humanCheckEnabled()) return true;
  const ok = await isVerifiedHuman(userId);
  if (!ok) logger.info("Buy blocked: adult proof needed", { userId });
  return ok;
}

// ---------- verified agent ----------

export type BadgeState = { valid: boolean; badge: string };

const BADGE_TTL_MS = 60 * 60 * 1000;
const BADGE_RETRY_MS = 2 * 60 * 1000; // a badge that is not valid yet (for example the card hash is not pinned) is rechecked soon
let badgeCache: { at: number; state: BadgeState } | null = null;

/** Ask the registry if the configured badge is valid. Cached: the registry is rate limited. */
export async function checkAgentBadge(now = Date.now()): Promise<BadgeState> {
  const { badge, registryApi } = c();
  if (!badge) return { valid: false, badge: "" };
  if (badgeCache && now - badgeCache.at < (badgeCache.state.valid ? BADGE_TTL_MS : BADGE_RETRY_MS)) return badgeCache.state;
  let valid = false;
  try {
    const res = await fetch(`${registryApi}/v1/check-badge/${encodeURIComponent(badge)}`, { signal: AbortSignal.timeout(8_000) });
    if (res.ok) {
      const j: any = await res.json();
      valid = j?.badge_valid === true && (j?.issues?.length ?? 0) === 0;
    }
  } catch (e: any) {
    logger.warn("Agent badge check failed", { error: e?.message });
  }
  badgeCache = { at: now, state: { valid, badge } };
  return badgeCache.state;
}

export function resetBadgeCache() {
  badgeCache = null;
}

/** The line under an answer. Empty unless the registry confirmed the badge, so it never claims what it cannot prove. */
export async function badgeLine(): Promise<string> {
  const s = await checkAgentBadge();
  return s.valid ? `_Verified agent · Concordium badge ${s.badge}_` : "";
}

// ---------- agent card ----------
// The registry stores the SHA-256 of this file, so it is served byte for byte as built here.

/** What the registry says the card must carry for this badge (its `extension` and `registrations_entry`). */
export type BadgeBlock = { extension?: unknown; registrations_entry?: unknown };
let blockCache: { at: number; block: BadgeBlock | null } | null = null;

/** Fetched from the registry (not hand-written, so the card matches what it checks) and kept for an hour. */
export async function getBadgeBlock(now = Date.now()): Promise<BadgeBlock | null> {
  const { badge, registryApi } = c();
  if (!badge) return null;
  if (blockCache && now - blockCache.at < (blockCache.block ? BADGE_TTL_MS : 60_000)) return blockCache.block;
  try {
    const res = await fetch(`${registryApi}/v1/get-badge-JSON/${encodeURIComponent(badge)}`, { signal: AbortSignal.timeout(8_000) });
    if (res.ok) {
      const j: any = await res.json();
      if (j?.extension) {
        blockCache = { at: now, block: { extension: j.extension, registrations_entry: j.registrations_entry } };
        return blockCache.block;
      }
    }
  } catch (e: any) {
    logger.warn("Could not get the badge block from the registry", { error: e?.message });
  }
  // Keep serving the last good block if there is one, so the card (and its hash) does not change on a blip.
  blockCache = { at: now, block: blockCache?.block ?? null };
  return blockCache.block;
}

export function resetBadgeBlock() {
  blockCache = null;
}

export function buildAgentCard(origin: string, block: BadgeBlock | null = null) {
  const { agentUri } = c();
  const name = (config as any).app?.name || "3rike Pay";
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: `${name} stock assistant`,
    description:
      "Answers questions about stocks on WhatsApp using live prices, analyst ratings and news. It is read-only: it never trades for anyone, only explains, and every number it states is checked against its data before sending.",
    version: "1.0.0",
    image: `${origin}/mark.png`,
    provider: { organization: name, url: origin },
    services: [{ name: "WhatsApp", endpoint: origin, version: "1" }],
    x402Support: false,
    active: true,
    registrations: block?.registrations_entry ? [block.registrations_entry] : [],
    supportedInterfaces: [],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: block?.extension ? [block.extension] : [],
    },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      { id: "stock-research", name: "Stock research", description: "Price, analyst view, news and social buzz for a stock.", tags: ["stocks", "research"] },
      { id: "portfolio", name: "Portfolio overview", description: "Explains the holdings of the person asking.", tags: ["portfolio"] },
    ],
    documentationUrl: agentUri || origin,
  };
}
