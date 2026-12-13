import { AsyncLocalStorage } from "node:async_hooks";
import { config } from "@/config";

type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function shouldLog(level: LogLevel): boolean {
  return LEVELS[level] >= LEVELS[config.logLevel as LogLevel];
}

// ============================================
// Logging
//
// Two shapes, chosen by LOG_FORMAT (config.yaml):
//   pretty  one readable line per event, for a terminal (the default while developing);
//   json    one JSON object per line, for a log service to index and search (the default in production).
//
// Every line carries the CONTEXT of the work it belongs to. `withLogContext({ traceId, user })` around a unit of
// work (one incoming WhatsApp message, one webhook) tags every line logged inside it, however deep, so one
// message can be followed from the first line to the last with a single search.
//
// Nothing sensitive is written, whatever a caller passes: values under secret-looking keys are replaced, phone
// numbers are cut to their last four digits, and errors are written as their message and stack.
// ============================================

const storage = new AsyncLocalStorage<Record<string, unknown>>();

/** Run `fn` with extra fields on every log line written inside it (and inside anything it awaits). */
export function withLogContext<T>(fields: Record<string, unknown>, fn: () => T): T {
  return storage.run({ ...(storage.getStore() ?? {}), ...fields }, fn);
}

/** The fields currently attached to log lines, e.g. to put the trace id on an outgoing request. */
export const currentLogContext = (): Record<string, unknown> => ({ ...(storage.getStore() ?? {}) });

/** A short id to follow one piece of work through the logs. */
export const newTraceId = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Last four digits only: enough to tell people apart in a log, not enough to contact anyone. */
export const maskPhone = (phone: unknown): string => {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `****${digits.slice(-4)}` : "****";
};

// Whole words only for the short ones, so "shipping" or "footprint" are not mistaken for a PIN or an OTP, and a token's
// public address ("tokenAddress") is not hidden. Camel-case endings (userPin) are caught by the second pattern.
const SECRET_KEY = /(^|[_-])(pin|otp|seed|token)($|[_-])|(access|auth|refresh|api|bearer|session|bot|id)[-_]?token|secret|password|passwd|authorization|api[-_]?key|private[-_]?key|signature|cookie|bearer|mnemonic/i;
const SECRET_CAMEL = /[a-z](Pin|Otp|Seed)$/;
const isSecretKey = (key: string) => SECRET_KEY.test(key) || SECRET_CAMEL.test(key);
const PHONE_KEY = /^(phone|msisdn|wa_?id|whatsapp|from|to|buyerphone|recipient)$/i;
const MAX_DEPTH = 4;
const MAX_STRING = 2000;

/** A copy of `value` that is safe to write: secrets hidden, phones masked, errors flattened, depth and size limited. */
export function sanitize(value: unknown, key = "", depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (isSecretKey(key) && typeof value !== "boolean" && typeof value !== "number") return "[redacted]";
  if (typeof value === "string") {
    const v = PHONE_KEY.test(key) && /\d{7,}/.test(value) ? maskPhone(value) : value;
    return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…` : v;
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return value;
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack?.split("\n").slice(0, 6).join("\n") };
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return "[…]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => sanitize(v, key, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = sanitize(v, k, depth + 1);
  return out;
}

const format = (): "json" | "pretty" => {
  const f = (config as any).logFormat;
  return f === "json" || f === "pretty" ? f : "pretty";
};

function formatMsg(level: string, service: string, msg: string, meta?: Record<string, unknown>): string {
  const ts = new Date().toISOString();
  const context = storage.getStore();
  const safeMeta = meta ? (sanitize(meta) as Record<string, unknown>) : undefined;
  if (format() === "json") {
    return JSON.stringify({ ts, level, service, msg, ...(context ?? {}), ...(safeMeta ? { data: safeMeta } : {}) });
  }
  const merged = context || safeMeta ? { ...(context ?? {}), ...(safeMeta ?? {}) } : undefined;
  return `[${ts}] ${level.toUpperCase()} [${service}] ${msg}${merged ? ` ${JSON.stringify(merged)}` : ""}`;
}

function createLogger(service: string) {
  return {
    debug: (msg: string, meta?: Record<string, unknown>) => {
      if (shouldLog("debug")) console.log(formatMsg("debug", service, msg, meta));
    },
    info: (msg: string, meta?: Record<string, unknown>) => {
      if (shouldLog("info")) console.log(formatMsg("info", service, msg, meta));
    },
    warn: (msg: string, meta?: Record<string, unknown>) => {
      if (shouldLog("warn")) console.warn(formatMsg("warn", service, msg, meta));
    },
    error: (msg: string, meta?: Record<string, unknown>) => {
      if (shouldLog("error")) console.error(formatMsg("error", service, msg, meta));
    },
  };
}

// Default logger (no service tag)
export const logger = createLogger("app");

export { createLogger };
