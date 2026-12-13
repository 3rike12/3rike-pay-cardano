import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { useConnect, useConnection, useDisconnect, useSendTransaction, useSwitchChain } from "wagmi";
import { chainIcon, tokenIcons, walletIcon, walletIcons } from "./icons";

type Token = { symbol: string; chain: string; label: string };
type PayData = {
  reference: string; merchant: string; topUp?: boolean; amount: number; currency: string; status: string;
  expiresAt?: string; items?: Array<{ name: string; qty: number; unitPrice: number }>;
  merchantInfo?: Record<string, string>; issuedAt?: string; tokens?: Token[]; enabled: boolean;
  walletChainIds?: number[]; quote?: any; receipt?: any;
};

const chainIds: Record<string, number> = {
  eth: 1, base: 8453, op: 10, pol: 137, arb: 42161, avax: 43114, gnosis: 100,
  "base-sepolia": 84532, "arb-sepolia": 421614, "ethereum-sepolia": 11155111, bsc: 97, aurora: 1313161555,
};
const chainNames: Record<string, string> = { eth: "Ethereum", base: "Base", op: "Optimism", pol: "Polygon", arb: "Arbitrum", avax: "Avalanche", gnosis: "Gnosis" };
const tokenNames: Record<string, string> = { USDC: "USD Coin", USDT: "Tether USD", ETH: "Ether" };
const priorities = ["base", "arb", "op", "eth", "pol", "avax", "gnosis"];
const CLOSED = ["paid", "expired", "cancelled", "failed", "refunded"];
const api = (ref: string) => `${(window as any).PAY_CONFIG?.apiBase || ""}/api/pay/${encodeURIComponent(ref)}`;
const ordered = (items: string[], priority: string[]) => [...items].sort((a, b) => (priority.indexOf(a) < 0 ? 99 : priority.indexOf(a)) - (priority.indexOf(b) < 0 ? 99 : priority.indexOf(b)));
const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const displayChain = (chain: string) => chainNames[chain] || chain;

// "KES 2,000.00" as its two parts, so the code can sit smaller than the figure.
function moneyParts(amount: number, currency: string) {
  try {
    const parts = new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2 }).formatToParts(amount);
    const cur = parts.find((p) => p.type === "currency")?.value || currency;
    const num = parts.filter((p) => p.type !== "currency" && p.type !== "literal").map((p) => p.value).join("");
    return { cur, num };
  } catch { return { cur: currency, num: Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2 }) }; }
}
const money = (amount: number, currency: string) => { const { cur, num } = moneyParts(amount, currency); return `${cur} ${num}`; };

function Money({ amount, currency, className = "" }: { amount: number; currency: string; className?: string }) {
  const { cur, num } = moneyParts(amount, currency);
  return <span className={`money ${className}`}><span className="cur">{cur}</span><span className="num">{num}</span></span>;
}

// A crypto amount to send exactly: the first two decimals carry the weight, the rest are there for precision.
function Exact({ value, symbol }: { value: string; symbol?: string }) {
  const [int, dec = ""] = String(value).split(".");
  const head = dec ? `${Number(int).toLocaleString("en-US")}.${dec.slice(0, 2)}` : Number(int).toLocaleString("en-US");
  return <span className="exact"><span className="head">{head}</span>{dec.length > 2 && <span className="tail">{dec.slice(2)}</span>}{symbol && <span className="sym">{symbol}</span>}</span>;
}

function TokenMark({ symbol, chain, size = 40 }: { symbol: string; chain?: string; size?: number }) {
  const src = tokenIcons[symbol];
  const badge = chain ? chainIcon(chain) : undefined;
  return <span className="tmark" style={{ width: size, height: size }} aria-hidden="true">
    {src ? <img src={src} alt="" /> : <span className="tmark-letter">{symbol.slice(0, 1)}</span>}
    {badge && <img className="tmark-badge" src={badge} alt="" />}
  </span>;
}

function WalletMark({ name, icon, size = 40 }: { name: string; icon?: string; size?: number }) {
  const src = walletIcon(name, icon);
  return <span className="wmark" style={{ width: size, height: size }} aria-hidden="true">
    {src ? <img src={src} alt="" /> : <span className="wmark-letter"><Icon name="wallet" /></span>}
  </span>;
}

