import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pollReadings, quotaId } from './subscriptions.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const statusline = path.join(here, 'claude-statusline.mjs');
const now = Math.floor(Date.now() / 1000) * 1000;
const five = now / 1000 + 1000;
const week = now / 1000 + 50000;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cache = path.join(home, '.claude', 'statusline', '.usage-cache.json');
  const dir = path.join(home, '.local', 'state', 'herdr-usage', 'quotas');
  function run(args, input = '', { account = '', status = 0, env = {} } = {}) {
    const r = spawnSync(process.execPath, args, { cwd: home, encoding: 'utf8', input,
      env: { ...process.env, HOME: home, USERPROFILE: home, PI_HERDR_ACCOUNT: account, CLAUDE_CONFIG_DIR: '', ...env } });
    assert.equal(r.status, status, r.error?.message || r.stderr);
    assert.equal(r.stderr, '');
    return r.stdout;
  }
  function pi(events, account) {
    // Load only the single file a person copies into Pi. Simulate Pi's two events.
    fs.copyFileSync(path.join(here, 'pi-quotas.js'), path.join(home, 'pi-quotas.mjs'));
    const stdout = run(['--input-type=module', '-e', `
      import extension from './pi-quotas.mjs';
      import { readFileSync } from 'node:fs';
      Date.now = () => ${now};
      const callbacks = {};
      extension({ on: (name, callback) => callbacks[name] = callback });
      for (const event of JSON.parse(readFileSync(0))) {
        const { provider, ...http } = event;
        if (event.data) callbacks.provider_stream_event?.(event);
        else callbacks.after_provider_response?.({ status: 200, ...http }, { model: { provider } });
      }
    `], JSON.stringify(events), { account });
    assert.equal(stdout, '');
  }
  return { home, cache, dir, run, pi };
}

const input = JSON.stringify({ rate_limits: {
  five_hour: { used_percentage: 0, resets_at: five },
  seven_day: { used_percentage: 20.6, resets_at: week },
}, session_id: 'not-for-the-cache' });

test('Claude helper writes just the fields the existing limits poll reads, including 0%', t => {
  const { home, cache, run } = fixture(t);
  assert.equal(run([statusline], input), 'week 21%\n');
  const saved = fs.readFileSync(cache, 'utf8');
  const { week: w, fiveHourWindow: h, acctFrom, ...fields } = JSON.parse(saved);
  assert.deepEqual(fields, { fiveHour: 0, fiveHourResets: five * 1000, sevenDay: 21, sevenDayResets: week * 1000 });
  assert.equal(acctFrom, null); // no account file
  assert.deepEqual([w.resets, w.peak, h.resets, h.peak], [week * 1000, 21, five * 1000, 0]);
  assert.ok(!saved.includes('not-for-the-cache'), 'the session id is kept only as a hash');
  for (const bad of ['{', '{}', '{"rate_limits":{"seven_day":{"used_percentage":null,"resets_at":42}}}']) {
    assert.equal(run([statusline], bad), '');
    assert.equal(fs.readFileSync(cache, 'utf8'), saved);
  }
  const doc = JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--no-state', '--home', home]));
  assert.deepEqual(doc.limits.claude.fiveHour, { pct: 0, resets: five * 1000 });
  assert.equal(doc.limits.claude.week.pct, 21);
  assert.equal(doc.limits.claude.week.resets, week * 1000);
  assert.deepEqual(fs.readdirSync(path.dirname(cache)), ['.usage-cache.json']);
});

test('Claude helper names the account by its digest, reading .claude.json again only when it changed', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const config = path.join(home, '.claude.json');
  const put = (id, at, file = config) => {
    fs.writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: id, emailAddress: 'someone@example.invalid' }, projects: {} }));
    fs.utimesSync(file, at, at);
  };
  const read = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
  const collect = (...flags) => JSON.parse(run([path.join(here, 'collect.mjs'), '--home', home, '--no-devcontainers', '--no-rg', ...flags])).limits.claude;
  // No account file: no acct, and the statusline says what it said before.
  assert.equal(run([statusline], said('a', 20, 5)), 'week 20%\n');
  assert.equal(read().acct, undefined);
  assert.equal(read().acctFrom, null);
  assert.equal(collect('--limits', '--no-state').acct, undefined);
  put('made-up-uuid-1', 1_800_000_000);
  assert.equal(run([statusline], said('a', 21, 5)), 'week 21%\n');
  const first = read();
  assert.equal(first.acct, digest('made-up-uuid-1'));
  assert.deepEqual(first.acctFrom, [1_800_000_000_000, fs.statSync(config).size, fs.statSync(config).ino]);
  assert.doesNotMatch(fs.readFileSync(cache, 'utf8'), /made-up|example\.invalid/);
  // Another account of the same size and time: the file isn't read again.
  put('made-up-uuid-2', 1_800_000_000);
  run([statusline], said('a', 22, 5));
  assert.equal(read().acct, digest('made-up-uuid-1'));
  assert.equal(read().sevenDay, 22);
  // Its time moved: read again, but the reading is the last reply's, still the first account's.
  put('made-up-uuid-2', 1_800_000_100);
  run([statusline], said('a', 22, 5));
  assert.equal(read().acct, digest('made-up-uuid-1'));
  // The next reply is the second account's.
  run([statusline], said('a', 23, 5));
  assert.equal(read().acct, digest('made-up-uuid-2'));
  assert.equal(read().sevenDay, 23);
  // A redraw with nothing new rewrites nothing, even after the account file was touched.
  const before = fs.readFileSync(cache, 'utf8');
  fs.utimesSync(config, 1_800_000_200, 1_800_000_200);
  run([statusline], said('a', 23, 5));
  assert.equal(fs.readFileSync(cache, 'utf8'), before);
  // The collector forwards it, through the history step too.
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  assert.equal(collect('--limits', '--no-state').acct, digest('made-up-uuid-2'));
  assert.equal(collect('--limits', '--state', state).acct, digest('made-up-uuid-2'));
  const full = collect('--state', state);
  assert.equal(full.acct, digest('made-up-uuid-2'));
  assert.equal(full.week.pct, 23);
  // CLAUDE_CONFIG_DIR moves the account file.
  const other = path.join(home, 'config');
  fs.mkdirSync(other);
  put('made-up-uuid-3', 1_800_000_000, path.join(other, '.claude.json'));
  run([statusline], said('a', 24, 5), { env: { CLAUDE_CONFIG_DIR: other } });
  assert.equal(read().acct, digest('made-up-uuid-3'));
  // Signed out (the file is gone): the readings stay named for their account, and a later reply
  // (none comes while signed out) would be no account's.
  fs.rmSync(config);
  run([statusline], said('a', 24, 5));
  assert.equal(read().acct, digest('made-up-uuid-3'));
  run([statusline], said('a', 25, 5));
  assert.equal(read().acct, undefined);
  assert.equal(read().sevenDay, 25);
  // A digest the helper didn't write is never forwarded.
  fs.writeFileSync(cache, JSON.stringify({ ...read(), acct: 'NOT-A-DIGEST' }));
  assert.equal(collect('--limits', '--no-state').acct, undefined);
});

