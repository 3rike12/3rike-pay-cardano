import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import express from "express";

const { cfg, rows } = vi.hoisted(() => ({ rows: new Map<string, any>(), cfg: {
  logLevel: "debug",
  redis: {},
  whatsapp: { accessToken: "wa-token" },
  app: { name: "3rike Pay", baseUrl: "https://api.example.com" },
  concordium: {
    verifierUrl: "https://verifier.test",
    network: "testnet",
    walletConnectProjectId: "wc-id",
    requiredAge: 18,
    linkSecret: "s3cret",
    requireForStocks: false,
    badge: "Mf22soLh1NuZYFgBK8iSs",
    registryApi: "https://registry.test",
    agentUri: "",
  },
} as any }));
vi.mock("@/config", () => ({ config: cfg }));
const sendText = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/services/whatsapp", () => ({ whatsapp: { sendTextMessage: sendText } }));
vi.mock("@/db/prisma", () => ({
  prisma: {
    user: { findUnique: async ({ where }: any) => (where.id === "user-1" ? { phone: "2348000000000" } : null) },
    concordiumProof: {
      create: async ({ data }: any) => void rows.set(data.auditRecordId, { ...data }),
      findUnique: async ({ where }: any) => rows.get(where.auditRecordId) ?? null,
      findFirst: async ({ where }: any) => [...rows.values()].find((r) => r.userId === where.userId && r.status === where.status) ?? null,
      update: async ({ where, data }: any) => void Object.assign(rows.get(where.auditRecordId), data),
    },
  },
}));

import * as c from "@/services/concordium";
import { concordiumApiRouter, agentCardHandler } from "@/api/concordium";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  rows.clear();
  c.resetBadgeCache();
  cfg.concordium.requireForStocks = false;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("signed links", () => {
  it("round-trips a user id and rejects tampering and expiry", () => {
    const t = c.signLink("user-1", 1000);
    expect(c.readLink(t, 2000)).toBe("user-1");
    expect(c.readLink(t.replace(/.$/, (x) => (x === "a" ? "b" : "a")), 2000)).toBeNull();
    expect(c.readLink(t, 1000 + 31 * 60 * 1000)).toBeNull();
    expect(c.readLink("nonsense")).toBeNull();
  });
  it("puts no phone number in the link", () => {
    expect(c.verifyLinkFor("user-1", "https://x.test/")).toMatch(/^https:\/\/x\.test\/verify\/[\w-]+\.[\w-]+$/);
  });
});

describe("what the wallet is asked to prove", () => {
  it("asks for a birth date on or before today minus the age", () => {
    expect(c.dobUpperBound(18, new Date("2026-12-08T10:00:00Z"))).toBe("20081208");
    const [claim] = c.requestedClaims(18, "testnet", new Date("2026-12-08T10:00:00Z"));
    expect(claim.statements[0]).toMatchObject({ type: "AttributeInRange", attributeTag: "dob", upper: "20081208" });
    expect(claim.issuers).toContain("did:ccd:testnet:idp:0");
  });
});

