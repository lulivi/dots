// An agent's row and its helpers' rows, as the agents list draws them (Herdr 0.1.19's sheet-side):
// the program icon, the name, the machine, the task chip, the helpers' fold, how long since it
// changed, and the status mark, which marks an idle agent unread (unread.js). A hovered row shows
// the pin (agent-pins.js) and, for an unpinned idle agent with a pane, Close.
//
// The same file is in mark-agents-unread and spaces-sidebar (`docs/check-shared.py`): the agents
// list draws its rows with it, and the sidebar the rows it puts under each space while the layout's
// Agents option is "spaces". Change both copies together.
//
// Helper folds are kept in shared `agents.helpersFolded` ({ address: folded }), so both draw the same.

import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, shared, setShared, layoutOptions } from "herdr";
import { toggle as toggleUnread } from "./unread.js";
import * as C from "./controls.js";
import * as pins from "./agent-pins.js";
import * as alias from "./alias.js";
import { previewButton } from "./preview.js";

export const HELPERS = "agents.helpersFolded";
export const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
export const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]️?(?=\s)|(?!(?:\p{Emoji}️|[#*]⃣))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

export function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

export function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}

// A row reads "space · detail": the detail is a tab someone named or the agent's own title, never an
// automatic tab number unless two rows of a space would otherwise read the same.
// `list`: the agents drawn; `ps`, `sp`: panes() and spaces(), read once by the caller.
// Returns (a) => { label, more }.
export function labelsOf(list, ps, sp) {
  const tabCounts = new Map();
  for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
  const leads = leadPanes(ps);
  const tabs = new Map(sp.flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
  const labels = new Map(list.map((a) => {
    const tab = tabs.get(a.tab);
    const many = tabCounts.get(a.tab) > 1;
    return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
  }));
  const detail = new Map(list.map((a) => [a.address, /^\d+$/.test(labels.get(a.address)) ? null : labels.get(a.address)]));
  const seen = {};
  for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
  for (const a of list) {
    if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, labels.get(a.address));
  }
  return (a) => ({ label: labels.get(a.address), more: detail.get(a.address) });
}

// The name a row under its space says: its detail, else the program for an automatic tab number.
export const nameUnder = ({ label, more }, a) => more ?? (/^\d+$/.test(label) ? a.program?.name || label : label);

// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
export const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};

// Live sub-agents of `addr`, depth first, each with the tree lines in front of it. `all`: terminals().
export function tree(all, addr, lead = []) {
  const kids = all.filter((k) => k.parent === addr && k.state === "live");
  return kids.flatMap((k, i) => {
    const last = i === kids.length - 1;
    return [
      { t: k, lines: [...lead, last ? "└" : "├"] },
      ...tree(all, k.address, [...lead, last ? "" : "│"]),
    ];
  });
}

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
export function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Sheet-side's mark. compact: a ! for blocked where a header already says "Needs you".
// Every other state sits in a 14 px slot: a spinner, an idle ring, a done dot.
export function status(t, a, compact = false) {
  if (a.status === "blocked") return h_flex().h(18).px(compact ? 4 : 6).flex_none().items_center().justify_center().rounded(5)
    .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().child(compact ? "!" : "Needs you");
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (a.status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  const dot = div().size(7).rounded_full();
  if (a.status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return a.status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// Agent address -> helpers folded (true) or shown (false), as the person last chose (as sheet-side).
// Read fresh each time: another copy, or the other mod, may have changed it.
export function helperChoices() {
  const value = shared(HELPERS);
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
export const saveHelperChoices = (choices) => setShared(HELPERS, choices);

// Whether an agent's helpers are folded: as the person chose, else as the layout's Helpers option
// says. A helper that needs you always shows (`forced`).
export function helpersOf(a, subs, listed, choices = helperChoices()) {
  const forced = subs.some((s) => kidStatus(s.t, listed) === "blocked");
  return { forced, folded: subs.length > 0 && (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced };
}

const toggleHelpers = (a, folded) => (_e, cx) => {
  cx.stop_propagation();
  saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
  cx.notify();
};

// The fold chevron; folded, the count too, colored by the most urgent one. Forced open by a
// blocked helper, it is only a sign.
function fold(t, a, subs, { folded, forced }, listed) {
  const sts = subs.map((s) => kidStatus(s.t, listed));
  const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
  return h_flex()
    .id(`fold-${a.address}`)
    .gap(2)
    .flex_none()
    .items_center()
    .text_size(11.5)
    .text_color(folded ? (t[top] ?? t.dim) : t.dim)
    .when(!forced, (el) => el
      .h(18)
      .px(3)
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(folded ? "Show helpers" : "Hide helpers")
      .on_click(toggleHelpers(a, folded)))
    .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none())
    .when(folded, (el) => el.child(String(subs.length)));
}

const NO_HELPERS = { folded: false, forced: false };

function helperName(k, hidden) {
  const name = k.name || k.template;
  return name ? (hidden ? alias.label(name, k.program?.name) : name) : k.program?.name || (hidden ? "Helper" : k.address);
}

// An agent's row. `a`: the agent as drawn (pins.drawn(), an unread one's status "done" with
// `unread`). `o`:
//   name, more?, full?   what it says; `full` adds "· more" after the name (a row with no space above)
//   machine?, tip?       the machine it is on and the tooltip, as drawn (made up while names are hidden)
//   when?, now           when it last changed (ms; 0: unknown)
//   hovered, setHovered  whether the pointer is on it, and how the caller keeps that
//   onMenu               opens its right-click menu
//   subs?, helpers?, listed   its helpers (tree()), their fold (helpersOf()), address -> status
//   chip?                the task count (the agents list's tasks.js)
//   unified?             emphasize waiting and finished agents in the spaces tree
//   compactMark?         the mark's "!" in place of "Needs you"
//   pl?, h?              its left padding and height: 8 and 30 in the list
export function agentRow(t, a, o) {
  const { name, more = null, full = false, machine = null, tip = "", when = 0, now = Date.now(), hovered = false,
    setHovered = () => {}, onMenu = () => {}, subs = [], helpers = NO_HELPERS, listed = new Map(), chip = null,
    compactMark = false, unified = false, pl = 8, h = 30 } = o;
  const pic = icon(a.program, 15, t.foreground);
  const idle = a.status === "idle" && !a.focused;
  const isPinned = a.pinned;
  // A box of 20 px in the room of 17 that core's pin takes, so nothing beside it moves.
  const tool = (id, path, tip, act) => C.control(t, `${id}-${a.address}`, () => {
    act();
    // The row moves away from under the pointer, and no hover-out comes.
    setHovered(null);
  }, { tip, hover: (s) => s.bg(t.hover).text_color(t.foreground) })
    .size(20).mx(-1.5).rounded(4).text_color(t.dim).child(svg(path).size(13));
  const pin = () => tool("pin", `mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`, isPinned ? "Unpin" : "Pin to the top", () => pins.toggle(a));
  // Closing the pane ends the terminal. Offer it only for unpinned agents shown as idle.
  const closable = !isPinned && a.status === "idle" && Boolean(a.pane);
  const close = () => tool("close", "mods/pane/close.svg", "Close", () => run("pane.close", { pane: a.pane }));
  // The ring of an idle agent marks it unread; the dot of a marked one, read again.
  // A wider target than the dot, in the same room: the mark's 14 px slot.
  const dot = status(t, a, compactMark);
  const mark = a.unread || a.status === "idle"
    ? h_flex()
      .id(`mark-${a.address}`)
      .size(20)
      .mx(-3)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(10)
      .cursor_pointer()
      .hover((s) => s.bg(t.done + "40"))
      .tooltip(a.unread ? "Mark as read" : "Mark as unread")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        toggleUnread(a.address);
      })
      .child(dot)
    : dot;
  return h_flex()
    .id(`ag-${a.address}`)
    .h(h)
    .pl(pl)
    .pr(8)
    .gap(7)
    .rounded(7)
    .flex_none()
    .items_center()
    .when(a.focused, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover))
    .cursor_pointer()
    // Herdr draws an empty box for an empty tooltip.
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .on_hover((on, cx) => {
      if (on) setHovered(a.address);
      else if (hovered) setHovered(null);
      cx.notify();
    })
    .on_click(() => run("pane.focus", { pane: a.pane }))
    .on_mouse_down("right", () => onMenu(a))
    // The icon folds the helpers too, unless one needs you.
    .when(Boolean(pic), (el) => el.child(div().id(`agent-fold-${a.address}`).flex_none()
      .when(subs.length > 0 && !helpers.forced, (el) => el.on_click(toggleHelpers(a, helpers.folded))).child(pic)))
    .child(h_flex().flex_1().min_w(0).items_center().gap(5)
      .child(div().min_w(0).max_w(full && more ? 112 : 200).truncate().text_color(idle ? t.muted : t.foreground)
        .when(unified && a.status === "done", (el) => el.font_semibold()).child(name))
      .when(full && Boolean(more), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${more}`))))
    .when(Boolean(machine), (el) => el.child(div().text_size(10).text_color(t.dim).child(machine)))
    .when(Boolean(chip), (el) => el.child(chip))
    .when(subs.length > 0, (el) => el.child(fold(t, a, subs, helpers, listed)))
    .when(hovered, (el) => el.child(pin()))
    .when(hovered && closable, (el) => el.child(close()))
    .when(!hovered && Boolean(when), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(duration(now - when))))
    .child(previewButton(a.address, t))
    .child(mark);
}

// A helper's row, under its agent. `s`: one of tree()'s. `o`: { listed, shown (the address an agent
// block shows), hidden (names), chip?, compact? (the mark's "!"), pl? (28 in the list) }.
// A click focuses a kept helper and peeks at any other.
export function subRow(t, s, o) {
  const { listed, shown = null, hidden = false, chip = null, compact = false, unified = false, pl = 28 } = o;
  const k = s.t;
  const st = kidStatus(k, listed);
  const pic = icon(k.program, 14, t.foreground);
  const on = k.address === shown;
  return h_flex()
    .id(`sub-${k.address}`)
    .pl(pl)
    .pr(8)
    .rounded(7)
    .h(26)
    .flex_none()
    .items_center()
    .when(on, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover))
    .cursor_pointer()
    .on_click(() => (listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : run("terminal.peek", { terminal: k.address })))
    .children(s.lines.map((l) => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
      .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
      .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6))))
    .when(Boolean(pic), (el) => el.child(div().mr(8).child(pic)))
    .child(div().flex_1().truncate().text_color(on || (unified && (st === "blocked" || st === "done")) ? t.foreground : t.muted)
      .when(unified && st === "done", (el) => el.font_semibold()).child(helperName(k, hidden)))
    .when(Boolean(chip), (el) => el.child(chip))
    .child(previewButton(k.address, t))
    .child(status(t, { status: st }, compact));
}
