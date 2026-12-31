// node --test limits.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from './limits.js';
import { burn, WEEK_MS } from './pace.js';
import { quotaId } from './subscriptions.js';

const H = 3_600_000, DAY = 86_400_000;
const resets = new Date(2026, 10, 29, 6, 0).getTime(); // Sunday 06:00
const now = new Date(2026, 10, 25, 11, 0).getTime(); // Wednesday 11:00

test('the cache file: the highest of the reading, the peak and the samples of the same window', () => {
  const iso = new Date(resets).toISOString();
  const c = (o) => JSON.stringify({ fiveHour: null, fiveHourResets: null, sevenDay: 50, sevenDayResets: iso, ...o });
  assert.equal(L.fromCache(c({})).pct, 50);
  const reading = L.fromCache(c({ week: { resets: iso, samples: [[now, 63, 'extra'], [null, 90]] } }));
  assert.deepEqual(reading.samples, [[now, 63]]);
  assert.equal(reading.pct, 63);
  assert.equal(L.fromCache(c({ week: { resets: iso, peak: 61, samples: [[now, 58]] } })).pct, 61);
  assert.equal(L.fromCache(c({ week: { resets: iso, peak: 52, samples: [[now, 63]] } })).pct, 63);
  assert.equal(L.fromCache(c({ week: { resets: new Date(resets - 7 * DAY).toISOString(), peak: 90, samples: [[now, 95]] } })).pct, 50);
  // A statusline that keeps each session's last reading: its peak is the reading, a reset's too.
  assert.equal(L.fromCache(c({ sevenDay: 96, week: { resets: iso, peak: 71, samples: [[now, 71]], seen: { a: [71, now] } } })).pct, 71);
  assert.deepEqual(L.fromCache(c({ fiveHour: 12, fiveHourResets: iso })).fiveHour, { pct: 12, resets });
  assert.equal(L.fromCache('{'), null);
  assert.equal(L.fromCache('{"sevenDay":null}'), null);
});

test('Codex in the widget: the newest line that is no copy, of the account\'s limit', () => {
  const line = (iso, pct, extra = {}) => JSON.stringify({ timestamp: iso, type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: pct, window_minutes: 10080, resets_at: resets / 1000 }, secondary: null, limit_id: 'codex', ...extra } } });
  const text = [
    line('2026-11-25T09:00:00.000Z', 20),
    line('2026-11-25T09:05:00.000Z', 21),
    line('2026-11-25T09:06:00.000Z', 9, { limit_id: 'codex_bengalfox', limit_name: 'GPT-5.3-Codex-Spark' }), // Spark's own
    line('2026-11-25T09:07:00.000Z', 31), line('2026-11-25T09:07:00.000Z', 32), // a copied history
  ].join('\n');
  assert.equal(L.codexLast(text).week.pct, 21);
  assert.equal(L.codexLast(''), null);
});

test('Codex in the widget: a lower reading is held, and believed ten minutes on', () => {
  const r = (pct) => ({ pct, resets });
  const M = 60_000;
  let keep = null;
  const pick = (file, snap) => { const x = L.codexPick(file, snap, keep); keep = x.keep; return x.r?.pct ?? null; };
  const snap = { at: now - 60 * M, r: r(60) };
  assert.equal(pick({ at: now, r: r(61) }, snap), 61);
  assert.equal(pick({ at: now, r: r(59) }, snap), 60); // a point under: noise
  assert.equal(pick({ at: now, r: r(10) }, snap), 60); // held
  assert.equal(pick({ at: now + 5 * M, r: r(11) }, snap), 60); // five minutes on
  assert.equal(pick({ at: now + 6 * M, r: r(60) }, snap), 60); // a reading near it lets it go
  assert.equal(pick({ at: now + 7 * M, r: r(10) }, snap), 60); // held again
  assert.equal(pick({ at: now + 17 * M, r: r(12) }, snap), 12); // ten minutes on: a reset
  assert.equal(pick(null, snap), null); // the dialog's, from before it, no longer counts
  assert.equal(pick({ at: now + 18 * M, r: r(12) }, { at: now + 18 * M, r: r(13) }), 13);
  // Three points under is no noise: held, then believed ten minutes on.
  keep = null;
  assert.equal(pick({ at: now, r: r(57) }, snap), 60);
  assert.equal(pick({ at: now + 10 * M, r: r(56) }, snap), 56);
  // Another window: the newer, at once.
  keep = null;
  assert.equal(pick({ at: now, r: { pct: 2, resets: resets + 7 * DAY } }, snap), 2);
});

