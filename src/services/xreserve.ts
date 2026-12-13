import { bech32 } from "@scure/base";
import { encodeFunctionData, parseAbi, type Hex } from "viem";

// ============================================
// Circle xReserve: USDC on an EVM chain in, USDCx on Cardano out.
//
// A deposit is one call: xReserve.depositToRemote(value, remoteDomain, remoteRecipient, localToken, maxFee, hookData),
// after the USDC token approves xReserve. The Cardano recipient is a bytes32: a 4-byte tag (1 = key credential,
// 2 = script credential) then the 28-byte payment credential of the address. A base address also carries its staking
// credential in hookData; an enterprise address uses 0x. (From Circle's docs; check against a real preprod deposit.)
//
// Source chains are Ethereum (and Arc), not Base: on testnet that is Ethereum Sepolia.
// ============================================

export const CARDANO_DOMAIN = 10004;

export const XRESERVE = {
  /** Ethereum Sepolia and Arc Testnet. */
  testnet: { xReserve: "0x008888878f94C0d87defdf0B07f46B93C1934442", usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" },
  mainnet: { xReserve: "0x8888888199b2Df864bf678259607d6D5EBb4e3Ce", usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
} as const;

/** USDCx asset ids on Cardano (policy id + asset name). */
export const USDCX_ASSET = {
  preprod: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf665553444378",
  mainnet: "1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e345553444378",
} as const;

const ABI = parseAbi([
  "function approve(address spender, uint256 value) returns (bool)",
  "function depositToRemote(uint256 value, uint32 remoteDomain, bytes32 remoteRecipient, address localToken, uint256 maxFee, bytes hookData) returns ()",
]);

const hex = (b: Uint8Array) => ("0x" + Buffer.from(b).toString("hex")) as Hex;

export interface CardanoRecipient {
  /** bytes32: 4-byte tag + 28-byte payment credential. */
  remoteRecipient: Hex;
  /** 0x for an enterprise address; for a base address, the staking credential. */
  hookData: Hex;
}

/** Turn a Cardano address (addr1... / addr_test1...) into what xReserve needs. Throws on anything else. */
export function cardanoRecipient(address: string): CardanoRecipient {
  let bytes: Uint8Array;
  let prefix: string;
  try {
    const d = bech32.decodeUnsafe(address, 200);
    if (!d) throw new Error();
    prefix = d.prefix;
    bytes = Uint8Array.from(bech32.fromWords(d.words));
  } catch {
    throw new Error("That is not a Cardano address");
  }
  if (prefix !== "addr" && prefix !== "addr_test") throw new Error("Use a Cardano payment address (addr1... or addr_test1...)");
  const type = bytes[0] >> 4;
  // 0-3 base (payment key/script, stake key/script); 6-7 enterprise (key/script)
  const paymentScript = type === 1 || type === 3 || type === 7;
  const isBase = type >= 0 && type <= 3;
  const isEnterprise = type === 6 || type === 7;
  if (!isBase && !isEnterprise) throw new Error("This kind of Cardano address is not supported");
  if (bytes.length < (isBase ? 57 : 29)) throw new Error("That Cardano address is too short");
  const payment = bytes.slice(1, 29);
  const tag = new Uint8Array(4);
  tag[3] = paymentScript ? 2 : 1;
  const remoteRecipient = hex(new Uint8Array([...tag, ...payment]));
  if (isEnterprise) return { remoteRecipient, hookData: "0x" };
  const stakeScript = type === 2 || type === 3;
  const stake = bytes.slice(29, 57);
  const hook = new Uint8Array(66 + 1 + 28);
  hook[66] = stakeScript ? 2 : 1;
  hook.set(stake, 67);
  return { remoteRecipient, hookData: hex(hook) };
}

export interface DepositCalls {
  /** Send these two transactions, in order, from the wallet that holds the USDC. */
  approve: { to: Hex; data: Hex };
  deposit: { to: Hex; data: Hex };
}

/** The two calls that turn `usdcUnits` (6 decimals) of USDC into USDCx at a Cardano address. */
export function buildDeposit(p: { network: "testnet" | "mainnet"; usdcUnits: bigint; cardanoAddress: string; maxFeeUnits?: bigint }): DepositCalls {
  if (p.usdcUnits <= 0n) throw new Error("Amount must be more than zero");
  const c = XRESERVE[p.network];
  const r = cardanoRecipient(p.cardanoAddress);
  return {
    approve: { to: c.usdc as Hex, data: encodeFunctionData({ abi: ABI, functionName: "approve", args: [c.xReserve as Hex, p.usdcUnits] }) },
    deposit: {
      to: c.xReserve as Hex,
      data: encodeFunctionData({
        abi: ABI,
        functionName: "depositToRemote",
        args: [p.usdcUnits, CARDANO_DOMAIN, r.remoteRecipient, c.usdc as Hex, p.maxFeeUnits ?? 0n, r.hookData],
      }),
    },
  };
}
