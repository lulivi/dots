// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane-names" }, "program_background": true } } }
// Shows the program's icon (the app's program table), the agent's name or the terminal's title,
// the folder and its branch, the zoomed chip and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
//
// Modified from Herdr's `sheet-pane` mod (version 0.1.19, Apache-2.0): see NOTICE at the repository
// root. Changes, each marked "names:": while shared `names.hidden` is on, the folder and the branch
// are made-up ones, and a terminal's name is its program's (or a made-up one for a pane someone
// named), never the terminal's own title. A mod pane's name stays: it is the file shown, which is
// content. The icons are this mod's own copies of Herdr's `pane` ones. With the prop
// `terminalHistory: true` (the Power Tools layout), plain mouse Back/Forward over a terminal runs
// the Back and Forward commands. The four buttons have a tooltip with their key.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, shared, spaces, keys, window } from "herdr";
// names: a made-up folder, branch and name while shared `names.hidden` is on.
import * as alias from "./alias.js";
// names: seasonal pictures in place of the icons.
import { goodie } from "./goodie.js";
// names: the key in a button's tooltip.
import { formatShortcut } from "./shortcut.js";

// names: where the layout puts the header, for the side-button target below. Match the first
// visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

// names: the Power Tools layout opts its terminal frames into workspace history.
function terminalHistoryTarget(bottom) {
  function press(e, cx) {
    const m = e.modifiers;
    if (m.alt || m.control || m.shift || m.platform || m.function) return;
    cx.stop_propagation();
    run(`back-and-forward.${e.button}`);
  }

  // The header spans its pane's width. Herdr clips this transparent hitbox to
  // the frame, even after a split or resize. It only listens for side presses.
  const target = div().absolute().left_0().right_0().h(65536);
  return (bottom ? target.bottom_0() : target.top_0())
    .on_mouse_down("back", press)
    .on_mouse_down("forward", press);
}

// names: a button's tooltip, with the key bound to its command, as the pane menu shows it.
function tipOf(text, action, bindings) {
  const bound = bindings.find(b => b.section === "global" && b.action === action)?.keys;
  return bound ? `${text} (${formatShortcut(bound, window()?.platform === "macos")})` : text;
}

export default class Pane extends View {
  init() { this.hovered = false; }

  // names: `tip`, the tooltip.
  button(t, id, icon, tip, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip) // names:
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane-names/${icon}.svg`).size(14));
  }

  render() {
    const pane = props()?.pane;
    // names: the opt-in for the side-button target.
    const terminalHistory = props()?.terminalHistory === true;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    // A program that sets no title leaves the terminal's address ("t16"): that isn't a name.
    const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const real = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    // names: never the terminal's own title while hidden; a mod pane's name stays.
    const hidden = shared("names.hidden") === true;
    const name = !hidden || !p.terminal ? real : p.name ? alias.label(p.name, p.program?.name) : p.program?.name || "terminal";
    const where = hidden ? alias.path(p.cwd, home(), spaces().find((s) => s.tabs?.some((c) => c.id === p.tab))?.name) : folder(p.cwd);
    const branch = hidden ? alias.branch(p.branch) : p.branch;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    // names: a goodie's picture, if there is one.
    const picture = goodie(p);
    const pic = picture ? image(picture.path).w(picture.width).h(picture.height) : icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const bindings = this.hovered ? keys() : []; // names: for the tooltips; keys() reads a file
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      // names: mod panes keep their own side-button handlers.
      .when(Boolean(p.terminal) && terminalHistory, el => el.relative().child(terminalHistoryTarget(bottom)))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane-names/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      // names: `where` and `branch` are made up while hidden.
      .child(div().flex_1().truncate().text_color(t.dim).child(branch ? `${where} · ${branch}` : where))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      // names: `tipOf(…)` in each of the four is its tooltip.
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", tipOf("Split right", "pane.split:right", bindings), "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", tipOf("Split down", "pane.split:down", bindings), "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", tipOf(p.zoomed ? "Show all panes" : "Zoom", "pane.zoom", bindings), "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", tipOf("Close pane", "pane.close", bindings), "pane.close", { pane })));
  }
}
