import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { reportCodexSession } from "./codex-tasks.mjs";
import { watchOmpSessions } from "./omp-tasks.ts";
import { taskPublisher } from "./task-reporting.mjs";

const prior = resolve("prior transcript.jsonl");
const fresh = resolve("new transcript.jsonl");
const socket = process.platform === "win32" ? String.raw`\\.\pipe\tasks-fixture` : "/tmp/tasks-fixture.sock";
const env = { HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socket, HC_SOCKET: "not-the-terminal-core" };
const foreground = { pid: 30, name: "codex", argv: ["codex", "--no-daemon"] };

function core(foregrounds, terminal = { address: "t7", state: "live" }) {
  const writes = [];
  const routed = [];
  let samples = 0;
  const publisher = taskPublisher(env, {
    listening: async endpoint => endpoint === socket,
    settle: async () => {},
    run: async (command, args, options) => {
      routed.push([command, options.env.HC_SOCKET]);
      if (args[0] === "get") return { stdout: JSON.stringify({ ...terminal, foreground: foregrounds[samples++] }) };
      writes.push(args);
      return { stdout: "" };
    },
  });
  return { publisher, writes, routed };
}

function omp(report, launcherPid, findChild = async () => null) {
  const handlers = new Map();
  const drained = watchOmpSessions(report, 20, launcherPid, findChild)({ on: (event, handler) => handlers.set(event, handler) });
  return {
    drained,
    event(type, file, { mode = "tui", kind = "main" } = {}) {
      return handlers.get(type)?.({ type }, { mode, agent: { kind }, sessionManager: { getSessionFile: () => file } });
    },
  };
}

test("OMP reports exact paths before persistence and ignores non-main or non-TUI sessions", async () => {
  const { publisher, writes } = core(Array(3).fill({ pid: 20 }));
  const agent = omp(publisher);
  agent.event("session_start", prior);
  await agent.drained();
  agent.event("session_switch", fresh, { kind: "sub" });
  agent.event("session_switch", fresh, { mode: "rpc" });
  await agent.drained();
  agent.event("session_switch", fresh);
  await agent.drained();
  agent.event("turn_end", fresh);
  await agent.drained();
  agent.event("agent_end", fresh);
  await agent.drained();
  agent.event("session_switch", undefined);
  await agent.drained();
  assert.deepEqual(writes, [prior, fresh, null].map(transcript =>
    ["label", "t7", `powertools.tasks=${JSON.stringify({ kind: "omp", pid: 20, transcript })}`]));
});

test("OMP does not let a slow earlier write win a session switch", async () => {
  const firstStarted = Promise.withResolvers();
  const finishFirst = Promise.withResolvers();
  const visible = [];
  const agent = omp(async (_kind, { transcript }) => {
    if (transcript === prior) {
      firstStarted.resolve();
      await finishFirst.promise;
    }
    visible.push(transcript);
    return true;
  });

  assert.equal(agent.event("session_start", prior), undefined);
  await firstStarted.promise;
  agent.event("session_switch", undefined);
  agent.event("session_switch", fresh);
  await Promise.resolve();
  assert.deepEqual(visible, []);
  finishFirst.resolve();
  await agent.drained();
  assert.deepEqual(visible, [prior, fresh]);
});

test("OMP retries a failed startup write on a lettered Core terminal", async () => {
  const published = [];
  let available = false;
  const publisher = taskPublisher({ ...env, HC_TERMINAL_ID: "t1b" }, {
    listening: async () => available,
    run: async (_command, args) => {
      if (args[0] === "get") return { stdout: JSON.stringify({ address: "t1b", state: "live", foreground: { pid: 20 } }) };
      published.push(args);
      return { stdout: "" };
    },
  });
  const agent = omp(publisher);
  agent.event("session_start", fresh);
  await agent.drained();
  available = true;
  agent.event("turn_end", fresh);
  await agent.drained();
  assert.deepEqual(published, [["label", "t1b", `powertools.tasks=${JSON.stringify({ kind: "omp", pid: 20, transcript: fresh })}`]]);
});

test("OMP binds to its immediate native Windows launcher, not to an unrelated foreground", async () => {
  const matches = { pid: 30, name: "omp.exe" };
  const wrong = { pid: 30, name: "pwsh.exe" };
  const { publisher, writes } = core([matches, wrong, wrong]);
  const agent = omp(publisher, 30);
  agent.event("session_start", prior);
  await agent.drained();
  agent.event("session_switch", fresh);
  await agent.drained();
  assert.deepEqual(writes, [["label", "t7", `powertools.tasks=${JSON.stringify({ kind: "omp", pid: 30, transcript: prior })}`]]);
});

