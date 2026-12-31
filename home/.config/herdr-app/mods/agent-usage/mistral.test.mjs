import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepare, rangeView, weekView } from './reduce.js';
import { beginCheck, quotaFlags, quotaPrefs } from './subscriptions.js';

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const now = 1800000000000;
const flag = '--mistral-quota-network';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-mistral-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const run = (args = [], env = {}) => {
    const stdout = execFileSync(process.execPath, [collector, '--home', home, '--now', String(now),
      '--no-devcontainers', '--no-state', ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    assert.doesNotMatch(stdout, /private-/);
    return JSON.parse(stdout);
  };
  return { home, run };
}

test('Vibe counts each accepted reply once and adds only the usage missing from rotated journals', t => {
  const { home, run } = fixture(t);
  const dir = path.join(home, '.vibe', 'logs', 'session', 'unified', 'demo');
  const journal = path.join(dir, 'journal');
  fs.mkdirSync(journal, { recursive: true });
  const usage = { input_tokens: 80, cached_input_tokens: 30, output_tokens: 12 };
  const reply = { type: 'core_input', sequence: 7, payload: { input: {
    determinism: { time_unix_ms: now - 1000 },
    command: { type: 'completion_succeeded', result: { usage, text: 'private-content' } },
  } } };
  const write = (name, rows) => fs.writeFileSync(path.join(journal, name),
    rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  write('0000000000000001.jsonl', [reply, { ...reply, type: 'action_result', sequence: 8 }]);
  write('0000000000000007.jsonl', [reply]);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ config: { model_name: 'demo-model' } }));
  fs.writeFileSync(path.join(dir, 'listing-summary.json'), JSON.stringify({ entry: {
    metadata: { cwd: '/work/demo' }, session: { title: '  Review sample  ', createdAt: now - 86400000,
      tokenUsage: { inputTokens: 120, cachedInputTokens: 40, outputTokens: 20 } },
  } }));
  const doc = run();
  assert.deepEqual(run(['--no-rg']).rows, doc.rows);
  const recent = doc.rows.find(r => r.n === 1), earlier = doc.rows.find(r => r.n === 0);
  assert.deepEqual([recent.in, recent.cr, recent.out], [50, 30, 12]);
  assert.deepEqual([earlier.in, earlier.cr, earlier.out], [30, 10, 8]);
  assert.equal(doc.top[0].title, 'Review sample');
  assert.equal(doc.top[0].n, 1);
  assert.equal(doc.top[0].tok, 140);
  assert.equal(doc.recent[0].tok60, 92);
  const data = prepare([{ machine: null, doc }], now);
  const range = rangeView(data, 'week', null, now, []);
  assert.equal(range.biggest[0].title, 'Review sample');
  const summary = path.join(dir, 'listing-summary.json');
  const saved = JSON.parse(fs.readFileSync(summary));
  for (const title of [undefined, '  ', { text: 'private-title' }]) {
    saved.entry.session.title = title;
    fs.writeFileSync(summary, JSON.stringify(saved));
    assert.equal(run().top[0].title, null);
  }
  assert.equal(range.byAgent.mistral.T, 140);
  assert.equal(range.byAgent.mistral.cost, 0);
  assert.equal(recent.model, 'demo-model');
  assert.equal(recent.project, '/work/demo');
  assert.deepEqual(run(['--no-mistral']).rows, []);
});

test('Vibe logs preserve reply dates and count migrated journal entries once', t => {
  const { home, run } = fixture(t);
  const dir = path.join(home, '.vibe', 'logs', 'session', 'unified', 'demo');
  for (const name of ['logs', 'journal']) fs.mkdirSync(path.join(dir, name), { recursive: true });
  const reply = (sequence, time_unix_ms) => JSON.stringify({ type: 'core_input', sequence, payload: { input: {
    determinism: { time_unix_ms }, command: { type: 'completion_succeeded',
      result: { usage: { input_tokens: 10, cached_input_tokens: 3, output_tokens: 2 } } },
  } } });
  const first = reply(3, now - 86400000);
  const log = path.join(dir, 'logs', '0000000000000001-' + 'a'.repeat(32) + '.jsonl');
  const model = JSON.stringify({ type: 'projection_delta', sequence: 2,
    payload: { session_api: { agent_config: { completion: { model: 'sample' } } } } });
  fs.writeFileSync(path.join(dir, 'journal', 'old.jsonl'), first + '\n');
  fs.writeFileSync(path.join(dir, 'logs', 'other.jsonl'), reply(7, now) + '\n');
  fs.writeFileSync(log, [model, first, reply(4, now - 1000), reply(5, now)].join('\n'));
  const scan = () => {
    const doc = run();
    assert.deepEqual(run(['--no-rg']).rows, doc.rows);
    return doc;
  };
  const doc = scan();
  assert.equal(doc.rows.length, 2);
  assert.notEqual(doc.rows[0].d, doc.rows[1].d);
  for (const r of doc.rows) assert.deepEqual([r.model, r.n, r.in, r.cr, r.out], ['sample', 1, 7, 3, 2]);
  fs.appendFileSync(log, '\n');
  assert.equal(scan().top[0].tok, 36);
});

