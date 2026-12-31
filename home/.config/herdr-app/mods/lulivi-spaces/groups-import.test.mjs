import { strict as assert } from "node:assert";
import { test } from "node:test";
import { importGroups } from "./groups-import.js";

test("imports ordered groups, ungrouped spaces and folded state", () => {
  const result = importGroups({
    groups: [{ id: "work", name: "Work", folded: true }, { id: "empty", name: "Empty" }],
    assignments: { a: "work", b: "work", closed: "work", loose: "unknown" },
  }, ["b", "loose", "a"]);
  assert.deepEqual(result.root, [
    "loose",
    { id: "legacy-work-local", name: "Work", folded: true, on: null, spaces: ["b", "a", "closed"] },
    { id: "legacy-empty-local", name: "Empty", folded: false, on: null, spaces: [] },
  ]);
});

test("splits a group by machine without duplicating spaces", () => {
  const result = importGroups({
    groups: [{ id: "work", name: "Work" }],
    assignments: { a: "work", "server/a": "work", "server/b": "work" },
  }, ["server/a", "a", "server/a", "server/b"]);
  assert.deepEqual(result.root.map(f => [f.on, f.spaces]), [
    ["server", ["server/a", "server/b"]],
    [null, ["a"]],
  ]);
});
