// node --test agy.test.mjs
// Antigravity CLI (agy) collection and quota tests (POSIX & Windows-safe).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const NOW = Date.parse('2026-11-24T10:30:00Z');
const H = 3_600_000;

function homeOf(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-agy-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const jl = (...items) => items.map((x) => JSON.stringify(x)).join('\n') + '\n';

function run(home, extra = [], envExtra = {}) {
  const out = execFileSync(process.execPath, [SCRIPT, '--home', home, '--now', String(NOW), ...extra], {
    encoding: 'utf8',
    timeout: 19_000,
    env: { ...process.env, HERDR_USAGE_SQLITE: '', HERDR_USAGE_AGY: '[]', TZ: 'Europe/Rome', ...envExtra },
  });
  return JSON.parse(out);
}

function makeFakeAgy(dir, payload) {
  const file = path.join(dir, 'fake-agy.mjs');
  put(file, `
import fs from 'node:fs';
if (process.env.HERDR_USAGE_AGY_MARKER) fs.writeFileSync(process.env.HERDR_USAGE_AGY_MARKER, 'called');
if (process.argv[2] !== 'usage' || !process.argv.includes('--json')) process.exit(1);
process.stdout.write(${JSON.stringify(JSON.stringify(payload))});
`);
  return JSON.stringify([process.execPath, file]);
}

test('Agy: brain transcripts, sqlite metadata, history fallback, subagents and Windows URIs', async t => {
  const home = homeOf(t);
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  const mainId = '11111111-1111-1111-1111-111111111111';
  const subId = '22222222-2222-2222-2222-222222222222';
  const histId = '33333333-3333-3333-3333-333333333333';
  const winId = '44444444-4444-4444-4444-444444444444';
  fs.mkdirSync(agyDir, { recursive: true });

  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) return t.skip('fixture requires node:sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(agyDir, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER)');
  db.exec('CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO conversation_parents VALUES (?)').run(winId);
  const ins = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)');
  ins.run(mainId, 'An agy session', JSON.stringify(['file:///work/agy-app']), '', 0);
  ins.run(subId, 'Subagent task', JSON.stringify(['file:///work/agy-app']), mainId, 1);
  ins.run(winId, 'Windows task', JSON.stringify(['file:///C:/work/demo/win-app']), '', 0);
  db.close();

  put(path.join(agyDir, 'history.jsonl'), jl(
    { conversationId: histId, workspace: '/work/from-history', timestamp: NOW - H },
  ));

  put(path.join(agyDir, 'brain', mainId, '.system_generated', 'logs', 'transcript.jsonl'), jl(
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-11-24T10:00:00Z', content: 'hi' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T10:00:05Z', model: 'gemini-4-neon-high', input_tokens: 1000, cache_read_tokens: 4000, output_tokens: 250 },
    // Duplicate step_index overwrites rather than double-counting.
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T10:00:06Z', model: 'gemini-4-neon-high', input_tokens: 1000, cache_read_tokens: 4000, output_tokens: 250 },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T10:05:00Z', model: 'gemini-4-neon-high', input_tokens: 500, cache_read_tokens: 5000, output_tokens: 150 },
  ));
  // transcript_full.jsonl beside transcript.jsonl must not be double-counted.
  put(path.join(agyDir, 'brain', mainId, '.system_generated', 'logs', 'transcript_full.jsonl'), jl(
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T10:00:05Z', model: 'gemini-4-neon-high', input_tokens: 999999, cache_read_tokens: 0, output_tokens: 1 },
  ));
  put(path.join(agyDir, 'brain', subId, '.system_generated', 'logs', 'transcript.jsonl'), jl(
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T10:10:00Z', model: 'gemini-3.8-flash-high', input_tokens: 200, cache_read_tokens: 300, output_tokens: 50 },
  ));
  put(path.join(agyDir, 'brain', histId, '.system_generated', 'logs', 'transcript.jsonl'), jl(
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T09:00:00Z', input_tokens: 100, cache_read_tokens: 0, output_tokens: 20 },
  ));
  put(path.join(agyDir, 'brain', winId, '.system_generated', 'logs', 'transcript.jsonl'), jl(
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T08:00:00Z', model: 'gemini-4-hydrogen-high', input_tokens: 300, cache_read_tokens: 100, output_tokens: 40 },
  ));

  const fakeAgy = makeFakeAgy(home, {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          { name: 'Gemini Models', buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.875, reset_time: '2026-12-01T10:00:00Z' },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 0.6, reset_time: '2026-11-24T15:00:00Z' },
          ] },
          { name: 'Claude and GPT models', buckets: [
            { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-02T10:00:00Z' },
            { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-11-24T14:00:00Z' },
          ] },
        ],
      },
    },
  });

  const marker = path.join(home, 'agy-called');
  const env = { HERDR_USAGE_AGY: fakeAgy, HERDR_USAGE_AGY_MARKER: marker };
  const localOnly = run(home, ['--no-devcontainers'], env);
  assert.ok(localOnly.rows.some((r) => r.agent === 'agy'));
  assert.equal(localOnly.limits.agy, undefined);
  assert.equal(fs.existsSync(marker), false);

  // Even explicitly enabling quota commands doesn't change the ordinary sidebar poll.
  run(home, ['--limits', '--agy-quota-network'], env);
  assert.equal(fs.existsSync(marker), false);

  const doc = run(home, ['--no-devcontainers', '--agy-quota-network'], env);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'called');
  const mainRow = doc.rows.find((r) => r.agent === 'agy' && r.project === '/work/agy-app' && !r.sub);
  assert.ok(mainRow);
  assert.equal(mainRow.model, 'gemini-4-neon-high');
  assert.deepEqual([mainRow.in, mainRow.out, mainRow.cr, mainRow.cw, mainRow.n, mainRow.cost], [1500, 400, 9000, 0, 2, null]);
  assert.equal(mainRow.d, '2026-11-24');
  assert.equal(mainRow.h, 11);

  const subRow = doc.rows.find((r) => r.agent === 'agy' && r.project === '/work/agy-app' && r.sub);
  assert.ok(subRow);
  assert.equal(subRow.model, 'gemini-3.8-flash-high');
  assert.equal(subRow.in + subRow.out + subRow.cr, 550);

  const histRow = doc.rows.find((r) => r.agent === 'agy' && r.project === '/work/from-history');
  assert.ok(histRow);
  assert.equal(histRow.model, 'unknown');

  const winRow = doc.rows.find((r) => r.agent === 'agy' && r.project === 'C:/work/demo/win-app');
  assert.ok(winRow);
  assert.equal(winRow.sub, true);

  const topMain = doc.top.find((t) => t.sessionId === mainId);
  assert.equal(topMain.title, 'An agy session');
  assert.equal(topMain.tok, 10900);
  assert.deepEqual(topMain.models['gemini-4-neon-high'], [10900, null, 1500, 400, 0, 9000]);

  const recentMain = doc.recent.find((r) => r.agent === 'agy' && r.model === 'gemini-4-neon-high');
  assert.equal(recentMain.tok60, 10900);

  assert.equal(doc.limits.agy.gemini.week.pct, 12.5);
  assert.equal(doc.limits.agy.gemini.week.resets, Date.parse('2026-12-01T10:00:00Z'));
  assert.equal(doc.limits.agy.gemini.fiveHour.pct, 40);
  assert.equal(doc.limits.agy.gemini.fiveHour.resets, Date.parse('2026-11-24T15:00:00Z'));

  assert.equal(doc.limits.agy.gemini.label, 'Agy Gemini');
  const third = doc.limits.agy['3p'];
  assert.equal(third.label, 'Agy Claude/GPT');
  assert.equal(third.week.pct, 50);
  assert.equal(third.week.resets, Date.parse('2026-12-02T10:00:00Z'));
  assert.deepEqual(third.fiveHour, { pct: 0, resets: Date.parse('2026-11-24T14:00:00Z') });

  // --agy-limits updates limits.json samples without scanning transcripts.
  fs.rmSync(marker);
  const noNetworkPoll = run(home, ['--agy-limits'], env);
  assert.equal(noNetworkPoll.limits.agy, null);
  assert.equal(fs.existsSync(marker), false);

  const limOnly = run(home, ['--agy-limits', '--agy-quota-network', '--now', String(NOW + 60_000)], env);
  assert.equal(limOnly.limits.agy.gemini.week.pct, 12.5);
  assert.equal(limOnly.limits.agy.gemini.week.samples.length, 2);

  // --no-agy hides agy from the answer without losing anything.
  fs.rmSync(marker);
  const offDoc = run(home, ['--no-devcontainers', '--no-agy', '--agy-quota-network'], env);
  assert.equal(offDoc.rows.filter((r) => r.agent === 'agy').length, 0);
  assert.equal(offDoc.limits.agy, undefined);
  assert.deepEqual(offDoc.off, ['agy']);
  assert.equal(fs.existsSync(marker), false);
});

