import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, settings, terminals, theme } from "herdr";
import { PreviewState } from "./preview-state.js";

const HEIGHT = 440;
const preview = new PreviewState(
  (address, at) => openOverlay({
    kind: "window", at, width: 760, height: HEIGHT,
    layout: {
      type: "column",
      children: [
        { type: "block", size: { px: 32 }, content: { mod: "lulivi-spaces", props: { previewTerminal: address } } },
        { type: "block", content: { terminal: address } },
      ],
    },
  }),
  closeOverlay,
);

export function previewButton(address, t) {
  let at;
  return h_flex().id(`agent-preview-${address}`).size(20).flex_none().rounded(4)
    .items_center().justify_center().text_color(t.dim).cursor_pointer()
    .tooltip("Hover to preview terminal").accessibility_label("Preview terminal")
    .hover(s => s.bg(t.raised).text_color(t.foreground))
    .on_window_mouse_move((event, cx) => {
      const { x, y } = event.local_position;
      at = { x: event.bounds.x + event.bounds.width + 8 * (settings().zoom ?? 1), y: event.bounds.y };
      preview.eyeHover(address, x >= 0 && y >= 0 && x < event.bounds.width && y < event.bounds.height, at, cx);
    })
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      preview.eyeHover(address, true, at, cx);
    })
    .child(svg("mods/lulivi-spaces/eye.svg").size(13));
}

export class PreviewHeader {
  init() {
    this.overlay = props()?.overlay;
  }

  close() {
    preview.closed(this.overlay);
  }

  render() {
    const t = theme();
    const address = props()?.previewTerminal;
    const terminal = terminals().find(item => item.address === address);
    return h_flex().id("agent-preview-header").size_full().px(12).gap(8).items_center()
      .bg(t.surface).border_b(1).border_color(t.border).text_size(12).text_color(t.foreground)
      .child(div().flex_1().truncate().child(terminal?.name || terminal?.program?.name || address))
      .child(div().id("preview-close").px(8).py(2).rounded(5).cursor_pointer()
        .tooltip("Close preview").hover(style => style.bg(t.hover))
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
        .on_click((_event, cx) => {
          cx.stop_propagation();
          closeOverlay(this.overlay);
          preview.closed(this.overlay);
        }).child("x"))
      .on_window_mouse_move((event, cx) => {
        const { x, y } = event.local_position;
        const zoom = settings().zoom ?? 1;
        const inside = x >= -8 * zoom && x <= event.bounds.width + 8 * zoom
          && y >= -8 * zoom && y <= HEIGHT * zoom + 8 * zoom;
        preview.windowHover(this.overlay, inside, cx);
      });
  }
}
