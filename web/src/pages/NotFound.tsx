import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { useDocumentMeta } from "@/lib/useDocumentMeta";
import { Board, wordStates } from "@/signal/board";
import { Words } from "@/signal/motion";
import "@/styles/signal-docs.css";

/** How long the board holds a word, and how long it takes to sweep to the other. */
const HOLD = 2400;
const SWEEP = 1100;

/**
 * The page that isn't there, said by the board: it shows 404, sweeps to
 * NO ROUTE, and back, and its lamps warm under the pointer.
 */
export default function NotFound() {
  useDocumentMeta({
    title: "Page not found — 3rike Pay",
    description: "That page doesn't exist.",
  });

  const { pathname } = useLocation();
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!canvas.current) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const board = new Board(canvas.current, {
      pointer: true,
      build: wordStates(["404", "NO ROUTE"]),
      drive: () => {
        if (still) return { from: 0, to: 0, t: 0 };
        const at = performance.now() % ((HOLD + SWEEP) * 2);
        const back = at >= HOLD + SWEEP;
        const into = back ? at - HOLD - SWEEP : at;
        return { from: back ? 1 : 0, to: back ? 0 : 1, t: Math.max(0, (into - HOLD) / SWEEP) };
      },
    });
    let alive = true;
    let raf = 0;
    const frame = (now: number): void => {
      board.last = now;
      if (board.visible) board.draw(now);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    void document.fonts?.load("700 40px Geist").then(() => {
      if (alive) board.resize();
    });
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      board.destroy();
    };
  }, []);

  return (
    <section className="sgd-lost">
      <div className="sgd-lost-say">
        {/* An empty state is an invitation to act, not an apology. */}
        <h1 className="sg-display" data-fx="words">
          <Words>
            This one isn&rsquo;t here.
            <br />
            The money <em>still is.</em>
          </Words>
        </h1>
        <p className="sg-lede">Head back to the start, or go straight to the chat and send something.</p>
        <div className="sgd-lost-row">
          <Link to="/" className="sg-btn sg-lamp">
            Back to home
          </Link>
          <Link to="/business" className="sg-btn sg-ghost">
            For business
          </Link>
        </div>
      </div>

      <p className="sgd-lost-read">
        <b>You asked for</b>
        <i>{pathname}</i>
      </p>
      <canvas ref={canvas} className="sg-board sgd-lost-board" aria-hidden="true" />
    </section>
  );
}
