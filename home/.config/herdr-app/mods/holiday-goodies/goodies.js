// The goodies: their days and their drawings. For a religious holiday something stands beside the mascot,
// which never wears it. Where sources differ by a day on a moving date, `on` covers both days.

import { easter, friday13, lastFriday, leapDay, moving, today, yearDay, yearly } from "./calendar.js";
import { around, beside, onEyes, onHead, upsideDown } from "./mascots.js";

const line = (d, color, width, more = "") => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" ${more}/>`;
const dot = (x, y, r, color, more = "") => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" ${more}/>`;
const box = (x, y, w, h, color, more = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}" ${more}/>`;
const shape = (d, color, more = "") => `<path d="${d}" fill="${color}" ${more}/>`;
const flame = (x, y) => `<ellipse cx="${x}" cy="${y}" rx=".85" ry="1.5" fill="#ffb02e"/>`;

// Hats and such: the middle of the brim is at 0,0 and the brim is 10 wide.
const santa = shape("M-4.3 -.6C-3.9 -4.9 -1.6 -8.2 1.5 -8.2C4.3 -8.2 6.3 -6 6.9 -3L5.5 -2.7C5.1 -3.9 4.5 -4.6 3.7 -4.7C4.1 -3.4 4.3 -2 4.3 -.6Z", "#d8232f")
  + shape("M3.7 -4.7C3.3 -5.4 2.6 -5.9 1.7 -6.1C2.8 -4.7 3.2 -2.6 3.2 -.6H4.3C4.3 -2 4.1 -3.4 3.7 -4.7Z", "#a3131f")
  + dot(6.3, -2, 1.6, "#fff", 'stroke="#b4bfcd" stroke-width=".3"')
  + box(-5.1, -1.4, 10.2, 2.8, "#fff", 'rx="1.4" stroke="#b4bfcd" stroke-width=".3"');
const party = shape("M-4 .6L0 -7.6L4 .6Z", "#3b82f6")
  + shape("M-3.2 -1L-2.2 -3L3 -.9L3.7 0L4 .6H1.4ZM-1.5 -4.6L-.7 -6.2L1.4 -4.8L2.2 -3Z", "#f472b6")
  + dot(0, -7.4, 1.3, "#ffd23f") + box(-4.4, -.2, 8.8, 1.4, "#ffd23f", 'rx=".7"');
const witch = shape("M-3.6 -.2C-2.2 -3.4 -1 -6.6 2.6 -8.2C2 -6 2.4 -3 3.6 -.2Z", "#7c4dbd")
  + shape("M-3.6 -.2L-3 -1.8H3L3.6 -.2Z", "#f28c28") + '<ellipse cx="0" cy=".1" rx="6" ry="1.2" fill="#7c4dbd"/>';
const ears = [-1, 1].map(s => shape(`M${s * 5} 1.6L${s * 4.7} -5L${s * .9} -.6Z`, "#f2a65a") + shape(`M${s * 4.2} .4L${s * 4.1} -3.1L${s * 2} -.6Z`, "#f7b8c4")).join("");
const pirate = shape("M-6.2 1C-5.6 -3.8 -3.2 -6 0 -6C3.2 -6 5.6 -3.8 6.2 1C3 -.5 -3 -.5 -6.2 1Z", "#3d4354", 'stroke="#e7b84b" stroke-width=".6"')
  + line("M-2.2 -4.2L2.2 -1.4M2.2 -4.2L-2.2 -1.4", "#fff", .7) + dot(0, -3.2, 1.4, "#fff") + box(-.7, -2.4, 1.4, 1.1, "#fff");
const glasses = [-2.6, 2.6].map(x => dot(x, 0, 2.1, "#fff", 'stroke="#23262f" stroke-width=".8"') + dot(x + .3, .2, .8, "#23262f")).join("")
  + line("M-.5 -.3C-.2 -.7 .2 -.7 .5 -.3", "#23262f", .8);

