import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const now = Date.now();
const resets = now + 24 * 3600_000;
const weekly = { utilization: 28, utilization_precise: 27.6, resets_at: new Date(resets).toISOString() };
const fable = { ...weekly, display_name: 'Fable', utilization: 0, utilization_precise: 0 };
const other = { ...fable, display_name: 'Other', utilization: 90 };
const both = { five_hour: null, seven_day: weekly, seven_day_opus: null, model_scoped: [other, fable] };
const flag = '--claude-quota-network';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-quota-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = path.join(home, 'fake claude.mjs'), log = path.join(home, 'calls'), exited = path.join(home, 'exited');
  fs.writeFileSync(cli, `
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    const { log, exited, limits, linger } = JSON.parse(process.env.FAKE_DATA);
    appendFileSync(log, 'call');
    assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
    assert.deepEqual(process.argv.slice(2), ['-p', '--safe-mode', '--no-session-persistence',
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
    const { type, request_id, request } = JSON.parse(readFileSync(0, 'utf8'));
    assert.equal(type, 'control_request');
    assert.deepEqual(request, { subtype: 'get_usage', skip_behaviors: true });
    const reply = (id, data) => console.log(JSON.stringify({ type: 'control_response',
      response: { request_id: id, subtype: 'success', response: { rate_limits: data, account: 'private-account' } } }));
    console.log(JSON.stringify({ type: 'system' }));
    reply('unrelated', { ...limits, seven_day: { ...limits?.seven_day, utilization: 99 } });
    reply(request_id, limits);
    if (linger) setTimeout(() => writeFileSync(exited, String(Date.now())), linger);
  `);
  return (args, limits = both, { at = now, linger = 0 } = {}) => {
    fs.writeFileSync(log, '');
    const stdout = execFileSync(process.execPath, [collector, '--home', home, ...(at ? ['--now', String(at)] : []),
      '--no-devcontainers', '--no-rg', '--no-state', ...args], { encoding: 'utf8',
      env: { ...process.env, HERDR_USAGE_CLAUDE: JSON.stringify([process.execPath, cli]),
        ANTHROPIC_API_KEY: 'fixture', FAKE_DATA: JSON.stringify({ log, exited, limits, linger }) } });
    assert.doesNotMatch(stdout, /private-account/);
    return { calls: fs.readFileSync(log, 'utf8'), reading: JSON.parse(stdout).limits.claudeOnline,
      exited: linger ? Number(fs.readFileSync(exited, 'utf8')) : null };
  };
}

test('Claude only receives a usage request when enabled and keeps Fable separate from the account week', t => {
  const read = fixture(t);
  for (const flags of [[], ['--limits'], [flag, '--no-claude'], [flag, '--limits', '--no-claude'], [flag, '--agy-limits']]) {
    assert.equal(read(flags).calls, '');
  }
  for (const flags of [[flag, '--limits'], [flag, '--no-quotas']]) {
    const { calls, reading } = read(flags);
    assert.equal(calls, 'call');
    assert.deepEqual(reading, { at: now, week: { pct: 28, resets }, fable: { pct: 0, resets } });
  }
});

test('a Claude limit that is unreadable or unknown is null, and one that is not reported is absent', t => {
  const read = fixture(t);
  const reading = limits => read([flag, '--limits'], limits).reading;
  const week = { pct: 28, resets };
  for (const bad of [{ utilization: null }, { utilization: 101 }, { resets_at: null }, { resets_at: new Date(now).toISOString() }]) {
    assert.deepEqual(reading({ seven_day: weekly, model_scoped: [other, { ...fable, ...bad }] }), { at: now, week, fable: null });
    assert.deepEqual(reading({ seven_day: { ...weekly, ...bad }, model_scoped: [] }), { at: now, week: null });
  }
  // The SDK leaves model_scoped out when it knows nothing about the models' limits.
  assert.deepEqual(reading({ seven_day: weekly }), { at: now, week, fable: null });
  for (const model_scoped of [[], [other]]) {
    assert.deepEqual(reading({ seven_day: weekly, model_scoped }), { at: now, week });
  }
  assert.deepEqual(reading({ seven_day: null, model_scoped: [fable] }), { at: now, fable: { pct: 0, resets } });
  assert.deepEqual(reading({ seven_day: null, model_scoped: [] }), { at: now });
});

test('a Claude reply without any limit it can read is a failed check', t => {
  const read = fixture(t);
  const bad = { utilization: null };
  for (const limits of [null, {}, { seven_day: null }, { seven_day: { ...weekly, ...bad }, model_scoped: [{ ...fable, ...bad }] }]) {
    const { calls, reading } = read([flag, '--limits'], limits);
    assert.equal(calls, 'call');
    assert.equal(reading, undefined);
  }
});

test('a Claude reading is dated when its reply arrives, not when Claude Code exits', t => {
  const { reading, exited } = fixture(t)([flag, '--limits'], both, { at: null, linger: 1000 });
  assert.ok(reading.at < exited, `${reading.at} is not before ${exited}`);
});
