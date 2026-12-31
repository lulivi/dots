// node --test collect.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { prepare, weekView } from './reduce.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'collect.mjs');
const NOW = Date.parse('2026-11-24T12:00:00Z'); // 13:00 in Rome: today is 2026-11-24
const TZ = 'Europe/Rome';
const HAS_RG = spawnSync('rg', ['--version']).status === 0;
const WIN = process.platform === 'win32';
const EMPTY_PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-nopath-'));

// A fake `docker`: answers ps, inspect, cp and exec (find, tar) from $FAKE_DOCKER_ROOT, where
// containers.json describes the containers and <id>/fs holds each one's files. Every call is
// logged to $FAKE_DOCKER_ROOT/log. FAKE_DOCKER_HANG makes it never answer.
// The collector is told to run it with HERDR_USAGE_DOCKER (DOCKER, below), as `node <the script>`:
// Windows starts no script by its name. It is also first on PATH, for the one run without the
// variable, where a `#!` line works.
const FAKE_BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-fakebin-'));
const DOCKER = JSON.stringify([process.execPath, path.join(FAKE_BIN, 'docker')]);
fs.writeFileSync(path.join(FAKE_BIN, 'docker'), `#!${process.execPath}
const fs = require('fs'), path = require('path');
const R = process.env.FAKE_DOCKER_ROOT || '/nonexistent';
const args = process.argv.slice(2);
if (process.env.FAKE_DOCKER_HANG) { setInterval(() => {}, 1000); return; }
try { fs.appendFileSync(path.join(R, 'log'), JSON.stringify(args) + '\\n'); } catch {}
if (process.env.FAKE_DOCKER_DOWN) {
  process.stderr.write('Cannot connect to the Docker daemon\\n');
  process.exit(1);
}
let cs = [];
try { cs = JSON.parse(fs.readFileSync(path.join(R, 'containers.json'), 'utf8')); } catch {}
const byId = (id) => cs.find((c) => c.id === id || c.id.startsWith(id));
const die = (msg, code = 1) => { process.stderr.write(msg + '\\n'); process.exit(code); };
function block(name, size, mtime, type) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write('0000644\\0', 100); h.write('0001750\\0', 108); h.write('0001750\\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\\0', 124);
  h.write(Math.floor(mtime).toString(8).padStart(11, '0') + '\\0', 136);
  h.write('        ', 148); h.write(type, 156); h.write('ustar\\0', 257); h.write('00', 263);
  let sum = 0; for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\\0 ', 148);
  return h;
}
const pad = (b) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
function entry(name, data, mtime, type = '0') {
  const out = [];
  if (Buffer.byteLength(name) > 99) {
    let rec = ' path=' + name + '\\n', len = rec.length;
    while (String(len).length + rec.length !== len) len = String(len).length + rec.length;
    const pax = Buffer.from(len + rec);
    out.push(block('PaxHeader', pax.length, mtime, 'x'), pad(pax));
    name = name.slice(-90);
  }
  out.push(block(name, data.length, mtime, type));
  if (data.length) out.push(pad(data));
  return out;
}
function tar(base, rels, prefix) {
  const out = [];
  if (prefix) out.push(...entry(prefix + '/', Buffer.alloc(0), 1795000000, '5'), ...entry(prefix + '/link', Buffer.alloc(0), 1795000000, '2'));
  for (const rel of rels) {
    const f = path.join(base, rel);
    const st = fs.statSync(f);
    out.push(...entry((prefix ? prefix + '/' : '') + rel, fs.readFileSync(f), st.mtimeMs / 1000));
  }
  out.push(Buffer.alloc(1024));
  process.stdout.write(Buffer.concat(out));
}
function walk(d, rel = '', out = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(path.join(d, e.name), r, out); else out.push(r);
  }
  return out;
}
const fsOf = (c, p) => path.join(R, c.id, 'fs', p);
const cmd = args[0];
if (cmd === 'ps') { for (const c of cs) if (c.labels['devcontainer.local_folder']) process.stdout.write(c.id + '\\n'); process.exit(0); }
if (cmd === 'inspect') {
  process.stdout.write(JSON.stringify(args.slice(1).map(byId).filter(Boolean).map((c) => ({
    Id: c.id, Name: '/' + c.name, Config: { Env: c.env || [], User: c.user || '', Labels: c.labels },
    State: { Status: c.running ? 'running' : 'exited', Running: !!c.running, FinishedAt: c.finished || '0001-01-01T00:00:00Z' } }))));
  process.exit(0);
}
if (cmd === 'cp') {
  const src = args.slice(1).find((a) => a.includes(':'));
  const [id, p] = src.split(':');
  const c = byId(id);
  if (!c) die('Error response from daemon: No such container: ' + id);
  if (c.broken) die('Error response from daemon: boom\\nmore');
  const dir = fsOf(c, p);
  if (c.nologin && p.endsWith('/auth.json')) die('Error response from daemon: boom');
  if (!fs.existsSync(dir)) die('Error response from daemon: Could not find the file ' + p + ' in container ' + c.name);
  if (fs.statSync(dir).isFile()) { tar(path.dirname(dir), [path.basename(dir)], null); process.exit(0); }
  tar(dir, walk(dir).sort(), path.posix.basename(p));
  process.exit(0);
}
if (cmd === 'exec') {
  let i = 1;
  while (args[i].startsWith('-')) i += args[i] === '-w' ? 2 : 1;
  const c = byId(args[i]);
  const rest = args.slice(i + 1);
  if (!c) die('Error response from daemon: No such container');
  if (!c.running) die('Error response from daemon: container ' + c.id + ' is not running');
  if (c.noexec) die('OCI runtime exec failed: exec failed: unable to start container process', 126);
  if (rest[0] === 'find') {
    let rc = 0;
    for (const d of rest.slice(1)) {
      if (d.startsWith('-')) break;
      const dir = fsOf(c, d);
      if (!fs.existsSync(dir)) { process.stderr.write("find: '" + d + "': No such file or directory\\n"); rc = 1; continue; }
      for (const rel of walk(dir).filter((r) => r.endsWith('.jsonl'))) {
        const st = fs.statSync(path.join(dir, rel));
        process.stdout.write([d, st.size, (st.mtimeMs / 1000).toFixed(6), rel].join('\\t') + '\\n');
      }
    }
    process.exit(rc);
  }
  if (rest[0] === 'tar') { const j = rest.indexOf('-C'); const k = rest.indexOf('--'); tar(fsOf(c, rest[j + 1]), rest.slice(k + 1), null); process.exit(0); }
  die('exec: unknown ' + rest[0], 127);
}
die('unknown command ' + cmd, 125);
`, { mode: 0o755 });

// Signs a Codex folder in to `account` (null: an API key), at `at` by the file's mtime (else now),
// with made-up secrets beside it. → when auth.json became it (its ctime)
function signCodex(dir, account, at) {
  const auth = path.join(dir, 'auth.json');
  fs.rmSync(auth, { force: true });
  put(auth, JSON.stringify(account === null ? { OPENAI_API_KEY: 'made-up-key', tokens: null }
    : { OPENAI_API_KEY: null, tokens: { account_id: account, id_token: 'made-up-id-token', access_token: 'made-up-access-token', refresh_token: 'made-up-refresh-token' } }));
  if (at) fs.utimesSync(auth, at / 1000, at / 1000);
  return fs.statSync(auth).ctimeMs;
}

// ------------------------------------------------------------------ fixture

const jl = (...objs) => objs.map((o) => (typeof o === 'string' ? o : JSON.stringify(o))).join('\n') + '\n';
function put(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

function usage(u) {
  return {
    input_tokens: u.in ?? 0, output_tokens: u.out ?? 0, cache_read_input_tokens: u.cr ?? 0,
    cache_creation_input_tokens: u.cw ?? 0,
    ...(u.cw1h !== undefined ? { cache_creation: { ephemeral_5m_input_tokens: (u.cw ?? 0) - u.cw1h, ephemeral_1h_input_tokens: u.cw1h } } : {}),
  };
}
function asst(session, id, ts, model, u, extra = {}) {
  return { type: 'assistant', timestamp: ts, cwd: extra.cwd ?? '/somewhere', sessionId: session, isSidechain: !!extra.side, requestId: 'req_' + id,
    message: { id, model, usage: usage(u), content: [{ type: 'text', text: 'hi "usage":{ inside text' }] } };
}
function costState(session, total, startTime, models) {
  return { type: 'cost-state', sessionId: session, totalCostUSD: total, startTime, modelUsage: models };
}
const mu = (cost, t = {}) => ({ inputTokens: t.in ?? 0, outputTokens: t.out ?? 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: cost });

// usage of each message, for the expected weights
const M = {
  m1: { in: 100, out: 20, cr: 1000, cw: 200, cw1h: 150 },
  m2: { in: 10, out: 5 },
  m3: { out: 100 },
  m4: { in: 1, out: 2 },
  m5: { out: 10 },
  m6: { in: 1, out: 1 },
  m7: { in: 50, out: 50 },
  m8: { in: 20, out: 20, cw: 100 }, // no split: counts as 5m
  m9: { in: 5, out: 5 },
  m10: { in: 3, out: 3 },
  m12: { in: 2, out: 2 },
  m13: { in: 1, out: 6 },
};
const weight = (u) => {
  const cw = u.cw ?? 0;
  const cw1h = u.cw1h ?? 0;
  return (u.in ?? 0) + 5 * (u.out ?? 0) + 0.1 * (u.cr ?? 0) + 1.25 * (cw - cw1h) + 2 * cw1h;
};

const STATUS = (pct) => JSON.stringify({
  fiveHour: null, fiveHourResets: null, sevenDay: pct, sevenDayResets: '2026-11-29T05:00:00.000Z',
  week: { resets: '2026-11-29T05:00:00.000Z', peak: pct, samples: [[1795500000000, 55], [1795510000000, pct]] },
});

function tokenCount(ts, total, last, rl) {
  return { timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: total === null ? null : {
    total_token_usage: { input_tokens: 0, output_tokens: 0, total_tokens: total }, last_token_usage: last }, rate_limits: rl ?? null } };
}
const RL = (pct, extra = {}) => ({ primary: { used_percent: pct, window_minutes: 10080, resets_at: 1795969395 }, secondary: null, plan_type: 'prolite', ...extra });

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-home-'));
  const P = path.join(home, '.claude', 'projects');
  const S1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  put(path.join(P, '-fixtures-u-proj', `${S1}.jsonl`), jl(
    { type: 'mode', cwd: null, sessionId: S1 },
    { type: 'user', cwd: '/fixtures/u/proj', sessionId: S1, timestamp: '2026-11-24T08:59:00Z', message: { role: 'user', content: 'go' } },
    asst(S1, 'm1', '2026-11-24T09:00:00Z', 'claude-opus-5-5', { ...M.m1, out: 10 }, { cwd: '/fixtures/u/proj/sub' }), // streaming: first part
    asst(S1, 'm1', '2026-11-24T09:00:01Z', 'claude-opus-5-5', M.m1, { cwd: '/fixtures/u/proj/sub' }),
    asst(S1, 'm2', '2026-11-23T23:30:00Z', 'claude-opus-5-5', M.m2), // 00:30 in Rome: day 2026-11-24, hour 0
    asst(S1, 'syn', '2026-11-24T09:01:00Z', '<synthetic>', {}),
    '{"type":"assistant","message":{"usage":{"input_tokens": 3', // cut short: unparseable
    costState(S1, 0.5, 1000, { 'claude-opus-5-5': mu(0.5) }),
    costState(S1, 1.25, 1000, { 'claude-opus-5-5': mu(1.0), 'claude-haiku-5-5': mu(0.25, { in: 7, out: 3 }) }),
    { type: 'ai-title', aiTitle: 'First title', sessionId: S1 },
    { type: 'ai-title', aiTitle: 'Fix the login', sessionId: S1 },
  ));
  put(path.join(P, '-fixtures-u-proj', S1, 'subagents', 'agent-a1.jsonl'), jl(
    asst(S1, 'm3', '2026-11-24T10:00:00Z', 'claude-opus-5-5', M.m3, { side: true, cwd: '/fixtures/u/proj' }),
    asst(S1, 'm4', '2026-11-24T10:05:00Z', 'claude-sonnet-5-5', M.m4, { side: true, cwd: '/fixtures/u/proj' }),
  ));
  // A worktree session that resumed S1 (carries a copy of m2) and goes on.
  const S2 = 'aaaaaaaa-0000-0000-0000-000000000002';
  put(path.join(P, '-fixtures-u-proj--claude-worktrees-feat', `${S2}.jsonl`), jl(
    { type: 'user', cwd: '/fixtures/u/proj/.claude/worktrees/feat', sessionId: S2, timestamp: '2026-11-24T10:59:00Z' },
    asst(S2, 'm2', '2026-11-23T23:30:00Z', 'claude-opus-5-5', M.m2),
    asst(S2, 'm5', '2026-11-24T11:00:00Z', 'claude-opus-5-5', M.m5),
  ));
  // An old day, deleted later in the history test.
  const S3 = 'aaaaaaaa-0000-0000-0000-000000000003';
  put(path.join(P, '-fixtures-u-old', `${S3}.jsonl`), jl(
    { type: 'user', cwd: '/fixtures/u/old', sessionId: S3, timestamp: '2026-11-10T11:59:00Z' },
    asst(S3, 'm6', '2026-11-10T12:00:00Z', 'claude-opus-5-5', M.m6),
    costState(S3, 0.01, 2000, { 'claude-opus-5-5': mu(0.01) }),
  ));
  // A resume chain: S5 goes on from S4, and its cost-state counts S4's too.
  const S4 = 'aaaaaaaa-0000-0000-0000-000000000004';
  const S5 = 'aaaaaaaa-0000-0000-0000-000000000005';
  put(path.join(P, '-fixtures-u-chain', `${S4}.jsonl`), jl(
    { type: 'user', cwd: '/fixtures/u/chain', sessionId: S4, timestamp: '2026-11-21T07:59:00Z' },
    asst(S4, 'm7', '2026-11-21T08:00:00Z', 'claude-opus-5-5', M.m7),
    costState(S4, 1.0, 3000, { 'claude-opus-5-5': mu(1.0) }),
  ));
  put(path.join(P, '-fixtures-u-chain', `${S5}.jsonl`), jl(
    { type: 'user', cwd: '/fixtures/u/chain', sessionId: S5, timestamp: '2026-11-21T08:59:00Z' },
    asst(S5, 'm7', '2026-11-21T08:00:00Z', 'claude-opus-5-5', M.m7),
    asst(S5, 'm8', '2026-11-21T09:00:00Z', 'claude-opus-5-5', M.m8),
    costState(S5, 1.5, 3000, { 'claude-opus-5-5': mu(1.5) }),
  ));
  // A Herdr worktree of proj.
  const S6 = 'aaaaaaaa-0000-0000-0000-000000000006';
  put(path.join(P, '-x-herdr-worktrees-proj-feat-x', `${S6}.jsonl`), jl(
    { type: 'user', cwd: path.join(home, '.herdr', 'worktrees', 'proj', 'feat-x'), sessionId: S6, timestamp: '2026-11-20T07:59:00Z' },
    asst(S6, 'm9', '2026-11-20T08:00:00Z', 'claude-opus-5-5', M.m9),
  ));

  // Codex
  const C = path.join(home, '.codex', 'sessions', '2026', '11');
  const e1 = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10, reasoning_output_tokens: 2, total_tokens: 110 };
  const e2 = { input_tokens: 110, cached_input_tokens: 100, cache_write_input_tokens: 3, output_tokens: 10, total_tokens: 120 };
  const e3 = { input_tokens: 60, cached_input_tokens: 0, output_tokens: 10, total_tokens: 70 };
  put(path.join(C, '20', 'rollout-2026-11-20T10-00-00-A.jsonl'), jl(
    { timestamp: '2026-11-20T09:00:00Z', type: 'session_meta', payload: { id: 'A', session_id: 'A', cwd: '/fixtures/u/proj', source: 'cli', base_instructions: { text: 'x' } } },
    { timestamp: '2026-11-20T09:00:00Z', type: 'turn_context', payload: { cwd: '/fixtures/u/proj', model: 'gpt-x' } },
    tokenCount('2026-11-20T09:00:30Z', null, null, RL(4)),
    tokenCount('2026-11-20T09:01:00Z', 110, e1, RL(5)),
    tokenCount('2026-11-20T09:02:00Z', 110, e1, RL(6)), // same total: a repeat, but its limits count
    tokenCount('2026-11-20T09:03:00Z', 230, e2, RL(6)),
    '{"timestamp":"2026-11-20T09:04:00Z","type":"event_msg","payload":{"type":"token_count","info":', // cut short
  ));
  // A forked sub-agent thread: replays A's events at fork time, then its own.
  put(path.join(C, '21', 'rollout-2026-11-21T11-00-00-B.jsonl'), jl(
    { timestamp: '2026-11-21T10:00:00Z', type: 'session_meta', payload: { id: 'B', session_id: 'A', forked_from_id: 'A', cwd: '/fixtures/u/proj', source: { subagent: { thread_spawn: { parent_thread_id: 'A' } } }, thread_source: 'subagent' } },
    { timestamp: '2026-11-21T10:00:00Z', type: 'turn_context', payload: { cwd: '/fixtures/u/proj', model: 'gpt-x' } },
    { ...tokenCount('2026-11-21T10:00:00Z', 110, e1, RL(5)), timestamp: '2026-11-21T10:00:00Z' },
    { ...tokenCount('2026-11-21T10:00:00Z', 230, e2, RL(6)), timestamp: '2026-11-21T10:00:00Z' },
    { timestamp: '2026-11-21T10:01:00Z', type: 'turn_context', payload: { cwd: '/fixtures/u/proj', model: 'gpt-y' } },
    tokenCount('2026-11-21T10:05:00Z', 300, e3, RL(9, { plan_type: 'pro', secondary: { used_percent: 20, window_minutes: 300, resets_at: 1795600000 } })),
  ));

  // Dev containers, behind the fake docker
  const D = path.join(home, '.fake-docker');
  const cid = (n) => String(n).repeat(64);
  const containers = [
    { id: cid(1), name: 'box-1', running: false, finished: '2026-11-24T09:30:00.123Z', user: 'vscode', env: ['CLAUDE_CONFIG_DIR=/home/vscode/.claude'],
      labels: { 'devcontainer.local_folder': '/fixtures/u/boxproj' } },
    { id: cid(2), name: 'run-1', running: true, user: '', labels: { 'devcontainer.local_folder': '/fixtures/u/runbox', 'devcontainer.metadata': JSON.stringify([{ id: 'x' }, { remoteUser: 'dev' }]) } },
    { id: cid(3), name: 'noexec-1', running: true, noexec: true, user: 'root', labels: { 'devcontainer.local_folder': '/fixtures/u/noexec' } },
    { id: cid(4), name: 'broken-1', running: false, broken: true, finished: '2026-11-01T00:00:00Z', labels: { 'devcontainer.local_folder': '/fixtures/u/broken' } },
    { id: cid(5), name: 'not-a-devcontainer', running: true, labels: {} },
  ];
  put(path.join(D, 'containers.json'), JSON.stringify(containers));
  const S7 = 'aaaaaaaa-0000-0000-0000-000000000007';
  const long = '-workspace-' + 'x'.repeat(100); // a path over 100 bytes takes a pax header
  put(path.join(D, cid(1), 'fs', 'home/vscode/.claude/projects', long, `${S7}.jsonl`), jl(
    { type: 'user', cwd: '/workspace', sessionId: S7, timestamp: '2026-11-24T07:59:00Z' },
    asst(S7, 'm10', '2026-11-24T08:00:00Z', 'claude-opus-5-5', M.m10, { cwd: '/workspace' }),
  ));
  put(path.join(D, cid(1), 'fs', 'home/vscode/.aic-sessions/tool-homes/codex/sessions/2026/11/24/rollout-x.jsonl'), jl(
    { timestamp: '2026-11-24T08:00:00Z', type: 'session_meta', payload: { id: 'X', cwd: '/workspace', source: 'vscode', model_provider: 'ollama', base_instructions: { text: 'long' } } },
    { timestamp: '2026-11-24T08:00:00Z', type: 'turn_context', payload: { cwd: '/workspace', model: 'gpt-z', instructions: 'long' } },
    tokenCount('2026-11-24T08:01:00Z', 15, { input_tokens: 10, cached_input_tokens: 4, output_tokens: 5, total_tokens: 15 }),
  ));
  const S9 = 'aaaaaaaa-0000-0000-0000-000000000009';
  const f9 = path.join(D, cid(2), 'fs', 'home/dev/.claude/projects/-workspace', `${S9}.jsonl`);
  put(f9, jl(
    { type: 'user', cwd: '/workspace', sessionId: S9, timestamp: '2026-11-24T06:59:00Z' },
    asst(S9, 'm12', '2026-11-24T07:00:00Z', 'claude-opus-5-5', M.m12, { cwd: '/workspace' }),
  ));
  put(path.join(D, cid(2), 'fs', 'home/dev/.claude/projects/-workspace', 'aaaaaaaa-0000-0000-0000-00000000000b.jsonl'), jl(
    { type: 'user', cwd: '/workspace', sessionId: 'b', timestamp: '2026-11-24T06:59:00Z' },
  ));
  const S10 = 'aaaaaaaa-0000-0000-0000-000000000010';
  put(path.join(D, cid(3), 'fs', 'root/.claude/projects/-workspace', `${S10}.jsonl`), jl(
    { type: 'user', cwd: '/workspace', sessionId: S10, timestamp: '2026-11-24T05:59:00Z' },
    asst(S10, 'm13', '2026-11-24T06:00:00Z', 'claude-opus-5-5', M.m13, { cwd: '/workspace' }),
  ));

  // Limits and stats
  const cache = path.join(home, '.claude', 'statusline', '.usage-cache.json');
  put(cache, STATUS(58));
  fs.utimesSync(cache, new Date(1795520000000), new Date(1795520000000));
  put(path.join(home, '.claude', 'stats-cache.json'), JSON.stringify({
    dailyActivity: [{ date: '2026-11-01', messageCount: 5, sessionCount: 1, toolCallCount: 2 }, { date: '2026-11-15', messageCount: 9, sessionCount: 2, toolCallCount: 3 }],
    dailyModelTokens: [{ date: '2026-11-01', tokensByModel: { 'claude-opus-5-5': 100 } }, { date: '2026-11-15', tokensByModel: { 'claude-opus-5-5': 200 } }],
  }));
  return { home, P, S1, S3, cache, D, f9, cid };
}