test('rotating a Vibe journal keeps saved replies on their day and recovers only unseen tokens', t => {
  const { home, run } = fixture(t);
  const dir = path.join(home, '.vibe', 'logs', 'session', 'unified', 'demo');
  const file = path.join(dir, 'journal', 'segment.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const day = 86400000;
  const reply = { type: 'core_input', sequence: 7, payload: { input: {
    determinism: { time_unix_ms: now - 10 * day },
    command: { type: 'completion_succeeded', result: {
      usage: { input_tokens: 80, cached_input_tokens: 30, output_tokens: 20 },
    } },
  } } };
  fs.writeFileSync(file, JSON.stringify(reply) + '\n');
  const summary = inputTokens => fs.writeFileSync(path.join(dir, 'listing-summary.json'), JSON.stringify({
    entry: { session: { createdAt: now - 12 * day, tokenUsage: { inputTokens, cachedInputTokens: 30, outputTokens: 20 } } },
  }));
  const collect = (at = now) => run(['--state', path.join(home, 'state'), '--now', String(at)]);
  summary(80);
  const original = collect();
  assert.equal(original.rows.length, 1);
  fs.unlinkSync(file);
  assert.deepEqual(collect().rows, original.rows);
  summary(95);
  const recovered = collect(now + day);
  assert.equal(recovered.rows.length, 2);
  // Used after the first scan, so not on the session's first day.
  const unseen = recovered.rows.find(r => r.d > original.rows[0].d);
  assert.deepEqual([unseen.in, unseen.cr, unseen.out, unseen.n], [15, 0, 0, 0]);
  assert.equal(recovered.top[0].tok, 115);
  assert.deepEqual(collect(now + day).rows, recovered.rows);
});

test('Vibe tokens used between two scans count between them, though only the last reply is left', t => {
  const { home, run } = fixture(t);
  const root = path.join(home, '.vibe'), dir = path.join(root, 'logs', 'session', 'unified', 'demo');
  const day = 86400000, minute = 60000, start = now - 12 * day;
  let sequence = 0, tokens = 0;
  // Vibe deletes the journal of the turn before.
  const turns = (count, at) => {
    for (let i = 0; i < count; i++) {
      fs.rmSync(path.join(dir, 'journal'), { recursive: true, force: true });
      fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'journal', `${++sequence}.jsonl`), JSON.stringify({ type: 'core_input', sequence, payload: { input: {
        determinism: { time_unix_ms: at + i * minute },
        command: { type: 'completion_succeeded', result: { usage: { input_tokens: 8, cached_input_tokens: 3, output_tokens: 2 } } },
      } } }) + '\n');
    }
    tokens += count;
    fs.writeFileSync(path.join(dir, 'listing-summary.json'), JSON.stringify({ entry: { session: { createdAt: start,
      tokenUsage: { inputTokens: 8 * tokens, cachedInputTokens: 3 * tokens, outputTokens: 2 * tokens } } } }));
  };
  // [replies, tokens] by day, oldest first.
  const scan = at => {
    const days = new Map();
    for (const r of run(['--state', path.join(home, 'state'), '--now', String(at)]).rows) {
      const sum = days.get(r.d) ?? [0, 0];
      days.set(r.d, [sum[0] + r.n, sum[1] + r.in + r.cr + r.cw + r.out]);
    }
    return [...days].sort(([a], [b]) => a < b ? -1 : 1).map(([, sum]) => sum);
  };

  turns(10, start);
  assert.deepEqual(scan(start + 20 * minute), [[1, 100]]);
  turns(10, start + day);
  assert.deepEqual(scan(start + day + 20 * minute), [[1, 100], [1, 100]]);
  // Two scans in an hour, then none for a day.
  turns(3, start + 2 * day);
  assert.deepEqual(scan(start + 2 * day + 5 * minute), [[1, 100], [1, 100], [1, 30]]);
  turns(3, start + 2 * day + 6 * minute);
  assert.deepEqual(scan(start + 2 * day + 10 * minute), [[1, 100], [1, 100], [2, 60]]);
  turns(5, start + 4 * day);
  const all = [[1, 100], [1, 100], [2, 60], [1, 50]];
  assert.deepEqual(scan(start + 4 * day + 20 * minute), all);
  assert.deepEqual(scan(now), all);
  fs.rmSync(root, { recursive: true });
  assert.deepEqual(scan(now), all);
});

