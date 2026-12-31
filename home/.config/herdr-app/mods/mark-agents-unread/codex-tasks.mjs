import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { taskPublisher, transcriptPath } from "./task-reporting.mjs";

/** @typedef {{pid: number, parent: number, name: string, started?: string}} Process */
const exec = promisify(execFile);
const shell = /^(?:sh|ash|bash|dash|fish|ksh|zsh|nu|tcsh|csh|cmd|powershell|pwsh)$/;
// Codex's options whose value is the next argument (`--profile=x` is one argument).
const takesValue = /^(?:-[cimpsaC]|--(?:config|enable|disable|image|model|local-provider|profile|sandbox|ask-for-approval|cd|add-dir))$/;
const executable = (name = "") => win32.basename(name).toLowerCase().replace(/\.exe$/, "");

/** @returns {Promise<Map<number, Process>>} */
async function processes() {
  const options = { timeout: 2_500, windowsHide: true };
  if (process.platform === "win32") {
    // Windows keeps a dead parent's PID. A newer process with that PID isn't an ancestor.
    const script = "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process "
      + "-Property ProcessId,ParentProcessId,Name,CreationDate | ForEach-Object { "
      + "if ($_.CreationDate) { @{ pid = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; "
      + "started = $_.CreationDate.ToUniversalTime().Ticks.ToString() } } })";
    const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], options);
    return new Map(JSON.parse(stdout).map((/** @type {Process} */ row) => [row.pid, row]));
  }
  const { stdout } = await exec("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "comm="], options);
  const table = new Map();
  for (const line of stdout.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (row) table.set(Number(row[1]), { pid: Number(row[1]), parent: Number(row[2]), name: row[3].trimEnd() });
  }
  return table;
}

/** @param {Map<number, Process>} table @param {number} pid */
function hookOwner(table, pid) {
  let child = table.get(pid);
  while (child) {
    const parent = table.get(child.parent);
    if (!parent || (child.started && parent.started && parent.started > child.started)) break;
    const name = executable(parent.name);
    // Do not walk past a nested Codex, daemon, or unrelated tool to reach a foreground Codex.
    if (name === "codex") return parent;
    if (!shell.test(name)) break;
    child = parent;
  }
  return null;
}

// PostToolUse sees the resolved plan even if the transcript only has JavaScript.
// Keep task text local, out of Core labels, command arguments and the watched mod folder.
function savePlan(home, pid, session, plan) {
  const dir = join(home, ".cache", "herdr-powertools", "codex-plans");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${pid}-${session}.json`);
  const temp = `${file}.${process.pid}.tmp`;
  const data = JSON.stringify({ payload: { name: "update_plan", arguments: { plan } } });
  writeFileSync(temp, data + "\n", { mode: 0o600, flag: "wx" });
  try { renameSync(temp, file); }
  finally { rmSync(temp, { force: true }); }

  const cutoff = Date.now() - 7 * 86_400_000;
  for (const name of readdirSync(dir)) {
    if (!/^\d+-[\w.-]+\.json(?:\.\d+\.tmp)?$/.test(name)) continue;
    const path = join(dir, name);
    try { if (statSync(path).mtimeMs < cutoff) rmSync(path); } catch { /* another hook may have removed it */ }
  }
}

/**
 * @param {string} input
 * @param {{env?: NodeJS.ProcessEnv, pid?: number, home?: string, readProcesses?: typeof processes,
 *   publisher?: import("./task-reporting.mjs").TaskPublisher|null}} [options]
 */
export async function reportCodexSession(input, { env = process.env, pid = process.pid, home = homedir(), readProcesses = processes,
  publisher = taskPublisher(env) } = {}) {
  if (!publisher) return;
  try {
    const event = JSON.parse(input);
    const session = event?.session_id;
    if (typeof session !== "string" || session.length > 128
      || session === "." || session === ".." || !session || /[^\w.-]/.test(session)) return;
    let onBound;
    if (event.hook_event_name === "PostToolUse") {
      const steps = event.tool_input?.plan;
      if (event.tool_name !== "update_plan" || !Array.isArray(steps)
        || !steps.every(t => typeof t?.step === "string" && t.step.trim()
          && ["pending", "in_progress", "completed"].includes(t.status))) return;
      const plan = steps.map(({ step, status }) => ({ step, status }));
      onBound = pid => savePlan(home, pid, session, plan);
    } else if (event.hook_event_name !== "SessionStart") return;
    const owner = hookOwner(await readProcesses(), pid);
    if (!owner) return;
    // The label uses the foreground PID. Only count the parent after verifying the npm launcher.
    let launcherPid = null;
    await publisher("codex", { session, transcript: transcriptPath(event.transcript_path) }, foreground => {
      const args = foreground.argv;
      if (!Array.isArray(args)) return false;
      const name = executable(foreground.name);
      // A native binary, or the official npm launcher's directly spawned binary.
      const firstOption = foreground.pid === owner.pid && name === "codex" ? 1
        : foreground.pid === owner.parent && name === "node" && typeof args[1] === "string"
          && win32.basename(args[1]) === "codex.js" ? 2 : 0;
      if (!firstOption) return false;
      for (let i = firstOption; i < args.length && args[i] !== "--"; i++) {
        // `--profile review` names a profile, not the review subcommand.
        if (takesValue.test(args[i])) { i++; continue; }
        if (/^(?:exec|e|review|app-server|remote-control|exec-server)$/.test(args[i])) return false;
      }
      if (firstOption === 2) launcherPid = foreground.pid;
      return true;
    }, undefined, label => label?.kind === "codex" && typeof label.session === "string" && label.session !== session
      && (label.pid === owner.pid || (launcherPid !== null && label.pid === launcherPid)), onBound);
  } catch { /* No hook output: Core, the process table, or stdin may be unavailable. */ }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && !process.stdin.isTTY) {
  try { await reportCodexSession(readFileSync(0, "utf8")); } catch { /* Unreadable stdin. */ }
}
