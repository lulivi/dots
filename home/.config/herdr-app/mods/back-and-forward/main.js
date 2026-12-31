// Back and forward buttons, like Slack's: every space and tab you look at goes into a history,
// and the arrows step through it. A step is a tab; clicking around panes inside a tab, or
// opening another side panel, only updates what that step comes back to (history.js).
// The history is kept in localStorage, so it survives restarts, layout switches and reloads.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, focused, keys, layout, nextCommand, openOverlay, panes, props, run, shared, spaces, theme, window } from "herdr";
import * as alias from "./alias.js";
import * as C from "./controls.js";
import * as H from "./history.js";
import { formatShortcut } from "./shortcut.js";

const ROW_HEIGHT = 31;
const STORE = "history";
// The tab bar puts back each space's own panel on the render after a space switch; the
// step's panel has to land after that, or the tab bar's restore replaces it.
const PANEL_AFTER_MS = 300;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The side panel shown now: its child's id, null when closed, undefined in a layout without one.
function panelNow() {
  const root = layout(), panel = find(root, "panel"), body = find(panel, "panel-body");
  if (!panel || !body) return undefined;
  return panel.hidden ? null : body.active ?? null;
}

// Tab does nothing in the popup. Herdr's own Tab goes through the stops of the whole window, so the
// keyboard would leave while the popup stays open, and a binding runs before on_key_down.
let boundKeys = null;
function bindMenuKeys(cx) {
  const version = JSON.stringify(keys());
  if (version === boundKeys) return;
  cx.bind_keys(["tab", "shift-tab"].map((keystroke) => ({ keystroke, action: "back-and-forward.stay", context: "RecentSpaces" })));
  boundKeys = version;
}