// ------------------------------------------------------------------ running

function argsFor(mode, home, extra) {
  const flags = ['--home', home, '--now', String(NOW), ...extra];
  return [SCRIPT, ...flags, ...(mode === 'norg' ? ['--no-rg'] : [])];
}
const envFor = (home, env) => ({ ...process.env, TZ, PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}`, HERDR_USAGE_DOCKER: DOCKER, FAKE_DOCKER_ROOT: path.join(home, '.fake-docker'), ...env });
function run(home, extra = [], mode = 'file', env = {}) {
  const r = spawnSync(process.execPath, argsFor(mode, home, extra), { env: envFor(home, env), encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`);
  assert.equal(r.stderr, '');
  return JSON.parse(r.stdout);
}
function runAsync(home, extra) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, argsFor('file', home, extra), { env: envFor(home, {}) });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`exit ${code}: ${err}`))));
  });
}
const stable = (doc) => { const d = structuredClone(doc); delete d.took.ms; delete d.took.via; delete d.took.dockerMs; return d; };
const dockerLog = (h) => { const f = path.join(h.D, 'log'); const l = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)) : []; fs.rmSync(f, { force: true }); return l; };
const pick = (rows, f) => rows.filter((r) => Object.entries(f).every(([k, v]) => r[k] === v));
const total = (rows, k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 2e-6, `${msg}: ${a} != ${b}`);

const fx = makeHome();
const base = run(fx.home, ['--no-state']);

// ------------------------------------------------------------------ tests

test('ripgrep, plain Node and no rg on PATH give the same document', () => {
  const norg = run(fx.home, ['--no-state'], 'norg');
  // docker but no rg. Without the variable where a script on PATH can be started: `docker` from PATH.
  const nopath = run(fx.home, ['--no-state'], 'file', { PATH: FAKE_BIN, ...(WIN ? {} : { HERDR_USAGE_DOCKER: '' }) });
  assert.equal(norg.took.via, 'node');
  assert.equal(nopath.took.via, 'node');
  if (HAS_RG) assert.equal(base.took.via, 'rg');
  assert.deepEqual(stable(norg), stable(base));
  assert.deepEqual(stable(nopath), stable(base));
});

test('document shape', () => {
  assert.equal(base.v, 3);
  assert.equal(base.at, NOW);
  assert.equal(base.tz, TZ);
  assert.equal(base.took.bad, 2);
  assert.equal(base.took.files, 14);
  assert.equal(base.took.docker, 'ok');
  assert.ok(base.took.bytes > 0);
  for (const r of base.rows) for (const k of ['d', 'h', 'agent', 'where', 'box', 'project', 'model', 'sub', 'n', 'in', 'out', 'cr', 'cw', 'cost']) assert.ok(k in r, k);
  for (const r of base.rows) assert.equal(r.est, r.agent === 'codex' ? true : undefined);
});

test('Claude messages: deduped, synthetic skipped, sub-agents flagged', () => {
  const cl = pick(base.rows, { agent: 'claude' });
  assert.equal(total(cl, 'n'), 12); // m1..m13 but m11, m2 and m7 once each
  assert.equal(total(pick(cl, { sub: true }), 'n'), 2);
  assert.equal(total(cl, 'out'), [...Object.values(M)].reduce((a, u) => a + (u.out ?? 0), 0) + 3); // + haiku's cost-only row
  assert.equal(pick(cl, { model: '<synthetic>' }).length, 0);
  const m1 = pick(cl, { d: '2026-11-24', h: 10, sub: false, model: 'claude-opus-5-5', project: '/fixtures/u/proj' }); // m1 at 09:00Z
  assert.equal(m1.length, 1);
  assert.deepEqual([m1[0].n, m1[0].in, m1[0].out, m1[0].cr, m1[0].cw], [1, 100, 20, 1000, 200]);
});

test('local days and hours; hours only for the last 8 days', () => {
  const m2 = pick(base.rows, { d: '2026-11-24', h: 0, agent: 'claude' });
  assert.equal(total(m2, 'n'), 1); // 23:30Z the day before is 00:30 in Rome
  const old = pick(base.rows, { d: '2026-11-10' });
  assert.equal(old.length, 1);
  assert.equal(old[0].h, null);
  assert.equal(pick(base.rows, { d: '2026-11-20', agent: 'claude' })[0].h, 9);
  for (const r of base.rows) assert.equal(r.h === null, r.d < '2026-11-17', `${r.d} ${r.h}`);
});

test('projects: first cwd of the session, worktrees collapsed, containers on their label folder', () => {
  const projects = [...new Set(base.rows.map((r) => r.project))].sort();
  assert.deepEqual(projects, ['/fixtures/u/boxproj', '/fixtures/u/chain', '/fixtures/u/noexec', '/fixtures/u/old', '/fixtures/u/proj', '/fixtures/u/runbox']);
  const box = pick(base.rows, { where: 'container' }).map((r) => [r.agent, r.box, r.project, r.model, r.n]).sort();
  assert.deepEqual(box, [
    ['claude', 'boxproj', '/fixtures/u/boxproj', 'claude-opus-5-5', 1],
    ['claude', 'noexec', '/fixtures/u/noexec', 'claude-opus-5-5', 1],
    ['claude', 'runbox', '/fixtures/u/runbox', 'claude-opus-5-5', 1],
    ['codex', 'boxproj', '/fixtures/u/boxproj', 'gpt-z', 1],
  ]);
  const cx = pick(base.rows, { where: 'container', agent: 'codex' })[0];
  assert.deepEqual([cx.in, cx.cr, cx.out], [6, 4, 5]);
});

// Windows paths as data, so this runs everywhere: a drive letter first, `\` between the parts.
function winHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-win-'));
  const P = path.join(home, '.claude', 'projects');
  const session = (dir, n, cwd, day = '24') => {
    const id = `bbbbbbbb-0000-0000-0000-00000000000${n}`;
    put(path.join(P, dir, `${id}.jsonl`), jl(
      { type: 'user', cwd, sessionId: id, timestamp: `2026-11-${day}T08:59:00Z` },
      asst(id, `w${n}`, `2026-11-${day}T09:00:00Z`, 'claude-opus-5-5', { in: n, out: n }, { cwd }),
    ));
  };
  return { home, session };
}

test('projects: a worktree under .claude\\worktrees of a Windows path is its repository', () => {
  const { home, session } = winHome();
  session('C--code-app', 1, 'C:\\code\\app');
  session('C--code-app--claude-worktrees-feat', 2, 'C:\\code\\app\\.claude\\worktrees\\feat');
  session('c--code-app--claude-worktrees-fix-sub', 3, 'c:\\code\\app\\.claude\\worktrees\\fix\\sub'); // a folder of the worktree
  session('D--work-site--claude-worktrees-a', 4, 'D:/work/site/.claude/worktrees/a'); // written with `/`
  // Not a Windows path: on macOS and Linux a backslash is a character of the folder's name.
  session('-srv-www-odd', 5, '/srv/www/odd\\.claude\\worktrees\\x');
  const d = run(home, ['--no-state', '--no-devcontainers']);
  const n = Object.fromEntries(d.rows.map((r) => [r.project, r.n]));
  assert.deepEqual(n, { 'C:\\code\\app': 2, 'c:\\code\\app\\sub': 1, 'D:/work/site': 1, '/srv/www/odd\\.claude\\worktrees\\x': 1 });
  // What the dialog makes of them: the worktrees are no projects of their own.
  const names = Object.values(prepare([{ machine: null, doc: d }], NOW).projects).map((p) => p.path).sort();
  assert.deepEqual(names, ['/srv/www/odd\\.claude\\worktrees\\x', 'C:/code/app', 'C:/code/app/sub', 'D:/work/site']);
});

test('history kept before Windows worktrees were mapped: their days move to the repository, and are counted once', () => {
  const { home, session } = winHome();
  session('C--code-app', 1, 'C:\\code\\app', '10');
  session('C--code-app--claude-worktrees-feat', 2, 'C:\\code\\app\\.claude\\worktrees\\feat', '10');
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const row = (d, project, n, extra = {}) => ({ d, h: null, agent: 'claude', where: 'host', box: null, project, model: 'claude-opus-5-5', sub: false, n: 1, in: n, out: n, cr: 0, cw: 0, cost: null, ...extra });
  const sess = (d, project, n = 1) => ({ d, agent: 'claude', where: 'host', box: null, project, n });
  const wt = 'C:\\code\\app\\.claude\\worktrees\\feat';
  const old = { v: 1,
    rows: [
      row('2026-11-10', 'C:\\code\\app', 1), row('2026-11-10', wt, 2), // still in the transcripts
      // The same day and worktree, but another model's and another agent's sessions, whose transcripts are gone.
      row('2026-11-10', wt, 7, { model: 'claude-sonnet-5-5' }), row('2026-11-10', wt, 4, { agent: 'codex', model: 'gpt-x' }),
      row('2026-09-01', 'C:\\code\\app', 10, { cost: 0.5 }), row('2026-09-01', wt, 20, { cost: 0.25 }), // long gone from them
      row('2026-09-02', wt, 30),
      row('2026-09-02', '/srv/www/odd\\.claude\\worktrees\\x', 7), // no Windows path: left alone
      row('2026-09-02', wt, 40, { where: 'container', box: 'app' }), // a container's project is its label: left alone
    ],
    sessions: [sess('2026-11-10', 'C:\\code\\app'), sess('2026-11-10', wt), sess('2026-09-01', 'C:\\code\\app', 2), sess('2026-09-01', wt, 3),
      { ...sess('2026-11-10', wt, 6), agent: 'codex' }] };
  const hfile = path.join(state, 'history.json');
  fs.writeFileSync(hfile, JSON.stringify(old));
  const flags = ['--state', state, '--no-devcontainers'];
  const one = run(home, flags);
  const of = (doc, key, d, f = {}) => pick(doc[key], { d, where: 'host', ...f }).map((r) => [r.project, r.n, r.in ?? null, r.cost ?? null]).sort();
  const opus = { agent: 'claude', model: 'claude-opus-5-5' };
  assert.deepEqual(of(one, 'rows', '2026-11-10', opus), [['C:\\code\\app', 2, 3, null]]); // the scan reads both sessions: its row, the worktree's kept one dropped
  assert.deepEqual(of(one, 'rows', '2026-11-10', { model: 'claude-sonnet-5-5' }), [['C:\\code\\app', 1, 7, null]]); // not read any more: moved
  assert.deepEqual(of(one, 'rows', '2026-11-10', { agent: 'codex' }), [['C:\\code\\app', 1, 4, null]]);
  assert.deepEqual(of(one, 'sessions', '2026-11-10', { agent: 'codex' }), [['C:\\code\\app', 6, null, null]]);
  assert.deepEqual(of(one, 'rows', '2026-09-01'), [['C:\\code\\app', 2, 30, 0.75]]);
  assert.deepEqual(of(one, 'rows', '2026-09-02'), [['/srv/www/odd\\.claude\\worktrees\\x', 1, 7, null], ['C:\\code\\app', 1, 30, null]]);
  assert.deepEqual(of(one, 'sessions', '2026-11-10', { agent: 'claude' }), [['C:\\code\\app', 2, null, null]]);
  assert.deepEqual(of(one, 'sessions', '2026-09-01'), [['C:\\code\\app', 5, null, null]]);
  const kept = JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
  assert.equal(kept.paths, 1);
  assert.equal(kept.rows.some((r) => r.where === 'host' && r.project === wt), false);
  assert.equal(pick(kept.rows, { where: 'container' })[0].project, wt);
  // The next runs find nothing to move and add nothing up again.
  const two = run(home, flags);
  assert.deepEqual(two.rows, one.rows);
  assert.deepEqual(two.sessions, one.sessions);
  assert.equal(fs.readFileSync(hfile, 'utf8'), JSON.stringify(kept));
  // An older collector wrote the file in between: `paths` is gone, and the worktree's rows are back
  // for the day it can still read. They are not added to the repository's a second time.
  fs.writeFileSync(hfile, JSON.stringify({ v: 1, rows: [...kept.rows, row('2026-11-10', wt, 2)], sessions: [...kept.sessions, sess('2026-11-10', wt)] }));
  const three = run(home, flags);
  assert.deepEqual(three.rows, one.rows);
  assert.deepEqual(three.sessions, one.sessions);
  assert.equal(fs.readFileSync(hfile, 'utf8'), JSON.stringify(kept));
  // A repository at a drive's root is left alone, as one at / is.
  session('C---claude-worktrees-x', 9, 'C:\\.claude\\worktrees\\x');
  assert.equal(pick(run(home, ['--no-state', '--no-devcontainers']).rows, { project: 'C:\\.claude\\worktrees\\x' }).length, 1);
});

function worktreeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-worktree-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const state = path.join(home, 'state'), root = path.join(home, '.herdr', 'worktrees', 'demo');
  const repo = path.join(home, 'code', 'demo'), tree = path.join(root, 'feature');
  const timestamp = '2026-11-09T12:00:00Z', model = 'claude-demo';
  const session = (id, cwd, out = 0) => {
    const file = path.join(home, '.claude', 'projects', id, id + '.jsonl');
    put(file, jl({ type: 'user', cwd, timestamp, sessionId: id }, ...(out ? [
      asst(id, 'm' + id, timestamp, model, { out }, { cwd }),
      costState(id, out / 100, Date.parse(timestamp), { [model]: mu(out / 100, { out }) }),
    ] : [])));
    return file;
  };
  const scan = (...flags) => run(home, ['--no-devcontainers', '--state', state, ...flags]);
  const file = path.join(state, 'history.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const legacy = (...docs) => {
    const rows = docs.flatMap(d => d.rows), sessions = docs.flatMap(d => d.sessions);
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ v: 1, paths: 1, rows, sessions }));
  };
  return { home, root, repo, tree, session, scan, saved, legacy, timestamp, state, file };
}

test('a settled worktree moves to its repository once, including sessions, after the hourly days', t => {
  const { root, repo, tree, session, scan, saved, timestamp } = worktreeHome(t);
  const at = days => scan('--now', String(Date.parse(timestamp) + days * 86400000));
  session('a', tree, 40);
  assert.equal(at(2).rows[0].project, root);
  session('b', repo); // Seeing the folder is enough, even with no usage here.
  assert.equal(at(3).rows[0].project, repo);
  assert.deepEqual(saved().rows.map(r => [r.project, r.out]), [[repo, 40]]);
  assert.deepEqual(saved().sessions.map(s => [s.project, s.n]), [[repo, 1]]);
  for (const doc of [at(8), scan(), scan('--no-rg')]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.n, r.out, r.cost]), [[repo, 1, 40, 0.4]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 1]]);
  }
});

