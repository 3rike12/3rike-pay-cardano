import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcryptjs";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", logFormat: "json", admin: { username: "", passwordHash: "", sessionSecret: "" } }));
vi.mock("@/config", () => ({ config: cfg }));

import request from "supertest";
import { createAdminApp, makeSession, validSession, type MetricsSource } from "@/admin/app";
import { httpMetricsSource } from "@/admin/main";
import { parseMetricsText, renderMetrics, resetMetrics, metrics, snapshotMetrics } from "@/utils/metrics";

const SECRET = "s".repeat(40);
let reachable = true;
const source: MetricsSource = {
  snapshot: async () => {
    if (!reachable) throw new Error("connect ECONNREFUSED 10.0.0.5:3000");
    return parseMetricsText(renderMetrics());
  },
  text: async () => {
    if (!reachable) throw new Error("down");
    return renderMetrics();
  },
};
const app = createAdminApp(source);

const configured = () => {
  cfg.admin = { username: "boss", passwordHash: bcrypt.hashSync("a very long password", 4), sessionSecret: SECRET };
};
const login = (user = "boss", pass = "a very long password") => request(app).post("/login").type("form").send({ username: user, password: pass });
const cookieOf = (res: any) => String(res.headers["set-cookie"]?.[0] ?? "").split(";")[0];

beforeEach(() => {
  cfg.admin = { username: "", passwordHash: "", sessionSecret: "" };
  reachable = true;
  resetMetrics();
});

describe("it is off unless fully configured", () => {
  it("answers 404 to everything but its own health check", async () => {
    for (const path of ["/", "/login", "/metrics", "/metrics.json"]) expect((await request(app).get(path)).status).toBe(404);
    expect((await login()).status).toBe(404);
    expect((await request(app).get("/health")).body).toEqual({ status: "ok", service: "admin" });
  });

  it("stays off with a short session secret", async () => {
    configured();
    cfg.admin.sessionSecret = "short";
    expect((await request(app).get("/login")).status).toBe(404);
  });
});

describe("signing in", () => {
  beforeEach(configured);

  it("shows the login page, with no store and a content-security-policy", async () => {
    const res = await request(app).get("/login");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Sign in");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("the right login sets a locked-down cookie and lets them in", async () => {
    const res = await login();
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("/metrics");
    const raw = String(res.headers["set-cookie"]);
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Strict/);
    const page = await request(app).get("/metrics").set("Cookie", cookieOf(res));
    expect(page.status).toBe(200);
    expect(page.text).toContain("Metrics");
    // The page's own script at least parses (it runs in the browser, which these tests do not have).
    const js = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(page.text)?.[1] ?? "";
    expect(js.length).toBeGreaterThan(200);
    expect(() => new Function(js)).not.toThrow();
  });

  it("a wrong password and a wrong username get the same plain answer and no cookie", async () => {
    for (const r of [await login("boss", "wrong password here"), await login("nobody", "a very long password")]) {
      expect(r.status).toBe(401);
      expect(r.text).toContain("Wrong username or password.");
      expect(r.headers["set-cookie"]).toBeUndefined();
    }
  });
});

