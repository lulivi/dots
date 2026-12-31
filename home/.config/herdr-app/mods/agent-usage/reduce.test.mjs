// node --test reduce.test.mjs
// What the dashboard works out, on a small made-up answer of collect.mjs from two machines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare, weekView, rangeView, yearView, modelName, dayString, burning, tokens, weekSpan, weekSlots, SCRATCH_KEY, EVAL_BOX } from './reduce.js';

const H = 3_600_000;
const now = new Date(2026, 10, 24, 18, 30).getTime(); // Tue 24 Nov, 18:30 local
const resets = new Date(2026, 10, 29, 6, 0).getTime(); // Sun 29 Nov, 06:00
const day = (k) => dayString(now + k * 86_400_000);
// Tokens default to ten for each dollar (as cache read), or `tk`.
const row = ({ tk, ...o }) => {
  const r = { h: null, agent: 'claude', where: 'host', box: null, model: 'claude-opus-5-5', sub: false, n: 1, in: 0, out: 0, cr: 0, cw: 0, cost: 1, ...o };
  if (!('cr' in o)) r.cr = tk ?? 10 * (typeof r.cost === 'number' ? r.cost : 1);
  return r;
};

const here = {
  tz: 'Europe/Rome',
  limits: { claude: { at: now - 60_000, fiveHour: null, week: { pct: 40, resets, samples: [], trail: [] } }, codex: { at: now - H, plan: 'pro', primary: { pct: 3, windowMinutes: 10080, resets }, secondary: null, week: { pct: 3, resets, trail: [[now - 3 * H, 2]] }, weeks: [{ resets: resets - 7 * 86_400_000, peak: 55 }] } },
  rows: [
    row({ d: day(0), h: 10, project: '/fixtures/u/a', cost: 30, n: 10 }),
    row({ d: day(0), h: 11, project: '/fixtures/u/b', cost: 10, n: 5, sub: true }),
    row({ d: day(-1), h: 15, project: '/private/tmp/x', cost: 5 }),
    row({ d: day(-1), h: 16, project: '/private/var/folders/y', cost: 5 }),
    row({ d: day(-1), h: 9, agent: 'codex', model: 'gpt-5.1-codex-mini', project: '/fixtures/u/c', cost: null, n: 7, tk: 70, est: true }),
    row({ d: day(-1), h: 12, where: 'container', box: 'proj', project: '/fixtures/u/a', cost: 2 }),
    row({ d: day(-200), project: '/fixtures/u/a', cost: 100, n: 50 }),
  ],
  sessions: [{ d: day(0), agent: 'claude', where: 'host', box: null, project: '/fixtures/u/a', n: 2 }],
  older: { activity: [{ date: '2026-01-01', messageCount: 10, sessionCount: 1 }, { date: '2026-01-02', messageCount: 5, sessionCount: 2 }], tokens: [] },
  // collector v2
  top: [
    { agent: 'claude', sessionId: 's1', project: '/fixtures/u/a', where: 'host', box: null, title: 'Milestone build', first: now - 3 * H, last: now - 2 * H, n: 9, tok: 250, cost: 25, model: 'claude-opus-5-5', sub: 0.7 },
    { agent: 'claude', sessionId: 's2', project: '/fixtures/u/b', where: 'host', box: null, title: null, first: now - 30 * H, last: now - 29 * H, n: 3, tok: 90, cost: 9, model: 'claude-opus-5-5', sub: 0 },
    { agent: 'claude', sessionId: 's3', project: '/fixtures/u/a', where: 'host', box: null, title: 'Old one', first: now - 20 * 86_400_000, last: now - 20 * 86_400_000, n: 3, tok: 400, cost: 40, model: 'claude-opus-5-5', sub: 0 },
  ],
  recent: [
    { agent: 'claude', where: 'host', box: null, project: '/fixtures/u/a', cost15: 2, cost60: 5, n15: 1, n60: 3, tok60: 500, last: now - 5 * 60_000 },
    { agent: 'codex', where: 'host', box: null, project: '/fixtures/u/a', cost15: 0, cost60: 0.5, n15: 0, n60: 2, tok60: 900, last: now - 20 * 60_000, est: true },
    { agent: 'claude', where: 'host', box: null, project: '/fixtures/u/b', cost15: 0, cost60: 1, n15: 0, n60: 1, tok60: 100, last: now - 40 * 60_000 },
  ],
  took: { docker: 'timeout' },
};
const there = {
  tz: 'Etc/UTC',
  limits: { claude: { at: now - 5 * H, fiveHour: { pct: 0, resets: null }, week: { pct: 20, resets, samples: [], trail: [] } }, codex: null },
  rows: [row({ d: day(0), h: 9, project: '/home/u/a', cost: 8 })],
  sessions: [],
};
const data = prepare([{ machine: null, doc: here }, { machine: 'server', doc: there }], now);

test('the freshest limit reading wins, from any machine', () => {
  assert.equal(data.claude.week.pct, 40);
  assert.equal(data.codex.plan, 'pro');
});

test('scratch folders are one project; a name two machines share gets the machine', () => {
  assert.ok(data.projects[SCRATCH_KEY]);
  const as = Object.values(data.projects).filter((p) => p.name === 'a');
  assert.equal(as.length, 2);
  // The dialog names the machine (`far`): it knows what this computer is called, and no name of
  // it is written here.
  assert.deepEqual(as.map((p) => [p.machine, p.dim, p.far]), [[null, '', true], ['server', '', true]]);
});

// The mark beside each project of a name, as [path, folders, machine shown], for rows on machines.
const marks = (...docs) => {
  const d = prepare(docs.map(([machine, ...paths]) => ({ machine, doc: { tz: here.tz, limits: here.limits, sessions: [], rows: paths.map((project) => row({ d: day(0), h: 10, project })) } })), now);
  return Object.values(d.projects).filter((p) => p.key !== SCRATCH_KEY).map((p) => [p.machine, p.path, p.dim, p.far ?? false]);
};

test('two projects of one name: the parent folder where every parent differs', () => {
  assert.deepEqual(marks([null, '/srv/work/app', '/srv/play/app', '/srv/play/site']),
    [[null, '/srv/work/app', 'work', false], [null, '/srv/play/app', 'play', false], [null, '/srv/play/site', '', false]]);
  // Also on two machines: the folders tell them apart, so no machine is named.
  assert.deepEqual(marks([null, '/srv/work/app'], ['server', '/srv/play/app']),
    [[null, '/srv/work/app', 'work', false], ['server', '/srv/play/app', 'play', false]]);
});