test("OMP removes its own previous session's label when a switch cannot be reported", async () => {
  const label = (pid, transcript) => `powertools.tasks=${JSON.stringify({ kind: "omp", pid, transcript })}`;
  const cases = [
    [label(20, prior), true],
    [label(30, prior), true], // its Windows launcher's
    [label(20, fresh), false], // already the new session's
    [label(99, prior), false], // another process's
    [JSON.stringify({ kind: "codex", pid: 20 }), false],
  ];
  for (const [current, removed] of cases) {
    const writes = [];
    const report = taskPublisher(env, {
      listening: async () => true,
      settle: async () => {},
      run: async (_command, args) => {
        if (args[0] === "get") return { stdout: JSON.stringify({ address: "t7", state: "live", foreground: { pid: 77, name: "bash" },
          labels: { "powertools.tasks": current.replace(/^powertools\.tasks=/, "") } }) };
        writes.push(args);
        return { stdout: "" };
      },
    });
    const agent = omp(report, 30);
    agent.event("session_switch", fresh);
    await agent.drained();
    assert.deepEqual(writes, removed ? [["label", "t7", "powertools.tasks="]] : [], current);
  }
});

test("OMP reports session switches behind PowerShell only for its own launcher", async () => {
  const { publisher, writes } = core(Array(5).fill({ pid: 40, name: "pwsh.exe" }));
  let child = { kind: "omp", pid: 30, started: "123456789012345678" };
  const agent = omp(publisher, 30, async root => {
    assert.equal(root, 40);
    return child;
  });
  for (const [type, file] of [["session_start", prior], ["session_switch", fresh], ["session_switch", undefined]]) {
    agent.event(type, file);
    await agent.drained();
  }
  child = { ...child, pid: 31 };
  agent.event("session_switch", prior);
  await agent.drained();
  assert.deepEqual(writes, [prior, fresh, null].map(transcript => ["label", "t7", `powertools.tasks=${JSON.stringify({
    kind: "omp", pid: 30, started: child.started, transcript,
  })}`]));
});

const rows = (...processes) => async () => new Map(processes.map(([pid, parent, name, started]) => [pid, { pid, parent, name, started }]));
const ownTree = rows([10, 11, "node"], [11, 30, "cmd.exe"], [30, 40, "codex.exe"]);
const hookInput = (source, transcript_path = null) => JSON.stringify({ hook_event_name: "SessionStart", source,
  session_id: `thread-${source}`, transcript_path });

test("Codex labels all SessionStart sources with the exact ID even without a path", async () => {
  const sources = ["startup", "resume", "clear", "compact", "fork"];
  const { publisher, writes, routed } = core([null, ...sources.map(() => foreground)]);
  for (const source of sources) {
    await reportCodexSession(hookInput(source, source === "resume" ? prior : null), { publisher, pid: 10, readProcesses: ownTree });
  }
  assert.deepEqual(writes, sources.map(source => ["label", "t7", `powertools.tasks=${JSON.stringify({
    kind: "codex", pid: 30, session: `thread-${source}`, transcript: source === "resume" ? prior : null,
  })}`]));
  assert.ok(routed.every(([command, actualSocket]) => command === "hc" && actualSocket === socket));
});

test("Codex removes only its own earlier session's label after a failed switch", async () => {
  const previous = { kind: "codex", pid: 30, session: "thread-startup", transcript: prior };
  const cases = [
    [previous, true],
    [{ ...previous, session: "thread-resume" }, false],
    [{ ...previous, pid: 40 }, false], // a parent PID alone does not identify a launcher
    [{ ...previous, kind: "omp" }, false],
    [{ ...previous, session: null }, false],
  ];
  for (const [label, remove] of cases) {
    const terminal = { address: "t7", state: "live", labels: { "powertools.tasks": JSON.stringify(label) } };
    const { publisher, writes } = core([null, null], terminal);
    await reportCodexSession(hookInput("resume", fresh), { publisher, pid: 10, readProcesses: ownTree });
    assert.deepEqual(writes, remove ? [["label", "t7", "powertools.tasks="]] : [], JSON.stringify(label));
  }
});

test("Codex clears a verified npm launcher's old label only after both writes fail", async () => {
  const npm = { pid: 40, name: "node", argv: ["node", resolve("codex.js"), "--no-daemon"] };
  const previous = JSON.stringify({ kind: "codex", pid: 40, session: "thread-startup", transcript: prior });
  const terminal = { address: "t7", state: "live", foreground: npm, labels: { "powertools.tasks": previous } };
  const calls = [];
  const publisher = taskPublisher(env, {
    listening: async () => true,
    settle: async () => {},
    run: async (_command, args) => {
      calls.push(args);
      if (args[0] === "get") return { stdout: JSON.stringify(terminal) };
      if (args[2] !== "powertools.tasks=") throw new Error("write failed");
      return { stdout: "" };
    },
  });
  await reportCodexSession(hookInput("resume", fresh), { publisher, pid: 10, readProcesses: ownTree });
  assert.deepEqual(calls.map(args => args[0]), ["get", "label", "get", "label", "label"]);
  assert.deepEqual(calls.at(-1), ["label", "t7", "powertools.tasks="]);
});

