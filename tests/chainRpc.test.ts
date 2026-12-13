import { describe, it, expect, vi, afterEach } from "vitest";
vi.mock("@/config", () => ({ config: { logLevel: "silent", treasury: { rpcUrl: "https://mainnet.example" } } }));
import { getReceipt } from "@/services/chainRpc";

afterEach(() => vi.unstubAllGlobals());

describe("reading a receipt", () => {
  const stub = () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { urls.push(url); return { ok: true, json: async () => ({ result: { status: "0x1", blockNumber: "0x2", logs: [] } }) }; });
    return urls;
  };
  it("uses the treasury chain by default", async () => {
    const urls = stub();
    expect((await getReceipt("0xabc"))?.success).toBe(true);
    expect(urls).toEqual(["https://mainnet.example"]);
  });
  it("uses the given chain, so testnet trades are not looked up on mainnet", async () => {
    const urls = stub();
    await getReceipt("0xabc", "https://sepolia.example");
    expect(urls).toEqual(["https://sepolia.example"]);
  });
});
