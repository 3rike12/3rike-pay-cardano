import { describe, it, expect, vi, beforeEach } from "vitest";
const cfg: any = vi.hoisted(() => ({ logLevel: "silent", privy: { enabled: true }, treasury: { address: "0x" + "ef".repeat(20) }, bills: { contract: "0x" + "ab".repeat(20), cngn: "0x" + "cd".repeat(20), caip2: "eip155:84532", rpcUrl: "x", minNgn: 100 } }));
vi.mock("@/config", () => ({ config: cfg }));
vi.mock("@/services/privyTradeSigner", () => ({ createPrivyTradeSigner: () => ({ sendTransaction: async () => ({ txHash: "0x1" }) }) }));
vi.mock("@/services/venues/prismaTradeStore", () => ({ prismaTradeStore: {} }));
vi.mock("@/db/prisma", () => ({ prisma: {} }));
vi.mock("@/services/ledger", () => ({ SYSTEM_ACCOUNTS: {}, ledger: {} }));
vi.mock("@/services/positions", () => ({ positions: {} }));
import { registerBills } from "@/services/billsSetup";
import { billsEnabled, setBills } from "@/services/bills";

beforeEach(() => { setBills(null); cfg.bills.caip2 = "eip155:84532"; cfg.bills.contract = "0x" + "ab".repeat(20); });

describe("registering the naira T-bills", () => {
  it("is off with nothing configured", () => { cfg.bills.contract = ""; cfg.bills.cngn = ""; expect(registerBills()).toBe(false); cfg.bills.cngn = "0x" + "cd".repeat(20); });
  it("is off with only one of the two contracts", () => { cfg.bills.contract = ""; expect(registerBills()).toBe(false); expect(billsEnabled()).toBe(false); });
  it("never runs on any chain but Base Sepolia", () => { cfg.bills.caip2 = "eip155:8453"; expect(registerBills()).toBe(false); expect(billsEnabled()).toBe(false); });
  it("turns on when both contracts are set on Base Sepolia", () => { expect(registerBills()).toBe(true); expect(billsEnabled()).toBe(true); });
});
