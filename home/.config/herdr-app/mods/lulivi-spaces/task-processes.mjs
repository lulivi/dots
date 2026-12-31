// A Store PowerShell's children can be outside Core's terminal job. Only a single
// direct agent child of the reported shell is unambiguous. Never match by cwd.
// A terminal herdr-core brought back after a restart runs its agent one level deeper:
// the shell starts `hc.exe __resume <file>`, which starts the agent. Look through that
// one wrapper, under the same rule: a single agent child of the shell's single wrapper.
export const isPowerShell = (name) => /^(?:pwsh|powershell)(?:\.exe)?$/i.test(name ?? "");

// The app's program classification can already say Codex while Core has
// temporarily still reported the terminal shell as the foreground process.
export function isForegroundShell(terminal) {
  const name = terminal?.foreground?.name?.split(/[\\/]/).at(-1);
  return terminal?.program?.shell === true
    || /^-?(?:sh|ash|bash|dash|fish|ksh|zsh|nu|tcsh|csh|cmd|powershell|pwsh)(?:\.exe)?$/i.test(name ?? "");
}

const agentKind = (name) => /^omp\.exe$/i.test(name) ? "omp" : /^claude\.exe$/i.test(name) ? "claude" : null;

async function childrenOf(parents, run) {
  const filter = [...parents].map(pid => `ParentProcessId = ${pid}`).join(" OR ");
  const args = ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference = 'Stop'; "
    + `ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter '${filter}' `
    + "-Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine | ForEach-Object { "
    + "if ($_.CreationDate) { @{ pid = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; "
    + "resume = [bool]($_.Name -ieq 'hc.exe' -and $_.CommandLine -match '\\s__resume\\s'); "
    + "started = $_.CreationDate.ToUniversalTime().Ticks.ToString() } } })"];
  const { code, stdout } = await run("powershell.exe", args, { timeout: 3500 });
  if (code != null && code !== 0) return null;
  return JSON.parse(stdout).filter(({ pid, parent }) => parents.has(parent) && Number.isSafeInteger(pid) && pid > 0);
}

export async function windowsTaskChildren(roots, run) {
  const children = new Map();
  const add = (root, kind, pid, started) => children.set(root, children.has(root) ? null : { kind, pid, started });
  try {
    const rows = await childrenOf(roots, run);
    if (!rows) return children;
    const wrappers = new Map(); // hc.exe __resume pid -> the shell it runs under
    for (const { pid, parent, name, started, resume } of rows) {
      const kind = agentKind(name);
      if (kind && started) add(parent, kind, pid, started);
      else if (resume === true) wrappers.set(pid, parent);
    }
    // Only a shell with a single wrapper: two of them, or a wrapper beside an agent, is ambiguous.
    const byShell = new Map();
    for (const [pid, shell] of wrappers) byShell.set(shell, byShell.has(shell) ? null : pid);
    // A direct agent beside a wrapper is ambiguous whatever the wrapper runs, even nothing yet.
    for (const shell of byShell.keys()) if (children.has(shell)) byShell.set(shell, null);
    const single = new Map([...byShell].filter(([, pid]) => pid != null).map(([shell, pid]) => [pid, shell]));
    for (const [shell, pid] of byShell) if (pid == null) children.set(shell, null);
    if (single.size) {
      const inner = await childrenOf(new Set(single.keys()), run);
      for (const { pid, parent, name, started } of inner ?? []) {
        const kind = agentKind(name);
        if (kind && started) add(single.get(parent), kind, pid, started);
      }
    }
  } catch { children.clear(); }
  return children;
}