test('Agy worktrees resolve against repositories from other agents and keep settled history when disabled', t => {
  const home = homeOf(t);
  const dir = path.join(home, '.gemini', 'antigravity-cli');
  const wt = path.join(home, 'worktrees');
  const id = 'feature';
  const project = '/work/repo';
  put(path.join(home, '.config', 'herdr-app', 'settings.json'), JSON.stringify({ worktrees: { directory: wt } }));
  put(path.join(home, '.claude', 'projects', 'example', 'one.jsonl'), jl({
    type: 'assistant', cwd: project, timestamp: new Date(NOW).toISOString(),
    message: { id: 'm', model: 'claude-sonnet', usage: { output_tokens: 4 } },
  }));
  put(path.join(dir, 'history.jsonl'), jl({ conversationId: id, workspace: path.join(wt, 'repo', 'feature') }));
  const file = path.join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  put(file, jl({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-10-28T10:00:00Z',
    model: 'demo', input_tokens: 10, output_tokens: 5, thinking_tokens: 1, cache_creation_tokens: 4 }));
  const args = ['--no-devcontainers', '--no-rg'];
  const doc = run(home, args);
  const row = doc.rows.find(r => r.agent === 'agy');
  assert.equal(row.project, project);
  assert.deepEqual([row.n, row.in, row.out, row.cw], [1, 10, 6, 4]);
  assert.equal(doc.top.find(s => s.agent === 'agy').project, project);
  assert.equal(doc.sessions.find(s => s.agent === 'agy').project, project);
  fs.rmSync(file);
  const off = run(home, [...args, '--no-agy']);
  assert.equal(off.took.sources.some(s => s.agent === 'agy'), false);
  assert.equal(off.rows.some(r => r.agent === 'agy'), false);
  assert.deepEqual(run(home, args).rows.find(r => r.agent === 'agy'), row);
});

