import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createConfig, http, WagmiProvider } from "wagmi";
import { injected, walletConnect } from "wagmi/connectors";
import { defineChain, type Chain } from "viem";
import PayPage from "./PayPage";
import "@/styles/pay.css";

type PayData = {
  merchant: string; amount: number; currency: string; status: string; enabled: boolean;
  reference: string;
  walletChainIds?: number[];
  walletConnectProjectId?: string | null;
  [key: string]: any;
};

const networkInfo: Record<number, [string, string, string, string]> = {
  1: ["Ethereum", "ETH", "https://cloudflare-eth.com", "https://etherscan.io"],
  10: ["Optimism", "ETH", "https://mainnet.optimism.io", "https://optimistic.etherscan.io"],
  97: ["BNB Smart Chain Testnet", "tBNB", "https://bsc-testnet-dataseed.bnbchain.org", "https://testnet.bscscan.com"],
  100: ["Gnosis", "xDAI", "https://rpc.gnosischain.com", "https://gnosisscan.io"],
  137: ["Polygon", "POL", "https://polygon-rpc.com", "https://polygonscan.com"],
  8453: ["Base", "ETH", "https://mainnet.base.org", "https://basescan.org"],
  84532: ["Base Sepolia", "ETH", "https://sepolia.base.org", "https://sepolia.basescan.org"],
  42161: ["Arbitrum One", "ETH", "https://arb1.arbitrum.io/rpc", "https://arbiscan.io"],
  421614: ["Arbitrum Sepolia", "ETH", "https://sepolia-rollup.arbitrum.io/rpc", "https://sepolia.arbiscan.io"],
  43114: ["Avalanche", "AVAX", "https://api.avax.network/ext/bc/C/rpc", "https://snowtrace.io"],
  11155111: ["Ethereum Sepolia", "ETH", "https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.etherscan.io"],
  1313161555: ["Aurora Testnet", "ETH", "https://testnet.aurora.dev", "https://explorer.testnet.aurora.dev"],
};

function wagmiConfig(data: PayData) {
  const chainIds = data.walletChainIds?.length ? data.walletChainIds : [8453, 1, 10, 137, 42161, 43114, 100];
  const chains: Chain[] = chainIds.flatMap((id): Chain[] => {
    const info = networkInfo[id];
    if (!info) return [];
    const [name, symbol, rpc, explorer] = info;
    return [defineChain({
      id, name,
      nativeCurrency: { name: symbol, symbol, decimals: 18 },
      rpcUrls: { default: { http: [rpc] } },
      blockExplorers: { default: { name: `${name} Explorer`, url: explorer } },
      testnet: [97, 84532, 421614, 11155111, 1313161555].includes(id),
    })];
  });
  if (!chains.length) throw new Error("No supported wallet networks were provided.");
  return createConfig({
    chains: chains as unknown as [Chain, ...Chain[]],
    connectors: [
      injected(),
      ...(data.walletConnectProjectId ? [walletConnect({
        projectId: data.walletConnectProjectId,
        relayUrl: "wss://relay.walletconnect.com",
        showQrModal: false, // PayPage draws its own sheet: wallet-app buttons on a phone, a QR code on a computer
        metadata: { name: "3rike Pay", description: "Pay an invoice", url: window.location.origin, icons: [] },
      })] : []),
    ],
    transports: Object.fromEntries(chains.map((chain) => [chain.id, http()])),
    multiInjectedProviderDiscovery: true,
  });
}

function Top() {
  return <header className="top"><a className="brand" href="/pay"><img src="/mark.png" alt="" /><span>3rike Pay</span></a></header>;
}

// The page's own shape while the invoice loads, so nothing jumps when it arrives.
function Loading() {
  const w = (width: string) => ({ width });
  return <div className="page"><Top />
    <div className="boot" role="status" aria-label="Loading invoice">
      <div className="slip-wrap"><div className="slip sk-slip">
        <div className="sk-head"><span className="sk sk-avatar" /><span className="sk-col"><span className="sk sk-title" style={w("62%")} /><span className="sk" style={w("38%")} /></span></div>
        <span className="sk sk-label" style={w("26%")} />
        <span className="sk sk-amount" style={w("78%")} />
        <span className="sk-rule" />
        <span className="sk" style={w("88%")} /><span className="sk" style={w("70%")} /><span className="sk" style={w("80%")} />
      </div></div>
      <div className="dock sk-dock">
        <span className="sk sk-title" style={w("48%")} />
        <span className="sk sk-picker" />
        <span className="sk sk-box" />
        <span className="sk-note"><span className="spin" />Opening invoice…</span>
      </div>
    </div>
  </div>;
}

type LoadProblem = "notfound" | "busy" | "failed";
const problems: Record<LoadProblem, { title: string; body: string }> = {
  notfound: { title: "We couldn't find this invoice", body: "The link may be mistyped or the invoice was removed. Check the link you were sent, or enter its payment reference." },
  busy: { title: "Too many tries at once", body: "Wait a few seconds, then try again. Nothing was charged." },
  failed: { title: "This invoice didn't load", body: "Your connection dropped or our server didn't answer. Nothing was charged. Check your internet, then try again." },
};

function Oops({ problem }: { problem: LoadProblem }) {
  const { title, body } = problems[problem];
  return <div className="page"><Top />
    <div className="boot solo">
      <div className="slip-wrap"><section className={`slip oops oops-${problem}`} role="alert">
        <span className="oops-icon" aria-hidden="true">{problem === "notfound"
          ? <svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l4.5 4.5M8.6 8.6a2.4 2.4 0 1 1 2.6 3.4v.6M11.2 14.2v.01" /></svg>
          : <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.8v5M12 16.2v.01" /></svg>}</span>
        <h1>{title}</h1>
        <p>{body}</p>
        {problem === "notfound" ? <a className="cta" href="/pay">Enter a payment reference</a> : <button className="cta" onClick={() => location.reload()}>Try again</button>}
      </section></div>
    </div>
  </div>;
}

function Bootstrap() {
  const [data, setData] = useState<PayData | null>(null);
  const [problem, setProblem] = useState<LoadProblem | null>(null);
  const queryClient = useMemo(() => new QueryClient(), []);
  useEffect(() => {
    const reference = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
    const apiBase = (window as any).PAY_CONFIG?.apiBase || "";
    fetch(`${apiBase}/api/pay/${encodeURIComponent(reference)}`).then(async (response) => {
      if (response.status === 404) return setProblem("notfound");
      if (response.status === 429) return setProblem("busy");
      const body = await response.json().catch(() => null);
      if (!response.ok || !body) return setProblem("failed");
      setData({ ...body, reference });
      document.title = body.topUp ? "Top up · 3rike Pay" : `Pay ${body.merchant} · 3rike Pay`;
    }).catch(() => setProblem("failed"));
  }, []);

  if (problem) return <Oops problem={problem} />;
  if (!data) return <Loading />;
  let config;
  try { config = wagmiConfig(data); }
  catch { return <Oops problem="failed" />; }

  return <WagmiProvider config={config}>
    <QueryClientProvider client={queryClient}>
      <PayPage initial={data} />
    </QueryClientProvider>
  </WagmiProvider>;
}

const target = document.getElementById("pay-root");
if (!target) throw new Error("Missing #pay-root element");
createRoot(target).render(<StrictMode><Bootstrap /></StrictMode>);
