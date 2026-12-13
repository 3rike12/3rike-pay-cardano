import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BANKS, FAQS } from "@/data/content";
import { WHATSAPP_DISPLAY, WHATSAPP_URL } from "@/lib/site";
import { Board, mountLines, tickerStates, wordStates } from "./board";
import { Words } from "./motion";

/**
 * The home page.
 *
 * It opens on two pinned scenes, each a lamp board that changes as the page
 * scrolls: a transfer (the amount, the bank, SENT) and then a stock order (the
 * company, the cost, BOUGHT). Below them, investing and sending taken apart,
 * everything else the chat does, who it is built on, and a closing field of
 * drifting lines. Everything below the first scene
 * moves with the scroll: see `motion.tsx` for how.
 */

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const span = (p: number, a: number, b: number): number => clamp01((p - a) / (b - a));

/** When each hero headline fades in and out, as fractions of the pinned scroll. */
const WINDOWS: [number, number, number, number][] = [
  [0, 0, 0.14, 0.24],
  [0.3, 0.42, 0.52, 0.62],
  [0.68, 0.8, 2, 3],
];

/** The same transfer, said six ways. `[text, understood]`. */
const PHRASINGS: { tokens: [string, boolean?][]; bank: string }[] = [
  { tokens: [["Send "], ["5k", true], [" to "], ["1234567890", true], [" "], ["GTBank", true]], bank: "GTBank" },
  { tokens: [["send "], ["5000", true], [" to "], ["1234567890", true], [" "], ["gtb", true]], bank: "GTBank" },
  {
    tokens: [["transfer "], ["five thousand", true], [" to "], ["1234567890", true], [" "], ["guaranty trust", true]],
    bank: "GTBank",
  },
  { tokens: [["1234567890", true], [" "], ["opay", true], [" "], ["5k", true]], bank: "Opay" },
  { tokens: [["pay "], ["5k", true], [" to "], ["1234567890", true], [" "], ["moniepoint", true]], bank: "Moniepoint" },
  { tokens: [["send "], ["₦5,000", true], [" to "], ["1234567890", true], [" "], ["zenith", true]], bank: "Zenith Bank" },
];

/** Everything the chat does. `type` is what you send, where there is one line for it. */
const PRODUCTS: { name: string; body: string; type?: string; soon?: boolean }[] = [
  { name: "Send money", body: "To any Nigerian bank on the NIP network, by name or by number.", type: "Send 5k to 1234567890 GTBank" },
  { name: "Stocks", body: "Tokenized US stocks from a dollar stocks wallet. You see the cost and confirm before anything is bought.", type: "buy $20 of Nvidia" },
  { name: "Research assistant", body: "Ask why a stock moved or what to buy with what you have. It explains and suggests; it never trades.", type: "why is Nvidia up?" },
  { name: "Add money", body: "By bank transfer or mobile money, or from any wallet on any chain. It lands as one balance in your own currency.", type: "bank, mobile money, any chain" },
  { name: "Get an account", body: "Verify with your NIN or BVN and a Nigerian account number is issued in the thread.", type: "Hi" },
  { name: "Check balance", body: "Your wallet and your bank account, returned together.", type: "balance" },
  { name: "Request a payment", body: "Send a link or a QR code and get paid. Merchants invoice customers and see every fee.", type: "link or QR code" },
  { name: "Cash out", body: "Move your balance to a Nigerian bank account.", type: "to your bank" },
  { name: "Treasury bills", body: "Put idle money to work in government bills, from the same chat.", soon: true },
];

/** The two pinned scenes: what the board shows, and the line of small print above it. */
const SEND_WORDS = ["5,000.00", "GTBANK", "SENT ✓"] as const;
const SEND_READOUT = [
  ["You type", "Send 5k to 1234567890 GTBank"],
  ["Paying", "ADAEZE OKONKWO, 1234567890"],
  ["Transfer complete", "Reference TRF-8C41E2"],
] as const;
const BUY_WORDS = ["NVIDIA", "$20.00", "BOUGHT ✓"] as const;
const BUY_READOUT = [
  ["You type", "buy $20 of Nvidia"],
  ["3rike Pay asks", "Reply YES to confirm or NO to cancel"],
  ["Order complete", "See everything you hold: my stocks"],
] as const;

