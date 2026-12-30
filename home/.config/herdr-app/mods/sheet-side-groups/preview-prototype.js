import { svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { openOverlay, closeOverlay, settings } from "herdr";

export const PREVIEW_HEIGHT = 440;
let preview = null;

function scheduleClose(cx) {
  const current = preview;
  if (!current || current.eye || current.inside || current.pending) return;
  current.pending = true;
  cx.timer.after(350, () => {
    current.pending = false;
    if (preview === current && !current.eye && !current.inside) {
      preview = null;
      closeOverlay(current.id);
    }
  });
}

export function previewHover(id, inside, cx) {
  if (preview?.id !== id) return;
  preview.inside = inside;
  scheduleClose(cx);
}

export function previewClosed(id) {
  if (preview?.id === id) preview = null;
}

function eyeHover(address, hovered, cx, at) {
  if (!hovered) {
    if (preview?.address === address) {
      preview.eye = false;
      scheduleClose(cx);
    }
    return;
  }
  if (preview?.address === address) {
    preview.eye = true;
    return;
  }
  if (preview) {
    const previous = preview.id;
    preview = null;
    closeOverlay(previous);
  }
  const id = openOverlay({
    kind: "window", at, width: 760, height: PREVIEW_HEIGHT,
    layout: {
      type: "column",
      children: [
        { type: "block", size: { px: 32 }, content: { mod: "sheet-side-groups", props: { part: "preview", terminal: address } } },
        { type: "block", content: { terminal: address } },
      ],
    },
  });
  preview = { id, address, eye: true, inside: false, pending: false };
}

// Prototype: one live preview while the pointer is over its eye or window.
export function previewButton(address, t, size = 20) {
  let at;
  return h_flex().id(`agent-preview-${address}`).size(size).flex_none().rounded(4)
    .items_center().justify_center().text_color(t.dim).cursor_pointer()
    .tooltip("Hover to preview terminal").accessibility_label("Preview terminal")
    .hover(s => s.bg(t.raised).text_color(t.foreground))
    .on_window_mouse_move((event, cx) => {
      const { x, y } = event.local_position;
      at = {
        x: event.bounds.x + event.bounds.width + 8 * (settings().zoom ?? 1),
        y: event.bounds.y,
      };
      eyeHover(address, x >= 0 && y >= 0 && x < event.bounds.width && y < event.bounds.height, cx, at);
    })
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      eyeHover(address, true, cx, at);
    })
    .child(svg("mods/sheet-side-groups/eye.svg").size(size < 20 ? 11 : 13));
}
