import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { cArray, cBytes, cMap, cUint, itemEnd, toHex, txBodyBytes, utxoCbor } from "@/services/cardano/cbor";
import { walletFromSecret } from "@/services/cardano/wallet";

const unhex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

describe("itemEnd", () => {
  it("skips integers, strings, arrays, maps and tags", () => {
    expect(itemEnd(unhex("1a000f4240"), 0)).toBe(5);
    expect(itemEnd(unhex("63616263"), 0)).toBe(4);
    expect(itemEnd(unhex("83010203"), 0)).toBe(4);
    expect(itemEnd(unhex("a201020304"), 0)).toBe(5);
    expect(itemEnd(unhex("c24101"), 0)).toBe(3);
  });
  it("skips indefinite-length arrays, maps and byte strings", () => {
    expect(itemEnd(unhex("9f0102ff"), 0)).toBe(4);
    expect(itemEnd(unhex("bf0102ff"), 0)).toBe(4);
    expect(itemEnd(unhex("5f4101420203ff"), 0)).toBe(7);
    expect(itemEnd(unhex("9f9f01ffa10102ff"), 0)).toBe(8);
  });
  it("refuses truncated input", () => {
    expect(() => itemEnd(unhex("8301"), 0)).toThrow();
  });
});

describe("transactions", () => {
  // a tx shaped like [body, witnesses, true, null] whose body uses an indefinite-length array inside
  const body = cMap([[cUint(0), cArray([cBytes(unhex("ab".repeat(32))), cUint(0)])], [cUint(2), cUint(170000)]]);
  const tx = toHex(Uint8Array.from([...cArray([body, cMap([]), unhex("f5"), unhex("f6")]).slice(0, 1), ...body, 0xa0, 0xf5, 0xf6]));
  it("finds the body bytes exactly", () => {
    expect(toHex(txBodyBytes(tx))).toBe(toHex(body));
  });
  it("signs the hash of the body, and the witness verifies", () => {
    const secret = ed25519.utils.randomPrivateKey();
    const w = walletFromSecret(secret, "preprod");
    const witness = unhex(w.signTx(tx));
    // {0: [[vkey, sig]]}: a1 00 81 82 5820 <32> 5840 <64>
    expect(witness.slice(0, 6)).toEqual(Uint8Array.from([0xa1, 0x00, 0x81, 0x82, 0x58, 0x20]));
    const vkey = witness.slice(6, 38);
    const sig = witness.slice(40, 104);
    expect(toHex(vkey)).toBe(toHex(ed25519.getPublicKey(secret)));
    expect(ed25519.verify(sig, blake2b(txBodyBytes(tx), { dkLen: 32 }), vkey)).toBe(true);
  });
  it("derives a preprod enterprise address from the key", () => {
    const w = walletFromSecret(new Uint8Array(32).fill(1), "preprod");
    expect(w.address.startsWith("addr_test1v")).toBe(true);
    expect(w.addressBytes.length).toBe(29);
    expect(walletFromSecret(new Uint8Array(32).fill(1), "mainnet").address.startsWith("addr1v")).toBe(true);
  });
});

describe("utxoCbor", () => {
  const addr = new Uint8Array(29).fill(7);
  it("encodes an ada-only output", () => {
    const hex = utxoCbor({ tx_hash: "11".repeat(32), tx_index: 1, value: "5000000" }, addr);
    // [[hash, 1], {0: addr, 1: 5000000}]
    expect(hex.startsWith("82" + "82" + "5820" + "11".repeat(32) + "01" + "a2" + "00" + "581d" + "07".repeat(29) + "01" + "1a004c4b40")).toBe(true);
  });
  it("encodes assets as [lovelace, {policy: {name: qty}}]", () => {
    const hex = utxoCbor({ tx_hash: "22".repeat(32), tx_index: 0, value: "2000000", asset_list: [{ policy_id: "aa".repeat(28), asset_name: "55534443", quantity: "7" }] }, addr);
    expect(hex).toContain("82" + "1a001e8480" + "a1" + "581c" + "aa".repeat(28) + "a1" + "4455534443" + "07");
  });
});