test('Claude helper: a new login is never given the account before\'s readings, nor two profiles each other\'s', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const profile = (name, id) => {
    const dir = path.join(home, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
    return { env: { CLAUDE_CONFIG_DIR: dir } };
  };
  const read = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
  const now = () => [read().acct, read().sevenDay, read().fiveHour];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
  // Two sessions of account A.
  const p = profile('p', 'made-up-a');
  run([statusline], said('a', 60, 40, 1000), p);
  run([statusline], said('b', 62, 41, 2000), p);
  assert.deepEqual(now(), [digest('made-up-a'), 62, 41]);
  assert.deepEqual(poll().week.trail.map(x => x[1]), [62]);
  // Session a signs in to B (the same profile's file): its redraws still bring A's last reply.
  profile('p', 'made-up-b');
  run([statusline], said('a', 60, 40, 1000), p);
  assert.deepEqual(now(), [digest('made-up-a'), 62, 41]);
  // A session the cache hasn't seen counts at its next reply, not before.
  run([statusline], said('c', 30, 3, 500), p);
  assert.deepEqual(now(), [digest('made-up-a'), 62, 41]);
  // a's first reply as B: the windows start over from it, a lower reading than A's and the same
  // reset time, so no peak, sample or trail of A's goes with it.
  run([statusline], said('a', 10, 2, 1500), p);
  assert.deepEqual(now(), [digest('made-up-b'), 10, 2]);
  assert.deepEqual(read().week.samples.map(x => x[1]), [10]);
  const r = poll();
  assert.deepEqual([r.acct, r.week.pct, r.week.trail.map(x => x[1]), r.week.restarts, r.weeks], [digest('made-up-b'), 10, [10], [], []]);
  // b, idle with A's reading, redraws: nothing back. c, unseen before, now counts its reply.
  run([statusline], said('b', 62, 41, 2000), p);
  assert.deepEqual(now(), [digest('made-up-b'), 10, 2]);
  run([statusline], said('c', 12, 4, 900), p);
  assert.deepEqual(now(), [digest('made-up-b'), 12, 4]);
  // A second profile, still on A, running at once: each reply moves the cache to its account,
  // and a redraw never does; neither account's reading is ever named for the other.
  const q = profile('q', 'made-up-a');
  run([statusline], said('d', 70, 50, 100), q); // unseen: not yet
  assert.deepEqual(now(), [digest('made-up-b'), 12, 4]);
  run([statusline], said('d', 71, 51, 200), q);
  assert.deepEqual(now(), [digest('made-up-a'), 71, 51]);
  const a = poll(); // A's own history goes on, with nothing of B's
  assert.deepEqual([a.acct, a.week.pct, a.week.trail.map(x => x[1])], [digest('made-up-a'), 71, [62, 71]]);
  run([statusline], said('c', 12, 4, 900), p); // a redraw of B's
  assert.deepEqual(now(), [digest('made-up-a'), 71, 51]);
  run([statusline], said('c', 13, 4, 1000), p);
  assert.deepEqual(now(), [digest('made-up-b'), 13, 4]);
  const back = poll();
  assert.deepEqual([back.acct, back.week.pct, back.week.trail.map(x => x[1])], [digest('made-up-b'), 13, [10, 12, 13]]); // 12: read while A's was the cache's account
});

test('Claude helper: an unseen session of another account counts at its next reply, in a window the cache has none of', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const login = (id) => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
  const now = () => { const c = JSON.parse(fs.readFileSync(cache, 'utf8')); return [c.acct, c.sevenDay, c.fiveHour]; };
  // Account A's cache has only the weekly window; B's session x brings only the 5-hour one.
  login('made-up-a');
  run([statusline], said('a', 60, undefined, 1000));
  login('made-up-b');
  run([statusline], said('x', undefined, 5, 100));
  assert.deepEqual(now(), [digest('made-up-a'), 60, undefined]);
  run([statusline], said('x', undefined, 5, 100)); // a redraw
  assert.deepEqual(now(), [digest('made-up-a'), 60, undefined]);
  run([statusline], said('x', undefined, 6, 200));
  assert.deepEqual(now(), [digest('made-up-b'), undefined, 6]);
});