describe("proof request and check", () => {
  it("stores OUR request and checks the proof against it, not against what the browser sends", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "audit-1", request: { challenge: "abc" } }));
    await c.createProofRequest("user-1", "topic-1");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).requestedClaims[0].statements[0].attributeTag).toBe("dob");

    fetchMock.mockResolvedValueOnce(json({ result: "verified", verificationAuditRecord: { anchorTransactionHash: "tx1" } }));
    expect(await c.checkProof("user-1", "audit-1", { verifiablePresentationJson: { p: 1 } })).toMatchObject({ ok: true });
    const sent = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(sent.verificationRequest).toEqual({ challenge: "abc" });
    expect(sent.presentation).toEqual({ p: 1 });
    expect(await c.isVerifiedHuman("user-1")).toBe(true);
    expect(rows.get("audit-1").anchorTx).toBe("tx1");
  });

  it("accepts a verifier that returns the request itself, and makes its own audit id", async () => {
    const vr = { type: "ConcordiumVerificationRequestV1", context: { nonce: "n" }, subjectClaims: [], transactionRef: "abc" };
    fetchMock.mockResolvedValueOnce(json(vr));
    fetchMock.mockResolvedValueOnce(json({ status: "finalized" })); // the chain lookup
    const out = await c.createProofRequest("user-1", "topic-1");
    expect(out.request).toEqual(vr);
    expect(out.id).toMatch(/^[0-9a-f-]{36}$/);
    fetchMock.mockResolvedValueOnce(json({ result: "verified" }));
    expect(await c.checkProof("user-1", out.id, {})).toMatchObject({ ok: true });
    const sent = JSON.parse(fetchMock.mock.calls.at(-1)![1].body);
    expect(sent).toMatchObject({ auditRecordId: out.id, verificationRequest: vr });
  });

  it("waits for the request's on-chain record to be final, and gives up quietly", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "committed" }));
    fetchMock.mockResolvedValueOnce(json({ status: "finalized" }));
    expect(await c.waitForAnchor("abc", "testnet", 1000, 1)).toBe(true);
    expect(fetchMock.mock.calls.at(-1)![0]).toContain("wallet-proxy.testnet.concordium.com/v0/submissionStatus/abc");
    fetchMock.mockResolvedValue(json({ status: "received" }));
    expect(await c.waitForAnchor("abc", "testnet", 20, 5)).toBe(false);
    fetchMock.mockReset();
  });

  it("asks the verifier again when its node call times out, and then passes", async () => {
    c.setVerifyRetryDelay(1);
    fetchMock.mockResolvedValueOnce(json({ id: "audit-4", request: {} }));
    await c.createProofRequest("user-1", "t");
    fetchMock.mockResolvedValueOnce(json({ message: "get block slot time: Timeout expired" }, 500));
    fetchMock.mockResolvedValueOnce(json({ result: "verified" }));
    expect(await c.checkProof("user-1", "audit-4", {})).toMatchObject({ ok: true });
    expect(fetchMock.mock.calls.filter((x) => String(x[0]).endsWith("/verify")).length).toBe(2);
    // and stops after three tries
    fetchMock.mockResolvedValueOnce(json({ id: "audit-5", request: {} }));
    await c.createProofRequest("user-1", "t");
    fetchMock.mockImplementation(async () => json({ message: "down" }, 500));
    expect(await c.checkProof("user-1", "audit-5", {})).toEqual({ ok: false });
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    fetchMock.mockReset();
  });

  it("tells the person on WhatsApp the first time they pass, and only then", async () => {
    sendText.mockClear();
    fetchMock.mockResolvedValueOnce(json({ id: "audit-6", request: {} }));
    await c.createProofRequest("user-1", "t");
    fetchMock.mockResolvedValueOnce(json({ result: "verified" }));
    expect(await c.checkProof("user-1", "audit-6", {})).toEqual({ ok: true, first: true });
    expect(await c.checkProof("user-1", "audit-6", {})).toEqual({ ok: true, first: false });
    expect(await c.notifyVerified("user-1")).toBe(true);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0][0]).toBe("2348000000000");
    expect(String(sendText.mock.calls[0][1])).toContain("verified");
    expect(await c.notifyVerified("nobody")).toBe(false); // no phone on file: quietly nothing
  });

  it("does not accept someone else's request, or a proof the verifier rejects", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "audit-2", request: {} }));
    await c.createProofRequest("user-1", "t");
    expect(await c.checkProof("user-2", "audit-2", {})).toEqual({ ok: false });
    fetchMock.mockResolvedValueOnce(json({ result: "failed" }));
    expect(await c.checkProof("user-1", "audit-2", {})).toEqual({ ok: false });
    expect(await c.isVerifiedHuman("user-1")).toBe(false);
    expect(rows.get("audit-2").status).toBe("failed");
  });

  it("treats a verifier outage as not verified", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "audit-3", request: {} }));
    await c.createProofRequest("user-1", "t");
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await c.checkProof("user-1", "audit-3", {})).toEqual({ ok: false });
  });

  it("only blocks stocks when switched on", async () => {
    expect(await c.stocksAllowed("user-9")).toBe(true);
    cfg.concordium.requireForStocks = true;
    expect(await c.stocksAllowed("user-9")).toBe(false);
  });
});

