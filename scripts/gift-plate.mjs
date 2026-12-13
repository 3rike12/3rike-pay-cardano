// Builds assets/gift-card/plate.png, the fixed artwork of the stock gift card, from the frame exported from Figma.
//
//   node scripts/gift-plate.mjs
//
// When the design changes: in Figma select the frame, Export > SVG with "Outline text" off and "Include id attribute"
// on, save it over design/gift-card/frame.svg and run this again. Everything that is text (and the ticker's box) is
// left out here: the server writes those for each gift (src/services/giftCard.ts), so if a text layer moves in Figma,
// move it there too.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { Resvg } = createRequire(path.join(root, "package.json"))("@resvg/resvg-js");

const W = 1080; // the card as sent: 1080 x 1350, 4:5, which WhatsApp shows whole in a chat
const H = 1350;
const OVERSAMPLE = 3; // drawn three times larger and averaged down, so the logo and the box keep clean edges

let svg = readFileSync(path.join(root, "design/gift-card/frame.svg"), "utf8");
const swap = (from, to) => {
  if (!svg.includes(from)) throw new Error(`The Figma export changed: could not find ${from}`);
  svg = svg.replace(from, to);
};
// Figma marks the glow's mask as an alpha mask in a style attribute, which resvg reads as a luminance mask (15% dimmer).
// A white mask means the same either way.
swap('height="815" fill="#D9D9D9"', 'height="815" fill="white"');
// resvg's blur spreads the bottom glow wider than Figma's does. 210 instead of 256.25 matches Figma's own PNG export to
// within one colour step.
swap('<feGaussianBlur stdDeviation="256.25"', '<feGaussianBlur stdDeviation="210"');
svg = svg.replace(/<text\b[\s\S]*?<\/text>\n?/g, "").replace(/<rect id="Rectangle 3"[^>]*\/>\n?/, "");
if (/<text\b|Rectangle 3/.test(svg)) throw new Error("The Figma export changed: text is still in the artwork");

const big = new Resvg(svg, { fitTo: { mode: "width", value: W * OVERSAMPLE }, font: { loadSystemFonts: false } }).render();
const px = big.pixels; // read once: each read copies the whole picture
const stride = big.width * 4;
const rows = Buffer.alloc((W * 3 + 1) * H); // PNG scanlines: a filter byte (0), then RGB
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let dy = 0; dy < OVERSAMPLE; dy++) for (let dx = 0; dx < OVERSAMPLE; dx++) sum += px[(y * OVERSAMPLE + dy) * stride + (x * OVERSAMPLE + dx) * 4 + c];
      rows[y * (W * 3 + 1) + 1 + x * 3 + c] = Math.round(sum / (OVERSAMPLE * OVERSAMPLE));
    }
  }
}

const crcTable = Int32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc = (buf) => {
  let c = -1;
  for (const byte of buf) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(body));
  return Buffer.concat([head, body, tail]);
};
const header = Buffer.alloc(13);
header.writeUInt32BE(W, 0);
header.writeUInt32BE(H, 4);
header[8] = 8; // bits per channel
header[9] = 2; // RGB, no alpha: the card is opaque
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);

const out = path.join(root, "assets/gift-card/plate.png");
writeFileSync(out, png);
console.log(`${path.relative(root, out)}: ${W}x${H}, ${Math.round(png.length / 1024)} KB`);
