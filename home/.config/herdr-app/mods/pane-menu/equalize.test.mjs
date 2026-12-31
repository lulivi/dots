import assert from "node:assert/strict";
import test from "node:test";
import { equalizePlan } from "./equalize.js";

const pane = (id, size, content = { terminal: id }) => ({ id, type: "block", size, content });
const split = (id, type, children, size) => ({ id, type, children, size });
const document = root => ({ spaces: [{ id: "space", tabs: [{ id: "tab", root }] }] });

test("equalizes a row with unequal weights and an older fixed-width pane", () => {
  const root = split("row", "row", [pane("a", { weight: 3 }), pane("b", { px: 350 }), pane("c")]);
  assert.deepEqual(equalizePlan(document(root), { id: "space" }, "tab", ["a", "b", "c"]), [
    { id: "a", weight: 1 },
    { id: "b", weight: 1 },
    { id: "c", weight: 1 },
  ]);
});

test("counts all panes in nested splits and qualifies remote split IDs", () => {
  const root = split("row", "row", [
    pane("a"),
    split("stacked", "column", [pane("b", { weight: 3 }), pane("c", undefined, { mod: "file-editor" })]),
  ]);
  assert.deepEqual(equalizePlan(document(root), { id: "box/space", machine: "box" }, "box/tab", ["box/a", "box/b", "box/c"]), [
    { id: "box/b", weight: 1 },
    { id: "box/c", weight: 1 },
    { id: "box/a", weight: 1 },
    { id: "box/stacked", weight: 2 },
  ]);
});

test("keeps an already balanced split and rejects a stale pane order", () => {
  const root = split("row", "row", [pane("a", { weight: 0.5 }), pane("b", { weight: 0.5 })]);
  assert.deepEqual(equalizePlan(document(root), { id: "space" }, "tab", ["a", "b"]), []);
  assert.throws(() => equalizePlan(document(root), { id: "space" }, "tab", ["b", "a"]), /Panes changed/);
});
