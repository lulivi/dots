// GitHub Copilot CLI (issue #42): the collector's reader of ~/.copilot/session-state, its monthly
// limit, the agent switches, and what reduce.js, limits.js and pace.js make of it. The sessions
// are made up here, as Copilot CLI 1.0 writes them: <session>/events.jsonl, one event a line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepare, weekView, rangeView, burning, modelName, RANGES } from './reduce.js';
import { widgetRows, widgetForecast, verdict, limitBlock } from './limits.js';
import { pace, usableMsBetween, MONTH_MAX_DAYS, WEEK_MS, USABLE_DAY_MS } from './pace.js';
import { AGENTS, AGENT_IDS, QUOTA_AGENT_IDS, hasQuota, usesOtherRules, agentOn, agentsOn, agentKey } from './usage-agents.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'collect.mjs');
// The collector runs in this process's time zone, so its hours are the reducer's.
const NOW = Date.parse('2026-11-24T12:00:00Z');
const HAS_RG = spawnSync('rg', ['--version']).status === 0;
const RESETS = Date.parse('2026-12-01T00:00:00Z');
const START = Date.parse('2026-11-01T00:00:00Z');
const OLD_RESETS = Date.parse('2026-11-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const H = 3_600_000, MIN = 60_000, DAY = 86_400_000;

const jl = (...objs) => objs.map((o) => JSON.stringify(o)).join('\n') + '\n';
function put(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

let n = 0;
const ev = (type, ts, data) => ({ type, data, id: `ev-${++n}`, timestamp: iso(ts), parentId: null });
const start = (ts, cwd) => ev('session.start', ts, { sessionId: 's', copilotVersion: '1.0.121', context: { cwd, gitRoot: cwd, branch: 'main' } });
const resume = (ts, cwd) => ev('session.resume', ts, { resumeTime: iso(ts), context: { cwd, gitRoot: cwd } });
// A model call: inputTokens counts the cache's reads and writes, outputTokens the reasoning.
// `cost` is the model's multiplier. t.aiu: what the call was charged in AI Credits (issue #53),
// written as copilotUsage.totalNanoAiu, a billionth each; without it the record carries none.
function call(ts, usageId, model, t, extra = {}) {
  return ev('session.usage_record', ts, { usage: {
    model, inputTokens: t.in + (t.cr ?? 0) + (t.cw ?? 0), outputTokens: t.out, cacheReadTokens: t.cr ?? 0, cacheWriteTokens: t.cw ?? 0,
    reasoningTokens: Math.floor(t.out / 3), cost: t.cost ?? 1, isByok: false, initiator: 'user',
    accounting: { sourceSessionId: 's', sequence: 1, usageId }, ...(t.aiu == null ? {} : { copilotUsage: { totalNanoAiu: Math.round(t.aiu * 1e9) } }), ...extra,
  } });
}
const quota = (pct, over = {}) => ({
  isUnlimitedEntitlement: false, entitlementRequests: 300, usedRequests: Math.round(pct * 3), usageAllowedWithExhaustedQuota: true,
  overage: 0, overageAllowedWithExhaustedQuota: true, remainingPercentage: Math.round((100 - pct) * 10) / 10, resetDate: iso(RESETS), ...over,
});
// The quota snapshot comes with a model call's whole request: a line of about 100 KB (`big`),
// whose last timestamp is its own.
function snapshot(ts, q, big = true) {
  const unlimited = { isUnlimitedEntitlement: true, entitlementRequests: -1, usedRequests: 0, remainingPercentage: 100, resetDate: q.resetDate };
  return ev('model.model_call_success', ts, {
    ...(big ? { request: { messages: [{ role: 'user', content: 'x'.repeat(90_000), timestamp: iso(ts - DAY) }] } } : {}),
    quotaSnapshots: { chat: unlimited, completions: unlimited, premium_interactions: q },
  });
}

// A home with Claude, Codex and Copilot sessions. P(x): a project folder, never read (and not
// under the temporary folder, whose projects the dialog sums as "Other folders").
function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-'));
  const P = (x) => `/work/code/${x}`;
  // Claude: one session in alpha, today.
  const cdir = path.join(home, '.claude', 'projects', 'alpha');
  const asst = (id, ts, u) => ({ type: 'assistant', cwd: P('alpha'), sessionId: 'c1', timestamp: iso(ts),
    message: { id, model: 'claude-opus-5-5', usage: { input_tokens: u[0], output_tokens: u[1], cache_read_input_tokens: u[2], cache_creation_input_tokens: u[3] } } });
  put(path.join(cdir, 'c1.jsonl'), jl(asst('m1', NOW - 50 * MIN, [10, 500, 9000, 400]), asst('m2', NOW - 40 * MIN, [5, 300, 9500, 200]),
    { type: 'cost-state', sessionId: 'c1', totalCostUSD: 0.5, startTime: NOW - H, modelUsage: { 'claude-opus-5-5': { inputTokens: 15, outputTokens: 800, cacheReadInputTokens: 18500, cacheCreationInputTokens: 600, costUSD: 0.5 } } }));
  put(path.join(home, '.claude', 'statusline', '.usage-cache.json'), JSON.stringify({ sevenDay: 40, sevenDayResets: iso(NOW + 3 * DAY) }));
  // Codex: one session in beta, today.
  const rl = { primary: { used_percent: 30, window_minutes: 10080, resets_at: Math.round((NOW + 4 * DAY) / 1000) }, secondary: null, plan_type: 'pro' };
  const tc = (ts, total, last) => ({ timestamp: iso(ts), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total }, last_token_usage: last }, rate_limits: rl } });
  put(path.join(home, '.codex', 'sessions', '2026', '11', '24', 'rollout-x1.jsonl'), jl(
    { timestamp: iso(NOW - 2 * H), type: 'session_meta', payload: { id: 'x1', cwd: P('beta'), model_provider: 'openai' } },
    { timestamp: iso(NOW - 2 * H), type: 'turn_context', payload: { model: 'gpt-6.2-sol' } },
    tc(NOW - 30 * MIN, 5000, { input_tokens: 4000, cached_input_tokens: 3000, output_tokens: 1000 })));
  // Copilot. Session 1, in alpha then gamma after a resume: two calls today (one BYOK), a
  // snapshot read from a big line, and an old call of 10 days ago (a day row). Each call's AI
  // Credits (aiu) are not its multiplier (cost): 6.25 credits against 31 requests.
  const ss = path.join(home, '.copilot', 'session-state');
  put(path.join(ss, 'p1', 'events.jsonl'), jl(
    start(NOW - 10 * DAY - H, P('alpha')),
    call(NOW - 10 * DAY, 'u-old', 'claude-opus-5.5', { in: 100, out: 50, cr: 1000, cw: 0, cost: 15, aiu: 3.25 }),
    snapshot(NOW - 10 * DAY + MIN, quota(20)),
    resume(NOW - 3 * H, P('gamma')),
    call(NOW - 50 * MIN, 'u1', 'gpt-6-luna', { in: 300, out: 200, cr: 2000, cw: 500, cost: 1, aiu: 0.4 }),
    call(NOW - 45 * MIN, 'u2', 'my-local-model', { in: 700, out: 100, cr: 0, cw: 0, cost: 1, aiu: 0.7 }, { isByok: true }),
    snapshot(NOW - 44 * MIN, quota(41.5)),
    { not: 'json' },
  ).replace('{"not":"json"}', '{"type":"session.usage_record","data":'));
  // Session 2, in beta: a call (a copy of u1 too, by its usage id, counted once) and a small
  // snapshot line (parsed whole), the newest.
  put(path.join(ss, 'p2', 'events.jsonl'), jl(
    start(NOW - 2 * H, P('beta')),
    call(NOW - 50 * MIN, 'u1', 'gpt-6-luna', { in: 300, out: 200, cr: 2000, cw: 500, cost: 1, aiu: 0.4 }),
    call(NOW - 20 * MIN, 'u3', 'claude-opus-5.5', { in: 1000, out: 400, cr: 5000, cw: 1000, cost: 15, aiu: 2.6 }),
    snapshot(NOW - 19 * MIN, quota(45.2), false),
  ));
  // A session folder with no events yet, and another file that is no session's.
  fs.mkdirSync(path.join(ss, 'p3'), { recursive: true });
  put(path.join(ss, 'p3', 'workspace.yaml'), 'id: p3\n');
  return { home, P };
}

function run(home, extra = [], env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, '--home', home, '--now', String(NOW), ...extra], { env: { ...process.env, HERDR_USAGE_DOCKER: '["node","-e","process.exit(1)"]', ...env }, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const stable = (doc) => { const d = structuredClone(doc); delete d.took.ms; delete d.took.via; delete d.took.dockerMs; return d; };
const pick = (rows, f) => rows.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v));
const sum = (rows, k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);

const fx = makeHome();
const doc = run(fx.home, ['--no-state', '--no-devcontainers']);
const cop = (d = doc) => pick(d.rows, { agent: 'copilot' });

