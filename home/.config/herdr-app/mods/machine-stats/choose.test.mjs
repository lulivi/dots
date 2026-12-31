// node --test packages/machine-stats/mods/machine-stats/choose.test.mjs
// choose.js drawn with stand-ins that keep each element's children, id, label and handlers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const ELEMENT = `const el = (eid) => {
  const kids = [];
  const calls = [];
  const self = new Proxy(function () {}, { get: (_t, k) => {
    if (k === "then") return undefined;
    if (k === "kids") return kids;
    if (k === "calls") return calls;
    if (k === "eid") return eid;
    if (k in _t) return _t[k];
    return (...a) => {
      calls.push(k);
      if (k === "child" || k === "trigger" || k === "content") kids.push(a[0]);
      else if (k === "children") kids.push(...a[0]);
      else if (k === "when" && a[0]) a[1](self);
      else if (k === "tab_stop") _t.tabStop = a[0];
      else if (k !== "when") _t[k] = a[0];
      return self;
    };
  } });
  return self;
};`;
const STUBS = {
  herdr: `const h = () => globalThis.__herdr;
    export const keys = () => [];
    export const machines = () => h().machines;
    export const shared = (k) => h().shared[k];
    export const setShared = (k, v) => { h().shared[k] = v; h().writes = (h().writes ?? 0) + 1; };
    export const closeOverlay = (id) => { h().closed = id; };
    export const props = () => ({ overlay: "o1" });
    export const window = () => ({});
    export const checking = () => false;
    export const theme = () => ({});`,
  "gpui-kit": `${ELEMENT} export const div = el, svg = el; export class View {}`,
  "gpui-base": `${ELEMENT} export const v_flex = el, h_flex = el, Popover = { new: el }, Button = { new: el }, Checkbox = { new: el };
    export const Input = {}, Radio = {}, Textarea = {};`,
};
const hooks = `const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  if (Object.hasOwn(STUBS, spec)) return { url: "data:text/javascript," + encodeURIComponent(STUBS[spec]), shortCircuit: true };
  return next(spec, ctx);
}`;
register("data:text/javascript," + encodeURIComponent(hooks));

const { chooseMachines, machineLabels, onShownChange, SHOWN_KEY } = await import("./choose.js");
const { machine } = await import("./alias.js");
const { STATS_KEY } = await import("./stats-row.js");

const nodes = (node) => (node == null || node === false || typeof node === "string" ? []
  : Array.isArray(node.kids) ? [node, ...node.kids.flatMap(nodes)] : []);
const boxes = (tree) => nodes(tree).filter((n) => n.eid?.startsWith("stats-machine-"));
const text = (node) => (typeof node === "string" ? node
  : node == null || node === false ? ""
    : Array.isArray(node.kids) ? node.kids.map(text).join("") : "");

test("Esc closes the chooser and offline machines can be hidden", () => {
  globalThis.__herdr = { machines: [{ name: "box", layout: "unavailable" }], shared: {} };
  const tree = chooseMachines("o1");
  const close = nodes(tree).find(n => n.eid === "esc");
  assert.equal(close.tabStop, true);
  assert.equal(close.accessibility_label, "Close");
  let draws = 0;
  const cx = { notify() { draws++; } };
  boxes(tree)[1].on_change(false, cx);
  assert.equal(draws, 1);
  assert.equal(globalThis.__herdr.shared[SHOWN_KEY].box, false);
  close.on_click({}, cx);
  assert.equal(globalThis.__herdr.closed, "o1");
});

test("the chooser masks remote names while names are hidden, and still writes the real keys", () => {
  globalThis.__herdr = {
    machines: [{ name: "box", layout: "ready" }],
    shared: { "names.hidden": true, [SHOWN_KEY]: { box: false } },
  };
  const rows = boxes(chooseMachines({}));
  assert.deepEqual(rows.map((r) => r.eid), ["stats-machine-this-computer", "stats-machine-m:box"]);
  assert.deepEqual(rows.map((r) => r.accessibility_label), ["This computer", machine("box")]);
  assert.notEqual(rows[1].accessibility_label, "box", "the real machine name isn't drawn");
  assert.equal(text(rows[1]), machine("box"), "the visible label is the made-up name");
  assert.notEqual(text(rows[1]), "box", "the real machine name isn't visible either");
  assert.deepEqual(rows.map((r) => r.checked), [true, false]);

  rows[1].on_change(true, { notify() {} });
  assert.equal(globalThis.__herdr.shared[SHOWN_KEY].box, undefined, "ticking uses the real key");
  rows[0].on_change(false, { notify() {} });
  assert.equal(globalThis.__herdr.shared[SHOWN_KEY][""], false, "unticking this computer uses the empty key");
});

test("hiding without a collector clears that machine's saved figures", () => {
  const sample = { os: "linux", cpu: 10, ram: 20, disk: 30, at: Date.now() };
  globalThis.__herdr = {
    machines: [{ name: "box", layout: "ready" }],
    shared: { [STATS_KEY]: { machines: { "": sample, box: sample } } },
    writes: 0,
  };
  const rows = boxes(chooseMachines({}));
  rows[1].on_change(false, { notify() {} });
  assert.equal(globalThis.__herdr.shared[SHOWN_KEY].box, false);
  assert.equal(globalThis.__herdr.shared[STATS_KEY].machines.box, undefined,
    "Spaces Sidebar has no saved figures for the hidden machine");
  assert.equal(globalThis.__herdr.shared[STATS_KEY].machines[""], sample, "other figures stay");
  assert.equal(globalThis.__herdr.writes, 2, "one preference write and one published-sample write");

  rows[0].on_change(false, { notify() {} });
  assert.equal(globalThis.__herdr.shared[STATS_KEY].machines[""], undefined,
    "hiding this computer clears its saved figures too");
  assert.deepEqual(globalThis.__herdr.shared[STATS_KEY], { machines: {} });
});

test("with a collector, hiding leaves clearing the published sample to the collector", () => {
  const sample = { os: "linux", cpu: 10, ram: 20, disk: 30, at: Date.now() };
  globalThis.__herdr = {
    machines: [{ name: "box", layout: "ready" }],
    shared: { [STATS_KEY]: { machines: { box: sample } } },
    writes: 0,
  };
  const off = onShownChange((key) => {
    const published = { ...globalThis.__herdr.shared[STATS_KEY].machines };
    delete published[key];
    globalThis.__herdr.shared[STATS_KEY] = { machines: published };
    globalThis.__herdr.writes += 1;
  });
  try {
    const rows = boxes(chooseMachines({}));
    rows[1].on_change(false, { notify() {} });
    assert.equal(globalThis.__herdr.shared[STATS_KEY].machines.box, undefined);
    assert.equal(globalThis.__herdr.writes, 2,
      "the preference write and the collector's single publish, no second write from the chooser");
  } finally {
    off();
  }
});

test("colliding made-up machine labels are numbered without exposing real names", () => {
  const names = ["host0", "host22", "host66", "host93"];
  globalThis.__herdr = {
    machines: names.map((name) => ({ name, layout: "ready" })),
    shared: { "names.hidden": true, [SHOWN_KEY]: { host0: false } },
  };
  const rows = boxes(chooseMachines({}));
  assert.deepEqual(rows.map((r) => r.eid), ["stats-machine-this-computer", ...names.map((n) => "stats-machine-m:" + n)]);
  const labels = rows.map((r) => r.accessibility_label);
  assert.deepEqual(labels, ["This computer", "bastion", "bastion 2", "bastion 3", "bastion 4"]);
  assert.equal(new Set(labels).size, labels.length, "every row can be told apart");
  assert.deepEqual(rows.map(text), labels, "the visible labels match the accessibility labels");
  for (const n of names) assert.ok(!labels.some((l) => l.includes(n)), "no real name is drawn");

  rows[4].on_change(false, { notify() {} });
  assert.equal(globalThis.__herdr.shared[SHOWN_KEY].host93, false, "a numbered row still uses its real key");

  const many = Array.from({ length: 30 }, (_, i) => `node-${i}`);
  const made = machineLabels(many, true);
  assert.equal(new Set(made.values()).size, many.length, "more machines than aliases still get distinct labels");
  assert.equal(machineLabels(["This computer"], true).get("This computer"), "This computer 2",
    "a remote alias matching the local label is numbered too");
});

test("made-up labels never equal a connected machine's real name", () => {
  assert.equal(machine("pi"), "nas", "the alias generator's own picks are the fixture");
  assert.equal(machine("node35"), "studio");
  const names = ["pi", "nas", "node35", "studio 2"];
  const labels = machineLabels(names, true);
  assert.equal(labels.get("nas"), "bastion");
  assert.equal(labels.get("node35"), "studio");
  assert.equal(labels.get("pi"), "nas 2", "pi's alias skips the real machine called nas");
  assert.equal(labels.get("studio 2"), "studio 3", "a collision number skips the real studio 2");
  assert.equal(new Set(labels.values()).size, labels.size, "every label stays distinct");
  const real = new Set(names.map((n) => n.toLowerCase()));
  for (const label of labels.values()) assert.ok(!real.has(label.toLowerCase()), "no real name is drawn");

  globalThis.__herdr = {
    machines: names.map((name) => ({ name, layout: "ready" })),
    shared: { "names.hidden": true },
  };
  const rows = boxes(chooseMachines({}));
  assert.deepEqual(rows.map((r) => r.accessibility_label), ["This computer", ...labels.values()]);
  assert.deepEqual(rows.map(text), rows.map((r) => r.accessibility_label));
});

test("a remote machine called local gets its own checkbox id", () => {
  globalThis.__herdr = { machines: [{ name: "local", layout: "ready" }], shared: {} };
  const rows = boxes(chooseMachines({}));
  assert.deepEqual(rows.map((r) => r.eid), ["stats-machine-this-computer", "stats-machine-m:local"]);
  assert.equal(new Set(rows.map((r) => r.eid)).size, rows.length, "every checkbox id is unique");
});

test("the chooser draws real names when names are shown", () => {
  globalThis.__herdr = { machines: [{ name: "box", layout: "ready" }], shared: {} };
  const rows = boxes(chooseMachines({}));
  assert.deepEqual(rows.map((r) => r.accessibility_label), ["This computer", "box"]);
  assert.equal(text(rows[1]), "box");
});

test("ten rows are capped at five and scroll, and the keyboard reaches the last", () => {
  const names = Array.from({ length: 9 }, (_, i) => "m" + i);
  globalThis.__herdr = { machines: names.map((name) => ({ name, layout: "ready" })), shared: {} };
  const ROW = 24, GAP = 2;
  // Five rows are 128 logical px, leaving 127 of Herdr's 255 px cap at 600 px and 200% zoom
  // for the title, hint, padding and gaps.
  const VISIBLE = 5 * ROW + 4 * GAP;
  const content = 10 * ROW + 9 * GAP;
  const handle = { focused: false, focus() { this.focused = true; }, is_focused() { return this.focused; } };
  const scroll = {
    offset: 0, seen: [],
    // ScrollHandle.scroll_to_item: reveal the direct child with the smallest scroll needed.
    scroll_to_item(i) {
      this.seen.push(i);
      const top = i * (ROW + GAP), bottom = top + ROW;
      if (top < this.offset) this.offset = top;
      else if (bottom > this.offset + VISIBLE) this.offset = bottom - VISIBLE;
    },
    inView(i) {
      return i * (ROW + GAP) >= this.offset && i * (ROW + GAP) + ROW <= this.offset + VISIBLE;
    },
  };
  const state = { at: 0, handle, scroll };
  const find = (tree) => nodes(tree).find((n) => n.id === "stats-choose-list");
  const tree = chooseMachines({}, state);
  const list = find(tree);
  const total = names.length + 1;
  assert.equal(total, 10, "This computer and nine connected machines");
  assert.ok(list, "the rows are in their own list");
  assert.ok(list.calls.includes("overflow_y_scrollbar"), "the mouse wheel and scrollbar can scroll it");
  assert.equal(list.mode, "always", "the scrollbar is shown while there is more to scroll");
  assert.equal(list.pr, 14, "the rows leave the scrollbar its own lane");
  assert.equal(list.track_scroll, scroll, "and the keyboard scrolls the same handle");
  assert.equal(list.h, VISIBLE, "a long list is capped at five rows");
  assert.ok(content > VISIBLE, "the ten rows are taller than the list");
  assert.equal(list.kids.length, total, "every row is a direct child, so the list can scroll to it");
  assert.ok(boxes(tree).every((r) => r.calls.includes("flex_none") && r.h === ROW),
    "rows keep their height and overflow the list");
  assert.equal(boxes(tree).length, total, "every machine is in the list, including the last");
  assert.equal(scroll.inView(total - 1), false, "the last row starts out of view");
  assert.equal(boxes(tree)[0].tabStop, true);
  assert.equal(boxes(tree)[total - 1].tabStop, false);
  assert.ok(boxes(tree)[0].calls.includes("track_focus"), "the active row tracks the keyboard handle");

  const cx = { notify() {}, stop_propagation() {} };
  for (let i = 1; i < total; i++) tree.on_key_down({ key: "down", modifiers: {} }, cx);
  assert.equal(state.at, total - 1);
  assert.equal(handle.focused, true);
  assert.equal(scroll.seen.at(-1), total - 1, "the last row is scrolled into view");
  assert.equal(scroll.inView(total - 1), true, "and lies within the five-row viewport");

  tree.on_key_down({ key: "home", modifiers: {} }, cx);
  assert.equal(state.at, 0, "Home jumps to the first row");
  assert.equal(scroll.inView(0), true, "and scrolls back to it");
  tree.on_key_down({ key: "end", modifiers: {} }, cx);
  assert.equal(state.at, total - 1, "End jumps to the last row");
  assert.equal(scroll.inView(total - 1), true, "and scrolls down to it");
  // On macOS Fn+Left/Right are Home/End and carry the function modifier.
  tree.on_key_down({ key: "left", modifiers: { function: true } }, cx);
  assert.equal(state.at, 0, "Fn+Left is Home");
  tree.on_key_down({ key: "right", modifiers: { function: true } }, cx);
  assert.equal(state.at, total - 1, "Fn+Right is End");

  const after = boxes(chooseMachines({}, state));
  assert.equal(after.at(-1).eid, "stats-machine-m:" + names.at(-1));
  assert.equal(after.at(-1).tabStop, true, "the last machine is the keyboard stop");
  assert.ok(after.at(-1).calls.includes("track_focus"), "and takes the keyboard handle");
  assert.ok(after.slice(0, -1).every((r) => r.tabStop === false && !r.calls.includes("track_focus")),
    "only the active row is a tab stop and tracks focus");
  assert.equal(typeof after.at(-1).on_change, "function", "and a click ticks the last machine");

  globalThis.__herdr.machines = [];
  const short = find(chooseMachines({}, { at: 0 }));
  assert.equal(short.h, 24, "one row is only as tall as its row");
  assert.ok(!short.calls.includes("mode"), "a short list does not need a scrollbar");
  assert.ok(!short.calls.includes("pr"), "and its rows use the full width");
});