test('a Codex worktree follows a repository identified by Claude as agent switches change', t => {
  const { home, root, repo, tree, session, scan, saved, timestamp } = worktreeHome(t);
  put(path.join(home, '.codex', 'sessions', '2026', '11', '09', 'rollout-demo.jsonl'), jl(
    { timestamp, type: 'session_meta', payload: { id: 'one', cwd: tree, model: 'gpt-6.2-sol' } },
    tokenCount(timestamp, 40, { input_tokens: 0, output_tokens: 40 })));
  session('a', repo);
  for (const [project, flags] of [[root, ['--no-claude']], [repo, []], [root, ['--no-claude']], [repo, []]]) {
    const doc = scan(...flags);
    assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.cost]), [[project, 40, 0.0004]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[project, 1]]);
    const history = saved();
    assert.equal(history.rows[0].cost, null);
    assert.deepEqual(scan('--no-codex').rows, []);
    assert.deepEqual(saved(), history);
  }
});

test('existing duplicate worktree history is repaired with real repository usage and a subfolder', t => {
  const { root, repo, tree, session, scan, saved, legacy } = worktreeHome(t);
  session('a', path.join(tree, 'src'), 40);
  session('b', path.join(repo, 'src'), 20);
  scan();
  const old = saved();
  session('c', repo);
  const fresh = scan('--no-state');
  // An old collector already saved both the fallback and the combined repository totals.
  for (const key of ['rows', 'sessions']) {
    old[key] = [...old[key].filter(r => r.project === path.join(root, 'src')), ...fresh[key]];
  }
  for (const mixedVersions of [true, false]) {
    // Older writers may leave the newer collector's fallback untouched.
    if (!mixedVersions) for (const r of [...old.rows, ...old.sessions]) {
      delete r.origin;
      delete r.parts;
    }
    legacy(old);
    for (const doc of [scan(), scan()]) {
      assert.deepEqual(doc.rows, fresh.rows);
      assert.deepEqual(doc.sessions, fresh.sessions);
    }
  }
  assert.equal(saved().rows.length, 1);
  assert.equal(saved().sessions.length, 1);
});

test('worktree history preserves missing transcripts and separates a repository when its name becomes ambiguous', t => {
  const { home, root, repo, tree, session, scan } = worktreeHome(t);
  const check = (expected) => {
    const doc = scan();
    assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.n, r.cost]).sort(), expected.map(([p, out, n]) => [p, out, n, out / 100]).sort());
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]).sort(), expected.map(([p, , n]) => [p, n]).sort());
  };
  session('a', tree, 40);
  const deleted = session('b', path.join(root, 'another'), 60);
  check([[root, 100, 2]]);
  fs.rmSync(deleted);
  const direct = session('c', repo, 20);
  check([[repo, 120, 3]]);
  const other = session('d', path.join(home, 'other', 'demo'));
  check([[repo, 20, 1], [root, 100, 2]]);
  fs.rmSync(other);
  check([[repo, 120, 3]]);
  fs.rmSync(direct);
  check([[repo, 20, 1], [root, 100, 2]]);
});

test('a later worktree preserves repository usage whose file is gone', t => {
  const { repo, tree, session, scan } = worktreeHome(t);
  const direct = session('a', repo, 20);
  scan();
  fs.rmSync(direct);
  session('b', repo);
  session('c', tree, 40);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out]), [[repo, 60]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 2]]);
  }
});

for (const named of [false, true]) {
  test('plain upgrade counts an existing worktree once with repository named = ' + named, t => {
    const { repo, tree, session, scan, saved, legacy } = worktreeHome(t);
    if (named) session('name', repo);
    session('a', tree, 40);
    const original = scan('--no-state');
    legacy(original);
    for (const doc of [scan(), scan()]) {
      assert.deepEqual(doc.rows, original.rows);
      assert.deepEqual(doc.sessions, original.sessions);
    }
    if (!named) session('name', repo);
    const moved = scan();
    assert.deepEqual(moved.rows.map(r => [r.project, r.out, r.n, r.cost]), [[repo, 40, 1, 0.4]]);
    assert.deepEqual(moved.sessions.map(r => [r.project, r.n]), [[repo, 1]]);
    assert.equal(saved().rows.length, 1);
  });

  test('an older writer adds a copy at the opposite worktree key, first named = ' + named, t => {
    const { repo, tree, session, scan, saved, legacy } = worktreeHome(t);
    let marker = named && session('name', repo);
    session('a', tree, 40);
    const first = scan();
    const tracked = saved();
    if (named) fs.rmSync(marker);
    else marker = session('name', repo);
    const other = scan('--no-state');
    legacy(tracked, other);
    for (const expected of [other, first]) {
      if (expected === first) {
        if (named) session('name', repo);
        else fs.rmSync(marker);
      }
      const doc = scan();
      assert.deepEqual(doc.rows, expected.rows);
      assert.deepEqual(doc.sessions, expected.sessions);
    }
  });
}

test('a direct session added during upgrade counts alongside the original worktree once', t => {
  const { repo, tree, session, scan, legacy } = worktreeHome(t);
  session('name', repo);
  session('a', tree, 40);
  legacy(scan('--no-state'));
  session('b', repo, 20);
  const fresh = scan('--no-state');
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, fresh.rows);
    assert.deepEqual(doc.sessions, fresh.sessions);
  }
});

test('upgrading without a repository match never adds a third copy to old duplicate history', t => {
  const { repo, tree, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  const first = scan('--no-state');
  const marker = session('name', repo);
  const second = scan('--no-state');
  legacy(first, second);
  fs.rmSync(marker);
  const unresolved = scan();
  assert.deepEqual(unresolved.rows.map(r => r.out), [40, 40]);
  assert.deepEqual(unresolved.sessions.map(s => s.n), [1, 1]);
  session('name', repo);
  const repaired = scan();
  assert.deepEqual(repaired.rows, second.rows);
  assert.deepEqual(repaired.sessions, second.sessions);
});

for (const [where, amounts] of [['fallback', [20]], ['repo', [100]], ['repo', [10, 10]], ['repo', [40]], ['fallback', [40]]]) {
  test('unidentified legacy ' + where + ' usage survives a newly readable worktree (' + amounts.join('+') + ')', t => {
    const { home, root, repo, tree, session, scan, legacy } = worktreeHome(t);
    const folder = where === 'repo' ? repo : root;
    const original = amounts.map((n, i) => session('original' + i, folder, n));
    legacy(scan('--no-state'));
    for (const file of original) fs.rmSync(file);
    session('a', repo);
    session('b', tree, 40);
    const tokens = amounts.reduce((a, b) => a + b);
    const check = () => {
      const doc = scan();
      assert.equal(total(doc.rows, 'out'), tokens + 40);
      assert.equal(total(doc.rows, 'n'), amounts.length + 1);
      assert.equal(total(doc.sessions, 'n'), amounts.length + 1);
      close(total(doc.rows, 'cost'), (tokens + 40) / 100);
      return doc;
    };
    const first = check();
    assert.deepEqual(check().rows, first.rows);
    const other = session('c', path.join(home, 'elsewhere', 'demo'));
    const split = check();
    if (where === 'repo') {
      assert.equal(split.rows.find(r => r.project === repo).out, tokens);
      assert.equal(split.sessions.find(s => s.project === repo).n, amounts.length);
    }
    fs.rmSync(other);
    assert.deepEqual(check().rows, first.rows);
  });
}

test('repair uses the whole saved worktree share when one transcript expired after duplication', t => {
  const { root, repo, tree, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  const expired = session('b', path.join(root, 'second'), 60);
  const before = scan('--no-state');
  session('c', repo, 20);
  const after = scan('--no-state');
  legacy(before, after);
  fs.rmSync(expired);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, after.rows);
    assert.deepEqual(doc.sessions, after.sessions);
  }
});

test('worktree migration matches tokens when an estimate appears on a later scan', t => {
  const { tree, repo, session, scan, legacy } = worktreeHome(t);
  const file = session('a', tree, 40);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').slice(0, 2).join('\n') + '\n');
  const first = scan('--no-state');
  assert.equal(first.rows[0].cost, null);
  session('name', repo);
  legacy(first, scan('--no-state'));
  session('b', repo, 20);
  const doc = scan();
  assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.cost]), [[repo, 60, 0.6]]);
  assert.equal(total(doc.sessions, 'n'), 2);
});

test('worktree migration recognizes both copies before new direct activity', t => {
  const { tree, repo, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  const first = scan('--no-state');
  session('b', repo);
  legacy(first, scan('--no-state'));
  session('c', repo, 20);
  const doc = scan();
  assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.cost]), [[repo, 60, 0.6]]);
  assert.equal(total(doc.sessions, 'n'), 2);
});

test('a verified legacy split survives a later deletion and an ambiguous repository name', t => {
  const { home, root, repo, tree, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  const direct = session('b', repo, 20);
  session('c', repo);
  const original = scan('--no-state');
  legacy(original);
  assert.deepEqual(scan().rows, original.rows);
  fs.rmSync(direct);
  for (const doc of [scan(), scan()]) assert.deepEqual(doc.rows, original.rows);
  session('d', path.join(home, 'other', 'demo'));
  const doc = scan();
  assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.cost]).sort(), [[root, 40, 0.4], [repo, 20, 0.2]].sort());
  assert.equal(total(doc.sessions, 'n'), 2);
});

test('a partly deleted legacy total already covers the surviving worktree share', t => {
  const { repo, tree, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  const direct = session('b', repo, 20);
  session('c', repo);
  const original = scan('--no-state');
  legacy(original);
  fs.renameSync(direct, direct + '.away');
  const partial = scan();
  assert.deepEqual(partial.rows, original.rows);
  assert.deepEqual(partial.sessions, original.sessions);
  fs.renameSync(direct + '.away', direct);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, original.rows);
    assert.deepEqual(doc.sessions, original.sessions);
  }
});

for (const addedInTree of [false, true]) {
  test('an older collector can replace a mixed total without losing the recorded split, added in ' + (addedInTree ? 'tree' : 'repo'), t => {
    const { home, root, repo, tree, session, scan, legacy } = worktreeHome(t);
    session('a', tree, 40);
    const direct = session('b', repo, 20);
    session('c', repo);
    scan();
    const extra = session('d', addedInTree ? tree : repo, 10);
    // A previous collector replaces the entire entry when it grows.
    const larger = scan('--no-state');
    legacy(larger);
    fs.rmSync(direct);
    if (!addedInTree) fs.rmSync(extra);
    assert.deepEqual(scan().rows, larger.rows);
    session('e', path.join(home, 'elsewhere', 'demo'));
    const split = scan();
    assert.deepEqual(split.rows.map(r => [r.project, r.out]).sort(), [[root, addedInTree ? 50 : 40], [repo, addedInTree ? 20 : 30]].sort());
    assert.equal(total(split.sessions, 'n'), 3);
    assert.deepEqual(scan().sessions, split.sessions);
  });
}

test('an older collector’s extra usage is counted once when a missing worktree file returns', t => {
  const { tree, repo, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  session('b', repo, 20);
  scan();
  const extra = session('c', tree, 10);
  const larger = scan('--no-state');
  legacy(larger);
  fs.renameSync(extra, extra + '.away');
  assert.deepEqual(scan().rows, larger.rows);
  fs.renameSync(extra + '.away', extra);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, larger.rows);
    assert.deepEqual(doc.sessions, larger.sessions);
  }
});

test('an older collector can be first to see direct usage at a worktree project', t => {
  const { tree, repo, session, scan, legacy, file } = worktreeHome(t);
  session('a', tree, 40);
  session('b', repo);
  scan();
  const transcript = session('c', repo, 20);
  const larger = scan('--no-state');
  legacy(larger);
  const later = new Date(fs.statSync(file).mtimeMs + 5000);
  fs.utimesSync(transcript, later, later);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, larger.rows);
    assert.deepEqual(doc.sessions, larger.sessions);
  }
});

test('new worktree activity cannot account for equally sized growth saved by an older collector', t => {
  const { tree, repo, session, scan, legacy, file } = worktreeHome(t);
  session('a', tree, 40);
  session('b', repo, 20);
  scan();
  const expired = session('c', repo, 10);
  legacy(scan('--no-state'));
  fs.rmSync(expired);
  const later = session('d', tree, 10);
  const after = new Date(fs.statSync(file).mtimeMs + 5000);
  fs.utimesSync(later, after, after);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.n]), [[repo, 80, 4]]);
    assert.deepEqual(doc.sessions.map(r => r.n), [4]);
  }
});

test('one later file cannot make the whole legacy worktree new', t => {
  const { tree, repo, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  legacy(scan('--no-state'));
  session('b', tree, 10);
  session('name', repo);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.n, r.cost]), [[repo, 50, 2, 0.5]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 2]]);
  }
});

test('a later reply in the original worktree file does not duplicate its saved prefix', t => {
  const { tree, repo, session, scan, legacy, timestamp } = worktreeHome(t);
  const file = session('a', tree, 40);
  legacy(scan('--no-state'));
  const later = new Date(Date.parse(timestamp) + 60000).toISOString();
  fs.appendFileSync(file, jl(
    asst('a', 'next', later, 'claude-demo', { out: 10 }, { cwd: tree }),
    costState('a', 0.5, Date.parse(timestamp), { 'claude-demo': mu(0.5, { out: 50 }) })));
  session('name', repo);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.n, r.cost]), [[repo, 50, 2, 0.5]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 1]]);
  }
});

test('a growing worktree file must match the old replies to replace direct usage', t => {
  const { tree, repo, session, scan, legacy, timestamp } = worktreeHome(t);
  const file = session('a', tree, 30);
  fs.renameSync(file, file + '.away');
  const direct = session('b', repo, 40);
  legacy(scan('--no-state'));
  fs.rmSync(direct);
  fs.renameSync(file + '.away', file);
  fs.appendFileSync(file, jl(asst('a', 'next', timestamp, 'claude-demo', { out: 20 }, { cwd: tree })));
  session('name', repo);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out, r.n]), [[repo, 90, 3]]);
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 2]]);
  }
});

test('a previously unreadable worktree cannot replace incompatible legacy direct totals', t => {
  const { tree, repo, session, scan, legacy } = worktreeHome(t);
  const hidden = session('a', tree, 40);
  fs.renameSync(hidden, hidden + '.away');
  const direct = [session('b', repo, 10), session('c', repo, 10)];
  session('name', repo);
  legacy(scan('--no-state'));
  for (const file of direct) fs.rmSync(file);
  fs.renameSync(hidden + '.away', hidden);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.out, r.n, r.cost]), [[60, 3, 0.6]]);
    assert.equal(total(doc.sessions, 'n'), 3);
  }
});

test('pending usage keeps credit when one of the returned files disappears again', t => {
  const { tree, repo, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  session('name', repo);
  scan();
  const b = session('b', repo, 10), c = session('c', repo, 10);
  const larger = scan('--no-state');
  legacy(larger);
  fs.renameSync(c, c + '.away');
  const check = () => {
    const doc = scan();
    assert.deepEqual(doc.rows, larger.rows);
    assert.deepEqual(doc.sessions, larger.sessions);
  };
  check();
  fs.renameSync(b, b + '.away');
  check();
  check();
  fs.renameSync(b + '.away', b);
  fs.renameSync(c + '.away', c);
  check();
});

test('a stale worktree scan cannot overwrite a later repository observation', t => {
  const { tree, repo, session, scan, saved } = worktreeHome(t);
  session('a', tree, 40);
  session('b', repo);
  scan('--now', String(NOW + 1000));
  scan('--no-claude'); // The source is not observed in this scan.
  session('c', path.join(repo, '..', '..', 'other', 'demo'));
  scan('--now', String(NOW));
  assert.deepEqual(saved().rows.map(r => r.project), [repo]);
  assert.deepEqual(saved().sessions.map(s => s.project), [repo]);
});

function failedSave(home, state, filename) {
  const hook = path.join(home, 'fail-save.cjs');
  put(hook, `const fs = require('node:fs'), rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (dst.endsWith('${filename}')) throw Error('test write failure');
      return rename(src, dst);
    };`);
  const result = spawnSync(process.execPath, ['--require', hook, ...argsFor('file', home, ['--no-devcontainers', '--state', state])],
    { env: envFor(home, {}), encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /test write failure/);
  return JSON.parse(result.stdout);
}

test('a failed worktree backup still returns expired history and retries the write', t => {
  const { home, repo, tree, session, scan, state } = worktreeHome(t);
  const expired = session('a', repo, 20);
  scan();
  fs.rmSync(expired);
  session('b', repo);
  session('c', tree, 40);
  const doc = failedSave(home, state, 'worktrees.json');
  assert.equal(total(doc.rows, 'out'), 60);
  assert.equal(total(doc.sessions, 'n'), 2);
  assert.deepEqual(scan().rows, doc.rows);
  assert.ok(fs.existsSync(path.join(state, 'worktrees.json')));
});

test('a failed backup cannot prevent saving unrelated direct usage', t => {
  const { home, repo, tree, session, scan, state } = worktreeHome(t);
  session('a', tree, 40);
  session('name', repo);
  const direct = session('b', path.join(home, 'elsewhere'), 20);
  const before = failedSave(home, state, 'worktrees.json');
  fs.rmSync(direct);
  const after = scan();
  assert.deepEqual(after.rows, before.rows);
  assert.deepEqual(after.sessions, before.sessions);
});

test('retrying a failed aggregate write recovers the newer split after a file expires', t => {
  const { home, repo, tree, session, scan, state } = worktreeHome(t);
  session('a', tree, 40);
  session('name', repo);
  scan();
  const extra = session('b', tree, 10);
  const before = failedSave(home, state, 'history.json');
  fs.rmSync(extra);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, before.rows);
    assert.deepEqual(doc.sessions, before.sessions);
  }
});

test('a first failed save protects direct usage with an unchanged worktree', t => {
  const { home, tree, session, scan, state } = worktreeHome(t);
  const worktree = session('a', tree, 40);
  scan();
  fs.rmSync(worktree);
  const direct = session('b', path.join(home, 'elsewhere'), 20);
  const before = failedSave(home, state, 'history.json');
  assert.equal(total(before.rows, 'out'), 60);
  fs.rmSync(direct);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, before.rows);
    assert.deepEqual(doc.sessions, before.sessions);
  }
});

test('a second failed save protects new direct usage even when the worktree stays unchanged', t => {
  const { home, tree, session, scan, state } = worktreeHome(t);
  const worktree = session('a', tree, 40);
  failedSave(home, state, 'history.json');
  fs.rmSync(worktree);
  const direct = session('b', path.join(home, 'elsewhere'), 20);
  const before = failedSave(home, state, 'history.json');
  assert.equal(total(before.rows, 'out'), 60);
  fs.rmSync(direct);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows, before.rows);
    assert.deepEqual(doc.sessions, before.sessions);
  }
});

