// Idle agents marked unread, kept in shared "agents.unread":
//
//   { address: { left, app?, progress? } }   left: another pane has had the focus since the mark
//
// The list draws a marked idle agent as done, and so does the spaces sidebar. Herdr's own
// status doesn't change, so the tab bar and the sounds still treat it as idle. The list drops a mark once it has
// served; the row's dot, its menu and the key command set and clear it.

import { shared, setShared, agents, terminals } from "herdr";
import { isForegroundShell } from "./task-processes.mjs";

export const KEY = "agents.unread";

export function marks() {
  const m = shared(KEY);
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
}

export const marked = (address) => Boolean(marks()[address]);

// Only an idle agent: a working one will say so itself when it ends.
export function mark(address) {
  const a = agents().find((a) => a.address === address);
  if (a?.status !== "idle" || marked(address)) return;
  const mark = { left: false };
  if (a.app) mark.app = a.app;
  const terminal = terminals().find((t) => t.address === address && t.state === "live");
  if (Number.isSafeInteger(terminal?.turn) && !isForegroundShell(terminal)
      && (terminal.pid != null || terminal.foreground?.pid != null)) {
    mark.progress = { pid: terminal.pid ?? null, foregroundPid: terminal.foreground?.pid ?? null, turn: terminal.turn };
  }
  setShared(KEY, { ...marks(), [address]: mark });
}

export function unmark(address) {
  if (!marked(address)) return;
  const m = { ...marks() };
  delete m[address];
  setShared(KEY, m);
}

export const toggle = (address) => (marked(address) ? unmark(address) : mark(address));
