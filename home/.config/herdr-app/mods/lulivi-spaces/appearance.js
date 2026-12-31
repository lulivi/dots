// The menu opens this dialog for one id. Apply each choice without closing it.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, TextareaState, SliderState, Slider, SliderTrack, SliderIndicator, SliderThumb } from "gpui-base";
import { appHome, closeOverlay, exec, pickFiles, props, settings, shared, setShared, spaces, theme, window } from "herdr";
import { mkdir, unlink, readFile, writeFile } from "fs/promises";
import { pastedSvg } from "./pasted-svg.js";
import { sh } from "./sh.js";
import * as C from "./controls.js";
import * as model from "./model.js";
import * as names from "./names.js";
import { PALETTE, DEFAULT_COLOR, lettersOn, markFill } from "./colors.js";
import { ASSETS, EMOJI, ICON_GROUPS, SYMBOLS, isAsset, svgAsset, customMark, folderMark, spaceTile, letterMark } from "./marks.js";

const COLORS = [...PALETTE, ...[
  "#f97316", "#ffbe38", "#a3e635", "#2dd4bf", "#38bdf8", "#818cf8",
  "#a855f7", "#e879f9", "#fb7185", "#ef4444", "#92400e", "#64748b",
  "#fed7aa", "#fef08a", "#a7f3d0", "#bae6fd", "#ddd6fe", "#fbcfe8",
  "#c2410c", "#b91c1c", "#7e22ce", "#047857", "#0369a1", "#4338ca",
  "#ffffff", "#cbd5e1", "#94a3b8", "#475569", "#334155", "#111827",
].map(hex => [hex, hex])];
const CHANNELS = ["#ef6464", "#4cc684", "#579dff"];
// Tiles in a row of both grids, and how far each arrow key goes in them.
const COLUMNS = 12;
const STEPS = { left: -1, right: 1, up: -COLUMNS, down: COLUMNS };

function hexCode(text) {
  const match = /^#?([a-f0-9]{6})$/i.exec(text.trim());
  return match ? "#" + match[1].toLowerCase() : null;
}

function update(key, id, value) {
  const next = { ...shared(key) };
  if (value) next[id] = value;
  else delete next[id];
  setShared(key, next);
}

const RECENT = "space.appearance.recent";
const LIMIT = 7;

export function quickChoices(field) {
  const values = shared(RECENT)?.[field] ?? [];
  const colors = field === "color";
  const valid = value => colors ? typeof value === "string" && (hexCode(value) === value || PALETTE.some(([k]) => k === value))
    : SYMBOLS.includes(value);
  const defaults = colors ? [...PALETTE.map(([key]) => key), "#f97316"]
    : ["folder", "layers", "terminal", "globe", "server", "gh", "docker"];
  return [...new Set([...values.filter(valid), ...defaults])].slice(0, LIMIT);
}

export function styleFor({ folder, id }) {
  return folder ? shared("space.folders.styles")?.[id] ?? {}
    : { color: shared("space.colors")?.[id], icon: shared("space.icons")?.[id] };
}

// Apply just the changed field so independent color and icon edits never overwrite each other.
export function applyStyle(target, patch) {
  const { folder, id } = target;
  if (folder ? !model.folder(model.load(), id) : !spaces().some(w => w.id === id)) return false;
  const before = styleFor(target);
  const { color, icon } = { ...before, ...patch };
  if (folder) update("space.folders.styles", id, color || icon ? { color, icon } : null);
  else {
    if ("color" in patch) update("space.colors", id, color);
    if ("icon" in patch) update("space.icons", id, icon);
  }
  const recent = { ...shared(RECENT) };
  for (const [field, value] of Object.entries(patch)) {
    if (!value || value === before[field] || (field === "icon" && !SYMBOLS.includes(value))) continue;
    recent[field] = [value, ...(recent[field] ?? []).filter(v => v !== value)].slice(0, LIMIT);
  }
  setShared(RECENT, recent);
  return true;
}

// Only remove generated copies that no current mark still uses. A tinted
// SVG and its full-color version refer to the same file.
export async function removeImport(icon) {
  const path = icon?.tint ?? icon;
  if (!isAsset(path)) return;
  const uses = value => (value?.tint ?? value) === path;
  if (Object.values(shared("space.icons") ?? {}).some(uses)) return;
  if (Object.values(shared("space.folders.styles") ?? {}).some(style => uses(style?.icon))) return;
  await unlink(appHome() + "/" + path).catch(() => {});
}

