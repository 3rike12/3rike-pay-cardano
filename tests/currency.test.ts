import { describe, it, expect } from "vitest";
import { currencyForCountry, MERCHANT_CURRENCIES } from "@/utils/helpers";

describe("currencyForCountry", () => {
  it("maps the three supported countries", () => {
    expect(currencyForCountry("KE")).toBe("KES");
    expect(currencyForCountry("tz")).toBe("TZS");
    expect(currencyForCountry("NG")).toBe("NGN");
  });

  it("falls back to naira for anything else", () => {
    expect(currencyForCountry("RW")).toBe("NGN");
    expect(currencyForCountry(null)).toBe("NGN");
    expect(currencyForCountry(undefined)).toBe("NGN");
  });

  it("offers exactly three choices, which fit one WhatsApp button row", () => {
    expect(MERCHANT_CURRENCIES.map((c) => c.code)).toEqual(["KES", "TZS", "NGN"]);
  });
});