export default class BackForward extends View {
  init(_p, cx) {
    const p = props();
    if (p?.overlay && Array.isArray(p.recent)) {
      this.menu = p;
      this.at = null; // the space of the row the keyboard is on, once a key has moved it
      this.scroll = ScrollHandle.new();
      this.handle = cx.focus_handle();
      this.handle.focus();
      if (!checking()) bindMenuKeys(cx);
      return;
    }
    this.history = checking() ? H.create() : H.load(localStorage.getItem(STORE));
    if (!checking()) cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "back" || command === "forward") this.go(command === "back" ? -1 : 1, cx);
        cx.notify();
      }
    });
  }

  keep() {
    if (!checking()) localStorage.setItem(STORE, H.save(this.history));
  }

  go(direction, cx) {
    // A copy of the destination: renders between these commands may already change the step.
    const target = H.start(this.history, direction, spaces(), Date.now());
    if (!target) return;
    const { space, tab, pane, panel } = target;
    if (focused()?.space !== space) run("space.select", { id: space });
    run("tab.select", { id: tab });
    if (pane && panes().some((p) => p.tab === tab && p.pane === pane)) run("pane.focus", { pane });
    if (panel !== undefined) cx.timer.after(PANEL_AFTER_MS, () => this.showPanel(tab, panel));
  }

  // Puts back the panel a step was left with, unless you have moved on or it is no longer there.
  showPanel(tab, want) {
    if (focused()?.tab !== tab) return;
    const now = panelNow();
    if (now === undefined || now === want) return;
    if (want === null) run("layout.hide", { id: "panel" });
    else if (find(find(layout(), "panel-body"), want)) {
      run("layout.select", { stack: "panel-body", child: want });
      run("layout.show", { id: "panel" });
    }
  }

  mouseHistory(e, cx) {
    const m = e.modifiers;
    if (!m.alt || m.shift || m.control || m.platform || m.function) return;
    if (e.button !== "back" && e.button !== "forward") return;
    cx.stop_propagation();
    this.go(e.button === "back" ? -1 : 1, cx);
  }

  recentMenu(t, available) {
    const byId = new Map(available.map((space) => [space.id, space]));
    const recent = this.menu.recent.map((id) => byId.get(id)).filter(Boolean);
    const hidden = shared("names.hidden");
    // The keyboard starts on the first space that is not the one shown, and is there again when the space of its row closes.
    const start = Math.max(0, recent.findIndex((space) => !space.active));
    const at = recent.findIndex((space) => space.id === this.at);
    const place = at < 0 ? start : at;
    const current = recent[place];
    // By a key, or because a space closed: the row the keyboard is on stays in sight.
    if (place !== this.place) {
      this.place = place;
      this.scroll.scroll_to_item(place);
    }
    const pick = (space) => {
      closeOverlay(this.menu.overlay);
      if (spaces().some((s) => s.id === space.id && !s.active)) run("space.select", { id: space.id });
    };
    const move = (by, cx) => {
      this.at = recent[(place + by + recent.length) % recent.length].id;
      cx.notify();
    };
    const row = (space) => {
      const name = hidden ? alias.project(space.name) : space.name;
      const machine = hidden ? alias.machine(space.machine) : space.machine;
      return h_flex().id(`recent-${space.id}`).h(ROW_HEIGHT).flex_none().items_center().gap(9).px(8).rounded(7)
        .when(space === current, (el) => el.bg(t.selected)).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(machine ? `${name} · ${machine}` : name)
        .on_click(() => pick(space))
        .child(div().flex_1().min_w(0).truncate().child(name))
        .when(Boolean(machine), (el) => el.child(div().max_w(100).truncate().text_size(11).text_color(t.muted).child(machine)))
        // The rows without the check keep its room: the names of the machines line up.
        .child(div().size(12).flex_none().when(space.active, (el) =>
          el.child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.accent))));
    };
    return v_flex().id("recent-menu").track_focus(this.handle).key_context("RecentSpaces").on_action("back-and-forward.stay", () => {}).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.keystroke === "escape") closeOverlay(this.menu.overlay);
        else if (!current) return;
        else if (e.keystroke === "down") move(1, cx);
        else if (e.keystroke === "up") move(-1, cx);
        else if (e.keystroke === "enter" && !e.is_held) this.enter = current.id;
      })
      // Enter acts when it is let go: a held one would go on in the terminal of that space.
      .on_key_up((e) => {
        if (e.key !== "enter") return;
        const id = this.enter;
        this.enter = null;
        if (current && id === current.id) pick(current);
      })
      .child(div().px(8).pt(3).pb(4).flex_none().text_size(11).text_color(t.dim).child("Recent spaces"))
      .child(recent.length
        ? v_flex().id("recent-list").min_h(0).h(ROW_HEIGHT * Math.min(10, recent.length)).overflow_y_scrollbar().track_scroll(this.scroll).children(recent.map(row))
        : C.message(t, "No recent spaces"));
  }

  // `id` is also the name of its command: the tooltip says the key bound to that.
  button(t, id, icon, direction, label, available, bindings) {
    const enabled = H.nextIndex(this.history, direction, available) !== null;
    const name = `${label} · Right-click for recent spaces`;
    const bound = bindings.find((b) => b.section === "global" && b.action === `back-and-forward.${id}`)?.keys;
    const tip = bound ? `${name} (${formatShortcut(bound, window()?.platform === "macos")})` : name;
    // Disabled, it still opens the menu on a right-click.
    return C.icon(t, id, C.chrome(icon), tip, (cx) => this.go(direction, cx), { place: "status", off: !enabled, name })
      .on_mouse_down("right", (e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "back-and-forward", kind: "popup", at: e.position, width: 260, props: { recent: this.history.recent } });
      });
  }

  render() {
    const t = theme(), available = spaces();
    if (this.menu) return this.recentMenu(t, available);
    // Render runs on every focus and layout change, so this is where the history follows along.
    if (H.follow(this.history, focused(), panelNow(), Date.now())) this.keep();
    // Outside the status block, capture the press before the editor or diff gets it.
    // Inside, the same gesture goes through the block's own button handlers.
    const press = (e, cx) => this.mouseHistory(e, cx);
    const bindings = keys();
    return h_flex().size_full().bg(t.chrome).px(6).gap(2).items_center()
      .on_mouse_down_out(press)
      .on_mouse_down("back", press)
      .on_mouse_down("forward", press)
      .child(this.button(t, "back", "chevron-left", -1, "Back", available, bindings))
      .child(this.button(t, "forward", "chevron-right", 1, "Forward", available, bindings));
  }
}