test('two projects of one name and one parent on this computer: the folders above, as far as they differ', () => {
  // Issue #27: both were marked "this Mac", on Windows too.
  assert.deepEqual(marks([null, 'C:\\one\\code\\app', 'C:\\two\\code\\app']),
    [[null, 'C:/one/code/app', 'one/code', false], [null, 'C:/two/code/app', 'two/code', false]]);
  assert.deepEqual(marks([null, '/srv/one/code/app', '/srv/two/code/app']),
    [[null, '/srv/one/code/app', 'one/code', false], [null, '/srv/two/code/app', 'two/code', false]]);
  // As few folders as make all of them differ, the same number for each, up to the root or the drive.
  assert.deepEqual(marks([null, '/a/x/y/code/app', '/b/x/y/code/app', '/b/x/z/code/app']).map((m) => m[2]),
    ['a/x/y/code', 'b/x/y/code', 'b/x/z/code']);
  assert.deepEqual(marks([null, '/srv/code/app', '/srv/old/code/app']).map((m) => m[2]), ['srv/code', 'old/code']);
  assert.deepEqual(marks([null, 'C:\\code\\app', 'D:\\code\\app']).map((m) => m[2]), ['C:/code', 'D:/code']);
  // A Windows folder is the same in any case, so "Code" and "code" tell nothing apart.
  assert.deepEqual(marks([null, 'C:\\One\\Code\\app', 'C:\\two\\code\\app']).map((m) => m[2]), ['One/Code', 'two/code']);
  // On macOS and Linux they are two folders.
  assert.deepEqual(marks([null, '/srv/Code/app', '/srv/code/app']).map((m) => m[2]), ['Code', 'code']);
});

test('projects of one name on several machines: the machine, and the folders only where one machine has two', () => {
  assert.deepEqual(marks([null, '/srv/one/code/app', '/srv/two/code/app'], ['server', '/home/u/code/app']), [
    [null, '/srv/one/code/app', 'one/code', true], [null, '/srv/two/code/app', 'two/code', true], ['server', '/home/u/code/app', '', true]]);
  // The same two folders on two machines: neither part alone tells the four apart.
  const four = marks([null, '/srv/one/code/app', '/srv/two/code/app'], ['server', '/srv/one/code/app', '/srv/two/code/app']);
  assert.deepEqual(four.map((m) => [m[0], m[2], m[3]]), [[null, 'one/code', true], [null, 'two/code', true], ['server', 'one/code', true], ['server', 'two/code', true]]);
  assert.equal(new Set(four.map((m) => m[0] + '|' + m[2])).size, 4);
});

test('a folder named "Other folders" beside the scratch row: no mark for the row, and nothing thrown', () => {
  // The scratch row has no path. It was grouped by its name with the folders of that name.
  const d = prepare([
    { machine: null, doc: { tz: here.tz, limits: here.limits, sessions: [], rows: ['/private/tmp/x', '/srv/a/x/Other folders'].map((project) => row({ d: day(0), h: 10, project })) } },
    { machine: 'server', doc: { tz: here.tz, limits: here.limits, sessions: [], rows: [row({ d: day(0), h: 10, project: '/srv/b/x/Other folders' })] } },
  ], now);
  assert.equal(d.projects[SCRATCH_KEY].dim, '');
  assert.deepEqual(Object.values(d.projects).filter((p) => p.key !== SCRATCH_KEY).map((p) => [p.machine, p.dim, p.far]),
    [[null, '', true], ['server', '', true]]);
  // One such folder shares its name with the row alone: it gets its parent, as before.
  const lone = prepare([{ machine: null, doc: { tz: here.tz, limits: here.limits, sessions: [], rows: ['/private/tmp/x', '/srv/a/x/Other folders'].map((project) => row({ d: day(0), h: 10, project })) } }], now);
  assert.equal(lone.projects[SCRATCH_KEY].dim, '');
  assert.equal(lone.projects['\n/srv/a/x/Other folders'].dim, 'x');
  // Without the row a lone folder of that name has nothing to be told apart from.
  assert.deepEqual(marks([null, '/srv/a/x/Other folders', '/srv/a/x/site']).map((m) => m[2]), ['', '']);
});

test('the week: the used band ends at the limit, the even pace runs 0 to 100', () => {
  const w = weekView(data, now);
  assert.equal(w.agent, 'claude');
  assert.equal(w.pts[0][0], '\n/fixtures/u/a');
  assert.ok(Math.abs(w.pts.reduce((a, x) => a + x[1], 0) + w.ptsRest - 40) < 0.05);
  assert.equal(w.none, false);
  const top = w.tops[w.tops.length - 1];
  assert.ok(Math.abs(top[top.length - 1] - 40) < 1e-9);
  assert.equal(w.top[0], '\n/fixtures/u/a'); // 30 + 2 in the container
  assert.equal(w.even[0][1], 0);
  assert.equal(w.even[w.even.length - 1][1], 100);
  assert.equal(w.projection[0][1], 40);
  for (let i = 1; i < w.projection.length; i++) assert.ok(w.projection[i][1] >= w.projection[i - 1][1]);
});

test('no reading: the week says so and still ranks its projects', () => {
  const w = weekView({ ...data, claude: null }, now);
  assert.equal(w.none, true);
  assert.equal(w.top[0], '\n/fixtures/u/a');
});

test('ranges: tokens, dollars, filter, machines, models, subagents', () => {
  const claims = weekView(data, now).top;
  const week = rangeView(data, 'week', null, now, claims);
  assert.equal(week.T, 10 * (30 + 10 + 5 + 5 + 2 + 8) + 70);
  assert.equal(week.cost, 30 + 10 + 5 + 5 + 2 + 8); // Codex's row has no price
  assert.equal(week.est, 0);
  assert.equal(week.n, 10 + 5 + 1 + 1 + 7 + 1 + 1);
  assert.equal(week.sessions, 2);
  assert.equal(week.bars.length, 7);
  assert.equal(week.projects.find((p) => p.key === SCRATCH_KEY).T, 100);
  assert.equal(week.projects[0].key, '\n/fixtures/u/a');
  assert.deepEqual(week.machines.map((m) => [m.m, m.box]), [['', null], ['', 'proj'], ['server', null]]);
  assert.equal(week.machines[1].T, 20);
  // s1 and s2 are in the week: fewer than three, so both, whatever the average.
  assert.deepEqual(week.biggest.map((s) => s.title), ['Milestone build', null]);
  assert.equal(rangeView(data, 'day', null, now, claims).biggest.length, 1);
  assert.equal(rangeView(data, 'week', '\n/fixtures/u/b', now, claims).biggest.length, 1);
  assert.deepEqual([week.cgroup.T, week.xgroup.T, week.cgroup.cost], [600, 70, 60]);
  assert.equal(week.codex[0].name, 'GPT-5.1 Codex Mini');
  assert.equal(week.codex[0].priced, false);
  assert.equal(week.claude[0].priced, true);
  assert.ok(Math.abs(week.claude[0].share + week.codex[0].share - 1) < 1e-9); // one unit, both agents
  assert.ok(week.sparks['\n/fixtures/u/a'].length === 7);
  assert.equal(week.sub, 100 / 670);
  const only = rangeView(data, 'week', '\n/fixtures/u/b', now, claims);
  assert.equal(only.T, 100);
  assert.equal(only.projects.length, week.projects.length); // the list stays whole
  const dayv = rangeView(data, 'day', null, now, claims);
  assert.equal(dayv.bars.length, 24);
  assert.equal(dayv.bars.reduce((a, b) => a + b.v, 0), 10 * (30 + 10 + 8)); // yesterday's rows are before 18:30
});

