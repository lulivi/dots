// Alternate full collections and sidebar polls using only a fixture CLI and home.
import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { weekView } from './reduce.js';

const script = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const start = Date.parse('2026-11-24T10:00:00Z');
const min = 60_000;
const end = start + 92 * min;

function group(name, pct, resets = end, id = `${name}-weekly`) {
  return { name, buckets: [{ id, window: 'weekly', remaining_fraction: 1 - pct / 100, reset_time: new Date(resets).toISOString() }] };
}

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-buckets-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const state = path.join(home, 'limits.json');
  const cli = path.join(home, 'test agy.mjs');
  const reply = path.join(home, 'reply.json');
  fs.writeFileSync(cli, "import fs from 'node:fs'; process.stdout.write(fs.readFileSync(process.argv[2]));");
  function run(at, groups, full = false) {
    fs.writeFileSync(reply, JSON.stringify({ status: 'SUCCESS', command: { data: { groups, unrelated: 'omit-private' } } }));
    const output = execFileSync(process.execPath, [
      script, '--home', home, '--state', home, '--no-devcontainers', '--no-rg', '--now', String(at), '--agy-quota-network',
      ...(full ? [] : ['--agy-limits']),
    ], { encoding: 'utf8', env: { ...process.env, HERDR_USAGE_AGY: JSON.stringify([process.execPath, cli, reply]) } });
    assert.doesNotMatch(output, /private|[a-f0-9]{64}/);
    return JSON.parse(output).limits.agy;
  }
  return { state, run, saved: () => JSON.parse(fs.readFileSync(state)) };
}

test('Groups keep separate trails and earlier peaks even with identical resets', t => {
  const { run, saved } = fixture(t);
  run(start, [group('gemini', 0), group('3p', 70)], true);
  const now = start + 5 * min;
  const next = run(now, [group('3p', 75), group('gemini', 30)]);
  assert.deepEqual(next.gemini.week.samples, [[start, 0], [now, 30]]);
  assert.deepEqual(next['3p'].week.samples, [[start, 70], [now, 75]]);
  assert.deepEqual(saved().agySamples.gemini[end], next.gemini.week.samples);
  const after = run(end, [group('gemini', 10, end + 60 * min), group('3p', 0, end + 60 * min)]);
  assert.deepEqual(after.gemini.weeks, [{ resets: end, peak: 30 }]);
  assert.deepEqual(after['3p'].weeks, [{ resets: end, peak: 75 }]);
  assert.equal(Object.keys(saved().agyBuckets.gemini).length, 1);
});

test('A dry group resetting within three hours does not seed another group', t => {
  const { run } = fixture(t);
  const resets = start + 3 * min;
  run(start, [group('first', 100, resets), group('second', 20)]);
  const now = start + 5 * min;
  const next = run(now, [group('first', 2, end), group('second', 25)], true);
  assert.deepEqual(next.first.week.samples, [[now, 2]]);
  assert.deepEqual(next.second.week.samples, [[start, 20], [now, 25]]);
  assert.deepEqual(next.second.weeks, []);
  assert.deepEqual(weekView({ rows: [], agy: next.first }, now, 'agy').earlier, [{ resets, peak: 100 }]);
});

for (const match of [true, false]) test(`Legacy Agy trails require the exact weekly bucket (match: ${match})`, t => {
  const { run, saved, state } = fixture(t);
  const hash = createHash('sha256').update(JSON.stringify(['Gemini Models', 'gemini-weekly', end])).digest('hex');
  const old = [[start - min, 12]];
  fs.writeFileSync(state, JSON.stringify({ v: 1, claudeWeeks: {}, codexWeeks: {},
    agyWeeks: { [end]: [[start - min, 93]] }, agySamples: { [end]: old },
    agyBuckets: { [hash]: { at: start - min, resets: end, samples: old, trail: old } } }));
  const next = run(start, [group('Claude and GPT models', 50, end, '3p-weekly'),
    group('Gemini Models', 15, match ? end : end + min, 'gemini-weekly')]);
  assert.deepEqual(next.gemini.week.samples, match ? [...old, [start, 15]] : [[start, 15]]);
  assert.deepEqual(next['3p'].week.samples, [[start, 50]]);
  assert.equal(Object.hasOwn(saved().agyBuckets.gemini, hash), match);
  assert.equal(saved().agyWeeks[end], undefined);
});

test('Agy drops peaks without a bucket identity and falls back to the group name', t => {
  const { run, state } = fixture(t);
  fs.writeFileSync(state, JSON.stringify({ v: 1, claudeWeeks: {}, codexWeeks: {},
    agyWeeks: { [start - min]: [[start - 2 * min, 58]] }, agySamples: { [end]: [[start - min, 90]] } }));
  const current = run(start, [group('Other Models', 15, end, null)])['Other Models'];
  assert.deepEqual(current.week.samples, [[start, 15]]);
  assert.deepEqual(current.weeks, []);
});

test('Agy bounds live bucket history and retained resets within each group', t => {
  const { run, saved } = fixture(t);
  for (let i = 0; i < 17; i++) run(start + i * min, [group('rotating', 20, end + i * min)]);
  const { agyBuckets, agyWeeks } = saved();
  assert.equal(Object.keys(agyBuckets.rotating).length, 16);
  assert.equal(Object.keys(agyWeeks.rotating).length, 12);
  assert.ok(Object.values(agyBuckets.rotating).every(b => b.at > start));
});
