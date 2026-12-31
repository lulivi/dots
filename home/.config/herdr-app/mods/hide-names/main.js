// Modified from Herdr's `workspace-status` mod (version 0.1.19, Apache-2.0): see NOTICE at the
// repository root. Changes, each marked "names:": made-up names for the machine and the branch
// while shared `names.hidden` is on (alias.js), the command `hide-names.toggle` that turns it on
// and off, turning it off when the app has started again since it was turned on, and no top
// border: the row sits under the Power Tools layout's rounded sheet, on the window's `chrome`.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, notify, layoutOptions, spaces, agents, theme, run, window, keys, shared, setShared, nextCommand, exec, checking } from "herdr";
import { importFeatures, followBlocks } from "./feature-blocks.js";
import * as alias from "./alias.js";

// names: the Herdr app's own process (its id and when it started), read through the parent of a
// program it runs. Its executable is called Herdr on macOS.
const BOOT = 'ps -o comm= -p "$PPID"; echo "$PPID $(ps -o lstart= -p "$PPID")"';

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export default class WorkspaceStatus extends View {
  // names: the toggle, and the start check.
  init(_props, cx) {
    if (checking()) return;
    // names: only the Power Tools layout delegates its optional blocks to this row.
    this.manageFeatures = props()?.manageFeatures === true;
    if (this.manageFeatures && shared("powertools.features") == null) cx.spawn(async cx => {
      try { await importFeatures(); }
      catch { notify({ title: "Couldn't import Power Tools preferences", body: "Check settings.json and reopen the layout.", level: "warning" }); }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle") setShared("names.hidden", shared("names.hidden") !== true);
        cx.notify();
      }
    });
    // Names hidden in an earlier run of the app are shown again: the mode is for a screenshot.
    cx.spawn(async () => {
      try {
        const r = await exec("sh", ["-c", BOOT], { timeout: 5000 });
        const [comm, id] = r.stdout.trim().split("\n").map((l) => l.trim());
        if (r.code !== 0 || !/(^|\/)Herdr$/i.test(comm ?? "") || !id) return;
        const boot = id.replace(/\s+/g, " ");
        if (shared("names.boot") === boot) return;
        if (shared("names.hidden") === true) setShared("names.hidden", false);
        setShared("names.boot", boot);
      } catch { /* no ps: the flag stays as it is */ }
    });
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  // names: this part of the status row stays visible when Mini Music is hidden.
  // Remember each switch-off even if it happens entirely within a Spotify command.
  noteSpotifySwitch() {
    const on = (shared("powertools.features") ?? layoutOptions()).spotify_mini !== false;
    const turnedOff = this.spotifyOn === true && on === false;
    this.spotifyOn = on;
    if (turnedOff) {
      const key = "spotify-mini.generation";
      setShared(key, (Number(shared(key)) || 0) + 1);
    }
  }

  render(cx) {
    this.noteSpotifySwitch();
    if (this.manageFeatures) followBlocks(this, cx);
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    // names: a label gives way with an ellipsis, so the row never runs under the blocks to its right (zoom 2 and more).
    const label = (icon, text) => h_flex().min_w(0).gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13).flex_none())
      .child(div().min_w(0).truncate().child(text));
    // names: made up while hidden.
    const hidden = shared("names.hidden") === true;
    const machine = space?.machine ? (hidden ? alias.machine(space.machine) : space.machine) : "This computer";
    const branch = hidden ? alias.branch(space?.branch) : space?.branch;
    // names: no top border, which would cut straight under the sheet's rounded corners.
    return h_flex().size_full().min_w(0).overflow_hidden().px(14).gap(16).items_center().bg(t.chrome).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", machine))
      .when(Boolean(space?.branch), el => el.child(label("branch", branch)))
      .child(h_flex().min_w(0).gap(6).items_center().child(div().size(6).rounded(3).flex_none().bg(t.dim)).child(div().flex_none().child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`))
        .when(needs > 0, el => el.child(div().min_w(0).truncate().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .child(div().id("palette").flex_none().text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
