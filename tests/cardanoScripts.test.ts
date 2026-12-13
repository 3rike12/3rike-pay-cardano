import { describe, expect, it } from "vitest";
import { bech32 } from "@scure/base";
import fs from "node:fs";
import path from "node:path";
import { loanAddress, purseAddress, SCRIPT_HASHES } from "@/services/cardano/scripts";

describe("script addresses", () => {
  it("are enterprise script addresses built from the blueprint's hashes", () => {
    const d = bech32.decode(purseAddress("preprod") as `${string}1${string}`, 200);
    expect(d.prefix).toBe("addr_test");
    const bytes = Buffer.from(bech32.fromWords(d.words));
    expect(bytes[0]).toBe(0x70);
    expect(bytes.length).toBe(29);
    expect(bytes.slice(1).toString("hex")).toBe("8bcc673d7331df0f03e9b457394d8cbb291d59ace33fca0f09f7b566");
  });
  it("differ per script and per network", () => {
    expect(purseAddress("preprod")).not.toBe(loanAddress("preprod"));
    expect(purseAddress("mainnet").startsWith("addr1w")).toBe(true);
    expect(purseAddress("preprod").startsWith("addr_test1w")).toBe(true);
  });
  it("hashes match the compiled blueprint (rebuild cardano/ and update scripts.ts if this fails)", () => {
    const bp = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../cardano/plutus.json"), "utf8"));
    for (const [title, hash] of Object.entries(SCRIPT_HASHES)) expect(bp.validators.find((v: any) => v.title === title).hash).toBe(hash);
  });
});
