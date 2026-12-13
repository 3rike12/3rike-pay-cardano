import { describe, it, expect, vi } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent" } }));

import { createTBillVenue } from "@/services/venues/tbill";
import type { VenueTradeRow } from "@/services/venues/zeroEx";

const TBILL = "0x" + "ab".repeat(20);
const USDC = "0x" + "cd".repeat(20);
const TREASURY = "0x" + "ef".repeat(20);
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (a: string) => "0x" + "0".repeat(24) + a.replace("0x", "");
const ZERO = "0x" + "00".repeat(20);
const amt = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
const log = (token: string, from: string, to: string, n: bigint) => ({ address: token, topics: [TOPIC, pad(from), pad(to)], data: amt(n) });
const token = { address: TBILL, decimals: 6 };
const NAV = 1_020_000n; // 1.02 USDC per token

function setup(opts: { nav?: bigint; receipt?: (tx: string, kind: string) => any } = {}) {
  const rows = new Map<string, VenueTradeRow>();
  const sent: Array<{ to: string; data: string; key: string }> = [];
  const kinds = new Map<string, string>();
  const venue = createTBillVenue({
    contract: TBILL, usdc: USDC, treasury: TREASURY, maxBuyUsdcUnits: 1_000_000_000n,
    readNav: async () => opts.nav ?? NAV,
    signer: {
      async sendTransaction(p) {
        const txHash = "0x" + (sent.length + 1).toString(16).padStart(64, "0");
        sent.push({ to: p.to, data: p.data, key: p.idempotencyKey });
        kinds.set(txHash, p.idempotencyKey.split(":").pop()!);
        return { txHash };
      },
    },
    store: {
      async find(r) { return rows.get(r) ?? null; },
      async create(row) { const v = { ...row, txHash: null, state: "submitted", failure: null } as VenueTradeRow; rows.set(row.reference, v); return v; },
      async update(r, d) { Object.assign(rows.get(r)!, d); },
    },
    getReceipt: async (tx) => (opts.receipt ? opts.receipt(tx, kinds.get(tx)!) : { success: true, blockNumber: 1, logs: kinds.get(tx) === "buy"
      ? [log(USDC, TREASURY, TBILL, 10_000_000n), log(TBILL, ZERO, TREASURY, 9_803_921n)]
      : kinds.get(tx) === "sell" ? [log(TBILL, TREASURY, ZERO, 5_000_000n), log(USDC, TBILL, TREASURY, 5_100_000n)] : [] }),
    sleep: async () => {}, confirmTimeoutMs: 10,
  });
  return { venue, sent, rows };
}

describe("T-bill venue", () => {
  it("quotes at the contract's price, with no price impact", async () => {
    const { venue } = setup();
    expect(await venue.quoteBuy(token, 10_000_000n)).toEqual({ tokenUnits: 9_803_921n, priceImpactBps: 0 });
    expect(await venue.quoteSell(token, 5_000_000n)).toEqual({ usdcUnits: 5_100_000n, priceImpactBps: 0 });
  });

  it("buy: approves exactly the USDC to the contract, then buys, and reports what moved", async () => {
    const { venue, sent } = setup();
    const r = await venue.buy({ reference: "o1", token, usdcUnits: 10_000_000n, minTokenUnits: 9_700_000n });
    expect(r).toMatchObject({ status: "filled", tokenUnits: 9_803_921n, usdcUnits: 10_000_000n });
    expect(sent.map((s) => s.to)).toEqual([USDC, TBILL]);
    expect(sent[0].data.startsWith("0x095ea7b3")).toBe(true);
    expect(sent[0].data.toLowerCase()).toContain(TBILL.slice(2));
    expect(BigInt("0x" + sent[0].data.slice(-64))).toBe(10_000_000n);
  });

  it("sell: one redeem call, USDC comes back", async () => {
    const { venue, sent } = setup();
    const r = await venue.sell({ reference: "o2", token, tokenUnits: 5_000_000n, minUsdcUnits: 5_000_000n });
    expect(r).toMatchObject({ status: "filled", tokenUnits: 5_000_000n, usdcUnits: 5_100_000n });
    expect(sent.map((s) => s.to)).toEqual([TBILL]);
  });

  it("the same reference twice trades once", async () => {
    const { venue, sent } = setup();
    await venue.buy({ reference: "o3", token, usdcUnits: 10_000_000n, minTokenUnits: 1n });
    await venue.buy({ reference: "o3", token, usdcUnits: 10_000_000n, minTokenUnits: 1n });
    expect(sent).toHaveLength(2); // approve + buy, once
  });

  it("refuses when the price is below the floor, and sends nothing", async () => {
    const { venue, sent } = setup({ nav: 1_200_000n });
    const r = await venue.buy({ reference: "o4", token, usdcUnits: 10_000_000n, minTokenUnits: 9_700_000n });
    expect(r.status).toBe("rejected");
    expect(sent).toHaveLength(0);
  });

  it("a reverted trade is a refusal; not yet mined is an error (never a refusal)", async () => {
    const reverted = setup({ receipt: (_t, k) => ({ success: k !== "buy", blockNumber: 1, logs: [] }) });
    expect((await reverted.venue.buy({ reference: "o5", token, usdcUnits: 10_000_000n, minTokenUnits: 1n })).status).toBe("rejected");
    const pending = setup({ receipt: () => null });
    await expect(pending.venue.buy({ reference: "o6", token, usdcUnits: 10_000_000n, minTokenUnits: 1n })).rejects.toThrow();
  });

  it("refuses any other token", async () => {
    const { venue } = setup();
    await expect(venue.quoteBuy({ address: "0x" + "11".repeat(20), decimals: 8 }, 1n)).rejects.toThrow();
  });

  it("status reads the receipt", async () => {
    const { venue } = setup();
    await venue.buy({ reference: "o7", token, usdcUnits: 10_000_000n, minTokenUnits: 1n });
    expect(await venue.status("o7")).toMatchObject({ state: "filled", tokenUnits: 9_803_921n });
    expect(await venue.status("nope")).toEqual({ state: "not_found" });
  });
});
