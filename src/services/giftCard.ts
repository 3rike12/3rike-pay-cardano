import { readFileSync } from "node:fs";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";

// ============================================
// The picture sent with a stock gift: who it is from (or "someone", when they chose to stay anonymous), what it is and
// how much. The artwork is the frame designed in Figma (design/gift-card/frame.svg), kept as one picture
// (assets/gift-card/plate.png, built by scripts/gift-plate.mjs); the words are written on top of it here, at the
// places, sizes and colours the Figma frame gives them. Drawn on the server, so nothing about anyone leaves it.
// ============================================

export interface GiftCardInput {
  /** Who it is from. Null when the sender chose to stay anonymous. */
  from: string | null;
  /** "2" or "0.5": the shares, already formatted. */
  shares: string;
  ticker: string;
  company: string;
  /** True when the gift is held until the friend claims it (they are new to 3riKE): the last line then says how. */
  claim?: boolean;
}

const ASSETS = path.join(process.cwd(), "assets");
const FONT = {
  // Poppins is the design's typeface. Liberation Sans stands in for letters Poppins does not have (Greek, Cyrillic).
  fontFiles: ["Poppins-Light", "Poppins-Regular", "Poppins-SemiBold", "Poppins-Bold", "Poppins-ExtraBold", "LiberationSans-Regular", "LiberationSans-Bold"].map((f) =>
    path.join(ASSETS, "fonts", `${f}.ttf`)
  ),
  loadSystemFonts: false,
  defaultFontFamily: "Poppins",
};

// The card as sent: 1080 x 1350 (4:5), which WhatsApp shows whole in a chat. The Figma frame is 1728 x 2160, so every
// number below is in the frame's own units and the words are scaled down by 1080 / 1728.
const WIDTH = 1080;
const HEIGHT = 1350;
const SCALE = WIDTH / 1728;
const WIDEST = 1320; // the panel is 1512 wide: the longest line keeps 96 clear on each side
// Where each line is centred in the Figma frame. The frame's middle is 864; the layers sit a hair to its left.
const CENTRE = { ticker: 863.55, amount: 863.02, company: 862.62, box: 863, boxTicker: 862.74, from: 862.96, last: 863.19 };

const PALE = "#CDD99C";
const OLIVE = "#748E00";
const LIME = "#8FB203";

let plateUri: string | null = null;
const plate = () => (plateUri ??= `data:image/png;base64,${readFileSync(path.join(ASSETS, "gift-card", "plate.png")).toString("base64")}`);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** One line of plain text: no line breaks or control characters (which SVG refuses), no emoji (which the fonts lack). */
const plain = (s: string) =>
  s
    .replace(/[\u0000-\u001f\u007f️‍]|\p{Extended_Pictographic}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** How wide a line is at 100px in a weight of Poppins. Asked of the renderer itself, so it is right for any name. */
function widthAt100(text: string, weight: number): number {
  try {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text font-family="Poppins" font-weight="${weight}" font-size="100">${esc(text)}</text></svg>`;
    return new Resvg(svg, { font: FONT }).getBBox()?.width ?? 0;
  } catch {
    return text.length * 62; // about right for Poppins: only so that a line still gets a sensible size
  }
}
/** The design's size for a line, or smaller when that is what it takes to fit `room`. */
const fit = (text: string, weight: number, size: number, room: number) => Math.min(size, (room / Math.max(1, widthAt100(text, weight))) * 100);
const px = (n: number) => String(Math.round(n * 100) / 100);

export function giftCardSvg(g: GiftCardInput): string {
  const ticker = clip(plain(g.ticker).toUpperCase(), 10);
  const company = clip(plain(g.company) || ticker, 48);
  const amount = `${plain(g.shares)} ${g.shares.trim() === "1" ? "Share" : "Shares"}`;
  // "From a friend on 3riKE" reads right; "From A friend on 3riKE" does not.
  const from = `From ${g.from && plain(g.from) ? clip(plain(g.from), 28).replace(/^A friend\b/, "a friend") : "someone who thinks of you"}`;
  const last = g.claim ? "Send “my gift” to claim it on 3riKE" : "Send “my stocks” to see it on 3riKE";

  const tickerSize = fit(ticker, 700, 115, 560); // over the box, inside the beam of light
  const amountSize = fit(amount, 800, 154, WIDEST);
  const companySize = fit(company, 600, 54, WIDEST);
  const fromSize = fit(from, 300, 45, WIDEST);
  // The ticker's box hugs its text, as in the design: 154 wide around "RKT", whose letters are 111.24 wide.
  const boxWidth = (widthAt100(ticker, 800) * 58) / 100 + 42.76;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <linearGradient id="rise" x1="863.745" y1="573" x2="864.255" y2="746" gradientUnits="userSpaceOnUse">
      <stop offset="0.381503" stop-color="#76B718"/>
      <stop offset="0.884799" stop-color="#212800" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <image href="${plate()}" x="0" y="0" width="${WIDTH}" height="${HEIGHT}"/>
  <g transform="scale(${SCALE})" font-family="Poppins" text-anchor="middle">
    <text x="${CENTRE.ticker}" y="699.75" font-weight="700" font-size="${px(tickerSize)}" fill="url(#rise)">${esc(ticker)}</text>
    <text x="651" y="1237.75" text-anchor="start" font-weight="300" font-size="45" fill="${OLIVE}">YOU’VE BEEN GIFTED</text>
    <text x="${CENTRE.amount}" y="${px(1407.4 - (154 - amountSize) * 0.35)}" font-weight="800" font-size="${px(amountSize)}" fill="${PALE}">${esc(amount)}</text>
    <text x="${CENTRE.company}" y="1499.4" font-weight="600" font-size="${px(companySize)}" fill="${LIME}">${esc(company)}</text>
    <rect x="${px(CENTRE.box - boxWidth / 2)}" y="1568" width="${px(boxWidth)}" height="92" rx="19" fill="none" stroke="${PALE}" stroke-width="4"/>
    <text x="${CENTRE.boxTicker}" y="1634.8" font-weight="800" font-size="58" fill="${PALE}">${esc(ticker)}</text>
    <text x="${CENTRE.from}" y="1775.75" font-weight="300" font-size="${px(fromSize)}" fill="#ffffff">${esc(from)}</text>
    <text x="${CENTRE.last}" y="1920.55" font-weight="400" font-size="33" fill="${PALE}">${last}</text>
  </g>
</svg>`;
}

/** The card as a PNG, ready to upload to WhatsApp. */
export function renderGiftCard(g: GiftCardInput): Buffer {
  return Buffer.from(new Resvg(giftCardSvg(g), { font: FONT }).render().asPng());
}
