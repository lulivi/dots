import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { type TaskPublisher, taskPublisher, transcriptPath, windowsTaskChild } from "./task-reporting.mjs";
import { isPowerShell } from "./task-processes.mjs";

type Binding = { path: string | null; sent: boolean; pending: boolean };

export function watchOmpSessions(report: TaskPublisher, pid: number, launcherPid?: number, findChild = windowsTaskChild) {
  let active: Binding | undefined;
  let tail = Promise.resolve();
  const enqueue = (binding: Binding) => {
    if (binding.sent || binding.pending) return;
    binding.pending = true;
    const current = () => active === binding;
    tail = tail.then(async () => {
      if (!current()) return;
      // On Windows, the native omp.exe launcher stays in front of its Bun worker.
      binding.sent = await report("omp", { transcript: binding.path }, foreground => {
        if (foreground.pid === pid || (foreground.pid === launcherPid && /^omp\.exe$/i.test(foreground.name))) return true;
        if (!launcherPid || !isPowerShell(foreground.name)) return false;
        return findChild(foreground.pid).then(child => child?.kind === "omp" && child.pid === launcherPid
          ? { pid: child.pid, started: child.started } : false);
      }, current, label => label?.kind === "omp" && (label.transcript ?? null) !== binding.path
        && (label.pid === pid || (launcherPid !== undefined && label.pid === launcherPid)));
    }).catch(() => { /* Keep reporting independent of the session UI. */ }).finally(() => {
      binding.pending = false;
    });
  };

  return (pi: Pick<ExtensionAPI, "on">) => {
    const update = (event: { type: string }, ctx: ExtensionContext) => {
      if (ctx.mode !== "tui" || ctx.agent.kind !== "main") return;
      // OMP allocates the path before writing the JSONL. The sidebar can start looking there
      // immediately, including when a manual /todo edit is what first creates the file.
      const path = transcriptPath(ctx.sessionManager.getSessionFile());
      if (!active || active.path !== path || event.type === "session_start" || event.type === "session_switch" || event.type === "session_branch") {
        active = { path, sent: false, pending: false };
      }
      enqueue(active);
    };
    pi.on("session_start", update);
    pi.on("session_switch", update);
    pi.on("session_branch", update);
    pi.on("turn_end", update);
    pi.on("agent_end", update);
    return () => tail;
  };
}

const report = taskPublisher();
const watch = report && watchOmpSessions(report, process.pid, process.platform === "win32" ? process.ppid : undefined);
export default function (pi: ExtensionAPI) {
  watch?.(pi);
}