test('legacy replies count live, then gain unambiguous shutdown metrics without duplicating usage records', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-legacy-'));
  const file = path.join(home, '.copilot', 'session-state', 'legacy', 'events.jsonl');
  const reply = ev('assistant.message', NOW - MIN, { messageId: 'reply-1', outputTokens: 26, content: 'a'.repeat(40000) });
  put(file, jl(start(NOW - H, '/work/code/demo'), reply, reply));
  const read = (...flags) => cop(run(home, ['--no-state', '--no-devcontainers', ...flags]));
  for (const flags of [[], ['--no-rg']]) {
    const [live] = read(...flags);
    assert.deepEqual([live.model, live.n, live.out, live.in], ['unknown', 1, 26, 0]);
  }
  fs.appendFileSync(file, jl(ev('session.shutdown', NOW, { modelMetrics: {
    'demo-model': { requests: { count: 1, cost: 1 }, usage: { inputTokens: 120, outputTokens: 26, cacheReadTokens: 20 } },
  } })));
  const [closed] = read();
  assert.deepEqual([closed.model, closed.n, closed.in, closed.cr, closed.out, closed.pr], ['demo-model', 1, 100, 20, 26, 1]);
  put(file, jl(start(NOW - H, '/work/code/demo'), reply, call(NOW - MIN, 'usage-1', 'demo-model', { in: 100, out: 26 }), reply));
  const modern = read();
  assert.equal(sum(modern, 'n'), 1);
  assert.equal(sum(modern, 'out'), 26);
});

test('Copilot: ripgrep and plain Node read the same', () => {
  const norg = run(fx.home, ['--no-state', '--no-devcontainers', '--no-rg']);
  if (HAS_RG) assert.equal(doc.took.via, 'rg');
  assert.deepEqual(stable(norg), stable(doc));
  assert.ok(doc.took.sources.some((s) => s.agent === 'copilot' && s.files === 2));
  assert.equal(doc.took.bad, 1); // the broken line
});

test('Copilot calls: once each by usage id, uncached input apart, premium requests, BYOK marked', () => {
  const rows = cop();
  assert.equal(sum(rows, 'n'), 4);
  const u3 = pick(rows, { model: 'claude-opus-5.5', project: fx.P('beta') });
  assert.equal(u3.length, 1);
  assert.deepEqual([u3[0].in, u3[0].out, u3[0].cr, u3[0].cw, u3[0].pr, u3[0].cost], [1000, 400, 5000, 1000, 15, null]);
  // u1 in p1 (gamma, after the resume) and its copy in p2: the first file's.
  const u1 = pick(rows, { model: 'gpt-6-luna' });
  assert.equal(sum(u1, 'n'), 1);
  assert.equal(u1[0].project, fx.P('gamma'));
  assert.deepEqual([u1[0].in, u1[0].cr, u1[0].cw], [300, 2000, 500]);
  const byok = pick(rows, { byok: true });
  assert.equal(byok.length, 1);
  assert.equal(byok[0].model, 'my-local-model');
  assert.equal(byok[0].pr, 0);
  for (const r of rows) if (!r.byok) assert.equal(r.byok, undefined);
  // The old call: a day row (no hour), in alpha, before the resume.
  const old = pick(rows, { model: 'claude-opus-5.5', project: fx.P('alpha') });
  assert.equal(old.length, 1);
  assert.equal(old[0].h, null);
  assert.equal(old[0].pr, 15);
  assert.equal(sum(rows, 'pr'), 31);
  // No other model of Copilot's: the Other models' rules are not Copilot's.
  assert.deepEqual(Object.keys(doc.other).sort(), ['claude', 'codex']);
});

test('Copilot sessions, top and recent', () => {
  assert.equal(sum(pick(doc.sessions, { agent: 'copilot' }), 'n'), 3); // p1 on two days, p2
  const top = doc.top.filter((s) => s.agent === 'copilot');
  assert.deepEqual(top.map((s) => s.sessionId).sort(), ['p1', 'p2']);
  const p2 = top.find((s) => s.sessionId === 'p2');
  assert.equal(p2.pr, 15);
  assert.equal(p2.cost, null);
  assert.equal(p2.project, fx.P('beta'));
  const recent = doc.recent.filter((x) => x.agent === 'copilot');
  assert.ok(recent.some((x) => x.byok === true && x.pr60 === 0));
  const beta = recent.find((x) => x.project === fx.P('beta'));
  assert.equal(beta.pr60, 15);
  assert.equal(beta.pr15, 0);
});

test('AI Credits (issue #53): each call\'s totalNanoAiu beside its multiplier, none for BYOK or a record without', () => {
  const rows = cop();
  const of = (f) => pick(rows, f)[0];
  assert.equal(of({ model: 'claude-opus-5.5', project: fx.P('beta') }).aiu, 2.6);
  assert.equal(of({ model: 'gpt-6-luna' }).aiu, 0.4); // u1 once, not its copy too
  assert.equal(of({ model: 'claude-opus-5.5', project: fx.P('alpha') }).aiu, 3.25); // the day row
  assert.equal(sum(rows, 'aiu'), 6.25);
  assert.equal(sum(rows, 'pr'), 31); // the multipliers are still there
  assert.equal('aiu' in of({ byok: true }), false);
  // The last hour's, and a session's.
  const recent = doc.recent.filter((x) => x.agent === 'copilot');
  assert.equal(recent.find((x) => x.project === fx.P('beta')).aiu60, 2.6);
  assert.equal(recent.find((x) => x.project === fx.P('gamma') && !x.byok).aiu60, 0.4);
  assert.equal('aiu60' in recent.find((x) => x.byok), false);
  assert.equal(doc.top.find((s) => s.sessionId === 'p2').aiu, 2.6);
  assert.equal(doc.top.find((s) => s.sessionId === 'p1').aiu, 3.65);
  // A record without credits has no such field, and a call charged none has 0.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-aiu-'));
  put(path.join(home, '.copilot', 'session-state', 'p', 'events.jsonl'), jl(
    start(NOW - H, '/work/code/x'),
    call(NOW - 30 * MIN, 'a', 'gpt-6-luna', { in: 10, out: 5, cost: 1 }),
    call(NOW - 20 * MIN, 'b', 'gpt-6-sol', { in: 10, out: 5, cost: 0, aiu: 0 }),
  ));
  const d = run(home, ['--no-state', '--no-devcontainers']);
  assert.equal('aiu' in pick(cop(d), { model: 'gpt-6-luna' })[0], false);
  assert.equal(pick(cop(d), { model: 'gpt-6-sol' })[0].aiu, 0);
  assert.equal('aiu' in d.top[0], true);
});

test('Copilot limit: the newest snapshot of its month, its trail, from a big line too', () => {
  const l = doc.limits.copilot;
  assert.equal(l.at, NOW - 19 * MIN);
  assert.equal(l.entitlement, 300);
  assert.equal(l.unlimited, false);
  assert.equal(l.month.pct, 45.2);
  assert.equal(l.month.resets, RESETS);
  assert.equal(l.month.start, START);
  // At most a point an hour: 41.5 and 45.2 are of the same hour.
  assert.deepEqual(l.month.trail.map((p) => p[1]), [20, 45.2]);
});

test('Copilot months: kept in copilot.json, the earlier ones printed with their peak', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-state-'));
  // An earlier month, kept by an earlier collection.
  fs.writeFileSync(path.join(state, 'copilot.json'), JSON.stringify({ v: 1, months: { [String(OLD_RESETS)]: [[OLD_RESETS - 5 * DAY, 30], [OLD_RESETS - 2 * DAY, 88]] } }));
  const d = run(fx.home, ['--state', state, '--no-devcontainers']);
  assert.deepEqual(d.limits.copilot.months, [{ resets: OLD_RESETS, peak: 88 }]);
  const kept = JSON.parse(fs.readFileSync(path.join(state, 'copilot.json'), 'utf8'));
  assert.deepEqual(Object.keys(kept.months).sort(), [String(OLD_RESETS), String(RESETS)]);
  // limits.json and history.json keep their own keys only.
  const limits = JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8'));
  assert.deepEqual(Object.keys(limits).sort(), ['claudeAt', 'claudeChecks', 'claudeWeeks', 'codexWeeks', 'v']);
  const hist = JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
  assert.deepEqual(Object.keys(hist).sort(), ['paths', 'rows', 'sessions', 'v']);
  // The old call's day is settled: kept in history with its requests.
  const kept10 = hist.rows.filter((r) => r.agent === 'copilot');
  assert.equal(kept10.length, 1);
  assert.equal(kept10[0].pr, 15);
  // Run again: the same.
  const again = run(fx.home, ['--state', state, '--no-devcontainers']);
  assert.deepEqual(cop(again), cop(d));
  assert.deepEqual(again.limits.copilot, d.limits.copilot);
});

