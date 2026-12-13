import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { useDocumentMeta } from "@/lib/useDocumentMeta";
import { WHATSAPP_URL } from "@/lib/site";
import { DOC_SECTIONS, type Block, type DocSection } from "@/data/docs";
import { Board, wordStates } from "@/signal/board";
import { Words } from "@/signal/motion";
import "@/styles/signal-docs.css";

/**
 * The user manual.
 *
 * One section per route rather than one long scroll. Eighteen sections is a
 * forty-minute page if you stack them, and nobody reads a manual that way —
 * they arrive from a search or a support reply wanting one answer. A route
 * each means every answer has its own link, the sidebar always shows where
 * you are, and the reader's position survives a reload.
 *
 * Every bot message quoted here is the real string, formatted the way
 * WhatsApp formats it, so what a reader sees on this page is what they will
 * see in the chat. That is the whole reason the transcripts are styled as
 * threads and not as code blocks.
 *
 * The sections read as stops on a line: the one you are at is lit, and the
 * number plate beside the title sweeps to the new number when you move on.
 * Every slash command in the text is set the way the landing page sets what
 * you type, in mono with a lamp underline.
 */

/* ---------------------------------------------------------------- blocks -- */

const pad = (n: number): string => String(n).padStart(2, "0");

/** A slash command, at the start of the text or after a space or an opening mark. */
const COMMAND = /(^|[\s("'\[“•])(\/[a-z][a-z-]*[a-z])(?![\w/])/g;

function withCommands(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const find = new RegExp(COMMAND.source, "g");
  let last = 0;
  for (let hit = find.exec(text); hit; hit = find.exec(text)) {
    const at = hit.index + hit[1].length;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <code key={`${key}-${at}`} className="sgd-cmd">
        {hit[2]}
      </code>
    );
    last = at + hit[2].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** WhatsApp's own `*bold*`, plus the commands. `typed` text is already a command, so it is left alone. */
function formatted(text: string, typed = false) {
  return text.split(/(\*[^*\n]+\*)/g).map((part, index) => {
    const bold = part.startsWith("*") && part.endsWith("*") && part.length > 2;
    const words = bold ? part.slice(1, -1) : part;
    const inner = typed ? words : withCommands(words, String(index));
    return bold ? <strong key={index}>{inner}</strong> : <span key={index}>{inner}</span>;
  });
}

function Note({ title, text, tone = "green" }: { title: string; text: string; tone?: "green" | "amber" | "blue" }) {
  return (
    <aside className="sgd-note" data-tone={tone} data-fx="rise">
      <b>{title}</b>
      <p>{formatted(text)}</p>
    </aside>
  );
}

/** A transcript. The reader should recognise it as their own chat window. */
function Chat({ lines }: { lines: { from: "you" | "bot"; text: string }[] }) {
  return (
    <div className="sgd-thread" data-fx="stagger">
      {lines.map((line, index) => (
        <div key={index} className="sgd-line" data-from={line.from}>
          <p className="sgd-bubble">
            <span className="sgd-who">{line.from === "you" ? "You" : "3rike Pay"}</span>
            {formatted(line.text, line.from === "you")}
          </p>
        </div>
      ))}
    </div>
  );
}

function Table({ head, rows }: { head: readonly string[]; rows: string[][] }) {
  return (
    <div className="sgd-scroll">
      <table className="sgd-table" data-cols={head.length}>
        <thead>
          <tr>
            {head.map((cell) => (
              <th key={cell} scope="col">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex}>{formatted(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The arithmetic behind a receipt, lined up so it can be checked. */
function Ledger({ rows, total }: { rows: [string, string][]; total: [string, string] }) {
  return (
    <dl className="sgd-ledger" data-fx="rise">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      <div className="sgd-total">
        <dt>{total[0]}</dt>
        <dd>{total[1]}</dd>
      </div>
    </dl>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.k) {
          case "p":
            return <p key={index}>{formatted(block.text)}</p>;

          case "h3":
            return <h3 key={index}>{block.text}</h3>;

          case "ul":
            return (
              <ul key={index} className="sgd-dots">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{formatted(item)}</li>
                ))}
              </ul>
            );

          case "steps":
            return (
              <ol key={index} className="sgd-steps">
                {block.items.map((step, stepIndex) => (
                  <li key={stepIndex}>
                    <span>{stepIndex + 1}</span>
                    <div>
                      <b>{formatted(step.title)}</b>
                      <p>{formatted(step.text)}</p>
                    </div>
                  </li>
                ))}
              </ol>
            );

          case "chat":
            return <Chat key={index} lines={block.lines} />;

          case "table":
            return <Table key={index} head={block.head} rows={block.rows} />;

          case "ledger":
            return <Ledger key={index} rows={block.rows} total={block.total} />;

          case "note":
            return <Note key={index} title={block.title} text={block.text} tone={block.tone} />;
        }
      })}
    </>
  );
}

/* ----------------------------------------------------------------- stops -- */

function Stops({ at, onPick }: { at: number; onPick?: () => void }) {
  return (
    <ol className="sgd-stops" style={{ "--at": at, "--n": DOC_SECTIONS.length } as CSSProperties}>
      {DOC_SECTIONS.map((section, index) => (
        <li key={section.id}>
          <Link
            to={`/doc/${section.id}`}
            onClick={onPick}
            aria-current={index === at ? "page" : undefined}
            data-past={index < at ? "" : undefined}
          >
            <span className="sgd-n">{pad(section.n)}</span>
            <span>{section.short}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ page -- */

export default function Doc() {
  const { slug } = useParams();
  const index = slug ? DOC_SECTIONS.findIndex((section) => section.id === slug) : 0;
  const section = index >= 0 ? DOC_SECTIONS[index] : undefined;

  useDocumentMeta({
    title: section ? `${section.title} — 3rike Pay docs` : "Docs — 3rike Pay",
    description: section?.lede
      ? section.lede.slice(0, 155)
      : "How to use 3rike Pay on WhatsApp: setting up, sending money, requesting payment and reading your receipts.",
  });

  // A route change is a new document, so it starts at the top — otherwise you
  // land halfway down section 12 because that is where you were in section 11.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [slug]);

  if (!section) return <Navigate to="/doc" replace />;
  return <Manual section={section} index={index} />;
}

function Manual({ section, index }: { section: DocSection; index: number }) {
  const plate = useRef<HTMLCanvasElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const fold = useRef<HTMLDetailsElement>(null);
  // Which two numbers the plate is between, and when it started moving.
  const sweep = useRef({ from: index, to: index, start: 0 });

  useEffect(() => {
    const s = sweep.current;
    if (s.to !== index) {
      s.from = s.to;
      s.to = index;
      s.start = performance.now();
    }
    if (fold.current) fold.current.open = false;
  }, [index]);

  // The number plate.
  useEffect(() => {
    if (!plate.current) return;
    const board = new Board(plate.current, {
      build: wordStates(DOC_SECTIONS.map((each) => pad(each.n))),
      drive: () => {
        const s = sweep.current;
        return { from: s.from, to: s.to, t: s.start ? Math.min(1, (performance.now() - s.start) / 900) : 1 };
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

  // How far down this section you have read, for the lit length of the line.
  useEffect(() => {
    let raf = 0;
    const read = (): void => {
      raf = 0;
      const room = document.documentElement.scrollHeight - window.innerHeight;
      const done = room > 0 ? Math.min(1, Math.max(0, window.scrollY / room)) : 0;
      rail.current?.style.setProperty("--read", done.toFixed(3));
    };
    const onScroll = (): void => {
      if (!raf) raf = requestAnimationFrame(read);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    read();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [index]);

  const previous = index > 0 ? DOC_SECTIONS[index - 1] : undefined;
  const next = index < DOC_SECTIONS.length - 1 ? DOC_SECTIONS[index + 1] : undefined;

  return (
    <div className="sg-wrap sgd-page">
      {/* Masthead. Says what this is and how current it is, once, rather than
          repeating a title on all eighteen pages. */}
      <header className="sgd-mast">
        <h1 data-fx="words">
          <Words>
            3rike Pay user <em>manual.</em>
          </Words>
        </h1>
        <p className="sgd-meta">
          <span>Revision 1, October 2026</span>
          <span>{DOC_SECTIONS.length} sections</span>
        </p>
      </header>

      <div className="sgd-cols">
        {/* ---- Contents ---- */}
        <nav aria-label="Documentation sections" className="sgd-index">
          {/* On a phone the eighteen rows would bury the section you came to
              read, so they fold into a disclosure that names where you are. */}
          <details ref={fold} className="sgd-fold">
            <summary>
              <span>
                <small>Contents</small>
                <span className="sgd-fold-at">
                  <span className="sgd-n">{pad(section.n)}</span>
                  {section.short}
                </span>
              </span>
            </summary>
            <Stops at={index} />
          </details>

          <div ref={rail} className="sgd-rail" data-lenis-prevent>
            <Stops at={index} />
            <a className="sg-btn sg-lamp sgd-open" href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">
              Open the chat
            </a>
          </div>
        </nav>

        {/* ---- The section ---- */}
        <article className="sgd-article">
          <header className="sgd-head">
            <canvas ref={plate} className="sgd-plate" aria-hidden="true" />
            <div>
              <p className="sgd-count">
                Section {section.n} of {DOC_SECTIONS.length}
              </p>
              <h2>{section.title}</h2>
            </div>
          </header>

          {section.lede && <p className="sgd-lead">{formatted(section.lede)}</p>}

          <div className="sgd-body">
            <Blocks blocks={section.blocks} />
          </div>

          {/* ---- Previous and next ---- */}
          <div className="sgd-turn" data-fx="rise">
            {previous ? (
              <Link to={`/doc/${previous.id}`}>
                <span>Previous</span>
                <b>{previous.title}</b>
              </Link>
            ) : (
              <span aria-hidden="true" />
            )}
            {next && (
              <Link to={`/doc/${next.id}`} className="sgd-next">
                <span>Next</span>
                <b>{next.title}</b>
              </Link>
            )}
          </div>
        </article>
      </div>
    </div>
  );
}
