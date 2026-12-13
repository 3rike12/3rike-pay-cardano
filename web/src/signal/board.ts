/**
 * The board: a grid of lamps, lit from a mask of what is written on it.
 *
 * Words are drawn small on a hidden canvas, four samples to a lamp, so each
 * lamp gets a brightness rather than just on or off and the letters keep their
 * curves. A board can hold several words and sweep from one to the next, or
 * run one long line past as a ticker. No library, no shader: a few thousand
 * arcs a frame.
 */

const TAU = Math.PI * 2;
const FONT = 'Geist, "Helvetica Neue", Arial, sans-serif';
const LAMP = "255,198,43";
const INK = "237,235,228";
const GO = "#01c259";

export type BoardState = {
  cov: Float32Array;
  /** Lamps that light green instead of yellow. */
  go?: Float32Array;
  /** Width of the mask in lamps, when it is wider than the board (a ticker). */
  cols?: number;
};
export type BoardDrive = { from: number; to: number; t: number };
export type BoardOptions = {
  build: (cols: number, rows: number) => BoardState[];
  /** Which two words the board is between, and how far along. */
  drive?: () => BoardDrive;
  /** Lamps near the pointer warm up. */
  pointer?: boolean;
  /** One long line that steps past, lamp by lamp. */
  ticker?: boolean;
};

const hash = (c: number, r: number): number => {
  const n = Math.sin(c * 127.1 + r * 311.7) * 43758.5453;
  return n - Math.floor(n);
};

/** Draw at 4x and average down to one brightness per lamp. */
export function mask(
  cols: number,
  rows: number,
  draw: (x: CanvasRenderingContext2D) => void
): Float32Array {
  const SS = 4;
  const out = new Float32Array(Math.max(0, cols * rows));
  if (cols < 1 || rows < 1) return out;
  const cv = document.createElement("canvas");
  cv.width = cols * SS;
  cv.height = rows * SS;
  const x = cv.getContext("2d", { willReadFrequently: true });
  if (!x) return out;
  x.scale(SS, SS);
  x.fillStyle = "#fff";
  x.strokeStyle = "#fff";
  draw(x);
  const d = x.getImageData(0, 0, cv.width, cv.height).data;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      for (let yy = 0; yy < SS; yy++) {
        const at = ((r * SS + yy) * cv.width + c * SS) * 4 + 3;
        for (let xx = 0; xx < SS; xx++) sum += d[at + xx * 4];
      }
      out[r * cols + c] = sum / (255 * SS * SS);
    }
  }
  return out;
}

/** The largest size at which `str` fits `maxW` lamps wide with capitals `maxCap` lamps tall. */
function fit(x: CanvasRenderingContext2D, str: string, maxW: number, maxCap: number): number {
  x.font = `700 100px ${FONT}`;
  const w = x.measureText(str).width || 1;
  return Math.min(maxCap / 0.7, (100 * maxW) / w);
}

function written(cols: number, rows: number, str: string, wFrac: number, capFrac: number): Float32Array {
  return mask(cols, rows, (x) => {
    const s = fit(x, str, cols * wFrac, rows * capFrac);
    x.font = `700 ${s}px ${FONT}`;
    x.textAlign = "center";
    x.textBaseline = "alphabetic";
    x.fillText(str, cols / 2, rows / 2 + s * 0.35);
  });
}

/** A word followed by a tick. The tick is the one green thing on the page. */
function ticked(cols: number, rows: number, str: string): BoardState {
  let s = 0;
  let tw = 0;
  let tk = 0;
  let gap = 0;
  let x0 = 0;
  const word = mask(cols, rows, (x) => {
    s = fit(x, str, cols * 0.54, rows * 0.56);
    x.font = `700 ${s}px ${FONT}`;
    tw = x.measureText(str).width;
    tk = s * 0.74;
    gap = s * 0.3;
    x0 = cols / 2 - (tw + gap + tk) / 2;
    x.textAlign = "left";
    x.textBaseline = "alphabetic";
    x.fillText(str, x0, rows / 2 + s * 0.35);
  });
  const tick = mask(cols, rows, (x) => {
    const tx = x0 + tw + gap;
    const cy = rows / 2;
    x.lineWidth = s * 0.15;
    x.lineCap = "round";
    x.lineJoin = "round";
    x.beginPath();
    x.moveTo(tx + s * 0.06, cy + s * 0.03);
    x.lineTo(tx + tk * 0.38, cy + s * 0.27);
    x.lineTo(tx + tk - s * 0.06, cy - s * 0.27);
    x.stroke();
  });
  const both = new Float32Array(word.length);
  for (let i = 0; i < both.length; i++) both[i] = Math.max(word[i], tick[i]);
  return { cov: both, go: tick };
}

/**
 * One state per word, for a board that sweeps between them. End a word with
 * " ✓" to have it drawn with the green tick, as in "PAID ✓".
 */
