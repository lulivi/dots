import { isForegroundShell } from "./task-processes.mjs";

// How long a terminal may be absent from a readable layout before its mark goes.
const GONE_MS = 10000;

function sameProcess(progress, terminal) {
  return progress && progress.pid === (terminal.pid ?? null)
    && progress.foregroundPid === (terminal.foreground?.pid ?? null);
}

// The machine in a pane id or a terminal address, null for this computer.
const machineOf = (id) => id.includes("/") ? id.split("/")[0] : null;

export function settleUnread(state, { marks, agents, terminals, machines, focus, now }) {
  const focusedPane = focus?.pane;
  const ready = new Set(machines.filter((m) => m.layout === "ready").map((m) => m.name));
  // Herdr restores the last view of a machine when its layout first loads, and that can
  // move the focus there from another machine. It publishes both in one update, so a
  // focus change is a visit only if the pane's machine had loaded in an earlier one.
  // A machine that is no longer listed starts over: Herdr restores its view again.
  const visited = focusedPane && state.focus && state.focus !== focusedPane
    && state.loaded.has(machineOf(focusedPane));
  if (focusedPane) state.focus = focusedPane;
  state.loaded = new Set(machines.map((m) => m.name).filter((name) => ready.has(name) || state.loaded.has(name)));

  const live = new Map(terminals.filter((t) => t.state === "live").map((t) => [t.address, t]));
  const present = new Set(terminals.filter((t) => t.state === "live" || t.state === "lost").map((t) => t.address));
  const byAddress = new Map(agents.map((a) => [a.address, a]));
  const idle = new Map();
  const startedWork = new Set();
  const returnedToShell = new Set();
  for (const [address, terminal] of live) {
    const agent = byAddress.get(address);
    const before = state.idle.get(address);
    const progress = marks[address]?.progress;
    if (!agent) {
      // A shell is evidence of a handoff only after we observed the marked
      // process idle. An initial shell snapshot can belong to app startup.
      const foregroundPid = terminal.foreground?.pid;
      if (progress && before?.pid === progress.pid && before?.foregroundPid === progress.foregroundPid
          && isForegroundShell(terminal) && !terminal.status && foregroundPid != null
          && foregroundPid !== progress.foregroundPid) {
        returnedToShell.add(address);
      } else if (sameProcess(before, terminal) && (before.pid != null || before.foregroundPid != null)) {
        // A live process can briefly disappear from the agents list.
        idle.set(address, before);
      }
      continue;
    }
    const markedInProcess = sameProcess(progress, terminal);
    const baseline = markedInProcess ? progress : !progress && sameProcess(before, terminal) ? before : null;
    // A new process can report working during startup. Only a departure from
    // idle (or a completed turn) in the same process counts as new work. A turn
    // already complete when the mark was made cannot clear that mark.
    const busy = agent.status !== "idle" && (!markedInProcess || agent.status !== "done");
    if (baseline && (busy || terminal.turn > baseline.turn)) {
      startedWork.add(address);
    }
    // Also with a shell in front: Core can name the shell for as long as the agent runs
    // (`sh -c`, a script, some PowerShell installs), and new work must still show.
    if (agent.status === "idle") {
      idle.set(address, { pid: terminal.pid ?? null, foregroundPid: terminal.foreground?.pid ?? null, turn: terminal.turn });
    }
  }
  state.idle = idle;

  let next = null;
  for (const [address, mark] of Object.entries(marks)) {
    const agent = byAddress.get(address);
    let keep = mark;
    if (agent || present.has(address)) {
      state.missing.delete(address);
      const focused = focusedPane && (focus.terminal === address || agent?.pane === focusedPane);
      const app = agent?.app;
      const switchedAgent = mark.app && app && mark.app !== app;
      if (switchedAgent || startedWork.has(address) || (visited && focused && mark.left)) {
        keep = null;
      } else {
        const left = mark.left || Boolean(focusedPane && !focused && (agent?.pane || focus.terminal));
        const seenIdle = agent?.status === "idle" ? idle.get(address) : null;
        const rememberApp = seenIdle && !mark.app && app;
        // A child can briefly take the foreground. Rebind only after an
        // observed return to shell or a change to the terminal process itself.
        const newTerminalProcess = mark.progress?.pid != null && seenIdle?.pid != null
          && mark.progress.pid !== seenIdle.pid;
        // A shell in front may only be there until Core sees the agent, so its PID is never
        // saved. The old process is still forgotten once its terminal process is gone.
        const behindShell = isForegroundShell(live.get(address));
        const rememberProgress = seenIdle && !behindShell && Number.isSafeInteger(seenIdle.turn)
          && (seenIdle.pid != null || seenIdle.foregroundPid != null)
          && (!mark.progress || newTerminalProcess);
        const releaseProcess = returnedToShell.has(address) || (newTerminalProcess && behindShell);
        if (left !== mark.left || rememberApp || rememberProgress || releaseProcess) {
          keep = { ...mark, left };
          if (rememberApp) keep.app = app;
          if (rememberProgress) keep.progress = seenIdle;
          if (releaseProcess) delete keep.progress;
        }
      }
    } else {
      if (!ready.has(machineOf(address))) state.missing.delete(address);
      else if (state.missing.has(address)) {
        if (now - state.missing.get(address) >= GONE_MS) keep = null;
      } else state.missing.set(address, now);
    }
    if (keep === mark) continue;
    next ??= { ...marks };
    if (keep) next[address] = keep;
    else { delete next[address]; state.missing.delete(address); }
  }
  return next ?? marks;
}
