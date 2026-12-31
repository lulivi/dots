import test from "node:test";
import assert from "node:assert/strict";
import { age, rows, selectedIndex } from "./rows.js";
import { byAttention, nextAttention, agentAction } from "./attention.js";

const tab = { id: "tab", index: 1, named: false, name: "1" };
const space = { name: "Atlas", machine: "remote", tabs: [tab] };
const agent = (address, status, since, title = "Codex") => ({
  address, pane: "p-" + address, tab: tab.id, status, since, title, program: { name: "Codex", key: "codex" },
});
const model = (agents, extra = {}) => ({
  agents, spaces: [space], terminals: [], query: "",
  panes: agents.map(a => ({ pane: a.pane, terminal: a.address, tab: a.tab })), ...extra,
});
const items = list => list.filter(r => !r.header);

test("waits oldest first, finished and manually unread together, working, then collapsed idle", () => {
  const agents = [agent("a", "working", 80), agent("b", "blocked", 18), agent("c", "idle", 1),
    agent("d", "blocked", 10), agent("e", "done", 7), agent("f", "idle", 9), agent("g", "blocked", null)];
  const data = model(agents, { marks: { f: { left: false }, a: {} } });
  const list = rows(data);
  assert.deepEqual(items(list).map(r => r.agent.address), ["d", "b", "g", "f", "e", "a"]);
  assert.deepEqual(list.filter(r => r.header).map(r => r.count), [3, 2, 1, 1]);
  assert.equal(items(list)[3].tag, "Unread");
  assert.equal(agents[5].status, "idle");
  assert.equal(list.at(-1).fold, true);
  assert.equal(rows({ ...data, expanded: true }).at(-1).agent.address, "c");
  assert.equal(age(null, 100000), "");
  assert.equal(age(0, 120000), "2m");
});

test("split agents go to their own terminals, using pane names or live titles, never automatic tab labels", () => {
  const remote = agent("remote/t1", "blocked", 1, "[ ! ] Fix paging");
  const second = { ...agent("remote/t2", "working", 1, "Index"), pane_name: "Scan pages" };
  const data = model([remote, second], {
    terminals: [{ address: remote.address, state: "live", report: { kind: "permission" } }],
  });
  const [a, b] = items(rows(data));
  assert.equal(a.title, "Fix paging");
  assert.equal(a.tag, "Approval");
  assert.equal(b.title, "Scan pages");
  assert.deepEqual(b.action, ["agent.focus", { terminal: second.address }]);
  assert.equal(b.detail, "Atlas · Codex · remote");
  const fallback = items(rows(model([agent("t3", "done", 1, "t3")])))[0];
  assert.equal(fallback.title, "Atlas");
  assert.equal(fallback.detail, "Codex · remote");
  const split = model([agent("t4", "working", 1), agent("t5", "blocked", 1)]);
  const twins = items(rows(split));
  assert.match(twins[0].detail, /Pane 2/);
  assert.match(twins[1].detail, /Pane 1/);
  const filtered = items(rows({ ...split, query: "tab 1 pane 2" }));
  assert.deepEqual(filtered.map(r => r.id), ["agent-t5"]);
  assert.equal(filtered[0].detail, twins[0].detail);
});

test("search reaches idle agents, named tabs, other panes and tabs with no panes", () => {
  const data = model([agent("t1", "idle", null, "Refactor parser")], {
    spaces: [{ ...space, tabs: [{ ...tab, name: "Compiler", named: true }, { ...tab, id: "empty", index: 2 }] }],
  });
  data.panes.push({ tab: tab.id, terminal: "t2", pane: "shell", program: { name: "zsh" } });
  const find = query => items(rows({ ...data, query }));
  assert.equal(find("codex parser ATLAS remote comp")[0].agent.address, "t1");
  assert.deepEqual(find("zsh")[0].action, ["pane.focus", { pane: "shell" }]);
  assert.deepEqual(find("terminal")[0].action, ["tab.select", { id: "empty" }]);
  assert.equal(find("Compiler").length, 2);
  assert.equal(rows({ ...data, query: "unknown" }).length, 0);
});

test("a mod pane shows its feature's name, and is found by it and by its folder's name", () => {
  const pane = (mod, name = null) => ({ pane: mod, terminal: null, mod, tab: tab.id, title: mod, name });
  const data = model([], { panes: [pane("file-editor", "main.js"), pane("git-diff", "Git Diff"),
    pane("database-explorer", "Databases"), pane("my-board")] });
  assert.deepEqual(items(rows(data)).map(r => [r.title, r.detail]), [
    ["main.js", "Atlas · File Editor · remote"],
    ["Atlas", "Git Diff · remote"],
    ["Databases", "Atlas · Database Explorer · remote"],
    ["Atlas", "my-board · remote"],
  ]);
  for (const [query, mod] of [["File Editor", "file-editor"], ["Git Diff", "git-diff"],
    ["Database Explorer", "database-explorer"], ["my-board", "my-board"]]) {
    for (const text of [query, mod]) {
      assert.deepEqual(items(rows({ ...data, query: text })).map(r => r.id), ["pane-" + mod], text);
    }
  }
  // An editor with no file is named after the feature: the project comes first, as for "Codex".
  const [empty] = items(rows({ ...data, panes: [pane("file-editor", "File Editor")] }));
  assert.deepEqual([empty.title, empty.detail], ["Atlas", "File Editor · remote"]);
});

