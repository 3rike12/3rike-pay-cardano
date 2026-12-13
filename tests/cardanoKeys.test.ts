import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { deriveUserKey } from "@/services/cardano/keys";
import { PURSE_SCRIPT_CODE } from "@/services/cardano/purseScript";

const master = "11".repeat(32);

describe("per-user Cardano keys", () => {
  it("are stable for one user and different between users", () => {
    expect(deriveUserKey(master, "2348000000001")).toEqual(deriveUserKey(master, "2348000000001"));
    expect(deriveUserKey(master, "2348000000001").keyHash).not.toEqual(deriveUserKey(master, "2348000000002").keyHash);
  });
  it("depend on the master secret", () => {
    expect(deriveUserKey(master, "a").keyHash).not.toEqual(deriveUserKey("22".repeat(32), "a").keyHash);
  });
  it("give a 28-byte key hash and a bech32 secret key", () => {
    const k = deriveUserKey(master, "a");
    expect(k.keyHash).toMatch(/^[0-9a-f]{56}$/);
    expect(k.sk.startsWith("ed25519_sk1")).toBe(true);
  });
});

describe("embedded purse script", () => {
  it("matches the compiled blueprint", () => {
    const bp = JSON.parse(fs.readFileSync(path.join(__dirname, "../cardano/plutus.json"), "utf8"));
    expect(PURSE_SCRIPT_CODE).toBe(bp.validators.find((v: any) => v.title === "purse.purse.spend").compiledCode);
  });
});
