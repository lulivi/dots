// Everything runs in a scratch home with a fake Copilot CLI. No logged-in account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const now = Date.parse('2026-11-24T12:00:00Z');
const old = now - 86400000;
const reset = '2026-12-01T00:00:00Z';
const online = '--copilot-quota-network';
const poll = ['--limits', online];
const premium = { remainingPercentage: 72.3, entitlementRequests: 1000, resetDate: reset, isUnlimitedEntitlement: false };
const cli = `
import fs from 'node:fs';
import assert from 'node:assert/strict';
const { mode, response, marker } = JSON.parse(fs.readFileSync(process.argv[2]));
assert.deepEqual(process.argv.slice(3), ['--headless', '--stdio', '--no-auto-update']);
fs.appendFileSync(marker, 'called');
let input = '';
function frame(object) {
  const text = JSON.stringify(object);
  return 'Content-Length: ' + Buffer.byteLength(text) + '\\r\\n\\r\\n' + text;
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  const [header, body] = input.split('\\r\\n\\r\\n');
  if (!body || Buffer.byteLength(body) < Number(header.split(':')[1])) return;
  assert.equal(header, 'Content-Length: ' + Buffer.byteLength(body));
  assert.deepEqual(JSON.parse(body), { jsonrpc: '2.0', id: 1, method: 'account.getQuota', params: {} });
  if (mode === 'hang') {
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'oversize') return process.stdout.write('Content-Length: 9999999\\r\\n\\r\\n');
  if (mode === 'bad') return process.stdout.write('Content-Length: 2\\r\\n\\r\\nxx');
  if (mode === 'exit') process.exit(3);
  const reply = mode === 'error' ? { error: { code: -32603, message: 'not signed in' } } : { result: { quotaSnapshots: response } };
  const msg = frame({ jsonrpc: '2.0', id: 1, ...reply });
  process.stdout.write(frame({jsonrpc:'2.0', method:'notification', params:{ note:'é' }}) + msg.slice(0, 6));
  setTimeout(() => process.stdout.write(msg.slice(6)), 5);
});
`;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-usage-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const marker = path.join(home, 'calls');
  const fake = path.join(home, 'fake cli.mjs');
  const config = path.join(home, 'fixture.json');
  fs.writeFileSync(fake, cli);
  const cacheDir = process.platform === 'win32' ? ['AppData', 'Local'] : process.platform === 'darwin' ? ['Library', 'Caches'] : ['.cache'];
  const file = path.join(home, ...cacheDir, 'copilot', 'copilot-user-cache.json');
  function cache(quota_snapshots) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const response = { quota_reset_date_utc: reset, token_based_billing: true, quota_snapshots,
      access_type_sku: quota_snapshots.chat && 'free_limited_copilot' };
    fs.writeFileSync(file, JSON.stringify({ copilotUserCache: { sample: { retrievedAt: new Date(old), response } } }));
  }
  function read(args, response = { premium_interactions: premium }, mode = '') {
    fs.writeFileSync(config, JSON.stringify({ mode, response, marker }));
    const cmd = mode === 'missing' ? [path.join(home, 'missing')] : [process.execPath, fake, config];
    const r = spawnSync(process.execPath, [script, '--home', home, '--no-devcontainers', '--no-rg', '--now', String(now), ...args],
      { encoding: 'utf8', timeout: 16_000, env: { ...process.env, HERDR_USAGE_COPILOT: mode === 'disabled' ? '' : JSON.stringify(cmd) } });
    assert.equal(r.status, 0, r.error?.message || r.stderr);
    assert.equal(r.stderr, '');
    return JSON.parse(r.stdout).limits;
  }
  return { marker, cache, read, run: (...args) => read(...args).copilot };
}

test('Copilot never starts without opt-in, with Copilot off, or for an unrelated Agy poll', t => {
  const { marker, run } = fixture(t);
  run([]);
  run(['--limits']);
  run([online, '--no-copilot']);
  run([...poll, '--no-copilot']);
  run([online, '--agy-limits']);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(run(poll, {}, 'disabled'), null); // --home never resolves a real CLI.
});