function automatic(id) {
  const colors = { ...shared("space.colors") };
  delete colors[id];
  const used = Object.values(colors);
  const count = token => used.filter(c => c === token).length;
  return PALETTE.reduce((best, [key]) => count(key) < count(best) ? key : best, DEFAULT_COLOR);
}

// The file picker can return files outside the home readable with fs/promises.
// Only the generated asset name goes into shared state.
class IconError extends Error {}

async function newAsset(ext) {
  await mkdir(appHome() + "/" + ASSETS, { recursive: true });
  return ASSETS + "/" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + "." + ext;
}

// Both pickFiles() and appHome() return native Windows paths in WSL mode.
async function linuxPath(path) {
  const result = await exec("wslpath", ["-u", path]);
  const converted = result.stdout.trimEnd();
  if (result.code !== 0 || !converted.startsWith("/")) throw new IconError("Couldn't convert the image path for WSL.");
  return converted;
}

async function importIcon(path) {
  const ext = /\.(svg|png|jpe?g)$/i.exec(path)?.[1].toLowerCase();
  if (!ext) throw new IconError("Choose an SVG, PNG or JPEG file.");
  const asset = await newAsset(ext);
  const local = appHome() + "/" + asset;
  let dest = local;
  if (window()?.platform === "windows" && settings()?.wsl) {
    path = await linuxPath(path);
    dest = await linuxPath(dest);
  }
  const result = await sh(["-c", `
    [ -f "$1" ] && [ -s "$1" ] || exit 1
    [ "$(wc -c < "$1")" -le 2097152 ] || exit 2
    case "$3" in
      svg) ;;
      png) [ "$(od -An -tx1 -N8 "$1" | tr -d '[:space:]')" = 89504e470d0a1a0a ] || exit 1 ;;
      *) [ "$(od -An -tx1 -N3 "$1" | tr -d '[:space:]')" = ffd8ff ] || exit 1 ;;
    esac
    cp "$1" "$2"
  `, "icon", path, dest, ext]);
  if (result.code === 2) throw new IconError("Choose an image up to 2 MB.");
  if (result.code !== 0) throw Error("Couldn't import this image.");
  if (ext === "svg") {
    // Read the copy inside the app home, even when the source is outside it.
    try {
      const original = await readFile(local, "utf8");
      const code = pastedSvg(original, 2 * 1024 * 1024);
      if (!code) throw new IconError("Choose a complete, self-contained SVG.");
      if (code !== original) await writeFile(local, code);
    } catch (error) {
      await removeImport(asset);
      throw error;
    }
  }
  return asset;
}

export default class Appearance {
  init(cx) {
    const { appearance, overlay } = props();
    // For each grid, the focus handle of the one tile where Tab stops, and the place of that tile once the
    // arrow keys moved it (grid() in render()).
    this.stops = { colors: { handle: cx.focus_handle() }, icons: { handle: cx.focus_handle() } };
    this.target = appearance;
    this.overlay = overlay;
    this.imports = new Set();
    this.request = 0;
    const style = styleFor(appearance);
    this.icon = style.icon;
    this.group = Object.keys(ICON_GROUPS).find(key => ICON_GROUPS[key].includes(this.icon)) ?? "Symbols";
    this.color = style.color;
    this.hex = InputState.new({ placeholder: "#RRGGBB" });
    // A single-line Input removes pasted line breaks, joining SVG attributes or coordinates.
    this.emoji = TextareaState.new({ placeholder: "Paste emoji or SVG", rows: 1 });
    this.sliders = CHANNELS.map(() => SliderState.new({ max: 255 }));
    this.showColor(this.color);
    if (EMOJI.test(this.icon)) this.emoji.set_value(this.icon);
    this.hex.on("change", (_, cx) => {
      const code = hexCode(this.hex.value());
      if (code && code !== hexCode(this.fill())) this.setColor(code, true);
      cx.notify();
    });
    this.emoji.on("focus", () => {
      const end = this.emoji.value().length;
      if (end) this.emoji.set_selected_range({ start: 0, end });
    });
    this.emoji.on("change", (_, cx) => this.inputIcon(this.emoji.value().trim(), cx));
    for (const slider of this.sliders) {
      slider.on("change", (_, cx) => {
        const code = "#" + this.sliders.map(s => Math.round(s.value()).toString(16).padStart(2, "0")).join("");
        if (code !== hexCode(this.fill()) || !hexCode(this.hex.value())) {
          this.dragging = true;
          this.color = code;
          this.hex.set_value(code);
        }
        cx.notify();
      });
      // Only the final color belongs in recent choices.
      slider.on("release", () => {
        if (this.dragging) this.setColor(this.color);
      });
    }
    const done = () => { if (!this.busy && !this.problem()) closeOverlay(this.overlay); };
    this.hex.on("submit", done);
    this.emoji.on("submit", done);
  }