test('a failed aggregate write replays moves and direct changes once before the next scan', t => {
  const { home, repo, root, tree, session, scan, state } = worktreeHome(t);
  session('a', tree, 40);
  scan();
  const marker = session('name', repo);
  const direct = session('b', path.join(home, 'elsewhere'), 20);
  const moved = failedSave(home, state, 'history.json');
  fs.rmSync(direct);
  assert.deepEqual(scan().rows, moved.rows);
  fs.rmSync(marker);
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out]).sort(), [[root, 40], [path.join(home, 'elsewhere'), 20]].sort());
    assert.equal(total(doc.sessions, 'n'), 2);
  }
});

test('a worktree update survives interruption before the aggregate write and a later older writer', t => {
  const { home, repo, root, tree, session, scan, legacy, state } = worktreeHome(t);
  session('a', repo, 20);
  session('b', tree, 40);
  scan();
  const expired = session('c', tree, 10);
  assert.equal(total(failedSave(home, state, 'history.json').rows, 'out'), 70);
  session('d', repo, 5);
  legacy(scan('--no-state'));
  fs.rmSync(expired);
  session('e', path.join(home, 'other', 'demo'));
  const doc = scan();
  assert.deepEqual(doc.rows.map(r => [r.project, r.out]).sort(), [[root, 50], [repo, 25]].sort());
  assert.equal(total(doc.sessions, 'n'), 4);
});

for (const backup of [false, true]) {
  test('a restored worktree preserves an independent older repository total with backup = ' + backup, t => {
    const { tree, repo, root, session, scan, legacy, file: history } = worktreeHome(t);
    const hidden = session('a', tree, 40);
    const name = session('name', repo);
    if (backup) scan();
    fs.renameSync(hidden, hidden + '.away');
    const tokens = backup ? 70 : 100;
    const direct = [session('b', repo, tokens / 2), session('c', repo, tokens / 2)];
    legacy(scan('--no-state'));
    // Keep the write and the rename apart even on coarse filesystem clocks.
    const written = new Date((fs.statSync(hidden + '.away').mtimeMs + fs.statSync(history).mtimeMs) / 2);
    fs.utimesSync(history, written, written);
    for (const file of direct) fs.rmSync(file);
    if (backup) fs.rmSync(name);
    fs.renameSync(hidden + '.away', hidden);
    for (const doc of [scan(), scan()]) {
      const expected = backup ? [[root, 40], [repo, tokens]] : [[repo, 40 + tokens]];
      assert.deepEqual(doc.rows.map(r => [r.project, r.out]).sort(), expected.sort());
      assert.equal(total(doc.sessions, 'n'), 3);
    }
  });
}

test('a surviving direct reply cannot prove that a restored worktree was in a replacement total', t => {
  const { tree, repo, root, home, session, scan, legacy, file: history } = worktreeHome(t);
  const hidden = session('a', tree, 40);
  session('name', repo);
  scan();
  fs.renameSync(hidden, hidden + '.away');
  session('b', repo, 35);
  const expired = session('c', repo, 35);
  legacy(scan('--no-state'));
  const written = new Date((fs.statSync(expired).mtimeMs + fs.statSync(history).mtimeMs) / 2);
  fs.utimesSync(history, written, written);
  fs.rmSync(expired);
  fs.renameSync(hidden + '.away', hidden);
  session('other', path.join(home, 'elsewhere', 'demo'));
  for (const doc of [scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out]).sort(), [[repo, 70], [root, 40]].sort());
    assert.equal(total(doc.sessions, 'n'), 3);
  }
});

// A changed permission or name leaves the same file times as a restored
// file. The saved total already holds this worktree, so matching counts win.
for (const change of ['permissions', 'name']) {
  test('a matching worktree total is counted once after only its file ' + change + ' changed', t => {
    const { tree, repo, session, scan, legacy, file: history } = worktreeHome(t);
    session('name', repo);
    const file = session('a', tree, 40);
    const original = scan('--no-state');
    legacy(original);
    // Keep the write and the change apart even on coarse filesystem clocks.
    const written = new Date((fs.statSync(file).mtimeMs + fs.statSync(history).mtimeMs) / 2);
    fs.utimesSync(history, written, written);
    if (change === 'permissions') fs.chmodSync(file, 0o600);
    else {
      fs.renameSync(file, file + '.away');
      fs.renameSync(file + '.away', file);
    }
    for (const doc of [scan(), scan()]) {
      assert.deepEqual(doc.rows, original.rows);
      assert.deepEqual(doc.sessions, original.sessions);
    }
  });
}

test('one legacy repository total can contain usage from two different worktree folders', t => {
  const { root, repo, tree, session, scan, legacy } = worktreeHome(t);
  session('a', path.join(tree, 'src'), 40);
  session('b', path.join(path.dirname(root), 'src', 'feature'), 60);
  session('c', repo);
  session('d', path.join(repo, 'src'));
  const original = scan('--no-state');
  legacy(original);
  const doc = scan();
  assert.deepEqual(doc.rows, original.rows);
  assert.deepEqual(doc.sessions, original.sessions);
});

test('real usage in the fallback directory stays separate from a resolved worktree', t => {
  const { root, repo, tree, session, scan, legacy } = worktreeHome(t);
  session('a', tree, 40);
  session('b', root, 20);
  const original = scan('--no-state');
  legacy(original);
  assert.deepEqual(scan().rows, original.rows);
  session('c', repo);
  for (const doc of [scan('--no-state'), scan(), scan()]) {
    assert.deepEqual(doc.rows.map(r => [r.project, r.out]).sort(), [[root, 20], [repo, 40]].sort());
    assert.deepEqual(doc.sessions.map(s => [s.project, s.n]).sort(), [[root, 1], [repo, 1]].sort());
  }
});

test('a plugin eval follows its worktree once even without a host usage row', t => {
  const { repo, tree, session, scan, timestamp } = worktreeHome(t);
  session('a', tree);
  put(path.join(tree, 'evals', 'results', 'run', 'aggregate-result.json'), JSON.stringify({
    schemaVersion: 1, suite: { plugins: [], modelOverride: 'claude-demo' },
    cases: [{ name: 'one', arms: { with: [{ startedAt: timestamp, turns: 2, costUsd: 0.25 }] } }],
  }));
  scan();
  session('b', repo);
  const doc = scan();
  assert.deepEqual(doc.rows.map(r => [r.where, r.project, r.cost]), [['eval', repo, 0.25]]);
  assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[repo, 1]]);
});

test('a dev container of a Windows folder is named by the folder, in kept history too', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-winbox-'));
  const D = path.join(home, '.fake-docker');
  const win = 'c:\\Users\\me\\code\\winbox';
  const odd = '/srv/www/odd\\box'; // no Windows path: the folder's name has a backslash
  const box = (ch, name, folder, day) => {
    const id = ch.repeat(64);
    const S = `${ch.repeat(8)}-0000-0000-0000-000000000001`;
    put(path.join(D, id, 'fs', 'root/.claude/projects/-workspace', `${S}.jsonl`), jl(
      { type: 'user', cwd: '/workspace', sessionId: S, timestamp: `2026-11-${day}T08:59:00Z` },
      asst(S, `box-${ch}`, `2026-11-${day}T09:00:00Z`, 'claude-opus-5-5', { in: 2, out: 2 }, { cwd: '/workspace' }),
    ));
    return { id, name, running: false, finished: '2026-11-24T09:30:00Z', user: 'root', labels: { 'devcontainer.local_folder': folder } };
  };
  const tree = 'C:\\code\\app\\.claude\\worktrees\\feat'; // a container opened on a worktree
  put(path.join(D, 'containers.json'), JSON.stringify([box('c', 'win-1', win, '10'), box('d', 'odd-1', odd, '11'), box('e', 'tree-1', tree, '12')]));
  const rows = (doc) => doc.rows.map((r) => [r.d, r.where, r.box, r.project, r.n, r.in]);
  const now = [['2026-11-10', 'container', 'winbox', win, 1, 2], ['2026-11-11', 'container', 'odd\\box', odd, 1, 2], ['2026-11-12', 'container', 'feat', tree, 1, 2]];
  assert.deepEqual(rows(run(home, ['--no-state'])), now);
  // History from before: the box was the whole folder. One day is still in the transcripts, one is not.
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const row = (d, n) => ({ d, h: null, agent: 'claude', where: 'container', box: win, project: win, model: 'claude-opus-5-5', sub: false, n: 1, in: n, out: n, cr: 0, cw: 0, cost: null });
  // And a session on the host in that worktree: the container's project is the same folder, and the host's row still moves.
  fs.writeFileSync(path.join(state, 'history.json'), JSON.stringify({ v: 1,
    rows: [row('2026-11-10', 2), row('2026-09-01', 5), { ...row('2026-09-01', 3), where: 'host', box: null, project: tree }],
    sessions: [{ d: '2026-11-10', agent: 'claude', where: 'container', box: win, project: win, n: 1 }] }));
  const one = run(home, ['--state', state]);
  assert.deepEqual(rows(one), [['2026-09-01', 'container', 'winbox', win, 1, 5], ['2026-09-01', 'host', null, 'C:\\code\\app', 1, 3], ...now]);
  assert.deepEqual(one.sessions.map((s) => [s.d, s.box, s.n]), [['2026-11-10', 'winbox', 1], ['2026-11-11', 'odd\\box', 1], ['2026-11-12', 'feat', 1]]);
  assert.deepEqual(rows(run(home, ['--state', state])), rows(one));
  // An older collector wrote the file in between: the day it can still read is back under the whole folder.
  const hfile = path.join(state, 'history.json');
  const kept = JSON.parse(fs.readFileSync(hfile, 'utf8'));
  assert.equal(kept.paths, 1);
  fs.writeFileSync(hfile, JSON.stringify({ v: 1, rows: [...kept.rows, row('2026-11-10', 2)], sessions: kept.sessions }));
  assert.deepEqual(rows(run(home, ['--state', state])), rows(one));
  assert.equal(JSON.parse(fs.readFileSync(hfile, 'utf8')).rows.length, kept.rows.length);
});

test('Claude cost: session cost spread by weight, rate elsewhere, null without one', () => {
  const opus = (...ids) => ids.reduce((a, id) => a + weight(M[id]), 0);
  // own cost per session: S1 1.0 (largest cost-state), S3 0.01, S4 1.0, S5 1.5 - 1.0
  const rate = (1.0 + 0.01 + 1.0 + 0.5) / (opus('m1', 'm2', 'm3') + opus('m6') + opus('m7') + opus('m8'));
  const cl = pick(base.rows, { agent: 'claude' });
  const cost = (f) => total(pick(cl, f), 'cost');
  close(cost({ d: '2026-11-24', h: 10, sub: false, model: 'claude-opus-5-5' }), 1.0 * weight(M.m1) / opus('m1', 'm2', 'm3'), 'm1');
  close(cost({ d: '2026-11-24', h: 0 }), 1.0 * weight(M.m2) / opus('m1', 'm2', 'm3'), 'm2 stays with S1');
  close(cost({ where: 'container' }), rate * (weight(M.m10) + weight(M.m12) + weight(M.m13)), 'm10, m12, m13 from the rate');
  close(cost({ d: '2026-11-20', agent: 'claude' }), rate * weight(M.m9), 'm9 from the rate');
  close(cost({ d: '2026-11-24', h: 11, sub: true }), 1.0 * weight(M.m3) / opus('m1', 'm2', 'm3'), 'm3');
  close(cost({ d: '2026-11-24', h: 12, model: 'claude-opus-5-5' }), rate * weight(M.m5), 'm5 from the rate');
  close(cost({ d: '2026-11-21', h: 9 }), 1.0, 'm7 carries S4');
  close(cost({ d: '2026-11-21', h: 10 }), 0.5, 'm8 carries only what S5 added');
  close(cost({ project: '/fixtures/u/chain' }), 1.5, 'the chain costs its last total');
  assert.equal(pick(cl, { model: 'claude-sonnet-5-5' })[0].cost, null);
  const haiku = pick(cl, { model: 'claude-haiku-5-5' });
  assert.equal(haiku.length, 1);
  assert.deepEqual([haiku[0].n, haiku[0].in, haiku[0].out, haiku[0].cost], [0, 7, 3, 0.25]);
  assert.equal(pick(base.rows, { agent: 'codex' }).every((r) => r.cost === null), true);
});

test('Codex: repeats and forked replays dropped, cached input split out', () => {
  const cx = pick(base.rows, { agent: 'codex' });
  const a = pick(cx, { d: '2026-11-20' });
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].model, a[0].sub, a[0].n, a[0].in, a[0].cr, a[0].cw, a[0].out], ['gpt-x', false, 2, 70, 140, 3, 20]);
  const b = pick(cx, { d: '2026-11-21' });
  assert.equal(b.length, 1);
  assert.deepEqual([b[0].model, b[0].sub, b[0].n, b[0].in, b[0].out, b[0].project], ['gpt-y', true, 1, 60, 10, '/fixtures/u/proj']);
});

test('sessions per day', () => {
  const s = (f) => total(pick(base.sessions, f), 'n');
  assert.equal(s({ d: '2026-11-24', agent: 'claude', where: 'host', project: '/fixtures/u/proj' }), 2); // S1, S2
  assert.equal(s({ d: '2026-11-21', agent: 'claude' }), 2); // S4, S5
  assert.equal(s({ d: '2026-11-21', agent: 'codex' }), 1); // the sub-agent thread belongs to A
  assert.equal(s({ d: '2026-11-24', where: 'container' }), 4); // S7, S9, S10 and Codex X
});

test('limits', () => {
  assert.deepEqual(base.limits.claude, {
    at: 1795520000000, fiveHour: null,
    week: { pct: 58, resets: Date.parse('2026-11-29T05:00:00.000Z'), samples: [[1795500000000, 55], [1795510000000, 58]], trail: [], restarts: [] },
    weeks: [],
  });
  assert.deepEqual(base.limits.codex, {
    at: Date.parse('2026-11-21T10:05:00Z'), plan: 'pro',
    primary: { pct: 9, windowMinutes: 10080, resets: 1795969395000 },
    secondary: { pct: 20, windowMinutes: 300, resets: 1795600000000 },
    // 4, 5 and 6 inside one hour are one point; the repeat of 6 is no rise.
    week: { pct: 9, resets: 1795969395000, trail: [[Date.parse('2026-11-20T09:02:00Z'), 6], [Date.parse('2026-11-21T10:05:00Z'), 9]], restarts: [], samples: [] },
    weeks: [],
  });
});

test('limits.codex names the host login by its digest, only for a reading made since that login', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-codex-login-'));
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-codex-home-'));
  t.after(() => { for (const d of [home, elsewhere]) fs.rmSync(d, { recursive: true, force: true }); });
  assert.equal('acct' in base.limits.codex, false);
  const login = Math.ceil(signCodex(path.join(home, '.codex'), 'made-up-codex-account'));
  const digest = createHash('sha256').update('agent-usage-account:codex:made-up-codex-account').digest('hex');
  const later = ['--now', String(login + 60_000)];
  const rollout = (file, pct, ...at) => put(file, jl(
    { timestamp: new Date(at[0]).toISOString(), type: 'session_meta', payload: { id: 'L', session_id: 'L', cwd: '/fixtures/l' } },
    { timestamp: new Date(at[0]).toISOString(), type: 'turn_context', payload: { cwd: '/fixtures/l', model: 'gpt-x' } },
    ...at.map((ms, i) => tokenCount(new Date(ms).toISOString(), null, null, RL(pct + i)))));
  const host = path.join(home, '.codex', 'sessions', '2026', '11', '24', 'rollout-L.jsonl');
  const codex = (extra = [], env = {}) => run(home, ['--no-state', '--no-devcontainers', ...later, ...extra], 'file', env).limits.codex;
  // The newest reading was made before the login: it may be the account's before.
  rollout(host, 5, login - 60_000);
  assert.equal('acct' in codex(), false);
  // One made since: the login's, through the history step too, and never the raw id.
  rollout(host, 5, login - 60_000, login + 1);
  const d = run(home, ['--no-state', '--no-devcontainers', ...later]);
  assert.equal(d.limits.codex.acct, digest);
  const kept = run(home, ['--state', path.join(elsewhere, 'state'), '--no-devcontainers', ...later]);
  assert.equal(kept.limits.codex.acct, digest);
  for (const doc of [d, kept]) assert.doesNotMatch(JSON.stringify(doc), /made-up/);
  // $CODEX_HOME's login is not the one of the transcripts read (<home>/.codex/sessions).
  signCodex(elsewhere, 'made-up-elsewhere');
  const own = spawnSync(process.execPath, [SCRIPT, '--no-state', '--no-devcontainers', '--no-claude', '--no-copilot', '--no-opencode', '--no-agy', '--no-quotas', ...later], {
    env: envFor(home, { HOME: home, USERPROFILE: home, CODEX_HOME: elsewhere }), encoding: 'utf8' });
  assert.equal(own.stderr, '');
  assert.equal(JSON.parse(own.stdout).limits.codex.acct, digest);
  // A dev container's newer reading, without a sign-in beside it, is of no known account: no acct.
  const cid = 'c'.repeat(64);
  put(path.join(home, '.fake-docker', 'containers.json'), JSON.stringify([{ id: cid, name: 'box-c', running: false, finished: '2026-11-24T09:30:00Z', user: 'vscode',
    labels: { 'devcontainer.local_folder': '/fixtures/c' } }]));
  rollout(path.join(home, '.fake-docker', cid, 'fs', 'home/vscode/.codex/sessions/2026/11/24/rollout-C.jsonl'), 30, login + 2);
  const boxed = run(home, ['--no-state', ...later]).limits.codex;
  assert.deepEqual([boxed.at, 'acct' in boxed], [login + 2, false]);
  // An API key login has no account id: no acct.
  signCodex(path.join(home, '.codex'), null);
  assert.equal('acct' in codex(), false);
});

// A Codex home whose login can be switched and refreshed, with transcripts of one weekly window.
function codexSwitchHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-codex-switch-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const resets = Math.floor((Date.now() + 3 * 86_400_000) / 1000);
  const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  return {
    home, state: path.join(home, 'state'),
    digest: (id) => createHash('sha256').update(`agent-usage-account:codex:${id}`).digest('hex'),
    // A login (a new file) or a token refresh (the same account written again): when auth.json became it.
    signIn(id) { pause(); const at = signCodex(path.join(home, '.codex'), id); pause(); return at; },
    // `weeks`: how many weeks before this one its window is.
    rollout(name, pct, at, dir = path.join(home, '.codex', 'sessions', '2026', '12', '20'), weeks = 0) {
      const ts = new Date(at).toISOString();
      put(path.join(dir, `rollout-${name}.jsonl`), jl(
        { timestamp: ts, type: 'session_meta', payload: { id: name, session_id: name, cwd: '/fixtures/s' } },
        { timestamp: ts, type: 'turn_context', payload: { cwd: '/fixtures/s', model: 'gpt-x' } },
        tokenCount(ts, null, null, { primary: { used_percent: pct, window_minutes: 10080, resets_at: resets - weeks * 7 * 86_400 }, secondary: null, plan_type: 'pro' })));
    },
    saved() { return JSON.parse(fs.readFileSync(path.join(home, 'state', 'limits.json'), 'utf8')); },
  };
}

