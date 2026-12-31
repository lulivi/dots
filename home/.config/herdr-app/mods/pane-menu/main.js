// Adapted from the pane branch of Herdr's menu mod (0.1.21, Apache-2.0).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, keys, window, terminals, spaces, panes, notify } from "herdr";
import { formatShortcut } from "./shortcut.js";
import { equalizePlan } from "./equalize.js";
import { readLayoutDocument } from "./document.js";

function activeTab(pane, all) {
  const clicked = all.find(p => p.pane === pane);
  const space = spaces().find(s => s.active && s.tabs.some(t => t.active && t.id === clicked?.tab));
  if (!space) return null;
  return { space, tab: clicked.tab, ids: all.filter(p => p.tab === clicked.tab).map(p => p.pane) };
}

function items(target) {
  const all = panes();
  const { pane, terminal } = target;
  const inTab = all.some(p => p.pane === pane);
  const tab = activeTab(pane, all);
  const live = terminals();
  const term = live.find(t => t.address === terminal);
  const parent = term?.parent && live.find(t => t.address === term.parent);
  const toProgram = term?.labels?.["herdr.right-click"] === "program";
  return [
    ...(inTab ? [
      ["Rename…", "square-pen", "pane.rename", { pane }],
      ["Split right", "panel-right", "pane.split", { direction: "right", pane }],
      ["Split down", "panel-bottom", "pane.split", { direction: "down", pane }],
      ["Zoom", "square", "pane.zoom", { pane }],
      ...(tab?.ids.length > 1 ? [["Equalize panes", null, "equalize", { pane }]] : []),
    ] : []),
    ...(term ? [toProgram
      ? ["Use Herdr right-click menu", "terminal", "terminal.right_click", { terminal, to: "menu" }]
      : ["Send right-clicks to pane", "terminal", "terminal.right_click", { terminal, to: "program" }]
    ] : []),
    ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal", "terminal.park", { terminal }]] : []),
    ...(inTab ? [["Close pane", "x", "pane.close", { pane }]] : []),
  ];
}

function shortcut(name, args) {
  const value = Object.values(args)[0];
  const binding = keys().find(b => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return formatShortcut(binding?.keys, window()?.platform === "macos");
}

export default class PaneMenu extends View {
  init(_props, cx) {
    this.menu = props();
    this.at = 0;
    this.busy = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(item, cx) {
    if (!item || this.busy) return;
    const [, , name, args] = item;
    if (name !== "equalize") {
      closeOverlay(this.menu.overlay);
      run(name, args);
      return;
    }

    const picked = activeTab(args.pane, panes());
    if (!picked || picked.ids.length < 2) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const document = await readLayoutDocument(picked.space.machine);
        await cx.sleep(0);
        const all = panes();
        const current = activeTab(args.pane, all);
        if (current?.tab !== picked.tab || current.ids.length !== picked.ids.length ||
            current.ids.some((id, i) => id !== picked.ids[i])) throw new Error("Tab changed");
        const plan = equalizePlan(document, current.space, current.tab, current.ids);
        for (const resize of plan) run("layout.resize", resize);
        if (all.some(p => p.pane === args.pane && p.zoomed)) run("pane.zoom", args);
      } catch {
        notify({ title: "Couldn't equalize panes", body: "The tab's layout was unavailable or changed. Try again.", level: "error" });
      }
      closeOverlay(this.menu.overlay);
    });
  }

  render() {
    const t = theme();
    const list = items(this.menu?.target ?? {});
    return v_flex()
      .id("pane-menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(this.menu?.overlay);
        else if (!list.length || this.busy) return;
        else if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(list[this.at], cx);
        else return;
        cx.notify();
      })
      .children(list.map((item, i) => {
        const [label, icon, name, args] = item;
        const path = icon ? `mods/workspace-chrome/${icon}.svg` : "mods/pane-menu/equalize.svg";
        return v_flex()
          .when(i > 0 && name === "pane.close", el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
          .child(h_flex()
            .id(`pane-menu-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .text_color(t.foreground)
            .when(i === this.at, el => el.bg(t.selected))
            .hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(item, cx))
            .child(svg(path).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child(this.busy && name === "equalize" ? "Equalizing panes…" : label))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(name, args))));
      }));
  }
}