export function wordStates(words: readonly string[]) {
  return (cols: number, rows: number): BoardState[] =>
    words.map((word) =>
      word.endsWith("✓")
        ? ticked(cols, rows, word.slice(0, -1).trim())
        : { cov: written(cols, rows, word, 0.84, 0.56) }
    );
}

/** One long line of names for a ticker. */
export function tickerStates(names: readonly string[]) {
  return (cols: number, rows: number): BoardState[] => {
    const str = names.join("   •   ").toUpperCase() + "   •   ";
    const s = (rows * 0.54) / 0.7;
    const probe = document.createElement("canvas").getContext("2d");
    let width = cols + 1;
    if (probe) {
      probe.font = `700 ${s}px ${FONT}`;
      width = Math.max(cols + 1, Math.ceil(probe.measureText(str).width) + 2);
    }
    return [
      {
        cols: width,
        cov: mask(width, rows, (x) => {
          x.font = `700 ${s}px ${FONT}`;
          x.textAlign = "left";
          x.textBaseline = "alphabetic";
          x.fillText(str, 1, rows / 2 + s * 0.35);
        }),
      },
    ];
  };
}

export class Board {
  readonly o: BoardOptions;
  visible = true;
  /** How far a ticker has run, in lamps. */
  off = 0;
  last = 0;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly reduce: boolean;
  private readonly sized: ResizeObserver;
  private readonly seen: IntersectionObserver;
  private readonly host: HTMLElement | null;
  private states: BoardState[] | null = null;
  private bg: HTMLCanvasElement | null = null;
  private ptr: [number, number] | null = null;
  private w = 0;
  private h = 0;
  private p = 8;
  private cols = 0;
  private rows = 0;
  private ox = 0;
  private oy = 0;

  constructor(canvas: HTMLCanvasElement, o: BoardOptions) {
    this.canvas = canvas;
    this.o = o;
    this.ctx = canvas.getContext("2d");
    this.reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.sized = new ResizeObserver(() => this.resize());
    this.sized.observe(canvas);
    this.seen = new IntersectionObserver((entries) => {
      this.visible = entries[0]?.isIntersecting ?? true;
    });
    this.seen.observe(canvas);
    this.host = o.pointer ? canvas.parentElement : null;
    this.host?.addEventListener("pointermove", this.onMove);
    this.host?.addEventListener("pointerleave", this.onLeave);
    this.resize();
  }

  private onMove = (event: PointerEvent): void => {
    const box = this.canvas.getBoundingClientRect();
    this.ptr = [event.clientX - box.left, event.clientY - box.top];
  };
  private onLeave = (): void => {
    this.ptr = null;
  };

