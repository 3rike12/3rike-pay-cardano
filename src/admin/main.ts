import { config } from "@/config";
import { createLogger } from "@/utils/logger";
import { parseMetricsText } from "@/utils/metrics";
import { createAdminApp, type MetricsSource } from "@/admin/app";

const logger = createLogger("admin");

/** The API's /metrics feed, read with the shared token, with a short timeout so a down API never hangs the page. */
export function httpMetricsSource(url: string, token: string, fetchImpl: typeof fetch = fetch): MetricsSource {
  const read = async () => {
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`The app answered ${res.status}`);
    return res.text();
  };
  return {
    text: read,
    snapshot: async () => parseMetricsText(await read()),
  };
}

// ============================================
// Start the admin service:  npm run start:admin   (node dist/admin/main.js)
// A separate process from the API, on its own port. It refuses to start unless it is fully configured.
// ============================================
if (require.main === module) {
  const a = (config as any).admin;
  const missing = [
    ["ADMIN_USERNAME", a.username],
    ["ADMIN_PASSWORD_HASH", a.passwordHash],
    ["ADMIN_SESSION_SECRET", a.sessionSecret && String(a.sessionSecret).length >= 32 ? a.sessionSecret : ""],
    ["ADMIN_METRICS_URL", a.metricsUrl],
    ["METRICS_TOKEN", (config as any).metricsToken],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) {
    logger.error("The admin service is not fully configured, so it will not start", { missing });
    process.exit(1);
  }
  const app = createAdminApp(httpMetricsSource(a.metricsUrl, (config as any).metricsToken));
  app.listen(a.port, () => logger.info("Admin service listening", { port: a.port }));
}
