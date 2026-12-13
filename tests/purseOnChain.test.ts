import { describe, it, expect, afterEach } from "vitest";
import { koboToUnits, chainEnabled, explorerUrl, USDCX, USDM, assetFor } from "@/services/purseOnChain";

afterEach(() => { delete process.env.CARDANO_NGN_PER_USD; delete process.env.CARDANO_NETWORK; });

describe("purse on chain", () => {
  it("sizes naira in kobo as 6-decimal dollars", () => {
    expect(koboToUnits(150_000_000n)).toBe(1_000_000n * 1_000n); // 1,500,000 naira at 1500 = 1000 USD
    process.env.CARDANO_NGN_PER_USD = "1000";
    expect(koboToUnits(100_000n)).toBe(1_000_000n); // 1000 naira = 1 USD
  });
  it("is off without keys, so the test-naira flow is untouched", () => {
    expect(chainEnabled()).toBe(false);
  });
  it("knows USDCx on both networks and nothing else", () => {
    expect(USDCX.mainnet.endsWith("5553444378")).toBe(true);
    expect(USDCX.preprod.endsWith("5553444378")).toBe(true);
  });
  it("holds test ADA only on the testnet and only when asked", () => {
    expect(assetFor("preprod", "ada")).toBe("lovelace");
    expect(assetFor("preprod", "ADA")).toBe("lovelace");
    expect(assetFor("preprod", "usdcx")).toBe(USDCX.preprod);
    expect(assetFor("preprod")).toBe("lovelace"); // no USDM on preprod
    expect(assetFor("mainnet")).toBe(USDM.mainnet);
    expect(assetFor("mainnet", "usdcx")).toBe(USDCX.mainnet);
    expect(assetFor("mainnet", "ada")).toBe(USDM.mainnet); // never ADA on mainnet
  });
  it("links to the right explorer", () => {
    expect(explorerUrl("ab")).toBe("https://preprod.cardanoscan.io/transaction/ab");
    process.env.CARDANO_NETWORK = "mainnet";
    expect(explorerUrl("ab")).toBe("https://cardanoscan.io/transaction/ab");
  });
});
