import { describe, expect, it } from "vitest";
import { bech32 } from "@scure/base";
import { decodeFunctionData, parseAbi } from "viem";
import { buildDeposit, cardanoRecipient, CARDANO_DOMAIN, XRESERVE } from "@/services/xreserve";

const pay = Buffer.alloc(28, 0xab);
const stake = Buffer.alloc(28, 0xcd);
const addr = (header: number, ...parts: Buffer[]) =>
  bech32.encode("addr_test", bech32.toWords(Uint8Array.from([header, ...Buffer.concat(parts)])), 200);

describe("cardanoRecipient", () => {
  it("enterprise key address: tag 1, no hook data", () => {
    const r = cardanoRecipient(addr(0x60, pay));
    expect(r.remoteRecipient).toBe("0x00000001" + "ab".repeat(28));
    expect(r.hookData).toBe("0x");
  });
  it("script payment credential uses tag 2", () => {
    expect(cardanoRecipient(addr(0x70, pay)).remoteRecipient.startsWith("0x00000002")).toBe(true);
  });
  it("base address carries its staking credential in the hook data", () => {
    const r = cardanoRecipient(addr(0x00, pay, stake));
    expect(r.remoteRecipient).toBe("0x00000001" + "ab".repeat(28));
    const h = r.hookData.slice(2);
    expect(h.length / 2).toBe(95);
    expect(h.slice(0, 132)).toBe("00".repeat(66));
    expect(h.slice(132, 134)).toBe("01");
    expect(h.slice(134)).toBe("cd".repeat(28));
  });
  it("rejects things that are not Cardano payment addresses", () => {
    expect(() => cardanoRecipient("0x" + "1".repeat(40))).toThrow(/not a Cardano/);
    expect(() => cardanoRecipient(bech32.encode("stake_test", bech32.toWords(Uint8Array.from([0xe0, ...pay])), 200))).toThrow(/payment address/);
  });
});

describe("buildDeposit", () => {
  const abi = parseAbi(["function depositToRemote(uint256 value, uint32 remoteDomain, bytes32 remoteRecipient, address localToken, uint256 maxFee, bytes hookData)"]);
  it("approves xReserve, then deposits to the Cardano domain", () => {
    const d = buildDeposit({ network: "testnet", usdcUnits: 5_000_000n, cardanoAddress: addr(0x60, pay) });
    expect(d.approve.to).toBe(XRESERVE.testnet.usdc);
    expect(d.deposit.to).toBe(XRESERVE.testnet.xReserve);
    const call = decodeFunctionData({ abi, data: d.deposit.data });
    expect(call.args?.[0]).toBe(5_000_000n);
    expect(call.args?.[1]).toBe(CARDANO_DOMAIN);
    expect(call.args?.[2]).toBe("0x00000001" + "ab".repeat(28));
  });
  it("refuses a zero amount", () => {
    expect(() => buildDeposit({ network: "testnet", usdcUnits: 0n, cardanoAddress: addr(0x60, pay) })).toThrow();
  });
});
