import { appHome, readTextFile } from "herdr";
import { sh } from "./sh.js";

// Herdr puts its core's directory on PATH, including Windows and WSL installs
// that ship a herdr-core executable without the hc alias. Honor a custom core
// path as well. The request travels on stdin as one JSON-RPC line.
const CONNECT = `case "$2" in "~/"*) set -- "$1" "$HOME/\${2#??}";; esac
for core in "$2" herdr-core hc; do
  [ -n "$core" ] || continue
  case "$("$core" --version 2>/dev/null)" in
    "hc "*) printf '%s\\n' "$1" | "$core" connect; exit $?;;
  esac
done
exit 1`;

export async function readLayoutDocument(machine) {
  const request = JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "doc.get",
    params: { name: "herdr-app", ...(machine ? { on: machine } : {}) },
  });
  const text = await readTextFile(appHome() + "/settings.json");
  const configured = JSON.parse(text || "{}")?.core;
  const result = await sh(["-c", CONNECT, "pane-menu", request, typeof configured === "string" ? configured : ""], { timeout: 5000 });
  if (result.code !== 0) throw new Error("Cannot connect to Herdr Core");
  const reply = JSON.parse(result.stdout);
  if (reply.id !== 1 || reply.error || !reply.result?.value) throw new Error("Cannot read the layout");
  return reply.result.value;
}
