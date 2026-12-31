// Agents under their space, while the layout's Agents option is "spaces" (`under()`): each space row
// is followed by its agents, and each agent by its live helpers. The rows are the agents list's
// (agent-row.js, the same file as in mark-agents-unread), so they look and act the same: the mark
// toggles unread, a hovered row pins and closes, the icon and the chevron fold the helpers, and a
// right-click opens agent-menu.js as this mod's popup.
//
// The agents list stays in the layout in a 0 px block (the option's `set`): it settles the unread
// marks, writes the pins asked for here (agent-pins.js) and takes `mark-agents-unread.toggle`. This
// file only reads those, sets the agent order (pinned agents first in each space, spaces in sidebar
// order) and keeps which spaces have their agents folded, in localStorage `agents.folded`.
//
// Each agent's task list (tasks.js, the same file as in mark-agents-unread) goes between its row
// and its helpers, and a kept helper's under the helper, as in the list. The hidden list reads no
// tasks while the agents are here; this view reads them instead (`start()`), unless the Agent tasks
// switch is off.

import { panes, spaces, focused, layoutOptions, machines } from "herdr";
import { labelsOf, nameUnder, helperChoices, helpersOf, kidStatus, agentRow, subRow, RANK } from "./agent-row.js";
import { openAgentMenu } from "./agent-menu.js";
import * as pins from "./agent-pins.js";
import * as alias from "./alias.js";
import { hidden as namesHidden } from "./names.js";
import { TaskReader, TaskView } from "./tasks.js";

const MOD = "lulivi-spaces";
const FOLDED = "agents.folded";

export const under = () => layoutOptions().agents === "spaces";

// Helpers without panes are only in terminals(). Follow live parent links up from each
// blocked helper, stopping at an already visited ancestor. The order of terminals can vary.
function blockedParents(all, listed) {
  const parents = new Map(), blocked = new Set();
  for (const t of all) {
    if (t.state !== "live" || !t.parent) continue;
    parents.set(t.address, t.parent);
    if (kidStatus(t, listed) === "blocked") blocked.add(t.parent);
  }
  // Set iteration visits the ancestors added here too, each at most once.
  for (const address of blocked) {
    const parent = parents.get(address);
    if (parent) blocked.add(parent);
  }
  return blocked;
}

// One snapshot for the badges, folded folders, rail and optional rows. A blocked helper
// raises the space's urgency without changing the agent's own status or adding to its count.
// `unified`: the agents are drawn under their spaces, so only the helpers listed under an agent
// (treeHere()) raise its space: one listed under another space warns there alone.
export function agentSnapshot(raw, all, unread, unified = false) {
  const list = raw.map((a) => a.status === "idle" && unread[a.address] ? { ...a, status: "done", unread: true } : a);
  const listed = new Map(list.map((a) => [a.address, a.status]));
  const byAddress = new Map(list.map((a) => [a.address, a]));
  const blocked = unified
    ? new Set(list.filter((a) => treeHere(all, a, byAddress).some((s) => kidStatus(s.t, listed) === "blocked")).map((a) => a.address))
    : blockedParents(all, listed);
  const activity = new Map();
  for (const a of list) {
    const own = activity.get(a.space) ?? { count: 0, status: "idle" };
    const status = blocked.has(a.address) ? "blocked" : a.status;
    own.count++;
    if (RANK[status] > RANK[own.status]) own.status = status;
    activity.set(a.space, own);
  }
  return { list, all, listed, activity };
}

// Agent `a`'s live helpers, as tree() lists them, without a helper whose pane is in another space
// (a worker given a space of its own, e.g. with a `herdr.space` label) or that helper's own helpers:
// that space draws it, under its name. `byAddress`: the agents by address; a helper without a pane
// isn't one and stays in the tree. Exported for the tests.
export function treeHere(all, a, byAddress, addr = a.address, lead = []) {
  const kids = all.filter((k) => k.parent === addr && k.state === "live" && (byAddress.get(k.address)?.space ?? a.space) === a.space);
  return kids.flatMap((k, i) => {
    const last = i === kids.length - 1;
    return [
      { t: k, lines: [...lead, last ? "└" : "├"] },
      ...treeHere(all, a, byAddress, k.address, [...lead, last ? "" : "│"]),
    ];
  });
}

// The agents grouped by space, in the order of `list` with pinned ones first, leaving out kept
// helpers (a helper with a pane is in agents() too): its parent's tree draws it, unless the helper's
// pane is in another space (treeHere()). A pinned one keeps its own row too, as in the agents list.
// `all`: terminals(). Exported for the tests.
export function bySpace(list, all) {
  const byAddress = new Map(list.map((a) => [a.address, a]));
  const nested = new Set(list.flatMap((a) => treeHere(all, a, byAddress).map((s) => s.t.address)));
  const out = new Map();
  for (const a of list) {
    if (!a.pinned && nested.has(a.address)) continue;
    if (!out.has(a.space)) out.set(a.space, []);
    out.get(a.space).push(a);
  }
  for (const [id, own] of out) out.set(id, [...own.filter((a) => a.pinned), ...own.filter((a) => !a.pinned)]);
  return out;
}

