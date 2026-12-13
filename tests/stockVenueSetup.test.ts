import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", stocks: { venue: { kind: "demo" } } }));
vi.mock("@/config", () => ({ config: cfg }));

import { registerConfiguredVenue } from "@/services/stockVenueSetup";
import { getStockVenue, setStockVenue } from "@/services/stockVenue";

beforeEach(() => {
  setStockVenue(null);
  cfg.stocks.venue = { kind: "demo" };
});

describe("registerConfiguredVenue", () => {
  it("registers the demo venue", () => {
    expect(registerConfiguredVenue()).toBe(true);
    expect(getStockVenue()).not.toBeNull();
  });

  it("stays off, quietly, when no venue is chosen", () => {
    cfg.stocks.venue.kind = "";
    expect(registerConfiguredVenue()).toBe(false);
    expect(getStockVenue()).toBeNull();
  });

  it("stays off for a venue it does not know, including the removed 0x one", () => {
    for (const kind of ["somewhere-else", "0x"]) {
      cfg.stocks.venue.kind = kind;
      expect(registerConfiguredVenue()).toBe(false);
      expect(getStockVenue()).toBeNull();
    }
  });
});