test('AI Credits in history: kept with a settled day, and given to a day saved without them', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-aiu-state-'));
  const file = path.join(state, 'history.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const mine = (h) => h.rows.find((r) => r.agent === 'copilot');
  const d = run(fx.home, ['--state', state, '--no-devcontainers']);
  assert.deepEqual([mine(saved()).pr, mine(saved()).aiu], [15, 3.25]);
  // As a collector from before issue #53 saved the day: its requests only. The files still
  // hold the day's calls, so the day gets its credits.
  const before = saved();
  delete mine(before).aiu;
  fs.writeFileSync(file, JSON.stringify(before));
  const again = run(fx.home, ['--state', state, '--no-devcontainers']);
  assert.deepEqual([mine(saved()).pr, mine(saved()).aiu], [15, 3.25]);
  assert.deepEqual(cop(again), cop(d));
  // A saved day with more calls than the files still hold is not replaced by a part of it.
  const bigger = saved();
  delete mine(bigger).aiu;
  mine(bigger).n = 5;
  fs.writeFileSync(file, JSON.stringify(bigger));
  run(fx.home, ['--state', state, '--no-devcontainers']);
  assert.deepEqual([mine(saved()).n, mine(saved()).aiu], [5, undefined]);
  assert.deepEqual(Object.keys(saved()).sort(), ['paths', 'rows', 'sessions', 'v']);
});

test('unlimited entitlement: no month, still the usage', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-unl-'));
  put(path.join(home, '.copilot', 'session-state', 'p', 'events.jsonl'), jl(
    start(NOW - H, '/work/code/x'),
    call(NOW - 30 * MIN, 'a', 'gpt-6-luna', { in: 10, out: 5, cost: 1 }),
    snapshot(NOW - 29 * MIN, { isUnlimitedEntitlement: true, entitlementRequests: -1, usedRequests: 0, remainingPercentage: 100, resetDate: iso(RESETS) }),
  ));
  const d = run(home, ['--no-state', '--no-devcontainers']);
  assert.equal(d.limits.copilot.unlimited, true);
  assert.equal(d.limits.copilot.month, null);
  assert.equal(sum(cop(d), 'n'), 1);
  const now = NOW;
  const w = weekView(prepare([{ machine: null, doc: d }], now), now, 'copilot');
  assert.equal(w.none, true);
  assert.equal(w.unlimited, true);
  assert.equal(w.pr, 1);
});

// ------------------------------------------------------------------ Copilot's user cache

// Where the collector looks under --home: the platform's cache folder of that home.
const cacheFile = (home) => process.platform === 'win32' ? path.join(home, 'AppData', 'Local', 'copilot', 'copilot-user-cache.json')
  : process.platform === 'darwin' ? path.join(home, 'Library', 'Caches', 'copilot', 'copilot-user-cache.json')
  : path.join(home, '.cache', 'copilot', 'copilot-user-cache.json');
// One login's cached answer, as Copilot CLI 1.0.122 writes it (no account details here).
const entry = (stamp, left, resets, over = {}) => ({ schemaVersion: 1, generation: 'g', retrievedAt: iso(Date.parse(stamp) + 500), response: {
  quota_reset_date: iso(resets).slice(0, 10), quota_reset_date_utc: iso(resets),
  quota_snapshots: { premium_interactions: { entitlement: 300, overage_count: 0, percent_remaining: left, quota_id: 'premium_interactions', remaining: Math.round(3 * left), unlimited: false, timestamp_utc: stamp, has_quota: true, token_based_billing: true, ...over } } } });
const cacheText = (entries) => '// Disposable cache for Copilot user responses, safe to delete. Managed automatically.\n// Do not edit.\n'
  + JSON.stringify({ copilotUserCache: Object.fromEntries(entries.map((e, i) => [`v1:${i}`, e])) }, null, 2) + '\n';
function cacheHome(entries, withSessions = false) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-cache-'));
  if (withSessions) fs.cpSync(path.join(fx.home, '.copilot'), path.join(home, '.copilot'), { recursive: true });
  put(cacheFile(home), cacheText(entries));
  return home;
}
function limitsStep(home, extra = [], env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...(home ? ['--home', home] : []), '--now', String(NOW), '--no-state', '--limits', '--no-claude', ...extra], { env: { ...process.env, ...env }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout).limits;
}

test('Copilot\'s user cache: the month\'s reading, newest login first, its time with an offset, no session needed', () => {
  // Two logins, the newer at 11:41 UTC written with a Pacific offset; no session files at all.
  const home = cacheHome([entry(iso(NOW - 3 * H), 60, RESETS), entry('2026-11-24T03:41:00.000-08:00', 54.8, RESETS)]);
  const d = run(home, ['--no-state', '--no-devcontainers']);
  const l = d.limits.copilot;
  assert.equal(l.at, NOW - 19 * MIN);
  assert.equal(l.entitlement, 300);
  assert.equal(l.month.pct, 45.2);
  assert.equal(l.month.resets, RESETS);
  assert.equal(l.month.start, START);
  assert.match(l.cacheKey, /^[a-f0-9]{64}$/);
  assert.equal(limitsStep(home).copilot.cacheKey, l.cacheKey);
  assert.notEqual(limitsStep(cacheHome([entry(iso(NOW - MIN), 60, RESETS)])).copilot.cacheKey, l.cacheKey);
  assert.deepEqual(l.month.trail.map((p) => p[1]), [45.2]); // Never mix the older login into this trail.
  assert.equal(cop(d).length, 0);
  assert.equal(l.tb, true); // the quota's own word, as entry() writes it
  // An answer that says nothing of it.
  const mute = run(cacheHome([entry(iso(NOW - H), 60, RESETS, { token_based_billing: undefined })]), ['--no-state', '--no-devcontainers']);
  assert.equal('tb' in mute.limits.copilot, false);
});

test('Copilot\'s user cache says whether the plan is billed by tokens (`tb`), when the answer does', () => {
  for (const tb of [true, false]) {
    const e = entry(iso(NOW - H), 60, RESETS);
    e.response.token_based_billing = tb;
    assert.equal(run(cacheHome([e]), ['--no-state', '--no-devcontainers']).limits.copilot.tb, tb);
    // On the quota alone, when the answer itself doesn't say.
    const q = entry(iso(NOW - H), 60, RESETS, { token_based_billing: tb });
    assert.equal(run(cacheHome([q]), ['--no-state', '--no-devcontainers']).limits.copilot.tb, tb);
  }
});

test('Copilot\'s user cache and its session files: one month, the newest reading wins', () => {
  // The cache is newer than the sessions' last snapshot (45.2 at NOW - 19 min).
  const home = cacheHome([entry(iso(NOW - 5 * MIN), 50, RESETS)], true);
  const l = run(home, ['--no-state', '--no-devcontainers']).limits.copilot;
  assert.equal(l.at, NOW - 5 * MIN);
  assert.equal(l.month.pct, 50);
  // An older cache leaves the sessions' snapshot standing.
  const older = cacheHome([entry(iso(NOW - 2 * H), 30, RESETS)], true);
  assert.equal(run(older, ['--no-state', '--no-devcontainers']).limits.copilot.month.pct, 45.2);
  // A cache of an ended month is an earlier month, kept with its peak.
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-cache-state-'));
  const ended = cacheHome([entry(iso(OLD_RESETS - 2 * DAY), 12, OLD_RESETS)], true);
  const e = run(ended, ['--state', state, '--no-devcontainers']).limits.copilot;
  assert.equal(e.month.pct, 45.2);
  assert.deepEqual(e.months, [{ resets: OLD_RESETS, peak: 88 }]);
});

test('the limits step believes what a collection does: a lower reading is held until confirmed', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-held-'));
  const home = cacheHome([entry(iso(NOW - 2 * H), 60, RESETS)]);
  const first = run(home, ['--state', state, '--no-devcontainers']).limits.copilot.month.pct;
  assert.equal(first, 40);
  // A newer cache reading 3 points lower, not yet confirmed: the collection keeps 40, and so
  // does the limits step, at the newer reading's time.
  put(cacheFile(home), cacheText([entry(iso(NOW - MIN), 63, RESETS)]));
  const col = run(home, ['--state', state, '--no-devcontainers']).limits.copilot;
  const r = spawnSync(process.execPath, [SCRIPT, '--home', home, '--now', String(NOW), '--state', state, '--limits', '--no-claude'], { encoding: 'utf8' });
  const step = JSON.parse(r.stdout).limits.copilot;
  assert.equal(col.month.pct, 40);
  assert.equal(step.pct, 40);
  assert.equal(step.at, NOW - MIN);
});