test('a Vibe total written after its reply was read keeps the sum and the days', t => {
  const { home, run } = fixture(t);
  const dir = path.join(home, '.vibe', 'logs', 'session', 'unified', 'demo');
  const day = 86400000, start = now - 12 * day;
  fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
  const reply = (sequence, at, input_tokens) => fs.writeFileSync(path.join(dir, 'journal', `${sequence}.jsonl`),
    JSON.stringify({ type: 'core_input', sequence, payload: { input: { determinism: { time_unix_ms: at },
      command: { type: 'completion_succeeded', result: { usage: { input_tokens, output_tokens: 0 } } } } } }) + '\n');
  const total = inputTokens => fs.writeFileSync(path.join(dir, 'listing-summary.json'),
    JSON.stringify({ entry: { session: { createdAt: start, tokenUsage: { inputTokens, outputTokens: 0 } } } }));
  const scan = at => run(['--state', path.join(home, 'state'), '--now', String(at)]).rows.map(r => [r.n, r.in]);

  reply(1, start, 10);
  total(10);
  assert.deepEqual(scan(start + 1000), [[1, 10]]);
  // The second reply is there, the total not yet.
  reply(2, start + day, 40);
  assert.deepEqual(scan(start + day + 1000), [[1, 10], [1, 40]]);
  total(50);
  assert.deepEqual(scan(start + 2 * day), [[1, 10], [1, 40]]);
  // Five more tokens without a reply count after the last scan.
  total(55);
  assert.deepEqual(scan(start + 3 * day), [[1, 10], [1, 40], [0, 5]]);
});

test('a reply recovered after its session summary was saved moves its tokens to its own day', t => {
  const { home, run } = fixture(t);
  const dir = path.join(home, '.vibe', 'logs', 'session', 'unified', 'demo');
  const day = 86400000;
  fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ config: { model_name: 'demo-model' } }));
  fs.writeFileSync(path.join(dir, 'listing-summary.json'), JSON.stringify({ entry: {
    metadata: { cwd: '/work/demo' }, session: { createdAt: now - 12 * day,
      tokenUsage: { inputTokens: 80, cachedInputTokens: 30, outputTokens: 20 } },
  } }));
  const reply = (sequence, ago, input_tokens, cached_input_tokens, output_tokens) =>
    fs.writeFileSync(path.join(dir, 'journal', `${sequence}.jsonl`), JSON.stringify({ type: 'core_input', sequence, payload: { input: {
      determinism: { time_unix_ms: now - ago * day },
      command: { type: 'completion_succeeded', result: { usage: { input_tokens, cached_input_tokens, output_tokens } } },
    } } }) + '\n');
  const state = ['--state', path.join(home, 'state')];
  // [replies, tokens] by day, oldest first.
  const days = doc => doc.rows.map(r => [r.n, r.in + r.cr + r.cw + r.out]);

  const estimate = run(state);
  assert.deepEqual(days(estimate), [[0, 100]]);

  reply(7, 10, 50, 20, 10);
  const partial = run(state);
  assert.deepEqual(days(partial), [[0, 40], [1, 60]]);
  assert.equal(partial.rows[0].d, estimate.rows[0].d);

  reply(8, 9, 30, 10, 10);
  const exact = run(state);
  assert.deepEqual(days(exact), [[1, 60], [1, 40]]);
  assert.ok(exact.rows[0].d > estimate.rows[0].d);
  assert.deepEqual(run(state).rows, exact.rows);

  fs.rmSync(path.join(home, '.vibe'), { recursive: true });
  const deleted = run(state);
  assert.deepEqual(deleted.rows, exact.rows);
  assert.deepEqual(deleted.sessions, exact.sessions);
  assert.deepEqual(run([...state, '--no-mistral']).rows, []);
});