test('plugin evals: their project\'s rows, one row under their machine in Machines, no Claude transcript', () => {
  const evals = [
    row({ d: day(0), h: 9, where: 'eval', project: '/fixtures/u/a', cost: 3, n: 4 }),
    row({ d: day(-1), h: 9, where: 'eval', project: '/fixtures/u/a', model: 'claude-haiku-5-5', cost: 0.5, n: 0, tk: 0 }), // a judge: cost, no tokens
    row({ d: day(-2), h: 9, where: 'eval', project: '/fixtures/u/evalonly', cost: 2, n: 3, tk: 0 }), // its trace gone: cost only
    row({ d: day(-300), where: 'eval', project: '/fixtures/u/a', cost: 1, n: 1, tk: 0 }),
  ];
  const d = prepare([{ machine: null, doc: { ...here, rows: [...here.rows, ...evals] } }, { machine: 'server', doc: there }], now);
  assert.equal(d.firstClaude, data.firstClaude); // the eval 300 days ago is no transcript
  assert.deepEqual(d.rows.filter((r) => r.ev).length, 4);
  assert.ok(d.rows.filter((r) => !r.ev).length === data.rows.length);
  const week = rangeView(d, 'week', null, now, []);
  const plain = rangeView(data, 'week', null, now, []);
  // After the containers by tokens: the evals' 30 tokens are more than the container's 20.
  assert.deepEqual(week.machines.map((m) => [m.m, m.box]), [['', null], ['', EVAL_BOX], ['', 'proj'], ['server', null]]);
  const ev = week.machines[1];
  assert.deepEqual([ev.T, ev.cost, ev.n], [30, 5.5, 7]);
  assert.deepEqual(week.machines[0], { ...plain.machines[0], share: week.machines[0].share }); // the machine's own folders alone
  assert.equal(week.cost, plain.cost + 5.5);
  const only = week.projects.find((p) => p.key === '\n/fixtures/u/evalonly');
  assert.deepEqual([only.T, only.cost, only.n, only.share], [0, 2, 3, null]);
  assert.ok(!week.claude.some((m) => m.id === 'claude-haiku-5-5')); // no tokens: no model row, its cost in the group
  assert.equal(week.cgroup.cost, plain.cgroup.cost + 5.5);
  const filtered = rangeView(d, 'week', '\n/fixtures/u/evalonly', now, []);
  // A machine with eval runs alone still has its own row, empty, to list them under.
  assert.deepEqual([filtered.T, filtered.cost, filtered.machines.map((m) => [m.box, m.T, m.cost])], [0, 2, [[null, 0, 0], [EVAL_BOX, 0, 2]]]);
  assert.ok(rangeView(d, 'all', null, now, []).bars.length > 0);
  assert.ok(yearView(d, now).steps.length > 0);
});

test('biggest sessions: at or over the average, at least three, at most six', () => {
  const top = [900, 800, 100, 90, 80, 70, 60, 50].map((tok, i) => ({ agent: i === 2 ? 'codex' : 'claude', sessionId: `x${i}`, project: '/fixtures/u/a', title: `S${i}`, first: now - H, last: now - H, n: 1, tok, cost: tok / 100, est: i === 2, sub: 0 }));
  const d = prepare([{ machine: null, doc: { ...here, top } }], now);
  assert.deepEqual(rangeView(d, 'week', null, now, []).biggest.map((s) => s.tok), [900, 800, 100]); // average 268.75
  const even = top.map((x) => ({ ...x, tok: 10 }));
  assert.equal(rangeView(prepare([{ machine: null, doc: { ...here, top: even } }], now), 'week', null, now, []).biggest.length, 6);
  const b = rangeView(d, 'week', null, now, []).biggest[2];
  assert.deepEqual([b.agent, b.est, b.cost], ['codex', 1, 1]); // the estimated part, in dollars
});

test('all: a bar a week past 90 days, and the counts from before the transcripts', () => {
  const all = rangeView(data, 'all', null, now, []);
  assert.equal(all.unit, 'week');
  assert.ok(all.bars.length >= 28 && all.bars.length <= 31);
  assert.equal(all.cost, 160);
  assert.equal(all.T, 1600 + 70);
  assert.deepEqual([all.older.msgs, all.older.sessions], [15, 3]);
});

test('the change is per full day, against as many full days before, only when on record', () => {
  const rows = [row({ d: day(-20), project: '/fixtures/u/a', cost: 1 }), row({ d: day(0), h: 10, project: '/fixtures/u/a', cost: 100 })];
  for (let k = 1; k <= 12; k++) rows.push(row({ d: day(-k), project: '/fixtures/u/a', cost: k <= 6 ? 2 : 1 }));
  const d = prepare([{ machine: null, doc: { ...here, rows } }], now);
  const v = rangeView(d, 'week', null, now, []);
  assert.equal(v.prev.change, 1); // 6 days at 2 against 6 days at 1; today's 100 left out
  const young = prepare([{ machine: null, doc: { ...here, rows: rows.filter((r) => r.d >= day(-8)) } }], now);
  assert.equal(rangeView(young, 'week', null, now, []).prev, null);
  assert.equal(rangeView(d, 'all', null, now, []).prev, null);
});

test('without Claude transcripts the comparison starts from the first non-eval usage record', () => {
  const project = '/work/code/demo';
  const entry = (offset, agent = 'opencode', where = 'host') => row({ agent, project, where, d: day(offset), tk: 20 });
  const compare = rows => {
    const d = prepare([{ machine: null, doc: { rows } }], now);
    return rangeView(d, 'week', null, now, []).prev;
  };
  const recent = [entry(-9), entry(-2), entry(-1)];
  assert.equal(compare(recent), null);
  assert.equal(compare([entry(-20, 'claude', 'eval'), ...recent]), null);
  assert.deepEqual(compare([entry(-20), ...recent]), { value: 20, change: 1 });
  assert.equal(compare([entry(-20), ...recent, entry(0, 'claude')]), null);
});