test('Copilot RPC stays independent of cached logins, metadata and monthly history', t => {
  const { marker, cache, read } = fixture(t);
  cache({ premium_interactions: { percent_remaining: 10, entitlement: 1000 } });
  const reply = { premium_interactions: { ...premium, remainingPercentage: 90 } };
  const full = read([online], reply);
  assert.equal(full.copilot.month.pct, 90);
  assert.equal(full.copilot.at, old);
  assert.equal(full.copilot.tb, true);
  assert.equal(full.copilotOnline.at, now);
  assert.equal(full.copilotOnline.pct, 10);
  assert.equal(full.copilotOnline.tb, undefined);
  const widget = read(poll, reply);
  assert.equal(widget.copilot.pct, 90);
  assert.equal(widget.copilot.at, old);
  assert.deepEqual(widget.copilotOnline, full.copilotOnline);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'calledcalled');
  const unlimited = read(poll, { premium_interactions: { entitlementRequests: -1, isUnlimitedEntitlement: true } });
  assert.equal(unlimited.copilotOnline.unlimited, true);
  assert.equal(unlimited.copilotOnline.pct, null);
  const later = read([online], { premium_interactions: { ...premium, remainingPercentage: 1 } });
  assert.equal(later.copilotOnline.pct, 99);
  assert.deepEqual(read([]).copilot, full.copilot);
  assert.equal(read([]).copilotOnline, undefined);
});

test('partial Free replies never replace cached balances or give them a new time', t => {
  const { cache, read } = fixture(t);
  cache({ premium_interactions: { entitlement: 0 }, chat: { quota_remaining: 197.1, remaining: 197, entitlement: 200 },
    completions: { remaining: 800, entitlement: 1000 } });
  const zero = { ...premium, entitlementRequests: 0, remainingPercentage: 0 };
  const chat = { ...premium, entitlementRequests: 200, remainingPercentage: 98.5 };
  for (const flags of [poll, [online]]) {
    for (const bad of [{ ...chat, resetDate: undefined }, { ...chat, resetDate: null }, { ...chat, remainingPercentage: '10' }]) {
      const result = read(flags, { premium_interactions: zero, chat: bad, completions: premium });
      assert.equal(result.copilot.free.chat.remaining, 197.1);
      assert.equal(result.copilot.free.chat.at, old);
      assert.equal(result.copilotOnline.free.chat, undefined);
      assert.equal(result.copilotOnline.free.completions.at, now);
    }
    const result = read(flags, { chat });
    assert.equal(result.copilotOnline.free.chat.remaining, 197);
    assert.equal(result.copilot.free.chat.remaining, 197.1);
    assert.equal(result.copilot.free.completions.remaining, 800);
    assert.equal(result.copilot.free.completions.at, old);
    assert.equal(result.copilotOnline.free.completions, undefined);
    assert.equal(read(flags, { premium_interactions: zero }).copilotOnline, undefined);
  }
});

test('Missing CLI, errors and invalid data leave cache timestamps and percentages alone', t => {
  const { cache, read } = fixture(t);
  cache({ premium_interactions: { percent_remaining: 95, entitlement: 1000 } });
  const expected = read(['--limits']);
  assert.equal(expected.copilot.at, old);
  assert.equal(expected.copilot.pct, 5);
  for (const mode of ['missing', 'exit', 'error', 'bad', 'oversize']) assert.deepEqual(read(poll, {}, mode), expected, mode);
  for (const bad of [null, 101, '10']) {
    assert.deepEqual(read(poll, { premium_interactions: { ...premium, remainingPercentage: bad } }), expected);
  }
});

test('Copilot RPC times out even when the CLI ignores termination', t => {
  const { run } = fixture(t);
  assert.equal(run(poll, {}, 'hang'), null);
});

test('a single CLI reply can carry a premium balance and finite Free balances together', t => {
  const { read } = fixture(t);
  const chat = { ...premium, entitlementRequests: 200, remainingPercentage: 75 };
  for (const flags of [poll, [online]]) {
    const result = read(flags, { premium_interactions: premium, chat }).copilotOnline;
    assert.equal(result.pct, 27.7);
    assert.equal(result.free?.chat.remaining, 150);
    assert.equal(result.free.completions, undefined);
  }
});

test('invalid premium data falls through to Free and month starts clamp at the prior UTC month end', t => {
  const { read } = fixture(t);
  const chat = { ...premium, resetDate: '2027-03-31T23:59:58.123Z' };
  const expected = Date.parse('2027-02-28T23:59:58.123Z');
  for (const premium_interactions of [{ ...premium, resetDate: undefined }, { ...premium, resetDate: 'bad' },
    { ...premium, resetDate: '2026-10-01' }, { ...premium, remainingPercentage: -1 }]) {
    const result = read(poll, { premium_interactions, chat }).copilotOnline;
    assert.equal(result.free.chat.start, expected);
    assert.equal(result.free.chat.remaining, 723);
  }
  for (const [end, start] of [['2027-03-31', '2027-02-28'], ['2028-03-30', '2028-02-29'],
    ['2027-03-28', '2027-02-28'], ['2027-01-31', '2026-12-31']]) {
    const result = read([online], { premium_interactions: { ...premium, resetDate: end + 'T09:10:11Z' } });
    assert.equal(result.copilotOnline.start, Date.parse(start + 'T09:10:11Z'));
  }
});