function Icon({ name }: { name: "copy" | "check" | "chev" | "close" | "alert" | "qr" | "wallet" | "back" | "print" | "arrow" }) {
  const d: Record<string, ReactNode> = {
    copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></>,
    check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    chev: <path d="M7 10l5 5 5-5" />,
    close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
    alert: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.8v5M12 16.2v.01" /></>,
    qr: <><rect x="4.5" y="4.5" width="6" height="6" rx="1" /><rect x="13.5" y="4.5" width="6" height="6" rx="1" /><rect x="4.5" y="13.5" width="6" height="6" rx="1" /><path d="M13.5 13.5h2.5v2.5M19.5 13.5v.01M13.5 19.5h6v-3" /></>,
    wallet: <><path d="M4.5 7.5A2.5 2.5 0 0 1 7 5h10.5v3" /><rect x="4.5" y="8" width="15" height="11" rx="2.5" /><path d="M15.5 13.5h.01" /></>,
    back: <path d="M14 6l-6 6 6 6" />,
    print: <><path d="M7 9V4.5h10V9" /><rect x="4.5" y="9" width="15" height="7.5" rx="2" /><path d="M7.5 14h9v5.5h-9z" /></>,
    arrow: <path d="M7 17L17 7M9 7h8v8" />,
  };
  return <svg className={`i i-${name}`} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d[name]}</svg>;
}

function CopyButton({ value, label = "Copy", className = "" }: { value: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className={`copy ${done ? "done" : ""} ${className}`} onClick={() => navigator.clipboard?.writeText(value).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1600); })}>
    <Icon name={done ? "check" : "copy"} /><span>{done ? "Copied" : label}</span>
  </button>;
}

// The time left, drawn as a ring that empties.
function Countdown({ left, total }: { left: number; total: number }) {
  const r = 7, c = 2 * Math.PI * r, frac = total > 0 ? Math.max(0, Math.min(1, left / total)) : 0;
  return <span className={`countdown${left <= 300 ? " urgent" : ""}`} title="Time left to pay this invoice">
    <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><circle cx="9" cy="9" r={r} className="track" /><circle cx="9" cy="9" r={r} className="fill" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} transform="rotate(-90 9 9)" /></svg>
    <span className="num">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span>
    <span className="sr">left to pay</span>
  </span>;
}

function Stamp({ kind, when }: { kind: "paid" | "expired" | "cancelled" | "refunded"; when?: string }) {
  const text = { paid: "Paid", expired: "Expired", cancelled: "Cancelled", refunded: "Refunded" }[kind];
  return <div className={`stamp stamp-${kind}`} aria-hidden="true"><span className="stamp-word">{text}</span>{when && <span className="stamp-date">{when}</span>}</div>;
}

function Tracker({ step, merchant, currency, chain }: { step: number; merchant: string; currency: string; chain: string }) {
  const steps = [
    [step > 1 ? "Payment received" : "Waiting for your payment", `It shows here once it lands on ${chain}`],
    [step > 2 ? `Converted to ${currency}` : `Converting to ${currency}`, "Usually under a minute"],
    [merchant === "your balance" ? "Added to your balance" : `Paid to ${merchant}`, "Your receipt appears here"],
  ];
  return <ol className="tracker" aria-label="Payment progress">
    {steps.map(([title, note], i) => {
      const state = step > i + 1 ? "done" : step === i + 1 ? "now" : "next";
      return <li key={title} className={state} aria-current={state === "now" ? "step" : undefined}>
        <span className="node">{state === "done" ? <Icon name="check" /> : state === "now" ? <span className="spin" /> : null}</span>
        <span className="tt"><b>{title}</b>{state === "now" && <small>{note}</small>}</span>
      </li>;
    })}
  </ol>;
}

function Sheet({ title, onClose, onBack, children }: { title: string; onClose: () => void; onBack?: () => void; children: ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
  }, [onClose]);
  return <div className="backdrop" role="presentation" onClick={onClose}>
    <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
      <div className="grab" aria-hidden="true" />
      <div className="sheet-head">
        {onBack && <button className="round" onClick={onBack} aria-label="Back"><Icon name="back" /></button>}
        <h2>{title}</h2>
        <button ref={closeRef} className="round" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
      </div>
      {children}
    </div>
  </div>;
}

