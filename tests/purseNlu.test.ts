import { describe, expect, it } from "vitest";
import { parsePurseRequest, parseProposalAnswer } from "@/utils/purseNlu";

describe("purse requests", () => {
  it("creates a purse with a name, people and a share", () => {
    expect(parsePurseRequest("create a purse called Trip with +2348012345678, 08098765432, 5000 each")).toEqual({
      intent: "create", name: "Trip", phones: ["+2348012345678", "08098765432"], naira: 5000,
    });
  });
  it("needs people and an amount", () => {
    expect(parsePurseRequest("create a purse called Trip")).toEqual({ intent: "help" });
    expect(parsePurseRequest("create a purse with 08012345678")).toEqual({ intent: "help" });
  });
  it("approves and declines, with or without a name", () => {
    expect(parsePurseRequest("approve purse Trip")).toEqual({ intent: "approve", name: "Trip" });
    expect(parsePurseRequest("approve purse")).toEqual({ intent: "approve", name: undefined });
    expect(parsePurseRequest("decline purse Trip")).toEqual({ intent: "decline", name: "Trip" });
  });
  it("lists and cancels", () => {
    expect(parsePurseRequest("my purses")).toEqual({ intent: "list" });
    expect(parsePurseRequest("cancel purse Trip")).toEqual({ intent: "cancel", name: "Trip" });
  });
  it("ignores anything that does not name a purse", () => {
    for (const t of ["hello", "approve", "my balance", "buy ₦5000 of tbills", "/start"]) expect(parsePurseRequest(t)).toBeNull();
  });
  it("sends to a person, a wallet, or out to cash", () => {
    expect(parsePurseRequest("send 2000 from purse Trip to +2348012345678")).toEqual({ intent: "send", name: "Trip", naira: 2000, to: { kind: "member", phone: "+2348012345678" } });
    expect(parsePurseRequest("send ₦1,500 from purse Trip to wallet addr_test1vqnjzxptrslrpavskaz3k0amkmwamn40w7gd5eh20v9cghstuflmk")).toMatchObject({ intent: "send", naira: 1500, to: { kind: "wallet" } });
    expect(parsePurseRequest("cash out 3000 from purse Trip")).toEqual({ intent: "send", name: "Trip", naira: 3000, to: { kind: "fiat" } });
    expect(parsePurseRequest("send 2000 from purse Trip")).toEqual({ intent: "help" });
  });
  it("borrows and repays", () => {
    expect(parsePurseRequest("borrow 2000 from purse Trip")).toEqual({ intent: "borrow", name: "Trip", naira: 2000 });
    expect(parsePurseRequest("repay purse loan Trip")).toEqual({ intent: "repay", name: "Trip" });
  });
  it("answers a proposal by its code", () => {
    expect(parseProposalAnswer("approve P4821")).toEqual({ code: "P4821", approve: true });
    expect(parseProposalAnswer("reject p4821")).toEqual({ code: "P4821", approve: false });
    expect(parseProposalAnswer("approve purse Trip")).toBeNull();
    expect(parseProposalAnswer("approve P12")).toBeNull();
  });
  it("understands claiming an overdue loan", () => {
    expect(parsePurseRequest("claim overdue loan from purse Trip")).toMatchObject({ intent: "claim" });
    expect(parsePurseRequest("take the collateral from purse Trip")).toMatchObject({ intent: "claim" });
  });
  it("understands what people call a shared fund", () => {
    expect(parsePurseRequest("I also want to create a locked multi wallet")).toMatchObject({ intent: "help" });
    expect(parsePurseRequest("create a multisig wallet")).toMatchObject({ intent: "help" });
    expect(parsePurseRequest("create a shared wallet called Trip with +2348012345678, +2348098765432, 5000 each")).toMatchObject({ intent: "create", name: "Trip" });
    expect(parsePurseRequest("my multi wallets")).toMatchObject({ intent: "list" });
  });
  it("leaves a plain wallet alone", () => {
    expect(parsePurseRequest("my tngn wallet")).toBeNull();
    expect(parsePurseRequest("send 100 tngn to wallet addr_test1abcdefghijklmnopqrstuvwxyz")).toBeNull();
    expect(parsePurseRequest("create a wallet")).toBeNull();
  });
});