  fill() {
    const t = theme();
    if (this.target.folder && !this.color) return t.dim.slice(0, 7);
    return markFill(t, this.color, !this.target.folder && lettersOn()).slice(0, 7);
  }

  setColor(token, typing = false) {
    this.dragging = false;
    this.showColor(token, typing);
    applyStyle(this.target, { color: token });
  }

  showColor(token, typing = false) {
    this.color = token;
    this.stops.colors.at = null;
    const hex = this.fill();
    if (!typing) this.hex.set_value(hex);
    this.sliders.forEach((s, i) => s.set_value(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)));
  }

  setIcon(icon, typing = false) {
    this.request++;
    const old = this.icon?.tint ?? this.icon;
    if (!applyStyle(this.target, { icon })) return;
    if (isAsset(old)) this.imports.add(old);
    this.icon = icon;
    this.stops.icons.at = null;
    this.error = null;
    if (!typing) this.emoji.set_value("");
  }

  inputIcon(text, cx) {
    if (text.startsWith("<")) this.paste(text, cx);
    else if (text && EMOJI.exec(text)?.[0] === text) this.setIcon(text, true);
    else if (!text && EMOJI.test(this.icon)) this.setIcon(null, true);
    else {
      this.request++;
      this.error = text ? "Paste one emoji or a complete SVG." : null;
    }
    cx.notify();
  }

  paste(text, cx) {
    const code = pastedSvg(text);
    if (!code) {
      this.request++;
      this.error = "Paste a complete, self-contained SVG.";
      return;
    }
    this.importImage(cx, async () => {
      const asset = await newAsset("svg");
      await writeFile(appHome() + "/" + asset, code);
      return asset;
    });
  }

  pick(cx) {
    this.importImage(cx, async () => {
      const [file] = await pickFiles({ prompt: "Choose an icon", multiple: false }) ?? [];
      return file ? importIcon(file) : null;
    });
  }

  importImage(cx, load) {
    const request = ++this.request;
    this.busy = request;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const asset = await load();
        if (asset) {
          this.imports.add(asset);
          if (request === this.request) this.setIcon(asset);
        }
      } catch (e) {
        if (request === this.request) this.error = e instanceof IconError ? e.message : "Couldn't import this image.";
      }
      if (request === this.busy) this.busy = null;
      cx.notify();
    });
  }

  async close() {
    this.request++;
    await Promise.all([...this.imports].map(removeImport));
  }

  problem() {
    if (!hexCode(this.hex.value())) return "Enter six hex digits, like #FF5733.";
    return this.error;
  }

  preview(t) {
    const { folder, id, nested } = this.target;
    const m = model.load();
    const label = folder ? (names.hidden() ? names.folderNames(model.folders(m)).get(id) : model.folder(m, id)?.name)
      : names.space(spaces().find(w => w.id === id)?.name ?? "");
    const fill = this.fill();
    const emoji = !folder && !nested && !lettersOn() && !this.icon && EMOJI.exec(label)?.[0];
    const mark = folder ? folderMark(t, this, 16, t.dim)
      : this.icon ? spaceTile(this.icon, fill)
      : emoji ? customMark(emoji, fill, 18)
      : nested ? customMark("git-branch", t.dim, 16)
      : lettersOn() ? div().size(18).child(letterMark(label, fill))
      : div().size(12).rounded(4).bg(fill);
    return h_flex().h(36).flex_none().px(10).gap(9).items_center().rounded(7).bg(t.chrome)
      .child(mark).child(div().truncate().child(emoji ? label.slice(emoji.length).trimStart() : label ?? ""));
  }

  render() {
    const t = theme(), problem = this.problem();
    const path = svgAsset(this.icon);
    // Tab stops once at a grid: at the tile the arrow keys went to, else at the chosen one, else at the first.
    // That tile has the grid's focus handle, so the keyboard goes with it. Enter and Space choose.
    const grid = (name, items, chosen, draw) => {
      const stop = this.stops[name], at = stop.at ?? Math.max(0, items.findIndex(chosen));
      const tiles = items.map((item, i) => i === at ? draw(item).track_focus(stop.handle) : draw(item).tab_stop(false));
      return v_flex().id("grid-" + name).gap(4)
        .on_key_down((e, cx) => {
          const to = (stop.at ?? at) + STEPS[e.key];
          if (Number.isNaN(to) || Object.values(e.modifiers ?? {}).some(Boolean)) return;
          cx.stop_propagation();
          if (!items[to]) return;
          stop.at = to;
          stop.handle.focus();
          cx.notify();
        })
        .children(Array.from({ length: Math.ceil(items.length / COLUMNS) }, (_, i) =>
          h_flex().justify_between().children(tiles.slice(i * COLUMNS, (i + 1) * COLUMNS))));
    };
    // The chosen one has the accent border already: a background tells it from the one with the keyboard,
    // and with the keyboard on it, its border is another one.
    const tile = (key, name, selected, action) => C.control(t, key, action, { tip: name, name: selected ? name + ", chosen" : name, hover: s => s.bg(t.hover) })
      .size(28).rounded(7).when(selected, el => el.border_color(t.accent).bg(t.selected).focus(s => s.border_color(t.foreground)));
    return v_flex().size_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(h_flex().items_center().justify_between()
        .child(div().font_semibold().text_size(15).child("Color & icon"))
        .child(C.esc(t, () => closeOverlay(this.overlay))))
      .child(this.preview(t))
      .child(grid("colors", COLORS, ([token]) => token === this.color, ([token, name]) =>
        tile(token, name, token === this.color, () => this.setColor(token))
          .child(div().size(20).rounded(6).bg(markFill(t, token, !this.target.folder && lettersOn())))))
      .child(h_flex().gap(14).items_center()
        .child(v_flex().flex_1().children(this.sliders.map((state, i) =>
          Slider.new(state).child(SliderTrack.new(state).flex().items_center().h(20).w_full().child(
            SliderIndicator.new(state).relative().w_full().h(5).rounded(3).bg(t.input)
              .range_style(s => s.rounded(3).bg(CHANNELS[i]))
              .child(SliderThumb.new(state).size(12).rounded(6).bg(CHANNELS[i]).ml(-6).mt(-4)))))))
        .child(div().size(30).rounded(7).bg(this.fill()))
        .child(C.field(t, this.hex).w(94).flex_none()))
      .child(h_flex().gap(4).children(Object.keys(ICON_GROUPS).map(key =>
        C.control(t, "icons-" + key, () => { this.group = key; this.stops.icons.at = null; }, { name: key === this.group ? key + ", chosen" : key, role: "tab", hover: s => s.bg(t.hover) })
          .h(24).flex_1().rounded(6)
          .text_color(key === this.group ? t.foreground : t.muted)
          .when(key === this.group, el => el.bg(t.selected)).child(key))))
      .child(grid("icons", ICON_GROUPS[this.group], key => key === this.icon, key => tile(key, key, key === this.icon, () => this.setIcon(key))
        .child(customMark(key, key === this.icon ? this.fill() : t.muted, 16))))
      .child(h_flex().items_center().justify_between().child(C.button(t, "icon-default", "Default icon", () => this.setIcon(null)))
        // 4 px over and under the text keep the one line of this Textarea in the middle.
        .child(C.field(t, this.emoji).w(138).h(30).py(4).flex_none())
        .child(C.button(t, "icon-file", this.busy ? "Choosing…" : "Choose file…", cx => this.pick(cx))))
      .child(path && !problem
        ? C.link(t, "tint-svg", this.icon.tint ? "Use original SVG colors" : this.target.folder ? "Tint SVG with selected color" : "Match SVG to tile contrast",
          () => this.setIcon(this.icon.tint ? path : { tint: path })).self_start()
        : div().text_color(problem ? t.ansi1 : t.dim).text_size(11)
          .child(problem || "Emoji and SVG, PNG or JPEG files keep their colors."))
      .child(h_flex().gap(8).items_center()
        .child(C.button(t, "reset", "Reset", () => {
          this.setIcon(null);
          this.setColor(this.target.folder ? null : automatic(this.target.id));
        }))
        .child(div().flex_1())
        .child(C.button(t, "done", "Done", () => closeOverlay(this.overlay), { kind: "primary", off: Boolean(this.busy) })));
  }
}