test('OpenCode adds usage, reported dollars and sessions but leaves each quota and its models alone', () => {
  const p = '/work/code/demo', model = 'shared-model';
  const base = { ...here, limits: { ...here.limits, copilot: { at: now, month: { pct: 8, start: resets - 30 * 86_400_000, resets } } } };
  const extra = {
    rows: [
      row({ agent: 'opencode', project: p, model, d: day(0), h: 12, tk: 80, cost: 4 }),
      row({ agent: 'opencode', project: p, model: 'local', d: day(0), h: 13, tk: 20, cost: null }),
    ],
    sessions: [{ project: p, d: day(0), n: 1 }],
    top: [{ agent: 'opencode', project: p, title: 'Demo', last: now, tok: 100, cost: 4, models: { [model]: [80, 4] } }],
    recent: [{ agent: 'opencode', project: p, model, n60: 1, tok60: 20, cost60: 4, last: now }],
  };
  const doc = { ...base };
  for (const [key, rows] of Object.entries(extra)) doc[key] = [...base[key], ...rows];
  const read = doc => prepare([{ machine: null, doc }], now, { [model]: 'other' }, { [model]: { in: 1, out: 1 } });
  const before = read(base), after = read(doc);
  const quota = ['claude', 'codex', 'copilot'];
  for (const agent of quota) assert.deepEqual(weekView(after, now, agent), weekView(before, now, agent));
  assert.deepEqual(burning(after.recent, 3, quota), burning(before.recent, 3, quota));
  assert.deepEqual(after.models, before.models);
  assert.equal(after.recent.find(r => r.agent === 'opencode').tok60, 20);
  const rv = rangeView(after, 'week', '\n' + p, now, []);
  assert.deepEqual([rv.T, rv.cost, rv.est, rv.sessions], [100, 4, 0, 1]);
  assert.deepEqual([rv.machines[0].T, rv.projects.find(x => x.key === '\n' + p).T, rv.bars.at(-1).v], [100, 100, 100]);
  assert.deepEqual(rv.biggest.map(s => [s.agent, s.title, s.cost]), [['opencode', 'Demo', 4]]);
  const group = rv.byAgent.opencode;
  assert.deepEqual([group.T, group.cost, group.est], [100, 4, 0]);
  assert.deepEqual(group.models.map(m => [m.from, m.id, m.priced]), [['opencode', model, true], ['opencode', 'local', false]]);
  assert.deepEqual([rv.claude, rv.codex, rv.other], [[], [], []]);
  const calendar = yearView(read(extra), now);
  assert.equal(calendar.records.busiest.T, 100);
  assert.equal(calendar.split, null);
});

test('v2 parts: earlier weeks, recent, docker; a v1 document leaves them out', () => {
  const v2 = prepare([{ machine: null, doc: { ...here, limits: { ...here.limits, claude: { ...here.limits.claude, weeks: [{ resets, peak: 40 }, { resets: resets - 7 * 86_400_000, peak: 91 }, { resets: resets - 14 * 86_400_000, peak: 100 }] } } } }], now);
  assert.deepEqual(weekView(v2, now).earlier, [{ resets: resets - 14 * 86_400_000, peak: 100 }, { resets: resets - 7 * 86_400_000, peak: 91 }]);
  assert.deepEqual(weekView(data, now).earlier, []);
  assert.deepEqual(data.recent.map((x) => [x.p, x.agent, x.cost60, x.n60, x.last]), [['\n/fixtures/u/a', 'codex', 0.5, 2, now - 20 * 60_000], ['\n/fixtures/u/a', 'claude', 5, 3, now - 5 * 60_000], ['\n/fixtures/u/b', 'claude', 1, 1, now - 40 * 60_000]]);
  assert.equal(data.hasRecent, true);
  assert.equal(data.docker[''], 'timeout');
  const v1 = prepare([{ machine: null, doc: { ...here, top: undefined, recent: undefined, took: undefined } }], now);
  assert.deepEqual([v1.top, v1.recent, v1.hasRecent], [[], [], false]);
});

test('the used curve passes through the week\'s readings', () => {
  const at1 = new Date(2026, 10, 23, 12).getTime(), at2 = new Date(2026, 10, 24, 9).getTime();
  const rows = [row({ d: day(-1), h: 10, project: '/fixtures/u/a', cost: 10 }), row({ d: day(0), h: 10, project: '/fixtures/u/b', cost: 10 })];
  const claude = { ...here.limits.claude, week: { pct: 40, resets, samples: [], trail: [[at1, 30]] } };
  const w = weekView(prepare([{ machine: null, doc: { ...here, rows, limits: { ...here.limits, claude } } }], now), now);
  const used = (t) => { const last = w.tops[w.tops.length - 1]; const i = w.times.findIndex((x) => x >= t); return last[i]; };
  assert.equal(used(at2), 30); // all of the first day's cost is the rise to the reading
  assert.equal(w.tops[w.tops.length - 1].at(-1), 40);
  assert.deepEqual(w.readings.map((r) => r[1]), [30, 40]);
  assert.deepEqual(w.points.map(Math.round), [20, 20, 0]);
  // Without readings: as before, the cost scaled to today's reading.
  const plain = weekView(prepare([{ machine: null, doc: { ...here, rows } }], now), now);
  assert.equal(plain.tops[plain.tops.length - 1].at(-1), 40);
});

test('a reset inside the week: the curve holds until it, falls to the lower reading and rises again', () => {
  const at1 = new Date(2026, 10, 23, 12).getTime(), at2 = new Date(2026, 10, 24, 9).getTime();
  const rows = [row({ d: day(-1), h: 10, project: '/fixtures/u/a', cost: 10 }), row({ d: day(0), h: 10, project: '/fixtures/u/b', cost: 10 })];
  const claude = { ...here.limits.claude, week: { pct: 35, resets, samples: [], trail: [[at1, 30], [at2, 10]], restarts: [[at2, 30]] } };
  const w = weekView(prepare([{ machine: null, doc: { ...here, rows, limits: { ...here.limits, claude } } }], now), now);
  const top = w.tops[w.tops.length - 1];
  const used = (t) => top[w.times.findIndex((x) => x >= t)];
  assert.equal(used(at2 - H), 30); // held
  assert.equal(used(at2 + H), 10); // fallen
  assert.equal(top.at(-1), 35); // and risen with the second day's cost
  assert.deepEqual(w.readings.map((r) => r[1]), [30, 30, 10, 35]);
  // The bands still add up to the curve: none is above it, none under zero.
  for (const band of w.tops) band.forEach((v, i) => assert.ok(v >= 0 && v <= top[i] + 1e-9, `band ${v} at ${i}`));
  assert.equal(Math.round(w.points.reduce((a, x) => a + x, 0)), 35);
  // Without the restart, the same trail only rises: the lower reading is a stale one.
  const flat = weekView(prepare([{ machine: null, doc: { ...here, rows, limits: { ...here.limits, claude: { ...claude, week: { ...claude.week, restarts: [] } } } } }], now), now);
  assert.equal(flat.readings.every((r, i, a) => i === 0 || r[1] >= a[i - 1][1]), true);
});

test('the home folder and folders holding projects join "Other folders"', () => {
  const rows = [row({ d: day(0), h: 10, project: '/fixtures/u', cost: 3 }), row({ d: day(0), h: 10, project: '/fixtures/workspace', cost: 4 }),
    row({ d: day(0), h: 10, project: '/fixtures/workspace/app', cost: 5 }), row({ d: day(0), h: 10, project: '/fixtures/workspace/site', cost: 1 }),
    row({ d: day(0), h: 10, project: '/fixtures/workspace/app/plugin', cost: 2 })];
  const d = prepare([{ machine: null, doc: { ...here, rows } }], now);
  assert.equal(d.projects[SCRATCH_KEY].name, 'Other folders');
  assert.ok(!d.projects['\n/fixtures/u'] && !d.projects['\n/fixtures/workspace']);
  // A project with one project inside it stays a project, and so does the one inside.
  assert.ok(d.projects['\n/fixtures/workspace/app'] && d.projects['\n/fixtures/workspace/app/plugin']);
  assert.equal(rangeView(d, 'week', null, now, []).projects.find((p) => p.key === SCRATCH_KEY).cost, 7);
});

