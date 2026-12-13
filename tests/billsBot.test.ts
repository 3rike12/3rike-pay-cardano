import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "silent", bills: { minNgn: 100, ltvPercent: 50, loanRatePercent: 12, contract: "", cngn: "", caip2: "eip155:84532", rpcUrl: "x" }, privy: { enabled: true }, treasury: { address: "0x" + "ef".repeat(20) } }));
vi.mock("@/config", () => ({ config: cfg }));
const svc = vi.hoisted(() => ({ on: true, calls: [] as any[], fn: (name: string, ret: any) => (...a: any[]) => { svc.calls.push([name, ...a]); return typeof ret === "function" ? ret(...a) : ret; } }));
vi.mock("@/services/bills", () => ({
  billsEnabled: () => svc.on,
  buyBills: (...a: any[]) => svc.fn("buy", { state: "filled", naira: 1000, units: 950_000_000n })(...a),
  sellBills: (...a: any[]) => svc.fn("sell", { state: "filled", naira: 1050, units: 0n })(...a),
  borrow: (...a: any[]) => svc.fn("borrow", { principal: 500, collateralUnits: 900_000_000n })(...a),
  repay: (...a: any[]) => svc.fn("repay", { owed: 505, collateralUnits: 900_000_000n })(...a),
  holdings: async () => ({ units: 1_000_000_000n, value: 1050 }),
  billPrice: async () => 1.05,
  openLoans: async () => [],
  faucet: async () => 100000,
  testNaira: async () => 5000,
  borrowLimit: async () => 525,
}));

import { parseBillsRequest } from "@/utils/billsNlu";
import { createBillsBot } from "@/bot/bills";

describe("what people say about T-bills", () => {
  const cases: Array<[string, any]> = [
    ["buy ₦5000 of tbills", { intent: "buy", naira: 5000 }],
    ["invest 5k in t-bills", { intent: "buy", naira: 5000 }],
    ["put 20,000 naira in treasury bills", { intent: "buy", naira: 20000 }],
    ["buy 2000 naira ngn bills", { intent: "buy", naira: 2000 }],
    ["my tbills", { intent: "holdings" }],
    ["show my treasury bills", { intent: "holdings" }],
    ["sell my tbills", { intent: "sell" }],
    ["cash out ₦1000 of my t-bills", { intent: "sell", naira: 1000 }],
    ["borrow ₦2000 against my tbills", { intent: "borrow", naira: 2000 }],
    ["borrow 5k against my bills", { intent: "borrow", naira: 5000 }],
    ["my loan", { intent: "loans" }],
    ["repay my loan", { intent: "repay" }],
    ["pay back my bill loan", { intent: "repay" }],
    ["tbills", { intent: "holdings" }],
    ["get test naira", { intent: "faucet" }],
    ["test naira", { intent: "faucet" }],
    ["faucet", { intent: "faucet" }],
  ];
  for (const [text, want] of cases) it(text, () => expect(parseBillsRequest(text)).toEqual(want));

  it("leaves everything else alone, including ordinary bills", () => {
    for (const t of ["pay my electricity bill", "buy $10 of tesla", "my stocks", "borrow 5000", "send 5000 to ada", "buy airtime 500", "hi", "my bills", "how much is my bill"]) expect(parseBillsRequest(t)).toBeNull();
  });
});

describe("the bills bot", () => {
  const sent: string[] = [];
  const bot = () => createBillsBot({ send: async (_p, t) => { sent.push(t); } });
  beforeEach(() => { sent.length = 0; svc.calls.length = 0; svc.on = true; });

  it("is silent when bills are off, so the stock bot carries on", async () => {
    svc.on = false;
    expect(await bot().tryHandle("234", { id: "u1" }, "buy ₦5000 of tbills")).toBe(false);
    expect(sent).toHaveLength(0);
  });
  it("ignores messages that are not about bills", async () => {
    expect(await bot().tryHandle("234", { id: "u1" }, "buy $10 of tesla")).toBe(false);
  });
  it("buys and says what happened", async () => {
    expect(await bot().tryHandle("234", { id: "u1" }, "buy ₦1000 of tbills")).toBe(true);
    expect(svc.calls[0]).toMatchObject(["buy", { userId: "u1", naira: 1000 }]);
    expect(sent[0]).toMatch(/Bought 950 naira T-bills/);
    expect(sent[0]).toMatch(/Test mode/);
    expect(sent[0]).toMatch(/test ₦1,000.00/);
  });
  it("shows holdings with the borrow limit", async () => {
    await bot().tryHandle("234", { id: "u1" }, "my tbills");
    expect(sent[0]).toMatch(/1,000 bills/);
    expect(sent[0]).toMatch(/borrow up to test ₦525.00/);
  });
  it("gives test naira from the faucet and says it is a test", async () => {
    await bot().tryHandle("234", { id: "u1" }, "get test naira");
    expect(sent[0]).toMatch(/Test mode/);
    expect(sent[0]).toMatch(/test ₦100,000.00/);
  });
  it("shows a refusal as it is", async () => {
    const { OrderRefused } = await import("@/services/orderErrors");
    svc.fn = () => () => { throw new OrderRefused("You can borrow up to 525.00 naira against your bills."); };
    await bot().tryHandle("234", { id: "u1" }, "borrow ₦9000 against my tbills");
    expect(sent[0]).toMatch(/up to 525/);
  });
});