// Two plans on one email: one account ID, told apart by the organization.
const hash = (s) => createHash('sha256').update('agent-usage-account:claude:' + s).digest('hex');
const ONE = hash('made-up-a'), planOf = (org) => hash(`made-up-a|org:${org}`);
function plans(t) {
  const f = fixture(t), state = path.join(f.home, 'state');
  const read = () => JSON.parse(fs.readFileSync(f.cache, 'utf8'));
  return { ...f, state, read,
    login: (org) => fs.writeFileSync(path.join(f.home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'made-up-a', emailAddress: 'someone@example.invalid', ...(org && { organizationUuid: org, organizationName: 'Made Up Org' }) } })),
    reply: (...a) => f.run([statusline], said(...a)),
    now: () => [read().acct, read().plan, read().sevenDay],
    saved: () => JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8')),
    poll: () => JSON.parse(f.run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', f.home])),
  };
}

test('Claude plans: two on one email keep limits and history of their own, and only digests are saved', t => {
  const { cache, state, read, login, reply, now, poll } = plans(t);
  login('Made-Up-Team ');
  reply('a', 80, 40, 1000);
  assert.deepEqual(now(), [ONE, planOf('made-up-team'), 80]);
  assert.deepEqual([poll().limits.claude.acct, poll().limits.claude.plan], [ONE, planOf('made-up-team')]);
  // The other plan of the same email: a redraw still brings the Team seat's last reply.
  login('made-up-own');
  reply('a', 80, 40, 1000);
  assert.deepEqual(now(), [ONE, planOf('made-up-team'), 80]);
  reply('a', 10, 5, 2000);
  assert.deepEqual(now(), [ONE, planOf('made-up-own'), 10]);
  assert.deepEqual(Object.entries(read().accounts).map(([a, c]) => [a, c.acct, c.sevenDay]), [[planOf('made-up-team'), ONE, 80]]);
  const doc = poll(), { claude } = doc.limits;
  assert.deepEqual([claude.plan, claude.week.trail.map(x => x[1])], [planOf('made-up-own'), [10]]);
  assert.deepEqual(doc.quotas.map(q => [q.source, q.account, q.acct, q.plan, q.week.pct]), [['code', planOf('made-up-team').slice(0, 12), ONE, planOf('made-up-team'), 80]]);
  assert.deepEqual(pollReadings({ at: claude.at, ...claude.week, acct: claude.acct, plan: claude.plan }, null, Date.now(), null, null, doc.quotas, {}, []).map(r => r.id), ['claude', quotaId(doc.quotas[0])]);
  // Back on the Team seat: its limits and its history go on.
  login('made-up-team');
  reply('a', 82, 41, 3000);
  assert.deepEqual(now(), [ONE, planOf('made-up-team'), 82]);
  assert.deepEqual(poll().limits.claude.week.trail.map(x => x[1]), [80, 82]);
  for (const file of [cache, path.join(state, 'limits.json')]) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /made-?.?up|example\.invalid/i);
  }
});

test('Claude plans: a cache and history from before plans go to the plan of the next reply, not of a redraw', t => {
  const { cache, login, reply, now, poll, saved, read } = plans(t);
  login('made-up-team');
  reply('a', 60, 30, 1000);
  // As the version before wrote both: the account alone.
  const { plan: _, ...before } = read();
  fs.writeFileSync(cache, JSON.stringify(before));
  assert.equal(poll().limits.claude.plan, undefined);
  assert.equal(saved().claudeAcct, ONE);
  const text = fs.readFileSync(cache, 'utf8');
  reply('a', 60, 30, 1000); // a redraw
  assert.equal(fs.readFileSync(cache, 'utf8'), text);
  reply('a', 62, 31, 2000);
  assert.deepEqual(now(), [ONE, planOf('made-up-team'), 62]);
  assert.deepEqual(poll().limits.claude.week.trail.map(x => x[1]), [60, 62]);
  assert.deepEqual([saved().claudeAcct, saved().claudeOthers], [planOf('made-up-team'), undefined]);
});

test('Claude plans: another account\'s entry and history from before plans come back to its plan', t => {
  const { home, cache, login, reply, now, poll, saved, read } = plans(t);
  const other = () => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'made-up-b' } }));
  login('made-up-team');
  reply('a', 60, 30, 1000);
  other();
  reply('a', 20, 10, 2000);
  poll();
  // As the version before wrote them: under the account.
  const c = read(), { acct: _, ...entry } = c.accounts[planOf('made-up-team')];
  delete c.plan;
  c.accounts = { [ONE]: entry };
  fs.writeFileSync(cache, JSON.stringify(c));
  const l = saved();
  l.claudeOthers = { [ONE]: l.claudeOthers[planOf('made-up-team')] };
  fs.writeFileSync(path.join(home, 'state', 'limits.json'), JSON.stringify(l));
  assert.equal(poll().quotas[0].plan, undefined);
  login('made-up-team');
  reply('a', 63, 31, 3000);
  assert.deepEqual(now(), [ONE, planOf('made-up-team'), 63]);
  assert.deepEqual(Object.keys(read().accounts), [hash('made-up-b')]);
  assert.deepEqual(poll().limits.claude.week.trail.map(x => x[1]), [60, 63]);
  assert.deepEqual(Object.keys(saved().claudeOthers), [hash('made-up-b')]);
});

test('Claude plans: the history of a login that names no organization stays its own once its limits ended', t => {
  // Last on the account itself, then with another account in between.
  for (const between of [false, true]) {
    const { home, cache, login, reply, poll, saved, read } = plans(t);
    login();
    reply('a', 60, 30, 1000);
    poll();
    if (between) {
      fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'made-up-b' } }));
      reply('a', 20, 10, 1500);
      poll();
    }
    login('made-up-team');
    reply('a', 10, 5, 2000);
    const { accounts: _, ...ended } = read(); // the helper drops windows that ended
    fs.writeFileSync(cache, JSON.stringify(ended));
    assert.deepEqual(poll().limits.claude.week.trail.map(x => x[1]), [10]);
    assert.equal(saved().claudeAcct, planOf('made-up-team'));
    assert.deepEqual(saved().claudeOthers[ONE].weeks[week * 1000].map(x => x[1]), [60]);
  }
});

