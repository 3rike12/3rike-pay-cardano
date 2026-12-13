import {
  Children,
  cloneElement,
  isValidElement,
  useEffect,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";

/**
 * Scroll motion for the whole site.
 *
 * One loop reads the scroll position and hands every `[data-fx]` element a
 * number, `--p`, that runs from 0 to 1 as the element comes up from the bottom
 * of the screen. The stylesheet turns that number into movement, so an effect
 * is a few lines of CSS and scrubs with the wheel instead of firing once.
 *
 *   data-fx="rise|words|stagger|flip|tilt"   built-in effects (see signal.css)
 *   data-fx="anything-else"                  just the number, for your own CSS
 *   data-fx-span="0.8"                       how much of the screen the run takes
 *   data-fx-t   also `--t`: 0 as it enters at the bottom, 1 as it leaves the top
 *   data-fx-v   also `--v`: scroll speed, -1 to 1
 *   data-fx-c   also `--c`: 1 when it sits at the middle of the screen
 *
 * Every rule reads the number as `var(--p, 1)`, so with no script, or with
 * reduced motion, the page is simply there.
 */

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

type Item = {
  el: HTMLElement;
  span: number;
  top: number;
  height: number;
  /** How many pixels of travel the run takes. */
  run: number;
  /** Already on screen when the page opened: runs on a clock, not the wheel. */
  intro: boolean;
  born: number;
  t: boolean;
  v: boolean;
  c: boolean;
  last: [number, number, number, number];
};

/** Distance from the top of the document, ignoring any transform in play. */
function pageTop(el: HTMLElement): number {
  let y = 0;
  let node: HTMLElement | null = el;
  while (node) {
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return y;
}

export function useScrollFx(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let items: Item[] = [];
    let bar: HTMLElement | null = null;
    let stale = true;
    let unmeasured = true;

    const collect = (): void => {
      stale = false;
      unmeasured = true;
      const known = new Map(items.map((item) => [item.el, item]));
      items = Array.from(root.querySelectorAll<HTMLElement>("[data-fx]"), (el) => {
        const kind = el.dataset.fx;
        if (kind === "stagger" || kind === "flip") {
          Array.from(el.children).forEach((child, i) => {
            (child as HTMLElement).style.setProperty("--i", String(i));
          });
        }
        return (
          known.get(el) ?? {
            el,
            span: parseFloat(el.dataset.fxSpan ?? "") || 0.55,
            top: 0,
            height: 0,
            run: 1,
            intro: false,
            born: 0,
            t: "fxT" in el.dataset,
            v: "fxV" in el.dataset,
            c: "fxC" in el.dataset,
            last: [-1, -1, 2, -1],
          }
        );
      });
      bar = root.querySelector<HTMLElement>(".sg-progress");
    };

    const measure = (now: number): void => {
      unmeasured = false;
      const vh = window.innerHeight;
      const doc = document.documentElement.scrollHeight;
      for (const item of items) {
        item.top = pageTop(item.el);
        item.height = item.el.offsetHeight;
        // Near the foot of the page there is not a full run of scroll left.
        item.run = Math.max(40, Math.min(vh * item.span, (doc - item.top) * 0.85));
        if (!item.born) {
          item.born = now;
          item.intro = item.top < vh * 0.96;
        }
      }
    };

    const watch = new MutationObserver(() => {
      stale = true;
    });
    watch.observe(root, { childList: true, subtree: true });
    const sized = new ResizeObserver(() => {
      unmeasured = true;
    });
    sized.observe(root);
    const onResize = (): void => {
      unmeasured = true;
    };
    window.addEventListener("resize", onResize);

    let lastY = window.scrollY;
    let lastT = performance.now();
    let speed = 0;
    let raf = 0;

    const set = (item: Item, slot: 0 | 1 | 2 | 3, name: string, value: number): void => {
      const rounded = Math.round(value * 1000) / 1000;
      if (item.last[slot] === rounded) return;
      item.last[slot] = rounded;
      item.el.style.setProperty(name, String(rounded));
    };

    const frame = (now: number): void => {
      if (stale) collect();
      if (unmeasured) measure(now);

      const vh = window.innerHeight;
      const y = window.scrollY;
      const dt = Math.max(1, now - lastT);
      const target = Math.max(-1, Math.min(1, (y - lastY) / dt / 2.4));
      speed += (target - speed) * 0.14;
      if (Math.abs(speed) < 0.002) speed = 0;
      lastY = y;
      lastT = now;

      for (const item of items) {
        const seen = y + vh - item.top;
        const p = item.intro
          ? 1 - Math.pow(1 - clamp01((now - item.born - 120) / 1100), 3)
          : clamp01(seen / item.run);
        set(item, 0, "--p", p);
        if (item.t) set(item, 1, "--t", clamp01(seen / (vh + item.height)));
        if (item.v) set(item, 2, "--v", speed);
        if (item.c) {
          const off = Math.abs(item.top + item.height / 2 - (y + vh / 2));
          set(item, 3, "--c", clamp01(1 - off / (vh * 0.3)));
        }
      }

      if (bar) {
        const room = document.documentElement.scrollHeight - vh;
        bar.style.setProperty("--page", String(room > 0 ? Math.round((y / room) * 1000) / 1000 : 0));
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      watch.disconnect();
      sized.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [ref]);
}

/**
 * Wraps each word of a heading so it can arrive one word at a time:
 * `<h2 data-fx="words"><Words>Three messages,<br />start to <em>finish.</em></Words></h2>`.
 */
export function Words({ children }: { children: ReactNode }) {
  let n = 0;
  const split = (node: ReactNode): ReactNode =>
    Children.map(node, (child) => {
      if (typeof child === "string" || typeof child === "number") {
        return String(child)
          .split(/(\s+)/)
          .map((part, i) =>
            part.trim() === "" ? (
              part
            ) : (
              <span key={i} className="sg-w" style={{ "--i": n++ } as CSSProperties}>
                {part}
              </span>
            )
          );
      }
      if (isValidElement(child)) {
        const el = child as ReactElement<{ children?: ReactNode }>;
        return el.props.children === undefined ? el : cloneElement(el, undefined, split(el.props.children));
      }
      return child;
    });
  return <>{split(children)}</>;
}
