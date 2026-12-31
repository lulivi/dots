import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WEEK, readSchedule, validWeek } from "./forecast-schedule.js";
import { activeTime, chartForecast, pace, HOUR_MS as H, WEEK_MS, MONTH_MAX_DAYS } from "./pace.js";
import { limitBlock, limitRows, widgetRows, verdict } from "./limits.js";

const at = (day, hour = 0, minute = 0) => new Date(2026, 0, day, hour, minute).getTime();
const weekdays = Array.from({ length: 7 }, (_, i) => i < 5 ? [[540, 750], [810, 1080]] : []);
const start = at(5), end = at(12); // Monday to Monday

test("invalid saved schedules revert to the default and full days are valid", () => {
  for (const bad of [null, [], [1], Array(7).fill([]), ...[
    [[480, 480]], [[90, 30]], [[-1, 50]], [[0, 1441]], [[0, 1.5]], [[0, "4"]],
    [[0, 300], [200, 400]], [[100, 200], [0, 100]], null,
  ].map(day => [day, ...weekdays.slice(1)])]) {
    assert.equal(readSchedule(() => bad), null);
  }
  assert.ok(validWeek(DEFAULT_WEEK));
  assert.ok(validWeek(Array(7).fill([[0, 1440]])));
  assert.equal(readSchedule(() => weekdays), weekdays);
});

test("lunch and weekends pause pace, projection and run-out time, while new usage counts", () => {
  const time = activeTime(start, end, undefined, weekdays);
  assert.equal(time.total, 40 * H);
  assert.equal(time.dayMs, 8 * H);
  assert.equal(time.even(at(6, 12, 30)), time.even(at(6, 13, 30)));
  assert.equal(time.even(at(9, 18)), 100);
  assert.equal(time.even(at(11)), 100);
  assert.equal(time.after(at(6, 12), H), at(6, 14));
  assert.equal(time.after(at(9, 17), 2 * H), null);
  assert.equal(activeTime(at(9), at(13), undefined, weekdays).after(at(9, 17), 2 * H), at(12, 10));
  const chart = chartForecast(time, 50, at(6, 13));
  assert.equal(chart.pace.runsOutAt, at(7, 17));
  assert.deepEqual(chart.projection.slice(0, 2), [[at(6, 13), 50], [at(6, 13, 30), 50]]);
  assert.equal(chart.projection.at(-1)[1], 100);
  for (const [t, value] of chart.even) assert.equal(value, time.even(t));
  assert.ok(chartForecast(time, 51, at(6, 13)).pace.projected > chart.pace.projected);
  assert.equal(chartForecast(time, 80, at(10)).pace.projected, 80);
});

test("the first day and daily budget use an average active day, including shorter days", () => {
  const week = [...weekdays.slice(0, 5), [[600, 840]], []];
  const b = limitBlock(10, end, WEEK_MS, at(5, 9), week);
  assert.equal(b.time.dayMs, 44 * H / 6);
  assert.equal(b.pace.projected, 60);
  assert.equal(b.pace.budgetPerDay, 15);
  assert.match(verdict("Claude", b, null, at(5, 9)).two, /one active day/);
  const clipped = activeTime(at(5, 11), at(6, 10), undefined, week);
  assert.equal(clipped.total, 7 * H);
  assert.equal(clipped.after(at(5, 18), H), at(6, 10));
  assert.equal(pace(100, end, at(10), WEEK_MS, undefined, week).state, "out");
});

test("monthly windows, the widget and Simple mode use the same hours, five-hour limits ignore them", () => {
  const now = at(6, 13), monthEnd = at(32);
  const month = activeTime(at(1), monthEnd, MONTH_MAX_DAYS, weekdays);
  assert.equal(month.total, 22 * 8 * H);
  const monthly = { pct: 10, start: at(1), resets: monthEnd, at: now };
  const b = limitBlock(10, monthEnd, monthEnd - at(1), now, weekdays);
  assert.equal(b.pace.projected, chartForecast(month, 10, now).pace.projected);
  const week = { pct: 50, resets: end }, claude = { ...week, at: now };
  const args = [claude, { at: now, week }, now, monthly, null, [], { schedule: weekdays }];
  for (const rows of [widgetRows(...args), limitRows(...args)]) {
    assert.equal(rows.length, 3);
    assert.equal(rows[0].words, rows[1].words);
    assert.match(rows[0].words, /tomorrow ~17:00/);
    assert.equal(rows[2].even, Math.round(b.even * 2) / 2);
  }
  const short = [30, now + 2 * H, 5 * H, now];
  assert.deepEqual(limitBlock(...short, weekdays), limitBlock(...short));
});

test("local clock changes skip missing minutes and count both repeated hours", () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = "Europe/Rome";
    const day = (m, d) => new Date(2026, m, d).getTime();
    const hours = ranges => Array(7).fill(ranges);
    const spring = activeTime(day(2, 29), day(2, 30), undefined, hours([[60, 150], [165, 240]]));
    assert.equal(spring.total, 2 * H);
    const autumn = activeTime(day(9, 25), day(9, 26), undefined, hours([[0, 1440]]));
    assert.equal(autumn.total, 25 * H);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("both halves of a repeated hour follow the local schedule on each pass", () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = "Europe/Rome";
    const day = new Date(2026, 9, 25).getTime();
    const first = Date.parse("2026-10-25T02:00:00+02:00"), second = first + H;
    const time = ranges => activeTime(day, day + 25 * H, undefined, Array(7).fill(ranges));
    const late = time([[150, 180]]);
    assert.equal(late.total, H);
    assert.deepEqual(late.spans, [[first + H / 2, second], [second + H / 2, second + H]]);
    assert.equal(late.even(second), late.even(second + H / 2));
    assert.equal(late.after(first, 0.75 * H), second + 0.75 * H);
    assert.deepEqual(time([[120, 150]]).spans, [[first, first + H / 2], [second, second + H / 2]]);
    const split = time([[120, 135], [165, 180]]);
    assert.equal(split.total, H);
    assert.equal(split.elapsed(second), H / 2);
    assert.equal(split.after(first, 0.75 * H), second + H / 4);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