test('Claude plans: a login that names no organization is not taken for a plan\'s', t => {
  const { login, reply, now, read } = plans(t);
  login();
  reply('a', 60, 30, 1000);
  assert.deepEqual(now(), [ONE, null, 60]);
  login('made-up-team');
  reply('a', 10, 5, 2000);
  assert.deepEqual(now(), [ONE, planOf('made-up-team'), 10]);
  assert.deepEqual([read().accounts[ONE].sevenDay, read().accounts[ONE].plan], [60, null]);
  login();
  reply('a', 61, 31, 3000);
  assert.deepEqual(now(), [ONE, null, 61]);
});

test('Claude history: a reading of another account read before a newer one was kept moves nothing', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const login = (id) => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
  const at = (s) => fs.utimesSync(cache, now / 1000 + s, now / 1000 + s);
  login('made-up-a');
  run([statusline], said('a', 60, undefined, 1000));
  const a = fs.readFileSync(cache, 'utf8');
  login('made-up-b');
  run([statusline], said('a', 10, undefined, 2000));
  const b = fs.readFileSync(cache, 'utf8');
  at(100);
  assert.deepEqual(poll().week.trail.map(x => x[1]), [10]);
  // A full collection read A's file before that poll, and saves after it: B's history stays.
  fs.writeFileSync(cache, a);
  at(50);
  assert.equal(poll().acct, digest('made-up-a'));
  const kept = JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8'));
  assert.deepEqual([kept.claudeAcct, Object.keys(kept.claudeOthers)], [digest('made-up-b'), [digest('made-up-a')]]);
  fs.writeFileSync(cache, b);
  run([statusline], said('a', 12, undefined, 3000));
  at(200);
  const r = poll();
  assert.deepEqual([r.acct, r.week.trail.map(x => x[1])], [digest('made-up-b'), [10, 12]]);
  // A newer reading of A is a switch: A's own history, where the late reading went too.
  fs.writeFileSync(cache, a);
  at(300);
  const back = poll();
  assert.deepEqual([back.acct, back.week.trail.map(x => x[1])], [digest('made-up-a'), [60]]);
});

test('Claude history: a late, lower reading is no reset, of the account at the top or of another', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const A = digest('made-up-a'), B = digest('made-up-b');
  const login = (id) => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
  const state = path.join(home, 'state');
  const poll = (text, s) => {
    fs.writeFileSync(cache, text);
    fs.utimesSync(cache, now / 1000 + s, now / 1000 + s);
    const { week: w, acct } = JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
    return [acct, w.pct, w.trail.map(x => x[1]), w.restarts];
  };
  const reply = (...a) => { run([statusline], said('a', ...a)); return fs.readFileSync(cache, 'utf8'); };
  login('made-up-a');
  const a1 = reply(40, undefined, 1000), a2 = reply(60, undefined, 2000);
  assert.deepEqual(poll(a2, 100), [A, 60, [60], []]);
  assert.deepEqual(poll(a1, 50), [A, 60, [60], []]); // a full collection that read it before that poll
  fs.writeFileSync(cache, a2);
  login('made-up-b');
  const b = JSON.stringify({ ...JSON.parse(reply(10, undefined, 3000)), accounts: undefined });
  assert.deepEqual(poll(b, 200), [B, 10, [10], []]);
  assert.deepEqual(poll(a1, 60), [A, 60, [60], []]);
  const kept = JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8'));
  assert.equal(kept.claudeAcct, B);
  assert.deepEqual([kept.claudeOthers[A].weeks[week * 1000].map(x => x[1]), kept.claudeOthers[A].checks[week * 1000].restarts], [[60], []]);
  assert.deepEqual(poll(a2, 300), [A, 60, [60], []]); // a newer look is taken again
});

test('Claude accounts: a resumed session, its API time starting again, still counts', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const A = digest('made-up-a'), B = digest('made-up-b');
  const login = (id) => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
  const read = () => { const c = JSON.parse(fs.readFileSync(cache, 'utf8')); return [c.acct, c.sevenDay, Object.values(c.accounts ?? {}).map(o => o.sevenDay)]; };
  // One session replied on A, then on B.
  login('made-up-a');
  run([statusline], said('a', 60, 40, 5000));
  login('made-up-b');
  run([statusline], said('a', 10, 5, 6000));
  // Claude Code is closed and the session resumed: A's entry, from before, holds nothing back.
  run([statusline], said('a', 10, 5, 100));
  run([statusline], said('a', 12, 6, 200));
  assert.deepEqual(read(), [B, 12, [60]]);
  // Resumed on A, while B replied last: a reply records the new count, the next one counts.
  login('made-up-a');
  run([statusline], said('a', 61, 41, 300));
  assert.deepEqual(read(), [A, 61, [12]]);
  login('made-up-b');
  run([statusline], said('b', 13, 6, 10));
  run([statusline], said('b', 14, 6, 20));
  assert.deepEqual(read(), [B, 14, [61]]);
  login('made-up-a');
  run([statusline], said('a', 62, 41, 5));
  assert.deepEqual(read(), [B, 14, [61]]);
  run([statusline], said('a', 63, 41, 15));
  assert.deepEqual(read(), [A, 63, [14]]);
  // Signed in to the other account and started again at once: not told apart from an old redraw.
  login('made-up-b');
  run([statusline], said('a', 63, 41, 4));
  assert.deepEqual(read(), [A, 63, [14]]);
});