test('adding or disabling Agy cannot reassign existing Claude worktree rows or session counts', t => {
  const home = homeOf(t);
  const dir = path.join(home, '.gemini', 'antigravity-cli');
  const wt = path.join(home, '.herdr', 'worktrees', 'demo');
  const timestamp = new Date(NOW - 14 * 24 * H).toISOString();
  put(path.join(home, '.claude', 'projects', 'example', 'one.jsonl'), jl({
    type: 'assistant', cwd: path.join(wt, 'feature'), timestamp,
    message: { id: 'm', model: 'claude-sonnet', usage: { output_tokens: 100 } },
  }));
  put(path.join(dir, 'history.jsonl'), jl({ conversationId: 'ag', workspace: '/work/demo' }));
  put(path.join(dir, 'brain', 'ag', '.system_generated', 'logs', 'transcript.jsonl'), jl({
    step_index: 1, type: 'PLANNER_RESPONSE', created_at: timestamp, input_tokens: 10,
  }));
  const state = path.join(home, 'history'), args = ['--no-devcontainers', '--no-rg', '--state', state];
  const before = run(home, [...args, '--no-agy']);
  const history = () => fs.readFileSync(path.join(state, 'history.json'), 'utf8');
  const saved = history();
  assert.deepEqual(before.rows.map(r => [r.project, r.out]), [[wt, 100]]);
  assert.equal(fs.existsSync(path.join(state, 'agy.json')), false);
  for (const extra of [[], ['--no-agy'], []]) {
    const doc = run(home, [...args, ...extra]);
    for (const key of ['rows', 'sessions', 'top']) {
      assert.deepEqual(doc[key].filter(r => r.agent === 'claude'), before[key]);
    }
    assert.equal(doc.rows.some(r => r.agent === 'agy'), !extra.length);
    assert.equal(history(), saved);
  }
});