test('limits.codex after a login switch: only the new account\'s readings, under its name, through a token refresh', (t) => {
  const h = codexSwitchHome(t);
  const codex = (at, state = ['--state', h.state]) => {
    const c = run(h.home, [...state, '--no-devcontainers', '--no-claude', '--no-copilot', '--now', String(Math.ceil(at))]).limits.codex;
    return [c.week.pct, c.acct];
  };
  const one = h.signIn('made-up-1');
  h.rollout('a', 80, one - 60_000);
  // First sight of an account: the history so far is its.
  assert.deepEqual(codex(one + 60_000), [80, h.digest('made-up-1')]);
  assert.deepEqual([h.saved().codexAcct, 'codexSince' in h.saved()], [h.digest('made-up-1'), false]);
  // Another account, which replied 5% with the same reset: account 1's 80% is left out, no drop
  // waits to be confirmed, and the week kept starts over.
  const two = h.signIn('made-up-2');
  h.rollout('b', 5, Math.ceil(two) + 5);
  assert.deepEqual(codex(two + 60_000), [5, h.digest('made-up-2')]);
  const switched = h.saved();
  assert.deepEqual([switched.codexAcct, switched.codexSince], [h.digest('made-up-2'), two]);
  assert.equal(Object.values(switched.codexWeeks).flat().some(([, pct]) => pct === 80), false);
  // Account 1's week is kept under it, for a switch back.
  assert.deepEqual(Object.entries(switched.codexOthers).map(([a, o]) => [a, Object.values(o.weeks).flat().map(([, pct]) => pct)]), [[h.digest('made-up-1'), [80]]]);
  // A token refresh moves auth.json, not the account: the reading from before it is still the login's.
  const refresh = h.signIn('made-up-2');
  assert.deepEqual(codex(refresh + 60_000), [5, h.digest('made-up-2')]);
  assert.equal(h.saved().codexSince, two);
  // Without state no switch is recorded: only what came since auth.json became what it is counts, so
  // account 1's 80% is out of it.
  h.rollout('c', 6, Math.ceil(refresh) + 5);
  assert.deepEqual(codex(refresh + 60_000), [6, h.digest('made-up-2')]);
  assert.deepEqual(codex(refresh + 60_000, ['--no-state']), [6, h.digest('made-up-2')]);
});

test('limits.codex: a dev container\'s readings never join the week or the history of the host\'s account', (t) => {
  const h = codexSwitchHome(t);
  const cid = 'c'.repeat(64), docker = path.join(h.home, '.fake-docker');
  // An exited container is read again only after another run (`finished`).
  const exited = (finished) => put(path.join(docker, 'containers.json'), JSON.stringify([{ id: cid, name: 'box-c', running: false, finished, user: 'vscode',
    labels: { 'devcontainer.local_folder': '/fixtures/c' } }]));
  exited('2026-11-24T09:30:00Z');
  const codex = (at, state = ['--state', h.state]) => {
    const c = run(h.home, [...state, '--no-claude', '--no-copilot', '--now', String(Math.ceil(at))]).limits.codex;
    return [c.week.pct, c.acct];
  };
  // The highest kept: a trail has a point an hour, and the readings below can straddle a full one.
  const kept = () => Math.max(...Object.values(h.saved().codexWeeks).flat().map(([, pct]) => pct));
  const box = path.join(docker, cid, 'fs', 'home/vscode/.codex/sessions/2026/12/20');
  const at = Math.ceil(h.signIn('made-up-1'));
  h.rollout('host-1', 4, at + 1000);
  h.rollout('box-1', 80, at + 2000, box);
  // The container's is the newest: shown, for no account, and not kept with the host's.
  assert.deepEqual(codex(at + 10_000), [80, undefined]);
  assert.equal(kept(), 4);
  // The host replied since, too soon to confirm a drop: its own week, named for its login.
  h.rollout('host-2', 5, at + 60_000);
  assert.deepEqual(codex(at + 120_000), [5, h.digest('made-up-1')]);
  assert.equal(kept(), 5);
  assert.deepEqual(codex(at + 120_000, ['--no-state']), [5, h.digest('made-up-1')]);
  // A reading both hold (the container shares the host's sessions) is the host's.
  h.rollout('shared', 9, at + 180_000);
  h.rollout('shared', 9, at + 180_000, box);
  exited('2026-11-24T10:30:00Z');
  assert.deepEqual(codex(at + 200_000), [9, h.digest('made-up-1')]);
  assert.equal(kept(), 9);
});

test('limits.codex: a dev container signed in to the host\'s account shares its weeks, also once it is gone', (t) => {
  const DAY = 86_400_000, cid = 'c'.repeat(64);
  // The host used 40% last week and the container went on to 90%; this week the host replied first.
  const setup = (account, extra = {}) => { // `later`, below: ms since the host's sign-in
    const h = codexSwitchHome(t), docker = path.join(h.home, '.fake-docker');
    const box = path.join(docker, cid, 'fs', 'home/vscode/.codex'), days = path.join(box, 'sessions/2026/12/20');
    const at = Math.ceil(h.signIn('made-up-1'));
    signCodex(box, account);
    const containers = (list) => put(path.join(docker, 'containers.json'), JSON.stringify(list));
    const one = { id: cid, name: 'box-c', running: true, user: 'vscode', labels: { 'devcontainer.local_folder': '/fixtures/c' }, ...extra };
    containers([one]);
    h.rollout('host-old', 40, at - 6 * DAY, undefined, 1);
    h.rollout('box-old', 90, at - 5 * DAY, days, 1);
    h.rollout('host-new', 10, at - 60_000);
    const codex = (later, args = ['--state', h.state]) => {
      const c = run(h.home, [...args, '--no-claude', '--no-copilot', '--now', String(at + later)]).limits.codex;
      return [c.week.pct, c.acct === h.digest('made-up-1'), c.weeks.map((w) => w.peak)];
    };
    return { h, at, box, days, one, containers, codex, docker };
  };
  const a = setup('made-up-1');
  assert.deepEqual(a.codex(60_000), [10, true, [90]]);
  // Its sign-in is copied out by docker: no program of the container is run for it.
  const named = dockerLog({ D: a.docker }).filter((args) => args.some((x) => x.includes('auth.json')));
  assert.ok(named.length > 0 && named.every((args) => args[0] === 'cp'));
  // A newer reading of the container's is the account's too: named, and kept.
  a.h.rollout('box-new', 30, a.at + 150_000, a.days);
  assert.deepEqual(a.codex(180_000), [30, true, [90]]);
  // Stopped, then removed: what it told is still known.
  a.containers([{ ...a.one, running: false, finished: '2026-12-20T10:00:00Z' }]);
  assert.deepEqual(a.codex(240_000), [30, true, [90]]);
  a.containers([]);
  assert.deepEqual(a.codex(300_000), [30, true, [90]]);
  // Another account, an API key, or a sign-in docker couldn't copy: never the host's.
  for (const [account, extra] of [['made-up-2'], [null], ['made-up-1', { nologin: true }]]) {
    assert.deepEqual(setup(account, extra).codex(60_000), [10, true, [40]], String(account));
  }
  // Switched to another account: only what it used after that is the other's.
  const b = setup('made-up-1');
  assert.deepEqual(b.codex(60_000), [10, true, [90]]);
  signCodex(b.box, 'made-up-2', b.at + 100_000);
  b.h.rollout('box-other', 70, b.at + 110_000, b.days);
  b.h.rollout('host-last', 12, b.at + 111_000);
  assert.deepEqual(b.codex(170_000), [12, true, [90]]);
  // Switched to the host's account: what it used before that stays the other's.
  const c = setup('made-up-2');
  assert.deepEqual(c.codex(60_000), [10, true, [40]]);
  signCodex(c.box, 'made-up-1', c.at + 100_000);
  c.h.rollout('box-own', 20, c.at + 110_000, c.days);
  assert.deepEqual(c.codex(170_000), [20, true, [40]]);
  // The same, by a switcher that puts the file back with its old time: from when it is seen on.
  const d = setup('made-up-2');
  assert.deepEqual(d.codex(60_000), [10, true, [40]]);
  d.h.rollout('box-before', 80, d.at + 80_000, d.days);
  d.h.rollout('host-last', 12, d.at + 90_000);
  signCodex(d.box, 'made-up-1', d.at - DAY);
  assert.deepEqual(d.codex(120_000), [12, true, [40]]);
  d.h.rollout('box-own', 20, d.at + 130_000, d.days);
  assert.deepEqual(d.codex(170_000), [20, true, [40]]);
  // The same account again after a sign-in without one: what was used then is left out.
  const e = setup('made-up-1');
  assert.deepEqual(e.codex(60_000), [10, true, [90]]);
  signCodex(e.box, null, e.at + 100_000);
  e.h.rollout('box-lost', 80, e.at + 110_000, e.days);
  assert.deepEqual(e.codex(120_000), [80, false, [90]]);
  signCodex(e.box, 'made-up-1', e.at + 130_000);
  e.h.rollout('box-back', 25, e.at + 140_000, e.days);
  assert.deepEqual(e.codex(170_000), [25, true, [90]]);
  assert.equal(Object.values(e.h.saved().codexWeeks).flat().some(([, pct]) => pct === 80), false);
  // Its CODEX_HOME appears later, with sessions and no sign-in: the folder before said nothing of it.
  const g = setup('made-up-1', { env: ['CODEX_HOME=/cfg'] });
  assert.deepEqual(g.codex(60_000), [10, true, [90]]);
  g.h.rollout('cfg', 95, g.at - 4 * DAY, path.join(g.docker, cid, 'fs', 'cfg/sessions/2026/12/20'), 1);
  assert.deepEqual(g.codex(120_000), [10, true, [90]]);
  // Without state, a newer reading of the container's names the week: the host's from before its
  // sign-in may be another account's, and stay out of the weeks shown.
  const f = setup('made-up-1');
  f.h.rollout('box-new', 30, f.at + 150_000, f.days);
  assert.deepEqual(f.codex(180_000, ['--no-state']), [30, true, []]);
});

test('limits.codex: what a dev container used before it stopped counts, though no refresh saw it running', (t) => {
  const DAY = 86_400_000, HOUR = 3_600_000, cid = 'c'.repeat(64);
  const setup = () => {
    const h = codexSwitchHome(t), docker = path.join(h.home, '.fake-docker');
    const box = path.join(docker, cid, 'fs', 'home/vscode/.codex'), days = path.join(box, 'sessions/2026/12/20');
    const at = Math.ceil(h.signIn('made-up-1'));
    signCodex(box, 'made-up-1', at - 10 * DAY);
    const containers = (...list) => put(path.join(docker, 'containers.json'), JSON.stringify(list.map((c) => (
      { id: cid, name: 'box-c', user: 'vscode', labels: { 'devcontainer.local_folder': '/fixtures/c' }, ...c }))));
    const codex = (later) => {
      const c = run(h.home, ['--state', h.state, '--no-claude', '--no-copilot', '--now', String(at + later)]).limits.codex;
      return [c.week.pct, c.acct === h.digest('made-up-1'), c.weeks.map((w) => w.peak)];
    };
    // Last week: the host at 40%, and the container last seen running at 60%.
    h.rollout('host-old', 40, at - 6 * DAY, undefined, 1);
    h.rollout('box-1', 60, at - 6 * DAY + HOUR, days, 1);
    containers({ running: true });
    assert.deepEqual(codex(-5.5 * DAY), [60, true, []]);
    // It goes on to 90% and stops; this week the host replies first.
    h.rollout('box-2', 90, at - 5 * DAY, days, 1);
    h.rollout('host-new', 10, at - 60_000);
    return { h, containers, codex, stopped: { running: false, finished: new Date(at - 5 * DAY + HOUR).toISOString() } };
  };
  const a = setup();
  a.containers(a.stopped);
  assert.deepEqual(a.codex(60_000), [10, true, [90]]);
  a.containers();
  assert.deepEqual(a.codex(120_000), [10, true, [90]]);
  // Docker couldn't copy the sign-in at first: it is asked again, though the container stays stopped.
  const b = setup();
  b.containers({ ...b.stopped, nologin: true });
  assert.deepEqual(b.codex(60_000), [10, true, [60]]);
  b.containers(b.stopped);
  assert.deepEqual(b.codex(120_000), [10, true, [90]]);
  // So is a container whose files an earlier version kept, without its account.
  const c = setup(), cfile = path.join(c.h.state, 'containers', `${cid}.json`);
  c.containers(c.stopped);
  c.codex(60_000);
  const { login, told, ...before } = JSON.parse(fs.readFileSync(cfile, 'utf8'));
  assert.ok(login && told);
  put(cfile, JSON.stringify(before));
  fs.rmSync(path.join(c.h.state, 'limits.json'));
  assert.deepEqual(c.codex(120_000), [10, true, [90]]);
});