test('Claude accounts: each keeps its windows and history through switches, and the others are sources of their own', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const A = digest('made-up-a'), B = digest('made-up-b');
  const login = (id) => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
  const state = path.join(home, 'state');
  const collect = (...flags) => JSON.parse(run([path.join(here, 'collect.mjs'), '--home', home, '--no-devcontainers', '--no-rg', '--no-codex', '--no-copilot', ...flags]));
  const poll = () => collect('--limits', '--state', state);
  const at = (s) => fs.utimesSync(cache, now / 1000 + s, now / 1000 + s);
  const trail = (r) => r.week.trail.map(x => x[1]);
  // As #143 left it: one account's cache and history, with an earlier week.
  login('made-up-a');
  run([statusline], said('a', 60, 40, 1000));
  at(-5000);
  poll();
  const file = path.join(state, 'limits.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal('claudeOthers' in saved, false);
  const lastWeek = week * 1000 - 7 * 86_400_000;
  saved.claudeWeeks[lastWeek] = [[lastWeek - 1000, 88]];
  fs.writeFileSync(file, JSON.stringify(saved));
  // B replies in the same session, its week resetting at the same time.
  login('made-up-b');
  run([statusline], said('a', 10, 2, 2000));
  at(-1000);
  let doc = poll();
  const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.deepEqual([c.acct, c.sevenDay, Object.keys(c.accounts), c.accounts[A].sevenDay, c.accounts[A].at], [B, 10, [A], 60, now - 5_000_000]);
  assert.deepEqual([doc.limits.claude.acct, doc.limits.claude.week.pct, trail(doc.limits.claude), doc.limits.claude.weeks], [B, 10, [10], []]);
  assert.equal('others' in doc.limits.claude, false);
  // A is a source of its own, at the time of its last reading, with its history.
  const [q] = doc.quotas;
  assert.deepEqual([doc.quotas.length, quotaId(q), q.acct, q.at, q.week.pct, trail(q), q.fiveHour.pct], [1, `q:claude:code:${A.slice(0, 12)}`, A, now - 5_000_000, 60, [60], 40]);
  assert.deepEqual(q.weeks.map(w => w.peak), [88]);
  assert.doesNotMatch(JSON.stringify(doc) + fs.readFileSync(cache, 'utf8') + fs.readFileSync(file, 'utf8'), /made-up/);
  assert.deepEqual(collect('--state', state).quotas, doc.quotas); // a full collection prints the same
  assert.equal(collect('--limits', '--state', state, '--no-quotas').quotas, undefined);
  // Another app's reading of A joins that row, and B's the built-in one.
  const omp = (acct, pct) => ({ provider: 'claude', source: 'omp', account: acct.slice(0, 12), acct, at: now, week: { pct, resets: week * 1000 } });
  const native = { ...doc.limits.claude.week, at: doc.limits.claude.at, acct: B, fiveHour: null };
  assert.deepEqual(pollReadings(native, null, now, null, null, [q, omp(A, 61), omp(B, 11)], {}, []).map(r => [r.id, r.week.pct]),
    [['claude', 11], [quotaId(q), 61]]);
  // Back on A: its windows and history as it left them, a lower reading held against its own peak.
  login('made-up-a');
  run([statusline], said('a', 58, 41, 3000));
  at(0);
  doc = poll();
  assert.deepEqual([doc.limits.claude.acct, doc.limits.claude.week.pct, trail(doc.limits.claude), doc.limits.claude.fiveHour.pct, doc.limits.claude.weeks.map(w => w.peak)], [A, 60, [60], 41, [88]]);
  assert.deepEqual(doc.quotas.map(x => [x.acct, x.week.pct, trail(x)]), [[B, 10, [10]]]);
  // Signed out: a reading of no account joins neither history.
  fs.rmSync(path.join(home, '.claude.json'));
  run([statusline], said('a', 70, 50, 4000));
  at(1);
  doc = poll();
  assert.deepEqual([doc.limits.claude.acct, doc.limits.claude.week.pct], [undefined, 70]);
  assert.deepEqual(doc.quotas.map(x => [x.acct, x.week.pct]).sort(), [[A, 60], [B, 10]].sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).claudeWeeks[week * 1000].map(x => x[1]), [60]);
});

test('Claude accounts: the other account leaves the list at its last reset and keeps its history', t => {
  const { home, cache, run } = fixture(t);
  const state = path.join(home, 'state');
  const other = 'a'.repeat(64), current = 'b'.repeat(64);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({
    acct: current, sevenDay: 15, sevenDayResets: now + 3000,
    accounts: { [other]: { at: now - 1000, fiveHour: 20, fiveHourResets: now + 1000, sevenDay: 40, sevenDayResets: now + 2000 } },
  }));
  const read = (offset, ...flags) => JSON.parse(run([path.join(here, 'collect.mjs'), '--home', home, '--state', state,
    '--no-devcontainers', '--no-rg', '--no-codex', '--no-copilot', '--now', String(now + offset), ...flags]));
  assert.equal(read(0, '--limits').quotas[0].fiveHour.pct, 20);
  const [remaining] = read(1000).quotas;
  assert.equal(remaining.fiveHour, undefined);
  assert.equal(remaining.week.pct, 40);
  for (const doc of [read(2000, '--limits'), read(2000)]) {
    assert.equal(doc.quotas, undefined);
    assert.equal(doc.limits.claude.acct, current);
  }
  const saved = JSON.parse(fs.readFileSync(path.join(state, 'limits.json'), 'utf8'));
  assert.equal(saved.claudeOthers[other].weeks[now + 2000][0][1], 40);
});