// A sleeping cap in place of Santa's hat, with stars.
const nightcap = shape("M-4.3 -.4C-3.9 -4.9 -1.6 -8.2 1.5 -8.2C4.6 -8.2 6.6 -5.6 7.2 -1.6L5.6 -1.3C5.2 -3.2 4.6 -4.4 3.7 -4.7C4.1 -3.4 4.3 -2 4.3 -.4Z", "#5b74e0")
  + dot(6.5, -.6, 1.4, "#ffd23f") + dot(-1.4, -3.6, .75, "#ffd23f") + dot(1.4, -5.9, .75, "#ffd23f") + dot(1.7, -2.7, .65, "#ffd23f")
  + box(-5, -1.1, 10, 2.2, "#b9c6ff", 'rx="1.1"');

// Things beside the mascot, 24 high.
const lantern = line("M6.5 1V4", "#e7b84b", 1) + '<ellipse cx="6.5" cy="10.5" rx="6.3" ry="5.8" fill="#e0332c"/>'
  + '<ellipse cx="6.5" cy="10.5" rx="2.9" ry="5.8" fill="none" stroke="#f7b733" stroke-width=".8"/>'
  + box(3.7, 3.6, 5.6, 1.8, "#f7b733", 'rx=".5"') + box(3.7, 15.6, 5.6, 1.8, "#f7b733", 'rx=".5"') + line("M5 18V21.5M6.5 18V22.8M8 18V21.5", "#e0332c", 1);
const moon = shape("M7.4 3.2A6 6 0 1 0 11.6 11.6A5 5 0 1 1 7.4 3.2Z", "#f2c14e")
  + '<g transform="translate(3.4 0)">' + line("M10.2 1V12.5", "#f2c14e", .7) + shape("M7.2 15L10.2 12L13.2 15Z", "#f2c14e")
  + box(7.6, 15, 5.2, 6, "#1fa39a", 'rx=".5"') + box(9, 16.2, 2.4, 3.8, "#ffe9a3", 'rx="1.2"') + box(7, 21, 6.4, 1.6, "#f2c14e", 'rx=".5"') + "</g>";
const flag = cloth => line("M1 1.5V23", "#a9afbd", 1.4) + `<g transform="translate(1.8 2)">${cloth}</g>`;
const stripes = (...colors) => colors.map((color, i) => box(0, i * 12 / colors.length, 13, 12 / colors.length + .05, color)).join("");
const disability = '<clipPath id="cloth"><rect width="13" height="12"/></clipPath><g clip-path="url(#cloth)">' + box(0, 0, 13, 12, "#5a5a5a")
  + ["#cf7280", "#eedf77", "#e9e9e9", "#7bc2e0", "#3bb07d"].map((color, i) => line(`M${-3.6 + i * 1.75} -4L${11 + i * 1.75 - 1.6} 16`, color, 1.6)).join("") + "</g>";
const lamp = shape("M6.6 15.5C3.4 13 3.9 8.4 6.7 3.6C9.6 8.4 10 13 6.6 15.5Z", "#ff9a1f") + shape("M6.6 14.8C4.9 13.2 5.2 10.6 6.7 8C8.2 10.6 8.3 13.2 6.6 14.8Z", "#ffe08a")
  + shape("M.2 14.2C3.6 16.4 9.8 16.4 13.4 14.2C13 19.6 10 22.4 6.8 22.4C3.6 22.4 .6 19.6 .2 14.2Z", "#c0602f")
  + [3.4, 6.8, 10.2].map((x, i) => dot(x, i === 1 ? 19.4 : 18.4, .9, "#f2c14e")).join("");
// The candles go in from the right, one more each night. The ninth, in the middle, lights the others.
const hanukkiah = night => [2.2, 4.4, 6.6, 8.8].map(r => line(`M${10 - r} 13A${r} ${r} 0 0 0 ${10 + r} 13`, "#dba93f", 1)).join("")
  + line("M10 10.5V22M6.8 22.6H13.2", "#dba93f", 1.3) + box(9.3, 6.4, 1.4, 4, "#e8f0ff") + flame(10, 4.6)
  + [18.8, 16.6, 14.4, 12.2, 7.8, 5.6, 3.4, 1.2].slice(0, night).map(x => box(x - .7, 9.2, 1.4, 3.8, "#7db4f5") + flame(x, 7.4)).join("");
