import { describe, expect, it, vi } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import { walletFromSecret } from "@/services/cardano/wallet";
import { cArray, cBytes, cMap, cUint, toHex } from "@/services/cardano/cbor";
import { getMarket, listMarkets, supply, walletUtxos } from "@/services/liqwid";

const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) }) as any;
const markets = { liqwid: { data: { markets: { results: [
  { id: "USDCx", displayName: "USDCx", supplyAPY: 0.0345, borrowAPY: 0.06, delisting: false, private: false, asset: { decimals: 6 } },
  { id: "Ada", displayName: "ADA", supplyAPY: 0.0424, borrowAPY: 0.07, delisting: false, private: false, asset: { decimals: 6 } },
] } } } };

describe("Liqwid markets", () => {
  it("turns the API's decimals into percentages and finds a market by id", async () => {
    const fetchImpl = vi.fn(async () => ok(markets));
    const all = await listMarkets({ fetchImpl: fetchImpl as any });
    expect(all[0]).toMatchObject({ id: "USDCx", supplyApyPercent: 3.45, decimals: 6 });
    expect((await getMarket("usdcx", { fetchImpl: fetchImpl as any }))?.name).toBe("USDCx");
    expect(await getMarket("nope", { fetchImpl: fetchImpl as any })).toBeNull();
    expect((fetchImpl.mock.calls[0] as any)[1].headers["X-App-Source"]).toBe("3rike-pay");
  });
  it("surfaces an API error", async () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ errors: [{ message: "bad market" }] }) }) as any);
    await expect(listMarkets({ fetchImpl: f as any })).rejects.toThrow(/bad market/);
  });
});

describe("Liqwid supply", () => {
  const wallet = walletFromSecret(new Uint8Array(32).fill(3), "preprod");
  const body = cMap([[cUint(0), cArray([cBytes(new Uint8Array(32).fill(1)), cUint(0)])], [cUint(2), cUint(200000)]]);
  const tx = toHex(Uint8Array.from([0x84, ...body, 0xa0, 0xf5, 0xf6]));

  it("asks Liqwid to build it, signs the body, and submits the witness", async () => {
    const calls: any[] = [];
    const fetchImpl = vi.fn(async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      calls.push(b);
      return b.query.includes("supply(") ? ok({ liqwid: { transactions: { supply: { cbor: tx } } } }) : ok({ submitTransaction: "txid123" });
    });
    const r = await supply({ marketId: "Ada", amount: 10_000_000n, wallet, utxos: ["82aa"], fetchImpl: fetchImpl as any });
    expect(r).toBe("txid123");
    expect(calls[0].variables.input).toMatchObject({ marketId: "Ada", amount: 10_000_000, address: wallet.address, utxos: ["82aa"] });
    const witness = calls[1].variables.input.signature as string;
    expect(calls[1].variables.input.transaction).toBe(tx);
    expect(witness.startsWith("a10081825820")).toBe(true);
    expect(ed25519.getPublicKey(new Uint8Array(32).fill(3)).length).toBe(32);
  });
  it("refuses a zero amount", async () => {
    await expect(supply({ marketId: "Ada", amount: 0n, wallet, utxos: [] })).rejects.toThrow(/more than zero/);
  });
});

describe("walletUtxos", () => {
  it("encodes plain outputs and skips ones with datums or scripts", async () => {
    const rows = [{ utxo_set: [
      { tx_hash: "aa".repeat(32), tx_index: 0, value: "5000000", asset_list: [], inline_datum: null, datum_hash: null, reference_script: null },
      { tx_hash: "bb".repeat(32), tx_index: 1, value: "5000000", asset_list: [], inline_datum: { bytes: "00" }, datum_hash: null, reference_script: null },
    ] }];
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => rows }) as any);
    const out = await walletUtxos("addr_test1x", { fetchImpl: f as any }, new Uint8Array(29).fill(9));
    expect(out.length).toBe(1);
    expect(out[0].startsWith("8282" + "5820" + "aa".repeat(32))).toBe(true);
  });
});