test('Claude and Codex each get the forecast for their own weekly ruler', () => {
  for (const name of ['Claude', 'Codex']) {
    const forecast = (pct, burst) => L.verdict(name, L.limitBlock(pct, resets, WEEK_MS, now), burst, now);
    assert.match(forecast(20).one, new RegExp('^' + name + ' is heading for '));
    assert.match(forecast(20).two, /Up to [\d.]+% would last/);
    // From 85% on it is tight, and says so in words, not by its color alone.
    assert.equal(forecast(38).one, name + ' is heading for 83%.');
    assert.equal(forecast(39).one, name + ' is tight, heading for 86%.');
    assert.match(forecast(45).two, /^Using [\d.]+% a day\. [\d.]+% would last\./);
    assert.deepEqual(forecast(100), { one: name + "'s week is dry.", two: 'Resets Sunday 06:00, in 3d 19h.' });

    const b = L.limitBlock(70, resets, WEEK_MS, now);
    const r = L.dryAt(b.pace.runsOutAt);
    assert.equal(r % (30 * 60_000), 0);
    assert.ok(Math.abs(r - b.pace.runsOutAt) <= 15 * 60_000);
    assert.equal(forecast(70).one, name + ' runs ' + L.short(b, now) + '.');
    assert.match(forecast(70).two, /before reset\. Using /);
    const burst = burn({ pct: 70, resets, samples: [[now - H, 61]] }, now, now);
    assert.equal(forecast(70, burst).one, forecast(70).one);
    assert.match(forecast(70, burst).two, /Last hour 9%\/h, dry by 14:20/);
  }
});

test('the week\'s first usable day: what was used counts as a whole day, and the second line says so', () => {
  const sunday = new Date(2026, 10, 22, 13, 0).getTime(); // five usable hours into the week
  const b = L.limitBlock(8, resets, WEEK_MS, sunday);
  assert.ok(L.firstDay(resets, sunday));
  assert.ok(b.diff > 0); // over the ruler's even line,
  assert.equal(Math.round(b.pace.projected), 56); // yet 8% × 7: far from dry
  assert.deepEqual(L.verdict('Claude', b, null, sunday), {
    one: 'Claude is heading for 56%.',
    two: "8% so far, counted as a whole day's use. Up to 13% would last.",
  });
  assert.equal(L.short(b, sunday), 'heading for 56%');
  // A usable day on, the week's real average.
  const monday = new Date(2026, 10, 23, 13, 0).getTime();
  assert.ok(!L.firstDay(resets, monday));
  assert.match(L.verdict('Claude', L.limitBlock(8, resets, WEEK_MS, monday), null, monday).two, /^Using [\d.]+% a day\./);
});

test('a block: the even point, the words, the short words', () => {
  const b = L.limitBlock(61, resets, 7 * DAY, now);
  assert.ok(b.even > 40 && b.even < 50);
  assert.equal(L.paceWords(b), `${b.diff} points over pace`);
  assert.equal(L.paceWords({ diff: -36 }), '36 under pace');
  assert.equal(L.paceWords({ diff: -1 }), 'on pace');
  assert.equal(L.paceWords({ diff: 0 }), 'on pace');
  assert.match(L.short(b, now), /^dry \w+ ~\d\d:(00|30)$/);
  assert.equal(L.short(L.limitBlock(100, resets, 7 * DAY, now), now), 'dry until Sun 06:00');
  assert.equal(L.limitBlock(10, now - 1, 7 * DAY, now), null);
  // A five-hour window, by the clock.
  const f = L.limitBlock(30, now + 2.5 * H, 5 * H, now);
  assert.equal(Math.round(f.even), 50);
  assert.equal(f.level, 'ok');
});