test("hidden labels mask projects, machines and titles without changing where Enter goes", () => {
  const data = model([agent("remote/t1", "done", 1, "Refactor parser")]);
  const [real] = items(rows(data));
  const [hidden] = items(rows({ ...data, hidden: true }));
  assert.doesNotMatch(hidden.title + hidden.detail, /Atlas|remote|parser/i);
  assert.deepEqual(real.action, hidden.action);
});

test("hidden labels keep the name a mod gives its own pane, and mask any other", () => {
  const pane = (id, mod, name) => ({ pane: id, terminal: mod ? null : id, mod, tab: tab.id, title: mod ?? "zsh", name, program: mod ? null : { name: "zsh" } });
  const data = model([], { hidden: true, panes: [pane("p1", "database-explorer", "Databases"), pane("p2", "git-diff", "Git Diff"),
    pane("p3", "file-editor", "File Editor"), pane("p4", "database-explorer", "Payroll"), pane("p5", "file-editor", "payroll.js"),
    pane("p6", null, "Databases"), pane("p7", "git-diff", "Databases")] });
  const list = items(rows(data)), titles = Object.fromEntries(list.map(r => [r.id.slice(5), r.title]));
  assert.equal(titles.p1, "Databases");
  assert.match(list[1].detail, /^Git Diff/);
  assert.match(list[2].detail, /^File Editor/);
  for (const id of ["p4", "p5", "p6", "p7"]) assert.doesNotMatch(titles[id], /payroll|databases/i, id);
  assert.doesNotMatch(list.map(r => r.title + r.detail).join(), /Atlas|remote/i);
  // Search matches what is drawn.
  assert.ok(items(rows({ ...data, query: "git diff" })).some(r => r.id === "pane-p2"));
  // A named tab is someone's, also when a database pane without a name is in it.
  const named = { ...space, tabs: [{ ...tab, name: "Databases", named: true }] };
  const [row] = items(rows({ ...data, spaces: [named], panes: [pane("p8", "database-explorer", null)] }));
  assert.doesNotMatch(row.title + row.detail, /Databases/);
});

test("arrows skip headings, wrap through the Idle control, and keep the selected agent across a reorder", () => {
  const agents = [agent("a", "blocked", 1), agent("b", "working", 1), agent("c", "idle", 1)];
  const list = rows(model(agents));
  const first = list[selectedIndex(list)];
  assert.equal(first.agent.address, "a");
  assert.equal(list[selectedIndex(list, first.id, -1)].fold, true);
  const second = list[selectedIndex(list, first.id, 1)];
  assert.equal(second.agent.address, "b");
  agents[0].status = "idle";
  const updated = rows(model(agents));
  assert.equal(updated[selectedIndex(updated, second.id)].id, second.id);
  assert.equal(selectedIndex([], second.id), -1);
});

test("jump cycles only attention rows and includes a blocked nested helper exactly once", () => {
  const agents = [agent("a", "working", 1), agent("b", "idle", 2), agent("c", "done", 3)];
  const child = (address, parent, status) => ({ address, parent, status, state: "live" });
  const ts = [child("b", "a", "idle"), child("d", "a", "done"), child("e", "d", "error"),
    child("f", "f", "blocked"), child("orphan", "unknown", "blocked")];
  const list = byAttention(agents, ts, { b: { left: true } });
  assert.equal(list.length, 5);
  assert.deepEqual(agentAction(nextAttention(list, "a")), ["terminal.peek", { terminal: "e" }]);
  assert.equal(nextAttention(list, "e").address, "c");
  assert.equal(nextAttention(list, "c").address, "b");
  assert.equal(nextAttention(list, "b").address, "e");
  assert.equal(nextAttention([agents[0]], "a"), null);
});

test("Hide Names accepts the visible project, title and machine as well as the original query", () => {
  const data = model([agent("remote/t1", "idle", 1, "Fix paging")], { hidden: true, expanded: true });
  const [shown] = items(rows(data));
  for (const query of [shown.title, ...shown.detail.split(" · "), "atlas remote paging"]) {
    const matches = items(rows({ ...data, query, expanded: false }));
    assert.deepEqual(matches.map(r => r.id), [shown.id], query);
  }
});

test("clearing a mark or seeing a finished reply advances to the following unread agent", () => {
  const blocked = agent("a", "blocked", 1);
  const b = agent("b", "idle", 3), c = agent("c", "idle", 2);
  for (const first of [b, { ...b, status: "done" }]) {
    const cycle = {};
    const initial = byAttention([blocked, first, c], [], { b: {}, c: {} });
    assert.equal(nextAttention(initial, "a", cycle).address, "b");
    const after = byAttention([blocked, b, c], [], { c: {} });
    assert.equal(nextAttention(after, "b", cycle).address, "c");
    assert.equal(nextAttention([blocked, b, c], "c", cycle).address, "a");
  }
});

test("the shortcut ignores a previous position from another pane and skips cleared successors", () => {
  const agents = [agent("a", "blocked", 1), agent("b", "idle", 4), agent("c", "idle", 3), agent("d", "idle", 2)];
  const initial = byAttention(agents, [], { b: {}, c: {}, d: {} });
  const after = byAttention(agents, [], { d: {} });
  const cycle = {};
  assert.equal(nextAttention(initial, "a", cycle).address, "b");
  assert.equal(nextAttention(after, "b", cycle).address, "d");
  assert.equal(nextAttention(initial, "a", cycle).address, "b");
  assert.equal(nextAttention(after, "other", cycle).address, "a");
});
