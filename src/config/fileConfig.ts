import fs from "fs";
import path from "path";
import { parse } from "yaml";
import { SECRET_NAME, crossChecks, problemWith, ruleFor } from "./schema";

// ============================================
// config.yaml: the settings you tune, in one file in the repo.
//
// Change a value, commit, deploy: no one needs to log in to the server. Names are the same as the
// environment variables they replace (STOCKS_MIN_ORDER_USD, RAIL_RELAY_MIN_USD, ...), so the rest of the
// code reads them exactly as before.
//
// Order of precedence: a real environment variable (or .env) wins, then config.yaml, then the built-in
// default. So an emergency override on the server still works, and nothing breaks if the file is missing.
//
// The file is CHECKED before anything is used (see schema.ts). Unknown names, wrong types, out of range
// values and anything that looks like a secret are errors: the app refuses to start, and the Docker
// build fails, rather than run on a setting it did not understand.
// ============================================

export class ConfigError extends Error {
  constructor(readonly problems: string[], file: string) {
    super(`${file} is not valid:\n - ${problems.join("\n - ")}`);
    this.name = "ConfigError";
  }
}

export function fileConfigPath(): string {
  return process.env.CONFIG_FILE || path.resolve(process.cwd(), "config.yaml");
}

/** Flatten `{ a: 1, group: { b: "x" } }` to `{ a: "1", b: "x" }`: groups in the file are only for reading. */
function flatten(node: unknown, out: Record<string, string> = {}): Record<string, string> {
  if (!node || typeof node !== "object" || Array.isArray(node)) return out;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) out[k] = v.join(",");
    else if (typeof v === "object") flatten(v, out);
    else out[k] = String(v);
  }
  return out;
}

/** Read and check the file. Returns its settings, or null if there is no file. Throws ConfigError if it is not valid. */
export function readFileConfig(file = fileConfigPath()): Record<string, string> | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error: any) {
    if (error?.code === "ENOENT") return null; // no file is fine
    throw new ConfigError([`could not be read: ${error?.message}`], file);
  }
  let parsed: unknown;
  try {
    parsed = parse(text);
  } catch (error: any) {
    throw new ConfigError([`is not valid YAML: ${String(error?.message).split("\n")[0]}`], file);
  }
  if (parsed !== null && parsed !== undefined && (typeof parsed !== "object" || Array.isArray(parsed))) {
    throw new ConfigError(["must be a list of NAME: value settings"], file);
  }
  const values = flatten(parsed);
  const problems: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    if (SECRET_NAME.test(name)) {
      problems.push(`${name}: looks like a secret. This file is committed; keep it in the environment`);
      continue;
    }
    const rule = ruleFor(name);
    if (!rule) {
      problems.push(`${name}: is not a setting the app reads (typo? new settings are added in src/config/schema.ts)`);
      continue;
    }
    const why = problemWith(rule, value);
    if (why) problems.push(`${name}: ${why} (got "${value}")`);
  }
  if (problems.length === 0) problems.push(...crossChecks(values));
  if (problems.length) throw new ConfigError(problems, file);
  return values;
}

/** Fill in any variable the environment has not set. Returns the names it applied. Throws ConfigError if the file is not valid. */
export function applyFileConfig(file = fileConfigPath(), env: NodeJS.ProcessEnv = process.env): string[] {
  const values = readFileConfig(file);
  if (!values) return [];
  const applied: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    if (env[name] === undefined) {
      env[name] = value;
      applied.push(name);
    }
  }
  return applied;
}
