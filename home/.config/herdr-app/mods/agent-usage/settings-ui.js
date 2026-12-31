// The same controls for all tabs of Agent Usage: controls.js in the sizes of a large window, and
// rows, headings and captions with the values of Power Tools Settings' ui.js.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import * as C from "./controls.js";
import { agentIcon } from "./usage-icon.js";

// With a `glyph` it is an icon button, and the label is its tooltip.
export function button(t, id, label, action, glyph = null, primary = false) {
  return glyph ? C.icon(t, id, C.chrome(glyph), label, action)
    : C.button(t, id, label, action, { place: "window", kind: primary ? "primary" : null });
}

export const toggle = (t, id, label, on, action) => C.toggle(t, id, label, on, action, { tip: label });

export const segmented = (t, id, items, selected, choose) => C.segmented(t, id, items, selected, choose);

export const input = (t, state) => C.field(t, state);

export function section(t, title, description, action = null) {
  const name = div().px(2).text_size(13).font_semibold().child(title);
  return v_flex().w_full().flex_none().gap(4)
    .child(action ? h_flex().items_center().flex_wrap().gap(8).child(name.flex_grow(1)).child(action) : name)
    .child(caption(t, description).px(2).pb(6));
}

export function caption(t, text, color = t.muted) {
  return div().text_size(12).line_height("17px").text_color(color).child(text);
}

// Each setting is a box with the border and radius of Power Tools Settings' cards: on a
// light theme the surface has the dialog's color. `failed`: the lines of the description that say
// what failed, in the color of an error.
export function row(t, name, detail, controls, agent, failed = []) {
  const title = h_flex().flex_grow(1).flex_basis(160).min_w(0).gap(10).items_center();
  if (agent) title.child(agentIcon(agent, 17));
  title.child(v_flex().flex_1().min_w(0).gap(3)
    .child(div().text_size(13.5).child(name))
    .when(Boolean(detail), el => el.child(caption(t, !failed.length ? detail
      : v_flex().children(detail.split("\n").map(line => div().when(failed.includes(line), el => el.text_color(t.ansi1)).child(line)))))));
  return h_flex().w_full().min_h(52).flex_none().items_center().flex_wrap().gap(12).px(16).py(12).rounded(11).border_1().border_color(t.border).bg(t.surface)
    .child(title).child(div().flex_none().max_w_full().child(controls));
}

// Give paths the width of the card. They must stay readable without a hover
// and never be truncated to make room for a copy button.
export function pathRow(t, name, path, actions) {
  // Allow the whole filename to move to the next line, including its dashes.
  const split = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  const part = text => caption(t, text, t.foreground).flex_none().max_w_full().font_family("Geist Mono");
  return v_flex().w_full().flex_none().px(16).py(12).gap(5).rounded(11).border_1().border_color(t.border).bg(t.surface)
    .child(h_flex().items_center().flex_wrap().gap(8)
      .child(div().flex_grow(1).text_size(13.5).child(name))
      .child(actions))
    .child(h_flex().w_full().flex_wrap().child(part(path.slice(0, split))).child(part(path.slice(split))));
}