test('Vibe replies keep the model they ran on when the session changes models', t => {
  const { home, run } = fixture(t);
  const dir = path.join(home, '.vibe', 'logs', 'session', 'unified', 'demo');
  const json = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), JSON.stringify(value) + '\n');
  };
  const config = model => ({ session_api: { agent_config: { completion: { model } } } });
  const change = (sequence, model) => json(`journal/${sequence}.jsonl`, { type: 'projection_delta', sequence, payload: config(model) });
  const reply = (sequence, input_tokens) => json(`journal/${sequence}.jsonl`, { type: 'core_input', sequence, payload: { input: {
    determinism: { time_unix_ms: now - 1000 + sequence },
    command: { type: 'completion_succeeded', result: { usage: { input_tokens, output_tokens: 0 } } },
  } } });
  const state = ['--state', path.join(home, 'state')];
  const models = (...args) => Object.fromEntries(run([...state, ...args]).rows.map(r => [r.model, r.in]));

  json('meta.json', { config: { model_name: 'last-model' } });
  reply(2, 1);
  json('generations/0000000000000004/projection-state.json', config('first-model'));
  reply(5, 10);
  change(6, 'second-model');
  reply(7, 100);
  // The reply before any recorded model falls back to the session's.
  const expected = { 'last-model': 1, 'first-model': 10, 'second-model': 100 };
  assert.deepEqual(models('--no-rg'), expected);
  assert.deepEqual(models(), expected);

  // Vibe rotates the old segments and snapshots away. What was saved stays.
  fs.rmSync(path.join(dir, 'generations'), { recursive: true });
  fs.rmSync(path.join(dir, 'journal', '6.jsonl'));
  assert.deepEqual(models(), expected);
  fs.rmSync(path.join(dir, 'journal'), { recursive: true });
  assert.deepEqual(models(), expected);
});

