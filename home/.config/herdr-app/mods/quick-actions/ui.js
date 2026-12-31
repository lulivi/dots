// Small parts of the dialog: buttons, rows, tokens. The controls are drawn by controls.js.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings, props, shared, closeOverlay } from "herdr";
import * as C from "./controls.js";

export const icon = (name) => `mods/quick-actions/${name}.svg`;
export const mono = () => settings()?.font_family ?? "JetBrains Mono";

/** A translucent theme color. */
export const tint = (color, alpha = "26") => (/^#[0-9a-f]{6}$/i.test(color || "") ? color + alpha : color);

export const baseName = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(p ?? "");

// What a press on a control does besides. In the views that go back to another one it takes the keyboard to
// the dialog, where Escape goes back (render() in main.js sets it before it draws). "Esc" and the X need no
// press: they leave the view.
let press = null;
export const onPress = (run) => { press = run; };

/** A text button. kind: "primary", or none. place: "dialog" in the question before a run. */
export const button = (t, id, text, action, { place = "window", kind = null, iconName = null, tip = null, disabled = false, spin = false } = {}) =>
  C.button(t, id, text, action, { place, kind, icon: iconName && icon(iconName), tip, off: disabled, spin, press });

/**
 * The × at the right end of a header: it closes the dialog of this mod. Only in a dialog of the mod's own,
 * not in a panel dialog of the dock (its title row has its own ×).
 */
export function closeX(t) {
  const o = props()?.overlay;
  if (!o || shared("kanban.panelDialog")?.id === o) return null;
  return C.icon(t, "qa-close", C.chrome("x"), "Close", () => closeOverlay(o), { place: "close" });
}

/** A square icon button. o.place: "row" in a row of the list. o.on: what it switches is on. */
export const iconButton = (t, id, iconName, tip, action, o = {}) => C.icon(t, id, icon(iconName), tip, action, { ...o, press });

/** What is no button of the set: an icon to choose, a variable, a chip. The caller gives it its look. */
export const control = (t, id, action, o) => C.control(t, id, action, { ...o, press });

/** A switch and its state in a word, which can be clicked too. `name`: what it switches. */
export function toggle(t, id, name, on, flip) {
  return h_flex().items_center().flex_none()
    .child(C.toggle(t, id, name, on, flip, { press }))
    .child(h_flex().id(`${id}-state`).h(20).pl(8).items_center().cursor_pointer().on_click((_e, cx) => flip(cx))
      .text_size(12).text_color(t.foreground).child(on ? "On" : "Off"));
}

/** A row of options in one frame; the chosen one is lit. options: [{ value, label, tip? }]. */
export const segmented = (t, id, options, value, pick) =>
  C.segmented(t, id, options.map((o) => [o.value, o.label, { tip: o.tip }]), value, pick, { press }).flex_wrap();

/** A settings row: the label and its hint at the left, the control at the right. */
export function formRow(t, label, hint, control, { error = null, last = false } = {}) {
  return h_flex().w_full().gap(20).py(14).items_start()
    .when(!last, (el) => el.border_b(1).border_color(t.border))
    .child(v_flex().w(200).flex_none().gap(3).pt(5)
      .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(label))
      .when(Boolean(hint), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(hint))))
    .child(v_flex().flex_1().min_w(0).gap(6).items_start()
      .child(control)
      .when(Boolean(error), (el) => el.child(errorLine(t, error))));
}

/** An alert icon and a text that wraps (a long error is not cut). */
export function errorLine(t, text, color = t.ansi1) {
  return h_flex().w_full().gap(5).items_start().text_size(11.5).text_color(color)
    .child(svg(icon("alert")).size(12).flex_none().text_color(color))
    .child(div().flex_1().min_w(0).whitespace_normal().child(String(text)));
}

/** A small token that can be clicked (the variables). */
export function token(t, id, text, tip, click) {
  return control(t, id, click, { name: text, tip, hover: (st) => st.bg(tint(t.accent, "2a")) }).h(22).px(7).rounded(6)
    .bg(tint(t.accent, "16")).text_color(t.accent).font_family(mono()).text_size(11)
    .child(text);
}