// The black candle is lit first, then a red and a green one in turn, outwards.
const kinara = day => ["#d8232f", "#d8232f", "#d8232f", "#17181c", "#2f9e4f", "#2f9e4f", "#2f9e4f"].map((color, i) => {
  const x = 2 + i * 2.4, lit = [3, 2, 4, 1, 5, 0, 6].indexOf(i) < day;
  return box(x - .8, 8, 1.6, 9.5, color, i === 3 ? 'stroke="#9aa0ad" stroke-width=".4"' : "") + (lit ? flame(x, 5.9) : "");
}).join("") + shape("M0 17H18.4L15.6 22.4H2.8Z", "#9a5b34");
const pi = shape("M.4 9.6C1.2 6.8 2.8 5.6 5 5.6H13.6V8.4H11.2V16.6C11.2 18.2 12.2 18.4 13.4 17.4L13.8 19C11.8 21 8.2 21 8.2 17V8.4H6.4C6.4 13 5.8 17 3.8 20.4H.8C3 16.6 3.6 12.6 3.6 8.4C2.6 8.4 2 8.8 1.6 9.8Z", "#4f9cf0");
const sword = '<g transform="rotate(14 5 12)">' + line("M5 2.4V14.4", "#3ddc84", 4.6, 'opacity=".4"') + line("M5 2.4V14.4", "#d5ffe6", 2)
  + box(3.6, 15.2, 2.8, 7.8, "#9298a6", 'rx=".6"') + box(3.6, 17, 2.8, .8, "#3a3e4a") + box(3.6, 19, 2.8, .8, "#3a3e4a") + "</g>";
const egg = shape("M6.6 3.6C10.2 3.6 13 9.6 13 14.4C13 19 10.2 22 6.6 22C3 22 .2 19 .2 14.4C.2 9.6 3 3.6 6.6 3.6Z", "#7cc8f2")
  + line("M1.5 13.8L3.6 11.6L5.6 13.8L7.6 11.6L9.6 13.8L11.7 11.6", "#fff", 1.4, 'stroke-linejoin="round"')
  + dot(6.6, 7.4, 1.2, "#ffd23f") + [3.4, 6.6, 9.8].map(x => dot(x, 17.6, 1.2, "#f472b6")).join("");
const sprouts = line("M3 14C2.6 10 1.8 7.6 .9 5.6M5 14C4.8 9 4.4 6 3.8 3.4M7 14V2.4M9 14C9.2 9 9.6 6 10.2 3.4M11 14C11.4 10 12.2 7.6 13.1 5.6", "#57b84f", 1.7)
  + shape("M1 13.6H13L11.6 22H2.4Z", "#f0ead8") + shape("M1.4 15.6H12.6L12.2 18H1.8Z", "#d8232f") + dot(7, 16.8, 1.5, "#d8232f");
const lotus = shape("M8 20C3 20 .4 17 0 12.8C3.4 13 6.4 15 8 20ZM8 20C13 20 15.6 17 16 12.8C12.6 13 9.6 15 8 20Z", "#e879a9")
  + shape("M8 20C4 17.4 2.6 13 3.4 8.6C6.4 10.6 8 14.6 8 20ZM8 20C12 17.4 13.4 13 12.6 8.6C9.6 10.6 8 14.6 8 20Z", "#f29ec1")
  + shape("M8 20C5 16 5 10.6 8 6C11 10.6 11 16 8 20Z", "#fbcfe0") + line("M3 21.6H13", "#57b84f", 1.4);
const mimosa = line("M6 23C6.6 16 7 11 9 4M6.8 15L2.8 11.4M6.4 18.6L11 14.6", "#4f9d4a", 1.1)
  + [[9.2, 3.4], [6.2, 5.2], [11, 6.8], [7.6, 8.6], [3, 8.4], [1.8, 11.8], [4.8, 11.6], [11.2, 11.4], [12, 14.6], [9, 13.4]].map(([x, y]) => dot(x, y, 1.9, "#ffd23f")).join("");
const infinity = '<linearGradient id="rainbow" gradientUnits="userSpaceOnUse" x1="1" y1="0" x2="17" y2="0">'
  + ["#e5484d", "#f28c28", "#ffd23f", "#3bb07d", "#4f9cf0", "#9b6be0"].map((color, i) => `<stop offset="${i * 20}%" stop-color="${color}"/>`).join("") + "</linearGradient>"
  + line("M9 12C6.6 8.8 5.4 7.8 4.2 7.8C2.4 7.8 1.6 9.8 1.6 12C1.6 14.2 2.4 16.2 4.2 16.2C5.4 16.2 6.6 15.2 9 12C11.4 8.8 12.6 7.8 13.8 7.8C15.6 7.8 16.4 9.8 16.4 12C16.4 14.2 15.6 16.2 13.8 16.2C12.6 16.2 11.4 15.2 9 12Z", "url(#rainbow)", 2.6);