  resize(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const box = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = box.width;
    const h = box.height;
    if (!w || !h) return;
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const p = (this.p = Math.max(5, Math.min(9, Math.round(w / 170))));
    const cols = (this.cols = Math.floor(w / p));
    const rows = (this.rows = Math.floor(h / p));
    this.ox = (w - cols * p) / 2 + p / 2;
    this.oy = (h - rows * p) / 2 + p / 2;

    // The unlit lamps never change, so they are drawn once.
    const bg = document.createElement("canvas");
    bg.width = this.canvas.width;
    bg.height = this.canvas.height;
    const b = bg.getContext("2d");
    if (b) {
      const rr = p * 0.13;
      b.setTransform(dpr, 0, 0, dpr, 0, 0);
      b.fillStyle = `rgba(${INK},0.085)`;
      b.beginPath();
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = this.ox + c * p;
          const y = this.oy + r * p;
          b.moveTo(x + rr, y);
          b.arc(x, y, rr, 0, TAU);
        }
      }
      b.fill();
    }
    this.bg = bg;
    this.states = this.o.build(cols, rows);
    this.draw(performance.now());
  }

  draw(now: number): void {
    const ctx = this.ctx;
    const S = this.states;
    if (!ctx || !S || !S.length) return;
    const { p, cols, rows, reduce } = this;
    const t = reduce ? 0 : now / 1000;
    const d = this.o.drive ? this.o.drive() : { from: 0, to: 0, t: 0 };
    const A = S[d.from] ?? S[0];
    const B = S[d.to] ?? S[0];
    const tt = reduce ? (d.t < 0.5 ? 0 : 1) : d.t;
    // A band sweeps left to right: behind it the new word, ahead of it the old one.
    const BAND = Math.max(6, Math.round(cols * 0.1));
    const front = tt * (cols + BAND) - BAND;
    const lamp = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    const go = new Path2D();
    const flare = new Path2D();
    const near = new Path2D();
    const ptr = this.ptr;
    const R2 = 120 * 120;
    const ticker = !!this.o.ticker;
    const mc = ticker ? (S[0].cols ?? cols) : 0;
    const shift = ticker ? ((Math.floor(this.off) % mc) + mc) % mc : 0;

    for (let r = 0; r < rows; r++) {
      const y = this.oy + r * p;
      for (let c = 0; c < cols; c++) {
        const x = this.ox + c * p;
        let v = 0;
        let g = 0;
        let fl = 0;
        if (ticker) {
          v = S[0].cov[r * mc + ((c + shift) % mc)];
        } else {
          let src = A;
          if (tt >= 1) src = B;
          else if (tt > 0) {
            if (c < front) src = B;
            else if (c <= front + BAND) {
              const k = (c - front) / BAND;
              src = hash(c, r) > k ? B : A;
              fl = (1 - Math.abs(k - 0.5) * 2) * (hash(r + 3, c + 7) > 0.55 ? 1 : 0.2);
            }
          }
          v = src.cov[r * cols + c];
          if (src.go) g = src.go[r * cols + c];
        }
        let n = 0;
        if (ptr) {
          const dx = x - ptr[0];
          const dy = y - ptr[1];
          const d2 = dx * dx + dy * dy;
          if (d2 < R2) n = 1 - d2 / R2;
        }
        if (v > 0.12) {
          const tw = reduce ? 1 : 0.86 + 0.14 * Math.sin(t * 1.7 + hash(c, r) * 60);
          const level = Math.min(1, v * tw + n * 0.25);
          const rad = p * (0.2 + 0.2 * Math.min(1, v));
          const path = g > 0.3 ? go : lamp[level < 0.3 ? 0 : level < 0.55 ? 1 : level < 0.8 ? 2 : 3];
          path.moveTo(x + rad, y);
          path.arc(x, y, rad, 0, TAU);
        } else if (fl > 0.3) {
          const rf = p * 0.24;
          flare.moveTo(x + rf, y);
          flare.arc(x, y, rf, 0, TAU);
        } else if (n > 0.05) {
          const rn = p * (0.13 + 0.2 * n * n);
          near.moveTo(x + rn, y);
          near.arc(x, y, rn, 0, TAU);
        }
      }
    }

    ctx.clearRect(0, 0, this.w, this.h);
    if (this.bg) ctx.drawImage(this.bg, 0, 0, this.w, this.h);
    ctx.fillStyle = `rgba(${LAMP},0.24)`;
    ctx.fill(near);
    const alpha = [0.3, 0.55, 0.8, 1];
    for (let q = 0; q < 4; q++) {
      ctx.fillStyle = `rgba(${LAMP},${alpha[q]})`;
      ctx.fill(lamp[q]);
    }
    ctx.fillStyle = GO;
    ctx.fill(go);
    ctx.fillStyle = `rgba(${INK},0.9)`;
    ctx.fill(flare);
  }

  destroy(): void {
    this.sized.disconnect();
    this.seen.disconnect();
    this.host?.removeEventListener("pointermove", this.onMove);
    this.host?.removeEventListener("pointerleave", this.onLeave);
  }
}

/**
 * A field of slowly drifting lines, for the closing section. Returns a
 * function that stops it. `energy` is how hard the page is being scrolled
 * (-1 to 1): the lines swell with it and settle when it stops.
 */
export function mountLines(canvas: HTMLCanvasElement, energy?: () => number): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let w = 0;
  let h = 0;
  let frame = 0;
  let visible = true;
  let lift = 0;

  const draw = (time: number): void => {
    const t = still ? 0 : time / 1000;
    const gap = w < 700 ? 8 : 11;
    const step = 6;
    const rows = Math.ceil(h / gap) + 2;
    lift += (Math.min(1, Math.abs(energy ? energy() : 0)) - lift) * 0.06;
    const sway = gap * (0.42 + lift * 1.9);
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    for (let r = 0; r < rows; r++) {
      const y0 = r * gap;
      // Thin out toward the top, so the field rises out of the section above.
      const edge = Math.min(1, Math.max(0, y0 / (h * 0.45)));
      ctx.beginPath();
      for (let x = 0; x <= w + step; x += step) {
        const y =
          y0 +
          Math.sin(x * 0.0042 + t * 0.55 + r * 0.31) * sway +
          Math.sin(x * 0.0113 - t * 0.37 + r * 0.83) * sway * 0.45;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // One line in six is a lamp.
      const tone = r % 6 === 3 ? LAMP : INK;
      ctx.strokeStyle = `rgba(${tone},${((0.03 + 0.19 * edge * edge) * (tone === LAMP ? 1.9 : 1)).toFixed(3)})`;
      ctx.stroke();
    }
  };

  const resize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const box = canvas.getBoundingClientRect();
    w = box.width;
    h = box.height;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(performance.now());
  };

  const sized = new ResizeObserver(resize);
  sized.observe(canvas);
  const seen = new IntersectionObserver((entries) => {
    visible = entries[0]?.isIntersecting ?? true;
  });
  seen.observe(canvas);
  resize();

  const loop = (time: number): void => {
    if (visible) draw(time);
    frame = requestAnimationFrame(loop);
  };
  if (!still) frame = requestAnimationFrame(loop);

  return () => {
    cancelAnimationFrame(frame);
    sized.disconnect();
    seen.disconnect();
  };
}
