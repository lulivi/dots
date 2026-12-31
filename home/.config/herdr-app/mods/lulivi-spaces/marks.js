import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { markFill } from "./colors.js";

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
export const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

const LOCAL = [
  "globe", "site", "devcontainer", "play", "stat-cpu", "stat-disk", "stat-power", "stat-temp",
  "star", "heart", "home", "briefcase", "flag", "bookmark", "lock", "cloud", "lab", "book", "box", "music",
];
const GENERAL = [
  "folder", "archive", "layers", "files", "file-text", "pin", "clock", "circle-check",
  "terminal", "monitor", "server", "git-branch", "git-compare", "search", "settings", "square-pen",
  ...LOCAL,
];
const DEVELOPMENT = [
  "node", "python", "php", "ruby", "swift", "go", "java", "kotlin", "scala", "dart", "lua", "zig",
  "tsc", "npm", "pnpm", "yarn", "bun", "deno", "composer", "cargo", "gradle", "mvn", "poetry", "uv",
  "astro", "next", "nuxt", "vite", "webpack", "electron", "flutter", "tauri", "flask", "fastapi", "jest", "pytest",
];
const TOOLS = [
  "gh", "git", "glab", "docker", "podman", "kubectl", "terraform", "nginx", "vercel", "netlify", "ansible", "helm",
  "sqlite3", "redis-cli", "mysql", "psql", "mongosh", "supabase", "prisma", "ssh", "tmux", "nvim", "vim", "emacs",
  "agent", "claude", "goose", "copilot", "gemini", "cursor", "ollama", "opencode", "grok", "amp", "pi", "kimi",
];
export const ICON_GROUPS = { Symbols: GENERAL, Development: DEVELOPMENT, Tools: TOOLS };
export const SYMBOLS = Object.values(ICON_GROUPS).flat();
export const ASSETS = "data/spaces-sidebar/icons";
export const isAsset = icon => typeof icon === "string" && /^data\/spaces-sidebar\/icons\/[a-z0-9-]+\.(svg|png|jpe?g)$/.test(icon);

export function svgAsset(icon) {
  const path = icon?.tint ?? icon;
  return isAsset(path) && path.endsWith(".svg") ? path : null;
}

export function customMark(icon, fill, size) {
  if (icon?.tint && svgAsset(icon)) return svg(icon.tint).size(size).flex_none().text_color(fill);
  if (isAsset(icon)) return image(icon).size(size).flex_none();
  if (typeof icon === "string" && EMOJI.exec(icon)?.[0] === icon)
    return h_flex().size(size).flex_none().items_center().justify_center().text_size(size - 2).child(icon);
  const symbol = SYMBOLS.includes(icon) ? icon : "folder";
  const base = LOCAL.includes(symbol) ? "mods/lulivi-spaces" : GENERAL.includes(symbol) ? "mods/workspace-chrome" : "icons";
  return svg(`${base}/${symbol}.svg`).size(size).flex_none().text_color(fill);
}

export function folderMark(t, style, size, fallback) {
  return customMark(style?.icon ?? "folder", style?.color ? markFill(t, style.color, false) : fallback, size);
}

export function ink(fill) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(fill.slice(i, i + 2), 16));
  return (299 * r + 587 * g + 114 * b > 155000) ? "#151515" : "#ffffff";
}

// A space always has a colored tile behind its chosen icon, even in dot mode.
export function spaceTile(icon, fill, size = 18) {
  return h_flex().size(size).flex_none().rounded(5).bg(fill).items_center().justify_center()
    .child(customMark(icon, ink(fill), size - 4));
}

export function letterMark(label, fill) {
  return h_flex().size_full().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color(ink(fill)).child(spaceAvatar(label));
}