const ring = (n, r, size, color) => Array.from({ length: n }, (_, i) => {
  const a = i * 2 * Math.PI / n;
  return dot((7 + r * Math.cos(a)).toFixed(2), (8.4 + r * Math.sin(a)).toFixed(2), size, color);
}).join("");
const marigold = line("M7 13V23", "#4f9d4a", 1.4) + shape("M7 20.4C8.4 17.4 10.6 16.4 12.8 16.6C12.2 19.2 10 20.8 7 20.4Z", "#4f9d4a")
  + ring(10, 4.6, 2.1, "#ee7a1b") + ring(7, 2.6, 1.9, "#ff9f2e") + dot(7, 8.4, 1.8, "#ffc861");
const powder = [
  dot(3.6, 4.6, 3.4, "#ec4899") + dot(7.4, 2.4, 1.7, "#ec4899") + dot(20.4, 4.4, 3.4, "#22c1dc") + dot(16.6, 2.2, 1.6, "#22c1dc")
    + dot(3.4, 19.6, 3.2, "#8b5cf6") + dot(20.6, 19.4, 3.3, "#f9b81f") + dot(1.8, 12, 1.5, "#f9b81f") + dot(22.4, 12, 1.5, "#ec4899"),
  dot(6, 18, 1.7, "#22c55e") + dot(18.2, 7.4, 1.6, "#f9b81f") + dot(9, 21.4, 1.2, "#ec4899") + dot(6.6, 7.4, 1.2, "#22c1dc") + dot(17, 18.6, 1.4, "#ec4899"),
];

const cat = '<g stroke="#9aa1b5" stroke-width=".6" stroke-linejoin="round">' + line("M10.6 20.6C14 20.6 14.4 16.4 12.6 13.6", "#9aa1b5", 2.4) + line("M10.6 20.6C14 20.6 14.4 16.4 12.6 13.6", "#3a3e4d", 1.5)
  + shape("M2.4 22.4C1.4 17 3 12.6 6.4 12.6C9.8 12.6 11.4 17 10.4 22.4Z", "#3a3e4d") + shape("M1.6 9.6L1.9 2.6L4.6 4.8H8.2L10.9 2.6L11.2 9.6C11.2 12.4 9 14 6.4 14C3.8 14 1.6 12.4 1.6 9.6Z", "#3a3e4d") + "</g>"
  + dot(4.4, 8.8, 1.2, "#ffd23f") + dot(8.4, 8.8, 1.2, "#ffd23f") + box(4.1, 7.8, .6, 2, "#17181c") + box(8.1, 7.8, .6, 2, "#17181c");
const frog = dot(4, 7.6, 2.9, "#57b84f") + dot(12, 7.6, 2.9, "#57b84f") + '<ellipse cx="8" cy="14" rx="7.8" ry="7" fill="#57b84f"/>'
  + dot(4, 7.4, 1.8, "#fff") + dot(12, 7.4, 1.8, "#fff") + dot(4.3, 7.5, .95, "#17181c") + dot(11.7, 7.5, .95, "#17181c") + line("M3.4 14.4C5.4 17.8 10.6 17.8 12.6 14.4", "#256b2c", 1.2);
const mug = line("M4 1.6C2.8 3.4 5.2 4.6 4 6.6M8 1.6C6.8 3.4 9.2 4.6 8 6.6", "#aab1c2", 1.1) + line("M10.6 11.4C14.4 10.8 14.4 17.4 10.4 17", "#e9edf6", 1.7)
  + shape("M.6 8.8H11.4V18.4C11.4 20.8 9.8 22.4 7.4 22.4H4.6C2.2 22.4 .6 20.8 .6 18.4Z", "#e9edf6", 'stroke="#aab1c2" stroke-width=".4"') + shape("M.8 9H11.2V11.2H.8Z", "#7a4a2b") + box(.8, 14.6, 10.4, 2.4, "#4f9cf0");
