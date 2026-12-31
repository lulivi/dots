// Herdr keeps the installed mod on Windows even when local commands run in WSL.
import { appHome, exec, settings } from "herdr";
import { sh } from "./sh.js";

export const collectorPath = () => `${appHome()}/mods/agent-usage/collect.mjs`;

// One launch keeps conversion and collection under the same timeout. Pass the
// path and flags as separate arguments, including spaces and shell characters.
const WSL = `file=$(wslpath -a -u "$1") || exit 1
case "$file" in /*) ;; *) echo "wslpath did not return an absolute collector path" >&2; exit 1 ;; esac
shift
exec node "$file" "$@"`;

export function runLocal(flags, timeout) {
  const file = collectorPath();
  if (!settings()?.wsl) return exec("node", [file, ...flags], { timeout });
  return sh(["-c", WSL, "sh", file.replaceAll("/", "\\"), ...flags], { timeout });
}
