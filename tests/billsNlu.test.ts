import { describe, it, expect } from "vitest";
import { parseBillsRequest } from "@/utils/billsNlu";

describe("tNGN wallet and send", () => {
  const a = "addr_test1vqnjzxptrslrpavskaz3k0amkmwamn40w7gd5eh20v9cghstuflmk";
  it("reads a send to a Cardano address", () => {
    expect(parseBillsRequest(`send 100 tngn to ${a}`)).toEqual({ intent: "transfer", amount: 100, address: a });
    expect(parseBillsRequest(`please send 2.5 tNGN to ${a}`)).toEqual({ intent: "transfer", amount: 2.5, address: a });
  });
  it("asks for the amount when missing", () => {
    expect(parseBillsRequest(`send tngn to ${a}`)).toEqual({ intent: "help" });
  });
  it("shows the wallet", () => {
    expect(parseBillsRequest("my tngn wallet")).toEqual({ intent: "wallet" });
  });
  it("tngn counts as a bill name", () => {
    expect(parseBillsRequest("buy ₦5000 of tngn")).toEqual({ intent: "buy", naira: 5000 });
  });
  it("does not touch unrelated sends", () => {
    expect(parseBillsRequest(`send 100 usdc to ${a}`)).toBeNull();
  });
});