const mooncake = dot(9.6, 6.8, 6, "#ffe9a3") + dot(7.6, 5.4, 1, "#f3d27a") + dot(11.4, 8.4, 1.3, "#f3d27a") + dot(11.6, 4.4, .7, "#f3d27a")
  + [1.8, 4.4, 7, 9.6, 12.2].map(x => dot(x, 16.2, 1.7, "#c97a2f")).join("") + box(.6, 16, 12.8, 5.8, "#b5651f", 'rx="1.6"') + '<ellipse cx="7" cy="16.2" rx="5" ry="1.7" fill="#eba94f"/>' + line("M5 16.2H9M7 15.4V17", "#b5651f", .7);
const star = (x, y, r, color) => shape("M" + Array.from({ length: 10 }, (_, i) => {
  const a = i * Math.PI / 5 - Math.PI / 2, size = i % 2 ? r * .42 : r;
  return `${(x + size * Math.cos(a)).toFixed(2)} ${(y + size * Math.sin(a)).toFixed(2)}`;
}).join("L") + "Z", color);
const juneteenth = box(0, 0, 13, 12, "#2f56b8") + shape("M0 9.4C4 6.4 9 6.4 13 9.4V12H0Z", "#d8232f") + star(6.5, 6, 4, "#fff");
// "I love you" in American Sign Language: the thumb, the first and the little finger are out.
const hand = '<g stroke="#b98212" stroke-width=".5">' + box(9.9, 4.4, 2.6, 11, "#ffc83d", 'rx="1.3"') + box(3, 1.6, 2.7, 13, "#ffc83d", 'rx="1.3"')
  + '<rect x="-.4" y="11.2" width="2.7" height="8.4" rx="1.3" transform="rotate(-38 1 15.4)" fill="#ffc83d"/>'
  + shape("M3 12.4H12.5V17.6C12.5 20.8 10.6 23 7.8 23C5 23 3 20.8 3 17.6Z", "#ffc83d") + box(5.5, 9, 2.4, 6, "#ffc83d", 'rx="1.2"') + box(7.7, 9, 2.4, 6, "#ffc83d", 'rx="1.2"') + "</g>";
// "hi" in braille: raised dots are filled.
const braille = [[1, 1, 0, 0, 1, 0], [0, 1, 0, 1, 0, 0]].map((cell, c) => cell.map((raised, i) =>
  dot(2 + c * 9.4 + (i > 2 ? 3.8 : 0), 7 + i % 3 * 5, raised ? 1.7 : .8, raised ? "#4f9cf0" : "#8f929c")).join("")).join("");
const broom = '<g transform="rotate(16 6 12)">' + line("M6 .8V13", "#a9673a", 1.5) + shape("M4.6 13H7.4L10.4 22.6C7.6 23.6 4.4 23.6 1.6 22.6Z", "#e3b04b")
  + line("M4.6 16.4L3.6 22M6 16.4V22.6M7.4 16.4L8.4 22", "#b17f24", .7) + box(4.1, 12.6, 3.8, 2.2, "#d8232f", 'rx=".6"') + "</g>";
const cake = box(6.6, 5, 1.7, 5, "#7db4f5") + flame(7.45, 3.1) + box(2.6, 9.6, 9.8, 5.4, "#f9a8c9", 'rx="1"') + box(.4, 14.4, 14.2, 7.6, "#fbe3c0", 'rx="1.2"')
  + shape("M.4 15.6C.4 14.8 1 14.4 1.6 14.4H13.4C14 14.4 14.6 14.8 14.6 15.6V17C13.4 18.8 12 18.8 11 17C10 18.8 8.4 18.8 7.5 17C6.4 18.8 5 18.8 4 17C3 18.8 1.4 18.8 .4 17Z", "#ec5f99");