test('of a Codex sign-in file nothing but the account\'s digest is printed, logged or kept', (t) => {
  const h = codexSwitchHome(t), cid = 'c'.repeat(64), docker = path.join(h.home, '.fake-docker');
  const box = path.join(docker, cid, 'fs', 'home/vscode/.codex');
  const at = Math.ceil(h.signIn('made-up-1'));
  const container = (running) => put(path.join(docker, 'containers.json'), JSON.stringify([{ id: cid, name: 'box-c', running, finished: new Date(at).toISOString(), user: 'vscode',
    labels: { 'devcontainer.local_folder': '/fixtures/c' } }]));
  h.rollout('host', 10, at + 1000);
  h.rollout('box', 20, at + 2000, path.join(box, 'sessions/2026/12/20'));
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const all = (now) => {
    let text = '';
    for (const args of [['--state', h.state], ['--state', h.state, '--limits'], ['--no-state'], ['--no-state', '--limits']]) {
      const r = spawnSync(process.execPath, [SCRIPT, '--home', h.home, ...args, '--now', String(now)], { env: envFor(h.home), encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      text += r.stdout + r.stderr;
    }
    return text + files(h.state).map((f) => f + fs.readFileSync(f, 'utf8')).join('\n');
  };
  const secret = /made-up/;
  signCodex(box, 'made-up-2');
  container(true);
  const both = all(at + 60_000);
  assert.ok(both.includes(h.digest('made-up-1')) && both.includes(h.digest('made-up-2')));
  assert.doesNotMatch(both, secret);
  // Files that can't be parsed (whose parse error would quote them), of an API key, or far too large.
  const broken = ['{"tokens":{"access_token":"made-up-token"', 'made-up-token', '{"OPENAI_API_KEY":"made-up-key","tokens":null}', JSON.stringify({ tokens: { account_id: 'made-up-3', access_token: 'made-up-token'.repeat(200_000) } })];
  broken.forEach((text, i) => {
    for (const dir of [path.join(h.home, '.codex'), box]) put(path.join(dir, 'auth.json'), text);
    container(i % 2 === 0);
    assert.doesNotMatch(all(at + (i + 2) * 60_000), secret, String(i));
  });
});

test('Codex weeks: a switch back to an account goes on with its own history', (t) => {
  const h = codexSwitchHome(t);
  const codex = (at) => run(h.home, ['--state', h.state, '--no-devcontainers', '--no-claude', '--no-copilot', '--now', String(Math.ceil(at))]).limits.codex;
  const one = h.signIn('made-up-1');
  h.rollout('a', 40, one - 2 * 3_600_000);
  codex(one + 10);
  const two = h.signIn('made-up-2');
  h.rollout('b', 5, Math.ceil(two) + 5);
  assert.deepEqual(codex(two + 60_000).week.trail.map((p) => p[1]), [5]);
  const back = h.signIn('made-up-1');
  h.rollout('c', 45, Math.ceil(back) + 5);
  const r = codex(back + 60_000);
  assert.deepEqual([r.acct, r.week.pct, r.week.trail.map((p) => p[1])], [h.digest('made-up-1'), 45, [40, 45]]);
  assert.deepEqual(Object.keys(h.saved().codexOthers), [h.digest('made-up-2')]);
});

// The full collection runs only while the dashboard is open; the sidebar's poll records a switch.
function codexLateHome(t) {
  const h = codexSwitchHome(t);
  const go = (at, ...more) => run(h.home, ['--state', h.state, '--no-devcontainers', '--no-claude', '--no-copilot', '--now', String(Math.ceil(at)), ...more]);
  const pcts = (weeks) => Object.values(weeks).flat().map((p) => p[1]);
  return { h, full: (at) => go(at).limits.codex, poll: (at) => go(at, '--limits'),
    kept: () => ({ now: pcts(h.saved().codexWeeks), others: Object.fromEntries(Object.entries(h.saved().codexOthers).map(([a, o]) => [a, pcts(o.weeks)])) }) };
}

test('Codex weeks: replies no full collection saw before a switch still reach their own account', (t) => {
  const { h, full, poll, kept } = codexLateHome(t);
  const one = h.signIn('made-up-1');
  h.rollout('a', 20, one - 2 * 3_600_000);
  full(one + 10);
  h.rollout('b', 80, one - 3_600_000);
  const two = h.signIn('made-up-2');
  poll(two + 1);
  h.rollout('c', 5, Math.ceil(two) + 5);
  assert.deepEqual(full(two + 60_000).week.trail.map((p) => p[1]), [5]);
  assert.deepEqual(kept(), { now: [5], others: { [h.digest('made-up-1')]: [20, 80] } });
  // Collected again, nothing changes; back on the first account, its week goes on from there.
  full(two + 120_000);
  assert.deepEqual(kept(), { now: [5], others: { [h.digest('made-up-1')]: [20, 80] } });
  const back = h.signIn('made-up-1');
  h.rollout('d', 85, Math.ceil(back) + 5);
  assert.deepEqual(full(back + 60_000).week.trail.map((p) => p[1]), [20, 80, 85]);
});

test('Codex weeks: a switch and back before any full collection loses neither account\'s replies', (t) => {
  const { h, full, poll, kept } = codexLateHome(t);
  const one = h.signIn('made-up-1');
  h.rollout('a', 20, one - 2 * 3_600_000);
  full(one + 10);
  h.rollout('b', 80, one - 3_600_000);
  const two = h.signIn('made-up-2');
  poll(two + 1);
  h.rollout('c', 5, Math.ceil(two) + 5);
  const back = h.signIn('made-up-1');
  poll(back + 1);
  full(back + 60_000);
  assert.deepEqual(kept(), { now: [20, 80], others: { [h.digest('made-up-2')]: [5] } });
});

test('Codex weeks: a dev container\'s late replies reach the account it is signed in to, not the host\'s new one', (t) => {
  const h = codexSwitchHome(t), cid = 'c'.repeat(64), docker = path.join(h.home, '.fake-docker');
  const box = path.join(docker, cid, 'fs', 'home/vscode/.codex');
  const full = (at) => run(h.home, ['--state', h.state, '--no-claude', '--no-copilot', '--now', String(Math.ceil(at))]);
  const pcts = (weeks) => Object.values(weeks).flat().map((p) => p[1]);
  put(path.join(docker, 'containers.json'), JSON.stringify([{ id: cid, name: 'box-c', running: true, user: 'vscode', labels: { 'devcontainer.local_folder': '/fixtures/c' } }]));
  const one = h.signIn('made-up-1');
  signCodex(box, 'made-up-1');
  h.rollout('a', 20, one - 2 * 3_600_000);
  full(one + 1000);
  h.rollout('box', 80, one - 3_600_000, path.join(box, 'sessions/2026/12/20'));
  const two = h.signIn('made-up-2');
  h.rollout('b', 5, Math.ceil(two) + 5);
  full(two + 60_000);
  assert.deepEqual(pcts(h.saved().codexWeeks), [5]);
  assert.deepEqual(pcts(h.saved().codexOthers[h.digest('made-up-1')].weeks), [20, 80]);
});

test('the limits step records a Codex login switch and says from when a session reading is the login\'s', (t) => {
  const h = codexSwitchHome(t);
  const poll = (at, state = ['--state', h.state]) => run(h.home, [...state, '--limits', '--no-claude', '--no-copilot', '--now', String(Math.ceil(at))]).codexLogin;
  const one = h.signIn('made-up-1');
  // First sight: every reading is the login's.
  assert.deepEqual(poll(one), { acct: h.digest('made-up-1'), since: null });
  const two = h.signIn('made-up-2');
  assert.deepEqual(poll(two), { acct: h.digest('made-up-2'), since: two });
  assert.deepEqual([h.saved().codexAcct, h.saved().codexSince, h.saved().codexWeeks], [h.digest('made-up-2'), two, {}]);
  // A refresh keeps the switch's time; without state, auth.json's own is all there is.
  const refresh = h.signIn('made-up-2');
  assert.equal(poll(refresh).since, two);
  assert.deepEqual(poll(refresh, ['--no-state']), { acct: h.digest('made-up-2'), since: refresh });
  // An API key login names none.
  h.signIn(null);
  assert.equal(poll(refresh), undefined);
});

test('recent: what each project spent in the last 60 and 15 minutes, with and without ripgrep', () => {
  for (const mode of ['file', 'norg']) {
    const at = Date.parse('2026-11-24T10:16:00Z'); // m3 at 10:00 (16 min), m4 at 10:05 (11 min); m1 at 09:00 is out
    const d = run(fx.home, ['--no-state', '--now', String(at)], mode);
    // One entry a model: the dialog leaves other models out of Burning now.
    const hour = pick(d.rows, { d: '2026-11-24', h: 11, agent: 'claude', project: '/fixtures/u/proj' });
    // A model with cost and no reply (Haiku's title calls, n 0) is there too.
    assert.deepEqual(d.recent.map((x) => x.model).sort(), [...new Set(hour.map((x) => x.model))].sort(), mode);
    for (const x of d.recent) assert.deepEqual([x.agent, x.where, x.box, x.project], ['claude', 'host', null, '/fixtures/u/proj']);
    assert.deepEqual([total(d.recent, 'n60'), total(d.recent, 'n15'), Math.max(...d.recent.map((x) => x.last))], [2, 1, Date.parse('2026-11-24T10:05:00Z')]);
    close(total(d.recent, 'cost60'), total(hour, 'cost'), 'the hour 10:00-11:00Z is the last 60 minutes');
    const c15 = total(d.recent, 'cost15');
    assert.ok(c15 > 0 && c15 < total(d.recent, 'cost60'));
  }
  // Nothing in the last hour: no entry.
  assert.deepEqual(run(fx.home, ['--no-state', '--now', String(Date.parse('2026-11-24T13:30:00Z'))]).recent, []);
});

test('other models: flagged and never priced, not named Claude; Codex off OpenAI with no price; kept in models.json', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-other-'));
  const P = path.join(home, '.claude', 'projects', '-fixtures-l');
  const flagged = (s, total, startTime, models) => ({ ...costState(s, total, startTime, models), hasUnknownModelCost: true });
  const session = (s, at, model, cost, flag = true) => {
    const f = path.join(P, `${s}.jsonl`);
    put(f, jl({ type: 'user', cwd: '/fixtures/l', sessionId: s, timestamp: at },
      asst(s, `${s}-1`, at, model, { in: 10, out: 10 }, { cwd: '/fixtures/l' }),
      (flag ? flagged : costState)(s, cost, 9000 + cost, { [model]: mu(cost, { in: 10, out: 10 }) })));
    return f;
  };
  // Ollama under its own name: a made-up price, the session flagged, nowhere priced.
  const qwen = session('l1', '2026-11-24T09:00:00Z', 'qwen4:35b', 0.11);
  // A session flagged by an other model, then resumed on Claude: Claude stays Claude.
  const mixed = path.join(P, 'l2.jsonl');
  put(mixed, jl({ type: 'user', cwd: '/fixtures/l', sessionId: 'l2', timestamp: '2026-11-24T09:30:00Z' },
    asst('l2', 'l2-1', '2026-11-24T09:30:00Z', 'qwen4:35b', { in: 5, out: 5 }, { cwd: '/fixtures/l' }),
    asst('l2', 'l2-2', '2026-11-24T09:31:00Z', 'claude-opus-5-5', { in: 5, out: 5 }, { cwd: '/fixtures/l' }),
    flagged('l2', 0.3, 9100, { 'qwen4:35b': mu(0.1), 'claude-opus-5-5': mu(0.2) })));
  // A gateway's model priced in an unflagged session, and a Claude model an older Claude Code
  // had no price for.
  session('l3', '2026-11-24T10:00:00Z', 'gw-model', 0.2);
  session('l4', '2026-11-24T10:10:00Z', 'gw-model', 0.2, false);
  session('l5', '2026-11-24T10:20:00Z', 'claude-new-9', 0.4);
  // Codex: Ollama's provider and an unpriced model; Azure's with a priced one; OpenAI's with none.
  const C = path.join(home, '.codex', 'sessions', '2026', '11', '24');
  const codex = (id, provider, model) => put(path.join(C, `rollout-${id}.jsonl`), jl(
    { timestamp: '2026-11-24T09:00:00Z', type: 'session_meta', payload: { id, session_id: id, cwd: '/fixtures/l', ...(provider ? { model_provider: provider } : {}) } },
    { timestamp: '2026-11-24T09:00:00Z', type: 'turn_context', payload: { cwd: '/fixtures/l', model } },
    tokenCount('2026-11-24T09:01:00Z', 15, { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, total_tokens: 15 })));
  codex('x1', 'ollama', 'gpt-oss:20b');
  codex('x2', 'azure', 'gpt-5.4');
  codex('x3', 'openai', 'gpt-x');
  codex('x4', null, 'gpt-y');

  const want = { claude: ['qwen4:35b'], codex: ['gpt-oss:20b'] };
  for (const mode of ['file', 'norg']) assert.deepEqual(run(home, ['--no-state'], mode).other, want, mode);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const d = run(home, ['--state', state, '--now', String(Date.parse('2026-11-24T10:25:00Z'))]);
  assert.deepEqual(d.other, want);
  // Rows keep Claude Code's cost: the dialog takes it out. Recent and the biggest sessions say
  // each model's part, the sessions with its tokens by kind (input, output, cache write, cache
  // read), for the dialog to price.
  assert.ok(total(pick(d.rows, { model: 'qwen4:35b' }), 'cost') > 0);
  assert.ok(d.recent.some((x) => x.model === 'qwen4:35b' && x.tok60 > 0));
  const l2 = d.top.find((x) => x.sessionId === 'l2');
  assert.deepEqual(Object.keys(l2.models), ['claude-opus-5-5', 'qwen4:35b']);
  assert.deepEqual(l2.models['qwen4:35b'][0], 10);
  assert.deepEqual(l2.models['qwen4:35b'].slice(2), [5, 5, 0, 0]);
  close(l2.models['qwen4:35b'][1], 0.1, 'its cost-state cost');

  // Its transcripts gone, the model stays other by what models.json kept.
  fs.rmSync(qwen); fs.rmSync(mixed);
  assert.deepEqual(run(home, ['--no-state']).other.claude, []);
  assert.deepEqual(run(home, ['--state', state]).other, want);
  const kept = JSON.parse(fs.readFileSync(path.join(state, 'models.json'), 'utf8'));
  assert.deepEqual(kept.claude, { flagged: ['claude-new-9', 'claude-opus-5-5', 'gw-model', 'qwen4:35b'], priced: ['gw-model'] });
  assert.deepEqual(kept.codex, { flagged: ['gpt-5.4', 'gpt-oss:20b'], priced: ['gpt-x', 'gpt-y'] });
});

test('older days from stats-cache only before the first transcript day', () => {
  assert.deepEqual(base.older.activity.map((x) => x.date), ['2026-11-01']);
  assert.deepEqual(base.older.tokens.map((x) => x.date), ['2026-11-01']);
});

test('an empty home is an empty document, not an error', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-empty-'));
  for (const mode of ['file', 'norg']) {
    const d = run(home, [], mode);
    assert.deepEqual([d.rows, d.sessions, d.limits, d.older, d.top, d.punch, d.punchDays, d.recent, d.took.docker], [[], [], { claude: null, codex: null }, { activity: [], tokens: [] }, [], [], 0, [], 'ok']);
  }
  assert.ok(fs.existsSync(path.join(home, '.local', 'state', 'herdr-usage', 'history.json')));
});

test('history: settled days kept, the same rows again, a deleted transcript still counted', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const one = run(h.home, ['--state', state]);
  const hist = JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
  assert.deepEqual([...new Set(hist.rows.map((r) => r.d))].sort(), ['2026-11-10', '2026-11-20', '2026-11-21']);
  assert.ok(hist.rows.every((r) => r.h === null));
  assert.deepEqual(one.rows, base.rows);
  assert.deepEqual(one.limits.claude.week.trail, [[1795520000000, 58]]);

  const two = run(h.home, ['--state', state]);
  assert.deepEqual(two.rows, one.rows);
  assert.deepEqual(two.sessions, one.sessions);
  assert.deepEqual(two.limits.claude.week.trail, [[1795520000000, 58]]);

  fs.rmSync(path.join(h.P, '-fixtures-u-old', `${h.S3}.jsonl`));
  const three = run(h.home, ['--state', state]);
  assert.deepEqual(pick(three.rows, { d: '2026-11-10' }), pick(one.rows, { d: '2026-11-10' }));
  assert.deepEqual(pick(three.sessions, { d: '2026-11-10' }), pick(one.sessions, { d: '2026-11-10' }));
  assert.equal(pick(run(h.home, ['--no-state']).rows, { d: '2026-11-10' }).length, 0);
  assert.deepEqual(three.older.activity, base.older.activity); // the first row is still 2026-11-10

  put(h.cache, STATUS(60));
  fs.utimesSync(h.cache, new Date(1795530000000), new Date(1795530000000));
  const four = run(h.home, ['--state', state]);
  assert.deepEqual(four.limits.claude.week.trail, [[1795520000000, 58], [1795530000000, 60]]);
});

test('history: a day half deleted keeps the fuller stored row', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  // a second session on the old day, in the same project and model as S3
  const S8 = 'aaaaaaaa-0000-0000-0000-000000000008';
  const f8 = path.join(h.P, '-fixtures-u-old', `${S8}.jsonl`);
  put(f8, jl({ type: 'user', cwd: '/fixtures/u/old', sessionId: S8, timestamp: '2026-11-10T13:59:00Z' },
    asst(S8, 'm11', '2026-11-10T14:00:00Z', 'claude-opus-5-5', { in: 4, out: 4 })));
  const before = run(h.home, ['--state', state]);
  assert.equal(total(pick(before.rows, { d: '2026-11-10' }), 'n'), 2);
  fs.rmSync(f8); // the day is now half deleted
  assert.equal(total(pick(run(h.home, ['--no-state']).rows, { d: '2026-11-10' }), 'n'), 1);
  const after = run(h.home, ['--state', state]);
  assert.deepEqual(pick(after.rows, { d: '2026-11-10' }), pick(before.rows, { d: '2026-11-10' }));
  assert.equal(total(pick(after.sessions, { d: '2026-11-10' }), 'n'), 2);
});

test('history: runs at once leave valid files and the same rows', async () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const docs = await Promise.all(Array.from({ length: 6 }, () => runAsync(h.home, ['--state', state])));
  for (const d of docs) assert.deepEqual(d.rows, base.rows);
  const hist = JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
  assert.equal(hist.v, 1);
  const lim = JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8'));
  assert.deepEqual(Object.values(lim.claudeWeeks), [[[1795520000000, 58]]]);
  assert.deepEqual(fs.readdirSync(state).sort(), ['containers', 'history.json', 'limits.json', 'models.json', 'worktrees.json']);
});

test('bad flags fail with a message on stderr', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--bogus'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /unknown flag --bogus/);
});

test('top: the biggest sessions by tokens, both agents, by what each added', () => {
  const t = base.top;
  assert.ok(t.length <= 60);
  for (let i = 1; i < t.length; i++) assert.ok(t[i - 1].tok >= t[i].tok);
  const s1 = t[0];
  const tok = (u) => (u.in ?? 0) + (u.out ?? 0) + (u.cr ?? 0) + (u.cw ?? 0);
  const s1tok = tok(M.m1) + tok(M.m2) + tok(M.m3) + tok(M.m4) + 10; // + haiku's cost-only row
  assert.deepEqual([s1.agent, s1.sessionId, s1.project, s1.where, s1.box, s1.title, s1.n, s1.model, s1.tok], ['claude', fx.S1, '/fixtures/u/proj', 'host', null, 'Fix the login', 4, 'claude-opus-5-5', s1tok]);
  assert.equal(s1.first, Date.parse('2026-11-23T23:30:00Z'));
  assert.equal(s1.last, Date.parse('2026-11-24T10:05:00Z'));
  close(s1.cost, 1.25, 'S1 spent its cost-state');
  close(s1.sub, Math.round(((tok(M.m3) + tok(M.m4)) / s1tok) * 1e4) / 1e4, 'subagent share, in tokens');
  // Codex: thread A and the sub-agent thread forked from it are one session; gpt-x has no price.
  const a = t.find((x) => x.agent === 'codex' && x.sessionId === 'A');
  assert.deepEqual([a.project, a.n, a.tok, a.cost, a.est, a.title, a.model], ['/fixtures/u/proj', 3, 110 + 123 + 70, null, true, null, 'gpt-x']);
  close(a.sub, Math.round((70 / 303) * 1e4) / 1e4, 'the forked thread');
  const chain = t.filter((x) => x.project === '/fixtures/u/chain' && x.agent === 'claude').map((x) => x.cost).sort();
  assert.deepEqual(chain, [0.5, 1]);
  const box = t.find((x) => x.box === 'runbox');
  assert.equal(box.where, 'container');
  assert.equal(t.find((x) => x.sessionId === 'aaaaaaaa-0000-0000-0000-000000000005').title, null);
  // 31 days later only what was within them is left
  const later = run(fx.home, ['--no-state', '--now', String(NOW + 20 * 86400000)]);
  assert.ok(later.top.every((x) => x.last >= NOW + 20 * 86400000 - 31 * 86400000));
  assert.equal(later.top.some((x) => x.project === '/fixtures/u/old'), false); // 2026-11-10
});

test('punch: weekday and hour over 28 days and today, both agents', () => {
  const cells = (d) => Object.fromEntries(d.punch.map((p) => [`${p.dow}/${p.h}`, p]));
  const c = cells(base);
  assert.equal(c['1/0'].n, 1); // m2: Tuesday 2026-11-24, 00:30 in Rome
  assert.equal(total(base.punch, 'n'), total(base.rows, 'n'));
  close(total(base.punch, 'cost'), total(base.rows, 'cost'), 'every cost of the window');
  assert.ok(base.punch.every((p) => p.n > 0 && p.dow >= 0 && p.dow <= 6 && p.h >= 0 && p.h <= 23));
  assert.equal(base.punchDays, 15); // 2026-11-10, the first day with any record, to 2026-11-24
  const later = run(fx.home, ['--no-state', '--now', String(NOW + 20 * 86400000)]); // window from 2026-11-16
  assert.equal(total(later.punch, 'n'), total(base.rows.filter((r) => r.d >= '2026-11-16'), 'n'));
  assert.equal(later.punchDays, 29); // records go back further than the window
});

// The statusline's file written at `at`: the session's own reading `pct`, the window's peak and samples.
// `seen`: each session's last reading, as a statusline that keeps them writes it.
function writeCache(file, at, pct, peak = pct, samples = [], seen = undefined) {
  put(file, JSON.stringify({ fiveHour: null, fiveHourResets: null, sevenDay: pct, sevenDayResets: '2026-11-29T05:00:00.000Z',
    week: { resets: '2026-11-29T05:00:00.000Z', peak, samples, ...(seen ? { seen } : {}) } }));
  fs.utimesSync(file, new Date(at), new Date(at));
}
// The widget's poll (--limits) after the file is written at T + `min` minutes.
function poller() {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const at = (min, pct, peak, samples, seen) => { writeCache(h.cache, T + min * MIN, pct, peak, samples, seen); return run(h.home, ['--limits', '--state', state]).limits.claude; };
  const checks = () => JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8')).claudeChecks;
  return { h, state, at, checks };
}
const T = 1795600000000, MIN = 60000;

test('Claude: a reset inside the window is believed once two writes ten minutes apart say it', () => {
  const { h, state, at } = poller();
  assert.equal(at(0, 96).week.pct, 96);
  // The reset: the statusline's own reading falls, its peak of the window stays.
  assert.equal(at(60, 69, 96).week.pct, 96);
  assert.equal(at(60, 69, 96).week.pct, 96); // the same write, read again
  assert.equal(at(65, 70, 96).week.pct, 96); // five minutes on: still held
  const c = at(71, 71, 96);
  assert.equal(c.week.pct, 71);
  assert.deepEqual(c.week.restarts, [[T + 60 * MIN, 96]]);
  assert.deepEqual(c.week.trail, [[T, 96], [T + 60 * MIN, 69], [T + 71 * MIN, 71]]);
  // A session with no reply since the reset puts its 95 back: held, and the next reading denies it.
  assert.equal(at(72, 95, 96).week.pct, 71);
  assert.equal(at(73, 72, 96).week.pct, 72);
  // The statusline's samples of before the reset no longer count.
  const s = at(74, 72, 96, [[T + 30 * MIN, 96]]);
  assert.deepEqual([s.week.pct, s.week.samples], [72, []]);
  // A collection believes the same, and keeps what it believes.
  const d = run(h.home, ['--state', state]).limits.claude;
  assert.deepEqual([d.week.pct, d.week.restarts], [72, [[T + 60 * MIN, 96]]]);
  // Over the week's old peak a reading is a fresh one: a rise at once, the statusline's peak and samples again.
  const up = at(300, 97, 98, [[T + 299 * MIN, 98]]);
  assert.deepEqual([up.week.pct, up.week.samples], [98, [[T + 299 * MIN, 98]]]);
});

