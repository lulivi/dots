// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// An idle agent can be marked unread (unread.js): it is drawn as done until it's opened again.
// While shared `names.hidden` is on, every name drawn is a made-up one (alias.js); the order and
// every comparison still use the real ones.
// Drawn as Herdr 0.1.19's sheet-side agents list: its heading ("Agents 12", "2 need you" when
// grouped), rows (agent-row.js, shared with spaces-sidebar), marks, the persisted Idle section,
// helper folds (shared `agents.helpersFolded`, defaulting to the layout's Helpers option), and its
// instant pin (agent-pins.js).
// While the layout's Agents option is "spaces", spaces-sidebar draws the agents under their spaces
// and this copy sits in a 0 px block: it draws nothing and leaves the order to the sidebar, but
// still takes the toggle key, settles the unread marks, and writes the pins anyone asked for.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, machines, run, notify, hc, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, layoutOptions, nextCommand, checking, keys } from "herdr";
import AgentMenu, { openAgentMenu } from "./agent-menu.js";
import { byAttention, nextAttention, agentAction } from "./attention.js";
import { KEY as UNREAD, marks, toggle } from "./unread.js";
import { settleUnread } from "./unread-state.mjs";
import { RANK, kidStatus, tree, icon, status, labelsOf, nameUnder, helperChoices, saveHelperChoices, helpersOf, agentRow, subRow } from "./agent-row.js";
import * as C from "./controls.js";
import * as pins from "./agent-pins.js";
import * as alias from "./alias.js";
import { TaskReader, TaskView } from "./tasks.js";

const MOD = "mark-agents-unread";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// The rail's » : back to the width the sidebar had, where Herdr 0.1.19's sidebar keeps it (per
// layout, `["sidebar.width", <layout>]`, else the layout it was cloned from, else the old key).
const expanded = (width) => typeof width === "number" && width >= 160;
const widthKey = (name = shared("layout")) => JSON.stringify(["sidebar.width", name]);
function expandSidebar() {
  const root = layout();
  const sidebar = find(root, "sidebar");
  if (!sidebar) return;
  const source = root?.cloned_from?.name;
  const width = [sidebar.size?.px, shared(widthKey()), source ? shared(widthKey(source)) : null, shared("sidebar.width")].find(expanded) ?? 268;
  run("layout.resize", { id: "sidebar", px: width });
}

// The layout's Agents option: "spaces" when spaces-sidebar draws the agents under their spaces.
const underSpaces = () => layoutOptions().agents === "spaces";

