import test from "node:test";
import assert from "node:assert/strict";
import { parse, pieces } from "./search.js";

test("a match's path has `/` between its parts on Windows, and keeps its `\\` elsewhere", () => {
  // ripgrep's --json output for one match in `path`, then its summary. --path-separator doesn't
  // reach it: on Windows it says `./src\app\main.js`.
  const output = (path) => [
    JSON.stringify({ type: "match", data: { path: { text: path }, lines: { text: "hello\n" }, line_number: 3, submatches: [{ match: { text: "hello" }, start: 0, end: 5 }] } }),
    JSON.stringify({ data: {}, type: "summary" }),
    "",
  ].join("\n");
  assert.equal(parse(output("./src\\app\\main.js"), null, 2000, true).files[0].path, "src/app/main.js");
  assert.equal(parse(output("./src/odd\\name.js")).files[0].path, "src/odd\\name.js");
});

test("a row shows less of the line before its match while a replacement is typed", () => {
  const body = "    const grandTotal = price.withTax(rate) + shipping;", start = body.indexOf("rate");
  const m = { body, lead: 4, start, end: start + 4, hit: "rate" };
  const far = pieces(m);
  assert.deepEqual(far, { before: `…${body.slice(start - 28, start)}`, shown: "rate", after: ") + shipping;" });
  const near = pieces(m, true);
  assert.deepEqual(near, { ...far, before: `…${body.slice(start - 8, start)}` });
  // Worked out once for each of the two, and again when it changes.
  assert.equal(pieces(m, true), near);
  assert.deepEqual(pieces(m), far);
  // Never the indentation, and no mark when nothing is left out.
  assert.equal(pieces({ body: "    a = 1", lead: 4, start: 8, end: 9, hit: "1" }, true).before, "a = ");
});
