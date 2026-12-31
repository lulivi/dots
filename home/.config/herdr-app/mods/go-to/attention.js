// Shared by Go To and Agents Sidebar. Reading this list never settles a mark
// or changes the sidebar order used by agent.next and the number keys.
const priority = { blocked: 0, done: 1, working: 2, idle: 3 };

export function byAttention(agents, terminals, marks) {
  const live = new Map(terminals.filter(t => t.state === "live").map(t => [t.address, t]));
  const owners = new Map(agents.map(a => [a.address, a]));
  const list = agents.map(a => {
    const unread = a.status === "idle" && Boolean(marks?.[a.address]);
    return { ...a, unread, status: unread ? "done" : a.status, report: live.get(a.address)?.report };
  });

  // A helper with a pane is already listed. One without a pane belongs to
  // its closest listed ancestor and reports completion to that parent.
  for (const t of live.values()) {
    if (!(t.status in priority || t.status === "error") || owners.has(t.address)) continue;
    const seen = new Set();
    let id = t.parent;
    while (id && !owners.has(id) && !seen.has(id)) {
      seen.add(id);
      id = live.get(id)?.parent;
    }
    const parent = owners.get(id);
    if (!parent) continue;
    const status = t.status === "error" ? "blocked" : t.status === "done" ? "idle" : t.status;
    list.push({
      address: t.address, tab: parent.tab, space: parent.space, helper: true,
      title: t.name || t.title, program: t.program, report: t.report, status, since: t.status_ms,
    });
  }
  // Oldest wait first. Among finished replies, put the newest first.
  return list.sort((a, b) => {
    if (a.status !== b.status) return priority[a.status] - priority[b.status];
    if (a.since == null || b.since == null) return Number(a.since == null) - Number(b.since == null);
    return a.status === "blocked" ? a.since - b.since : b.since - a.since;
  });
}

// Opening a reply turns it idle. Remember which addresses followed it so
// the next jump can continue even after the sidebar clears its unread mark.
export function nextAttention(list, current, cycle = {}) {
  const waiting = list.filter(a => a.status === "blocked" || a.status === "done");
  const i = waiting.findIndex(a => a.address === current);
  let next = i + 1;
  if (i < 0 && current && current === cycle.reply && list.some(a => a.address === current && a.status === "idle")) {
    next = waiting.findIndex(a => cycle.following.has(a.address));
  }
  if (next < 0 || next >= waiting.length) next = 0;
  const target = waiting[next];
  cycle.reply = target?.status === "done" ? target.address : null;
  cycle.following = cycle.reply ? new Set(waiting.slice(next + 1).map(a => a.address)) : null;
  return target ?? null;
}

export function agentAction(agent) {
  return [agent.helper ? "terminal.peek" : "agent.focus", { terminal: agent.address }];
}
