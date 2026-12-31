import * as alias from "./alias.js";
import { agentAction, byAttention } from "./attention.js";

const groups = {
  blocked: "Needs you",
  done: "Done",
  working: "Working",
  other: "Tabs & terminals",
  idle: "Idle",
};

// The mods of this repository that open as a pane, by the README's names. Another mod keeps its
// folder's name.
const features = { "database-explorer": "Database Explorer", "file-editor": "File Editor", "git-diff": "Git Diff" };
// The names they give their own pane. They say nothing private, so they stay while names are hidden.
const paneNames = { "database-explorer": "Databases", "file-editor": "File Editor", "git-diff": "Git Diff" };

const reasons = { permission: "Approval", auth: "Sign in", question: "Question" };

export function age(since, now) {
  if (since == null) return "";
  const mins = Math.floor((now - since) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return mins + "m";
  if (mins < 1440) return Math.floor(mins / 60) + "h";
  return Math.floor(mins / 1440) + "d";
}

// Strip status marks but keep punctuation belonging to the actual subject.
function subject(a) {
  const title = (a.report?.title || a.title || "").replace(/^(?:\[ [!.] \] |[✳✻✶✢✦⏳✋⠁-⣿️\s]+(?:- )?)+/u, "").trim();
  if (/^(?:[~/]|[a-z]:\\|\d+$)/i.test(title) || title.includes("@") ||
      [a.address, a.program?.name, a.program?.key].some(x => x && x.toLowerCase() === title.toLowerCase())) return "";
  return title;
}

function destination(space, tab, item, agent, hidden) {
  const program = item.program;
  const app = program?.name || features[item.mod] || item.mod || (agent ? "Agent" : "Terminal");
  const named = tab.named ? tab.name : "";
  const live = agent ? subject(item) : "";
  const name = agent ? item.pane_name : item.name;
  const title = name || live || named;
  const project = hidden ? alias.project(space.name) : space.name;
  const show = text => hidden ? alias.label(text, app) : text;
  // An unnamed shell or a title like "Codex" needs the space up front.
  const primary = !title || title === app ? project : name && name === paneNames[item.mod] ? name : show(title);
  const details = primary === project ? [] : [project];
  if (named && named.toLowerCase() !== title.toLowerCase() && named !== app) details.push(show(named));
  details.push(app);
  if (item.helper) details.push("Helper");
  if (space.machine) details.push(hidden ? alias.machine(space.machine) : space.machine);

  const status = agent ? item.status : "other";
  const pane = !agent && item.pane;
  return {
    id: agent ? "agent-" + item.address : pane ? "pane-" + pane : "tab-" + tab.id,
    status, title: primary, detail: details.join(" · "), program,
    tag: item.unread ? "Unread" : status === "blocked" ? reasons[item.report?.kind] : "",
    since: item.since, agent: agent ? item : null,
    action: agent ? agentAction(item) : pane ? ["pane.focus", { pane }] : ["tab.select", { id: tab.id }],
    search: [space.name, space.machine, named, name, live, app, item.mod, item.title, item.app, item.branch].join(" "),
  };
}

export function rows({ spaces, panes, agents, terminals, marks, hidden, query, expanded }) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const tabs = new Map();
  for (const space of spaces) {
    for (const tab of space.tabs) tabs.set(tab.id, { space, tab, occupied: false });
  }
  const buckets = new Map(Object.keys(groups).map(k => [k, []]));
  const targets = [];
  const positions = new Map(), sizes = new Map();
  for (const p of panes) {
    const n = (sizes.get(p.tab) || 0) + 1;
    sizes.set(p.tab, n);
    positions.set(p.pane, n);
  }
  function add(item, agent) {
    const target = tabs.get(item.tab);
    if (!target) return;
    target.occupied = true;
    const row = destination(target.space, target.tab, item, agent, hidden);
    const position = positions.get(item.pane);
    const where = ["Tab " + target.tab.index];
    if (item.helper) where.push("Helper " + item.address.split("/").pop());
    else if (position && sizes.get(item.tab) > 1) where.push("Pane " + position);
    row.where = where.join(" · ");
    targets.push(row);
  }
  const addresses = new Set(agents.map(a => a.address));
  for (const a of byAttention(agents, terminals, marks)) add(a, true);
  for (const p of panes) if (!addresses.has(p.terminal)) add(p, false);
  for (const { tab, occupied } of tabs.values()) if (!occupied) add({ tab: tab.id }, false);

  // Only add a number to break an actual tie, even while filtering.
  const key = row => JSON.stringify([row.title, row.detail]);
  const counts = new Map();
  for (const row of targets) counts.set(key(row), (counts.get(key(row)) || 0) + 1);
  for (const row of targets) {
    const k = key(row);
    if (counts.get(k) > 1) row.detail += " · " + row.where;
    const search = [row.search, row.title, row.detail].join(" ").toLowerCase();
    if (terms.every(term => search.includes(term))) buckets.get(row.status).push(row);
  }

  const out = [];
  for (const [status, members] of buckets) {
    if (!members.length) continue;
    const fold = status === "idle" && !terms.length;
    out.push({ id: "group-" + status, header: true, fold, status, title: groups[status], count: members.length });
    if (!fold || expanded) out.push(...members);
  }
  return out;
}

// Keep selection by identity through live status changes. If a target goes
// away, choose a real destination, never a header above search results.
export function selectedIndex(rows, id, step = 0) {
  const selectable = rows.map((r, i) => r.header && !r.fold ? -1 : i).filter(i => i >= 0);
  if (!selectable.length) return -1;
  const at = selectable.findIndex(i => rows[i].id === id);
  return selectable[(Math.max(0, at) + step + selectable.length) % selectable.length];
}