test('a zero allowance clears a saved false 100% reading and keeps usage and earlier months', () => {
  const stamp = NOW - MIN;
  const home = cacheHome([entry(iso(stamp), 0, RESETS, { has_quota: false, entitlement: 0 })], true);
  const state = path.join(home, 'state');
  const file = path.join(state, 'copilot.json');
  const earlier = [[OLD_RESETS - DAY, 88]];
  put(file, JSON.stringify({ v: 1, months: { [RESETS]: [[stamp, 100]], [OLD_RESETS]: earlier } }));
  const r = spawnSync(process.execPath, [SCRIPT, '--home', home, '--now', String(NOW), '--state', state, '--limits', '--no-claude'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const poll = JSON.parse(r.stdout).limits.copilot;
  assert.equal(poll.at, stamp);
  assert.equal(poll.pct, null);
  assert.deepEqual(widgetRows(null, null, NOW, poll), []);
  const d = run(home, ['--state', state, '--no-devcontainers']);
  assert.ok(cop(d).length > 0);
  assert.equal(d.limits.copilot.month, null);
  assert.deepEqual(d.limits.copilot.months, [{ resets: OLD_RESETS, peak: 88 }]);
  assert.equal(weekView(prepare([{ machine: null, doc: d }], NOW), NOW, 'copilot').none, true);
  const saved = JSON.parse(fs.readFileSync(file)).months;
  assert.ok(saved[RESETS].every(([ts]) => ts !== stamp));
  assert.ok(saved[RESETS].length > 0); // Genuine older session readings survive.
  assert.equal(Math.max(...saved[OLD_RESETS].map(([, pct]) => pct)), 88);

  // A positive allowance with nothing remaining really is exhausted.
  put(cacheFile(home), cacheText([entry(iso(NOW), 0, RESETS, { has_quota: false })]));
  assert.equal(run(home, ['--state', state, '--no-devcontainers']).limits.copilot.month.pct, 100);
});

test('a zero allowance in a session file clears the saved 100% even when the cache has a reading of that moment', () => {
  // The Free cache without a premium entry gives a reading with the session reading's time,
  // percentage (none) and reset: the second is still evidence of a zero allowance.
  const stamp = NOW - MIN;
  const cached = entry(iso(stamp), 0, RESETS);
  cached.response.access_type_sku = 'free_limited_copilot';
  delete cached.response.quota_snapshots.premium_interactions;
  cached.response.quota_snapshots.chat = { entitlement: 200, remaining: 150, timestamp_utc: iso(stamp) };
  const home = cacheHome([cached]);
  put(path.join(home, '.copilot', 'session-state', 'z', 'events.jsonl'), jl(start(stamp - H, '/work/code/x'), snapshot(stamp, quota(0, { entitlementRequests: 0 }), false)));
  const state = path.join(home, 'state'), file = path.join(state, 'copilot.json');
  put(file, JSON.stringify({ v: 1, months: { [RESETS]: [[stamp - DAY, 12], [stamp, 100]] } }));
  run(home, ['--state', state, '--no-devcontainers']);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).months[RESETS], [[stamp - DAY, 12]]);
});

test('the cache\'s Free balances and its word on billing hold when a session file\'s reading is newer', () => {
  const stamp = iso(NOW - H); // before the newest session snapshot, of 19 minutes ago
  const cached = entry(stamp, 0, RESETS, { has_quota: false, entitlement: 0 });
  cached.response.access_type_sku = 'free_limited_copilot';
  cached.response.quota_snapshots.chat = { entitlement: 200, remaining: 150, timestamp_utc: stamp };
  const d = run(cacheHome([cached], true), ['--no-state', '--no-devcontainers']);
  const l = d.limits.copilot;
  assert.deepEqual([l.at, l.month.pct], [NOW - 19 * MIN, 45.2]); // the month's reading is the session file's
  assert.equal(l.free.chat.remaining, 150);
  assert.equal(l.tb, true);
  assert.equal(prepare([{ machine: null, doc: d }], NOW).credits, true);
});

test('Copilot Free publishes Chat and Completions independently of the premium request trail', () => {
  const stamp = iso(NOW - MIN);
  const cached = entry(stamp, 0, RESETS, { has_quota: false, entitlement: 0 });
  cached.response.access_type_sku = 'free_limited_copilot';
  const quotas = cached.response.quota_snapshots;
  quotas.chat = { entitlement: 200, remaining: 150, timestamp_utc: stamp };
  quotas.completions = { entitlement: 2000, remaining: 1900, timestamp_utc: stamp };
  const home = cacheHome([cached], true);
  const state = path.join(home, 'state');
  put(path.join(state, 'copilot.json'), JSON.stringify({ v: 1, months: { [RESETS]: [[NOW - MIN, 100]] } }));
  const d = run(home, ['--state', state, '--no-devcontainers']);
  const w = weekView(prepare([{ machine: null, doc: d }], NOW), NOW, 'copilot');
  assert.equal(w.none, true); // No premium request series.
  const poll = limitsStep(home).copilot;
  assert.deepEqual(w.free, poll.free);
  assert.equal(w.free.chat.remaining, 150);
  assert.equal(w.free.completions.remaining, 1900);
  const [row] = widgetRows(null, null, NOW, poll);
  assert.equal(row.label, 'Copilot Chat');
  assert.equal(row.pct, 25);
  delete quotas.premium_interactions;
  quotas.chat.remaining = 0;
  put(cacheFile(home), cacheText([cached]));
  assert.equal(widgetRows(null, null, NOW, limitsStep(home).copilot)[0].pct, 100);
  quotas.chat.remaining = 200;
  put(cacheFile(home), cacheText([cached]));
  assert.equal(widgetRows(null, null, NOW, limitsStep(home).copilot)[0].pct, 0);
  const [reset] = widgetRows(null, null, RESETS, limitsStep(home).copilot);
  assert.equal(reset.words, 'Awaiting reading');
  assert.equal(reset.pct, null);
});

test('the Free balance is as new as the cache, not as the last reply, and is read exactly', () => {
  const free = (stamp, chat) => {
    const e = entry(stamp, 0, RESETS, { has_quota: false, entitlement: 0 });
    e.response.access_type_sku = 'free_limited_copilot';
    e.response.quota_snapshots.chat = { entitlement: 200, timestamp_utc: stamp, ...chat };
    return e;
  };
  // Read two hours ago. A reply a minute ago, as Copilot CLI 1.0.11 writes it: that CLI never
  // writes the cache, and no message does.
  const first = free(iso(NOW - 2 * H), { remaining: 198, quota_remaining: 198.4 });
  const home = cacheHome([first]);
  put(path.join(home, '.copilot', 'session-state', 'late', 'events.jsonl'), jl(start(NOW - H, '/work/code/demo'),
    ev('assistant.message', NOW - MIN, { messageId: 'late-1', outputTokens: 26 })));
  const d = run(home, ['--no-state', '--no-devcontainers']);
  assert.equal(sum(cop(d), 'out'), 26);
  const w = weekView(prepare([{ machine: null, doc: d }], NOW), NOW, 'copilot');
  assert.equal(w.free.chat.at, NOW - 2 * H);
  assert.equal(w.free.chat.remaining, 198.4);
  assert.equal(limitsStep(home).copilot.at, NOW - 2 * H);
  // A client started, or /usage ran: a second entry of the same login, the newer one wins.
  put(cacheFile(home), cacheText([first, free(iso(NOW - 5 * MIN), { remaining: 197, quota_remaining: 197.1 })]));
  const poll = limitsStep(home).copilot;
  assert.equal(poll.at, NOW - 5 * MIN);
  assert.equal(poll.free.chat.at, NOW - 5 * MIN);
  assert.equal(poll.free.chat.remaining, 197.1);
  assert.ok(Math.abs(poll.free.chat.pct - 1.45) < 1e-9);
  // Without the exact figure, the one rounded down.
  put(cacheFile(home), cacheText([free(iso(NOW - MIN), { remaining: 197 })]));
  assert.equal(limitsStep(home).copilot.free.chat.remaining, 197);
});

test('an unlimited plan keeps the earlier months shown', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-unl-state-'));
  fs.writeFileSync(path.join(state, 'copilot.json'), JSON.stringify({ v: 1, months: { [String(OLD_RESETS)]: [[OLD_RESETS - 2 * DAY, 88]] } }));
  const home = cacheHome([entry(iso(NOW - MIN), 100, RESETS, { unlimited: true, entitlement: 0 })]);
  const l = run(home, ['--state', state, '--no-devcontainers']).limits.copilot;
  assert.equal(l.unlimited, true);
  assert.deepEqual(l.months, [{ resets: OLD_RESETS, peak: 88 }]);
});

test('no Copilot reading at all: the earlier months still show, and none means no limits.copilot', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-none-state-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-none-'));
  assert.equal(run(home, ['--state', state, '--no-devcontainers']).limits.copilot, undefined);
  fs.writeFileSync(path.join(state, 'copilot.json'), JSON.stringify({ v: 1, months: { [String(OLD_RESETS)]: [[OLD_RESETS - 2 * DAY, 88]] } }));
  const l = run(home, ['--state', state, '--no-devcontainers']).limits.copilot;
  assert.equal(l.at, null);
  assert.deepEqual(l.months, [{ resets: OLD_RESETS, peak: 88 }]);
  // Off: nothing of it.
  assert.equal(run(home, ['--state', state, '--no-devcontainers', '--no-copilot']).limits.copilot, undefined);
});

