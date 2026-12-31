import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const now = 1800000000000;
const five = { windowDurationMins: 300, usedPercent: 29, resetsAt: now / 1000 + 300 };
const week = { windowDurationMins: 10080, usedPercent: 21, resetsAt: now / 1000 + 50000 };
const bucket = { limitId: 'codex', primary: week, secondary: five };
const login = { type: 'chatgpt', email: 'private-email', workspaceName: 'private-workspace' };
const flag = '--codex-quota-network';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-quota-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = path.join(home, 'fake codex.mjs'), log = path.join(home, 'calls');
  fs.writeFileSync(cli, `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    import assert from 'node:assert/strict';
    const { account, result, log } = JSON.parse(process.env.FAKE_DATA);
    assert.deepEqual(process.argv.slice(2), ['-s', 'read-only', '-a', 'never', 'app-server']);
    console.log("startup diagnostic");
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      appendFileSync(log, method + '\\n');
      if (method === 'initialized') { assert.equal(id, undefined); continue; }
      if (method === 'initialize') assert.ok(params.clientInfo.name);
      if (method === 'account/read') assert.equal(params.refreshToken, false);
      if (method === 'account/rateLimits/read') {
        if (id === 3) assert.equal(params.excludeResetCreditDetails, true);
        else assert.equal(params, null);
        if (result.reject && (id === 3 || result.always)) {
          console.log(JSON.stringify({id, error:{code:result.reject, message:'invalid type: map, expected unit'}}));
          continue;
        }
        if (result === 'oversize') { console.log('x'.repeat(270000)); continue; }
        if (result === 'error') { console.log(JSON.stringify({id, error:{message:'private-failure'}})); continue; }
      }
      console.log(JSON.stringify({ method:'unrelated', params:{ secret:'private-event' } }));
      const reply = JSON.stringify({id, result: method === 'account/read' ? {account}
        : method === 'account/rateLimits/read' ? result : {}});
      process.stdout.write(reply.slice(0, 4));
      await new Promise(resolve => setTimeout(resolve, 3));
      console.log(reply.slice(4));
    }
  `);
  return (args, result = { rateLimits: bucket, accountId: 'private-account' }, account = login) => {
    fs.writeFileSync(log, '');
    const stdout = execFileSync(process.execPath, [collector, '--home', home, '--now', String(now),
      '--no-devcontainers', '--no-rg', '--no-state', ...args], { encoding: 'utf8',
      env: { ...process.env, HERDR_USAGE_CODEX: JSON.stringify([process.execPath, cli]),
        FAKE_DATA: JSON.stringify({ account, result, log }) } });
    assert.doesNotMatch(stdout, /private-/);
    return { ...JSON.parse(stdout).limits, calls: fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
  };
}

test('Codex is opt-in and reads both account windows over stdio in the poll and remote full scan', t => {
  const read = fixture(t);
  for (const flags of [[], ['--limits'], [flag, '--no-codex'], [flag, '--limits', '--no-codex'], [flag, '--agy-limits']]) {
    assert.deepEqual(read(flags).calls, []);
  }
  const poll = read([flag, '--limits']);
  assert.deepEqual(poll.calls, ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']);
  // `key` is what saved links name; `acct` the account as every producer names it.
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  assert.equal(poll.codexOnline.key, sha('codex-cli:private-account'));
  assert.equal(poll.codexOnline.acct, sha('agent-usage-account:codex:private-account'));
  assert.deepEqual(poll.codexOnline.week, { pct: 21, resets: week.resetsAt * 1000 });
  assert.deepEqual(poll.codexOnline.fiveHour, { pct: 29, resets: five.resetsAt * 1000 });
  assert.equal(poll.codexOnline.at, now);
  const remote = read([flag, '--no-quotas'], { accountId: 'private-account',
    rateLimits: { limitId: 'spark', primary: five }, rateLimitsByLimitId: { codex: bucket } });
  assert.deepEqual(remote.codexOnline, poll.codexOnline);
  assert.equal(remote.codex, null);
});

test('Codex retries legacy parameter errors once with null and leaves other errors alone', t => {
  const read = fixture(t), flags = [flag, '--limits'];
  for (const reject of [-32600, -32602]) {
    const reply = read(flags, { reject, rateLimits: bucket });
    assert.equal(reply.codexOnline.week.pct, 21);
    assert.deepEqual(reply.calls.slice(2), ['account/read', 'account/rateLimits/read', 'account/rateLimits/read']);
  }
  for (const [reject, count] of [[-32602, 2], [-32603, 1]]) {
    const reply = read(flags, { reject, always: true });
    assert.equal(reply.codexOnline, undefined);
    assert.equal(reply.calls.filter(method => method === 'account/rateLimits/read').length, count);
  }
});

test('Codex skips other logins, model limits and malformed data, keeping genuine zero and partial replies', t => {
  const read = fixture(t), flags = [flag, '--limits'];
  for (const account of [null, { type: 'apiKey' }]) {
    const reply = read(flags, {}, account);
    assert.equal(reply.codexSignedOut, true);
    assert.equal(reply.calls.at(-1), 'account/read');
  }
  for (const result of ['error', 'oversize', { rateLimits: { ...bucket, limitId: 'spark' } },
    { rateLimits: { ...bucket, limitName: 'Spark' } }, { rateLimits: { primary: { ...five, usedPercent: null } } }]) {
    assert.equal(read(flags, result).codexOnline, undefined);
  }
  const partial = read(flags, { rateLimits: { primary: { ...five, usedPercent: 0 },
    secondary: { ...week, resetsAt: now / 1000 } } }).codexOnline;
  assert.equal(partial.key, null);
  assert.equal('acct' in partial, false);
  assert.equal(partial.fiveHour.pct, 0);
  assert.equal(partial.week, undefined);
});