test('Vibe reads the month and optional week through one opt-in ephemeral session', t => {
  const { home, run } = fixture(t);
  const cli = path.join(home, 'fake vibe.mjs'), log = path.join(home, 'calls');
  fs.writeFileSync(cli, `
    import assert from 'node:assert/strict';
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const { log, budget, keyBudget, keyExit } = JSON.parse(process.env.FAKE_DATA);
    const keyed = process.env.MISTRAL_API_KEY === 'private-test-key';
    for await (const line of createInterface({ input: process.stdin })) {
      const { jsonrpc, id, method, params } = JSON.parse(line);
      appendFileSync(log, (keyed && method === 'initialize' ? 'initialize-key' : method) + '\\n');
      assert.equal(jsonrpc, '2.0');
      if (method === 'initialize') assert.equal(params.clientInfo.entrypoint, 'programmatic');
      if (method === 'initialized') continue;
      if (method === 'session/start') {
        assert.equal(params.kind, 'ephemeral');
        assert.equal(params.firstTurn, undefined);
        assert.deepEqual(params.agentConfig.disabledTools, ['*']);
      }
      const { error: failure, status = 'ready', ...reading } = (keyed ? keyBudget : budget) ?? {};
      if (failure && method === 'session/start') {
        console.log(JSON.stringify({ jsonrpc, id, error: { code: failure, message: 'private-message' } }));
        continue;
      }
      if (method === 'account/read') assert.equal(params.sessionId, 'private-session');
      const result = method === 'session/start' ? { state: { session: { id: 'private-session' } } }
        : method === 'account/read' ? { account: { name: 'private-name', status, budget: reading.resetAt || reading.windows ? reading : null } } : {};
      console.log(JSON.stringify({ jsonrpc, id, result }));
    }
    if (keyed) process.exitCode = keyExit;
  `);
  const resets = now + 86400000;
  const read = (args, budget = { usagePercentage: 23, resetAt: new Date(resets).toISOString() }, keyBudget, keyExit = 0) => {
    fs.writeFileSync(log, '');
    const doc = run(args, { HERDR_USAGE_VIBE_APP_SERVER: JSON.stringify([process.execPath, cli]),
      MISTRAL_API_KEY: keyBudget === undefined ? undefined : 'private-test-key',
      FAKE_DATA: JSON.stringify({ log, budget, keyBudget, keyExit }) });
    return { doc, calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  };
  const prefs = quotaPrefs(key => key === 'agent-usage.mistralQuotaNetwork' ? true : undefined);
  assert.deepEqual(quotaFlags(['mistral'], prefs), [flag, '--omp-quotas']);
  for (const args of [[], ['--limits'], [flag, '--no-mistral'], [flag, '--agy-limits']]) {
    assert.deepEqual(read(args).calls, []);
  }
  const poll = read([flag, '--limits']);
  assert.deepEqual(poll.calls, ['initialize', 'initialized', 'session/start', 'account/read']);
  const zero = { usagePercentage: 0, resetAt: new Date(resets).toISOString() };
  const end = now + 2 * 86400000;
  const week = { name: 'week', usagePercentage: 105, resetsAt: new Date(end).toISOString() };
  const both = { ...zero, usagePercentage: 23, windows: [{ ...week, name: 'private-other' }, week] };
  for (const args of [[flag], [flag, '--limits']]) {
    const result = read(args, both);
    assert.deepEqual(result.calls, poll.calls);
    assert.deepEqual(result.doc.limits.mistral, { ...poll.doc.limits.mistral, week: { pct: 100, resets: end } });
  }
  assert.equal(read([flag], both, zero).doc.limits.mistral.week, undefined);
  const onlyWeek = read([flag], { windows: [{ ...week, usagePercentage: 0 }] });
  assert.deepEqual(onlyWeek.doc.limits.mistral, { at: now, week: { pct: 0, resets: end } });
  for (const change of [{ name: 'other' }, { resetsAt: null }, { resetsAt: new Date(now).toISOString() },
    { resetsAt: 'bad' }, { usagePercentage: -1 }, { usagePercentage: '5' }]) {
    assert.deepEqual(read([flag], { ...both, windows: [null, { ...week, ...change }] }).doc.limits.mistral, poll.doc.limits.mistral);
  }
  assert.deepEqual(read(['--limits'], undefined, zero).calls, []);
  const keyed = read([flag, '--limits'], undefined, zero);
  assert.equal(keyed.doc.limits.mistral.month.pct, 0);
  assert.deepEqual(keyed.calls, ['initialize-key', 'initialized', 'session/start', 'account/read']);
  // A failed shutdown must not replace the key's budget with the browser login's.
  const failedExit = read([flag, '--limits'], undefined, zero, 1);
  assert.deepEqual(failedExit.doc.limits.mistral, keyed.doc.limits.mistral);
  assert.deepEqual(failedExit.calls, keyed.calls);
  const fallback = read([flag], undefined, null);
  assert.deepEqual(fallback.calls, [...keyed.calls, ...poll.calls]);
  assert.deepEqual(fallback.doc.limits.mistral, poll.doc.limits.mistral);
  const { doc } = read([flag, '--no-quotas']);
  assert.deepEqual(doc.limits.mistral, poll.doc.limits.mistral);
  const view = weekView(prepare([{ machine: null, doc }], now), now, 'mistral');
  assert.equal(view.month, true);
  assert.equal(view.end, resets);
  assert.equal(view.pct, 23);
  assert.equal(read([flag], { usagePercentage: 0, resetAt: new Date(resets).toISOString() }).doc.limits.mistral.month.pct, 0);
  for (const budget of [null, { usagePercentage: 75, resetAt: new Date(now).toISOString() }]) {
    assert.equal(read([flag], budget).doc.limits.mistral, undefined);
  }

  // Only a missing sign-in marks Mistral as signed out. A check that could not tell keeps the state.
  const state = { 'agent-usage.mistralQuotaNetwork': true };
  const shared = key => state[key];
  const signedOut = () => quotaPrefs(shared).mistralSignedOut;
  const check = (budget, keyBudget) => {
    const finish = beginCheck(shared, (key, value) => { state[key] = value; }, 'mistral');
    const during = signedOut();
    const { limits } = read([flag, '--limits'], budget, keyBudget).doc;
    finish(limits.mistral, limits.mistralSignedOut);
    return [during, signedOut()];
  };
  const unauthorized = { error: 'unauthorized' }, failure = { error: 'internal_error' };
  assert.deepEqual(check(failure), [false, false]);
  assert.deepEqual(check(failure, unauthorized), [false, false]);
  assert.deepEqual(check(unauthorized, zero), [false, false]);
  assert.deepEqual(check(unauthorized), [false, true]);
  assert.deepEqual(check(failure), [true, true]);
  assert.deepEqual(check(zero), [true, false]);
  assert.deepEqual(check(unauthorized, null), [false, true]);
  assert.deepEqual(check(null), [true, false]); // Signed in, on a plan without a budget.
  // The session can start on a sign-in that the account request then finds rejected or gone.
  assert.deepEqual(check({ status: 'unavailable' }), [false, false]);
  assert.deepEqual(check({ status: 'unauthorized' }), [false, true]);
  assert.deepEqual(check({ status: 'unavailable' }), [true, true]);
  assert.deepEqual(check(null), [true, false]);
  assert.deepEqual(check({ status: 'missing_key' }), [false, true]);
  assert.deepEqual(check(zero, { status: 'unauthorized' }), [true, false]);
});

test('a signed-out Vibe on another machine leaves this computer alone', () => {
  const state = { 'agent-usage.mistralQuotaNetwork': true };
  const shared = key => state[key];
  beginCheck(shared, (key, value) => { state[key] = value; }, 'mistral', 'example-host')(undefined, true);
  assert.equal(state['agent-usage.onlineChecks'][0].signedOut, true);
  assert.equal(quotaPrefs(shared).mistralSignedOut, false);
});