test('Copilot\'s user cache: unreadable, unlimited, or off', () => {
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-cache-'));
  put(cacheFile(bad), '// x\n{ not json');
  assert.equal(run(bad, ['--no-state', '--no-devcontainers']).limits.copilot, undefined);
  assert.equal(limitsStep(bad).copilot, null);
  const unl = cacheHome([entry(iso(NOW - MIN), 100, RESETS, { unlimited: true, entitlement: 0 })]);
  const u = run(unl, ['--no-state', '--no-devcontainers']).limits.copilot;
  assert.equal(u.unlimited, true);
  assert.equal(u.month, null);
  const home = cacheHome([entry(iso(NOW - MIN), 70, RESETS)]);
  assert.equal(run(home, ['--no-state', '--no-devcontainers', '--no-copilot']).limits.copilot, undefined);
  assert.equal(limitsStep(home, ['--no-copilot']).copilot, null);
  // An ended month can identify a reset, but has no current percentage.
  assert.deepEqual(limitsStep(cacheHome([entry(iso(OLD_RESETS - DAY), 70, OLD_RESETS)])).copilot,
    { at: OLD_RESETS - DAY, cacheKey: limitsStep(home).copilot.cacheKey, resets: OLD_RESETS, pct: null });
});

test('Copilot\'s user cache without --home: COPILOT_CACHE_HOME, else the platform\'s cache folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-cachehome-'));
  put(path.join(dir, 'copilot-user-cache.json'), cacheText([entry(iso(NOW - MIN), 75, RESETS)]));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-nohome-'));
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, 'AppData', 'Local'), XDG_CACHE_HOME: path.join(home, '.cache') };
  assert.equal(limitsStep(null, [], { ...env, COPILOT_CACHE_HOME: dir }).copilot.pct, 25);
  // Without it: LOCALAPPDATA or XDG_CACHE_HOME (here, under that home), or ~/Library/Caches.
  put(cacheFile(home), cacheText([entry(iso(NOW - MIN), 80, RESETS)]));
  assert.equal(limitsStep(null, [], env).copilot.pct, 20);
});

test('the agent switches: --no-<agent> reads nothing of it, and prints the agents left out', () => {
  const off = run(fx.home, ['--no-state', '--no-devcontainers', '--no-copilot']);
  assert.equal(cop(off).length, 0);
  assert.equal(off.limits.copilot, undefined);
  assert.deepEqual(off.off, ['copilot']);
  assert.ok(!off.took.sources.some((s) => s.agent === 'copilot'));
  // Without Copilot, the rest is what a home without Copilot's folder gives.
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-bare-'));
  fs.cpSync(fx.home, bare, { recursive: true, preserveTimestamps: true });
  fs.rmSync(path.join(bare, '.copilot'), { recursive: true });
  const none = run(bare, ['--no-state', '--no-devcontainers']);
  const norm = (d) => JSON.parse(JSON.stringify({ ...stable(d), off: undefined, cacheAt: undefined }).split(JSON.stringify(bare).slice(1, -1)).join('H').split(JSON.stringify(fx.home).slice(1, -1)).join('H'));
  assert.equal(none.off, undefined);
  assert.equal(none.limits.copilot, undefined);
  assert.deepEqual(norm(off), norm(none));
  // Claude and Codex off: only Copilot.
  const only = run(fx.home, ['--no-state', '--no-devcontainers', '--no-claude', '--no-codex']);
  assert.deepEqual(only.off, ['claude', 'codex']);
  assert.deepEqual([...new Set(only.rows.map((r) => r.agent))], ['copilot']);
  assert.equal(only.limits.claude, null);
  assert.equal(only.limits.codex, null);
  assert.deepEqual(only.older, { activity: [], tokens: [] });
  // The widget's limits step reads no Claude while it is off.
  const r = spawnSync(process.execPath, [SCRIPT, '--home', fx.home, '--now', String(NOW), '--no-state', '--limits', '--no-claude'], { encoding: 'utf8' });
  assert.equal(JSON.parse(r.stdout).limits.claude, null);
});

test('a session shared by a worktree and its repository stays counted once after a split and rejoin', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-worktree-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const tree = path.join(home, '.herdr', 'worktrees', 'demo', 'feature'), repo = path.join(home, 'code', 'demo');
  const old = NOW - 12 * DAY;
  const file = id => path.join(home, '.copilot', 'session-state', id, 'events.jsonl');
  const usage = (id, out) => call(old, id, 'demo', { in: 0, out, aiu: 0.1 });
  put(file('x'), jl(start(old, tree), usage('a', 40), resume(old, repo), usage('b', 20)));
  put(file('y'), jl(start(old, tree), usage('c', 15)));
  const folder = name => path.join(home, '.claude', 'projects', name, name + '.jsonl');
  const nameRepo = name => put(folder(name), jl({ type: 'user', cwd: path.join(home, name, 'demo'), timestamp: iso(old), sessionId: name }));
  nameRepo('code');
  const scan = () => run(home, ['--no-devcontainers']);
  const check = () => {
    const doc = scan();
    assert.deepEqual(cop(doc).map(r => [r.project, r.out, r.aiu, r.pr]), [[repo, 75, 0.3, 3]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 2]]);
  };
  check();
  put(file('x'), jl(start(old, tree), usage('a', 40)));
  check(); // The repository half of the same session is temporarily unreadable.
  fs.rmSync(file('x'));
  nameRepo('other');
  assert.equal(scan().sessions.length, 2);
  fs.rmSync(folder('other'));
  check();
});

test('a fuller direct session count accepts a newly discovered worktree overlap', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-joined-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const tree = path.join(home, '.herdr', 'worktrees', 'demo', 'branch'), repo = path.join(home, 'code', 'demo');
  const file = id => path.join(home, '.copilot', 'session-state', id, 'events.jsonl');
  const old = NOW - 12 * DAY, usage = id => call(old, id, 'demo', { in: 0, out: 10 });
  const scan = () => run(home, ['--no-devcontainers']);
  put(file('x'), jl(start(old, repo), usage('x')));
  put(file('y'), jl(start(old, repo), usage('y')));
  assert.equal(scan().sessions[0].n, 2);
  fs.rmSync(file('y'));
  put(file('x'), jl(start(old, repo), usage('x'), resume(old, tree), usage('z')));
  for (const doc of [scan(), scan()]) assert.deepEqual(doc.sessions.map(r => r.n), [2]);
});

function copilotHistory(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-history-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const tree = path.join(home, '.herdr', 'worktrees', 'demo', 'branch'), repo = path.join(home, 'code', 'demo');
  const file = path.join(home, '.copilot', 'session-state', 'x', 'events.jsonl');
  const old = NOW - 12 * DAY, state = path.join(home, 'state');
  const scan = (...args) => run(home, ['--no-devcontainers', '--state', state, ...args]);
  const legacy = () => {
    const { rows, sessions } = scan('--no-state');
    put(path.join(state, 'history.json'), JSON.stringify({ v: 1, paths: 1, rows, sessions }));
  };
  const nameRepo = () => put(path.join(home, '.claude', 'projects', 'demo', 'name.jsonl'),
    jl({ type: 'user', cwd: repo, timestamp: iso(old), sessionId: 'name' }));
  return { tree, repo, file, old, scan, legacy, nameRepo, state };
}

function shutdown(out) {
  return ev('session.shutdown', NOW, { modelMetrics: {
    demo: { requests: { count: 1, cost: 1 }, usage: { inputTokens: 30, outputTokens: out, cacheReadTokens: 10 } },
  } });
}

for (const appended of [false, true]) {
  test('Copilot shutdown counters across files with an appended reply = ' + appended, t => {
    const { tree, repo, file, old, scan, legacy, nameRepo } = copilotHistory(t);
    const second = path.join(path.dirname(file), '..', 'y', 'events.jsonl');
    const reply = (id, out) => ev('assistant.message', old, { messageId: id, outputTokens: out });
    put(file, jl(start(old, tree), reply('a', 40)));
    put(second, jl(start(old, tree), reply('b', 40)));
    legacy();
    fs.appendFileSync(file, jl(shutdown(40)));
    fs.appendFileSync(second, jl(shutdown(40)));
    if (appended) fs.appendFileSync(file, jl(resume(old, tree), reply('c', 10)));
    nameRepo();
    for (const doc of [scan(), scan()]) {
      assert.deepEqual(cop(doc).map(r => [r.project, r.n, r.in, r.cr, r.out, r.pr]),
        [[repo, appended ? 3 : 2, 40, 20, appended ? 90 : 80, 2]]);
      assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 2]]);
    }
  });
}

test('a later append keeps Copilot shutdown counters already included in the old total', t => {
  const { tree, repo, file, old, scan, legacy, nameRepo } = copilotHistory(t);
  const reply = (id, out) => ev('assistant.message', old, { messageId: id, outputTokens: out });
  put(file, jl(start(old, tree), reply('a', 40), shutdown(40)));
  legacy();
  fs.appendFileSync(file, jl(resume(old, tree), reply('b', 10)));
  nameRepo();
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(cop(doc).map(r => [r.project, r.n, r.in, r.cr, r.out, r.pr]), [[repo, 2, 20, 10, 50, 1]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 1]]);
  }
});