test('words for spans', () => {
  assert.equal(L.dur(1.75 * DAY + 20 * 60_000), '1d 18h');
  assert.equal(L.dur(3 * DAY + 2 * H), '3d 2h');
  assert.equal(L.dur(5 * H + 29 * 60_000), '5h');
  assert.equal(L.dur(2 * H + 20 * 60_000), '2h 20m');
  assert.equal(L.dur(40 * 60_000), '40m');
  assert.equal(L.span(3 * DAY + 19 * H + 5 * 60_000), '3d 19h');
});

test('each widget row speaks for its own most urgent window', () => {
  const week = (pct) => ({ pct, resets, at: now });
  const rows = L.widgetRows(week(100), { week: { ...week(70), samples: [[now - H, 60]] } }, now);
  assert.deepEqual(rows.map((r) => [r.agent, r.words, r.rate]), [
    ['claude', 'dry until Sun 06:00', null],
    ['codex', L.short(L.limitBlock(70, resets, WEEK_MS, now), now), '10%/h'],
  ]);
  const five = { pct: 100, resets: now + 2 * H, windowMs: 5 * H };
  const mixed = L.widgetRows({ ...week(20), at: now - 7 * H }, { week: week(20), short: five }, now);
  assert.match(mixed[0].words, /^20% used as of /);
  assert.equal(mixed[1].label, 'Codex 5h');
  assert.equal(mixed[1].words, 'dry until today 13:00');
  assert.ok(!mixed[1].old);
  assert.deepEqual(L.widgetRows(null, { week: week(20) }, now).map((r) => r.agent), ['codex']);
  assert.deepEqual(L.widgetRows(week(20), null, now).map((r) => r.agent), ['claude']);
  const expired = { pct: 70, resets: now };
  const waiting = L.widgetRows(expired, { week: expired }, now, { ...expired, start: now - 30 * DAY });
  assert.deepEqual(waiting.map((r) => [r.label, r.words, r.pct]), ['Claude', 'Codex', 'Copilot'].map((name) => [name, 'Awaiting reading', null]));
  assert.equal(L.widgetForecast(waiting, null).words, 'Awaiting reading');
  const next = L.widgetRows(expired, { week: week(0) }, now);
  assert.equal(L.widgetForecast(next, null).agent, 'codex');
  assert.equal(next[1].pct, 0);
  assert.equal(L.widgetRows(null, { week: expired, short: five }, now)[0].pct, five.pct);
  assert.deepEqual(L.widgetRows(null, null, now, { ...expired, unlimited: true }), []);
});

test('the shared widget note skips dry rows by default and previews them on hover', () => {
  const week = (pct) => ({ pct, resets, at: now });
  const dry = L.widgetRows(week(100), { week: week(20) }, now);
  assert.equal(L.widgetForecast(dry, null), dry[1]);
  assert.equal(L.widgetForecast(dry, 'codex'), dry[1]);
  assert.equal(L.widgetForecast(dry, 'claude'), dry[0]);
  assert.equal(L.widgetForecast(dry, null), dry[1]);
  const reversed = L.widgetRows(week(20), { week: week(100) }, now);
  assert.equal(L.widgetForecast(reversed, null), reversed[0]);
  const calm = L.widgetRows(week(20), { week: week(5) }, now);
  assert.equal(L.widgetForecast(calm, null).words, 'both will last');
  assert.equal(L.widgetForecast(calm, 'codex'), calm[1]);
  assert.equal(L.widgetForecast(calm, null).words, 'both will last');
  const single = L.widgetRows(null, { week: week(100) }, now);
  assert.equal(L.widgetForecast(single, 'codex'), single[0]);
  assert.equal(L.widgetForecast(single, null), null);
  assert.equal(L.widgetForecast(L.widgetRows(week(100), { week: week(100) }, now), null), null);
});

