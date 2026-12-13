import { config } from "@/config";

// ============================================
// Base Builder Codes (ERC-8021)
//
// A builder code says "this onchain activity came from our app". It is a short ASCII string (for example `bc_b7k3p9da`,
// from dashboard.base.org -> Settings -> Project Settings -> Builder Code) appended to the END of a transaction's
// calldata: the code, one byte with its length, one byte for the schema (0), then a 16-byte marker (0x8021 repeated).
// Contracts ignore trailing bytes, and indexers read the code from them. It costs 16 gas per byte and says nothing about
// who the sender is. Checked byte for byte against Base's own `ox` library.
// ============================================

const MARKER = "80218021802180218021802180218021";
const CODE_RE = /^[A-Za-z0-9_-]{3,64}$/;

/** The calldata suffix for a builder code, or null when the code is missing or not valid. */
export function builderSuffix(code: string | undefined | null): string | null {
  const c = (code || "").trim();
  if (!CODE_RE.test(c)) return null;
  return Buffer.from(c, "ascii").toString("hex") + c.length.toString(16).padStart(2, "0") + "00" + MARKER;
}

/** `data` with our builder code on the end. Unchanged when no code is set, or when it is already there. */
export function withBuilderCode(data: string, code: string | undefined | null = config.builderCode): string {
  const suffix = builderSuffix(code);
  if (!suffix) return data;
  const hex = data.startsWith("0x") ? data.slice(2) : data;
  if (hex.toLowerCase().endsWith(suffix)) return data;
  return `0x${hex}${suffix}`;
}
