import { useEffect, useRef, useState } from "react";
import { BUSINESS_FAQS, BUSINESS_STEPS } from "@/data/content";
import { PLATFORM_FEE_PERCENT } from "@/data/fees";
import { WHATSAPP_DISPLAY, WHATSAPP_URL } from "@/lib/site";
import { Board, mountLines, wordStates } from "./board";
import { Words } from "./motion";
import "@/styles/signal-business.css";

/**
 * The business page: the chat as a till.
 *
 * It opens on the till's own display, which goes from INVOICE to the amount
 * to PAID as the page scrolls. Further down the visitor rings up an order
 * themselves and the receipt is worked out in front of them, at the real rate.
 */

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const span = (p: number, a: number, b: number): number => clamp01((p - a) / (b - a));

/** When each hero headline fades in and out, as fractions of the pinned scroll. */
const WINDOWS: [number, number, number, number][] = [
  [0, 0, 0.14, 0.24],
  [0.3, 0.42, 0.52, 0.62],
  [0.68, 0.8, 2, 3],
];

/** The order from the invoice the bot's own example thread raises. Prices are per item, in RWF. */
const MENU = [
  { name: "Brochette", price: 1500 },
  { name: "Chips", price: 1000 },
  { name: "Water", price: 500 },
] as const;
const ONE_OF_EACH = [1, 1, 1];

/**
 * What that one-of-each invoice really settled as. The processor's charge
 * depends on how the customer pays, so this is the only order it is quoted for.
 */
const SETTLED = { total: 3000, processor: 158.03, credited: 2691.97 };