/** What you can say about a stock, in the bot's own examples, and what comes back. */
const ASKS: { say: string; get: string }[] = [
  { say: "price of Tesla", get: "The price, a chart and the month's move." },
  { say: "why is Nvidia up?", get: "A plain answer from the research assistant, built from current prices and news, with the sources named." },
  { say: "I have 5000, what should I buy?", get: "A plan for the money you have. General information, not financial advice." },
  { say: "my stocks", get: "What you hold, and what it's worth." },
  { say: "sell half my Tesla", get: "What you get and the worst case, shown before you confirm." },
  { say: "watch Tesla 3%", get: "One message when it moves that much. 5% if you don't say." },
  { say: "morning brief", get: "Your stocks' prices each morning, until you say stop my morning brief." },
];

/** Questions about investing, answered from how the bot behaves. They sit with the general ones. */
const INVEST_FAQS: { q: string; a: string }[] = [
  {
    q: "Which stocks can I buy?",
    a: "Tokenized US stocks: a digital certificate that tracks the share, not the share itself. Ask for a company by name or ticker and you get its price, a chart and the month's move before you decide.",
  },
  {
    q: "What do I buy stocks with?",
    a: "Your stocks wallet, which is held in dollars. Move money into it from your balance, or pay dollars in from any wallet or chain. You can name the amount in dollars or in your own currency.",
  },
  {
    q: "Why do I have to prove my age?",
    a: "Buying stocks is for adults. You prove you are 18 or older once, with the Concordium ID app. Your documents and birth date stay on your phone; we only learn that you passed.",
  },
  {
    q: "Can I buy stocks from the United States?",
    a: "No. Stocks aren't available to people in the United States.",
  },
];
const QUESTIONS = [...FAQS.slice(0, 2), ...INVEST_FAQS, ...FAQS.slice(2)];

const PARTNERS: { name: string; role: string }[] = [
  { name: "Concordium", role: "Proves you are 18 or older before you buy stocks, without handing over your ID, and holds the research assistant's registration." },
  { name: "0x", role: "Fills stock orders at the best available price." },
  { name: "Base", role: "Where every balance settles, as USDC." },
  { name: "Relay", role: "Lets anyone pay in from any chain and any token." },
  { name: "AutoRamp", role: "Nigerian bank transfers, account numbers and cash-out." },
  { name: "Paycrest", role: "Naira in, digital dollars out." },
  { name: "Flutterwave", role: "Mobile money collection for merchants in Rwanda." },
  { name: "Privy", role: "Signs for the treasury wallet under a strict policy." },
  { name: "Toden", role: "Identity checks: ID document, selfie and liveness." },
  { name: "WhatsApp", role: "The whole interface, with encrypted Flows for your ID and PIN." },
];

const SAFETY: { title: string; body: string; how: string }[] = [
  {
    title: "Identity is verified before money moves",
    body: "Every account starts with an 11-digit NIN or BVN check and a one-time code sent to the phone number registered against that ID.",
    how: "NIN or BVN, plus OTP",
  },
  {
    title: "Your ID never travels in a chat message",
    body: "Verification happens inside an encrypted WhatsApp Flow: a sealed form, not a message in the thread anyone could scroll back to.",
    how: "WhatsApp Flow",
  },
  {
    title: "Your PIN is hashed, never stored",
    body: "PINs are hashed with bcrypt before they touch the database. Nobody at 3rike can read yours back, not support and not an engineer.",
    how: "bcrypt, cost 10",
  },
  {
    title: "Attempts are rate limited",
    body: "PIN entry and every sensitive endpoint sit behind per-device limits, so a stolen phone number cannot be brute-forced.",
    how: "60 attempts per 15 min",
  },
];

function ChatGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.7-5.1A8.5 8.5 0 1 1 21 11.5z" />
    </svg>
  );
}

function ChatButton({ big = false }: { big?: boolean }) {
  return (
    <a className={big ? "sg-btn sg-lamp sg-big" : "sg-btn sg-lamp"} href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">
      <ChatGlyph />
      Chat on WhatsApp
    </a>
  );
}

/**
 * A pinned scene: the words stay put while the board underneath sweeps from
 * one word to the next as you scroll through it. Its children are the
 * `.sg-beat` blocks, one per board word.
 */
