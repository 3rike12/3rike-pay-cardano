import crypto from "crypto";
import bcrypt from "bcryptjs";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { config } from "@/config";
import { createLogger } from "@/utils/logger";
import type { MetricsSnapshot } from "@/utils/metrics";

const logger = createLogger("admin");

// ============================================
// The admin service: its own small server, separate from the API.
//
// It is NOT part of the API process and shares nothing with it but a read-only feed: it asks the API for its /metrics
// (with METRICS_TOKEN) and draws what comes back. It can run on another host or a private network and be exposed on its
// own address, so the API's public routes never carry an admin page or an admin login.
//
// It is OFF unless all three of ADMIN_USERNAME, ADMIN_PASSWORD_HASH and ADMIN_SESSION_SECRET are set (the process then
// refuses to start, rather than serve anything unlocked).
//
//   - The password is checked against a bcrypt hash, and the check takes the same time whether or not the username
//     was right. A wrong login says only "wrong username or password".
//   - Wrong logins are limited to a handful per address per 15 minutes.
//   - A login gives a signed cookie that expires in 8 hours: HttpOnly (page scripts cannot read it), SameSite=Strict
//     (other sites cannot make the browser use it), and Secure on https.
//   - Every response is marked no-store, and the pages carry a Content-Security-Policy.
//   - What it shows is counts and timings only. Never a message, a phone number or money.
// ============================================

const COOKIE = "admin_session";
const SESSION_MS = 8 * 60 * 60_000;

const settings = () => (config as any).admin ?? {};
const enabled = () => {
  const a = settings();
  return Boolean(a.username && a.passwordHash && a.sessionSecret && String(a.sessionSecret).length >= 32);
};

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const sign = (payload: string) => crypto.createHmac("sha256", settings().sessionSecret).update(payload).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** A session value: the expiry time, signed. */
export function makeSession(now = Date.now()): string {
  const payload = b64(JSON.stringify({ exp: now + SESSION_MS }));
  return `${payload}.${sign(payload)}`;
}

/** True only for a value we signed, that has not expired. */
export function validSession(value: string | undefined, now = Date.now()): boolean {
  if (!value || !enabled()) return false;
  const [payload, mac] = value.split(".");
  if (!payload || !mac || !safeEqual(mac, sign(payload))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof exp === "number" && exp > now;
  } catch {
    return false;
  }
}

function cookieValue(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return undefined;
}

const setCookie = (req: Request, res: Response, value: string, maxAgeMs: number) => {
  const secure = req.secure || req.headers["x-forwarded-proto"] === "https";
  res.append("Set-Cookie", `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? "; Secure" : ""}`);
};

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(res: Response, title: string, body: (nonce: string) => string) {
  const nonce = crypto.randomBytes(16).toString("base64");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.type("html").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style nonce="${nonce}">${CSS}</style></head><body>${body(nonce)}</body></html>`);
}

const CSS = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--ink:#14171c;--mut:#6b7380;--line:#e3e6eb;--ok:#127a43;--bad:#b3261e;--acc:#2447d6}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a20;--ink:#eceff4;--mut:#98a1b0;--line:#262b34;--ok:#4cc38a;--bad:#ff6b63;--acc:#7b96ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px 16px 48px}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}
h1{font-size:20px;margin:0}h2{font-size:14px;margin:26px 0 10px;text-transform:uppercase;letter-spacing:.06em;color:var(--mut)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.card .k{color:var(--mut);font-size:13px}.card .v{font-size:26px;font-weight:650;margin-top:2px}.card .s{color:var(--mut);font-size:12.5px;margin-top:2px}
.bad{color:var(--bad)}.ok{color:var(--ok)}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:14px}
th,td{text-align:left;padding:8px 12px;border-bottom:1px solid var(--line)}th{color:var(--mut);font-weight:550;font-size:12.5px}tr:last-child td{border-bottom:0}td.n{text-align:right;font-variant-numeric:tabular-nums}
.wrap{overflow-x:auto}.mut{color:var(--mut)}
form.login{max-width:340px;margin:12vh auto 0;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px}
label{display:block;font-size:13px;color:var(--mut);margin:12px 0 4px}input{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--bg);color:var(--ink);font:inherit}
button,.btn{margin-top:16px;width:100%;padding:10px 12px;border:0;border-radius:9px;background:var(--acc);color:#fff;font:inherit;font-weight:600;cursor:pointer}
header form button{margin:0;width:auto;background:transparent;color:var(--mut);border:1px solid var(--line);padding:6px 12px;font-weight:500}
.err{color:var(--bad);font-size:13.5px;margin-top:12px}
`;

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 8,
  skipSuccessfulRequests: true, // only wrong logins count against the limit
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).type("text").send("Too many attempts. Try again in a few minutes."),
});

