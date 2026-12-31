// Pin and unpin at once, as Herdr 0.1.19's sheet-side agents list does (`togglePin()`, `writePin()`):
// the row shows the new state straight away, while the label is written in the background.
//
// A click leaves a request in shared `agents.pendingPins`: { address: { pinned, at, id, accepted? } }.
// Shared, so the row's menu (a popup, another copy) asks the same way as the row's button, every copy
// draws the same, and a request not yet written survives a reload of the mod (or of the app).
// The list on screen writes it (`writePins()` in main.js) with `hc label <address> herdr.pinned=1|`,
// the same core label as `terminal.pin`, with a result it can check: `run()` says nothing. A failed
// write drops the request, and the row shows what the core says again.
//
// The instant look lasts `SHOW_MS`; after that the row shows what the core says, also while a
// write is still running or the label's echo has not come.

import { shared, setShared } from "herdr";

export const KEY = "agents.pendingPins";
export const SHOW_MS = 4000;

export function pending() {
  const v = shared(KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

const shown = (entry, now) => Boolean(entry) && typeof entry.at === "number" && now - entry.at < SHOW_MS;

// The pinned state to draw for an agent.
export function pinnedOf(a, all = pending(), now = Date.now()) {
  const entry = all[a.address];
  return shown(entry, now) ? entry.pinned === true : a.pinned;
}

// The agents as they are to be drawn: each request's pin shown for its first seconds.
export function drawn(list, all = pending(), now = Date.now()) {
  return list.map((a) => {
    const entry = all[a.address];
    return shown(entry, now) && a.pinned !== (entry.pinned === true) ? { ...a, pinned: entry.pinned === true } : a;
  });
}

// When the next instant look runs out (ms since the epoch), or null.
export function nextExpiry(all = pending(), now = Date.now()) {
  const ends = Object.values(all).filter((e) => shown(e, now)).map((e) => e.at + SHOW_MS);
  return ends.length ? Math.min(...ends) : null;
}

// Asks for the other state than the one drawn. A newer request replaces an older one, also one
// whose write is running: the writer writes the newer one next.
export function toggle(a) {
  const now = Date.now();
  const all = pending();
  setShared(KEY, { ...all, [a.address]: { pinned: !pinnedOf(a, all, now), at: now, id: `${now}-${Math.random().toString(36).slice(2, 8)}` } });
}

// Requests that have served: written, and the core's label says so or the look has run out.
// `pinnedNow`: address -> what agents() says now (absent: not listed).
export function served(all, pinnedNow, now = Date.now()) {
  return Object.keys(all).filter((address) => {
    const e = all[address];
    if (!e || typeof e !== "object") return true;
    return e.accepted === true && (pinnedNow.get(address) === (e.pinned === true) || !shown(e, now));
  });
}