function Scene({
  id,
  label,
  words,
  readout,
  children,
}: {
  id?: string;
  label: string;
  words: readonly string[];
  readout: readonly (readonly [string, string])[];
  children: ReactNode;
}) {
  const track = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const trackEl = track.current;
    const stageEl = stage.current;
    if (!trackEl || !stageEl || !canvas.current) return;

    const beats = stageEl.querySelectorAll<HTMLElement>(".sg-beat");
    let t1 = 0;
    let t2 = 0;
    const board = new Board(canvas.current, {
      pointer: true,
      build: wordStates(words),
      drive: () => (t2 > 0 ? { from: 1, to: 2, t: t2 } : { from: 0, to: 1, t: t1 }),
    });

    let alive = true;
    let raf = 0;
    const frame = (now: number): void => {
      const box = trackEl.getBoundingClientRect();
      // A scene that is nowhere near the screen has nothing to redraw.
      if (box.bottom > -200 && box.top < window.innerHeight + 200) {
        const room = box.height - window.innerHeight;
        const prog = room > 0 ? clamp01(-box.top / room) : 0;
        t1 = span(prog, 0.2, 0.42);
        t2 = span(prog, 0.56, 0.78);
        beats.forEach((beat, i) => {
          const w = WINDOWS[i];
          if (!w) return;
          const shown = i === 0 ? 1 : span(prog, w[0], w[1]);
          const gone = span(prog, w[2], w[3]);
          beat.style.setProperty("--in", String(shown));
          beat.style.setProperty("--out", String(gone));
          beat.toggleAttribute("data-live", shown > 0.6 && gone < 0.4);
        });
        const state = t2 > 0.5 ? "2" : t1 > 0.5 ? "1" : "0";
        if (stageEl.dataset.state !== state) stageEl.dataset.state = state;
        board.last = now;
        if (board.visible) board.draw(now);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    // The words are cut from the display face, so cut them again once it has loaded.
    void document.fonts?.load("700 40px Geist").then(() => {
      if (alive) board.resize();
    });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      board.destroy();
    };
  }, [words]);

  return (
    <section ref={track} id={id} className="sg-track" aria-label={label}>
      <div ref={stage} className="sg-stage" data-state="0">
        <div className="sg-beats">{children}</div>
        <div className="sg-readout" aria-hidden="true">
          {readout.map(([key, value], i) => (
            <span key={key} data-s={i}>
              <b>{key}</b>
              <i>{value}</i>
            </span>
          ))}
        </div>
        <canvas ref={canvas} className="sg-board" aria-hidden="true" />
      </div>
    </section>
  );
}

const SHOWN = { "--in": 1 } as CSSProperties;