test('a stale, exhausted Copilot month leaves the footer to the next forecast', () => {
  const copilot = { at: now - 7 * H, pct: 100, start: resets - 30 * DAY, resets };
  const claude = { pct: 69, resets, at: now };
  const rows = L.widgetRows(claude, { week: { pct: 2, resets } }, now, copilot);
  assert.equal(rows[2].words, 'dry as of Wednesday 04:00');
  assert.equal(L.widgetForecast(rows, 'copilot'), rows[2]);
  assert.equal(L.widgetForecast(rows, null), rows[0]);
  assert.equal(L.widgetForecast(rows, 'codex'), rows[1]);
  assert.equal(L.widgetForecast(rows, null), rows[0]);
});

test('Copilot Free prefers Chat and shows live Completions when Chat is missing or expired', () => {
  const balance = (pct, resets, at = now) => ({ pct, resets, start: resets - 30 * DAY, at });
  const chat = balance(14, now + H);
  const completions = balance(0, now + 2 * H, now - 7 * H);
  const row = (free, time = now) => L.widgetRows(null, null, time, { at: now, pct: null, entitlement: 0, free })[0];
  assert.equal(row({ chat, completions }).label, 'Copilot Chat');
  for (const free of [{ completions }, { chat, completions }]) {
    const active = row(free, chat.resets);
    assert.equal(active.label, 'Copilot Completions');
    assert.equal(active.pct, 0);
    assert.equal(active.old, true);
    assert.equal(row(free, completions.resets).words, 'Awaiting reading');
  }
});

test('the widget uses the earliest run-out across agents and within one agent', () => {
  const week = { pct: 90, resets, at: now };
  const five = { pct: 60, resets: now + 3 * H, windowMs: 5 * H };
  const weekly = L.limitBlock(week.pct, resets, WEEK_MS, now);
  const short = L.limitBlock(five.pct, five.resets, five.windowMs, now);
  assert.ok(weekly.pace.projected > short.pace.projected);
  assert.ok(short.pace.runsOutAt < weekly.pace.runsOutAt);
  const rows = L.widgetRows(week, { week, short: five }, now);
  assert.equal(rows[1].label, 'Codex 5h');
  assert.equal(L.widgetForecast(rows, null), rows[1]);
  assert.equal(L.widgetForecast(rows, 'claude'), rows[0]);
});

test('Agy rows use group order, hide idle groups and keep one all-zero fallback', () => {
  const group = (label, pct, short = 0) => ({ label, at: now, week: { pct, resets }, fiveHour: { pct: short, resets: now + H } });
  const groups = { z: group('Agy Z', 0), '3p': group('Agy Claude/GPT', 50), gemini: group('Agy Gemini', 0, 19), a: group('Agy A', 0) };
  const rows = hidden => L.widgetRows(null, null, now, null, groups, [], { online: true, hidden }).map(r => r.agent);
  assert.deepEqual(rows(), ['agy:gemini', 'agy:3p']);
  assert.deepEqual(rows({ agy: true }), []);
  groups.gemini.fiveHour.pct = 0;
  assert.deepEqual(rows(), ['agy:3p']);
  groups['3p'].week.pct = 0;
  assert.deepEqual(rows(), ['agy:gemini']);
  delete groups.gemini;
  delete groups['3p'];
  assert.deepEqual(rows(), ['agy:a']);
});

test('Agy is opt-in and shares forecasting with local quota sources', () => {
  const week = { at: now, pct: 10, resets };
  const idle = { gemini: { label: 'Agy Gemini', at: now, week } };
  const agy = { gemini: { ...idle.gemini, fiveHour: { pct: 100, resets: now + 2 * H } } };
  const rows = online => L.widgetRows(null, null, now, null, agy, [], { online });
  assert.deepEqual(rows(false), []);
  assert.deepEqual(rows(true).map(r => [r.label, r.words]), [['Agy Gemini 5h', 'dry until today 13:00']]);
  const calm = L.widgetRows(week, { week }, now, { ...week, start: resets - 30 * DAY }, idle, [], { online: true });
  assert.equal(calm.length, 4);
  assert.equal(L.widgetForecast(calm, null).words, 'all will last');
  const q = { provider: 'new', source: 'client', week, at: now - 7 * H };
  const five = L.widgetRows(week, { week }, now, { ...week, start: resets - 30 * DAY }, idle, [{ ...q, at: now }], { online: true });
  assert.equal(five.length, 5);
  for (const row of five) assert.equal(L.widgetForecast(five, row.agent), row);
  assert.equal(L.widgetForecast(five, null).words, 'all will last');
  const [old, waiting] = L.widgetRows(null, null, now, null, null, [q,
    { ...q, account: 'second', week: { pct: 90, resets: now } }]);
  assert.equal(old.agent, quotaId(q));
  assert.match(old.words, /^10% used as of /);
  assert.equal(waiting.words, 'Awaiting reading');
  assert.equal(waiting.pct, null);
});