test('Windows paths: projects by folder; the drive\'s root, C:/Users/<name>, Temp and Windows join "Other folders"', () => {
  const rows = [row({ d: day(0), h: 10, project: 'C:\\Users\\u', cost: 1 }), row({ d: day(0), h: 10, project: 'C:\\work', cost: 2 }),
    row({ d: day(0), h: 10, project: 'C:\\work\\app', cost: 3 }), row({ d: day(0), h: 10, project: 'C:\\Users\\u\\Documents\\site', cost: 4 }),
    row({ d: day(0), h: 10, project: 'C:\\Users\\u\\AppData\\Local\\Temp\\x', cost: 5 }), row({ d: day(0), h: 10, project: 'C:\\Windows\\System32', cost: 6 }),
    row({ d: day(0), h: 10, project: 'D:\\', cost: 7 }), row({ d: day(0), h: 10, project: 'D:\\app', cost: 8 })];
  const d = prepare([{ machine: null, doc: { ...here, rows } }], now);
  assert.equal(d.projects['\nc:/work/app'].name, 'app');
  assert.equal(d.projects['\nc:/work/app'].path, 'C:/work/app');
  assert.equal(d.projects['\nc:/users/u/documents/site'].name, 'site');
  assert.equal(d.projects['\nc:/users/u/documents/site'].parent, 'Documents');
  // Right under a drive is a project, as /Volumes/Ext/app is on a Mac; so is a folder holding one project.
  assert.equal(d.projects['\nd:/app'].name, 'app');
  assert.equal(d.projects['\nc:/work'].name, 'work');
  assert.ok(!d.projects['\nc:/users/u'] && !d.projects['\nd:/']);
  assert.equal(rangeView(d, 'week', null, now, []).projects.find((p) => p.key === SCRATCH_KEY).cost, 19);
});

test('Windows paths: one folder in two letter cases is one project, named as first seen', () => {
  const rows = [row({ d: day(0), h: 10, project: 'C:\\Users\\u\\code\\app', cost: 1 }), row({ d: day(0), h: 11, project: 'c:\\users\\u\\Code\\App', cost: 2 }),
    row({ d: day(0), h: 12, project: 'c:/Users/u/code/app', cost: 4 })];
  const d = prepare([{ machine: null, doc: { ...here, rows } }], now);
  const keys = Object.keys(d.projects).filter((k) => /^\n[a-z]:/i.test(k));
  assert.deepEqual(keys, ['\nc:/users/u/code/app']);
  assert.equal(d.projects[keys[0]].name, 'app');
  assert.equal(rangeView(d, 'week', null, now, []).projects.find((p) => p.key === keys[0]).cost, 7);
});

test('macOS and Linux paths keep their backslashes and their case', () => {
  const rows = [row({ d: day(0), h: 10, project: '/home/u/code/my\\app', cost: 1 }), row({ d: day(0), h: 10, project: '/home/u/code/My\\App', cost: 2 })];
  const d = prepare([{ machine: null, doc: { ...here, rows } }], now);
  assert.equal(d.projects['\n/home/u/code/my\\app'].name, 'my\\app');
  assert.equal(d.projects['\n/home/u/code/My\\App'].name, 'My\\App');
  assert.ok(!d.projects['\n/home/u/code/my/app'] && !d.projects['\n/home/u/code/app']);
});

