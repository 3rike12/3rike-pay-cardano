import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Words } from "@/signal/motion";
import "@/styles/signal-docs.css";

/**
 * Shared shell for the legal pages. Narrow measure, generous leading — these
 * are the only pages on the site meant to be read start to finish.
 *
 * The sections are numbered and listed beside the text as stops on a line,
 * and the one being read is lit. The list is read from the page itself, so a
 * section added to Terms or Privacy shows up here without being declared twice.
 */
export function Legal({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  const prose = useRef<HTMLDivElement>(null);
  const fold = useRef<HTMLDetailsElement>(null);
  const [stops, setStops] = useState<{ id: string; n: string; label: string }[]>([]);
  const [at, setAt] = useState(0);

  useEffect(() => {
    const root = prose.current;
    if (!root) return;
    const heads = Array.from(root.querySelectorAll<HTMLHeadingElement>("section > h2"));
    setStops(
      heads.map((head, index) => {
        const n = String(index + 1).padStart(2, "0");
        const id = `part-${index + 1}`;
        if (head.parentElement) head.parentElement.id = id;
        head.dataset.n = n;
        return { id, n, label: head.textContent ?? "" };
      })
    );

    let raf = 0;
    const read = (): void => {
      raf = 0;
      const line = window.innerHeight * 0.35;
      let now = 0;
      heads.forEach((head, index) => {
        if (head.getBoundingClientRect().top <= line) now = index;
      });
      setAt(now);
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
  }, []);

  const cut = title.lastIndexOf(" ");
  const list = (
    <ol className="sgd-stops" style={{ "--at": at, "--n": stops.length || 1 } as CSSProperties}>
      {stops.map((stop, index) => (
        <li key={stop.id}>
          <a
            href={`#${stop.id}`}
            aria-current={index === at ? "location" : undefined}
            data-past={index < at ? "" : undefined}
            onClick={() => {
              if (fold.current) fold.current.open = false;
            }}
          >
            <span className="sgd-n">{stop.n}</span>
            <span>{stop.label}</span>
          </a>
        </li>
      ))}
    </ol>
  );

  return (
    <article className="sg-wrap sgd-page sgd-legal">
      <header className="sgd-mast">
        <h1 data-fx="words">
          <Words>
            {`${title.slice(0, cut)} `}
            <em>{`${title.slice(cut + 1)}.`}</em>
          </Words>
        </h1>
        <p className="sgd-meta">Last updated {updated}</p>
      </header>

      <div className="sgd-cols">
        <nav aria-label="On this page" className="sgd-index">
          <details ref={fold} className="sgd-fold">
            <summary>
              <span>
                <small>On this page</small>
                <span className="sgd-fold-at">
                  <span className="sgd-n">{stops[at]?.n}</span>
                  {stops[at]?.label}
                </span>
              </span>
            </summary>
            {list}
          </details>
          <div className="sgd-rail" data-lenis-prevent>
            {list}
          </div>
        </nav>

        <div ref={prose} className="sgd-prose">
          {children}
        </div>
      </div>
    </article>
  );
}
