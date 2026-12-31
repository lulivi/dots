// A space's color, kept in shared `space.colors` (id -> a palette name or "#rrggbb"), as Herdr's
// sheet-side keeps it: the sidebar gives each space one, and the menu and picker change it.

import { layoutOptions } from "herdr";

// Sheet-side's palette and its names, in its order: the picker's first swatches, and what a new
// space is given (the least used first).
export const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];

// What a stored color name looks like on a lettered square (the same in every mod that draws
// them): one strong color per hue, light and dark alike. Sheet-side's, apart from the purple of
// ansi5: its violet was hard to tell from the blue for color-blind people.
const MARK = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#9858a8", ansi2: "#2f8f55", ansi1: "#c24f84" };

// The layout's Space marks option (Herdr's main and its clones): "color" draws sheet-side's dot,
// "letter" the lettered square. A layout without the option keeps the letters.
export const lettersOn = () => layoutOptions().space_marks !== "color";

// A space's color: a letter's square takes the strong one, a dot the theme's own color (as sheet-side).
export function markFill(t, color, letters) {
  const c = color ?? DEFAULT_COLOR;
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  return letters ? (MARK[c] ?? t[c] ?? MARK[DEFAULT_COLOR]) : (t[c] ?? t[DEFAULT_COLOR]);
}