const drop = (x, y, size, color) => shape("M0 -1.7C1 -.4 1.3 .2 1.3 .8A1.3 1.3 0 0 1 -1.3 .8C-1.3 .2 -1 -.4 0 -1.7Z", color, `transform="translate(${x} ${y}) scale(${size})"`);
const water = [
  dot(3.4, 19.4, 3.2, "#38a9f0") + dot(20.6, 19.4, 3.2, "#38a9f0") + dot(7, 21.8, 1.9, "#38a9f0") + dot(17, 21.8, 1.9, "#38a9f0") + dot(12, 22.4, 1.5, "#7fd0ff")
    + drop(3, 5.2, 1.9, "#38a9f0") + drop(21, 5.2, 1.9, "#38a9f0") + drop(7.4, 2.4, 1.2, "#7fd0ff") + drop(16.6, 2.4, 1.2, "#7fd0ff"),
  drop(1.8, 12, 1.1, "#7fd0ff") + drop(22.2, 12, 1.1, "#7fd0ff") + drop(6.4, 17.4, 1.1, "#7fd0ff") + drop(17.8, 8.4, 1.1, "#38a9f0"),
];
const helmet = [dot(12, 11.4, 11, "#2b4a78"),
  dot(12, 11.4, 10.8, "#bfe0ff", 'fill-opacity=".16" stroke="#e9edf6" stroke-width="1.5"') + line("M5.2 8.4C6 6 7.4 4.6 9.4 3.8", "#fff", 1.3) + box(4.6, 20.2, 14.8, 3.4, "#e9edf6", 'rx="1.5"') + dot(12, 21.9, .9, "#d8232f")];
const towel = '<g transform="translate(6 1.5) scale(.82 .95)"><g stroke="#8fa3bd" stroke-width=".4">' + shape("M14.4 5.6C14.6 3.4 20.6 3.2 21 5.6V18.4H14.4Z", "#f4f7fc") + "</g>" + box(14.6, 13, 6.2, 1.3, "#4f9cf0") + box(14.6, 15.4, 6.2, 1.3, "#4f9cf0")
  + line("M15.4 18.6V19.8M17 18.6V19.8M18.6 18.6V19.8M20.1 18.6V19.8", "#f4f7fc", .7) + "</g>";

const eid = beside(17, moon);

