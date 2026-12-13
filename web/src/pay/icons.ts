// Real token, network and wallet logos (from @web3icons/core, MIT), bundled
// with the page so a phone never waits on a third-party icon host.
import usdc from "./icons/token-usdc.svg";
import usdt from "./icons/token-usdt.svg";
import eth from "./icons/token-eth.svg";
import base from "./icons/chain-base.svg";
import ethereum from "./icons/chain-eth.svg";
import arbitrum from "./icons/chain-arb.svg";
import optimism from "./icons/chain-op.svg";
import polygon from "./icons/chain-pol.svg";
import avalanche from "./icons/chain-avax.svg";
import gnosis from "./icons/chain-gnosis.svg";
import metamask from "./icons/wallet-metamask.svg";
import trust from "./icons/wallet-trust.svg";
import rainbow from "./icons/wallet-rainbow.svg";
import coinbase from "./icons/wallet-coinbase.svg";
import okx from "./icons/wallet-okx.svg";
import phantom from "./icons/wallet-phantom.svg";
import walletconnect from "./icons/wallet-walletconnect.svg";

export const tokenIcons: Record<string, string> = { USDC: usdc, USDT: usdt, ETH: eth };

const chainIcons: Record<string, string> = {
  base, eth: ethereum, arb: arbitrum, op: optimism, pol: polygon, avax: avalanche, gnosis,
  "base-sepolia": base, "arb-sepolia": arbitrum, "ethereum-sepolia": ethereum,
};
export const chainIcon = (chain: string) => chainIcons[chain];

export const walletIcons = { metamask, trust, rainbow, coinbase, okx, phantom, walletconnect };

// A connector's own icon (EIP-6963 wallets announce one) wins; otherwise match by name.
export function walletIcon(name: string, own?: string) {
  if (own) return own;
  const n = name.toLowerCase();
  if (n.includes("walletconnect")) return walletconnect;
  if (n.includes("metamask")) return metamask;
  if (n.includes("coinbase")) return coinbase;
  if (n.includes("trust")) return trust;
  if (n.includes("rainbow")) return rainbow;
  if (n.includes("okx")) return okx;
  if (n.includes("phantom")) return phantom;
  return undefined;
}