test('a Copilot shutdown after an older save cannot absorb missing direct input', t => {
  const { tree, repo, file, old, scan, legacy, nameRepo } = copilotHistory(t);
  nameRepo();
  put(file, jl(start(old, tree), ev('assistant.message', old, { messageId: 'a', outputTokens: 40 })));
  scan();
  const direct = path.join(path.dirname(file), '..', 'y', 'events.jsonl');
  put(direct, jl(start(old, repo), call(old, 'b', 'unknown', { in: 20, cr: 10, out: 10 })));
  legacy();
  fs.rmSync(direct);
  fs.appendFileSync(file, jl(shutdown(40)));
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(cop(doc).map(r => [r.project, r.n, r.in, r.cr, r.out, r.pr]), [[repo, 2, 40, 20, 50, 2]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 2]]);
  }
});

for (const backdated of [false, true]) {
  test('credited Copilot shutdown counters stay credited when the worktree accounts for more replies, back-dated = ' + backdated, t => {
    const { tree, repo, file, old, scan, legacy, nameRepo } = copilotHistory(t);
    const reply = (id, out, ts = old) => ev('assistant.message', ts, { messageId: id, outputTokens: out });
    nameRepo();
    put(file, jl(start(old, tree), reply('a', 40), shutdown(40)));
    const day = cop(scan())[0].d;
    // An older writer is the first to save a second session of the worktree.
    put(path.join(path.dirname(file), '..', 'y', 'events.jsonl'), jl(start(old, tree), reply('b', 10)));
    legacy();
    // Resuming the first session changes its file after that save.
    const at = backdated ? old : NOW - H;
    fs.appendFileSync(file, jl(resume(at, tree), reply('c', 10, at)));
    for (const doc of [scan(), scan()]) {
      const rows = cop(doc).filter(r => r.d === day);
      assert.deepEqual(rows.map(r => [r.project, r.in, r.cr, r.pr]), [[repo, 20, 10, 1]]);
      if (!backdated) assert.deepEqual(rows.map(r => [r.n, r.out]), [[2, 50]]);
    }
  });
}

test('an older reader can forward retained totals without disclosing the worktree breakdown', t => {
  const { tree, repo, file, old, scan, state } = copilotHistory(t);
  const usage = id => call(old, id, 'demo', { in: 0, out: 10 });
  put(file, jl(start(old, tree), usage('a'), resume(old, repo), usage('b')));
  const first = scan();
  fs.rmSync(file);
  // The previous reader returns settled rows and sessions verbatim.
  const history = path.join(state, 'history.json');
  const check = () => {
    const saved = JSON.parse(fs.readFileSync(history, 'utf8'));
    assert.deepEqual(saved.rows, first.rows);
    assert.deepEqual(saved.sessions, first.sessions);
  };
  check();
  // Also clean up an earlier build's inline details when all files are gone.
  const { v, paths, rows, sessions } = JSON.parse(fs.readFileSync(path.join(state, 'worktrees.json'), 'utf8'));
  assert.ok(sessions[0].parts.some(r => r.shared));
  put(history, JSON.stringify({ v, paths, rows, sessions }));
  assert.deepEqual(scan().sessions, first.sessions);
  check();
});

test('a Copilot shutdown summary enriches the original worktree reply after discovery', t => {
  const { tree, repo, file, old, scan, legacy, nameRepo } = copilotHistory(t);
  put(file, jl(start(old, tree), ev('assistant.message', old, { messageId: 'a', outputTokens: 40 })));
  legacy();
  fs.appendFileSync(file, jl(shutdown(40)));
  nameRepo();
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(cop(doc).map(r => [r.project, r.n, r.in, r.cr, r.out, r.pr]), [[repo, 1, 20, 10, 40, 1]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 1]]);
  }
});

test('an older collector adding Copilot AI Credits cannot double those credits on upgrade', t => {
  const { tree, file, old, scan, legacy, nameRepo } = copilotHistory(t);
  const record = aiu => put(file, jl(start(old, tree), call(old, 'a', 'demo', { in: 0, out: 40, aiu })));
  nameRepo();
  record();
  scan();
  record(0.1);
  legacy();
  for (const doc of [scan(), scan()]) assert.deepEqual(cop(doc).map(r => [r.out, r.aiu]), [[40, 0.1]]);
});

test('a stale worktree scan cannot forget a newer shared session', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-stale-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const tree = path.join(home, '.herdr', 'worktrees', 'demo', 'branch'), repo = path.join(home, 'code', 'demo');
  const file = id => path.join(home, '.copilot', 'session-state', id, 'events.jsonl');
  const old = NOW - 12 * DAY, usage = id => call(old, id, 'demo', { in: 0, out: 10 });
  const scan = at => run(home, ['--no-devcontainers', '--now', String(at)]);
  put(file('x'), jl(start(old, tree), usage('a'), resume(old, repo), usage('b')));
  const first = scan(NOW);
  assert.deepEqual(first.sessions.map(s => [s.project, s.n]), [[repo, 1]]);
  fs.rmSync(file('x'));
  put(file('y'), jl(start(old, tree), usage('c')));
  assert.deepEqual(scan(NOW - 1000).sessions, first.sessions);
  put(path.join(home, '.claude', 'projects', 'demo', 'name.jsonl'), jl({ type: 'user', cwd: repo, timestamp: iso(old), sessionId: 'name' }));
  assert.deepEqual(scan(NOW + 1000).sessions.map(s => [s.project, s.n]), [[repo, 2]]);
});

for (const expired of [false, true]) {
  test('session overlap follows the participating worktrees ' + (expired ? 'after deletion' : 'on each scan'), t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-origins-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const tree = path.join(home, '.herdr', 'worktrees'), parent = path.join(home, 'code', 'demo');
    const a = path.join(tree, 'demo', 'branch', 'src'), b = path.join(tree, 'src', 'branch');
    const repo = path.join(parent, 'src'), old = NOW - 12 * DAY;
    const folder = name => path.join(home, '.claude', 'projects', name, name + '.jsonl');
    const nameRepo = (name, cwd) => put(folder(name), jl({ type: 'user', cwd, timestamp: iso(old), sessionId: name }));
    const session = (id, ...dirs) => {
      const file = path.join(home, '.copilot', 'session-state', id, 'events.jsonl');
      put(file, jl(...dirs.flatMap((dir, i) => [
        (i ? resume : start)(old + i, dir), call(old + i, id + i, 'demo', { in: 0, out: 10 }),
      ])));
      return file;
    };
    nameRepo('parent', parent);
    nameRepo('repo', repo);
    if (expired) session('first', a);
    else session('first', a, repo);
    const second = session('second', b, repo);
    if (expired) session('third', b);
    const scan = () => run(home, ['--no-devcontainers']);
    assert.deepEqual(scan().sessions.map(s => s.n), [expired ? 3 : 2]);
    if (expired) fs.rmSync(second);
    nameRepo('ambiguous', path.join(home, 'other', expired ? 'demo' : 'src'));
    for (const doc of [scan(), scan()]) {
      assert.equal(doc.sessions.find(s => s.project === repo).n, 2);
      assert.equal(sum(doc.sessions, 'n'), 3);
      assert.ok(doc.sessions.every(s => Object.keys(s).sort().join() === 'agent,box,d,n,project,where'));
    }
    fs.rmSync(folder('ambiguous'));
    assert.deepEqual(scan().sessions.map(s => s.n), [expired ? 3 : 2]);
  });
}

test('history of an agent turned off stays kept, out of the answer', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-keep-'));
  run(fx.home, ['--state', state, '--no-devcontainers']);
  const off = run(fx.home, ['--state', state, '--no-devcontainers', '--no-copilot']);
  assert.equal(cop(off).length, 0);
  const hist = JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
  assert.ok(hist.rows.some((r) => r.agent === 'copilot'));
});

// ------------------------------------------------------------------ reduce.js

const docs = (d) => [{ machine: null, doc: d }];
const withoutCopilot = (d) => ({ ...d, rows: d.rows.filter((r) => r.agent !== 'copilot'), sessions: d.sessions.filter((s) => s.agent !== 'copilot'),
  top: d.top.filter((s) => s.agent !== 'copilot'), recent: d.recent.filter((x) => x.agent !== 'copilot'), limits: { claude: d.limits.claude, codex: d.limits.codex } });