export default function PayPage({ initial }: { initial: PayData }) {
  const [invoice, setInvoice] = useState(initial);
  const [selection, setSelection] = useState<{ chain: string; symbol: string } | null>(null);
  const [quote, setQuote] = useState<any>(initial.quote?.depositAddress ? initial.quote : null);
  // Getting a price and paying are separate, so a price arriving mid-payment can't reset the pay button.
  const [quoting, setQuoting] = useState(false);
  const [paying, setPaying] = useState(false);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState("");
  const [quoteError, setQuoteError] = useState("");
  const [modal, setModal] = useState<"wallet" | "paywith" | null>(null);
  const [tab, setTab] = useState<"wallet" | "manual">("wallet");
  const [wcUri, setWcUri] = useState<string | null>(null);
  const [wcQr, setWcQr] = useState<string | null>(null);
  const [showQrOnPhone, setShowQrOnPhone] = useState(false);
  const [showAllItems, setShowAllItems] = useState(false);
  const [showMerchant, setShowMerchant] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [status, setStatus] = useState(initial.status);
  const { address, connector } = useConnection();
  const { connectAsync, connectors, error: connectError } = useConnect();
  const { disconnectAsync } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();

  const tokens = invoice.tokens || [];
  const valid = (chain: string, symbol: string) => tokens.some((token) => token.chain === chain && token.symbol === symbol);
  const chains = useMemo(() => ordered([...new Set(tokens.map((token) => token.chain))], priorities), [tokens]);
  const symbols = useMemo(() => [...new Set(tokens.map((token) => token.symbol))], [tokens]);
  // The clock ran out before the server noticed: show it as expired rather than let someone pay into a dead quote.
  const ranOut = left === 0 && ["sent", "pending_payment"].includes(status) && !locked;
  const shown = ranOut ? "expired" : status;
  const active = !CLOSED.includes(shown);
  const selected = selection || (() => {
    const origin = invoice.quote?.origin;
    if (origin && valid(origin.chain, origin.symbol)) return { chain: origin.chain, symbol: origin.symbol };
    // A stablecoin on Base first: it is what most people there hold.
    const chain = valid("base", "USDC") || valid("base", "USDT") || valid("base", "ETH") ? "base" : valid("arb", "USDC") ? "arb" : chains[0] || "";
    const symbol = valid(chain, "USDC") ? "USDC" : valid(chain, "USDT") ? "USDT" : valid(chain, "ETH") ? "ETH" : symbols[0] || "";
    return { chain, symbol };
  })();
  // A phone has no browser extension. Only offer "browser wallet" when something is really injected (an in-app browser).
  // matchMedia("(pointer: coarse)") alone misclassifies some mobile browsers, which would
  // show a desktop QR code instead of wallet-app buttons — so also check the user agent.
  const phone = typeof window !== "undefined" && (
    !!window.matchMedia?.("(pointer: coarse)").matches ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(window.navigator?.userAgent || "")
  );
  const hasInjected = typeof window !== "undefined" && !!(window as any).ethereum;
  const named = connectors.some((item) => item.type === "injected" && item.id !== "injected");
  const availableConnectors = connectors
    .filter((item) => item.type !== "injected" || item.id !== "injected" || ((hasInjected || !phone) && !named))
    .sort((a, b) => (a.type === "walletConnect" ? 1 : 0) - (b.type === "walletConnect" ? 1 : 0));
  const refundFor = address;
  const walletApps = (uri: string) => [
    { name: "MetaMask", href: `https://metamask.app.link/wc?uri=${encodeURIComponent(uri)}`, icon: walletIcons.metamask },
    { name: "Trust", href: `https://link.trustwallet.com/wc?uri=${encodeURIComponent(uri)}`, icon: walletIcons.trust },
    { name: "Coinbase", href: `https://go.cb-w.com/wc?uri=${encodeURIComponent(uri)}`, icon: walletIcons.coinbase },
    { name: "Rainbow", href: `https://rainbow.me/wc?uri=${encodeURIComponent(uri)}`, icon: walletIcons.rainbow },
    { name: "OKX", href: `https://www.okx.com/wc?uri=${encodeURIComponent(uri)}`, icon: walletIcons.okx },
    { name: "Phantom", href: `https://phantom.app/ul/wc?uri=${encodeURIComponent(uri)}`, icon: walletIcons.phantom },
  ];

  const connectWallet = async (item: (typeof connectors)[number]) => {
    setError("");
    try {
      // Mobile browsers without an injected wallet can still expose Wagmi's
      // generic injected connector. Check it before connect() to avoid a
      // low-level undefined-provider error.
      if (item.type === "injected") {
        const provider = await item.getProvider();
        if (!provider) {
          setError("No wallet is available in this browser. Pick a wallet app instead.");
          return;
        }
      }
      if (item.type === "walletConnect") {
        // Own pairing sheet: on a phone the person picks a wallet app they already have; on a computer they scan.
        const onMessage = ({ type, data }: { type: string; data?: unknown }) => { if (type === "display_uri" && typeof data === "string") setWcUri(data); };
        item.emitter.on("message", onMessage);
        try { await connectAsync({ connector: item }); }
        finally { item.emitter.off("message", onMessage); setWcUri(null); }
        setModal(null);
        return;
      }
      await connectAsync({ connector: item });
      setModal(null);
    } catch (cause: any) {
      console.error("Wagmi wallet connection failed", cause);
      setError(cause?.shortMessage || cause?.message || "Could not connect wallet. Open this link in your wallet app or try WalletConnect.");
    }
  };

  useEffect(() => {
    if (!wcUri) { setWcQr(null); setShowQrOnPhone(false); return; }
    let live = true;
    QRCode.toString(wcUri, { type: "svg", margin: 0, errorCorrectionLevel: "Q", color: { dark: "#0b1a11", light: "#ffffff" } }).then((out) => live && setWcQr(out)).catch(() => live && setWcQr(null));
    return () => { live = false; };
  }, [wcUri]);

  const refreshQuote = useCallback(async (symbol: string, chain: string, refundTo?: string) => {
    setQuoting(true); setQuoteError(""); setQuote(null);
    try {
      const response = await fetch(`${api(invoice.reference)}/quote`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol, chain, refundTo }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not prepare this payment.");
      setQuote(body.quote);
    } catch (cause) { setQuoteError(cause instanceof Error ? cause.message : "Could not prepare this payment."); }
    finally { setQuoting(false); }
  }, [invoice.reference]);

  useEffect(() => {
    if (!invoice.enabled || !selected.chain || !selected.symbol || !active || locked) return;
    if (quote && quote.origin?.chain === selected.chain && quote.origin?.symbol === selected.symbol && (quote.refundTo || undefined) === (refundFor || undefined)) return;
    const timer = window.setTimeout(() => {
      void refreshQuote(selected.symbol, selected.chain, refundFor);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [selected.chain, selected.symbol, refundFor, address, invoice.enabled, active, locked, quote, refreshQuote]);

  useEffect(() => {
    if (!invoice.expiresAt || CLOSED.includes(status)) return;
    const update = () => setLeft(Math.max(0, Math.floor((new Date(invoice.expiresAt!).getTime() - Date.now()) / 1000)));
    update(); const id = window.setInterval(update, 1000); return () => window.clearInterval(id);
  }, [invoice.expiresAt, status]);

  // Resolves true once the invoice is settled one way or another, so the caller can stop polling.
  const poll = useCallback(async (): Promise<boolean> => {
    try {
      const response = await fetch(`${api(invoice.reference)}/status`);
      if (response.status === 404) return true;
      const result = await response.json();
      if (result.state === "processing") setStatus("processing");
      if (["paid", "refunded", "failed", "expired"].includes(result.state)) {
        setStatus(result.state);
        if (result.state === "paid") {
          const view = await fetch(api(invoice.reference)).then((r) => r.json());
          setInvoice((current) => ({ ...current, ...view }));
        }
        return true;
      }
    } catch { /* next poll retries */ }
    return false;
  }, [invoice.reference]);

  // Relay sees a deposit by itself, wherever it was sent from, so watch the invoice while there is
  // somewhere to pay. Kept cheap: it slows down while nothing changes, sleeps in a background tab
  // (and checks at once when the tab comes back), stops for good once the invoice is settled or
  // has run out of time, and never runs longer than half an hour.
  useEffect(() => {
    if (!quote || CLOSED.includes(status)) return;
    const urgent = locked || status === "processing"; // a payment is on its way: look often
    const started = Date.now();
    let stopped = false;
    let timer = 0;
    let delay = urgent ? 4000 : 8000;
    const cap = urgent ? 8000 : 30000;

    const tick = async () => {
      if (stopped) return;
      if (document.hidden) { timer = window.setTimeout(tick, 15000); return; }
      const done = await poll();
      if (done || stopped) return;
      const expired = !!invoice.expiresAt && Date.now() > new Date(invoice.expiresAt).getTime() + 60_000;
      // Past its time and nobody is paying: nothing can change, so stop asking.
      if ((expired && !urgent) || Date.now() - started > 30 * 60_000) return;
      delay = Math.min(Math.round(delay * 1.4), cap);
      timer = window.setTimeout(tick, delay);
    };
    const onVisible = () => { if (!document.hidden && !stopped) { window.clearTimeout(timer); void tick(); } };

    timer = window.setTimeout(tick, delay);
    document.addEventListener("visibilitychange", onVisible);
    return () => { stopped = true; window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [quote, locked, status, poll, invoice.expiresAt]);

  const pay = async () => {
    if (!quote?.origin || !address) return;
    setPaying(true); setError("");
    const origin = quote.origin;
    const chainId = Number(origin.chainId || chainIds[origin.chain] || chainIds[selected.chain]);
    try {
      await switchChainAsync({ chainId });
      const amount = BigInt(quote.amountIn);
      const hash = await sendTransactionAsync({
        chainId,
        to: origin.tokenAddress || quote.depositAddress,
        value: origin.tokenAddress ? 0n : amount,
        ...(origin.tokenAddress ? { data: `0xa9059cbb${quote.depositAddress.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}` as `0x${string}` } : {}),
      });
      setLocked(true);
      void fetch(`${api(invoice.reference)}/submit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ txHash: hash }) });
      void poll();
    } catch (cause: any) {
      setError(cause?.code === 4001 || cause?.cause?.code === 4001 ? "You cancelled the payment in your wallet." : cause?.shortMessage || cause?.message || "The wallet could not send the payment.");
    } finally { setPaying(false); }
  };

  const topUp = !!invoice.topUp;
  const merchantInfo = topUp ? {} : invoice.merchantInfo || {};
  const payee = topUp ? "us" : invoice.merchant;
  const countryName = merchantInfo.country ? (() => { try { return new Intl.DisplayNames(undefined, { type: "region" }).of(merchantInfo.country.toUpperCase()) || merchantInfo.country; } catch { return merchantInfo.country; } })() : "";
  const items = invoice.items || [];
  const visibleItems = showAllItems ? items : items.slice(0, 3);
  const issued = invoice.issuedAt ? new Date(invoice.issuedAt) : null;
  const total = invoice.expiresAt && invoice.issuedAt ? (new Date(invoice.expiresAt).getTime() - new Date(invoice.issuedAt).getTime()) / 1000 : 1800;
  const sendAmount = quote ? String(quote.amountInFormatted || quote.amountIn) : "";
  const symbol = quote?.origin?.symbol || selected.symbol;
  const quoteChain = quote?.origin?.chain || selected.chain;
  const rate = quote && Number(sendAmount) > 0 ? invoice.amount / Number(sendAmount) : 0;
  const tracking = locked || status === "processing";
  const step = status === "paid" ? 3 : status === "processing" ? 2 : 1;
  const paidAt = invoice.receipt?.paidAt ? new Date(invoice.receipt.paidAt) : null;
  const stampKind = shown === "paid" ? "paid" : shown === "expired" ? "expired" : shown === "cancelled" ? "cancelled" : shown === "refunded" ? "refunded" : null;
  const walletName = connector?.name || "your wallet";

  return <div className="page">
    <header className="top">
      <a className="brand" href="/pay"><img src="/mark.png" alt="" /><span>3rike Pay</span></a>
    </header>

    <main className={`layout state-${shown}`}>
      {/* The invoice, as a slip of paper */}
      <div className="slip-wrap"><section className="slip" aria-label={topUp ? "Top up" : `Invoice from ${invoice.merchant}`}>
        <div className="slip-head">
          <span className="avatar" aria-hidden="true">{topUp ? "+" : invoice.merchant?.trim().charAt(0).toUpperCase() || "·"}</span>
          <div className="who"><h1>{topUp ? "Top up" : invoice.merchant}</h1><p>{topUp ? (invoice.merchant || "Add money to your balance") : `Invoice${countryName ? ` · ${countryName}` : ""}`}</p></div>
          {left !== null && left > 0 && ["sent", "pending_payment"].includes(status) && !locked && <Countdown left={left} total={total} />}
        </div>

        <div className="due">
          <span className="due-label">{shown === "paid" ? "Amount paid" : "Amount due"}</span>
          <Money amount={invoice.amount} currency={invoice.currency} className="due-amount" />
        </div>

        <dl className="facts">
          <div><dt>Invoice</dt><dd className="mono">{invoice.reference}</dd></div>
          {issued && <div><dt>Issued</dt><dd>{issued.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</dd></div>}
        </dl>

        {!!items.length && <div className="lines">
          <ul>{visibleItems.map((item, i) => <li key={i}><span className="qty">{item.qty}×</span><span className="name">{item.name}</span><span className="amt">{money(item.qty * item.unitPrice, invoice.currency)}</span></li>)}</ul>
          {items.length > 3 && <button className="text-btn" onClick={() => setShowAllItems(!showAllItems)}>{showAllItems ? "Show fewer" : `Show all ${items.length} items`}</button>}
          <div className="total"><span>Total</span><span>{money(invoice.amount, invoice.currency)}</span></div>
        </div>}

        {Object.values(merchantInfo).some(Boolean) && <div className="merchant">
          <button className="text-btn disclose" aria-expanded={showMerchant} onClick={() => setShowMerchant(!showMerchant)}>About {merchantInfo.name || invoice.merchant}<Icon name="chev" /></button>
          {showMerchant && <dl className="kv">
            {merchantInfo.name && <div><dt>Business</dt><dd>{merchantInfo.name}</dd></div>}
            {merchantInfo.registrationNumber && <div><dt>Registration no.</dt><dd>{merchantInfo.registrationNumber}</dd></div>}
            {merchantInfo.phone && <div><dt>Phone</dt><dd><a href={`tel:${merchantInfo.phone}`}>{merchantInfo.phone}</a></dd></div>}
            {merchantInfo.email && <div><dt>Email</dt><dd><a href={`mailto:${merchantInfo.email}`}>{merchantInfo.email}</a></dd></div>}
            {countryName && <div><dt>Country</dt><dd>{countryName}</dd></div>}
          </dl>}
        </div>}

        {stampKind && <Stamp kind={stampKind} when={stampKind === "paid" && paidAt ? paidAt.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : undefined} />}
      </section></div>

      {/* Paying it */}
      <section className="dock" aria-label="Payment">
        {shown === "paid" ? <div className="receipt">
          <svg className="tick" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" /><path d="M20 33l8 8 16-17" /></svg>
          <h2>{topUp ? "Money added" : "Payment received"}</h2>
          <p className="lede">{topUp ? <><Money amount={invoice.amount} currency={invoice.currency} /> added to your balance</> : <><Money amount={invoice.amount} currency={invoice.currency} /> to {invoice.merchant}</>}</p>
          <dl className="rows">
            {invoice.receipt?.paidWith && <div><dt>Paid with</dt><dd>{invoice.receipt.paidWith}</dd></div>}
            {paidAt && <div><dt>Date</dt><dd>{paidAt.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })}</dd></div>}
            <div><dt>Invoice</dt><dd className="mono">{invoice.reference}</dd></div>
            {invoice.receipt?.txUrl && <div><dt>Transaction</dt><dd><a href={invoice.receipt.txUrl} target="_blank" rel="noreferrer">View on explorer <Icon name="arrow" /></a></dd></div>}
          </dl>
          <button className="ghost" onClick={() => window.print()}><Icon name="print" />Save receipt</button>
          {!topUp && <p className="fine">{invoice.merchant} has been told you paid.</p>}
        </div>

        : !active ? <div className="closed">
          <span className="closed-icon"><Icon name="alert" /></span>
          <h2>{{ expired: topUp ? "This top-up link has expired" : "This invoice has expired", cancelled: "This invoice was cancelled", failed: "This payment didn't go through", refunded: "Your payment was refunded" }[shown] || "This invoice is closed"}</h2>
          <p>{{
            expired: topUp ? "Nothing was charged. Ask for a new top-up link in WhatsApp." : `Nothing was charged. Ask ${invoice.merchant} to send you a new payment link.`,
            cancelled: `${invoice.merchant} cancelled it, so there's nothing to pay. Ask them if you think this is a mistake.`,
            failed: `Nothing reached ${payee}. If money left your wallet, it is returned automatically. Ask ${topUp ? "for" : invoice.merchant + " for"} a new link to try again.`,
            refunded: "The conversion didn't complete, so the money went back to the address it came from.",
          }[shown] || (topUp ? "Ask for a new top-up link in WhatsApp." : `Ask ${invoice.merchant} for a new payment link.`)}</p>
        </div>

        : !invoice.enabled ? <div className="closed"><span className="closed-icon"><Icon name="alert" /></span><h2>Crypto payments are off</h2><p>This server isn't taking crypto payments right now. {topUp ? "Try again later." : `Ask ${invoice.merchant} for another way to pay.`}</p></div>
        : !tokens.length ? <div className="closed"><span className="closed-icon"><Icon name="alert" /></span><h2>Payment options didn't load</h2><p>Refresh the page in a moment to try again.</p><button className="ghost" onClick={() => location.reload()}>Refresh</button></div>

        : tracking ? <div className="tracking">
          <h2>{status === "processing" ? "Payment arrived" : "Payment on its way"}</h2>
          <p className="lede"><Exact value={sendAmount} symbol={symbol} /> on {displayChain(quoteChain)}</p>
          <Tracker step={step} merchant={topUp ? "your balance" : invoice.merchant} currency={invoice.currency} chain={displayChain(quoteChain)} />
          <p className="fine">You can close this page. {topUp ? "Your balance updates" : `${invoice.merchant} is told`} when the payment lands.</p>
        </div>

        : <>
          <div className="dock-head">
            <h2>Pay with crypto</h2>
            <div className="seg" role="tablist" aria-label="How to pay">
              <button role="tab" aria-selected={tab === "wallet"} onClick={() => setTab("wallet")}><Icon name="wallet" />Wallet</button>
              <button role="tab" aria-selected={tab === "manual"} onClick={() => setTab("manual")}><Icon name="qr" />Send manually</button>
            </div>
          </div>

          <button className="picker" onClick={() => setModal("paywith")} aria-label={`Paying with ${selected.symbol} on ${displayChain(selected.chain)}. Change`}>
            <TokenMark symbol={selected.symbol} chain={selected.chain} size={44} />
            <span className="pk-text"><b>{selected.symbol}</b><small>{tokenNames[selected.symbol] || selected.symbol} on {displayChain(selected.chain)}</small></span>
            <span className="pk-change">Change<Icon name="chev" /></span>
          </button>

          {(tab === "wallet" || !quote) && <div className="send" aria-live="polite" aria-busy={quoting}>
            {quoting || (!quote && !quoteError) ? <>
              <span className="send-label">Getting your price…</span>
              <span className="bar w60" /><span className="bar w40" />
            </> : quote ? <>
              <span className="send-label">You send</span>
              <span className="send-amount"><Exact value={sendAmount} symbol={symbol} /></span>
              <span className="send-note">= <Money amount={invoice.amount} currency={invoice.currency} />{rate > 0 && <> · 1 {symbol} ≈ {money(rate, invoice.currency)}</>}</span>
            </> : <>
              <span className="send-label">We couldn't get a price for {selected.symbol} on {displayChain(selected.chain)}</span>
              <span className="send-problem" role="alert">{quoteError}</span>
              <span className="send-actions">
                <button className="text-btn on-dark" onClick={() => void refreshQuote(selected.symbol, selected.chain, refundFor)}>Try again</button>
                <button className="text-btn on-dark" onClick={() => setModal("paywith")}>Pick another token</button>
              </span>
            </>}
          </div>}

          {error && <div className="alert" role="alert"><Icon name="alert" /><span>{error}</span></div>}

          {tab === "wallet" ? <>
            {quote && <button className="cta" onClick={() => address ? void pay() : setModal("wallet")} disabled={paying || quoting}>
              {paying && address ? <><span className="spin dark" />Confirm in {walletName}</> : address ? <>Pay <Exact value={sendAmount} symbol={symbol} /></> : <>Connect a wallet</>}
            </button>}
            {address ? <div className="wallet-chip">
              <WalletMark name={connector?.name || "Wallet"} icon={connector?.icon} size={28} />
              <span className="wc-text"><b>{connector?.name || "Wallet"}</b><small className="mono">{short(address)}</small></span>
              <button className="text-btn on-dark" onClick={() => void disconnectAsync()}>Disconnect</button>
            </div> : quote && <p className="fine">MetaMask, Coinbase Wallet, Trust, Rainbow and other wallets work. You approve the payment in your wallet.</p>}
            {!availableConnectors.length && <p className="fine">No wallet found here. Switch to Send manually.</p>}
          </> : quote ? <div className="manual">
            <div className="qr-tile">
              {quote.qr ? <img className="qr" src={quote.qr} alt={`QR code for the ${displayChain(quoteChain)} deposit address`} /> : <div className="qr empty" />}
              <span className="qr-badge"><TokenMark symbol={symbol} chain={quoteChain} size={34} /></span>
            </div>
            <div className="fields">
              <div className="field">
                <span className="f-label">Send exactly</span>
                <div className="f-row"><span className="f-val big"><Exact value={sendAmount} symbol={symbol} /></span><CopyButton value={sendAmount} /></div>
                <span className="send-note">= <Money amount={invoice.amount} currency={invoice.currency} />{rate > 0 && <> · 1 {symbol} ≈ {money(rate, invoice.currency)}</>}</span>
              </div>
              <div className="field">
                <span className="f-label">To this address</span>
                <div className="f-row"><span className="f-val mono addr">{quote.depositAddress}</span><CopyButton value={quote.depositAddress} /></div>
              </div>
              {quote.depositMemo && <div className="field">
                <span className="f-label">Memo (required)</span>
                <div className="f-row"><span className="f-val mono">{quote.depositMemo}</span><CopyButton value={quote.depositMemo} /></div>
              </div>}
              <div className="network-warn">
                {chainIcon(quoteChain) && <img src={chainIcon(quoteChain)} alt="" />}
                <span>Send on <b>{displayChain(quoteChain)}</b> only. Another network can lose the money.</span>
              </div>
              <p className="fine">{quote.refundTo ? `If the conversion fails, the money returns to ${short(quote.refundTo)}.` : (topUp ? "If the conversion fails, message us on WhatsApp and we will sort it out." : `If the conversion fails, ${invoice.merchant} arranges the refund with you.`)}</p>
              <button className="cta" onClick={() => setLocked(true)}>I've sent it</button>
            </div>
          </div> : null}
        </>}
      </section>
    </main>

    <footer className="foot">Payments routed by Relay. 3rike never holds your wallet's keys.</footer>

    {modal === "paywith" && <Sheet title="Pay with" onClose={() => setModal(null)}>
      <span className="s-label">Network</span>
      <div className="chips">{chains.map((chain) => <button className="chip" aria-pressed={chain === selected.chain} key={chain} onClick={() => setSelection({ chain, symbol: valid(chain, selected.symbol) ? selected.symbol : ordered(symbols, ["USDC", "USDT", "ETH"]).find((s) => valid(chain, s)) || selected.symbol })}>
        {chainIcon(chain) && <img src={chainIcon(chain)} alt="" />}{displayChain(chain)}
      </button>)}</div>
      <span className="s-label">Token on {displayChain(selected.chain)}</span>
      <div className="list">{ordered(symbols, ["USDC", "USDT", "ETH"]).map((sym) => {
        const ok = valid(selected.chain, sym), on = ok && sym === selected.symbol;
        return <button className="row" disabled={!ok} aria-pressed={on} key={sym} onClick={() => { setSelection({ chain: selected.chain, symbol: sym }); setModal(null); }}>
          <TokenMark symbol={sym} chain={selected.chain} size={40} />
          <span className="r-text"><b>{sym}</b><small>{ok ? tokenNames[sym] || sym : `Not on ${displayChain(selected.chain)}`}</small></span>
          {on && <span className="r-tick"><Icon name="check" /></span>}
        </button>;
      })}</div>
    </Sheet>}

    {modal === "wallet" && <Sheet title={wcUri ? (phone ? "Open your wallet" : "Scan to connect") : "Connect a wallet"} onClose={() => setModal(null)}>
      {wcUri ? (phone && !showQrOnPhone ? <>
        {/* NOTE: never link the raw wc: URI itself — no mobile browser handles that
            scheme, so tapping it does nothing. Always go through each wallet's
            universal link with the pairing URI embedded as ?uri=. Same-tab
            navigation (no target="_blank") lets the wallet return to this page. */}
        <div className="apps">{walletApps(wcUri).map((app) => <a className="app" key={app.name} href={app.href}><img src={app.icon} alt="" /><span>{app.name}</span></a>)}</div>
        <p className="fine on-light">Tap the wallet you use. Approve the connection there, then come back to this page.</p>
        <div className="sheet-actions">
          <button className="ghost light" onClick={() => setShowQrOnPhone(true)}><Icon name="qr" />Wallet on another device</button>
          <CopyButton value={wcUri} label="Copy link" className="ghost light" />
        </div>
      </> : <>
        <div className="wc-qr">
          {wcQr ? <div className="wc-code" role="img" aria-label="WalletConnect QR code" dangerouslySetInnerHTML={{ __html: wcQr }} /> : <div className="wc-code empty"><span className="spin dark" /></div>}
          <img className="wc-logo" src={walletIcons.walletconnect} alt="" />
        </div>
        <p className="fine on-light center">Open the wallet app on your phone and scan this code.</p>
        <div className="waiting"><span className="spin dark" />Waiting for your wallet to approve</div>
        <div className="sheet-actions"><CopyButton value={wcUri} label="Copy link" className="ghost light" /></div>
      </>)
      : <div className="list">
        {error && <div className="alert light" role="alert"><Icon name="alert" /><span>{error}</span></div>}
        {availableConnectors.map((item) => <button className="row" key={item.uid} onClick={() => void connectWallet(item)}>
          <WalletMark name={item.name} icon={item.icon} size={40} />
          <span className="r-text"><b>{item.name === "Injected" ? "Browser wallet" : item.name}</b><small>{item.type === "walletConnect" ? (phone ? "Open a wallet app on this phone" : "Scan with a wallet app on your phone") : "Found in this browser"}</small></span>
          <span className="r-go"><Icon name="chev" /></span>
        </button>)}
        {connectError && <div className="alert light"><Icon name="alert" /><span>{connectError.message}</span></div>}
      </div>}
    </Sheet>}
  </div>;
}