test('Claude: an idle session\'s older reading is no reset', () => {
  const { at, checks } = poller();
  assert.equal(at(0, 90).week.pct, 90);
  assert.equal(at(30, 60, 90).week.pct, 90); // held
  assert.equal(at(31, 91, 91).week.pct, 91); // a reply's reading denies it, and rises
  assert.equal(at(45, 60, 91).week.pct, 91); // held again
  assert.equal(at(52, 89, 91).week.pct, 91); // under three points: denies it
  assert.equal(at(58, 60, 91).week.pct, 91); // held again, from here
  assert.equal(checks()[String(Date.parse('2026-11-29T05:00:00.000Z'))].pend.at, T + 58 * MIN);
  const c = at(70, 89, 91);
  assert.deepEqual([c.week.pct, c.week.restarts, c.week.trail], [91, [], [[T, 90], [T + 31 * MIN, 91]]]);
  assert.deepEqual(checks(), {});
  // Three points under is held.
  assert.equal(at(71, 88, 91).week.pct, 91);
  assert.equal(checks()[String(Date.parse('2026-11-29T05:00:00.000Z'))].pend.pct, 88);
});

test('Claude, from a statusline that keeps each session\'s reading: its reset at once, an idle writer left out', () => {
  const { at, checks } = poller();
  const key = String(Date.parse('2026-11-29T05:00:00.000Z'));
  assert.equal(at(0, 96, 96, [], { a: [96, T] }).week.pct, 96);
  // The statusline saw the reset: its peak falls, its samples start again there.
  const after = [[T + 58 * MIN, 69]], seen = { a: [69, T + 58 * MIN], b: [96, T] };
  const r = at(60, 69, 69, after, seen);
  assert.deepEqual([r.week.pct, r.week.restarts, r.week.trail.slice(1), r.week.samples], [69, [[T + 58 * MIN, 96]], [[T + 58 * MIN, 69]], after]);
  // Idle sessions writing their own 7-day reading change nothing, and hold nothing.
  assert.equal(at(61, 96, 69, after, seen).week.pct, 69);
  assert.equal(at(62, 40, 70, [...after, [T + 62 * MIN, 70]], seen).week.pct, 70);
  assert.equal(checks()[key].pend, null);
  // A session it hadn't seen puts the old peak back: no session the last look knew moved there, so
  // it is left out, and with it its sample, without waiting for the statusline to drop it.
  const back = { ...seen, c: [96, T + 63 * MIN] };
  const held = at(63, 96, 96, [[T + 62 * MIN, 70], [T + 63 * MIN, 96]], back);
  assert.deepEqual([held.week.pct, held.week.samples], [70, [[T + 62 * MIN, 70]]]);
  assert.equal(at(80, 70, 96, [[T + 62 * MIN, 70], [T + 63 * MIN, 96]], back).week.pct, 70); // still, 17 minutes on
  // A session it knew moving there is a real rise, however big.
  const moved = { ...back, a: [75, T + 81 * MIN] };
  assert.equal(at(81, 75, 96, [[T + 63 * MIN, 96]], moved).week.pct, 75);
  assert.deepEqual(checks()[key], { restarts: [[T + 58 * MIN, 96]], pend: null, seen: moved });
});

test('Claude without a state folder: the highest of the window, as before', () => {
  const h = makeHome();
  writeCache(h.cache, T, 69, 96);
  assert.equal(run(h.home, ['--limits', '--no-state']).limits.claude.week.pct, 96);
  assert.equal(run(h.home, ['--no-state']).limits.claude.week.pct, 96);
  // With each session's last reading kept, the statusline's peak, whatever the last writer said.
  writeCache(h.cache, T, 96, 71, [], { a: [71, T] });
  assert.equal(run(h.home, ['--limits', '--no-state']).limits.claude.week.pct, 71);
});

test('past weeks of the limit, newest first, the current one left out', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const week = 7 * 86400000;
  const cur = Date.parse('2026-11-29T05:00:00.000Z');
  fs.writeFileSync(path.join(state, 'limits.json'), JSON.stringify({ v: 1, claudeWeeks: {
    [cur - 2 * week]: [[1, 10], [2, 40], [3, 35]], [cur - week]: [[4, 70]],
  } }));
  const d = run(h.home, ['--state', state]);
  assert.deepEqual(d.limits.claude.weeks, [{ resets: cur - week, peak: 70 }, { resets: cur - 2 * week, peak: 40 }]);
  assert.deepEqual(d.limits.claude.week.trail, [[1795520000000, 58]]);
});

test('containers: an exited one is read once, a running one only for what changed', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const cp = (log) => log.filter((a) => a[0] === 'cp').map((a) => a.find((x) => x.includes(':')).slice(0, 1));
  dockerLog(h);
  const one = run(h.home, ['--state', state]);
  const l1 = dockerLog(h);
  assert.deepEqual([...new Set(cp(l1))].sort(), ['1', '2', '3', '4']); // everything copied the first time
  assert.deepEqual(pick(one.rows, { where: 'container' }), pick(base.rows, { where: 'container' }));
  assert.deepEqual(pick(one.took.sources, { box: 'broken' }), [{ where: 'container', box: 'broken', error: 'Error response from daemon: boom' }]);

  const two = run(h.home, ['--state', state]);
  const l2 = dockerLog(h);
  assert.deepEqual([...new Set(cp(l2))].sort(), ['3', '4']); // 1: exited and unchanged; 2: listed by exec; 3: exec fails there
  assert.ok(l2.some((a) => a[0] === 'exec' && a.includes('find') && a.includes(h.cid(2))));
  assert.ok(!l2.some((a) => a[0] === 'exec' && a.includes('tar')));
  assert.deepEqual(two.rows, one.rows);
  assert.deepEqual(pick(two.took.sources, { box: 'boxproj' }).map((x) => x.via), ['cache', 'cache']);
  // A container's Codex session keeps its provider, read and from the cache: its model is other.
  assert.deepEqual([base.other.codex, one.other.codex, two.other.codex], [['gpt-z'], ['gpt-z'], ['gpt-z']]);

  fs.appendFileSync(h.f9, jl(asst('aaaaaaaa-0000-0000-0000-000000000009', 'm14', '2026-11-24T07:30:00Z', 'claude-opus-5-5', { in: 1, out: 1 })));
  fs.utimesSync(h.f9, new Date(1795600000000), new Date(1795600000000));
  const three = run(h.home, ['--state', state]);
  const l3 = dockerLog(h);
  const tar = l3.filter((a) => a[0] === 'exec' && a.includes('tar'));
  assert.equal(tar.length, 1);
  assert.deepEqual(tar[0].slice(tar[0].indexOf('--') + 1), ['-workspace/aaaaaaaa-0000-0000-0000-000000000009.jsonl']);
  assert.equal(total(pick(three.rows, { box: 'runbox' }), 'n'), 2);

  // the exited one stopped again: read again
  const cs = JSON.parse(fs.readFileSync(path.join(h.D, 'containers.json'), 'utf8'));
  cs[0].finished = '2026-11-24T11:00:00Z';
  fs.writeFileSync(path.join(h.D, 'containers.json'), JSON.stringify(cs));
  const four = run(h.home, ['--state', state]);
  assert.ok(cp(dockerLog(h)).includes('1'));
  assert.deepEqual(pick(four.rows, { box: 'boxproj' }), pick(one.rows, { box: 'boxproj' }));

  // a container that is gone leaves its cache behind no more; its rows stay in history only when settled
  fs.writeFileSync(path.join(h.D, 'containers.json'), JSON.stringify(cs.slice(1)));
  run(h.home, ['--state', state]);
  assert.equal(fs.readdirSync(path.join(state, 'containers')).some((n) => n.startsWith(h.cid(1))), false);
});

test('containers: an agent turned off is not read there, and its cached files come back with it', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  dockerLog(h);
  const off = run(h.home, ['--state', state, '--no-claude']);
  const log = dockerLog(h);
  assert.ok(log.length > 0);
  assert.ok(!log.some((a) => a.some((x) => String(x).includes('.claude'))), 'no Claude folder of a container is listed or copied');
  assert.equal(pick(off.rows, { where: 'container', agent: 'claude' }).length, 0);
  assert.deepEqual(pick(off.rows, { where: 'container', agent: 'codex' }), pick(base.rows, { where: 'container', agent: 'codex' }));
  // Only Copilot on: Docker is not asked at all.
  run(h.home, ['--state', state, '--no-claude', '--no-codex']);
  assert.deepEqual(dockerLog(h), []);
  // Claude on again: its container rows are back.
  const on = run(h.home, ['--state', state]);
  assert.deepEqual(pick(on.rows, { where: 'container' }), pick(base.rows, { where: 'container' }));
});

test('containers: replies added while an agent is off are read once it is on again', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const box = (d) => total(pick(d.rows, { box: 'boxproj', agent: 'claude' }), 'n');
  const before = box(run(h.home, ['--state', state])); // the cache is warm, with Claude's files
  // While Claude is off, the stopped container ran again: a new reply, a new FinishedAt.
  const dir = path.join(h.D, h.cid(1), 'fs', 'home/vscode/.claude/projects');
  const sub = fs.readdirSync(dir)[0];
  const f = path.join(dir, sub, fs.readdirSync(path.join(dir, sub))[0]);
  fs.appendFileSync(f, jl(asst('aaaaaaaa-0000-0000-0000-000000000007', 'm15', '2026-11-24T10:30:00Z', 'claude-opus-5-5', { in: 1, out: 1 }, { cwd: '/workspace' })));
  const cs = JSON.parse(fs.readFileSync(path.join(h.D, 'containers.json'), 'utf8'));
  cs[0].finished = '2026-11-24T11:00:00Z';
  fs.writeFileSync(path.join(h.D, 'containers.json'), JSON.stringify(cs));
  run(h.home, ['--state', state, '--no-claude']);
  // Claude on again, the container still stopped: its new reply is read.
  assert.equal(box(run(h.home, ['--state', state])), before + 1);
});

test('docker absent, or not answering, leaves the host part as it was', () => {
  const absent = run(fx.home, ['--no-state'], 'file', { PATH: EMPTY_PATH, HERDR_USAGE_DOCKER: '' });
  assert.equal(absent.took.docker, 'absent');
  assert.equal(pick(absent.rows, { where: 'container' }).length, 0);
  assert.deepEqual(pick(absent.rows, { where: 'host', agent: 'codex' }), pick(base.rows, { where: 'host', agent: 'codex' }));
  for (const mode of ['file', 'norg']) {
    const t0 = Date.now();
    const hung = run(fx.home, ['--no-state', '--docker-timeout', '300'], mode, { FAKE_DOCKER_HANG: '1' });
    assert.ok(Date.now() - t0 < 3000, 'no hang');
    assert.equal(hung.took.docker, 'timeout');
    assert.equal(pick(hung.rows, { where: 'container' }).length, 0);
  }
  // A program named by the variable that is not there, and a variable that names none.
  const gone = run(fx.home, ['--no-state'], 'file', { HERDR_USAGE_DOCKER: JSON.stringify([path.join(EMPTY_PATH, 'no-docker')]) });
  assert.equal(gone.took.docker, 'absent');
  for (const bad of ['docker', '[]', '["docker", 1]']) {
    const d = run(fx.home, ['--no-state'], 'file', { HERDR_USAGE_DOCKER: bad });
    assert.equal(d.took.docker, 'HERDR_USAGE_DOCKER is not a JSON array of strings', bad);
    assert.deepEqual(pick(d.rows, { where: 'host' }), pick(base.rows, { where: 'host' }));
  }
});

test('host-only collection skips Docker and preserves hidden container history', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const flags = ['--state', state, '--now', String(NOW + 14 * 86400000)];
  const enabled = run(h.home, flags);
  assert.equal(enabled.took.docker, 'ok');
  for (const key of ['rows', 'sessions']) assert.ok(pick(enabled[key], { where: 'container' }).length);

  const history = path.join(state, 'history.json');
  const saved = fs.readFileSync(history, 'utf8');
  const cached = path.join(state, 'containers', h.cid(1) + '.json');
  const cachedText = fs.readFileSync(cached, 'utf8');
  const down = { FAKE_DOCKER_DOWN: '1' };
  assert.equal(run(h.home, flags, 'file', down).took.docker, 'Cannot connect to the Docker daemon');
  dockerLog(h);

  const disabled = run(h.home, [...flags, '--no-devcontainers'], 'file', down);
  assert.deepEqual(dockerLog(h), []);
  assert.ok(!('docker' in disabled.took));
  for (const key of ['rows', 'sessions']) assert.deepEqual(disabled[key], pick(enabled[key], { where: 'host' }));
  assert.ok(disabled.took.sources.every((s) => s.where === 'host'));
  assert.equal(fs.readFileSync(history, 'utf8'), saved);
  assert.equal(fs.readFileSync(cached, 'utf8'), cachedText);
  const enabledAgain = run(h.home, flags);
  assert.deepEqual(enabledAgain.rows, enabled.rows);
  assert.deepEqual(enabledAgain.sessions, enabled.sessions);
});

test('Codex estimates: priced when printed, from history too, never kept there', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-price-'));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const C = path.join(home, '.codex', 'sessions', '2026', '11');
  const u = (i, c, o, w = 0) => ({ input_tokens: i, cached_input_tokens: c, cache_write_input_tokens: w, output_tokens: o, total_tokens: i + o });
  const file = (day, model, ts, total, last) => jl(
    { timestamp: ts, type: 'session_meta', payload: { id: day, cwd: '/fixtures/u/priced', source: 'cli' } },
    { timestamp: ts, type: 'turn_context', payload: { model } },
    tokenCount(ts, total, last, RL(3)),
  );
  // 1M uncached input, 2M cached, 0.5M output; and an old settled day; and a model with no price.
  put(path.join(C, '24', 'r-now.jsonl'), file('now', 'gpt-5.5', '2026-11-24T11:30:00Z', 3_500_000, u(3_000_000, 2_000_000, 500_000)));
  put(path.join(C, '10', 'r-old.jsonl'), file('old', 'gpt-6.2-sol', '2026-11-10T11:30:00Z', 1_100_000, u(1_000_000, 0, 100_000, 400_000)));
  put(path.join(C, '23', 'r-none.jsonl'), file('none', 'gpt-unknown', '2026-11-23T11:30:00Z', 10, u(5, 0, 5)));
  put(path.join(C, '22', 'r-astra.jsonl'), file('astra', 'gpt-6.2-astra', '2026-11-22T11:30:00Z', 1_300_000, u(1_000_000, 0, 100_000, 200_000)));
  put(path.join(C, '21', 'r-astra63.jsonl'), file('astra63', 'gpt-6.3-astra', '2026-11-21T11:30:00Z', 1_800_000, u(1_500_000, 500_000, 100_000, 200_000)));
  const d = run(home, ['--state', state]);
  const cost = (dd) => pick(d.rows, { agent: 'codex', d: dd })[0];
  close(cost('2026-11-24').cost, (1 * 5 + 2 * 0.5 + 0.5 * 30) , 'gpt-5.5, cache write priced as input');
  close(cost('2026-11-10').cost, (1 * 2 + 0.1 * 10 + 0.4 * 2.5), 'gpt-6.2-sol with a cache-write price');
  assert.equal(cost('2026-11-23').cost, null);
  close(cost('2026-11-22').cost, (1 * 8 + 0.1 * 40 + 0.2 * 10), 'gpt-6.2-astra');
  close(cost('2026-11-21').cost, (1 * 8 + 0.5 * 0.40 + 0.1 * 40 + 0.2 * 10), 'gpt-6.3-astra');
  assert.ok(d.rows.every((r) => r.est === true));
  const hist = JSON.parse(fs.readFileSync(path.join(state, 'history.json'), 'utf8'));
  assert.ok(hist.rows.length > 0);
  assert.ok(hist.rows.every((r) => r.cost === null && !('est' in r)), 'no estimate in history');
  // the transcript gone, history's row is priced again
  fs.rmSync(path.join(C, '10', 'r-old.jsonl'));
  close(pick(run(home, ['--state', state]).rows, { d: '2026-11-10' })[0].cost, 1 * 2 + 0.1 * 10 + 0.4 * 2.5, 'priced from history');
  // recent: the last hour's tokens and estimate
  const r = run(home, ['--no-state', '--now', String(Date.parse('2026-11-24T12:00:00Z'))]).recent;
  assert.deepEqual([r.length, r[0].agent, r[0].tok60, r[0].est], [1, 'codex', 3_500_000, true]);
  close(r[0].cost60, 21, 'recent estimate');
  const top = d.top.find((x) => x.sessionId === 'now');
  close(top.cost, 21, 'top estimate');
  assert.equal(top.tok, 3_500_000);
});

test('Codex chart projects a same-hour spike from weekly readings alongside its average pace', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-burst-'));
  const file = path.join(home, '.codex', 'sessions', '2026', '11', '24', 'r-spike.jsonl');
  const at = Date.parse('2026-11-24T11:50:00Z');
  const minute = 60000;
  const reading = (ago, pct) => tokenCount(new Date(at - ago * minute).toISOString(), null, null, {
    secondary: { used_percent: pct, window_minutes: 10080, resets_at: at / 1000 + 2 * 86400 },
  });
  put(file, jl(reading(48, 22), reading(30, 22), reading(25, 21), reading(23, 5), reading(10, 28), reading(0, 32)));
  const chart = (now, flags) => {
    const doc = run(home, ['--now', String(now), ...flags]);
    return weekView(prepare([{ machine: null, doc }], now), now, 'codex');
  };
  for (const flags of [['--no-state'], [], []]) {
    const w = chart(at, flags);
    // The unchanged reading half an hour ago gives the baseline. The lower readings are noise.
    assert.deepEqual(w.burst, { perHour: 20, runsOutAt: at + 204 * minute });
    assert.equal(w.projection.at(-1)[0], w.end);
    assert.ok(w.projection.at(-1)[1] < 100);
  }
  assert.equal(chart(at + 91 * minute, []).burst, null);
  fs.appendFileSync(file, jl(reading(-30, 32)));
  assert.equal(chart(at + 30 * minute, []).burst, null);
});

