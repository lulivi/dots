// A result's right-click menu, opened as a popup with props { menu: { root, on, path, id, line,
// column, text, replace } }. `path` (under root) is the file; `id`, `line` and `column` name a
// match in it, and `text` is that match's line. `replace`: the list can be replaced now.
// ↑/↓ move, Enter runs, Esc closes. Drawn like Herdr's own menu.
// `refocus` beside `menu` in the props: Space or M opened it, and the list takes the keyboard back when it
// closes, but not after a click beside it (main.js, close()).
// What needs a program is left for the panel (ops.js); the clipboard is written here.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { props, closeOverlay, run, theme } from "herdr";
import * as ops from "./ops.js";
import * as external from "./external-apps.js";

const MOD = "project-search";
const ROW = 31;
const ICON = {
  settings: "mods/workspace-chrome/settings.svg",
  open: "mods/workspace-chrome/square-pen.svg", app: `mods/${MOD}/open.svg`, reveal: "mods/workspace-chrome/folder.svg",
  copy: `mods/${MOD}/copy.svg`, replace: `mods/${MOD}/replace.svg`, dismiss: "mods/workspace-chrome/x.svg",
};

// Rows: { label, icon, act(cx), rule? (a line above) } and { section } (a heading, not a choice).
// `away`: the choice takes the keyboard elsewhere, to a pane or a dialog.
function rows(m, apps) {
  if (!m.path) return [];
  const target = { panel: m.panel, revision: m.revision, root: m.root, on: m.on, path: m.path, id: m.id ?? null }, abs = ops.under(m.root, m.path);
  const out = [{ section: m.id ? `${ops.base(m.path)} · line ${m.line}` : ops.base(m.path) }];
  out.push({ label: "Open in File Editor", icon: "open", away: true, act: () => ops.request({ op: "open", ...target }) });
  for (const { id, label } of external.choices(apps, { path: abs })) {
    out.push({ label, icon: external.isReveal(id) ? "reveal" : "app", act: () => ops.request({ op: "app", app: id, ...target }) });
  }
  out.push({ label: "Copy path", icon: "copy", rule: true, act: (cx) => cx.write_to_clipboard(abs) });
  out.push({ label: "Copy relative path", icon: "copy", act: (cx) => cx.write_to_clipboard(m.path) });
  if (m.id && typeof m.text === "string") out.push({ label: "Copy line", icon: "copy", act: (cx) => cx.write_to_clipboard(m.text) });
  if (m.replace) out.push({ label: m.id ? "Replace" : "Replace in file", icon: "replace", rule: true, act: () => ops.request({ op: "replace", ...target }) });
  out.push({ label: "Dismiss", icon: "dismiss", rule: !m.replace, act: () => ops.request({ op: "dismiss", ...target }) });
  if (apps?.settingsInstalled) out.push({ label: "Configure external apps…", icon: "settings", rule: true, away: true,
    act: () => run("mod.open", { name: "powertools-settings" }) });
  return out;
}

export default class Menu {
  init(cx) {
    this.at = 0;
    this.back = true; // whether the list takes the keyboard back when this closes
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
    const menu = props()?.menu;
    if (menu?.path && !menu.on) cx.spawn(async (cx) => {
      this.apps = await external.load(menu.on);
      this.at = 0;
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const list = rows(p.menu ?? {}, this.apps);
    const choices = list.filter((r) => r.act);
    const choose = (r, cx) => {
      this.back = !r.away;
      closeOverlay(p.overlay);
      r.act(cx);
    };
    const draw = (r, i) =>
      v_flex()
        .flex_none()
        .when(Boolean(r.rule), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(r.section
          ? div().px(8).pt(3).pb(4).text_size(11).text_color(t.dim).truncate().child(r.section)
          : h_flex()
            .id(`mi-${i}`)
            .h(ROW)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .text_color(t.foreground)
            .when(choices[this.at] === r, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => choose(r, cx))
            .child(svg(ICON[r.icon]).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child(r.label)));
    const long = list.reduce((h, r) => h + (r.rule ? 9 : 0) + (r.section ? 24 : ROW), 10) > 530;
    const items = list.map(draw);
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      // A click beside the menu, which then closes: the keyboard is for what was clicked. Escape and
      // Cmd+W close it too, and Herdr tells the menu of neither. A press that closes the menu does so
      // at once. When the menu is still there a step later, the press was for something above it, such
      // as a notification.
      .on_mouse_down_out((_e, cx) => {
        this.back = false;
        cx.timer.after(0, () => { this.back = true; });
      })
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % choices.length;
        else if (e.key === "up") this.at = (this.at + choices.length - 1) % choices.length;
        else if (e.key === "enter") { if (choices[this.at]) choose(choices[this.at], cx); }
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        if (long && (e.key === "up" || e.key === "down")) this.scroll.scroll_to_item(list.indexOf(choices[this.at]));
        cx.notify();
      })
      .children(long ? [v_flex().id("menu-rows").h(520).overflow_y_scrollbar().track_scroll(this.scroll).children(items)] : items);
  }
}