describe("boot status", () => {
  it("never throws, whether the verifier is healthy, down or the check is off", async () => {
    fetchMock.mockResolvedValue(json({ status: "healthy", badge_valid: true, issues: [] }));
    await expect(c.logConcordiumStatus([0, 0])).resolves.toBeUndefined();
    expect(fetchMock.mock.calls.some((a) => String(a[0]).endsWith("/health"))).toBe(true);
    fetchMock.mockRejectedValue(new Error("down"));
    await expect(c.logConcordiumStatus([0, 0])).resolves.toBeUndefined();
    // a verifier with no /health page still answers: that is up, not unhealthy
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response("not found", { status: 404 }));
    await c.logConcordiumStatus([0, 0]);
    expect(fetchMock.mock.calls.filter((a) => String(a[0]).endsWith("/health")).length).toBe(1);
    // starts late: down at first, healthy on the second look
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(new Error("down")).mockResolvedValue(json({ status: "healthy" }));
    await c.logConcordiumStatus([0, 0]);
    expect(fetchMock.mock.calls.filter((a) => String(a[0]).endsWith("/health")).length).toBe(2);
    cfg.concordium.verifierUrl = "";
    await expect(c.logConcordiumStatus([0, 0])).resolves.toBeUndefined();
    cfg.concordium.verifierUrl = "https://verifier.test";
  });
});

describe("agent badge", () => {
  it("shows the line only while the registry confirms the badge, and caches the answer", async () => {
    fetchMock.mockResolvedValue(json({ badge_valid: true, extension_conformant: true, verification_present: true, issues: [] }));
    expect(await c.badgeLine()).toContain("Mf22soLh1NuZYFgBK8iSs");
    await c.badgeLine();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("shows nothing when the badge is invalid or the registry is down", async () => {
    fetchMock.mockResolvedValueOnce(json({ badge_valid: false, issues: ["revoked"] }));
    expect(await c.badgeLine()).toBe("");
    c.resetBadgeCache();
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await c.badgeLine()).toBe("");
  });
});

describe("api", () => {
  const app = express();
  app.use(express.json());
  app.use("/api/concordium", concordiumApiRouter);
  app.get("/agent-card.json", agentCardHandler);

  it("rejects a bad or expired link", async () => {
    expect((await request(app).get("/api/concordium/session/bad.token")).status).toBe(410);
  });
  it("serves the session, creates the request and verifies", async () => {
    const t = c.signLink("user-1");
    const s = await request(app).get(`/api/concordium/session/${t}`);
    expect(s.body).toMatchObject({ network: "testnet", walletConnectProjectId: "wc-id", verified: false });
    fetchMock.mockResolvedValueOnce(json({ id: "audit-9", request: { challenge: "z" } }));
    const r = await request(app).post(`/api/concordium/session/${t}/request`).send({ connectionId: "topic" });
    expect(r.body).toEqual({ id: "audit-9", request: { challenge: "z" } });
    fetchMock.mockResolvedValueOnce(json({ result: "verified" }));
    const v = await request(app).post(`/api/concordium/session/${t}/verify`).send({ id: "audit-9", presentation: { x: 1 } });
    expect(v.body).toEqual({ verified: true });
  });
  it("serves the agent card as stable bytes, carrying exactly the block the registry gives for the badge", async () => {
    c.resetBadgeBlock();
    const ext = { uri: "https://docs.concordium.com/a2a-extensions/concordium-badge/v1", params: { tokenAddress: "ccd:x/cis-2:Mf22soLh1NuZYFgBK8iSs" } };
    const reg = { agentId: 7, agentRegistry: "ccd:x:1.0" };
    fetchMock.mockResolvedValueOnce(json({ extension: ext, registrations_entry: reg }));
    const a = await request(app).get("/agent-card.json");
    const b = await request(app).get("/agent-card.json"); // served from the kept block, no second lookup
    expect(a.text).toBe(b.text);
    const card = JSON.parse(a.text);
    expect(card.capabilities.extensions).toEqual([ext]);
    expect(card.registrations).toEqual([reg]);
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("/v1/get-badge-JSON/Mf22soLh1NuZYFgBK8iSs");
  });
  it("serves a plain card (no badge block) when the registry cannot be reached", async () => {
    c.resetBadgeBlock();
    fetchMock.mockRejectedValueOnce(new Error("down"));
    const card = JSON.parse((await request(app).get("/agent-card.json")).text);
    expect(card.capabilities.extensions).toEqual([]);
    expect(card.registrations).toEqual([]);
  });
});