test('a linked five-hour reading reports the source and age of that window alone', () => {
  const q = { provider: 'codex', source: 'pi', at: now - H, fiveHour: { pct: 100, resets: now + 2 * H } };
  const codex = { week: { at: now, pct: 10, resets }, short: { at: now - 2 * H, pct: 35, resets: now + 2 * H, windowMs: 5 * H } };
  const prefs = { links: { [quotaId(q)]: 'codex' } };
  const rows = L.widgetRows(null, codex, now, null, null, [q], prefs);
  assert.deepEqual(rows.map(r => [r.agent, r.pct, r.source, r.at]), [['codex', 100, 'Pi', now - H]]);
});

test('the widget builds a Codex burst from accepted replies and forgets earlier windows and restarts', () => {
  const week = { pct: 70, resets };
  const at = now - H;
  const first = L.sampledCodexWeek({ pct: 60, resets }, at, [], null);
  const saved = { resets: resets + 1000, samples: [[at - H, 10], [at, 60]] };
  const live = L.sampledCodexWeek(week, now, [first, saved], null);
  assert.deepEqual(live.samples, [[at, 60], [now, 70]]);
  assert.equal(burn(live, live.at, now).perHour, 10);
  const newer = L.sampledCodexWeek({ ...week, resets: resets + WEEK_MS }, now, [live], null);
  assert.deepEqual(newer.samples, [[now, 70]]);
  const cut = L.sampledCodexWeek(week, now, [live], { at: now - H / 2, resets });
  assert.equal(burn(cut, cut.at, now), null);
});

test("the compact list keeps every window and the widget's forecast for the most urgent one", () => {
  const cw = { at: now, pct: 42, resets, fiveHour: { pct: 100, resets: now + H } };
  const rows = L.limitRows(cw, null, now);
  assert.deepEqual(rows.map(x => x.pct), [42, 100]);
  assert.match(rows[0].words, /heading for/);
  assert.equal(rows[1].words, L.widgetRows(cw, null, now)[0].words);
  assert.deepEqual(L.limitRows(cw, null, now + H).map(x => x.pct), [42]);
  assert.equal(L.limitRows(cw, null, resets)[0].words, 'Awaiting reading');
  assert.equal(L.limitRows({ ...cw, at: now - 7 * H }, null, now)[0].old, true);
});

test("compact limits honor links, privacy, short durations, zeroes and independent Copilot balances", () => {
  const file = { source: "pi", provider: "codex", account: "private", at: now, fiveHour: { pct: 0, resets: now + H } };
  const codex = { week: { pct: 30, resets, at: now - H }, shorts: [
    { windowMs: DAY, resets: now + H, pct: 50 }, { windowMs: 5 * H, resets: now + H, pct: 8, at: now - H }] };
  const chat = { pct: 15, at: now, start: now - DAY, resets: now + 29 * DAY };
  const free = { chat, completions: { ...chat, pct: 75 } };
  const rows = prefs => L.limitRows(null, codex, now, { free }, null, [file], prefs, []);
  const links = { [quotaId(file)]: "codex" };
  assert.deepEqual(rows({ links }).map(x => x.pct), [30, 50, 0, 15, 75]);
  assert.deepEqual(rows({ links, hidden: { codex: true } }).map(x => x.label), ["Copilot Chat", "Copilot Completions"]);
  assert.doesNotMatch(rows({ masked: true }).at(-1).label, /private/);
  assert.match(rows({}).at(-1).label, /private/);
});