test('Claude accounts: two profiles at once keep their own readings, whichever replied last, redraws included', t => {
  const { home, cache, run } = fixture(t);
  const digest = (id) => createHash('sha256').update('agent-usage-account:claude:' + id).digest('hex');
  const A = digest('made-up-a'), B = digest('made-up-b');
  const profile = (name, id) => {
    const dir = path.join(home, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id } }));
    return { env: { CLAUDE_CONFIG_DIR: dir } };
  };
  const p = profile('p', 'made-up-a'), q = profile('q', 'made-up-b');
  const read = () => { const c = JSON.parse(fs.readFileSync(cache, 'utf8')); return { [c.acct]: [c.sevenDay, c.fiveHour], ...Object.fromEntries(Object.entries(c.accounts ?? {}).map(([a, o]) => [a, [o.sevenDay, o.fiveHour]])) }; };
  const top = () => JSON.parse(fs.readFileSync(cache, 'utf8')).acct;
  run([statusline], said('a', 60, 40, 1000), p);
  run([statusline], said('b', 10, 5, 100), q); // unseen: at its next reply
  run([statusline], said('b', 11, 6, 200), q);
  assert.deepEqual(read(), { [A]: [60, 40], [B]: [11, 6] });
  for (let i = 1; i <= 3; i++) {
    run([statusline], said('a', 60 + i, 40, 1000 + i), p);
    assert.equal(top(), A);
    // A redraw of the other profile's session moves nothing, not even the file's time.
    const before = fs.readFileSync(cache, 'utf8');
    run([statusline], said('b', 10 + i, 6, 200 + i - 1), q);
    assert.equal(fs.readFileSync(cache, 'utf8'), before);
    run([statusline], said('b', 11 + i, 6, 200 + i), q);
    assert.equal(top(), B);
    assert.deepEqual(read(), { [A]: [60 + i, 40], [B]: [11 + i, 6] });
  }
  // A reset of B's limit is B's alone.
  run([statusline], said('b', 2, 1, 300), q);
  assert.deepEqual(read(), { [A]: [63, 40], [B]: [2, 1] });
  // A session of A's profile signs in to B: its redraws still bring A's last reply.
  profile('p', 'made-up-b');
  run([statusline], said('a', 63, 40, 1003), p);
  assert.deepEqual(read(), { [A]: [63, 40], [B]: [2, 1] });
  run([statusline], said('a', 3, 1, 1100), p);
  assert.deepEqual(read(), { [A]: [63, 40], [B]: [3, 1] });
  // An account whose windows all ended is dropped at the next reading, and at most eight stay.
  const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  const old = c.accounts[A];
  c.accounts = { [digest('ended')]: { ...old, sevenDayResets: now - 1, week: { ...old.week, resets: now - 1 }, fiveHour: undefined, fiveHourWindow: undefined } };
  for (let i = 0; i < 9; i++) c.accounts[digest('n' + i)] = { ...old, at: now + i };
  fs.writeFileSync(cache, JSON.stringify(c));
  run([statusline], said('a', 4, 1, 1200), p);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(cache, 'utf8')).accounts), [8, 7, 6, 5, 4, 3, 2].map(i => digest('n' + i)));
});

// The statusline's input of one session's last reply: { session, week, fiveHour } as percentages,
// and the session's API time so far (cost.total_api_duration_ms), when given.
const said = (session, weekPct, fivePct, api) => JSON.stringify({ session_id: session, ...(api === undefined ? {} : { cost: { total_api_duration_ms: api } }), rate_limits: {
  ...(fivePct === undefined ? {} : { five_hour: { used_percentage: fivePct, resets_at: five } }),
  ...(weekPct === undefined ? {} : { seven_day: { used_percentage: weekPct, resets_at: week } }),
} });

test('Claude helper: an idle session\'s older reading puts nothing back, in either window', t => {
  const { home, cache, run } = fixture(t);
  run([statusline], said('a', 57, 20));
  run([statusline], said('b', 59, 24)); // b replied last
  const read = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.deepEqual([read().sevenDay, read().fiveHour], [59, 24]);
  // a redraws with its own last reply's reading: nothing moved, the file isn't written.
  const before = fs.readFileSync(cache, 'utf8');
  run([statusline], said('a', 57, 20));
  assert.equal(fs.readFileSync(cache, 'utf8'), before);
  // A session the helper hasn't seen, with an older reading, only joins `seen`.
  run([statusline], said('c', 40, 9));
  assert.deepEqual([read().sevenDay, read().fiveHour], [59, 24]);
  // A reading a few points under the peak from a session that moved is noise, not a reset.
  run([statusline], said('a', 58, 22));
  assert.deepEqual([read().sevenDay, read().fiveHour], [59, 24]);
  const doc = JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--no-state', '--home', home]));
  assert.deepEqual([doc.limits.claude.week.pct, doc.limits.claude.fiveHour.pct], [59, 24]);
});

test('Claude helper: a reset inside the window is believed at once, and idle sessions don\'t undo it', t => {
  const { home, cache, run } = fixture(t);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
  run([statusline], said('a', 96, 80));
  run([statusline], said('b', 90, 70));
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [96, 80]);
  // The limit is reset with the window's reset time unchanged: a's next reply reads 69.
  run([statusline], said('a', 69, 10));
  const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.deepEqual([c.sevenDay, c.week.peak, c.fiveHour], [69, 69, 10]);
  assert.equal(c.week.samples.length, 1); // they start again at the reset
  const r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour.pct], [69, 1, 10]);
  // b, idle since before the reset, redraws with 90: still 69.
  run([statusline], said('b', 90, 70));
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [69, 10]);
  // b replies after the reset: its reading moved, and a rise from there counts.
  run([statusline], said('b', 71, 12));
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [71, 12]);
});

test('Claude helper: a new session\'s reset is believed at its next reply, the same reading included', t => {
  const { home, cache, run } = fixture(t);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
  const read = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
  run([statusline], said('a', 96, 80, 5000)); // a, then closed
  // After a reset inside the window, b is opened: its first reading may as well be an idle one's.
  run([statusline], said('b', 69, 10, 1000));
  assert.deepEqual([read().sevenDay, read().fiveHour], [96, 80]);
  // b redrawing, with no API call since: nothing new, the file isn't written.
  const before = fs.readFileSync(cache, 'utf8');
  run([statusline], said('b', 69, 10, 1000));
  assert.equal(fs.readFileSync(cache, 'utf8'), before);
  // b's next reply reads the same percentages, but its API time grew: a fresh reading, the reset.
  run([statusline], said('b', 69, 10, 1800));
  assert.deepEqual([read().sevenDay, read().fiveHour], [69, 10]);
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [69, 10]);
  // a's session, idle at 96 with its API time unchanged, puts nothing back.
  run([statusline], said('a', 96, 80, 5000));
  assert.deepEqual([read().sevenDay, read().fiveHour], [69, 10]);
});