test('Copilot rows change nothing of Claude\'s and Codex\'s figures', () => {
  const a = prepare(docs(doc), NOW), b = prepare(docs(withoutCopilot(doc)), NOW);
  for (const agent of ['claude', 'codex']) assert.deepEqual(weekView(a, NOW, agent), weekView(b, NOW, agent), agent);
  const ba = burning(a.recent, 3), bb = burning(b.recent, 3);
  assert.deepEqual(ba, bb);
  assert.deepEqual(Object.keys(ba), ['claude', 'codex']);
  for (const r of RANGES) {
    const x = rangeView(a, r.id, null, NOW, []), y = rangeView(b, r.id, null, NOW, []);
    for (const k of ['claude', 'codex', 'cgroup', 'xgroup']) assert.deepEqual(x[k], y[k].map ? y[k].map((m) => ({ ...m, share: x[k].find((o) => o.id === m.id).share })) : y[k], `${r.id} ${k}`);
    assert.equal(y.copilot, undefined);
    assert.equal(y.pgroup, undefined);
  }
  assert.equal(b.copilot, undefined);
  assert.deepEqual(a.models, b.models); // The Models tab: Claude's and Codex's models only
});

// The fixture's document says nothing of how the plan is billed (its readings are the session
// files'): `billed` gives it the cache's word. `plain`: the same from records without AI Credits
// (an older Copilot CLI's, or as a collector from before issue #53 prints it).
const billed = (d, tb) => ({ ...d, limits: { ...d.limits, copilot: { ...d.limits.copilot, tb } } });
const plain = (() => {
  const d = structuredClone(doc);
  for (const x of [...d.rows, ...d.top]) delete x.aiu;
  for (const x of d.recent) delete x.aiu60;
  return d;
})();

test('Copilot in AI Credits (issue #53): the figures, Burning now and the month\'s split, on a plan billed by tokens', () => {
  const data = prepare(docs(billed(doc, true)), NOW);
  assert.equal(data.credits, true);
  const rv = rangeView(data, 'month', null, NOW, []);
  assert.deepEqual([rv.pgroup.pr, rv.pgroup.credits], [6.25, true]);
  assert.equal(rv.copilot.find((m) => m.id === 'claude-opus-5.5').pr, 5.85);
  assert.equal(rv.copilot.find((m) => m.id === 'gpt-6-luna').pr, 0.4);
  const b = burning(data.recent, 3, ['claude', 'codex', 'copilot']);
  assert.deepEqual(b.copilot.rows.map((x) => x.pr60).sort((x, y) => x - y), [0.4, 2.6]);
  assert.equal(data.top.find((s) => s.from === 'copilot' && s.tok === 7400).pr, 2.6);
  const w = weekView(data, NOW, 'copilot');
  assert.deepEqual([w.pr, w.credits, w.tb], [6.25, true, true]);
  // Points by credits: alpha's old call 3.25 of 6.25, where its multiplier was 15 of 31.
  const pts = Object.fromEntries(w.pts);
  const key = (p) => Object.keys(data.projects).find((k) => data.projects[k].path === `/work/code/${p}`);
  assert.ok(Math.abs(pts[key('alpha')] - 45.2 * 3.25 / 6.25) < 0.01);
  assert.ok(Math.abs(pts[key('gamma')] - 45.2 * 0.4 / 6.25) < 0.01);
  // No row of the reduced data keeps the collector's field.
  assert.ok(data.rows.every((r) => !('aiu' in r)));
});

test('Copilot in premium requests: a plan not billed by tokens, one that doesn\'t say, or records without credits', () => {
  // Counted by its multipliers whatever the records carry, as before issue #53.
  for (const d of [billed(doc, false), doc]) {
    const data = prepare(docs(d), NOW);
    assert.equal(data.credits, undefined);
    const w = weekView(data, NOW, 'copilot');
    assert.deepEqual([w.pr, w.credits, w.tb], [31, false, false]);
    assert.deepEqual([rangeView(data, 'month', null, NOW, []).pgroup.pr, rangeView(data, 'month', null, NOW, []).pgroup.credits], [31, undefined]);
  }
  // Records without credits on a plan billed by tokens: the plan's figure is credits, theirs requests.
  const old = weekView(prepare(docs(billed(plain, true)), NOW), NOW, 'copilot');
  assert.deepEqual([old.pr, old.credits, old.tb], [31, false, true]);
});

test('Copilot in AI Credits on two machines: the newest reading says the unit, records without credits have no charge', () => {
  // This machine's cache is the newest and says tokens; the other machine's Copilot CLI wrote
  // no credits and its reading is older.
  const there = { ...plain, limits: { ...plain.limits, copilot: { ...plain.limits.copilot, at: plain.limits.copilot.at - H, tb: false } } };
  const data = prepare([{ machine: null, doc: billed(doc, true) }, { machine: 'box', doc: there }], NOW);
  assert.equal(data.credits, true);
  const mine = data.rows.filter((r) => r.a === 'copilot');
  assert.deepEqual(mine.filter((r) => r.m === 'box').map((r) => r.pr), [undefined, undefined, undefined]);
  assert.equal(weekView(data, NOW, 'copilot').pr, 6.25); // not 6.25 + 31
  const rv = rangeView(data, 'month', null, NOW, []);
  assert.equal(rv.pgroup.pr, 6.25);
  // The other way round, the older reading's word is not taken.
  const older = { ...there.limits.copilot, tb: true };
  assert.equal(prepare([{ machine: null, doc: billed(doc, false) }, { machine: 'box', doc: { ...there, limits: { ...there.limits, copilot: older } } }], NOW).credits, undefined);
  // A model whose records carry no credits at all says nothing, not 0.
  const some = structuredClone(billed(doc, true));
  for (const r of some.rows) if (r.model === 'gpt-6-luna') delete r.aiu;
  for (const x of some.recent) if (x.model === 'gpt-6-luna') delete x.aiu60;
  const part = prepare(docs(some), NOW);
  const models = rangeView(part, 'month', null, NOW, []).copilot;
  assert.equal(models.find((m) => m.id === 'gpt-6-luna').pr, undefined);
  assert.equal(models.find((m) => m.id === 'claude-opus-5.5').pr, 5.85);
  // Nor does a project's group when none of its models has any, or its hour in Burning now.
  const gamma = Object.keys(part.projects).find((k) => part.projects[k].path === '/work/code/gamma');
  assert.equal('pr' in rangeView(part, 'month', gamma, NOW, []).pgroup, false);
  const hour = burning(part.recent, 3, ['copilot']).copilot.rows;
  assert.deepEqual(hour.map((x) => [x.p === gamma, x.pr60]).sort((a, b) => a[0] - b[0]), [[false, 2.6], [true, undefined]]);
});

test('Copilot in reduce.js: its own agent and group, its requests; BYOK an other model of Copilot\'s', () => {
  const data = prepare(docs(plain), NOW);
  assert.equal(data.credits, undefined);
  assert.equal(data.copilot.entitlement, 300);
  const byok = data.rows.filter((r) => r.from === 'copilot' && r.a === 'other');
  assert.equal(byok.length, 1);
  assert.equal(byok[0].pr, undefined);
  assert.equal(byok[0].cost, 0);
  const rv = rangeView(data, 'month', null, NOW, []);
  assert.deepEqual(rv.copilot.map((m) => m.id).sort(), ['claude-opus-5.5', 'gpt-6-luna']);
  assert.equal(rv.pgroup.pr, 31);
  assert.equal(rv.copilot.find((m) => m.id === 'claude-opus-5.5').pr, 30);
  assert.equal(rv.copilot.find((m) => m.id === 'claude-opus-5.5').name, 'Opus 5.5');
  const other = rv.other.find((m) => m.id === 'my-local-model');
  assert.equal(other.from, 'copilot');
  assert.equal(other.priced, false);
  // Burning now: Copilot's own, with its requests of the hour; the BYOK call is no one's.
  const b = burning(data.recent, 3, ['claude', 'codex', 'copilot']);
  assert.deepEqual(b.copilot.rows.map((x) => x.pr60).sort((x, y) => x - y), [1, 15]);
  assert.ok(b.copilot.rows.every((x) => x.agent === 'copilot'));
  assert.ok(data.recent.some((x) => x.agent === 'other'));
  assert.equal(modelName('claude-sonnet-4.5'), 'Sonnet 4.5');
});

test('Copilot\'s biggest sessions: one mostly on the person\'s own key is an other model\'s', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-copilot-byok-'));
  put(path.join(home, '.copilot', 'session-state', 'b', 'events.jsonl'), jl(
    start(NOW - H, '/work/code/byok'),
    call(NOW - 30 * MIN, 'b1', 'my-local-model', { in: 5000, out: 500, cost: 0 }, { isByok: true }),
    call(NOW - 20 * MIN, 'b2', 'gpt-6-luna', { in: 10, out: 5, cost: 1 }),
  ));
  const d = run(home, ['--no-state', '--no-devcontainers']);
  assert.equal(d.top[0].byokTok, 5500);
  const data = prepare(docs(d), NOW);
  assert.equal(data.top.find((s) => s.from === 'copilot').agent, 'other');
  // A paid session stays Copilot's.
  assert.equal(prepare(docs(doc), NOW).top.filter((s) => s.from === 'copilot').every((s) => s.agent === 'copilot'), true);
});

