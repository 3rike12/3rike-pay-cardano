// Which web pages may call the API from a browser. Server-to-server calls (webhooks, curl) send no Origin and are
// not affected: CORS only decides what a browser lets a page read.
//
// Patterns (comma separated in CORS_ORIGINS):
//   *.3rike.com   any subdomain of 3rike.com, at any depth (not 3rike.com itself)
//   3rike.com     exactly that host
//   *             everything (not recommended)
// Pages must be https, except localhost and 127.0.0.1 which are also allowed (any port) outside production.

export function parseOrigins(list: string | undefined): string[] {
  return String(list ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowedOrigin(origin: string | undefined, patterns: string[], production = process.env.NODE_ENV === "production"): boolean {
  if (!origin) return true; // not a browser page
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (patterns.includes("*")) return true;
  const host = url.hostname.toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1";
  if (local) return !production && (url.protocol === "http:" || url.protocol === "https:");
  if (url.protocol !== "https:") return false;
  return patterns.some((p) => (p.startsWith("*.") ? host.endsWith(p.slice(1)) && host.length > p.length - 1 : host === p));
}