const rwf = (n: number): string => `RWF ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
/** The FAQ copy is shared with the old page; set its asides with commas here. */
const plain = (s: string): string => s.replace(/\s—\s/g, ", ");

function ChatGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.7-5.1A8.5 8.5 0 1 1 21 11.5z" />
    </svg>
  );
}

export default function BusinessPage() {
  const track = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const heroCanvas = useRef<HTMLCanvasElement>(null);
  const tillCanvas = useRef<HTMLCanvasElement>(null);
  const linesCanvas = useRef<HTMLCanvasElement>(null);

  const [qty, setQty] = useState<number[]>(ONE_OF_EACH);
  const total = MENU.reduce((sum, item, i) => sum + item.price * qty[i], 0);
  const fee = (total * PLATFORM_FEE_PERCENT) / 100;
  const isSettled = qty.every((n, i) => n === ONE_OF_EACH[i]);
  const order = MENU.map((item, i) => ({ ...item, qty: qty[i] })).filter((item) => item.qty > 0);

  // The till's display sweeps from the last total to the new one.
  const till = useRef<Board | null>(null);
  const shown = useRef<[string, string]>([rwf(total), rwf(total)]);
  const sweptAt = useRef(-1e6);

  useEffect(() => {
    const trackEl = track.current;
    const stageEl = stage.current;
    if (!trackEl || !stageEl || !heroCanvas.current || !tillCanvas.current || !linesCanvas.current) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const beats = stageEl.querySelectorAll<HTMLElement>(".sgb-beat");
    let t1 = 0;
    let t2 = 0;

    const scrub = (): void => {
      const box = trackEl.getBoundingClientRect();
      const room = box.height - window.innerHeight;
      const prog = room > 0 ? clamp01(-box.top / room) : 0;
      t1 = span(prog, 0.2, 0.42);
      t2 = span(prog, 0.56, 0.78);
      beats.forEach((beat, i) => {
        const w = WINDOWS[i];
        if (!w) return;
        const inn = i === 0 ? 1 : span(prog, w[0], w[1]);
        const out = span(prog, w[2], w[3]);
        beat.style.setProperty("--in", String(inn));
        beat.style.setProperty("--out", String(out));
        beat.toggleAttribute("data-live", inn > 0.6 && out < 0.4);
      });
      const state = t2 > 0.5 ? "2" : t1 > 0.5 ? "1" : "0";
      if (stageEl.dataset.state !== state) stageEl.dataset.state = state;
    };

    const tillBoard = new Board(tillCanvas.current, {
      build: (cols, rows) => wordStates(shown.current)(cols, rows),
      drive: () => ({ from: 0, to: 1, t: reduce ? 1 : clamp01((performance.now() - sweptAt.current) / 520) }),
    });
    till.current = tillBoard;
    const boards = [
      new Board(heroCanvas.current, {
        pointer: true,
        build: wordStates(["INVOICE", "RWF 3,000", "PAID ✓"]),
        drive: () => (t2 > 0 ? { from: 1, to: 2, t: t2 } : { from: 0, to: 1, t: t1 }),
      }),
      tillBoard,
    ];
    const stopLines = mountLines(linesCanvas.current);

    let alive = true;
    let raf = 0;
    const frame = (now: number): void => {
      scrub();
      for (const board of boards) {
        board.last = now;
        if (board.visible) board.draw(now);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    // The words are cut from the display face, so cut them again once it has loaded.
    void document.fonts?.load("700 40px Geist").then(() => {
      if (alive) boards.forEach((board) => board.resize());
    });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      boards.forEach((board) => board.destroy());
      till.current = null;
      stopLines();
    };
  }, []);

  useEffect(() => {
    const next = rwf(total);
    if (shown.current[1] === next) return;
    shown.current = [shown.current[1], next];
    sweptAt.current = performance.now();
    till.current?.resize();
  }, [total]);

  const step = (i: number, by: number): void =>
    setQty((was) => was.map((n, at) => (at === i ? Math.max(0, Math.min(9, n + by)) : n)));

  return (
    <>
      {/* ---- The till's display ---- */}
      <section ref={track} className="sgb-track" aria-label="An invoice, from the order to the money in your wallet">
        <div ref={stage} className="sgb-stage" data-state="0">
          <div className="sgb-beats">
            <div className="sgb-beat" style={{ "--in": 1 } as React.CSSProperties} data-live="">
              <span className="sgb-where">
                <i aria-hidden="true" />
                For businesses in Rwanda
              </span>
              <h1 className="sg-display sgb-display">
                Get paid before
                <br />
                they <em>leave.</em>
              </h1>
              <p>
                Type the order and send the request. The prompt opens on your customer&rsquo;s own mobile money and the money
                settles into your wallet.
              </p>
              <div className="sgb-row">
                <a className="sg-btn sg-lamp" href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">
                  <ChatGlyph />
                  Start billing customers
                </a>
                <a className="sg-btn sg-ghost" href="#fees">See what it costs</a>
              </div>
            </div>
            <div className="sgb-beat">
              <h2 className="sg-display sgb-display">
                The prompt opens
                <br />
                on <em>their phone.</em>
              </h2>
              <p>
                They approve the payment on their own mobile money: MTN, Airtel or KTRN. No account number to copy, no
                screenshot to send you.
              </p>
            </div>
            <div className="sgb-beat">
              <h2 className="sg-display sgb-display">
                Money lands,
                <br />
                fees <em>itemised.</em>
              </h2>
              <p>
                The platform fee and the processor&rsquo;s charge are shown separately, with your new balance, on every paid
                invoice.
              </p>
            </div>
          </div>

          <div className="sgb-readout" aria-hidden="true">
            <span data-s="0"><b>You type</b><i>1 x Brochette 1500, 1 x Chips 1000, 1 x Water 500</i></span>
            <span data-s="1"><b>On the customer&rsquo;s phone</b><i>A payment prompt to approve</i></span>
            <span data-s="2"><b>Invoice paid</b><i>Credited to wallet RWF 2,691.97</i></span>
          </div>

          <canvas ref={heroCanvas} className="sg-board" aria-hidden="true" />
        </div>
      </section>

      {/* ---- Order to settled ---- */}
      <section className="sg-act" id="flow">
        <div className="sg-wrap">
          <div className="sg-split">
            <h2 data-fx="words">
              <Words>
                From order to settled,
                <br />
                in one <em>thread.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">
              Four steps, all of them in the chat you already use. The messages on the right are the ones the bot sends.
            </p>
          </div>

          <ol className="sgb-steps">
            <li className="sgb-step" data-fx="step" data-fx-t="">
              <span className="sgb-num">1</span>
              <div className="sgb-say">
                <span className="sgb-label">{BUSINESS_STEPS[0].label}</span>
                <h3>{BUSINESS_STEPS[0].title}</h3>
                <p>{BUSINESS_STEPS[0].body}</p>
              </div>
              <div className="sgb-thread" data-fx="stagger">
                <p className="sgb-msg sgb-you">New invoice</p>
                <p className="sgb-msg sgb-bot">
                  What is the customer buying? One item per line, like:
                  <code>2 x Brochette 3000</code>
                </p>
              </div>
            </li>

            <li className="sgb-step" data-fx="step" data-fx-t="">
              <span className="sgb-num">2</span>
              <div className="sgb-say">
                <span className="sgb-label">{BUSINESS_STEPS[1].label}</span>
                <h3>{BUSINESS_STEPS[1].title}</h3>
                <p>{BUSINESS_STEPS[1].body}</p>
              </div>
              <div className="sgb-thread" data-fx="stagger">
                <p className="sgb-msg sgb-you">
                  1 x Brochette 1500
                  <br />
                  1 x Chips 1000
                  <br />
                  1 x Water 500
                </p>
                <div className="sgb-msg sgb-bot">
                  <b>Invoice summary</b>
                  <dl>
                    <dt>1 x Brochette</dt><dd>RWF 1,500</dd>
                    <dt>1 x Chips</dt><dd>RWF 1,000</dd>
                    <dt>1 x Water</dt><dd>RWF 500</dd>
                    <dt className="sgb-sum">Total</dt><dd className="sgb-sum">RWF 3,000</dd>
                    <dt>Status</dt><dd>Pending</dd>
                    <dt>Expires</dt><dd>in 30 minutes</dd>
                  </dl>
                  <span className="sgb-choice" aria-hidden="true">Send to customer</span>
                </div>
              </div>
            </li>

            <li className="sgb-step" data-fx="step" data-fx-t="">
              <span className="sgb-num">3</span>
              <div className="sgb-say">
                <span className="sgb-label">{BUSINESS_STEPS[2].label}</span>
                <h3>{BUSINESS_STEPS[2].title}</h3>
                <p>{BUSINESS_STEPS[2].body}</p>
              </div>
              <div className="sgb-thread" data-fx="stagger">
                <p className="sgb-msg sgb-bot">
                  I&rsquo;ve sent the payment request to the customer. Their phone is showing a payment prompt to approve.
                </p>
              </div>
            </li>

            <li className="sgb-step" data-fx="step" data-fx-t="">
              <span className="sgb-num">4</span>
              <div className="sgb-say">
                <span className="sgb-label">{BUSINESS_STEPS[3].label}</span>
                <h3>{BUSINESS_STEPS[3].title}</h3>
                <p>{BUSINESS_STEPS[3].body}</p>
              </div>
              <div className="sgb-thread" data-fx="stagger">
                <div className="sgb-msg sgb-bot">
                  <b className="sgb-paid"><i aria-hidden="true" />Invoice paid</b>
                  <dl>
                    <dt>Invoice total</dt><dd>RWF 3,000</dd>
                    <dt>Platform fee (5%)</dt><dd>−RWF 150</dd>
                    <dt>Flutterwave charge</dt><dd>−RWF 158.03</dd>
                    <dt className="sgb-sum">Credited to wallet</dt><dd className="sgb-sum">RWF 2,691.97</dd>
                    <dt>New balance</dt><dd>RWF 48,691.97</dd>
                  </dl>
                </div>
              </div>
            </li>
          </ol>
        </div>
      </section>

      {/* ---- What you put down ---- */}
      <section className="sg-act" id="drop">
        <div className="sg-wrap">
          <div className="sg-split">
            <h2 data-fx="words">
              <Words>
                Three things you
                <br />
                can <em>put down.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">
              Your customer does not need 3rike Pay, and they do not need WhatsApp either. The prompt arrives on their mobile
              money and they approve it on their own phone.
            </p>
          </div>
          <ul className="sgb-drops">
            <li data-fx="strike"><span>The POS terminal</span></li>
            <li data-fx="strike"><span>The account number you dictate</span></li>
            <li data-fx="strike"><span>The screenshot you chase</span></li>
          </ul>
          <div className="sgb-nets" data-fx="stagger">
            <span>MTN</span>
            <span>Airtel</span>
            <span>KTRN</span>
            <p>Your customer&rsquo;s network is read from their number. Collected in RWF.</p>
          </div>
        </div>
      </section>

      {/* ---- Ring it up ---- */}
      <section className="sg-act" id="fees">
        <div className="sg-wrap sg-split">
          <div className="sgb-pad">
            <h2 data-fx="words">
              <Words>
                You see every franc
                <br />
                that <em>moved.</em>
              </Words>
            </h2>
            <p className="sg-lede" data-fx="rise">
              One rate, shown in full on the receipt. Your wallet is credited the gross and the fees come off as separate
              entries you can inspect. Ring up an order and watch it happen.
            </p>

            <ul className="sgb-menu" data-fx="stagger">
              {MENU.map((item, i) => (
                <li key={item.name}>
                  <b>{item.name}</b>
                  <span className="sgb-each">{rwf(item.price)} each</span>
                  <span className="sgb-stepper">
                    <button type="button" onClick={() => step(i, -1)} disabled={qty[i] === 0} aria-label={`One less ${item.name}`}>
                      −
                    </button>
                    <output aria-live="polite" aria-label={`${item.name} quantity`}>{qty[i]}</output>
                    <button type="button" onClick={() => step(i, 1)} disabled={qty[i] === 9} aria-label={`One more ${item.name}`}>
                      +
                    </button>
                  </span>
                </li>
              ))}
            </ul>

            <div className="sgb-typed" data-fx="rise">
              <span>What you type in the chat</span>
              <pre>{order.length ? order.map((item) => `${item.qty} x ${item.name} ${item.price}`).join("\n") : "Add an item to raise an invoice"}</pre>
            </div>
          </div>

          <div className="sgb-till" data-fx="tilt">
            <div className="sgb-till-top">
              <span>The customer&rsquo;s prompt</span>
              <span>Expires in 30 minutes</span>
            </div>
            <canvas ref={tillCanvas} className="sg-board sgb-till-board" aria-hidden="true" />
            <dl className="sgb-receipt" aria-live="polite">
              <div>
                <dt>Invoice total<small>What the customer approves on their phone</small></dt>
                <dd>{rwf(total)}</dd>
              </div>
              <div>
                <dt>Platform fee ({PLATFORM_FEE_PERCENT}%)<small>3rike keeps {PLATFORM_FEE_PERCENT}% of collected invoices</small></dt>
                <dd>−{rwf(fee)}</dd>
              </div>
              <div>
                <dt>Processor charge<small>Booked as its own line, never folded into our fee</small></dt>
                <dd className={isSettled ? undefined : "sgb-open"}>
                  {isSettled ? `−${rwf(SETTLED.processor)}` : "Varies with how they pay"}
                </dd>
              </div>
              <div className="sgb-credit">
                <dt>{isSettled ? "Credited to your wallet" : "After the platform fee"}</dt>
                <dd>{rwf(isSettled ? SETTLED.credited : total - fee)}</dd>
              </div>
            </dl>
            <p className="sgb-note">
              {isSettled
                ? "One of each is a real RWF 3,000 invoice collected over mobile money, not a model. Change the order and the platform fee follows it exactly."
                : "The processor's charge varies with the payment method, so it is only quoted for the real one-of-each invoice. It is listed on your receipt next to the platform fee."}
            </p>
          </div>
        </div>
      </section>

      {/* ---- Questions ---- */}
      <section className="sg-act" id="faq">
        <div className="sg-wrap sg-split">
          <h2 data-fx="words">
            <Words>
              What shop
              <br />
              owners <em>ask.</em>
            </Words>
          </h2>
          <div className="sg-faq" data-fx="stagger">
            {BUSINESS_FAQS.map((faq, i) => (
              <details key={faq.q} open={i === 0}>
                <summary>{faq.q}</summary>
                <p>{plain(faq.a)}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ---- Close ---- */}
      <section className="sgb-finale">
        <canvas ref={linesCanvas} aria-hidden="true" />
        <div className="sgb-inner">
          <h2 className="sg-display" data-fx="words">
            <Words>
              Start billing from
              <br />
              your <em>chat.</em>
            </Words>
          </h2>
          <p className="sg-lede" data-fx="rise">
            Say hi, set up your business profile, and raise your first invoice in the same conversation.
          </p>
          <a className="sg-btn sg-lamp sg-big" href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer" data-fx="rise">
            <ChatGlyph />
            Start billing customers
          </a>
          <span className="sgb-number">WhatsApp {WHATSAPP_DISPLAY}</span>
        </div>
      </section>
    </>
  );
}