test('the colors: the limits\' claims first, then the range\'s own biggest, six at most', () => {
  const v = rangeView(data, 'month', null, now, ['\n/fixtures/u/b']);
  assert.equal(v.segKeys[0], '\n/fixtures/u/b');
  assert.ok(v.segKeys.includes('\n/fixtures/u/a'));
  assert.equal(v.bars[0].segs.length, v.segKeys.length + 1);
  const many = rangeView(data, 'month', null, now, ['k1', 'k2', 'k3', 'k4', 'k5']);
  assert.deepEqual(many.segKeys, ['k1', 'k2', 'k3', 'k4', 'k5', '\n/fixtures/u/a']);
  assert.equal(rangeView(data, 'month', null, now, ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7']).segKeys.length, 6);
});

test('Codex\'s earlier weeks: a week cut short by the next window is marked, a gap is not', () => {
  const D = 86_400_000;
  // Newest first: 2 days cut off by the current window; a whole week; 10 idle days; cut by 5 days.
  const weeks = [{ resets: resets - 5 * D, peak: 13 }, { resets: resets - 12 * D, peak: 100 }, { resets: resets - 29 * D, peak: 4 }, { resets: resets - 31 * D, peak: 7 }];
  const d = prepare([{ machine: null, doc: { ...here, limits: { ...here.limits, codex: { ...here.limits.codex, weeks } } } }], now);
  assert.deepEqual(weekView(d, now, 'codex').earlier, [
    { resets: resets - 31 * D, peak: 7, ended: resets - 36 * D },
    { resets: resets - 29 * D, peak: 4 },
    { resets: resets - 12 * D, peak: 100 },
    { resets: resets - 5 * D, peak: 13, ended: resets - 7 * D },
  ]);
});

test('earlier weeks as drawn: a week without a record keeps an empty place', () => {
  const D = 86_400_000, W = 7 * D;
  const week = (n, peak) => ({ resets: resets - n * W, peak });
  const none = (n) => ({ resets: resets - n * W, none: true });
  assert.deepEqual(weekSlots({ end: resets, earlier: [week(2, 80), week(1, 40)] }), [week(2, 80), week(1, 40)]);
  // Between two weeks, and before the current one. A reset a few seconds off is the same week.
  assert.deepEqual(weekSlots({ end: resets, earlier: [week(5, 100), week(2, 30)] }), [week(5, 100), none(4), none(3), week(2, 30), none(1)]);
  const near = { resets: resets - 2 * W + 4000, peak: 30 };
  assert.deepEqual(weekSlots({ end: resets, earlier: [near] }), [near, none(1)]);
  // The last window ended without a new reading: weeks are counted from it.
  assert.deepEqual(weekSlots({ none: true, stale: resets, earlier: [week(3, 9)] }), [week(3, 9), none(2), none(1)]);
  assert.deepEqual(weekSlots({ none: true, stale: null, earlier: [week(3, 9)] }), [week(3, 9)]);
  // Six places at most, and none before the oldest week with a record.
  assert.deepEqual(weekSlots({ end: resets, earlier: [week(8, 70), week(3, 20)] }), [week(3, 20), none(2), none(1)]);
  assert.deepEqual(weekSlots({ end: resets, earlier: [week(60, 70)] }), []);
  assert.deepEqual(weekSlots(undefined), []);
  // Codex: ten idle days hold one whole week, three idle days none, a window cut short none.
  const codex = [{ resets: resets - 27 * D, peak: 7 }, { resets: resets - 10 * D, peak: 50 }, { resets: resets - 5 * D, peak: 13, ended: resets - W }];
  assert.deepEqual(weekSlots({ end: resets, earlier: codex }), [codex[0], { resets: resets - 17 * D, none: true }, codex[1], codex[2]]);
  assert.equal(weekSlots({ end: resets, earlier: [{ resets: resets - 10 * D, peak: 50 }] }).length, 1);
});

test('Codex\'s week: its own trail, its estimate as the weight, its earlier weeks', () => {
  const rows = [
    row({ d: day(0), h: 10, agent: 'codex', model: 'gpt-5.5', project: '/fixtures/u/c', cost: 4, est: true, tk: 4000 }),
    row({ d: day(0), h: 11, agent: 'codex', model: 'gpt-5.5', project: '/fixtures/u/d', cost: 1, est: true, tk: 9000 }),
    row({ d: day(0), h: 10, project: '/fixtures/u/a', cost: 50 }),
  ];
  const d = prepare([{ machine: null, doc: { ...here, rows } }], now);
  const w = weekView(d, now, 'codex');
  assert.equal(w.agent, 'codex');
  assert.equal(w.none, false);
  assert.deepEqual(w.top, ['\n/fixtures/u/c', '\n/fixtures/u/d']); // by estimated cost, not tokens
  assert.deepEqual(w.pts.map((x) => x[1]), [2.4, 0.6]);
  assert.deepEqual(w.readings.map((r) => r[1]), [2, 3]);
  assert.deepEqual([w.cost, w.tok, w.est], [5, 13000, 5]);
  assert.deepEqual(w.earlier, [{ resets: resets - 7 * 86_400_000, peak: 55 }]);
  assert.equal(weekView(d, now, 'claude').top[0], '\n/fixtures/u/a');
  // No cost at all: by tokens.
  const free = prepare([{ machine: null, doc: { ...here, rows: rows.map((r) => ({ ...r, cost: null })) } }], now);
  assert.deepEqual(weekView(free, now, 'codex').top, ['\n/fixtures/u/d', '\n/fixtures/u/c']);
  assert.equal(weekView({ ...d, codex: null }, now, 'codex').none, true);
});

test('recent: one entry a project and agent, merged across machines and into Other folders', () => {
  const a = data.recent.filter((x) => x.p === '\n/fixtures/u/a');
  assert.deepEqual(a.map((x) => [x.agent, x.tok60, x.cost60, x.est]), [['codex', 900, 0.5, true], ['claude', 500, 5, false]]);
  // Two machines' entries of one project and agent are one; a home folder joins Other folders.
  const more = { ...here, recent: [...here.recent,
    { agent: 'claude', where: 'container', box: 'proj', project: '/fixtures/u/a', cost15: 0, cost60: 2, n15: 0, n60: 1, tok60: 300, last: now - 2 * 60_000 },
    { agent: 'claude', where: 'host', box: null, project: '/fixtures/u', cost60: 1, n60: 1, tok60: 50, last: now - 60_000 }] };
  const d = prepare([{ machine: null, doc: more }], now);
  const ca = d.recent.find((x) => x.p === '\n/fixtures/u/a' && x.agent === 'claude');
  assert.deepEqual([ca.tok60, ca.cost60, ca.n60, ca.last], [800, 7, 4, now - 2 * 60_000]);
  assert.ok(d.recent.some((x) => x.p === SCRATCH_KEY && x.agent === 'claude' && x.tok60 === 50));
});

test('other models: tokens everywhere, no dollars without a price, out of the weekly limit and Burning now; the person\'s rules win', () => {
  const doc = {
    ...here,
    other: { claude: ['qwen4:35b'], codex: [] },
    rows: [
      row({ d: day(0), h: 10, project: '/fixtures/u/a', cost: 3 }),
      row({ d: day(0), h: 11, project: '/fixtures/u/a', model: 'qwen4:35b', cost: 0.11, tk: 2000 }),
      row({ d: day(0), h: 12, project: '/fixtures/u/b', model: 'gw-model', cost: 0.5, tk: 500 }),
      row({ d: day(-1), h: 9, agent: 'codex', model: 'gpt-oss:20b', project: '/fixtures/u/c', cost: null, tk: 70, est: true }),
    ],
    top: [
      { agent: 'claude', sessionId: 'l1', project: '/fixtures/u/a', where: 'host', box: null, title: 'On Ollama', first: now - 3 * H, last: now - 2 * H, n: 4, tok: 2030, cost: 3.11, model: 'claude-opus-5-5', sub: 0, models: { 'claude-opus-5-5': [30, 3], 'qwen4:35b': [2000, 0.11] } },
    ],
    recent: [
      { agent: 'claude', where: 'host', box: null, project: '/fixtures/u/a', model: 'claude-opus-5-5', cost15: 1, cost60: 3, n15: 1, n60: 1, tok60: 30, last: now - 5 * 60_000 },
      { agent: 'claude', where: 'host', box: null, project: '/fixtures/u/a', model: 'qwen4:35b', cost15: 0.11, cost60: 0.11, n15: 2, n60: 2, tok60: 2000, last: now - 2 * 60_000 },
      { agent: 'claude', where: 'host', box: null, project: '/fixtures/u/d', model: 'qwen4:35b', cost15: 0.1, cost60: 0.1, n15: 1, n60: 1, tok60: 900, last: now - 60_000 },
    ],
  };
  const d = prepare([{ machine: null, doc }], now);
  const rv = rangeView(d, 'week', null, now, []);
  // Every token counts; the made-up dollars don't.
  assert.equal(rv.T, 30 + 2000 + 500 + 70);
  assert.equal(rv.cost, 3.5);
  assert.deepEqual(rv.other.map((m) => [m.id, m.name, m.T, m.cost, m.priced, m.from]), [['qwen4:35b', 'qwen4:35b', 2000, 0, false, 'claude']]);
  assert.deepEqual(rv.ogroup, { T: 2000, cost: 0, est: 0 });
  assert.deepEqual(rv.claude.map((m) => m.id), ['gw-model', 'claude-opus-5-5']);
  // The weekly limit is the agent's: its points are put on Claude's own rows.
  assert.equal(weekView(d, now, 'claude').tok, 530);
  // Burning now: Claude's lists its own models only, and a project only other models ran has none.
  const b = burning(d.recent, 3);
  assert.deepEqual(b.claude.rows.map((x) => [x.p, x.tok60, x.cost60]), [['\n/fixtures/u/a', 30, 3]]);
  assert.ok(d.recent.some((x) => x.agent === 'other' && x.p === '\n/fixtures/u/d'));
  // A session mostly on an other model is other, and its cost is what the rest cost.
  assert.deepEqual(d.top.map((s) => [s.agent, s.from, s.cost, s.est]), [['other', 'claude', 3, 0]]);
  // Settings: every model each agent ran, with what the collector said.
  assert.deepEqual(d.models.map((m) => [m.agent, m.model, m.auto]), [['claude', 'qwen4:35b', true], ['claude', 'gw-model', false], ['claude', 'claude-opus-5-5', false], ['codex', 'gpt-oss:20b', false]]);

  // The person's rules: a gateway's model is other, Ollama's under a pattern is its agent's; a
  // model's own name wins over a pattern.
  const ruled = prepare([{ machine: null, doc }], now, { 'gw-*': 'other', 'qwen*': 'agent', 'gpt-oss:20b': 'other', 'gpt-*': 'agent' });
  const rr = rangeView(ruled, 'week', null, now, []);
  assert.deepEqual(rr.other.map((m) => [m.id, m.from]), [['gw-model', 'claude'], ['gpt-oss:20b', 'codex']]);
  // One name, other through both agents: a row for each, each with its own tokens.
  const both = { ...doc, other: { claude: ['qwen4:35b'], codex: ['qwen4:35b'] }, rows: [...doc.rows, row({ d: day(0), h: 9, agent: 'codex', model: 'qwen4:35b', project: '/fixtures/u/c', cost: null, tk: 300, est: true })] };
  const rb = rangeView(prepare([{ machine: null, doc: both }], now), 'week', null, now, []);
  assert.deepEqual(rb.other.map((m) => [m.id, m.from, m.T]), [['qwen4:35b', 'claude', 2000], ['qwen4:35b', 'codex', 300]]);
  assert.equal(rb.ogroup.T, 2300);
  assert.ok(rr.claude.some((m) => m.id === 'qwen4:35b' && m.cost === 0.11));
  assert.deepEqual(ruled.top.map((s) => s.agent), ['claude']);
});

test('other models: a price puts estimated dollars on their tokens, in the totals and never in a limit', () => {
  const M = 1_000_000;
  const doc = {
    ...here,
    other: { claude: ['deepseek-chat'], codex: ['glm-5'] },
    rows: [
      row({ d: day(0), h: 10, project: '/fixtures/u/a', cost: 3 }),
      // Claude Code's made-up cost, 40, is never shown.
      row({ d: day(0), h: 11, project: '/fixtures/u/a', model: 'deepseek-chat', cost: 40, in: M, out: 0.5 * M, cw: 0.1 * M, cr: 2 * M }),
      row({ d: day(0), h: 12, agent: 'codex', project: '/fixtures/u/a', model: 'glm-5', cost: null, est: true, in: M, out: M, cr: M }),
    ],
    top: [
      { agent: 'claude', sessionId: 'd1', project: '/fixtures/u/a', where: 'host', box: null, title: 'On DeepSeek', first: now - 3 * H, last: now - 2 * H, n: 4, tok: 3.6 * M + 30, cost: 43, model: 'deepseek-chat', sub: 0,
        models: { 'claude-opus-5-5': [30, 3, 0, 0, 0, 30], 'deepseek-chat': [3.6 * M, 40, M, 0.5 * M, 0.1 * M, 2 * M] } },
    ],
    recent: [],
  };
  const docs = [{ machine: null, doc }];
  // Input and cache write at the input price, cache read at the cached one, output at its own.
  // A price for a model that is not other changes nothing; glm-5 has none.
  const prices = { 'deepseek-*': { in: 0.5, out: 2, cached: 0.05 }, 'claude-*': { in: 100, out: 100 } };
  const d = prepare(docs, now, {}, prices);
  const rv = rangeView(d, 'week', null, now, []);
  assert.deepEqual([rv.cost, rv.est], [4.65, 1.65]);
  assert.deepEqual(rv.other.map((m) => [m.id, m.cost, m.est, m.priced, m.from]), [['deepseek-chat', 1.65, 1.65, true, 'claude'], ['glm-5', 0, 0, false, 'codex']]);
  assert.deepEqual(rv.ogroup, { T: 6.6 * M, cost: 1.65, est: 1.65 });
  assert.deepEqual([rv.cgroup.cost, rv.cgroup.est], [3, 0]);
  assert.equal(weekView(d, now, 'claude').tok, 30);
  // The session: Claude Code's 40 out, the price's 1.65 in, and that part is the estimate.
  assert.deepEqual(d.top.map((s) => [s.agent, s.cost, s.est]), [['other', 4.65, 1.65]]);
  // Without a cached price, a cache read costs as input. A model's own name wins over a pattern.
  const flat = prepare(docs, now, {}, { 'deepseek-*': { in: 9, out: 9 }, 'DeepSeek-Chat': { in: 0.5, out: 2 } });
  assert.equal(rangeView(flat, 'week', null, now, []).other[0].cost, 2.55);
  // A session of a collector that printed no kinds (the first build of this) has no dollars to add.
  const old = { ...doc, top: [{ ...doc.top[0], models: { 'claude-opus-5-5': [30, 3], 'deepseek-chat': [3.6 * M, 40] } }] };
  assert.deepEqual(prepare([{ machine: null, doc: old }], now, {}, prices).top.map((s) => [s.cost, s.est]), [[3, 0]]);
  // Counted as its agent's by the person, the model keeps the collector's cost and no price applies.
  const mine = rangeView(prepare(docs, now, { 'deepseek-chat': 'agent' }, prices), 'week', null, now, []);
  assert.deepEqual([mine.cost, mine.other.map((m) => m.id)], [43, ['glm-5']]);
});

test('model rules and prices: a model\'s name, then the most specific pattern, in any case', async () => {
  const { ruleFor, isOther, cleanRules, cleanPrices, priceFor, priceOf, rulesSig } = await import('./model-rules.js');
  const rules = cleanRules({ 'Qwen*': 'other', 'qwen4*': 'agent', 'qwen4:35b': 'other', '*': 'other', ' ': 'agent', 'x': 'free', 'y': 'local', 'a.b*': 'other' });
  assert.deepEqual(Object.keys(rules), ['Qwen*', 'qwen4*', 'qwen4:35b', 'a.b*']);
  assert.deepEqual(ruleFor(rules, 'QWEN4:35B'), { key: 'qwen4:35b', as: 'other' });
  assert.deepEqual(ruleFor(rules, 'qwen4:7b'), { key: 'qwen4*', as: 'agent' });
  assert.deepEqual(ruleFor(rules, 'qwen3'), { key: 'Qwen*', as: 'other' });
  assert.equal(ruleFor(rules, 'axb'), null); // a dot is a dot
  // Two patterns of one length match: the first in code-point order wins, however they were
  // written, so the signature (sorted) says which.
  const tie = (o) => ruleFor(cleanRules(o), 'qwen-chat');
  assert.deepEqual(tie({ 'qwen*': 'other', '*chat': 'agent' }), { key: '*chat', as: 'agent' });
  assert.deepEqual(tie({ '*chat': 'agent', 'qwen*': 'other' }), { key: '*chat', as: 'agent' });
  assert.equal(isOther(rules, 'llama', true), true);
  assert.equal(isOther(rules, 'qwen4:7b', true), false);

  // A price needs input and output, each a number from zero up; cached is optional.
  const prices = cleanPrices({ 'deepseek-*': { in: 0.28, out: 0.42, cached: 0.028 }, 'glm-5': { in: 1, out: 2, cached: 'x' }, 'free': { in: 0, out: 0 },
    '*': { in: 1, out: 1 }, 'half': { in: 1 }, 'neg': { in: -1, out: 1 }, 'text': '1/2', 'nan': { in: NaN, out: 1 } });
  assert.deepEqual(prices, { 'deepseek-*': { in: 0.28, out: 0.42, cached: 0.028 }, 'glm-5': { in: 1, out: 2 }, 'free': { in: 0, out: 0 } });
  assert.deepEqual(priceFor(prices, 'DeepSeek-Chat'), { key: 'deepseek-*', in: 0.28, out: 0.42, cached: 0.028 });
  assert.equal(priceFor(prices, 'qwen3'), null);
  // [input, output, cache write, cache read], per million.
  assert.equal(priceOf({ in: 1, out: 10, cached: 0.1 }, [1e6, 2e6, 3e6, 4e6]), 1 + 20 + 3 + 0.4);
  assert.equal(priceOf({ in: 1, out: 10 }, [1e6, 2e6, 3e6, 4e6]), 1 + 20 + 3 + 4);
  assert.equal(priceOf({ in: 1, out: 10 }, [1e6]), 1);
  // What a snapshot was reduced under: neither is "[]", and a price changes it.
  assert.equal(rulesSig({}, {}), '[]');
  assert.equal(rulesSig({ b: 'other', a: 'agent' }), rulesSig({ a: 'agent', b: 'other' }));
  assert.notEqual(rulesSig(rules, prices), rulesSig(rules, { ...prices, free: { in: 0, out: 1 } }));
  assert.notEqual(rulesSig(rules, prices), rulesSig(rules));
});

test('burning: each agent its own first rows, the rest counted', () => {
  const b = burning(data.recent, 1);
  assert.deepEqual(b.claude.rows.map((x) => x.p), ['\n/fixtures/u/a']);
  assert.deepEqual([b.claude.more, b.claude.moreTok], [1, 100]);
  assert.deepEqual(b.codex.rows.map((x) => [x.p, x.tok60]), [['\n/fixtures/u/a', 900]]);
  assert.deepEqual([b.codex.more, b.codex.moreTok], [0, 0]);
  assert.deepEqual(burning([], 3).claude, { rows: [], more: 0, moreTok: 0 });
});

test('the year: 53 weeks to this one, days ranked within their kind, the gap named', () => {
  const y = yearView(data, now);
  assert.equal(y.steps.length, 53 * 7);
  const todayIndex = Math.round((new Date(2026, 10, 24).getTime() - y.first) / 86_400_000);
  assert.ok(y.steps[todayIndex] >= 1);
  assert.equal(y.steps[todayIndex + 1], -1); // Wednesday: to come
  assert.ok(y.months.length >= 12);
  assert.equal(new Date(y.first).getDay(), 1);
  const gap = prepare([{ machine: null, doc: { ...here, rows: here.rows.filter((r) => r.d >= day(-1)), older: { activity: [{ date: dayString(now - 12 * 86_400_000), messageCount: 9, sessionCount: 1 }] } } }], now);
  const g = yearView(gap, now);
  assert.equal(g.caption, "Before 23 Nov: Claude Code's message counts. 13\u201322 Nov: no record.");
  assert.equal(g.split, Math.floor(Math.round((new Date(2026, 10, 23).getTime() - g.first) / 86_400_000) / 7));
});

test('the year\'s records: the busiest day, active days, the longest streak', () => {
  const rows = [3, 2, 1, 6, 7].map((k, i) => row({ d: day(-k), project: '/fixtures/u/a', cost: [5, 1, 2, 9, 1][i] }));
  rows.push(row({ d: day(0), h: 9, project: '/fixtures/u/a', cost: 1 }));
  const y = yearView(prepare([{ machine: null, doc: { ...here, rows, older: { activity: [] } } }], now), now);
  assert.deepEqual(y.records.busiest, { day: new Date(2026, 10, 18).getTime(), T: 90 });
  assert.deepEqual([y.records.active, y.records.days, y.records.streak], [6, 8, 4]);
  const i = Math.round((new Date(2026, 10, 21).getTime() - y.first) / 86_400_000);
  assert.deepEqual(y.vals[i], [50, 5, 0]);
});

test('tokens: input, output, cache write, cache read, for the range, a bar, a project and each agent', () => {
  const doc = { ...here, rows: [
    row({ d: day(0), h: 10, project: '/fixtures/u/a', in: 10, out: 20, cw: 30, cr: 400 }),
    row({ d: day(0), h: 11, project: '/fixtures/u/b', agent: 'codex', cost: null, in: 5, out: 6, cw: 0, cr: 70 }),
  ] };
  const d = prepare([{ machine: null, doc }], now);
  const v = rangeView(d, 'week', null, now, []);
  assert.deepEqual(v.tokens, [15, 26, 30, 470]);
  assert.deepEqual([v.cgroup.T, v.xgroup.T], [460, 81]);
  assert.deepEqual(v.bars[6].tok, [15, 26, 30, 470]);
  assert.deepEqual(v.projects.find((p) => p.key === '\n/fixtures/u/b').tok, [5, 6, 0, 70]);
  assert.deepEqual(rangeView(d, 'week', '\n/fixtures/u/a', now, []).tokens, [10, 20, 30, 400]);
});

test('model names', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5');
  assert.equal(modelName('claude-3-5-sonnet-20241022'), 'Sonnet 3.5');
  assert.equal(modelName('gpt-6.1-sol'), 'GPT-6.1 Sol');
  assert.equal(modelName('codex-auto-review'), 'Codex Auto Review');
  assert.equal(modelName('unknown'), 'Unknown model');
});

test('tokens: a value that rounds to 1000 of a unit is said in the next one', () => {
  assert.deepEqual([999, 999.6, 1500, 9_960, 999_400, 999_500, 5_120_000, 999_499_999, 999_500_000, 1_000_000_000, 1.25e12].map(tokens),
    ['999', '1k', '1.5k', '10k', '999k', '1M', '5.1M', '999M', '1B', '1B', '1.3T']);
});

test('weekSpan: the days of a weekly window', () => {
  assert.equal(weekSpan(new Date(2026, 10, 16, 6, 0).getTime()), '9–15 Nov');
  assert.equal(weekSpan(new Date(2026, 11, 7, 6, 0).getTime()), '30 Nov – 6 Dec');
  // Cut short: it ends on the day it stopped.
  assert.equal(weekSpan(new Date(2026, 10, 29, 16, 0).getTime(), new Date(2026, 10, 28, 22, 0).getTime()), '22–28 Nov');
  assert.equal(weekSpan(new Date(2026, 11, 9, 8, 0).getTime(), new Date(2026, 11, 3, 8, 0).getTime()), '2–3 Dec');
});
