import { describe, it, expect } from "vitest";
import request from "supertest";
import express from "express";
import cors from "cors";
import { isAllowedOrigin, parseOrigins } from "@/utils/cors";

const P = parseOrigins("*.3rike.com, 3rike.com");

describe("allowed origins", () => {
  it("allows 3rike.com and any subdomain over https", () => {
    for (const o of ["https://pay.3rike.com", "https://3rike.com", "https://a.b.3rike.com", "https://API-PAY.3rike.com"]) expect(isAllowedOrigin(o, P, true)).toBe(true);
  });
  it("refuses look-alikes, other domains and plain http", () => {
    for (const o of ["https://evil3rike.com", "https://3rike.com.evil.com", "https://3rike.com@evil.com", "http://pay.3rike.com", "https://example.com", "null", "not a url"])
      expect(isAllowedOrigin(o, P, true)).toBe(false);
  });
  it("lets server-to-server calls (no Origin) through", () => {
    expect(isAllowedOrigin(undefined, P, true)).toBe(true);
  });
  it("allows localhost only outside production", () => {
    expect(isAllowedOrigin("http://localhost:5173", P, false)).toBe(true);
    expect(isAllowedOrigin("http://localhost:5173", P, true)).toBe(false);
  });
  it("a bare '*' allows everything", () => {
    expect(isAllowedOrigin("https://example.com", ["*"], true)).toBe(true);
  });
});

describe("cors on the api", () => {
  const app = express();
  app.use(cors({ origin: (o, done) => done(null, isAllowedOrigin(o, P, true)), methods: ["GET", "POST", "OPTIONS"], allowedHeaders: ["content-type"], maxAge: 86400 }));
  app.post("/x", (_req, res) => void res.json({ ok: true }));
  it("answers the preflight for a 3rike page, with that origin (not *)", async () => {
    const r = await request(app).options("/x").set("Origin", "https://pay.3rike.com").set("Access-Control-Request-Method", "POST").set("Access-Control-Request-Headers", "content-type");
    expect(r.status).toBe(204);
    expect(r.headers["access-control-allow-origin"]).toBe("https://pay.3rike.com");
  });
  it("gives other sites no permission header", async () => {
    const r = await request(app).post("/x").set("Origin", "https://evil.example");
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