describe("everything else needs a session", () => {
  beforeEach(configured);

  it("sends a browser to the login page and a script a 401", async () => {
    const browser = await request(app).get("/metrics").set("Accept", "text/html");
    expect(browser.status).toBe(302);
    expect(browser.headers.location).toBe("/login");
    expect((await request(app).get("/metrics.json").set("Accept", "application/json")).status).toBe(401);
    expect((await request(app).get("/metrics.txt").set("Accept", "text/plain")).status).toBe(401);
  });

  it("refuses a forged, tampered or expired session", async () => {
    const good = makeSession();
    expect(validSession(good)).toBe(true);
    const [payload, mac] = good.split(".");
    const forged = `${Buffer.from(JSON.stringify({ exp: Date.now() + 9e9 })).toString("base64url")}.${mac}`;
    expect(validSession(forged)).toBe(false);
    expect(validSession(`${payload}.${mac}x`)).toBe(false);
    expect(validSession("garbage")).toBe(false);
    expect(validSession(undefined)).toBe(false);
    expect(validSession(makeSession(Date.now() - 9 * 3600_000))).toBe(false);
    expect((await request(app).get("/metrics.json").set("Cookie", `admin_session=${forged}`).set("Accept", "application/json")).status).toBe(401);
  });

  it("a session signed with another secret is no good", () => {
    const old = makeSession();
    cfg.admin.sessionSecret = "z".repeat(40);
    expect(validSession(old)).toBe(false);
  });

  it("serves the app's numbers as JSON and as text once signed in", async () => {
    const cookie = cookieOf(await login());
    metrics.messages.inc({ outcome: "ok" }, 3);
    metrics.messageSeconds.observe({}, 0.5);
    const json = await request(app).get("/metrics.json").set("Cookie", cookie);
    expect(json.status).toBe(200);
    expect(json.body.counters.find((c: any) => c.name === "threerike_messages_total").series).toEqual([{ labels: { outcome: "ok" }, value: 3 }]);
    expect(json.body.histograms.find((h: any) => h.name === "threerike_message_seconds").series[0]).toMatchObject({ count: 1, sum: 0.5, average: 0.5 });
    expect(json.headers["cache-control"]).toBe("no-store");
    expect((await request(app).get("/metrics.txt").set("Cookie", cookie)).text).toContain('threerike_messages_total{outcome="ok"} 3');
  });

  it("says plainly that the app cannot be reached, without leaking where it is", async () => {
    const cookie = cookieOf(await login());
    reachable = false;
    const res = await request(app).get("/metrics.json").set("Cookie", cookie);
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain("10.0.0.5");
  });

  it("signing out clears the cookie", async () => {
    const out = await request(app).post("/logout").set("Cookie", cookieOf(await login()));
    expect(out.status).toBe(303);
    expect(String(out.headers["set-cookie"])).toMatch(/Max-Age=0/);
  });
});

describe("reading the app's metrics over the network", () => {
  it("parses the feed back into the same numbers it was made from", () => {
    metrics.messages.inc({ outcome: "ok" }, 2);
    metrics.messages.inc({ outcome: "error" });
    metrics.llmSeconds.observe({ model: "m" }, 1);
    metrics.llmSeconds.observe({ model: "m" }, 3);
    metrics.walletFundedUsd.inc({}, 4.5);
    const parsed = parseMetricsText(renderMetrics());
    const direct = snapshotMetrics();
    expect(parsed.counters.find((c) => c.name === "threerike_messages_total")!.series).toEqual(direct.counters.find((c) => c.name === "threerike_messages_total")!.series);
    expect(parsed.histograms.find((h) => h.name === "threerike_llm_seconds")!.series[0]).toMatchObject({ labels: { model: "m" }, count: 2, sum: 4, average: 2 });
    expect(parsed.counters.find((c) => c.name === "threerike_stock_wallet_funded_usd_total")!.series[0].value).toBe(4.5);
    expect(parsed.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(parsed.memoryBytes).toBeGreaterThan(0);
  });

  it("skips lines it does not understand", () => {
    const parsed = parseMetricsText("garbage\n# TYPE threerike_x counter\nthreerike_x{a=\"1\"} 5\nthreerike_x{a=\"2\"} notanumber\n");
    expect(parsed.counters).toHaveLength(1);
    expect(parsed.counters[0].series).toEqual([{ labels: { a: "1" }, value: 5 }]);
  });

  it("asks the app with the bearer token and fails clearly when it says no", async () => {
    const calls: any[] = [];
    const ok = httpMetricsSource("http://api:3000/metrics", "tok", (async (url: string, init: any) => (calls.push([url, init.headers.Authorization]), new Response("# TYPE threerike_x counter\nthreerike_x 1\n"))) as any);
    expect((await ok.snapshot()).counters[0].series[0].value).toBe(1);
    expect(calls[0]).toEqual(["http://api:3000/metrics", "Bearer tok"]);
    const no = httpMetricsSource("http://api:3000/metrics", "bad", (async () => new Response("no", { status: 401 })) as any);
    await expect(no.text()).rejects.toThrow("401");
  });
});

// Last, because the limit is per address and lasts for the rest of this file.
describe("guessing", () => {
  beforeEach(configured);
  it("is limited to a few wrong tries", async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await login("boss", "nope nope nope")).status;
    expect(last).toBe(429);
  });
});
