import { strict as assert } from "node:assert";
import { test } from "node:test";
import { PreviewState } from "./preview-state.js";

function setup() {
  const opened = [], closed = [], timers = [];
  const cx = { timer: { after: (_ms, callback) => timers.push(callback) } };
  const state = new PreviewState((address, at) => {
    const id = `window-${opened.length + 1}`;
    opened.push({ address, at, id });
    return id;
  }, id => closed.push(id));
  return { state, opened, closed, timers, cx };
}

test("the preview remains open while the pointer moves into it", () => {
  const { state, opened, closed, timers, cx } = setup();
  state.eyeHover("t1", true, { x: 10, y: 20 }, cx);
  assert.deepEqual(opened[0], { address: "t1", at: { x: 10, y: 20 }, id: "window-1" });
  state.eyeHover("t1", false, null, cx);
  state.windowHover(opened[0].id, true, cx);
  timers.shift()();
  assert.deepEqual(closed, []);
  state.windowHover(opened[0].id, false, cx);
  timers.shift()();
  assert.deepEqual(closed, ["window-1"]);
});

test("switching agents closes the old preview without a stale timer closing the new one", () => {
  const { state, opened, closed, timers, cx } = setup();
  state.eyeHover("t1", true, null, cx);
  state.eyeHover("t1", false, null, cx);
  state.eyeHover("t2", true, null, cx);
  timers.shift()();
  assert.deepEqual(opened.map(x => x.address), ["t1", "t2"]);
  assert.deepEqual(closed, ["window-1"]);
  state.closed("window-2");
  state.eyeHover("t2", true, null, cx);
  assert.equal(opened.length, 3);
});

test("returning to the same eye cancels the pending close", () => {
  const { state, opened, closed, timers, cx } = setup();
  state.eyeHover("t1", true, null, cx);
  state.eyeHover("t1", false, null, cx);
  state.eyeHover("t1", true, null, cx);
  timers.shift()();
  assert.equal(opened.length, 1);
  assert.deepEqual(closed, []);
});