test('a removed Agy conversation keeps its settled day alongside hourly rows from the same project', t => {
  const home = homeOf(t);
  const dir = path.join(home, '.gemini', 'antigravity-cli');
  const file = id => path.join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  const timestamp = new Date(NOW - 3 * 24 * H).toISOString();
  const step = n => ({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: timestamp, input_tokens: n });
  put(file('first'), jl(step(100)));
  put(file('second'), jl(step(200)));
  const args = ['--no-devcontainers', '--no-rg'];
  const before = run(home, args);
  assert.deepEqual(before.rows.map(r => [r.in, r.h]), [[300, 11]]);
  fs.rmSync(file('first'));
  const during = run(home, args);
  assert.deepEqual(during.rows.map(r => [r.in, r.h]), [[100, null], [200, 11]]);
  assert.deepEqual(during.sessions, before.sessions);
  const after = run(home, [...args, '--now', String(NOW + 7 * 24 * H)]);
  assert.deepEqual(after.rows.map(r => [r.in, r.h]), [[300, null]]);
  assert.deepEqual(after.sessions, before.sessions);
  assert.deepEqual(run(home, [...args, '--no-state']).rows.map(r => r.in), [200]);
});

test('Agy reconciles a conversation across SQLite outages, attribution changes and removed transcripts', async t => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) return t.skip('fixture requires node:sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const home = homeOf(t), dir = path.join(home, '.gemini', 'antigravity-cli');
  const file = id => path.join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  const message = (index, input, model = 'demo') => ({
    step_index: index, type: 'PLANNER_RESPONSE', created_at: new Date(NOW - 14 * 24 * H).toISOString(),
    model, input_tokens: input, content: 'private transcript content',
  });
  put(file('one'), jl(message(1, 100), message(2, 20, 'second')));
  put(file('two'), jl(message(1, 200)));
  put(path.join(dir, 'history.jsonl'), jl(
    { conversationId: 'one', workspace: '/work/fallback' },
    { conversationId: 'two', workspace: '/work/fallback' },
  ));
  const dbPath = path.join(dir, 'conversation_summaries.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode=DELETE; CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER)');
    db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)')
      .run('one', 'private title', JSON.stringify(['file:///work/project']), 'parent', 1);
    const state = path.join(home, 'state'), args = ['--no-devcontainers', '--no-rg', '--state', state];
    const read = (mode = '') => run(home, args, { HERDR_USAGE_SQLITE: mode });
    const saved = () => fs.readFileSync(path.join(state, 'agy.json'), 'utf8');
    const summary = doc => ({
      rows: doc.rows.map(r => [r.project, r.sub, r.model, r.in]),
      sessions: doc.sessions.map(s => [s.project, s.n]),
    });
    const fallback = {
      rows: [['/work/fallback', false, 'demo', 300], ['/work/fallback', false, 'second', 20]],
      sessions: [['/work/fallback', 2]],
    };
    const resolved = {
      rows: [['/work/fallback', false, 'demo', 200], ['/work/project', true, 'demo', 100], ['/work/project', true, 'second', 20]],
      sessions: [['/work/fallback', 1], ['/work/project', 1]],
    };
    assert.deepEqual(summary(read('none')), fallback);
    fs.rmSync(file('two'));
    assert.deepEqual(summary(read()), resolved);
    const stored = saved();
    assert.doesNotMatch(stored, /private title|private transcript content/);
    db.exec('BEGIN EXCLUSIVE');
    try {
      assert.deepEqual(summary(read()), resolved);
      assert.equal(saved(), stored);
    } finally { db.exec('ROLLBACK'); }
    assert.deepEqual(summary(read('none')), resolved);
    assert.deepEqual(summary(read()), resolved);
    assert.equal(saved(), stored);
    fs.rmSync(path.join(dir, 'brain'), { recursive: true });
    db.prepare('UPDATE conversation_summaries SET workspace_uris = ?, parent_conversation_id = ?, nesting_depth = 0')
      .run(JSON.stringify(['file:///work/fallback']), '');
    assert.deepEqual(summary(read()), fallback);
    assert.deepEqual(summary(run(home, [...args, '--no-agy'])), { rows: [], sessions: [] });
    assert.deepEqual(summary(read()), fallback);
    assert.deepEqual(summary(run(home, [...args, '--no-state'])), { rows: [], sessions: [] });
  } finally { db.close(); }
});