test('Claude helper: a redraw that only brings a session\'s API time leaves the peak', t => {
  const { cache, run } = fixture(t);
  const read = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
  run([statusline], said('x', 96, 80)); // x's entry without an API time
  run([statusline], said('y', 96, 80, 500));
  run([statusline], said('a', 96, 80, 10));
  run([statusline], said('a', 69, 10, 20)); // the reset
  assert.deepEqual([read().sevenDay, read().fiveHour], [69, 10]);
  // x redraws with its API time for the first time: recorded, nothing put back.
  run([statusline], said('x', 96, 80, 5));
  assert.deepEqual([read().sevenDay, read().fiveHour], [69, 10]);
  assert.equal(read().week.seen[Object.keys(read().week.seen).find((k) => read().week.seen[k][2] === 5)][0], 96);
  // y restarted with a smaller API time: recorded, nothing put back.
  run([statusline], said('y', 96, 80, 100));
  assert.deepEqual([read().sevenDay, read().fiveHour], [69, 10]);
  // From there a reply of x's (its API time grew) counts as usual.
  run([statusline], said('x', 70, 12, 9));
  assert.deepEqual([read().sevenDay, read().fiveHour], [70, 12]);
});

test('Claude helper: upgrading from the cache an older helper wrote keeps its readings, and no reset', t => {
  const { home, cache, run } = fixture(t);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
  // The helper before the upgrade wrote the four fields alone.
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ fiveHour: 24, fiveHourResets: five * 1000, sevenDay: 50, sevenDayResets: week * 1000 }));
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [50, 24]);
  // After the upgrade, an idle session redraws an older weekly reading, without a five-hour one.
  run([statusline], said('idle', 40));
  let r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour?.pct], [50, 0, 24]);
  // The active session replies with the same readings as before: still no reset.
  run([statusline], said('active', 50, 24));
  r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour.pct], [50, 0, 24]);
  // The active session's next reply after a real reset still shows it at once.
  run([statusline], said('active', 30, 5));
  r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour.pct], [30, 1, 5]);
});

test('Claude helper: an older cache\'s weekly history counts its samples too, as the readers do', t => {
  const { home, cache, run } = fixture(t);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
  // A script's cache with a `week` history but no `seen`: read as 63, the highest of the three.
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ sevenDay: 50, sevenDayResets: week * 1000, week: { resets: week * 1000, peak: 52, samples: [[now - 60_000, 63]] } }));
  assert.equal(poll().week.pct, 63);
  // A reply with a five-hour reading alone keeps the week at 63.
  run([statusline], said('a', undefined, 12));
  const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.deepEqual([c.sevenDay, c.week.peak, c.fiveHour], [63, 63, 12]);
  const r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour.pct], [63, 0, 12]);
});

test('Claude helper: a lower reading with API time gone back is no reset, but one without API time is', t => {
  const { home, cache, run } = fixture(t);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-helpers-state-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--state', state, '--home', home])).limits.claude;
  // One session, the reset times unchanged.
  run([statusline], said('a', 40, 20, 1000));
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [40, 20]);
  run([statusline], said('a', 50, 30, 5000));
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [50, 30]);
  // The older reading again, its API time back at 1000: not fresh, so no reset.
  run([statusline], said('a', 40, 20, 1000));
  let r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour.pct], [50, 0, 30]);
  // A reply after it (API time grew) reading as low is the reset.
  run([statusline], said('a', 40, 20, 6000));
  r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour.pct], [40, 1, 20]);

  // Without API time, the reading moving is what counts: 50, then 40, is a reset.
  fs.rmSync(cache);
  fs.rmSync(state, { recursive: true, force: true });
  fs.mkdirSync(state);
  run([statusline], said('b', 50, 30));
  assert.deepEqual([poll().week.pct, poll().fiveHour.pct], [50, 30]);
  run([statusline], said('b', 40, 20));
  r = poll();
  assert.deepEqual([r.week.pct, r.week.restarts.length, r.fiveHour.pct], [40, 1, 20]);
});

test('Claude helper keeps a window the reading leaves out, until it resets', t => {
  const { cache, run } = fixture(t);
  run([statusline], said('a', 30, 15));
  run([statusline], said('a', 31)); // no five_hour in this reply
  const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.deepEqual([c.sevenDay, c.fiveHour, c.fiveHourResets], [31, 15, five * 1000]);
  // A five-hour window already past is dropped.
  fs.writeFileSync(cache, JSON.stringify({ ...c, fiveHourResets: now - 1000, fiveHourWindow: { ...c.fiveHourWindow, resets: now - 1000 } }));
  run([statusline], said('a', 32));
  const d = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.deepEqual([d.sevenDay, 'fiveHour' in d, 'fiveHourWindow' in d], [32, false, false]);
});

test('a custom statusline keeps its display and stdin while the helper supplies the quota cache', t => {
  const { home, cache, run } = fixture(t);
  const old = path.join(home, 'my current display.mjs');
  fs.writeFileSync(old, `import fs from 'node:fs';
    const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
    process.stdout.write("display " + payload.session_id);`);
  const args = [statusline, '--', process.execPath, old];
  assert.equal(run(args, input), 'display not-for-the-cache');
  const first = fs.readFileSync(cache, 'utf8');
  assert.equal(JSON.parse(first).sevenDayResets, week * 1000);
  assert.equal(run(args, '{"session_id":"later"}'), 'display later');
  assert.equal(fs.readFileSync(cache, 'utf8'), first);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'settings.json')), false);
});