test('Codex: a reading three points under or more is a reset once one ten minutes on is as low', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const C = path.join(h.home, '.codex', 'sessions', '2026', '11', '22');
  // `credits` makes each event its own: the same payload in another file would be its copy.
  const RLR = (pct) => RL(pct, { credits: { balance: String(pct) } });
  put(path.join(C, 'r-reset.jsonl'), jl(
    { timestamp: '2026-11-21T11:00:00Z', type: 'session_meta', payload: { id: 'R', cwd: '/fixtures/u/proj', source: 'cli' } },
    tokenCount('2026-11-21T11:00:00Z', null, null, RLR(8)), // a point under 9: noise
    tokenCount('2026-11-22T08:00:00Z', null, null, RLR(2)), // held
    tokenCount('2026-11-22T08:05:00Z', null, null, RLR(9)), // a reading near 9 lets it go
    tokenCount('2026-11-22T08:06:00Z', null, null, RLR(3)), // held again
    tokenCount('2026-11-22T08:20:00Z', null, null, RLR(4)), // ten minutes on and as low: the reset
    tokenCount('2026-11-22T08:40:00Z', null, null, RLR(5)), // a rise in its hour: a point of its own
    tokenCount('2026-11-22T08:50:00Z', null, null, RLR(6)), // which a rise in the same hour moves
  ));
  // A sub-agent's thread starting with a copy of its parent's history, stamped at its own start.
  put(path.join(C, 'r-copy.jsonl'), jl(
    tokenCount('2026-11-22T09:00:00.000Z', null, null, RL(40)),
    tokenCount('2026-11-22T09:00:00.010Z', null, null, RL(41)),
  ));
  // A model's own limit (Spark's), the newest reading of all.
  put(path.join(C, 'r-spark.jsonl'), jl(
    tokenCount('2026-11-22T09:10:00Z', null, null, RL(1, { limit_id: 'codex_bengalfox', limit_name: 'GPT-5.3-Codex-Spark' })),
  ));
  const at = (iso) => Date.parse(iso);
  const read = (flags) => run(h.home, [...flags, '--now', String(at('2026-11-22T09:00:00Z'))]).limits.codex;
  const want = {
    pct: 6, resets: 1795969395000, restarts: [[at('2026-11-22T08:06:00Z'), 9]],
    trail: [[at('2026-11-20T09:02:00Z'), 6], [at('2026-11-21T10:05:00Z'), 9], [at('2026-11-22T08:06:00Z'), 3], [at('2026-11-22T08:20:00Z'), 4], [at('2026-11-22T08:50:00Z'), 6]],
    samples: [[at('2026-11-22T08:06:00Z'), 3], [at('2026-11-22T08:20:00Z'), 4], [at('2026-11-22T08:40:00Z'), 5], [at('2026-11-22T08:50:00Z'), 6]],
  };
  const d = read(['--no-state']);
  assert.deepEqual(d.week, want);
  assert.deepEqual([d.at, d.primary.pct], [at('2026-11-22T08:50:00Z'), 6]);
  // Kept in limits.json and read again with the transcripts, it says the same, and so it does
  // once the older transcripts are gone.
  assert.deepEqual(read(['--state', state]).week, want);
  assert.deepEqual(read(['--state', state]).week, want);
  fs.rmSync(path.join(h.home, '.codex', 'sessions', '2026', '11', '20'), { recursive: true, force: true });
  fs.rmSync(path.join(h.home, '.codex', 'sessions', '2026', '11', '21'), { recursive: true, force: true });
  assert.deepEqual(read(['--state', state]).week, want);
});

test('Codex: servers that disagree turn by turn are no reset', () => {
  const h = makeHome();
  const rows = [];
  for (let i = 0; i < 16; i++) rows.push(tokenCount(new Date(Date.parse('2026-11-23T10:00:00Z') + i * 120000).toISOString(), null, null, RL(i % 2 ? 9 : 0)));
  put(path.join(h.home, '.codex', 'sessions', '2026', '11', '23', 'r-two.jsonl'), jl(...rows));
  const w = run(h.home, ['--no-state']).limits.codex.week;
  assert.deepEqual([w.pct, w.restarts], [9, []]);
  // Three points under, and as low ten minutes on: a reset.
  rows.push(tokenCount('2026-11-23T11:00:00Z', null, null, RL(6)), tokenCount('2026-11-23T11:12:00Z', null, null, RL(6, { credits: { balance: 'b' } })));
  put(path.join(h.home, '.codex', 'sessions', '2026', '11', '23', 'r-two.jsonl'), jl(...rows));
  const r = run(h.home, ['--no-state']).limits.codex.week;
  assert.deepEqual([r.pct, r.restarts], [6, [[Date.parse('2026-11-23T11:00:00Z'), 9]]]);
});

test('Codex weeks: earlier windows kept in limits.json and printed, newest first', () => {
  const h = makeHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const old = 1795969395 - 7 * 86400;
  put(path.join(h.home, '.codex', 'sessions', '2026', '11', '15', 'r-old.jsonl'), jl(
    { timestamp: '2026-11-15T09:00:00Z', type: 'session_meta', payload: { id: 'O', cwd: '/fixtures/u/proj', source: 'cli' } },
    tokenCount('2026-11-15T09:00:00Z', 5, { input_tokens: 5, output_tokens: 0, total_tokens: 5 }, { primary: { used_percent: 40, window_minutes: 10080, resets_at: old }, secondary: null, plan_type: 'pro' }),
    tokenCount('2026-11-15T12:00:00Z', 6, { input_tokens: 1, output_tokens: 0, total_tokens: 1 }, { primary: { used_percent: 71, window_minutes: 10080, resets_at: old + 3 }, secondary: null, plan_type: 'pro' }),
  ));
  const d = run(h.home, ['--state', state]);
  assert.deepEqual(d.limits.codex.weeks, [{ resets: old * 1000, peak: 71 }]);
  assert.equal(d.limits.codex.week.pct, 9);
  const lim = JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8'));
  assert.equal(Object.keys(lim.codexWeeks).length, 2);
  // The old transcript gone, the week stays.
  fs.rmSync(path.join(h.home, '.codex', 'sessions', '2026', '11', '15', 'r-old.jsonl'));
  assert.deepEqual(run(h.home, ['--state', state]).limits.codex.weeks, [{ resets: old * 1000, peak: 71 }]);
});

test('Codex weeks: a temporary later reset does not hide the week that actually ran dry', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-weeks-'));
  const sessions = path.join(home, '.codex', 'sessions', '2026', '11', '19');
  const early = Date.parse('2026-11-24T12:00:00Z');
  const old = Date.parse('2026-11-29T12:00:00Z');
  const temporary = Date.parse('2026-12-03T12:00:00Z');
  const current = Date.parse('2026-12-05T12:00:00Z');
  const reading = (day, pct, resets) => tokenCount(`2026-11-${day}T12:00:00Z`, null, null, RL(pct, {
    primary: { used_percent: pct, window_minutes: 10080, resets_at: resets / 1000 },
  }));
  const oldFile = path.join(sessions, 'r-earlier.jsonl');
  put(oldFile, jl(
    reading(19, 40, early), reading(21, 72, early),
    reading(22, 20, old),
    reading(26, 1, temporary),
    reading(27, 100, old),
  ));
  put(path.join(sessions, 'r-current.jsonl'), jl(reading(28, 8, current), reading(30, 12, current)));
  const now = Date.parse('2026-11-30T14:00:00Z');
  const read = (flags = []) => run(home, ['--now', String(now), ...flags]);
  const expected = [{ resets: old, peak: 100 }, { resets: early, peak: 72 }];
  // In the dialog each was cut short when the next window started, a week before its own reset:
  // the early one by the old one (22 Nov), the old one by the current one (28 Nov). The temporary
  // one cuts nothing.
  const cut = [{ resets: early, peak: 72, ended: old - 7 * 86400000 }, { resets: old, peak: 100, ended: current - 7 * 86400000 }];
  for (const flags of [['--no-state'], []]) {
    const doc = read(flags);
    assert.deepEqual(doc.limits.codex.weeks, expected);
    assert.equal(doc.limits.codex.week.pct, 12);
    assert.deepEqual(weekView(prepare([{ machine: null, doc }], now), now, 'codex').earlier, cut);
  }
  fs.unlinkSync(oldFile);
  assert.deepEqual(read().limits.codex.weeks, expected);
});

// ------------------------------------------------------------------ plugin evals

// A home whose sessions started in two plugin projects, each with `claude plugin eval` results:
// `plug` under evals/ (a run with its trace kept, one without, the same file copied once more, and
// a code-review result of the same name), `other` under the eval folder its manifest names.
function evalHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-evals-'));
  const P = path.join(home, '.claude', 'projects');
  const plug = path.join(home, 'work', 'plug');
  const other = path.join(home, 'work', 'other');
  const session = (dir, id, cwd, ts) => put(path.join(P, dir, `${id}.jsonl`), jl(
    { type: 'user', cwd, sessionId: id, timestamp: ts },
    asst(id, `e-${id}`, ts, 'claude-opus-5-5', { in: 1, out: 1 }, { cwd }),
  ));
  session('-work-plug', 'cccccccc-0000-0000-0000-000000000001', plug, '2026-11-24T09:00:00Z');
  session('-work-other', 'cccccccc-0000-0000-0000-000000000002', other, '2026-11-24T09:30:00Z');

  // The kept trace: a result line a turn, cumulative; the last one is longer than the tail read
  // first (it holds the final message), so the whole file is read.
  const trace = path.join(home, 'tmp', 'e-kept', 'out', 'trace.jsonl');
  const result = (turns, opus, haiku, text) => ({ type: 'result', subtype: 'success', num_turns: turns, result: text, total_cost_usd: opus[4] + haiku[4],
    modelUsage: Object.fromEntries([['claude-opus-5-5', opus], ['claude-haiku-5-5', haiku]].map(([m, u]) => [m, { inputTokens: u[0], outputTokens: u[1], cacheReadInputTokens: u[2], cacheCreationInputTokens: u[3], costUSD: u[4], contextWindow: 200000 }])) });
  put(trace, jl(
    { type: 'system', subtype: 'init', model: 'claude-opus-5-5' },
    result(2, [4, 700, 30000, 9000, 0.1], [50, 20, 0, 0, 0.05], 'part'),
    { type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(100) }] } },
    result(5, [8, 1752, 91234, 23156, 0.3], [100, 50, 0, 0, 0.1], 'x'.repeat(300 * 1024)),
  ));
  const run = (o) => ({ score: 1, passed: true, error: null, graders: [], ...o });
  const kept = run({ turns: 5, costUsd: 0.5, judgeCostUsd: 0.1, durationSeconds: 120, startedAt: '2026-11-23T10:00:00.000Z', tracePath: trace });
  // Its temp folder is gone; across midnight in Rome: 23:30 + an hour is 00:30 on the 23rd.
  const gone = run({ turns: 2, costUsd: 0.3, judgeCostUsd: 0.05, durationSeconds: 3600, startedAt: '2026-11-22T22:30:00.000Z', tracePath: path.join(home, 'tmp', 'e-gone', 'out', 'trace.jsonl') });
  const doc = (cases, root = plug) => JSON.stringify({ schemaVersion: 1, claudeVersion: '2.1.337', startedAt: '2026-11-22T22:30:00.000Z', costUsd: 0.8, partial: false,
    suite: { root, modelOverride: 'claude-opus-5-5', judgeModel: 'claude-sonnet-5-5', plugins: [{ name: 'plug', version: '1.0.0', path: root }] }, cases });
  const first = path.join(plug, 'evals', 'results', '2026-11-22T22-30-00-000Z', 'aggregate-result.json');
  put(first, doc([{ name: 'release', arms: { with: [kept], without: [gone] } }]));
  fs.utimesSync(first, 1795400000, 1795400000);
  put(path.join(plug, 'evals', 'results', 'suite', 'release', 'aggregate-result.json'), doc([{ name: 'release', arms: { with: [kept] } }])); // a copy
  put(path.join(plug, 'evals', 'results', 'review', 'aggregate-result.json'), JSON.stringify({ schemaVersion: 1, findings: [], costUsd: 9 })); // not a plugin eval's
  put(path.join(plug, 'evals', 'results', 'a', 'b', 'c', 'd', 'e', 'aggregate-result.json'), doc([{ name: 'deep', arms: { with: [run({ turns: 1, costUsd: 9, startedAt: '2026-11-23T10:00:00.000Z' })] } }])); // too deep

  put(path.join(other, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'other', experimental: { evals: 'tests/evals' } }));
  // Before the first transcript: no stand-in for Claude Code's own counts of those days.
  put(path.join(other, 'tests', 'evals', 'results', 'x', 'aggregate-result.json'),
    doc([{ name: 'old', arms: { with: [run({ turns: 3, costUsd: 0.2, judgeCostUsd: 0, durationSeconds: 10, startedAt: '2026-11-10T09:00:00.000Z', tracePath: null })] } }], other));
  put(path.join(home, '.claude', 'stats-cache.json'), JSON.stringify({
    dailyActivity: [{ date: '2026-11-01', messageCount: 5, sessionCount: 1 }, { date: '2026-11-15', messageCount: 9, sessionCount: 2 }], dailyModelTokens: [],
  }));
  return { home, plug, other, trace, first };
}
const evalRows = (doc) => pick(doc.rows, { where: 'eval' }).map((r) => [r.d, r.h, r.project, r.model, r.n, r.in, r.out, r.cr, r.cw, Math.round(r.cost * 1e6) / 1e6]).sort();

test('plugin evals: each run of a result file under its project, tokens from a kept trace, its cost alone without', () => {
  const h = evalHome();
  const doc = run(h.home, ['--no-state']);
  assert.deepEqual(evalRows(doc), [
    ['2026-11-10', null, h.other, 'claude-opus-5-5', 3, 0, 0, 0, 0, 0.2],
    // the run without its trace: its cost less the judge's, on the suite's model; the judge's own row
    ['2026-11-23', 0, h.plug, 'claude-opus-5-5', 2, 0, 0, 0, 0, 0.25],
    ['2026-11-23', 0, h.plug, 'claude-sonnet-5-5', 0, 0, 0, 0, 0, 0.05],
    // the kept trace's last result line: a row a model, the turns on the costliest
    ['2026-11-23', 11, h.plug, 'claude-haiku-5-5', 0, 100, 50, 0, 0, 0.1],
    ['2026-11-23', 11, h.plug, 'claude-opus-5-5', 5, 8, 1752, 91234, 23156, 0.3],
    ['2026-11-23', 11, h.plug, 'claude-sonnet-5-5', 0, 0, 0, 0, 0, 0.1],
  ]);
  for (const r of pick(doc.rows, { where: 'eval' })) assert.deepEqual([r.agent, r.box, r.sub], ['claude', null, false]);
  assert.deepEqual(pick(doc.sessions, { where: 'eval' }).map((s) => [s.d, s.project, s.n]).sort(), [['2026-11-10', h.other, 1], ['2026-11-23', h.plug, 2]]);
  assert.ok(doc.top.length > 0 && doc.top.every((s) => s.where === 'host'));
  const { ms, ...took } = doc.took.evals;
  assert.deepEqual(took, { files: 3, runs: 3, traces: 1 });
  assert.ok(ms >= 0);
  // Claude Code's own counts before the first transcript: the eval of the 10th is no transcript.
  assert.deepEqual(doc.older.activity.map((x) => x.date), ['2026-11-01', '2026-11-15']);
  // Host only: eval runs are no container's.
  const host = run(h.home, ['--no-state', '--no-devcontainers']);
  assert.deepEqual(evalRows(host), evalRows(doc));
  // Without results, no figure.
  assert.ok(!('evals' in base.took));
});

test('plugin evals: evals.json keeps a trace\'s tokens after it is gone, and an unchanged file unread', () => {
  const h = evalHome();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-state-'));
  const one = run(h.home, ['--state', state]);
  const cfile = path.join(state, 'evals.json');
  const text = fs.readFileSync(cfile, 'utf8');
  const mtime = fs.statSync(cfile).mtimeMs;
  assert.equal(JSON.parse(text).v, 1);
  const two = run(h.home, ['--state', state]);
  assert.deepEqual(evalRows(two), evalRows(one));
  assert.equal(fs.readFileSync(cfile, 'utf8'), text);
  assert.equal(fs.statSync(cfile).mtimeMs, mtime); // nothing changed: not written

  fs.rmSync(path.dirname(path.dirname(h.trace)), { recursive: true });
  assert.ok(evalRows(run(h.home, ['--state', state])).some((r) => r[3] === 'claude-haiku-5-5' && r[5] === 100));
  assert.equal(pick(run(h.home, ['--no-state']).rows, { where: 'eval', model: 'claude-haiku-5-5' }).length, 0); // no cache: the cost alone

  // The same size and time: not parsed again.
  const t = fs.readFileSync(h.first, 'utf8');
  fs.writeFileSync(h.first, t.replace('"costUsd":0.3,', '"costUsd":0.7,'));
  fs.utimesSync(h.first, 1795400000, 1795400000);
  assert.deepEqual(evalRows(run(h.home, ['--state', state])), evalRows(one));
  // Written again: read again, the known run keeping its trace's tokens.
  fs.utimesSync(h.first, 1795400100, 1795400100);
  const three = evalRows(run(h.home, ['--state', state]));
  assert.ok(three.some((r) => r[1] === 0 && r[3] === 'claude-opus-5-5' && r[9] === 0.65));
  assert.ok(three.some((r) => r[3] === 'claude-haiku-5-5' && r[5] === 100));

  // A project that can't be reached (a volume not mounted) counts for nothing and is not forgotten:
  // back, its runs still have the tokens of the trace that is gone.
  const away = `${h.plug}-away`;
  fs.renameSync(h.plug, away);
  assert.equal(pick(run(h.home, ['--state', state]).rows, { where: 'eval', project: h.plug }).length, 0);
  fs.renameSync(away, h.plug);
  assert.ok(evalRows(run(h.home, ['--state', state])).some((r) => r[3] === 'claude-haiku-5-5' && r[5] === 100));

  // A project whose transcripts are gone is still looked in, from evals.json.
  fs.rmSync(path.join(h.home, '.claude', 'projects', '-work-plug'), { recursive: true });
  assert.ok(pick(run(h.home, ['--state', state]).rows, { where: 'eval', project: h.plug }).length > 0);
  assert.equal(pick(run(h.home, ['--no-state']).rows, { where: 'eval', project: h.plug }).length, 0);

  // An unreadable cache is made again, not set aside.
  fs.writeFileSync(cfile, '{');
  run(h.home, ['--state', state]);
  assert.equal(JSON.parse(fs.readFileSync(cfile, 'utf8')).v, 1);
  assert.ok(!fs.readdirSync(state).some((f) => f.includes('corrupt')));
});
