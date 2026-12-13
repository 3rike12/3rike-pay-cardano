import { describe, it, expect, vi } from "vitest";

const cfg: any = vi.hoisted(() => ({
  logLevel: "silent",
  builderCode: "",
  privy: { appId: "app", appSecret: "secret", authorizationKey: "wallet-auth:KEY123", walletId: "wallet-1", sponsorGas: false },
}));
vi.mock("@/config", () => ({ config: cfg }));

import { builderSuffix, withBuilderCode } from "@/services/builderCode";
import { createPrivyTradeSigner } from "@/services/privyTradeSigner";
import { encodeApprove } from "@/services/venues/zeroEx";

describe("Base Builder Code suffix (ERC-8021)", () => {
  it("matches the vectors from Base's docs and its ox library, byte for byte", () => {
    expect("0x" + builderSuffix("bc_b7k3p9da")).toBe("0x62635f62376b33703964610b0080218021802180218021802180218021");
    expect("0x" + builderSuffix("baseapp")).toBe("0x62617365617070070080218021802180218021802180218021");
  });

  it("ends with the 16-byte marker, preceded by schema 0 and the code's length", () => {
    const s = builderSuffix("bc_b7k3p9da")!;
    expect(s.endsWith("80218021802180218021802180218021")).toBe(true);
    expect(s.slice(-34, -32)).toBe("00");
    expect(s.slice(-36, -34)).toBe("0b");
  });

  it("is nothing for a missing or invalid code", () => {
    for (const c of ["", undefined, null, "  ", "ab", "has space", "bad!code"]) expect(builderSuffix(c as any)).toBeNull();
  });

  it("goes on the end of calldata, once", () => {
    const data = "0xa9059cbb" + "11".repeat(64);
    const out = withBuilderCode(data, "bc_b7k3p9da");
    expect(out.startsWith(data)).toBe(true);
    expect(out.endsWith("80218021802180218021802180218021")).toBe(true);
    expect(withBuilderCode(out, "bc_b7k3p9da")).toBe(out);
  });

  it("leaves calldata alone when no code is set", () => {
    expect(withBuilderCode("0xabcd", "")).toBe("0xabcd");
  });
});

describe("the treasury signer", () => {
  const HOLDER = "0x" + "a".repeat(40);
  const TOKEN = "0x" + "b".repeat(40);
  const sendTransaction = vi.fn(async () => ({ hash: "0xhash" }));
  const client: any = { wallets: () => ({ ethereum: () => ({ sendTransaction }) }) };
  const signer = () => createPrivyTradeSigner({ allowedTargets: [HOLDER], client });

  it("tags a swap and an approval with our code, and still checks the original call against the allowlist", async () => {
    cfg.builderCode = "bc_b7k3p9da";
    sendTransaction.mockClear();
    await signer().sendTransaction({ to: HOLDER, data: "0xdeadbeef", idempotencyKey: "k1" });
    const approve = encodeApprove(HOLDER, 5n);
    await signer().sendTransaction({ to: TOKEN, data: approve, idempotencyKey: "k2" });
    const sent = (sendTransaction.mock.calls as any[]).map((c) => c[1].params.transaction.data as string);
    expect(sent[0]).toBe("0xdeadbeef" + builderSuffix("bc_b7k3p9da"));
    expect(sent[1]).toBe(approve + builderSuffix("bc_b7k3p9da"));
    // The allowlist still looks at what the call really is: an approval to a stranger is refused, code or no code.
    await expect(signer().sendTransaction({ to: TOKEN, data: encodeApprove("0x" + "e".repeat(40), 5n), idempotencyKey: "k3" })).rejects.toThrow("not on the allowlist");
    cfg.builderCode = "";
  });

  it("sends calldata untouched when no code is set", async () => {
    cfg.builderCode = "";
    sendTransaction.mockClear();
    await signer().sendTransaction({ to: HOLDER, data: "0xdeadbeef", idempotencyKey: "k4" });
    expect((sendTransaction.mock.calls as any[])[0][1].params.transaction.data).toBe("0xdeadbeef");
  });
});
