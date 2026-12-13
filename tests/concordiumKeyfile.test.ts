import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const { buildKeyFile, publicKeyHex } = createRequire(import.meta.url)("../scripts/concordium-keyfile.js");

// RFC 8032, test 1: the public key that belongs to this secret key.
const SECRET = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const PUBLIC = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const ADDRESS = "3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G";

describe("concordium key file builder", () => {
  it("derives the public key correctly (RFC 8032 vector)", () => {
    expect(publicKeyHex(SECRET)).toBe(PUBLIC);
  });
  it("builds the shape the verifier reads", () => {
    expect(buildKeyFile(`0x${SECRET.toUpperCase()}\n`, ` ${ADDRESS} `)).toEqual({
      accountKeys: { keys: { 0: { keys: { 0: { signKey: SECRET, verifyKey: PUBLIC } }, threshold: 1 } }, threshold: 1 },
      address: ADDRESS,
    });
  });
  it("refuses a bad key or address without echoing them", () => {
    expect(() => buildKeyFile("abc", ADDRESS)).toThrow(/64 hexadecimal/);
    expect(() => buildKeyFile(SECRET, "nope")).toThrow(/address/);
    try { buildKeyFile("secret-value-123", ADDRESS); } catch (e: any) { expect(e.message).not.toContain("secret-value-123"); }
  });
});