export default function Landing() {
  const asksCanvas = useRef<HTMLCanvasElement>(null);
  const tickerCanvas = useRef<HTMLCanvasElement>(null);
  const linesCanvas = useRef<HTMLCanvasElement>(null);
  const [said, setSaid] = useState(0);

  useEffect(() => {
    if (!asksCanvas.current || !tickerCanvas.current || !linesCanvas.current) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const tickers = [
      new Board(asksCanvas.current, { ticker: true, build: tickerStates(ASKS.map((ask) => ask.say)) }),
      new Board(tickerCanvas.current, { ticker: true, build: tickerStates(BANKS) }),
    ];

    // How hard the page is being scrolled, -1 to 1. The tickers and the closing lines both lean on it.
    let speed = 0;
    let lastY = window.scrollY;
    let lastT = performance.now();
    const stopLines = mountLines(linesCanvas.current, () => speed);

    let alive = true;
    let raf = 0;
    const frame = (now: number): void => {
      const y = window.scrollY;
      const push = Math.max(-1, Math.min(1, (y - lastY) / Math.max(1, now - lastT) / 2.4));
      speed += (push - speed) * 0.12;
      lastY = y;
      lastT = now;
      tickers.forEach((board, i) => {
        // The words roll on their own, and race (or run backwards) with the scroll. The two run opposite ways.
        const way = i % 2 ? 1 : -1;
        if (!reduce && board.last) board.off += ((now - board.last) / 1000) * way * (18 + speed * 520);
        board.last = now;
        if (board.visible) board.draw(now);
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    void document.fonts?.load("700 40px Geist").then(() => {
      if (alive) tickers.forEach((board) => board.resize());
    });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      tickers.forEach((board) => board.destroy());
      stopLines();
    };
  }, []);

  const phrasing = PHRASINGS[said];

  return (
    <>
      {/* ---- Scene one: a transfer ---- */}
      <Scene label="A transfer, from your message to the receipt" words={SEND_WORDS} readout={SEND_READOUT}>
        <div className="sg-beat sg-first" style={SHOWN} data-live="">
          <h1 className="sg-display">
            <Words>
              Send money. Buy stocks.
              <br />
              The way you&rsquo;d <em>say it.</em>
            </Words>
          </h1>
          <p>
            A wallet and a broker in one WhatsApp chat. Buy US stocks, send to any Nigerian bank, and top up by bank
            transfer, mobile money or crypto.
          </p>
          <div className="sg-row">
            <ChatButton />
            <a className="sg-btn sg-ghost" href="#invest">See how investing works</a>
          </div>
          <span className="sg-hint">Scroll to follow ₦5,000 to the bank</span>
        </div>
        <div className="sg-beat">
          <h2 className="sg-display">
            <Words>
              See the name
              <br />
              before it <em>moves.</em>
            </Words>
          </h2>
          <p>3rike Pay resolves the account and shows you who you&rsquo;re about to pay. Nothing moves until you tap.</p>
        </div>
        <div className="sg-beat">
          <h2 className="sg-display">
            <Words>
              A receipt,
              <br />
              not a <em>spinner.</em>
            </Words>
          </h2>
          <p>The money moves on the NIP rails and the reference lands in the thread.</p>
        </div>
      </Scene>

      {/* ---- Scene two: a stock order ---- */}
      <Scene id="invest" label="A stock order, from your message to the shares" words={BUY_WORDS} readout={BUY_READOUT}>
        <div className="sg-beat" style={SHOWN} data-live="">
          <h2 className="sg-display" data-fx="words">
            <Words>
              Buy US stocks
              <br />
              by <em>asking.</em>
            </Words>
          </h2>
          <p>
            Tokenized US stocks, bought from a dollar stocks wallet in the same chat. Name the company and the amount, in
            dollars or in your own currency.
          </p>
          <span className="sg-hint">Keep scrolling to place the order</span>
        </div>
        <div className="sg-beat">
          <h2 className="sg-display">
            <Words>
              See the cost
              <br />
              before you say <em>yes.</em>
            </Words>
          </h2>
          <p>
            One message shows what you pay, what you get and the worst price you could get. Nothing is debited until you
            reply yes, and the quote is good for five minutes.
          </p>
        </div>
        <div className="sg-beat">
          <h2 className="sg-display">
            <Words>
              Then ask what
              <br />
              it&rsquo;s <em>worth.</em>
            </Words>
          </h2>
          <p>
            The shares land in your stocks wallet. Say <code>my stocks</code> to see what you hold and what it&rsquo;s
            worth, or <code>sell half my Nvidia</code> to take some out.
          </p>
        </div>
      </Scene>

      {/* ---- Investing, taken apart ---- */}
      <section className="sg-act" id="markets">
        <div className="sg-wrap sg-split">
          <h2 data-fx="words">
            <Words>
              A broker that
              <br />
              answers <em>back.</em>
            </Words>
          </h2>
          <p className="sg-lede" data-fx="rise">
            Ask why a stock moved, what to do with the money you have, or to be told when something moves. The research
            assistant explains and suggests. It never trades: you confirm every order yourself.
          </p>
        </div>
        <canvas ref={asksCanvas} className="sg-board sg-ticker" aria-hidden="true" />
        <div className="sg-wrap">
          <ul className="sg-lines sg-asks">
            {ASKS.map((ask) => (
              <li key={ask.say} data-fx="row" data-fx-span="0.4" data-fx-c="">
                <h3>{ask.say}</h3>
                <p>{ask.get}</p>
              </li>
            ))}
          </ul>

          <div className="sg-proof" data-fx="flip">
            <div>
              <span className="sg-kick">Verified human</span>
              <h3>You, proven 18 or older.</h3>
              <p>
                Before your first buy you prove you are an adult in the Concordium ID app. It is a zero-knowledge proof
                made on your phone: your documents and birth date stay there, and we only learn that you passed.
              </p>
              <code>verify me</code>
            </div>
            <div>
              <span className="sg-kick">Verified agent</span>
              <h3>The assistant, on the registry.</h3>
              <p>
                The research assistant is registered in the Concordium Agent Registry with its card hash recorded
                on-chain, so you can check that the assistant you are talking to is the registered one.
              </p>
              <code>Concordium Agent Registry</code>
            </div>
          </div>
          <p className="sg-status">Both checks run on Concordium testnet today. Mainnet is next.</p>

          <ul className="sg-fine" data-fx="stagger">
            <li>
              <b>Fund it your way</b>
              <span>
                Move money into your stocks wallet from your balance, or pay dollars in from any wallet on any chain.
                Top up your balance by bank transfer or mobile money.
              </span>
            </li>
            <li>
              <b>
                Treasury bills <span className="sg-tag">Coming soon</span>
              </b>
              <span>Government bills for the money you are not using, from the same chat.</span>
            </li>
            <li>
              <b>The small print</b>
              <span>
                Tokenized stocks are a digital certificate that tracks the share, not the share itself. Stocks
                aren&rsquo;t available to people in the United States.
              </span>
            </li>
          </ul>
        </div>
      </section>

      {/* ---- One sentence ---- */}
      <section className="sg-act" id="form">
        <div className="sg-wrap sg-split">
          <div className="sg-head">
            <h2 data-fx="words">
              <Words>
                One sentence is
                <br />
                the whole <em>form.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">
              No amount field, no bank dropdown, no account-number box. Change the wording as much as you like. The three
              things 3rike Pay needs come out the same every time.
            </p>
            <div className="sg-says" data-fx="stagger" role="group" aria-label="Ways to say it">
              {PHRASINGS.map((p, i) => (
                <button key={i} type="button" aria-pressed={i === said} onClick={() => setSaid(i)}>
                  {p.tokens.map((token) => token[0]).join("")}
                </button>
              ))}
            </div>
          </div>
          <div className="sg-ticket" data-fx="tilt">
            <p className="sg-typed" aria-live="polite">
              {phrasing.tokens.map(([text, understood], i) =>
                understood ? <span key={i} className="sg-tok">{text}</span> : <span key={i}>{text}</span>
              )}
            </p>
            <dl className="sg-parsed">
              <div><dt>Amount</dt><dd>₦5,000.00</dd><small>digits, k, or words</small></div>
              <div><dt>Account</dt><dd>1234567890</dd><small>any 10-digit number</small></div>
              <div><dt>Bank</dt><dd>{phrasing.bank}</dd><small>nickname or full name</small></div>
            </dl>
            <p className="sg-foot">The name on the account is shown to you in WhatsApp before anything is sent.</p>
          </div>
        </div>
      </section>

      {/* ---- Three messages ---- */}
      <section className="sg-act" id="how">
        <div className="sg-wrap">
          <div className="sg-split">
            <h2 data-fx="words">
              <Words>
                Three messages,
                <br />
                start to <em>finish.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">This is the wording the bot sends today, in the order it sends it.</p>
          </div>
          <ol className="sg-route" data-fx="route" data-fx-span="0.85" data-fx-t="">
            <li data-fx="stop">
              <span className="sg-stop">1</span>
              <h3>Talk</h3>
              <p className="sg-what">Say it how you&rsquo;d say it. One sentence is the whole form.</p>
              <p className="sg-msg sg-you">Send 5k to 1234567890 GTBank</p>
              <p className="sg-note">One line, any Nigerian bank</p>
            </li>
            <li data-fx="stop">
              <span className="sg-stop">2</span>
              <h3>Confirm</h3>
              <p className="sg-what">See the name before you send. 3rike Pay shows you who you&rsquo;re about to pay.</p>
              <div className="sg-msg sg-bot">
                Confirm transfer:
                <dl>
                  <dt>Amount</dt><dd>₦5,000.00</dd>
                  <dt>Recipient</dt><dd>ADAEZE OKONKWO</dd>
                  <dt>Bank</dt><dd>GTBank</dd>
                </dl>
                <div className="sg-choices" aria-hidden="true"><span>Yes, send it</span><span>No, cancel</span></div>
              </div>
              <p className="sg-note">Nothing moves until you tap</p>
            </li>
            <li data-fx="stop">
              <span className="sg-stop">3</span>
              <h3>Done</h3>
              <p className="sg-what">A receipt, not a spinner. The reference lands in the thread.</p>
              <div className="sg-msg sg-bot">
                Transfer of ₦5,000.00 to ADAEZE OKONKWO initiated!
                <dl>
                  <dt>Transfer complete</dt><dd>₦5,000.00</dd>
                  <dt>Reference</dt><dd className="sg-mono">TRF-8C41E2</dd>
                </dl>
              </div>
              <p className="sg-note">Every transfer gets a reference</p>
            </li>
          </ol>
        </div>
      </section>

      {/* ---- Banks ---- */}
      <section className="sg-act" id="banks">
        <div className="sg-wrap sg-split">
          <h2 data-fx="words">
            <Words>
              Every bank on
              <br />
              the <em>network.</em>
            </Words>
          </h2>
          <p className="sg-lede" data-fx="rise">
            The commercial banks, the microfinance banks, and wallets like Opay, PalmPay, Kuda and Moniepoint. Short names
            work too: type <code>gtb</code>, <code>zenith</code> or <code>opay</code>.
          </p>
        </div>
        <canvas ref={tickerCanvas} className="sg-board sg-ticker" aria-hidden="true" />
        <div className="sg-wrap">
          <ul className="sg-banks" data-fx="stagger">
            {BANKS.map((bank) => <li key={bank}>{bank}</li>)}
          </ul>
        </div>
      </section>

      {/* ---- Everything else ---- */}
      <section className="sg-act" id="can">
        <div className="sg-wrap">
          <div className="sg-split">
            <h2 data-fx="words">
              <Words>
                More than
                <br />
                sending <em>money.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">
              One chat does what used to take a bank app, a broker and an exchange. Each line below starts with a message.
            </p>
          </div>
          <ul className="sg-lines">
            {PRODUCTS.map((product) => (
              <li key={product.name} data-fx="row" data-fx-span="0.4" data-fx-c="">
                <h3>{product.name}</h3>
                <p>{product.body}</p>
                <code>{product.type ?? ""}</code>
                <span className={product.soon ? "sg-tag" : "sg-tag sg-live"}>{product.soon ? "Coming soon" : "In WhatsApp"}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ---- Everything it does, running past ---- */}
      <div className="sg-band" data-fx="band" data-fx-t="" data-fx-v="" aria-hidden="true">
        {[0, 1].map((row) => (
          <div key={row}>
            {[...PRODUCTS, ...PRODUCTS, ...PRODUCTS].map((product, i) => (
              <span key={i}>
                {(i + row) % 2 ? <em>{product.name}</em> : product.name}
                <i />
              </span>
            ))}
          </div>
        ))}
      </div>

      {/* ---- Partners ---- */}
      <section className="sg-act" id="partners">
        <div className="sg-wrap">
          <div className="sg-split">
            <h2 data-fx="words">
              <Words>
                Built on rails
                <br />
                you can <em>name.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">3rike Pay is the chat. Underneath it, each job is done by a network or partner built for it.</p>
          </div>
          <ul className="sg-partners" data-fx="flip">
            {PARTNERS.map((partner) => (
              <li key={partner.name}>
                <b>{partner.name}</b>
                <span>{partner.role}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ---- Safety ---- */}
      <section className="sg-act" id="safety">
        <div className="sg-wrap">
          <div className="sg-split">
            <h2 data-fx="words">
              <Words>
                Boring where
                <br />
                it <em>counts.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">Four things stand between a stranger and your money. Each one is a named mechanism.</p>
          </div>
          <dl className="sg-safe">
            {SAFETY.map((item) => (
              <div key={item.title} data-fx="rule" data-fx-span="0.4">
                <dt>{item.title}</dt>
                <dd>{item.body}</dd>
                <dd className="sg-how">{item.how}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ---- Questions ---- */}
      <section className="sg-act" id="questions">
        <div className="sg-wrap sg-split">
          <h2 data-fx="words">
            <Words>
              Questions,
              <br />
              <em>answered.</em>
            </Words>
          </h2>
          <div className="sg-faq" data-fx="stagger">
            {QUESTIONS.map((faq, i) => (
              <details key={faq.q} open={i === 0}>
                <summary>{faq.q}</summary>
                <p>{faq.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ---- Close ---- */}
      <section className="sg-finale">
        <canvas ref={linesCanvas} aria-hidden="true" />
        <div className="sg-inner">
          <h2 className="sg-display" data-fx="words">
            <Words>
              Your bank is
              <br />
              one message <em>away.</em>
            </Words>
          </h2>
          <p className="sg-lede" data-fx="rise">
            Say hi and 3rike Pay will walk you through it. Two minutes to an account, then you send, get paid and invest
            from the same chat.
          </p>
          <div className="sg-row" data-fx="rise">
            <ChatButton big />
          </div>
          <span className="sg-num">WhatsApp {WHATSAPP_DISPLAY}</span>
        </div>
      </section>
    </>
  );
}
