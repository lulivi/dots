import { execFile } from "node:child_process";
import { createConnection } from "node:net";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { windowsTaskChildren } from "./task-processes.mjs";

/** @typedef {{pid: number, name: string, argv: string[]}} Foreground */
/** @typedef {{transcript: string|null, session?: string}} Session */
/**
 * @callback TaskPublisher
 * @param {"omp"|"codex"} kind
 * @param {Session} session
 * @param {(foreground: Foreground) => boolean | Promise<false | {pid: number, started: string}>} owns
 * @param {() => boolean} [current]
 * @param {(label: any) => boolean} [stale] When the session cannot be reported, remove the
 *   terminal's current label if this says it is the reporter's own, for an earlier session.
 * @param {(pid: number) => void} [onBound] Instead of writing a label, act only on an existing match.
 * @returns {Promise<boolean>}
 */

const exec = promisify(execFile);
export const windowsTaskChild = async (pid) => (await windowsTaskChildren(new Set([pid]),
  (command, args, options) => exec(command, args, { ...options, windowsHide: true }))).get(pid);
const control = /[\x00-\x1f\x7f-\x9f]/;

/** @param {unknown} path */
export function transcriptPath(path) {
  return typeof path === "string" && isAbsolute(path) && /\.jsonl$/i.test(path) && !control.test(path)
    && (process.platform !== "win32" || /^(?:[a-z]:[\\/]|\\\\)/i.test(path)) ? path : null;
}

/** @param {string} path @returns {Promise<boolean>} */
function isListening(path) {
  // hc get/label can start a core. Don't invoke them for a dead inherited endpoint.
  return new Promise(resolve => {
    const socket = createConnection(path);
    /** @param {boolean} connected */
    const done = (connected) => { socket.destroy(); resolve(connected); };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(500, () => done(false));
  });
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{run?: typeof exec, listening?: typeof isListening, settle?: () => Promise<unknown>}} [io]
 * @returns {TaskPublisher|null}
 */
export function taskPublisher(env = process.env, { run = exec, listening = isListening, settle = () => delay(550) } = {}) {
  const { HC_TERMINAL_ID: id, HC_TERMINAL_SOCKET: socket } = env;
  if (!id || !/^t[1-9][0-9bcdfghjkmnpqrstvwxyz]*$/.test(id) || !socket || control.test(socket)
    || !(process.platform === "win32" ? /^\\\\\.\\pipe\\.+$/i.test(socket) : isAbsolute(socket))) return null;
  // The terminal id is local to the core that issued it, not to the user's HC_SOCKET.
  const options = { env: { ...env, HC_SOCKET: socket }, timeout: 1_500, windowsHide: true };

  return async (kind, session, owns, current = () => true, stale, onBound) => {
    try {
      if (!current() || !await listening(socket)) return false;
    } catch { return false; }
    let last;
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      try {
        const { stdout } = await run("hc", ["get", id, "--json"], options);
        const terminal = last = JSON.parse(String(stdout));
        if (terminal?.address !== id || terminal.state !== "live") return false;
        const foreground = terminal.foreground;
        if (Number.isSafeInteger(foreground?.pid) && foreground.pid > 0) {
          const owner = await owns(foreground);
          if (!current()) return false;
          if (owner) {
            const identity = owner === true ? { pid: foreground.pid } : owner;
            if (onBound) {
              const label = JSON.parse(terminal.labels?.["powertools.tasks"] ?? "null");
              if (label?.kind !== kind || label.pid !== identity.pid || label.session !== session.session) return false;
              onBound(identity.pid);
              return true;
            }
            // The label is idempotent: a retry after a failed write cannot duplicate it.
            await run("hc", ["label", id, `powertools.tasks=${JSON.stringify({ kind, ...identity, ...session })}`], options);
            return true;
          }
        }
      } catch { /* A failed or timed-out hc call gets the same second attempt. */ }
      // Core samples foreground jobs every 500 ms; a startup hook can beat the first sample.
      if (attempt === 0 && current()) await settle();
    }
    // Not reported: the reporter's own earlier label would show the previous session's list.
    // Removing it needs hc too, so a label stays when hc is unavailable.
    const label = last?.labels?.["powertools.tasks"];
    if (!onBound && stale && label && current()) {
      try { if (stale(JSON.parse(label))) await run("hc", ["label", id, "powertools.tasks="], options); }
      catch { /* Unparsable or not removable: left as it is. */ }
    }
    return false;
  };
}
