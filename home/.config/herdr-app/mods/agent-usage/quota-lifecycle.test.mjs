// Real wrappers with short-lived fake CLIs. A collector returning on time does
// not prove that the CLI behind a wrapper stopped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));

function alive(pid) {
  try { process.kill(pid, 0); } catch (e) {
    if (e.code === 'ESRCH') return false;
    throw e;
  }
  // A container's PID 1 may not immediately reap a terminated grandchild.
  if (process.platform === 'linux') {
    try { return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return false;
    }
  }
  return true;
}

async function checkWrappers(t, earlyExit) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-wrapper-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const wrapper = path.join(home, 'quota wrapper.mjs');
  fs.writeFileSync(wrapper, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const name = process.argv.includes('app-server') ? 'codex' : process.argv.includes('--stdio') ? 'copilot' : 'agy';
    if (process.argv[2] === 'worker') {
      process.on('SIGTERM', () => {});
      writeFileSync(join(process.env.HOME, name), String(process.pid));
      setTimeout(() => {}, 25000); // also exit if the test fails
      process.send?.('ready');
    } else {
      const early = process.env.QUOTA_EARLY_EXIT === '1';
      // A Windows Node launcher may take its ordinary children down on
      // exit. Detach from that launcher, keeping the inherited output pipe.
      const worker = spawn(process.execPath, [process.argv[1], 'worker', ...process.argv.slice(2)], {
        detached: early && process.platform === 'win32',
        stdio: early ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
      });
      if (early) worker.once('message', () => {
        worker.disconnect();
        worker.unref();
        process.on('exit', () => writeFileSync(join(process.env.HOME, name + '-exited'), 'yes'));
      });
    }
  `);
  let command = [process.execPath, wrapper];
  if (process.platform === 'win32' && !earlyExit) {
    const cmd = path.join(home, 'quota shim.cmd');
    fs.writeFileSync(cmd, '@echo off\r\n"%QUOTA_TEST_NODE%" "%QUOTA_TEST_WRAPPER%" %*\r\n');
    command = [cmd];
  }
  const env = {
    ...process.env, HOME: home, USERPROFILE: home,
    QUOTA_EARLY_EXIT: earlyExit ? '1' : '0', QUOTA_TEST_NODE: process.execPath, QUOTA_TEST_WRAPPER: wrapper,
    HERDR_USAGE_COPILOT: JSON.stringify(command), HERDR_USAGE_AGY: JSON.stringify(command), HERDR_USAGE_CODEX: JSON.stringify(command),
  };
  const doc = JSON.parse(execFileSync(process.execPath, [collector, '--home', home, '--no-devcontainers',
    '--no-rg', '--no-state', '--agy-quota-network', '--copilot-quota-network', '--codex-quota-network'], { env, timeout: 20000 }));
  assert.equal(doc.limits.copilotOnline, undefined);
  assert.equal(doc.limits.codexOnline, undefined);
  for (const name of ['agy', 'copilot', 'codex']) {
    if (name !== 'codex') assert.equal(doc.limits[name], undefined);
    if (earlyExit) assert.equal(fs.readFileSync(path.join(home, name + '-exited'), 'utf8'), 'yes');
    const pid = Number(fs.readFileSync(path.join(home, name), 'utf8'));
    for (let i = 0; i < 40 && alive(pid); i++) await sleep(50);
    assert.equal(alive(pid), false, name + ' survived its timeout');
  }
}

test('quota timeouts stop Agy, Codex and Copilot behind live wrappers', t => checkWrappers(t, false));
test('quota timeouts stop Agy, Codex and Copilot after the launcher exits', t => checkWrappers(t, true));

test('Claude and Vibe get time to finish on timeout, and a stuck check still ends', {
  skip: process.platform === 'win32',
}, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-stop-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = path.join(home, 'slow.mjs');
  fs.writeFileSync(cli, `
    import { writeFileSync } from 'node:fs';
    const name = process.argv[2];
    const start = Date.now();
    process.on('SIGTERM', () => {
      writeFileSync(name, JSON.stringify({ pid: process.pid, waited: Date.now() - start }));
      if (name.endsWith('claude')) setTimeout(() => {
        writeFileSync(name + '-saved', 'yes');
        process.exit(0);
      }, 100);
    });
    setTimeout(() => {}, 40000);
  `);
  const command = name => JSON.stringify([process.execPath, cli, path.join(home, name)]);
  const env = { ...process.env, MISTRAL_API_KEY: '', HERDR_USAGE_CLAUDE: command('claude'),
    HERDR_USAGE_VIBE_APP_SERVER: command('vibe') };
  execFileSync(process.execPath, [collector, '--home', home, '--no-state', '--limits',
    '--claude-quota-network', '--mistral-quota-network'], { env, timeout: 35000 });
  assert.equal(fs.readFileSync(path.join(home, 'claude-saved'), 'utf8'), 'yes');
  const vibe = JSON.parse(fs.readFileSync(path.join(home, 'vibe'), 'utf8'));
  assert.ok(vibe.waited >= 20000);
  for (let i = 0; i < 40 && alive(vibe.pid); i++) await sleep(50);
  assert.equal(alive(vibe.pid), false);
});

test('Windows: background collector children do not allocate a console window', {
  skip: process.platform !== 'win32',
}, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-nowindow-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const agyMarker = path.join(home, 'agy-hwnd.txt');
  const dockerMarker = path.join(home, 'docker-hwnd.txt');
  const probe = (marker, output) => [
    'Add-Type -Namespace Probe -Name Console -MemberDefinition \'[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();\'',
    `[IO.File]::WriteAllText('${marker.replaceAll("'", "''")}', [Probe.Console]::GetConsoleWindow().ToInt64().ToString())`,
    `Write-Output '${output}'`,
  ].join('; ');
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    HERDR_USAGE_AGY: JSON.stringify([ps, '-NoProfile', '-NonInteractive', '-Command', probe(agyMarker, '{"command":{"data":{"groups":[]}}}')]),
    HERDR_USAGE_DOCKER: JSON.stringify([ps, '-NoProfile', '-NonInteractive', '-Command', probe(dockerMarker, '')]),
  };
  execFileSync(process.execPath, [collector, '--home', home, '--no-rg', '--no-state', '--agy-quota-network'], {
    env,
    timeout: 20000,
    windowsHide: true,
  });
  assert.equal(fs.readFileSync(agyMarker, 'utf8').trim(), '0', 'quota CLI should not allocate a console window');
  assert.equal(fs.readFileSync(dockerMarker, 'utf8').trim(), '0', 'docker helper should not allocate a console window');
});

test('collector passes windowsHide on every child_process spawn and sets CreateNoWindow in WINDOWS_QUOTA', () => {
  const src = fs.readFileSync(collector, 'utf8');
  assert.match(src, /\$start\.CreateNoWindow\s*=\s*\$true/);
  for (const call of [
    /spawnSync\('rg',[^\n]*windowsHide:\s*true/,
    /spawn\('rg',[^\n]*windowsHide:\s*true/,
    /spawn\(cmd,[^\n]*windowsHide:\s*true/,
  ]) {
    assert.match(src, call);
  }
});
