// Herdr's agent icons as pictures with a goodie: on the head, over the eyes, around the mascot or
// beside it. Pure: text in, text out. Pictures are 24 high, and 24 wide unless something stands beside.

// Herdr draws a one-color icon in the theme's text color. A picture's colors are fixed, so those icons
// get a gray that reads on light and dark themes.
const GRAY = "#8f929c";

// How each mascot wears things. `at` and `scale` place its icon lower and smaller, under a hat: `hat` is
// the middle of the brim, `size` the hat's scale (its brim is 10 wide) and `turn` its angle. `eyes` is
// the middle of a pair of glasses and their scale (10 wide), on the icon at its full size.
// `glyph`: a one-color icon.
const FITS = {
  claude: { at: [1, 5.667], scale: 0.9167, hat: [12, 10.8], size: 1.22, turn: 8, eyes: [12, 9.6, 1.5] },
  codex: { at: [4.5, 9], scale: 0.625, hat: [12, 9.5], size: 1.07, turn: 8, eyes: [12, 11.5, 1.4] },
  pi: { glyph: true, at: [-0.676, 3.824], scale: 0.03169, hat: [10.1, 9.5], size: 1.06, turn: 8, eyes: [10.4, 9, 1.15] },
  pig: { at: [3.262, 9], scale: 1.248, hat: [12, 9.5], size: 1.07, turn: 8, eyes: [12, 9.6, 1.6] },
  opencode: { glyph: true, at: [3, 7.5], scale: 0.75, hat: [12, 9.5], size: 1.07, turn: 8, eyes: [12, 9.5, 1.5] },
  cursor: { glyph: true, at: [4.5, 9], scale: 0.625, hat: [12, 9.5], size: 1.01, turn: 8, eyes: [12, 9.5, 1.5] },
  copilot: { glyph: true, at: [2.526, 7.026], scale: 0.7895, hat: [12, 9.5], size: 1.07, turn: 8, eyes: [12, 7.4, 1.5] },
  amp: { at: [4.531, 9], scale: 0.625, hat: [14.6, 9.5], size: 0.97, turn: 8, eyes: [13, 9.5, 1.4] },
  grok: { glyph: true, at: [4.069, 8.469], scale: 0.6637, hat: [13.4, 9.5], size: 1.07, turn: 8, eyes: [12, 10.5, 1.4] },
  "dsh-tui": { glyph: true, at: [1.831, 6.458], scale: 0.8475, hat: [12.7, 9.5], size: 1.07, turn: 8, eyes: [13.5, 10.5, 1.3] },
  goose: { glyph: true, at: [4.5, 9], scale: 0.625, hat: [15.6, 10.2], size: 0.86, turn: 10, eyes: [17.4, 4.6, 0.85] },
  antigravity: { at: [3.855, 8.321], scale: 0.6787, hat: [12, 9.5], size: 0.9, turn: 8, eyes: [12, 8.5, 1.3] },
  kimi: { at: [1.95, 9], scale: 0.75, hat: [8.6, 9.5], size: 1, turn: -8, eyes: [10, 9.5, 1.4] },
  kiro: { at: [4.5, 9], scale: 0.0125, hat: [12, 9.5], size: 1.07, turn: 8, eyes: [13.5, 9.3, 1.2] },
  hermes: { glyph: true, at: [4.188, 9], scale: 0.625, hat: [11.2, 9.5], size: 0.98, turn: 8, eyes: [9.5, 11, 1.2] },
  qoder: { glyph: true, at: [4.687, 9], scale: 0.625, hat: [11.3, 9.5], size: 1.07, turn: 8, eyes: [12, 10, 1.4] },
  crush: { at: [3.22, 9], scale: 0.3479, hat: [12, 9.5], size: 1.07, turn: 8, eyes: [12, 9.3, 1.4] },
  gemini: { glyph: true, at: [2.893, 6.393], scale: 0.7589, hat: [12, 9.6], size: 0.85, turn: 8, eyes: [12, 11, 1.3] },
  omp: { glyph: true, at: [0.608, 5.108], scale: 0.2373, hat: [12, 9.5], size: 1.07, turn: 8, eyes: [12, 9, 1.5] },
};
export const MASCOTS = Object.keys(FITS);

// An icon's file as { fit, full(): the icon in a 24 by 24 box, low(): under a hat }. Null when the text
// is not an SVG.
export function mascot(icon, key) {
  const root = icon?.match(/<svg\b([^>]*)>/), end = icon?.lastIndexOf("</svg>");
  const view = root?.[1].match(/\bviewBox="([^"]+)"/)?.[1].trim().split(/[\s,]+/).map(Number);
  if (!view || end < 0) return null;
  const fit = FITS[key];
  // The icon's own colors and fill rule can sit on its <svg>, which goes.
  let look = [...root[1].matchAll(/\b(fill|fill-rule|clip-rule|stroke|stroke-width)="[^"]*"/g)].map(m => m[0]);
  let shapes = icon.slice(root.index + root[0].length, end).replace(/<title>[^]*?<\/title>/, "").trim();
  if (fit.glyph) {
    look = [...look.filter(a => !a.startsWith("fill=")), `fill="${GRAY}"`];
    shapes = shapes.replace(/\bfill="(?!none)[^"]*"/g, `fill="${GRAY}"`);
  }
  const place = (x, y, scale) => `<g transform="translate(${x} ${y}) scale(${scale})" ${look.join(" ")}>${shapes}</g>`;
  const [x, y, w, h] = view, scale = 24 / Math.max(w, h);
  return { fit, low: () => place(...fit.at, fit.scale),
    full: () => place((24 - w * scale) / 2 - x * scale, (24 - h * scale) / 2 - y * scale, scale) };
}

const picture = (width, content) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 24">${content}</svg>\n`;
const GAP = 2;

// Each takes a drawing, or a function from the goodie's day to one, and gives { width, draw(mascot, day) }.
const from = (art, day) => typeof art === "function" ? art(day) : art;

// On the head. The drawing's 0,0 is the middle of the brim. `level`: not tilted.
export const onHead = (art, { level = false } = {}) => ({ width: 24, draw: ({ fit, low }, day) =>
  picture(24, `${low()}<g transform="translate(${fit.hat.join(" ")}) rotate(${level ? 0 : fit.turn}) scale(${fit.size})">${from(art, day)}</g>`) });

// Over the eyes. The drawing's 0,0 is between them.
export const onEyes = art => ({ width: 24, draw: ({ fit: { eyes: [x, y, size] }, full }, day) =>
  picture(24, `${full()}<g transform="translate(${x} ${y}) scale(${size})">${from(art, day)}</g>`) });

// Beside the mascot, to its right, in a box as wide as given and 24 high.
export const beside = (width, art) => ({ width: 24 + GAP + width, draw: ({ full }, day) =>
  picture(24 + GAP + width, `${full()}<g transform="translate(${24 + GAP} 0)">${from(art, day)}</g>`) });

// Behind and in front of the mascot, which is as large as `scale` says, in the middle.
export const around = (behind, front, scale = 0.8) => ({ width: 24, draw: ({ full }) => {
  const edge = Number((12 - 12 * scale).toFixed(2));
  return picture(24, `${behind}<g transform="translate(${edge} ${edge}) scale(${scale})">${full()}</g>${front}`);
} });

export const upsideDown = { width: 24, draw: ({ full }) => picture(24, `<g transform="rotate(180 12 12)">${full()}</g>`) };
