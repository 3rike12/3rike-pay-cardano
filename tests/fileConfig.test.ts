import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { applyFileConfig, ConfigError } from "@/config/fileConfig";

const write = (text: string) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cfg-")), "config.yaml");
  fs.writeFileSync(f, text);
  return f;
};

describe("config.yaml", () => {
  it("fills in unset names, flattening groups; the environment wins", () => {
    const env: NodeJS.ProcessEnv = { STOCKS_MAX_ORDER_USD: "50" };
    const applied = applyFileConfig(write("stocks:\n  STOCKS_MIN_ORDER_USD: 2\n  STOCKS_MAX_ORDER_USD: 500\nFX:\n  FX_CACHE_SECONDS: 60\n  STOCKS_BLOCK_US: false\n  PAYCREST_CURRENCIES: [NGN, KES]\n"), env);
    expect(env.STOCKS_MIN_ORDER_USD).toBe("2");
    expect(env.STOCKS_MAX_ORDER_USD).toBe("50");
    expect(env.FX_CACHE_SECONDS).toBe("60");
    expect(env.STOCKS_BLOCK_US).toBe("false");
    expect(env.PAYCREST_CURRENCIES).toBe("NGN,KES");
    expect(applied).not.toContain("STOCKS_MAX_ORDER_USD");
  });
  it("refuses a secret, an unknown name, a wrong type and an out of range value, listing every problem", () => {
    const f = write("STOCKS_LLM_API_KEY: abc\nDATABASE_URL: x\nSTOCKS_MIN_ORDR_USD: 1\nSTOCKS_MAX_SLIPPAGE_BPS: lots\nLOG_LEVEL: loud\nSTOCKS_0X_BASE_URL: http://user:pw@x\n");
    try {
      applyFileConfig(f, {});
      throw new Error("should have thrown");
    } catch (e: any) {
      expect(e).toBeInstanceOf(ConfigError);
      const all = e.problems.join("\n");
      expect(all).toContain("STOCKS_LLM_API_KEY: looks like a secret");
      expect(all).toContain("DATABASE_URL: looks like a secret");
      expect(all).toContain("STOCKS_MIN_ORDR_USD: is not a setting");
      expect(all).toContain("STOCKS_MAX_SLIPPAGE_BPS: must be a number");
      expect(all).toContain("LOG_LEVEL: must be one of");
      expect(all).toContain("STOCKS_0X_BASE_URL: must be an https URL");
    }
  });
  it("nothing is applied when the file is invalid", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(() => applyFileConfig(write("STOCKS_MIN_ORDER_USD: 2\nNOPE: 1\n"), env)).toThrow(ConfigError);
    expect(env).toEqual({});
  });
  it("checks relations between settings and rail limits", () => {
    expect(() => applyFileConfig(write("STOCKS_MIN_ORDER_USD: 10\nSTOCKS_MAX_ORDER_USD: 5\n"), {})).toThrow(/more than STOCKS_MAX_ORDER_USD/);
    expect(() => applyFileConfig(write("RAIL_RELAY_MIN_USD: 9\nRAIL_RELAY_MAX_USD: 3\n"), {})).toThrow(/RAIL_RELAY_MAX_USD/);
    const env: NodeJS.ProcessEnv = {};
    applyFileConfig(write("RAIL_AUTORAMP_MIN_USD: 7\nSTOCKS_VENUE: demo\nPAYCREST_CURRENCIES: [NGN, KES]\nSTOCKS_BLOCK_US: false\n"), env);
    expect(env.RAIL_AUTORAMP_MIN_USD).toBe("7");
    expect(env.PAYCREST_CURRENCIES).toBe("NGN,KES");
  });
  it("allowed targets must be contract addresses", () => {
    const env: NodeJS.ProcessEnv = {};
    applyFileConfig(write("STOCKS_0X_ALLOWED_TARGETS: '0x0000000000001fF3684f28c67538d4D072C22734'\n"), env);
    expect(env.STOCKS_0X_ALLOWED_TARGETS).toBe("0x0000000000001fF3684f28c67538d4D072C22734");
    expect(() => applyFileConfig(write("STOCKS_0X_ALLOWED_TARGETS: '0x123'\n"), {})).toThrow(/contract addresses/);
  });
  it("a missing file changes nothing; a broken one is refused", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(applyFileConfig("/nonexistent/config.yaml", env)).toEqual([]);
    expect(() => applyFileConfig(write(": : :\n  - ["), env)).toThrow(ConfigError);
    expect(() => applyFileConfig(write("- a\n- b\n"), env)).toThrow(ConfigError);
    expect(env).toEqual({});
  });
  it("the committed config.yaml parses and sets only known-safe names", () => {
    const env: NodeJS.ProcessEnv = {};
    const applied = applyFileConfig(path.resolve(__dirname, "../config.yaml"), env);
    expect(applied).toContain("STOCKS_MIN_ORDER_USD");
    expect(applied.some((n) => /KEY|SECRET|TOKEN|PASSWORD/.test(n))).toBe(false);
  });
});