test('Claude helper forwards the original input, arguments, status and display even if caching fails', t => {
  const { home, run } = fixture(t);
  fs.writeFileSync(path.join(home, '.claude'), 'block writes');
  const old = path.join(home, 'previous statusline.mjs');
  fs.writeFileSync(old, `import fs from 'node:fs';
    process.stdout.write(process.argv[2] + fs.readFileSync(0));
    process.exitCode = 7;`);
  const arg = 'two words & literal ';
  assert.equal(run([statusline, '--', process.execPath, old, arg], input, { status: 7 }), arg + input);
});

const anthropic = {
  'anthropic-ratelimit-unified-5h-utilization': '0.345',
  'anthropic-ratelimit-unified-5h-reset': String(five),
  'anthropic-ratelimit-unified-7d-utilization': '0',
  'anthropic-ratelimit-unified-7d-reset': String(week),
  'unrelated': 'not-for-the-cache',
};
const codex = {
  'x-codex-primary-used-percent': '67.1', 'x-codex-primary-window-minutes': '10080', 'x-codex-primary-reset-at': String(week),
  'x-codex-secondary-used-percent': '100', 'x-codex-secondary-window-minutes': '300', 'x-codex-secondary-reset-at': String(five),
};
const stream = { type: 'codex.rate_limits', rate_limits: { primary: { window_minutes: 300, used_percent: 5, reset_at: five } } };

test('Pi translates Claude fractions and Codex percentages, preserving a separate profile and WebSocket events', t => {
  const { dir, pi, home, run } = fixture(t);
  pi([{ provider: 'anthropic', headers: anthropic }, { provider: 'openai-codex', headers: codex }]);
  pi([{ provider: 'openai-codex', data: stream }], 'other-1');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['pi-claude.json', 'pi-codex-other-1.json', 'pi-codex.json']);
  const read = name => JSON.parse(fs.readFileSync(path.join(dir, name)));
  const base = { v: 1, source: 'pi', at: now };
  assert.deepEqual(read('pi-claude.json'), { ...base, provider: 'claude',
    fiveHour: { pct: 34.5, resets: five * 1000 }, week: { pct: 0, resets: week * 1000 } });
  assert.deepEqual(read('pi-codex.json'), { ...base, provider: 'codex',
    fiveHour: { pct: 100, resets: five * 1000 }, week: { pct: 67.1, resets: week * 1000 } });
  assert.deepEqual(read('pi-codex-other-1.json'), { ...base, provider: 'codex', account: 'other-1',
    fiveHour: { pct: 5, resets: five * 1000 } });
  const doc = JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--no-state', '--home', home]));
  assert.equal(doc.quotas.length, 3);
  assert.equal(doc.quotas.find(q => q.provider === 'claude').week.pct, 0);
  assert.equal(doc.quotas.find(q => q.account === 'other-1').fiveHour.pct, 5);
});

test('Pi openai accepts both Codex hooks and does not overwrite a reading on an ordinary reply', t => {
  const { dir, pi } = fixture(t);
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'pi-codex.json')));
  pi([{ provider: 'openai', headers: codex }]);
  assert.equal(read().week.pct, 67.1);
  pi([{ provider: 'openai', data: stream }]);
  const prior = read();
  assert.equal(prior.fiveHour.pct, 5);
  pi([{ provider: 'openai', headers: { 'x-codex-turn-state': 'ignored' } },
    { provider: 'openai', headers: codex, status: 401 }]);
  assert.deepEqual(read(), prior);
});

test('Pi keeps direct and bridge Claude logins separate within the same profile', t => {
  const { dir, pi, home, run } = fixture(t);
  const direct = { provider: 'anthropic', headers: { ...anthropic, 'anthropic-ratelimit-unified-7d-utilization': '0.70' } };
  const bridge = { provider: 'claude-bridge', headers: { ...anthropic, 'anthropic-ratelimit-unified-7d-utilization': '0.10' } };
  pi([direct, bridge]);
  pi([bridge, direct], 'work');
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'pi-bridge-claude-work.json', 'pi-bridge-claude.json', 'pi-claude-work.json', 'pi-claude.json',
  ]);
  const poll = () => JSON.parse(run([path.join(here, 'collect.mjs'), '--limits', '--home', home])).quotas;
  assert.deepEqual(Object.fromEntries(poll().map(q => [quotaId(q), q.week.pct])), {
    'q:claude:pi:': 70, 'q:claude:pi-bridge:': 10, 'q:claude:pi:work': 70, 'q:claude:pi-bridge:work': 10,
  });
  const { quotaHistory } = JSON.parse(fs.readFileSync(path.join(dir, '..', 'limits.json')));
  assert.deepEqual(quotaHistory['pi:claude:work'].weeks[week * 1000], [[now, 70]]);
  assert.deepEqual(quotaHistory['pi-bridge:claude:work'].weeks[week * 1000], [[now, 10]]);
});

test('Pi ignores model limits, API-only and failed responses, malformed windows, and invalid profile labels', t => {
  const { dir, pi } = fixture(t);
  pi([
    { provider: 'openai-codex', data: { ...stream, metered_limit_name: 'codex_bengalfox' } },
    { provider: 'openai-codex', headers: { ...codex, 'x-codex-limit-name': 'Spark' } },
    { provider: 'openai', headers: { 'x-codex-turn-state': 'ignored' } },
    { provider: 'openai', data: { ...stream, limit_name: 'spark' } },
    { provider: 'anthropic', status: 429, headers: anthropic },
    { provider: 'anthropic', headers: { 'anthropic-ratelimit-requests-limit': '20' } },
    { provider: 'anthropic', headers: { ...anthropic, 'anthropic-ratelimit-unified-5h-utilization': '',
      'anthropic-ratelimit-unified-7d-reset': '1' } },
  ]);
  pi([{ provider: 'anthropic', headers: anthropic }], '../invalid');
  assert.equal(fs.existsSync(dir), false);
});