// The agent order (setAgentOrder()): every space's agents, the spaces in `order` (the order this
// sidebar draws, which another screen's moves can leave apart from spaces()), then those of spaces
// not listed there. Folded or not.
export function agentOrder(groups, order) {
  const seen = new Set(order);
  return [...order, ...[...groups.keys()].filter((id) => !seen.has(id))].flatMap((id) => (groups.get(id) ?? []).map((a) => a.address));
}

export class UnderSpaces {
  constructor() {
    this.hovered = null;
    this.tasks = new TaskReader();
    this.taskView = new TaskView();
    try { this.folded = new Set(JSON.parse(localStorage.getItem(FOLDED) ?? "[]")); } catch { this.folded = new Set(); }
  }

  // From the sidebar's `init`, outside a check: reads tasks only while the agents are drawn here.
  start(cx) {
    this.tasks.start(cx, under);
  }

  // Once per render, before the rows.
  prepare({ list, all, listed }, width) {
    this.width = width;
    this.now = Date.now();
    this.listed = listed;
    this.all = all;
    this.groups = bySpace(pins.drawn(list), all);
    this.byAddress = new Map(list.map((a) => [a.address, a]));
    this.labelOf = labelsOf(list, panes(), spaces());
    this.choices = helperChoices();
    this.shown = focused()?.agent ?? null;
    this.hidden = namesHidden();
  }

  // Wakes this view once the instant look of a pin still unwritten has ended (agent-pins.js): the
  // agents list's own wake redraws only that list. The request stays, for the list to write.
  wake(cx) {
    const at = pins.nextExpiry();
    if (at === null || at === this.pinWake) return;
    this.pinWake = at;
    cx.spawn(async (cx) => {
      await cx.sleep(Math.max(0, at - Date.now()) + 20);
      cx.notify();
    });
  }

  count(id) {
    return this.groups?.get(id)?.length ?? 0;
  }

  isFolded(id) {
    return this.folded.has(id);
  }

  toggle(id) {
    if (this.folded.has(id)) this.folded.delete(id);
    else this.folded.add(id);
    localStorage.setItem(FOLDED, JSON.stringify([...this.folded]));
  }

  // Folds of spaces that are gone, once every machine's layout is readable (a space may only be
  // unlisted while its layout loads).
  prune(sp) {
    if (!this.folded.size || !machines().every((m) => m.layout === "ready")) return;
    const ids = new Set(sp.map((s) => s.id));
    const kept = [...this.folded].filter((id) => ids.has(id));
    if (kept.length === this.folded.size) return;
    this.folded = new Set(kept);
    localStorage.setItem(FOLDED, JSON.stringify(kept));
  }

  // The rows under space `id`, `pl` in: lined up with the space's name.
  rows(t, id, pl) {
    if (this.folded.has(id)) return [];
    return (this.groups?.get(id) ?? []).flatMap((a) => {
      const subs = treeHere(this.all, a, this.byAddress);
      const helpers = helpersOf(a, subs, this.listed, this.choices);
      const r = this.row(t, a, pl, subs, helpers);
      // Its tasks between the row and its helpers, lined up with its icon (tasks.js).
      const tasks = this.taskView.rows(t, a, this.tasks.get(a.address), { indent: pl, hidden: this.hidden });
      if (helpers.folded) return [r, ...tasks];
      return [r, ...tasks, ...subs.flatMap((s) => {
        // A kept helper's tasks under it, lined up with its icon (13 px a tree line).
        const agent = this.byAddress.get(s.t.address);
        const own = agent ? this.tasks.get(s.t.address) : null;
        return [subRow(t, s, {
          unified: true, listed: this.listed, shown: this.shown, hidden: this.hidden, pl: pl + 4,
          compact: this.width - pl - 13 * s.lines.length < 205,
          chip: agent ? this.taskView.chip(t, agent, own) : null,
        }), ...(agent ? this.taskView.rows(t, agent, own, { indent: pl + 4 + 13 * s.lines.length, hidden: this.hidden }) : [])];
      })];
    });
  }

  row(t, a, pl, subs, helpers) {
    const { label, more } = this.labelOf(a);
    const name = nameUnder({ label, more }, a) || a.program?.name || "Agent";
    // Use the short warning and drop the age before squeezing out the name.
    const compactMark = a.status === "blocked" && this.width - pl < 205;
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    const hidden = this.hidden;
    const shownMore = hidden && more ? alias.label(more, a.program?.name) : more;
    const shownMachine = hidden && machine ? alias.machine(machine) : machine;
    return agentRow(t, a, {
      unified: true,
      compactMark,
      name: hidden ? alias.label(name, a.program?.name) : name,
      machine: shownMachine,
      tip: [shownMore, shownMachine].filter(Boolean).join(" · "),
      when: !compactMark && typeof a.since === "number" ? Math.min(a.since, this.now) : 0,
      now: this.now,
      hovered: this.hovered === a.address,
      setHovered: (h) => { this.hovered = h; },
      onMenu: (a) => openAgentMenu(MOD, a),
      subs,
      helpers,
      listed: this.listed,
      chip: this.taskView.chip(t, a, this.tasks.get(a.address)),
      pl,
    });
  }
}