test('Copilot\'s month: a day a slot from its start, by premium requests, BYOK left out', () => {
  const data = prepare(docs(plain), NOW);
  const w = weekView(data, NOW, 'copilot');
  assert.equal(w.none, false);
  assert.equal(w.month, true);
  assert.equal(w.start, START);
  assert.equal(w.end, RESETS);
  assert.equal(w.pct, 45.2);
  assert.equal(w.entitlement, 300);
  assert.equal(w.pr, 31);
  assert.equal(w.times[1] - w.times[0], DAY);
  assert.equal(w.times.length, Math.ceil((NOW - START) / DAY) + 1);
  // Points by requests: alpha's old call 15, beta's 15, gamma's 1.
  const pts = Object.fromEntries(w.pts);
  const key = (p) => Object.keys(data.projects).find((k) => data.projects[k].path === `/work/code/${p}`);
  assert.ok(Math.abs(pts[key('alpha')] - 45.2 * 15 / 31) < 0.01);
  assert.ok(Math.abs(pts[key('gamma')] - 45.2 * 1 / 31) < 0.01);
  // The pace over the month's usable days.
  assert.equal(w.pace.state, 'ok');
  assert.ok(w.even.length > 2 * 29);
  assert.ok(Math.abs(w.even[w.even.length - 1][1] - 100) < 1e-9);
  // A reading of an ended month is stale: no month shown, its usage still is.
  const late = weekView(data, RESETS + H, 'copilot');
  assert.equal(late.none, true);
  assert.equal(late.stale, RESETS);
});

// ------------------------------------------------------------------ limits.js, pace.js

test('pace over a month: the week\'s results unchanged, the month counted to its end', () => {
  // From a local midnight to the one 30 calendar days on: 30 usable days in any time zone, clock
  // changes included (Nov 1 in New York), since none falls between 08:00 and midnight.
  const from = new Date(2026, 10, 1).getTime();
  assert.equal(usableMsBetween(from, new Date(2026, 11, 1).getTime(), MONTH_MAX_DAYS), 30 * USABLE_DAY_MS);
  // The week's loops stop at 10 days, as the statusline's do.
  assert.ok(usableMsBetween(from, from + 30 * DAY) <= 10 * USABLE_DAY_MS);
  assert.deepEqual(pace(40, NOW + 3 * DAY, NOW), pace(40, NOW + 3 * DAY, NOW, WEEK_MS));
  const p = pace(45, RESETS, NOW, RESETS - START, MONTH_MAX_DAYS);
  assert.equal(p.state, 'ok');
  assert.ok(p.projected > 45 && p.projected < 70, String(p.projected));
});

test('the month\'s words: "Copilot\'s month is dry", using % a day over its days', () => {
  const b = limitBlock(100, RESETS, RESETS - START, NOW);
  assert.equal(verdict('Copilot', b, null, NOW).one, "Copilot's month is dry.");
  const c = limitBlock(45.2, RESETS, RESETS - START, NOW);
  assert.match(verdict('Copilot', c, null, NOW).two, /^Using \d+(\.\d)?% a day\./);
  const w = limitBlock(40, NOW + 3 * DAY, WEEK_MS, NOW);
  assert.equal(verdict('Claude', { ...w, pace: { state: 'out' } }, null, NOW).one, "Claude's week is dry.");
});

test('the widget: Copilot\'s reading from the limits step, its row, old after 6 hours, all three will last', () => {
  const home = cacheHome([entry('2026-11-24T03:41:00.000-08:00', 54.8, RESETS)]);
  const r = limitsStep(home).copilot;
  assert.match(r.cacheKey, /^[a-f0-9]{64}$/);
  assert.deepEqual(r, { at: NOW - 19 * MIN, cacheKey: r.cacheKey, unlimited: false, resets: RESETS, start: START, pct: 45.2, entitlement: 300 });
  const claude = { at: NOW - MIN, pct: 10, resets: NOW + 6 * DAY, samples: [] };
  const codex = { week: { pct: 10, resets: NOW + 6 * DAY, windowMs: WEEK_MS, samples: [] }, short: null };
  const rows = widgetRows(claude, codex, NOW, { ...r, pct: 10 });
  assert.deepEqual(rows.map((x) => x.agent), ['claude', 'codex', 'copilot']);
  const cp = rows[2];
  assert.equal(cp.month, true);
  assert.equal(cp.weekly, false);
  assert.equal(widgetForecast(rows, null).words, 'all will last');
  assert.equal(widgetForecast(rows.slice(0, 2), null).words, 'both will last');
  const old = widgetRows(null, null, NOW + 7 * H, r)[0];
  assert.equal(old.old, true);
  assert.match(old.words, /^45% used as of /);
  // Without Copilot, the rows are the two of before.
  assert.deepEqual(widgetRows(claude, codex, NOW), widgetRows(claude, codex, NOW, null));
});

test('each registered agent has a usage switch, with separate quota and Other models capabilities', () => {
  assert.ok(AGENT_IDS.includes('opencode'));
  assert.deepEqual(QUOTA_AGENT_IDS, ['claude', 'codex', 'copilot', 'mistral', 'agy']);
  for (const a of AGENTS) {
    for (const k of ['id', 'name', 'long', 'icon', 'files', 'cost']) assert.ok(a[k], `${a.id} ${k}`);
    assert.equal(hasQuota(a), QUOTA_AGENT_IDS.includes(a.id));
    assert.equal(hasQuota(a.id), hasQuota(a));
    assert.equal(usesOtherRules(a), ['claude', 'codex'].includes(a.id));
    assert.equal(usesOtherRules(a.id), usesOtherRules(a));
  }
  const store = { [agentKey('codex')]: false, [agentKey('claude')]: true };
  const shared = (k) => store[k];
  assert.equal(agentOn(shared, 'claude'), true);
  assert.equal(agentOn(shared, 'codex'), false);
  assert.equal(agentOn(shared, 'copilot'), true);
  assert.deepEqual(agentsOn(shared), AGENT_IDS.filter(id => id !== 'codex'));
});

test('cache trails isolate logins across scans, old state, session snapshots and switches back', t => {
  const home = cacheHome([], true);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const state = path.join(home, 'history');
  const file = path.join(state, 'copilot.json');
  put(file, JSON.stringify({ v: 1, months: { [RESETS]: [[NOW - H, 99]], [OLD_RESETS]: [[OLD_RESETS - H, 80]] } }));
  const first = entry(iso(NOW - 18 * MIN), 10, RESETS);
  const second = entry(iso(NOW - 17 * MIN), 90, RESETS);
  const scan = (poll, saved = true) => run(home, [...(poll ? ['--limits'] : []), '--no-devcontainers',
    ...(saved ? ['--state', state] : ['--no-state'])]).limits.copilot;
  put(cacheFile(home), cacheText([first]));
  const a = scan(false);
  assert.equal(a.month.pct, 90);
  assert.deepEqual(a.months, [{ resets: OLD_RESETS, peak: 80 }]);
  assert.deepEqual(a.cacheMonths, []);
  put(cacheFile(home), cacheText([first, second]));
  for (const saved of [false, true]) {
    const light = scan(true, saved), full = scan(false, saved);
    assert.notEqual(full.cacheKey, a.cacheKey);
    assert.equal(light.cacheKey, full.cacheKey);
    assert.equal(light.pct, 10);
    assert.deepEqual(full.month.trail, [[NOW - 17 * MIN, 10]]);
  }
  put(cacheFile(home), cacheText([entry(iso(NOW - 14 * MIN), 20, RESETS)]));
  const held = scan(false);
  assert.equal(held.cacheKey, a.cacheKey);
  assert.equal(held.month.pct, 90);
  assert.equal(scan(true).pct, 90);
  put(cacheFile(home), cacheText([entry(iso(NOW - 3 * MIN), 20, RESETS)]));
  assert.equal(scan(true).pct, 80);
  assert.equal(scan(false).month.pct, 80);
  assert.equal(JSON.parse(fs.readFileSync(file)).entries.length, 2);
  assert.equal(fs.readFileSync(file, 'utf8').includes('v1:0'), false);
  put(cacheFile(home), cacheText([]));
  const session = scan(false);
  assert.equal(session.cacheKey, undefined);
  assert.equal(scan(true), null);
});

test('both collectors date a cache observation separately from startup, including deletion', t => {
  const home = cacheHome([entry(iso(NOW - MIN), 70, RESETS)]);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hook = path.join(home, 'clock.cjs');
  put(hook, `let clock = ${NOW}; Date.now = () => ++clock;`);
  for (const exists of [true, false]) {
    if (!exists) fs.unlinkSync(cacheFile(home));
    for (const mode of [[], ['--limits']]) {
      const r = spawnSync(process.execPath, ['--require', hook, SCRIPT, '--home', home, '--no-state',
        '--no-devcontainers', '--no-rg', ...mode], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const doc = JSON.parse(r.stdout);
      assert.ok(doc.cacheAt > doc.at);
      assert.equal(Boolean(doc.limits.copilot), exists);
    }
  }
});