/** Where the numbers come from: the API's own /metrics feed, in production. */
export interface MetricsSource {
  snapshot(): Promise<MetricsSnapshot>;
  text(): Promise<string>;
}

export function createAdminRouter(source: MetricsSource): Router {
const router = Router();

// Off means invisible.
router.use((_req, res, next) => (enabled() ? next() : res.status(404).json({ error: "Not found" })));
router.use(express.urlencoded({ extended: false, limit: "4kb" }));

function loginPage(res: Response, error?: string, status = 200) {
  res.status(status);
  page(res, "Sign in", () => `<form class="login" method="post" action="/login"><h1>Admin</h1>
<label for="u">Username</label><input id="u" name="username" autocomplete="username" required autofocus>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
${error ? `<div class="err">${esc(error)}</div>` : ""}<button type="submit">Sign in</button></form>`);
}

router.get("/login", (req, res) => (validSession(cookieValue(req, COOKIE)) ? res.redirect("/metrics") : loginPage(res)));

router.post("/login", loginLimiter, async (req, res) => {
  const { username = "", password = "" } = (req.body ?? {}) as Record<string, string>;
  const a = settings();
  // Both checks always run, so a wrong username takes as long as a wrong password.
  const userOk = safeEqual(String(username), a.username);
  const passOk = await bcrypt.compare(String(password).slice(0, 200), a.passwordHash).catch(() => false);
  if (!(userOk && passOk)) {
    logger.warn("Admin login failed", { ip: req.ip });
    return loginPage(res, "Wrong username or password.", 401);
  }
  logger.info("Admin signed in", { ip: req.ip });
  setCookie(req, res, makeSession(), SESSION_MS);
  res.redirect(303, "/metrics");
});

router.post("/logout", (req, res) => {
  setCookie(req, res, "", 0);
  res.redirect(303, "/login");
});

/** Everything below needs a valid session. */
function requireSession(req: Request, res: Response, next: NextFunction) {
  if (validSession(cookieValue(req, COOKIE))) return next();
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET" && req.accepts("html")) return res.redirect("/login");
  return res.status(401).json({ error: "Sign in required" });
}
router.use(requireSession);

router.get("/", (_req, res) => res.redirect("/metrics"));

/** The app could not be reached: say so plainly (never the error, which may name an internal address). */
const unreachable = (res: Response, error: unknown) => {
  logger.warn("Could not read the app's metrics", { error: (error as Error)?.message });
  res.status(502).json({ error: "Could not reach the app" });
};

router.get("/metrics.json", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.json(await source.snapshot());
  } catch (error) {
    unreachable(res, error);
  }
});

router.get("/metrics.txt", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.type("text/plain").send(await source.text());
  } catch (error) {
    unreachable(res, error);
  }
});

router.get("/metrics", (_req, res) =>
  page(res, "Metrics", (nonce) => `<main><header><h1>Metrics</h1><div><span class="mut" id="stamp"></span> <form method="post" action="/logout" style="display:inline"><button type="submit">Sign out</button></form></div></header>
<div class="grid" id="cards"></div>
<h2>Every series</h2><div class="wrap"><table><thead><tr><th>Metric</th><th>Labels</th><th class="n">Value</th></tr></thead><tbody id="rows"></tbody></table></div>
<p class="mut">Numbers since the app last started (${"`"}/metrics.txt${"`"} has the raw feed). With more than one server running, each shows its own.</p>
<script nonce="${nonce}">${DASHBOARD_JS}</script></main>`),
);

return router;
}