test('Agy selects the highest live bucket for each window and ignores malformed data', t => {
  const home = homeOf(t);
  const resets = new Date(NOW + H).toISOString();
  const groups = [{ name: 'Other', buckets: [
    { window: 'weekly', remaining_fraction: 0.9, reset_time: resets },
    { window: 'weekly', remaining_fraction: 0.2, reset_time: resets },
    { window: 'weekly', remaining_fraction: 0, reset_time: new Date(NOW - H).toISOString() },
    { window: '5h', remaining_fraction: 1, reset_time: resets },
    { window: '5h', remaining_fraction: -1, reset_time: resets },
    { window: '5h', remaining_fraction: null, reset_time: resets },
    { window: '5h', remaining_fraction: 0, reset_time: 'unknown' },
  ] }, null];
  const poll = status => run(home, ['--agy-limits', '--agy-quota-network'], {
    HERDR_USAGE_AGY: makeFakeAgy(home, { status, command: { data: { groups } } }),
  }).limits.agy;
  const q = poll('SUCCESS').Other;
  assert.equal(q.label, 'Agy Other');
  assert.equal(q.week.pct, 80);
  assert.equal(q.fiveHour.pct, 0);
  assert.equal(poll('ERROR'), null);
});

test('Agy timeout escalates termination and still returns transcript-only results', {
  skip: process.platform === 'win32',
  timeout: 20_000,
}, t => {
  const home = homeOf(t);
  const stuck = path.join(home, 'stuck-agy.mjs');
  const id = 'timeout-session';
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  put(path.join(agyDir, 'history.jsonl'), jl({ conversationId: id, workspace: '/work/timeout-project', timestamp: NOW }));
  put(path.join(agyDir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), jl({
    step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-24T10:00:00Z',
    model: 'gemini-4-neon-high', input_tokens: 10, output_tokens: 5,
  }));
  put(stuck, `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
  const started = Date.now();
  const doc = run(home, ['--no-devcontainers', '--agy-quota-network'], {
    HERDR_USAGE_AGY: JSON.stringify([process.execPath, stuck]),
  });
  assert.ok(Date.now() - started < 18_000);
  assert.ok(doc.rows.some((r) => r.agent === 'agy' && r.project === '/work/timeout-project'));
  assert.equal(doc.limits.agy, undefined);
});

test('Windows: an agy.cmd path with spaces is launched through the command processor', {
  skip: process.platform !== 'win32',
}, t => {
  const home = homeOf(t);
  const command = path.join(home, 'Agy CLI', 'agy.cmd');
  const marker = path.join(home, 'agy-called');
  put(command, [
    '@echo off',
    'if not "%~1"=="usage" exit /b 31',
    'if not "%~2"=="--json" exit /b 32',
    'echo called>"%HERDR_USAGE_AGY_MARKER%"',
    'echo {"command":{"data":{"groups":[]}}}',
  ].join('\r\n'));
  const doc = run(home, ['--agy-limits', '--agy-quota-network'], {
    HERDR_USAGE_AGY: JSON.stringify([command]),
    HERDR_USAGE_AGY_MARKER: marker,
  });
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), 'called');
  assert.equal(doc.limits.agy, null);
});

test('a partial settled Agy day keeps the saved total only for the affected conversation and model', t => {
  const home = homeOf(t);
  const file = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'demo', '.system_generated', 'logs', 'transcript.jsonl');
  const step = (index, model, input) => ({ step_index: index, type: 'PLANNER_RESPONSE', model,
    created_at: new Date(NOW - (72 + index) * H).toISOString(), input_tokens: input });
  const a = step(1, 'one', 10), b = step(2, 'one', 20), c = step(3, 'two', 40);
  const scan = () => run(home, ['--no-devcontainers', '--no-rg']);
  put(file, jl(a, b, c));
  const before = scan();
  assert.ok(before.rows.every(r => r.h !== null));
  put(file, jl(a, c));
  const partial = scan();
  assert.deepEqual(partial.rows.map(r => [r.model, r.n, r.in, r.h]), [['one', 2, 30, null], ['two', 1, 40, 8]]);
  assert.deepEqual(partial.sessions, before.sessions);
  assert.deepEqual(partial.punch, before.punch.filter(p => p.h !== 9)); // only step b disappeared
  put(file, jl(a, b, c));
  assert.deepEqual(scan().rows, before.rows);
});