test("Codex rejects other owners, nested headless invocations and shared daemons", async () => {
  const cases = [
    [{ ...foreground, pid: 70 }, ownTree, { address: "t7", state: "live" }],
    [foreground, ownTree, { address: "t9", state: "live" }],
    [foreground, ownTree, { address: "t7", state: "finished" }],
    [foreground, rows([10, 11, "node"], [11, 31, "sh"], [31, 30, "codex"], [30, 40, "codex"])],
    [foreground, rows([10, 11, "node", "101"], [11, 30, "cmd.exe", "100"], [30, 40, "codex.exe", "102"])],
    [{ ...foreground, argv: ["codex", "exec", "review"] }, ownTree],
    [{ ...foreground, argv: ["codex", "app-server"] }, ownTree],
    [{ ...foreground, name: "bash", argv: ["bash"] }, ownTree],
  ];
  for (const [front, readProcesses, terminal] of cases) {
    const { publisher, writes } = core([front, front], terminal);
    await reportCodexSession(hookInput("startup"), { publisher, pid: 10, readProcesses });
    assert.deepEqual(writes, []);
  }
});

test("Codex ignores unrelated or malformed events and does not use a generic Core socket", async () => {
  let consulted = false;
  const readProcesses = async () => { consulted = true; return ownTree(); };
  const { publisher, writes } = core([foreground]);
  for (const input of ["{", '{"hook_event_name":"Stop","session_id":"thread-foo"}', '{"hook_event_name":"SessionStart","session_id":"../elsewhere"}']) {
    await reportCodexSession(input, { publisher, pid: 10, readProcesses });
  }
  for (const invalid of [{ HC_SOCKET: socket }, { ...env, HC_TERMINAL_ID: "other/t7" }, { ...env, HC_TERMINAL_SOCKET: "relative" }]) {
    await reportCodexSession(hookInput("startup"), { env: invalid, pid: 10, readProcesses });
  }
  assert.equal(consulted, false);
  assert.deepEqual(writes, []);
});

test("Codex treats a profile named like a subcommand as the profile, not as a headless run", async () => {
  const cases = [[["--no-daemon", "--profile", "review"], true], [["-p", "exec", "--no-daemon"], true], [["-c", "x=1", "exec"], false]];
  for (const [args, labeled] of cases) {
    const front = { ...foreground, argv: ["codex", ...args] };
    const { publisher, writes } = core([front, front]);
    await reportCodexSession(hookInput("startup"), { publisher, pid: 10, readProcesses: ownTree });
    assert.equal(writes.length, labeled ? 1 : 0, args.join(" "));
  }
});

test("A failed hc get or hc label gets the second attempt", async () => {
  for (const failing of ["get", "label"]) {
    const writes = [];
    let failed = false, settled = 0;
    const publisher = taskPublisher(env, {
      listening: async () => true,
      settle: async () => { settled++; },
      run: async (_command, args) => {
        if (args[0] === failing && !failed) { failed = true; throw new Error("hc timed out"); }
        if (args[0] === "get") return { stdout: JSON.stringify({ address: "t7", state: "live", foreground }) };
        writes.push(args);
        return { stdout: "" };
      },
    });
    assert.equal(await publisher("codex", { session: "s", transcript: null }, () => true), true);
    assert.equal(settled, 1);
    assert.equal(writes.length, 1);
  }
});

test("Codex binds to its foreground npm launcher's PID but not to a different Node program", async () => {
  const npm = { pid: 40, name: "node.exe", argv: ["node", resolve("codex.js"), "--no-daemon"] };
  const { publisher, writes } = core([npm, { ...npm, argv: ["node", resolve("other.js")] }]);
  const options = { publisher, pid: 10, readProcesses: rows([10, 11, "node"], [11, 30, "sh"], [30, 40, "codex"], [40, 50, "node"]) };
  await reportCodexSession(hookInput("resume", "relative.jsonl"), options);
  await reportCodexSession(hookInput("startup"), options);
  assert.deepEqual(writes, [["label", "t7", 'powertools.tasks={"kind":"codex","pid":40,"session":"thread-resume","transcript":null}']]);
});