// The dashboard script: fetch the snapshot every 10 seconds and draw it. Text is set with textContent, never as HTML.
const DASHBOARD_JS = `
const $ = (id) => document.getElementById(id);
const sum = (snap, name, where) => {
  const m = snap.counters.find((c) => c.name === 'threerike_' + name);
  if (!m) return 0;
  return m.series.filter((s) => !where || Object.entries(where).every(([k, v]) => s.labels[k] === v)).reduce((a, s) => a + s.value, 0);
};
const hist = (snap, name) => {
  const h = snap.histograms.find((x) => x.name === 'threerike_' + name);
  if (!h) return { count: 0, avg: 0 };
  const count = h.series.reduce((a, s) => a + s.count, 0), total = h.series.reduce((a, s) => a + s.sum, 0);
  return { count, avg: count ? total / count : 0 };
};
const secs = (n) => (n < 1 ? Math.round(n * 1000) + ' ms' : n.toFixed(1) + ' s');
const uptime = (s) => (s > 86400 ? Math.floor(s / 86400) + 'd ' : '') + Math.floor((s % 86400) / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
function card(k, v, s, cls) {
  const d = document.createElement('div'); d.className = 'card';
  const a = document.createElement('div'); a.className = 'k'; a.textContent = k;
  const b = document.createElement('div'); b.className = 'v' + (cls ? ' ' + cls : ''); b.textContent = v;
  d.append(a, b);
  if (s) { const c = document.createElement('div'); c.className = 's'; c.textContent = s; d.append(c); }
  return d;
}
function draw(snap) {
  const msgOk = sum(snap, 'messages_total', { outcome: 'ok' }), msgErr = sum(snap, 'messages_total', { outcome: 'error' });
  const msgT = hist(snap, 'message_seconds'), llmT = hist(snap, 'llm_seconds'), intT = hist(snap, 'intent_seconds');
  const llmOk = sum(snap, 'llm_requests_total', { result: 'ok' }), llmErr = sum(snap, 'llm_requests_total', { result: 'error' });
  const understood = sum(snap, 'intent_total', { result: 'understood' }), undecided = sum(snap, 'intent_total', { result: 'undecided' }), intErr = sum(snap, 'intent_total', { result: 'error' });
  const filled = sum(snap, 'stock_orders_total', { state: 'filled' }), refunded = sum(snap, 'stock_orders_total', { state: 'refunded' }), failed = sum(snap, 'stock_orders_total', { state: 'failed' });
  const stuck = sum(snap, 'stock_refusals_total', { reason: 'venue_unknown_outcome' });
  const cards = $('cards'); cards.replaceChildren(
    card('Messages handled', String(msgOk + msgErr), 'avg ' + secs(msgT.avg)),
    card('Message errors', String(msgErr), msgOk + msgErr ? Math.round((msgErr / (msgOk + msgErr)) * 100) + '% of messages' : '', msgErr ? 'bad' : 'ok'),
    card('Intent engine', String(understood), undecided + ' fell back to patterns, ' + intErr + ' errors · avg ' + secs(intT.avg)),
    card('Model requests', String(llmOk + llmErr), llmErr + ' failed · avg ' + secs(llmT.avg), llmErr ? 'bad' : ''),
    card('Stock orders', String(filled + refunded + failed), filled + ' filled · ' + refunded + ' refunded · ' + failed + ' failed'),
    card('Trade outcome unknown', String(stuck), 'orders left waiting on the venue', stuck ? 'bad' : 'ok'),
    card('Refused (treasury)', String(sum(snap, 'stock_refusals_total', { reason: 'treasury' })), 'not enough USDC to back it', sum(snap, 'stock_refusals_total', { reason: 'treasury' }) ? 'bad' : 'ok'),
    card('Moved to stocks wallets', '$' + sum(snap, 'stock_wallet_funded_usd_total').toFixed(2), sum(snap, 'stock_wallet_funds_total', { result: 'ok' }) + ' moves'),
    card('Uptime', uptime(snap.uptimeSeconds), Math.round(snap.memoryBytes / 1048576) + ' MB memory'),
  );
  const rows = $('rows'); rows.replaceChildren();
  const add = (name, labels, value) => {
    const tr = document.createElement('tr');
    const a = document.createElement('td'); a.textContent = name.replace('threerike_', '');
    const b = document.createElement('td'); b.className = 'mut'; b.textContent = Object.entries(labels).map(([k, v]) => k + '=' + v).join(' ');
    const c = document.createElement('td'); c.className = 'n'; c.textContent = value;
    tr.append(a, b, c); rows.append(tr);
  };
  for (const m of snap.counters) for (const s of m.series) add(m.name, s.labels, String(Math.round(s.value * 100) / 100));
  for (const h of snap.histograms) for (const s of h.series) add(h.name, s.labels, s.count + ' · avg ' + secs(s.average));
  $('stamp').textContent = 'Updated ' + new Date().toLocaleTimeString();
}
async function tick() {
  try {
    const r = await fetch('/metrics.json', { credentials: 'same-origin', cache: 'no-store' });
    if (r.status === 401) { location.href = '/login'; return; }
    if (!r.ok) { $('stamp').textContent = 'Could not reach the app'; return; }
    draw(await r.json());
  } catch (e) { $('stamp').textContent = 'Could not refresh'; }
}
tick(); setInterval(tick, 10000);
`;

export type { MetricsSnapshot };

/** The whole admin server as an express app (so tests, and the entry point, build it the same way). */
export function createAdminApp(source: MetricsSource): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.get("/health", (_req, res) => res.json({ status: "ok", service: "admin" }));
  app.use(createAdminRouter(source));
  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  return app;
}