// In calendar order, but Hanukkah before Christmas: when two overlap, the day of the month picks one by
// its place in this list. `daily`: the drawing changes each day.
export const GOODIES = [
  { id: "braille-day", on: yearly(1, 4), art: beside(17, braille), hello: "Happy World Braille Day!" },
  { id: "epiphany", on: yearly(1, 6), art: beside(12.5, broom), hello: "The Befana was here!" },
  { id: "lunar-new-year", on: moving(3, "2027-02-06", "2028-01-26", "2029-02-13", "2030-02-03", "2031-01-23"),
    art: beside(13, lantern), hello: "Happy Lunar New Year!" },
  { id: "eid-al-fitr", on: moving(3, "2027-03-09", "2028-02-26", "2029-02-14", "2030-02-04", "2031-01-24"), art: eid, hello: "Eid Mubarak!" },
  { id: "leap-day", on: leapDay, art: beside(16, frog), hello: "Happy Leap Day!" },
  { id: "womens-day", on: yearly(3, 8), art: beside(14.2, mimosa), hello: "Happy Women's Day!" },
  { id: "pi-day", on: yearly(3, 14), art: beside(14, pi), hello: "Happy Pi Day!" },
  { id: "nowruz", on: yearly(3, 20, 2), art: beside(14, sprouts), hello: "Nowruz Mubarak!" },
  { id: "holi", on: moving(2, "2027-03-22", "2028-03-11", "2029-02-28", "2030-03-20", "2031-03-09"), art: around(...powder), hello: "Happy Holi!" },
  { id: "trans-day", on: yearly(3, 31), art: beside(15, flag(stripes("#5bcefa", "#f5a9b8", "#ffffff", "#f5a9b8", "#5bcefa"))),
    hello: "Happy Trans Day of Visibility!" },
  { id: "april-fools", on: yearly(4, 1), art: upsideDown, hello: "Everything looks normal." },
  { id: "easter", on: easter(2), art: beside(13.2, egg), hello: "Happy Easter!" },
  { id: "songkran", on: yearly(4, 13, 3), art: around(...water), hello: "Happy Songkran!" },
  { id: "eid-al-adha", on: moving(3, "2027-05-16", "2028-05-05", "2029-04-24", "2030-04-13", "2031-04-02"), art: eid, hello: "Eid Mubarak!" },
  { id: "may-the-fourth", on: yearly(5, 4), art: beside(11, sword), hello: "May the 4th be with you!" },
  { id: "vesak", on: moving(2, "2027-05-20", "2028-05-08", "2029-05-27", "2030-05-16", "2031-05-06"), art: beside(16, lotus), hello: "Happy Vesak!" },
  { id: "towel-day", on: yearly(5, 25), art: around("", towel, 1), hello: "Don't panic!" },
  { id: "autistic-pride", on: yearly(6, 18), art: beside(18, infinity), hello: "Happy Autistic Pride Day!" },
  { id: "juneteenth", on: yearly(6, 19), art: beside(15, flag(juneteenth)), hello: "Happy Juneteenth!" },
  { id: "pride", on: yearly(6, 24, 7), art: beside(15, flag(stripes("#e5484d", "#f28c28", "#ffd23f", "#2f9e4f", "#3b6fd8", "#8b4fc0"))), hello: "Happy Pride!" },
  { id: "moon-landing", on: yearly(7, 20), art: around(...helmet, 0.62), hello: "One small step!" },
  { id: "sysadmin-day", on: lastFriday(7), art: beside(15, mug), hello: "Thank your system administrator!" },
  { id: "cat-day", on: yearly(8, 8), art: onHead(ears, { level: true }), hello: "Meow!" },
  { id: "friday-13", on: friday13, art: beside(15, cat), hello: "Friday the 13th!" },
  { id: "programmers-day", on: yearDay(256), art: onEyes(glasses), hello: "Happy Programmers' Day!" },
  { id: "pirate-day", on: yearly(9, 19), art: onHead(pirate), hello: "Arrr!" },
  { id: "mid-autumn", on: moving(2, "2027-09-15", "2028-10-03", "2029-09-22", "2030-09-12", "2031-10-01"),
    art: beside(15.8, mooncake), hello: "Happy Mid-Autumn Festival!" },
  { id: "sign-languages", on: yearly(9, 23), art: beside(14.6, `<g transform="translate(1.8 0)">${hand}</g>`), hello: "Happy Day of Sign Languages!" },
  { id: "halloween", on: yearly(10, 29, 3), art: onHead(witch), hello: "Boo!" },
  { id: "diwali", on: moving(3, "2027-10-28", "2028-10-16", "2029-11-04", "2030-10-25", "2031-11-13"), art: beside(13.6, lamp), hello: "Happy Diwali!" },
  { id: "day-of-the-dead", on: yearly(11, 1, 2), art: beside(14, marigold), hello: "¡Feliz Día de Muertos!" },
  { id: "disability-day", on: yearly(12, 3), art: beside(15, flag(disability)), hello: "Day of Persons with Disabilities" },
  { id: "hanukkah", on: moving(8, "2027-12-24", "2028-12-12", "2029-12-01", "2030-12-20", "2031-12-09"), daily: true,
    art: beside(20, hanukkiah), hello: "Happy Hanukkah!" },
  { id: "santa-hat", on: yearly(12, 20, 7), art: onHead(santa), hello: "Ho ho ho!" },
  { id: "kwanzaa", on: yearly(12, 26, 7), daily: true, art: beside(18.4, kinara), hello: "Happy Kwanzaa!" },
  { id: "new-year", on: yearly(12, 31, 2), art: onHead(party), hello: "Happy New Year!" },
];

// An agent that has worked for an hour, on any day: `goodie.js` picks it for the pane.
export const COFFEE = { id: "coffee", art: beside(15, mug) };
const NIGHTCAP = { id: "nightcap", art: onHead(nightcap), hello: "Good night!" };
const BIRTHDAY = { id: "birthday", art: beside(15, cake), hello: "Happy birthday!" };

// The goodie of a time and which of its days it is, else null: the person's birthday ("MM-DD"), then the
// day's goodie, then the nightcap from midnight to 5.
export function goodieOf(date, birthday) {
  const [, month, day] = /^(\d\d)-(\d\d)$/.exec(birthday ?? "") ?? [];
  return (month ? today([{ ...BIRTHDAY, on: yearly(Number(month), Number(day)) }], date) : null)
    ?? today(GOODIES, date) ?? (date.getHours() < 5 ? { goodie: NIGHTCAP, day: 1 } : null);
}