const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
// Tab and Shift+Tab do nothing in the sort menu. Herdr's own would take the keyboard to a field elsewhere
// in the window and leave the menu open. Herdr drops these when keys.json is saved: each opening looks
// whether keys() says something else. A save that changes nothing there drops them until the mod is loaded again.
let boundKeys = null;
function bindSortKeys(cx) {
  const version = JSON.stringify(keys());
  if (version === boundKeys) return;
  cx.bind_keys(["tab", "shift-tab"].map((keystroke) => ({ keystroke, action: `${MOD}.stay`, context: "SortAgents" })));
  boundKeys = version;
}
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) {
      this.at = SORTS.indexOf(sortOf());
      this.handle = cx.focus_handle();
      this.handle.focus();
      bindSortKeys(cx);
      return;
    }
    // Opened by itself as a popup: a row's menu.
    if (props()?.agentMenu) {
      this.other = new AgentMenu();
      this.other.init(cx);
      return;
    }
    // Helper folds were this mod's localStorage `helpers.folded` until spaces-sidebar drew them too:
    // carried into shared state once, the folds there winning.
    const local = localStorage.getItem("helpers.folded");
    if (local !== null && !checking()) {
      try {
        const old = JSON.parse(local);
        if (old && typeof old === "object" && !Array.isArray(old)) saveHelperChoices({ ...old, ...helperChoices() });
      } catch {}
      localStorage.removeItem("helpers.folded");
    }
    this.folded = new Set(); // groups folded this session (the Idle section is `idleOpen`)
    // The Idle section starts folded and remembers whether it is open (as sheet-side).
    this.idleOpen = localStorage.getItem("idle.open") === "true";
    this.attentionCycle = {};
    this.unreadState = { focus: null, loaded: new Set(), idle: new Map(), missing: new Map() };
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    this.writingPins = new Set(); // addresses whose pin this copy is writing now: one write per row
    // Each agent's task list (tasks.js): read from its session log, drawn under its row.
    this.tasks = new TaskReader();
    this.taskView = new TaskView();
    // Background work: not in a check, which would leave the loop and the timer stranded.
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        this.command(await nextCommand());
        cx.notify();
      }
    });
    // The ages move on: redrawn only while the window shows and there are agents (as sheet-side).
    cx.timer.every(30000, (cx) => { if (window()?.visible && agents().length) cx.notify(); });
    // No task reads while the sidebar draws the agents: nothing here would show them.
    this.tasks.start(cx, () => !underSpaces());
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  // Stamped with the agent's own `since` when Herdr knows it (it is also left alone by a look at a
  // done agent), so an agent first seen after a restart shows how long it has really been so.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: typeof a.since === "number" ? Math.min(a.since, now) : now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
    // A helper fold outlives its agent only as long as the agent's age record does (as sheet-side).
    const choices = helperChoices();
    const stale = Object.keys(choices).filter((k) => !listed.has(k) && !(k in this.changed));
    if (stale.length) { for (const k of stale) delete choices[k]; saveHelperChoices(choices); }
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  // The pin requests (agent-pins.js), from render(): writes those not written yet, one write per row at a
  // time, drops those that have served, and redraws when an instant look runs out. Each task first
  // waits `cx.sleep()`, out of the draw (see AGENTS.md).
  pinWork(all, raw, now, cx) {
    const asked = Object.entries(all);
    if (!asked.length) return;
    for (const [address, entry] of asked) {
      if (!entry || entry.accepted || this.writingPins.has(address)) continue;
      this.writingPins.add(address);
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        try {
          // A newer click while a write runs: that one is written next, so a slow pin can't
          // overwrite a later unpin.
          for (let next = pins.pending()[address]; next && !next.accepted; next = pins.pending()[address]) {
            let ok = false;
            try {
              const r = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
              ok = r.code === 0;
            } catch {}
            const latest = pins.pending();
            if (latest[address]?.id !== next.id) continue;
            const rest = { ...latest };
            if (ok) rest[address] = { ...next, accepted: true };
            else delete rest[address];
            setShared(pins.KEY, rest);
            break;
          }
        } finally {
          this.writingPins.delete(address);
        }
        cx.notify();
      });
    }
    const done = pins.served(all, new Map(raw.map((a) => [a.address, a.pinned])), now);
    if (done.length && !this.cleaningPins) {
      this.cleaningPins = true;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        this.cleaningPins = false;
        const latest = pins.pending();
        const gone = new Set(pins.served(latest, new Map(agents().map((a) => [a.address, a.pinned]))));
        if (gone.size) setShared(pins.KEY, Object.fromEntries(Object.entries(latest).filter(([k]) => !gone.has(k))));
      });
    }
    const wake = pins.nextExpiry(all, now);
    if (wake !== null && wake !== this.pinWake) {
      this.pinWake = wake;
      cx.spawn(async (cx) => {
        await cx.sleep(Math.max(0, wake - Date.now()) + 20);
        cx.notify();
      });
    }
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Key commands: "toggle" marks the agent being looked at unread, or read again.
  command(c) {
    if (c === "next-attention") {
      const list = byAttention(agents(), terminals(), marks());
      const target = nextAttention(list, focused()?.terminal, this.attentionCycle);
      if (target) run(...agentAction(target));
      else notify({ title: "No agents need your attention" });
      return;
    }
    if (c !== "toggle") return;
    const a = agents().find((a) => a.focused);
    if (a) toggle(a.address);
  }

  menu(a) {
    openAgentMenu(MOD, a);
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  // Up and Down move, starting at the current choice, Enter picks and Esc closes. No key goes on from here.
  // Enter acts when it is let go, and only when it was pressed here: a held one would go on in the
  // terminal once the menu is gone.
  sortMenu(t) {
    const on = sortOf().id;
    const { overlay } = props();
    const choose = (s) => {
      setShared("agents.sort", s.id);
      closeOverlay(overlay);
    };
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .key_context("SortAgents")
      .on_action(`${MOD}.stay`, () => {})
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        if (e.key === "down") this.at = (this.at + 1) % SORTS.length;
        else if (e.key === "up") this.at = (this.at + SORTS.length - 1) % SORTS.length;
        else if (e.key === "enter") this.enter ||= !e.is_held;
        else if (e.key === "escape") closeOverlay(overlay);
        else return;
        cx.notify();
      })
      .on_key_up((e, cx) => {
        cx.stop_propagation();
        if (e.key !== "enter" || !this.enter) return;
        this.enter = false;
        choose(SORTS[this.at]);
      })
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s, i) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .when(i === this.at, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .on_click(() => choose(s))
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.accent)))));
  }

  render(cx) {
    const t = theme();
    if (this.other) return this.other.render();
    if (props()?.sortMenu) return this.sortMenu(t);
    // The Agent tasks switch: off, forget the lists now, not on the next tick (tasks.js).
    this.tasks.observe();
    const collapsed = narrow();
    const sort = sortOf();
    // Hide names: read here, used by subRow() too.
    const hidden = this.hidden = shared("names.hidden") === true;
    const now = Date.now();
    // A pin or unpin just asked for shows at once (agent-pins.js): the order, the Pinned group and the
    // buttons all go by it.
    const asked = pins.pending();
    const core = agents();
    if (!checking()) this.pinWork(asked, core, now, cx);
    const raw = pins.drawn(core, asked, now);
    const all = terminals();
    const saved = marks();
    const unread = settleUnread(this.unreadState, {
      marks: saved, agents: core, terminals: all, machines: machines(), focus: focused(), now,
    });
    if (unread !== saved) setShared(UNREAD, unread);
    // A marked idle agent reads as done from here on: its dot, its section, its place.
    let list = raw.map((a) => (a.status === "idle" && unread[a.address] ? { ...a, status: "done", unread: true } : a));
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    // Agents by address: a kept helper (one with a pane) is drawn by subRow() with its tasks.
    this.byAddress = new Map(list.map((a) => [a.address, a]));
    this.migratePins(all);
    const shown = focused()?.agent;
    this.track(list, now);
    // The sidebar draws the agents (the layout's Agents option): what is above still runs here, the
    // marks settled and the pins written, but the order and the rows are the sidebar's.
    if (underSpaces()) return div();
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (k) => { const s = kidStatus(k, this.listed); return RANK[s === "done" ? "idle" : s] ?? 0; };
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...tree(all, a.address).map((s) => kidRank(s.t)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    // Helper folds, as the person chose them (shared `agents.helpersFolded`, agent-row.js). Until they
    // choose, the layout's Helpers option decides; a helper that needs you always shows (as sheet-side).
    const choices = helperChoices();

    const withKids = (a, i) => {
      const subs = collapsed ? [] : tree(all, a.address);
      const helpers = helpersOf(a, subs, this.listed, choices);
      const r = row(a, i, subs, helpers);
      // Its tasks between the row and its helpers (tasks.js).
      const tasks = collapsed ? [] : this.taskView.rows(t, a, this.tasks.get(a.address), { indent: 8, hidden });
      if (helpers.folded) return [r, ...tasks];
      return [r, ...tasks, ...subs.flatMap((s) => {
        // A kept helper's tasks under it, lined up with its icon (28 px in, 13 px a tree line).
        const agent = this.byAddress.get(s.t.address);
        const own = agent ? this.taskView.rows(t, agent, this.tasks.get(s.t.address), { indent: 28 + 13 * s.lines.length, hidden }) : [];
        const chip = agent ? this.taskView.chip(t, agent, this.tasks.get(s.t.address)) : null;
        return [subRow(t, s, { listed: this.listed, shown, hidden, chip, compact: byPriority }), ...own];
      })];
    };

    // Read the pane snapshot once: every host read copies the whole list into JS.
    const labelOf = labelsOf(list, panes(), spaces());

    const row = (a, i, subs = [], helpers = { folded: false, forced: false }) => {
      const { label, more } = labelOf(a);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        // A fixed cell centered in the rail (as sheet-side): the rail is wider where window buttons sit above it.
        const where = hidden ? `${alias.project(a.space_name || "")} · ${alias.label(a.tab_name || "", a.program?.name)}` : `${a.space_name} · ${a.tab_name}`;
        return h_flex().flex_none().justify_center().child(h_flex()
          .id(`ag-${a.address}`)
          .w(36)
          .h(26)
          .px(1)
          .gap(3)
          .rounded(6)
          .flex_none()
          .items_center()
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .tooltip(where)
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .on_mouse_down("right", () => this.menu(a))
          .child(h_flex().flex_1().min_w(0).justify_end()
            .child(icon(a.program, 15, t.foreground) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
          .child(status(t, a, true)));
      }
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || a.pinned;
      const name = full ? a.space_name || label : nameUnder({ label, more }, a);
      // Hide names: what the row says, made up.
      const shownName = !hidden ? name : full && a.space_name ? alias.project(name) : alias.label(name, a.program?.name);
      const shownMore = hidden && more ? alias.label(more, a.program?.name) : more;
      const shownMachine = hidden && machine ? alias.machine(machine) : machine;
      return agentRow(t, a, {
        name: shownName,
        more: shownMore,
        full,
        machine: shownMachine,
        tip: [hidden ? alias.project(a.space_name || "") : a.space_name, shownMore, shownMachine].filter(Boolean).join(" · "),
        when: this.since(a),
        now,
        hovered: this.hovered === a.address,
        setHovered: (h) => { this.hovered = h; },
        onMenu: (a) => this.menu(a),
        subs,
        helpers,
        listed: this.listed,
        chip: this.taskView.chip(t, a, this.tasks.get(a.address)),
        compactMark: byPriority && !a.pinned,
      });
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : hidden ? alias.project(a.space_name || "") : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, idle: byPriority && r === RANK.idle, members: [a] });
    }

    // A group's header, as sheet-side draws it; it folds the group. Folded, it says how many and the
    // most urgent state. The Idle section starts folded and remembers whether it is open.
    const isOpen = (g) => (g.idle ? this.idleOpen : !this.folded.has(g.id));
    const header = (g) => {
      const open = isOpen(g);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .mt(4)
        .h(26)
        .px(8)
        .gap(7)
        .flex_none()
        .items_center()
        .text_size(11.5)
        .text_color(g.idle ? t.muted : t[g.status] ?? t.dim)
        .child(div().font_medium().truncate().child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .rounded(7)
        .hover((s) => s.bg(t.hover))
        .cursor_pointer()
        .on_click((_e, cx) => {
          if (g.idle) {
            this.idleOpen = !open;
            localStorage.setItem("idle.open", String(this.idleOpen));
          } else if (open) this.folded.add(g.id);
          else this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().flex_1())
        .when(!open && !byPriority && top && top !== "idle", (el) => el.child(status(t, { status: top }, true)))
        .when(!open || g.idle, (el) => el.child(C.chevron(t, open)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(isOpen(g) ? g.members.flatMap(withKids) : [])]);

    // Sheet-side's heading: "Agents 12", and grouped by space (no "Needs you" group then), how many need you.
    const needs = byPriority ? 0 : raw.filter((a) => a.status === "blocked").length;
    const heading = h_flex()
      .h(30)
      .flex_none()
      .mx(8)
      .mt(6)
      .px(8)
      .items_center()
      .justify_between()
      .text_size(11.5)
      .font_medium()
      .text_color(t.dim)
      .child(h_flex().gap(6).items_center().child("Agents")
        .when(raw.length > 0, (el) => el.child(div().text_color(t.dim).opacity(0.8).child(String(raw.length))))
        .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(C.icon(t, "ag-sort", C.chrome(sort.icon), `Sort agents: ${sort.label}`,
        () => openOverlay({ mod: MOD, kind: "popup", width: 200, height: 140, props: { sortMenu: true } }), { place: "sidebar" }));

    return v_flex()
      .size_full()
      .min_h(0)
      .text_size(13)
      .when(!collapsed, (el) => el.child(heading))
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
          .tooltip("Older versions and agents inside tmux may not report it.")
          .child("Agents show up here once they report their status.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("hover").children(rows))
      .when(collapsed, (el) =>
        el.child(h_flex().h(28).flex_none().items_center().justify_center()
          .child(div().id("collapse").text_color(t.dim).hover((s) => s.text_color(t.foreground)).tooltip("Expand sidebar")
            .on_click(expandSidebar).child("»"))),
      );
  }
}
