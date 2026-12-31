import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import * as C from "./controls.js";

const path = name => ["up", "down", "usage"].includes(name) ? `mods/powertools-settings/${name}.svg` : C.chrome(name);
export const icon = (name, size) => svg(path(name)).size(size).flex_none();

// Without an action it is disabled. With a `glyph` it is an icon button, and the label is its tooltip.
export function button(t, id, label, action, glyph, primary = false) {
  return glyph ? C.icon(t, id, path(glyph), label, action, { off: !action })
    : C.button(t, id, label, action, { place: "window", kind: primary ? "primary" : null, off: !action });
}

export const toggle = (t, id, label, on, action) => C.toggle(t, id, label, on, action, { tip: label });

// Herdr's own − and + around a value (stepper() in frame/settings/main.js), as controls that Tab
// reaches. `less` and `more`: [what a press does, its action]. Without an action the button looks
// disabled and keeps the keyboard, so the last step down does not send it to the start of the dialog.
export function stepper(t, id, label, value, less, more) {
  const [minus, plus] = ["−", "+"].map((sign, i) => {
    const [tip, action] = i ? more : less;
    const el = C.control(t, id + (i ? "-more" : "-less"), action, { tip, name: `${label}, ${value}. ${tip}`, still: !action,
      hover: s => s.bg(t.hover).text_color(t.foreground) }).size(28).rounded(6).text_size(15).text_color(t.muted).child(sign);
    return action ? el : el.opacity(0.4);
  });
  return h_flex().items_center().rounded(7).border_1().border_color(t.border).bg(t.raised).overflow_hidden()
    .child(minus).child(div().min_w(54).px(4).text_center().text_size(13).text_color(t.foreground).child(value)).child(plus);
}

// The pieces of Herdr 0.1.19's Settings (frame/settings/main.js): a row says what a
// setting is on the left with its control on the right, and wraps when narrow.
export function row(t, title, detail, control) {
  return h_flex().w_full().min_h(52).px(16).py(12).gap(12).items_center().flex_wrap()
    .child(v_flex().flex_grow(1).flex_basis(130).min_w(0).gap(3).child(div().text_size(13.5).text_color(t.foreground).child(title))
      .when(Boolean(detail), el => el.child(div().text_size(12).line_height("17px").text_color(t.muted).child(detail))))
    .child(div().flex_none().max_w_full().child(control));
}

// Rows in a rounded card, a line between each two.
export function card(t, rows) {
  return v_flex().w_full().rounded(11).border_1().border_color(t.border).bg(t.surface)
    .children(rows.map((r, i) => i ? r.border_t(1).border_color(t.border) : r));
}

export function heading(t, text) {
  return h_flex().items_center().gap(6).px(2).pb(8).text_size(13).font_semibold().text_color(t.foreground).child(text);
}

export function caption(t, text, color = t.muted) {
  return div().px(2).pt(8).text_size(12).line_height("17px").text_color(color).child(text);
}

export function input(t, state, multiline = false) {
  const field = C.field(t, state);
  return multiline ? field.h(55) : field;
}
