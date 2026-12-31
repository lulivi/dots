// The glance of the limits: the sidebar widget (props `{ role: "side" }`). A click on it opens
// the dialog.
//
// They never run a collection. Every TICK, while Herdr is the active app, they run the collector's
// limits step (`collect.mjs --limits`): for Claude, the statusline's cache file, a few hundred
// bytes, and limits.json, so the widget believes what the dialog does, a reset of the limit
// too; without node, they read the cache file and its age themselves. For Copilot, its user
// cache's newest reading (copilot-user-cache.json, a few KB), or the dialog's when newer. Every
// SLOW_POLL, one small `sh` (CODEX_READ) prints the last rate_limits lines of the newest Codex
// session file, and without one the dialog's snapshot stands in. Every dashboard collection
// publishes its limits to the widget. Its refresh button reads every agent immediately using the
// same light poll. An agent turned off in Agent Usage settings (usage-agents.js) is not read.
// The limits step also reads independent local quota files, omp's among them (--omp-quotas, which
// the collector runs at most every 5 minutes). Only explicit opt-ins add online Claude, Codex,
// Agy, Copilot or omp quota commands.
//
// Readings carry their account digest (`acct`) for subscriptions.js to merge same-account
// sources. Claude's comes with the limits step. For Codex that step gives only the login and since
// when a session reading is its (`codexLogin`). The dialog's reading has the collection's own.
//
// Each subscription has a row for its most urgent window. The shared footer previews the
// hovered row. The rail keeps every icon and percentage, with the full reading on hover.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { layoutOptions, readTextFile, exec, home, theme, settings, layout, run, checking, shared, setShared, window as app } from "herdr";
import { fromCache, codexLast, codexPick, sampledCodexWeek, widgetRows, limitRows, widgetForecast, levelColor, dur } from "./limits.js";
import * as C from "./controls.js";
import { agentIcon } from "./usage-icon.js";
import { QUOTA_AGENTS, quotaAgentsOn } from "./usage-agents.js";
import { quotaPrefs, beginCheck, beginClaudeCheck, beginCodexCheck, POLL_SOURCES, settingsSources, collectedAt, mergeAgy, codexFiveHour, ompFlags, MISTRAL_LOGIN, logInToMistral } from "./subscriptions.js";
import { WEEK_MS } from "./pace.js";
import { runLocal } from "./local-run.js";
import { sh } from "./sh.js";

const usageOn = () => (shared("powertools.features") ?? layoutOptions()).agent_usage !== false;
const CACHE = () => `${home()}/.claude/statusline/.usage-cache.json`;
// The state lock can take up to 15 s after any online request has finished.
// Mistral can ask twice, with the API key and then with the browser sign-in.
const LIMITS_TIMEOUT = 20_000, ONLINE_TIMEOUT = 35_000, MISTRAL_TIMEOUT = 60_000;
const SNAPSHOT = () => `${home()}/.local/state/herdr-usage/view.json`;
const CODEX_SESSIONS = () => `${home()}/.codex/sessions`;
const SIDE_ID = "usage-side", SIDE_H = 62, SIDE_H3 = 84, MAX_ROWS = 6;
const AUTO_HEIGHT = "usage-side.autoHeight";
const heightFor = rows => rows < 3 ? SIDE_H : SIDE_H3 + (Math.min(MAX_ROWS, rows) - 3) * 20;
export const DASHBOARD_LIMITS = "agent-usage.limits";
const TICK = 60_000;
const SLOW_POLL = 5 * 60_000;
const LOGIN_WAIT = 10 * 60_000;
// The newest Codex session file of the last two day folders (<year>/<month>/<day>), and the last
// lines of its tail with a reading (codexLast picks the newest that is no copy). The folder is the
// script's argument, never part of its text.
const CODEX_READ = `cd "$1" 2>/dev/null || exit 0
set --
for d in $(ls -d [0-9]*/[0-9]*/[0-9]* 2>/dev/null | sort | tail -n 2); do
  for f in "$d"/*.jsonl; do [ -f "$f" ] && set -- "$@" "$f"; done
done
[ $# -gt 0 ] || exit 0
f=$(ls -1t "$@" | head -n 1)
tail -c 524288 "$f" | grep '"rate_limits":{' | tail -n 8`;
const MONO = () => settings()?.font_family ?? "JetBrains Mono";
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const f = find(child, id); if (f) return f; }
  return null;
}
// The sidebar's rail goes by its width, as in spaces-sidebar.
const sidebarWidth = () => find(layout(), "sidebar")?.size?.px ?? Infinity;
// The least width of a rail in which "Log in" stands beside its icon.
const RAIL_ONE_LINE = 72;

function snapshotCodex(s) {
  const w = s?.weeks?.codex;
  const lx = s?.codex;
  const shorts = [lx?.primary, lx?.secondary]
    .filter(x => x?.pct != null && x.resets && x.windowMinutes > 0 && x.windowMinutes < 10080)
    .map(x => ({ pct: x.pct, resets: x.resets, windowMs: x.windowMinutes * 60_000 }));
  return {
    at: lx?.at ?? null,
    week: w?.end || w?.stale ? { pct: w.pct ?? null, resets: w.end ?? w.stale, windowMs: WEEK_MS, samples: w.samples ?? [], at: w.at } : null,
    shorts, short: shorts[0] ?? null, ...(s?.acct?.codex && { acct: s.acct.codex }),
  };
}

// Keep a dated unlimited Copilot reading so it can retire an older finite one.
function snapshotMonth(w) {
  if (!w || w.at == null) return null;
  if (w.none && !w.stale && !w.week && !w.free && !w.unlimited && w.entitlement !== 0) return null;
  return { at: w.at, cacheMachine: w.cacheMachine, cacheKey: w.cacheKey, pct: w.pct ?? null, resets: w.end ?? w.stale ?? null, start: w.start ?? null,
    entitlement: w.entitlement ?? null, unlimited: w.unlimited === true, ...(w.free && { free: w.free }), ...(w.week && { week: w.week }) };
}

function snapshotWeek(w) {
  return w?.at != null ? { at: w.at, shortAt: w.shortAt, weekMachine: w.weekMachine, shortMachine: w.shortMachine, pct: w.pct ?? null, resets: w.end ?? w.stale ?? null, samples: w.samples ?? [], fiveHour: w.fiveHour ?? null } : null;
}

function snapshotAgy(groups) {
  if (!groups) return null;
  const entries = [];
  for (const [key, w] of Object.entries(groups)) {
    if (!w?.label || w.at == null) continue;
    const { pct, resets, samples, ...other } = snapshotWeek(w);
    entries.push([key, { ...other, label: w.label, week: resets ? { pct, resets, samples } : null }]);
  }
  return entries.length ? Object.fromEntries(entries) : null;
}

function compactQuotas(files) {
  // Shared state is read on every draw. Keep the recent burst samples but leave full
  // weekly trails and previous windows in the dialog.
  return (files ?? []).map(({ weeks, week, ...q }) => {
    if (week) q.week = { pct: week.pct, resets: week.resets, samples: week.samples ?? [] };
    return q;
  });
}

function snapshotLimits(s) {
  const quotas = compactQuotas(s.quotas);
  const claude = snapshotWeek(s.weeks.claude);
  if (claude && s.acct?.claude) {
    claude.acct = s.acct.claude;
    if (s.acct.claudePlan) claude.plan = s.acct.claudePlan;
  }
  return { at: s.at, agents: s.agents, scanAt: s.scanAt, cacheAt: s.cacheAt, claude, codex: snapshotCodex(s),
    copilot: snapshotMonth(s.weeks.copilot), mistral: snapshotMonth(s.weeks.mistral), agy: snapshotAgy(s.weeks.agy), quotas, quotasAt: s.quotasAt, online: s.online ?? [] };
}

export function publishLimits(s) {
  const previous = shared(DASHBOARD_LIMITS);
  if ((previous?.at ?? 0) >= s.at) return;
  const limits = snapshotLimits(s);
  if ((previous?.quotasAt ?? 0) > (limits.quotasAt ?? s.at)) {
    limits.quotas = previous.quotas;
    limits.quotasAt = previous.quotasAt;
  }
  if ((previous?.cacheAt ?? 0) > (limits.cacheAt ?? 0) && !previous.copilot?.cacheMachine && !limits.copilot?.cacheMachine) {
    limits.copilot = previous.copilot;
    limits.cacheAt = previous.cacheAt;
  }
  // Keep the last reading across off/on, including limits collected on other machines.
  limits.readAt = {};
  for (const { id } of QUOTA_AGENTS) {
    const read = s.agents.includes(id);
    limits.readAt[id] = read ? s.at : previous ? collectedAt(previous, id) : 0;
    if (!read) limits[id] = previous?.[id] ?? null;
  }
  setShared(DASHBOARD_LIMITS, limits);
}

export default class Glance {
  init(cx, role, { onStart, hasDialog } = {}) {
    this.role = role;
    this.onStart = onStart;
    this.hasDialog = hasDialog;
    this.reading = null;   // Claude's limits and the time of their reading
    this.claudeAt = 0;     // the poll that settled on this computer's own; 0: the collection's
    this.codex = null;     // { week, short }: the session file's or the snapshot's, by codexPick
    this.codexKeep = {}; // codexPick's held readings and resets, keyed by "week" or duration in ms
    this.codexAt = 0;
    this.copilot = null;   // its month: the limits step's or the snapshot's, the newer
    this.mistral = null;
    this.mistralAt = 0;
    this.agy = null;
    this.agyAt = 0;
    this.claudeOnlineAt = 0;
    this.codexOnlineAt = 0;
    this.copilotOnlineAt = 0;
    this.online = [];
    this.quotas = [];
    this.prefs = quotaPrefs(shared);
    this.dashboardAt = 0;
    this.restored = false; // whether the last poll's saved sources were looked at
    this.enabled = quotaAgentsOn(shared);
    this.pollId = 0;
    this.refreshing = null;
    this.sig = null;
    this.hoverAgent = null;
    this.shown = null;     // what render() draws: one forecast per agent with a reading
    if (!checking()) this.start(cx);
  }

  start(cx) {
    if (this.timer || !usageOn()) return;
    this.onStart?.();
    this.timer = cx.timer.every(TICK, (cx) => {
      // The hidden widget can miss the redraw that switched it off.
      if (!usageOn()) return this.stop();
      if (app()?.active === false || this.inFlight) return;
      cx.spawn(async (cx) => this.look(cx, false));
    });
    cx.spawn(async cx => this.look(cx, true));
  }

  stop() {
    this.timer?.cancel();
    this.timer = null;
    this.pollId++;
    this.inFlight = null;
    this.refreshing = null;
  }

  // The sidebar and Settings use the same winner when a full scan overlaps
  // a local poll. An empty successful scan counts, a failed one does not.
  // `codex`: the Codex reading this poll shows ({ at, reading }), undefined when it settled none.
  // `claude`: the same for Claude, with a null reading when the collection's is shown.
  publishSources(doc, now, onlineCopilot, codex, claude) {
    const next = { ...shared(POLL_SOURCES) };
    const at = doc?.quotasAt ?? doc?.at ?? now;
    if (doc && at >= (next.quotasAt ?? 0)) {
      next.quotasAt = at;
      next.quotas = compactQuotas(doc.quotas);
    }
    const cacheAt = doc?.cacheAt ?? now;
    if (doc?.limits?.copilot !== undefined && cacheAt >= (next.cacheAt ?? 0) && this.enabled.includes("copilot")) {
      next.cacheAt = cacheAt;
      next.copilot = doc.limits.copilot;
    }
    // Claude's and Codex's readings are the sidebar's own, also without a collector reply. Settings
    // names the account of the row that is shown, not the last collection's.
    if (claude && claude.at >= (next.claudeAt ?? 0)) {
      next.claudeAt = claude.at;
      next.claude = claude.reading;
    }
    // `at` is when it was settled, as for this.codexAt: a poll that didn't read Codex again must
    // not pass an older reading for newer than a collection's.
    if (codex && codex.at >= (next.codexAt ?? 0)) {
      next.codexAt = codex.at;
      next.codex = codex.reading;
    }
    if (onlineCopilot && now >= (next.onlineAt ?? 0)) {
      this.copilotOnlineAt = next.onlineAt = now;
      const cli = doc?.limits?.copilotOnline;
      next.cli = cli ? { ...cli, machine: null } : null;
    }
    const mistral = doc?.limits?.mistral;
    if (mistral?.at > (next.mistral?.at ?? 0) && quotaPrefs(shared).mistralOnline) {
      next.mistral = { at: mistral.at, ...mistral.month, ...(mistral.week && { week: mistral.week }) };
    }
    if (doc || onlineCopilot || codex || claude) setShared(POLL_SOURCES, next);
    this.syncSources(settingsSources(shared));
  }

  syncSources(update) {
    this.quotas = update.quotas ?? [];
    this.copilot = update.copilot ?? null;
    if (this.prefs.mistralOnline && update.mistral?.at > (this.mistral?.at ?? 0)) {
      this.mistral = update.mistral;
      this.mistralAt = Math.max(this.mistralAt, Math.min(update.mistral.at, Date.now()));
    }
    this.online = this.prefs.copilotOnline ? update.online ?? [] : [];
  }

  acceptAgy(reading, now) {
    if (!reading) return;
    this.agy = mergeAgy(this.agy, reading, now);
    // Only an observation that won its window can postpone a local poll.
    let observed = 0;
    for (const [key, incoming] of Object.entries(reading)) {
      const r = this.agy[key];
      if (r?.week && r.week === incoming.week) observed = Math.max(observed, r.at);
      if (r?.fiveHour && r.fiveHour === incoming.fiveHour) observed = Math.max(observed, r.shortAt);
    }
    return observed;
  }

  // After a restart the last poll's saved sources stand until this widget has polled itself, also
  // without a dashboard collection (Simple mode): Settings shows them, by the same rule.
  restorePoll() {
    this.restored = true;
    const poll = shared(POLL_SOURCES);
    if (!poll) return false;
    const collected = shared(DASHBOARD_LIMITS) ?? {};
    const saved = id => poll[id] && poll[id + "At"] >= collectedAt(collected, id);
    if (saved("claude")) {
      this.reading = poll.claude;
      this.claudeAt = poll.claudeAt;
    }
    if (saved("codex")) {
      this.codex = poll.codex;
      this.codexAt = poll.codexAt;
    }
    this.syncSources(settingsSources(shared));
    return true;
  }

  syncDashboard(now) {
    const restored = !this.restored && this.restorePoll();
    const update = shared(DASHBOARD_LIMITS);
    if (!update || update.at <= this.dashboardAt) return restored && this.updateShown(now);
    this.dashboardAt = update.at;
    // A poll that read Claude or Codex after this collection did, and settled first, stands:
    // settingsSources() has the same rule, so Settings names the account of the row shown here.
    const read = id => !update.agents || update.agents.includes(id);
    if (!this.reading || (read("claude") && update.at > this.claudeAt)) this.reading = update.claude;
    if (!this.codex || (read("codex") && update.at > this.codexAt)) {
      this.codex = update.codex;
      this.codexAt = update.at;
    }
    if (this.prefs.online && update.agy) {
      const observed = this.acceptAgy(update.agy, now);
      if (observed) this.agyAt = Math.max(this.agyAt, Math.min(observed, update.at));
    }
    this.syncSources(settingsSources(shared));
    return this.updateShown(now);
  }

  async look(cx, force, manual = false) {
    if (!usageOn() || (manual && this.inFlight)) return;
    const id = ++this.pollId;
    if (manual) {
      this.refreshing = id; // Only this manual poll may end its spinner.
      cx.notify();
    }
    this.inFlight = id;
    const now = Date.now();
    if (this.syncDashboard(now)) cx.notify();
    const dashboardAt = this.dashboardAt;
    try {
      const checkCodex = force || now - this.codexAt >= SLOW_POLL;
      const enabled = quotaAgentsOn(shared);
      const on = (id) => enabled.includes(id);
      const active = manual || app()?.active !== false;
      const onlineClaude = active && on("claude") && this.prefs.claudeOnline && (manual || now - this.claudeOnlineAt >= SLOW_POLL);
      if (onlineClaude) this.claudeOnlineAt = now;
      const checkAgy = active && on("agy") && this.prefs.online && (manual || now - this.agyAt >= SLOW_POLL);
      const onlineCopilot = active && on("copilot") && this.prefs.copilotOnline && (manual || now - this.copilotOnlineAt >= SLOW_POLL);
      // Local quota files work even when all agents are disabled. They share the Node poll.
      const onlineCodex = active && on("codex") && this.prefs.codexOnline && (manual || now - this.codexOnlineAt >= SLOW_POLL);
      if (onlineCodex) this.codexOnlineAt = now;
      const onlineMistral = active && on("mistral") && this.prefs.mistralOnline && (manual || this.waitsForLogin(now) || now - this.mistralAt >= SLOW_POLL);
      if (onlineMistral) this.mistralAt = now;
      // Codex's session file is read before the limits step reads the login (codexLogin): every
      // reading in it is then older than that login, and one from before a switch to it is left out.
      const tail = on("codex") && checkCodex ? this.readCodexFile() : null;
      const limits = () => this.readLimits(on, onlineCopilot, onlineCodex, onlineClaude, onlineMistral, active);
      const step = tail ? tail.then(limits) : limits();
      const [doc, local, codex, agy] = await Promise.all([
        step,
        on("claude") ? step.then((d) => usageOn() && id === this.pollId ? this.readClaude(d?.limits) : null) : null,
        !on("codex") ? null : checkCodex ? Promise.all([tail, step]).then(([file, d]) => this.readCodex(id, file, d?.codexLogin)) : this.codex,
        checkAgy ? this.readAgy() : this.agy,
      ]);
      if (!usageOn()) return this.stop();
      if (this.syncDashboard(Date.now())) cx.notify();
      // A dashboard collection or a manual refresh can finish while a poll is in flight.
      if (id !== this.pollId) return;
      if (checkAgy && quotaPrefs(shared).online && quotaAgentsOn(shared).includes("agy")) {
        this.acceptAgy(agy, Date.now());
        this.agyAt = Math.max(this.agyAt, now);
      }
      const sources = quotaPrefs(shared);
      this.prefs.claudeSources = sources.claudeSources;
      this.prefs.codexSources = sources.codexSources;
      this.prefs.mistralSignedOut = sources.mistralSignedOut;
      const collected = shared(DASHBOARD_LIMITS)?.claude;
      // The limits step's reading is the newest of the collector's rule: it stands. Read from the
      // file alone, the local stat only has whole seconds: keep the collected peak for the same week
      // of the same account. Else the collection's is shown, which may be a connected machine's.
      let own = null;
      if (local?.checked) own = local;
      else if (local && (local.at == null || local.at + 999 >= (collected?.at ?? 0))) {
        if (local.resets && local.resets === collected?.resets && local.acct === collected.acct && local.plan === collected.plan) local.pct = Math.max(local.pct, collected.pct);
        own = local;
      }
      // A dashboard collection published meanwhile has the newer readings.
      const settled = dashboardAt === this.dashboardAt;
      this.publishSources(doc, now, onlineCopilot,
        on("codex") && settled ? { at: checkCodex ? now : this.codexAt, reading: codex } : undefined,
        on("claude") && settled ? { at: now, reading: own } : undefined);
      if (dashboardAt !== this.dashboardAt) {
        if (this.updateShown(Date.now())) cx.notify();
        return;
      }
      if (on("claude")) {
        this.reading = own ?? collected ?? null;
        this.claudeAt = own ? now : 0;
      }
      if (on("codex")) {
        this.codex = codex;
        if (checkCodex) this.codexAt = now;
      }
      if (this.updateShown(Date.now())) cx.notify();
      // Without a collector reply, wake both views after applying the local fallbacks,
      // including changes to windows that aren't the sidebar's most urgent one.
      if (!doc && !onlineCopilot && this.hasDialog?.()) {
        setShared(POLL_SOURCES, { ...shared(POLL_SOURCES), fallbackAt: now });
      }
    } finally {
      if (this.inFlight === id) this.inFlight = null;
      if (manual && this.refreshing === id) {
        this.refreshing = null;
        cx.notify();
      }
    }
  }

  rows(now, prefs, makeRows = widgetRows, enabled = this.enabled) {
    const on = (id) => enabled.includes(id);
    return makeRows(on("claude") ? this.reading : null, on("codex") ? this.codex : null, now, on("copilot") ? this.copilot : null,
      on("agy") && prefs.online ? this.agy : null, this.quotas, prefs, on("copilot") ? this.online : [], on("mistral") ? this.mistral : null);
  }

  updateShown(now) {
    let shown = this.rows(now, this.prefs);
    // A saved reading must not hide that the checks have stopped.
    if (this.prefs.mistralSignedOut) shown = [...shown.filter(x => x.agent !== "mistral"), { agent: "mistral", label: "Mistral", login: true }];
    this.allHidden = !shown.length && Object.keys(this.prefs.hidden).length > 0 && this.rows(now, { ...this.prefs, showHidden: true }).length > 0;
    const sig = JSON.stringify([shown, this.allHidden]);
    if (sig === this.sig) return false;
    this.sig = sig;
    this.shown = shown;
    return true;
  }

  // Every tick until the sign-in is there, for the first minutes after it was started.
  waitsForLogin(now) {
    return this.prefs.mistralSignedOut && now - (shared(MISTRAL_LOGIN) ?? 0) < LOGIN_WAIT;
  }

  // The collector's limits step. Keep the previous local files on failure (e.g. no Node).
  // `active`: whether this poll may go online. omp's recorded limits are read either way.
  async readLimits(on, onlineCopilot, onlineCodex, onlineClaude, onlineMistral, active) {
    let finish, finishClaude, finishCodex, finishMistral, doc;
    try {
      const flags = ["claude", "codex", "copilot"].filter((a) => !on(a)).map((a) => `--no-${a}`);
      const prefs = quotaPrefs(shared);
      if (onlineClaude && prefs.claudeOnline) {
        flags.push("--claude-quota-network");
        finishClaude = beginClaudeCheck(shared, setShared);
      }
      if (onlineCopilot && on("copilot") && quotaPrefs(shared).copilotOnline) {
        flags.push("--copilot-quota-network");
        finish = beginCheck(shared, setShared, "copilot");
      }
      if (onlineCodex && quotaPrefs(shared).codexOnline) {
        flags.push("--codex-quota-network");
        finishCodex = beginCodexCheck(shared, setShared);
      }
      if (onlineMistral && quotaPrefs(shared).mistralOnline) {
        flags.push("--mistral-quota-network");
        finishMistral = beginCheck(shared, setShared, "mistral");
      }
      flags.push(...ompFlags({ ...prefs, ompNetwork: prefs.ompNetwork && active }));
      // omp is a child of the collector, bounded like the online checks.
      const r = await runLocal(["--limits", ...flags], finishMistral ? MISTRAL_TIMEOUT
        : onlineCopilot || onlineCodex || onlineClaude || prefs.ompQuotas ? ONLINE_TIMEOUT : LIMITS_TIMEOUT);
      if (r.code === 0) doc = JSON.parse(r.stdout);
    } catch {} finally {
      if (usageOn()) {
        finish?.(doc?.limits?.copilotOnline);
        finishClaude?.(doc?.limits?.claudeOnline);
        finishCodex?.(doc?.limits);
        finishMistral?.(doc?.limits?.mistral, doc?.limits?.mistralSignedOut);
      }
    }
    return doc;
  }

  // Claude's reading: the collector's limits step, else the cache file alone (the highest of the
  // window, fromCache).
  async readClaude(limits) {
    try {
      const c = limits?.claude;
      if (c === null) return null;
      if (c && typeof c === "object") {
        const w = c.week;
        return w || c.fiveHour ? { pct: w?.pct ?? null, resets: w?.resets ?? null, samples: w?.samples ?? [], fiveHour: c.fiveHour ?? null, at: c.at ?? null,
          ...(typeof c.acct === "string" && { acct: c.acct, ...(typeof c.plan === "string" && { plan: c.plan }) }), checked: true } : null;
      }
    } catch {}
    let reading, at = null;
    try { reading = fromCache(await readTextFile(CACHE())); } catch {}
    if (!reading || !usageOn()) return null;
    try {
      const mac = app()?.platform !== "linux";
      const r = await exec("stat", mac ? ["-f", "%m", CACHE()] : ["-c", "%Y", CACHE()], { timeout: 5000 });
      const s = Number(r.stdout.trim());
      if (r.code === 0 && Number.isFinite(s)) at = s * 1000;
    } catch {}
    return { ...reading, at };
  }

  // The newest session file's reading (codexLast), or null.
  async readCodexFile() {
    try {
      const r = await sh(["-c", CODEX_READ, "sh", CODEX_SESSIONS()], { timeout: 5000 });
      if (r.code === 0 && r.stdout.trim()) return codexLast(r.stdout);
    } catch {}
    return null;
  }

  // Codex's reading: the session file's (`file`, read before `login`) or the snapshot's, per window
  // kind (codexPick). `login`: the limits step's `codexLogin` ({ acct, since }), the collector's rule
  // for whose a session reading is: one from before `since` is the account's before and is left
  // out, a later one is the login's. Without it (no limits step) the file's reading names no
  // account. The snapshot's has the collection's own. Readings of two known accounts never combine:
  // the newer stands, and what was kept between polls of the other goes.
  async readCodex(id, file, login) {
    let snap = shared(DASHBOARD_LIMITS)?.codex ?? null;
    if (!usageOn()) return null;
    if (!snap) {
      try { snap = snapshotCodex(JSON.parse(await readTextFile(SNAPSHOT()) ?? "null")); } catch {}
    }
    if (!usageOn() || id !== this.pollId) return null;
    if (file && login?.since != null && !(file.at >= login.since)) file = null;
    const fileAcct = file && typeof login?.acct === "string" ? login.acct : null;
    const differ = (x, y) => Boolean(x && y && x !== y);
    if (file && snap && differ(fileAcct, snap.acct)) {
      if ((file.at ?? 0) >= (snap.at ?? 0)) snap = null;
      else file = null;
    }
    const acct = (file?.week || file?.short ? fileAcct : null) ?? snap?.acct ?? null;
    if (acct && this.codexKeepAcct !== acct) {
      this.codexKeep = {};
      this.codexKeepAcct = acct;
    }
    const prev = this.codex && !differ(this.codex.acct, acct) ? this.codex : null;
    if (!file?.week && !file?.short && (!snap?.at || prev?.week?.at > snap.at)) return prev;
    const from = {};
    const pick = (k, a, b) => {
      const x = codexPick(a && { at: file.at, r: a }, b && { at: snap.at, r: b }, this.codexKeep[k]);
      this.codexKeep[k] = x.keep;
      from[k] = x.r && x.r === a ? fileAcct : snap?.acct ?? null;
      if (x.r?.pct == null) return x.r;
      const at = x.r === a ? file.at : snap?.at;
      if (k !== "week") return { ...x.r, at };
      return sampledCodexWeek(x.r, at, [snap?.week, prev?.week], x.keep?.cut);
    };
    const byDuration = r => {
      const shorts = r?.shorts ?? (r?.short ? [r.short] : []);
      const result = new Map(shorts.map(x => [x.windowMs, x]));
      const five = codexFiveHour(shorts, Date.now());
      if (five) result.set(five.windowMs, five);
      return result;
    };
    const a = byDuration(file), b = byDuration(snap);
    const shorts = [...new Set([...a.keys(), ...b.keys()])].map(ms => pick(ms, a.get(ms), b.get(ms))).filter(Boolean);
    const week = pick("week", file?.week, snap?.week);
    // The reading's account is that of the sources its running windows came from, and none when they
    // differ: without a login, the file's window beside the snapshot's could be another account's,
    // under its name. With no window running: the week's, else the first short window's.
    const now = Date.now(), running = x => x?.pct != null && x.resets > now;
    const live = [...(running(week) ? [from.week] : []), ...shorts.filter(running).map(x => from[x.windowMs])];
    const named = live.length ? (live.every(a => a === live[0]) ? live[0] : null)
      : week ? from.week : shorts.length ? from[shorts[0].windowMs] : null;
    return { week, shorts, short: shorts[0] ?? null, ...(named && { acct: named }) };
  }

  // A transient failure leaves the last known reading with its original timestamp.
  async readAgy() {
    if (!this.enabled.includes("agy") || !quotaPrefs(shared).online) return null;
    const finish = beginCheck(shared, setShared, "agy");
    let reading;
    try {
      const r = await runLocal(["--agy-limits", "--agy-quota-network"], ONLINE_TIMEOUT);
      const a = r.code === 0 ? JSON.parse(r.stdout)?.limits?.agy : null;
      if (a) reading = a;
    } catch {} finally { if (usageOn()) finish(reading); }
    if (!usageOn()) return null;
    if (reading) return reading;
    if (this.agy) return this.agy;
    try { return snapshotAgy(JSON.parse(await readTextFile(SNAPSHOT()))?.weeks?.agy); } catch { return null; }
  }

  // Retain user heights. Besides the original 62/84 px presets, only resize from a height
  // the widget set itself (including a size restored across an app restart).
  fitBlock(rows) {
    const px = find(layout(), SIDE_ID)?.size?.px;
    const want = heightFor(rows);
    if (px == null || px === want) return;
    if (px !== SIDE_H && px !== SIDE_H3 && String(px) !== localStorage.getItem(AUTO_HEIGHT)) return;
    try {
      run("layout.resize", { id: SIDE_ID, px: want });
      if (want > SIDE_H3) localStorage.setItem(AUTO_HEIGHT, String(want));
      else localStorage.removeItem(AUTO_HEIGHT);
    } catch {}
  }

  follow(cx) {
    const on = usageOn();
    const restarting = !checking() && on && !this.timer;
    if (restarting || (!on && this.timer)) cx.spawn(async cx => {
      await cx.sleep(0);
      if (usageOn()) this.start(cx);
      else this.stop();
    });
    if (!on) return false;
    const now = Date.now();
    this.syncDashboard(now);
    const enabled = quotaAgentsOn(shared);
    const prefs = quotaPrefs(shared);
    const repoll = this.enabled.join() !== enabled.join() || this.prefs.online !== prefs.online || this.prefs.copilotOnline !== prefs.copilotOnline ||
      this.prefs.codexOnline !== prefs.codexOnline || this.prefs.claudeOnline !== prefs.claudeOnline ||
      this.prefs.mistralOnline !== prefs.mistralOnline ||
      this.prefs.ompQuotas !== prefs.ompQuotas || this.prefs.ompNetwork !== prefs.ompNetwork;
    if (repoll || JSON.stringify(this.prefs) !== JSON.stringify(prefs)) {
      this.enabled = enabled;
      this.prefs = prefs;
      if (!prefs.claudeOnline) this.claudeOnlineAt = 0;
      if (!prefs.codexOnline) this.codexOnlineAt = 0;
      if (!prefs.online) this.agy = null;
      if (!prefs.mistralOnline) {
        this.mistral = null;
        this.mistralAt = 0;
      }
      if (!prefs.online || !enabled.includes("agy")) this.agyAt = 0;
      if (!prefs.copilotOnline || !enabled.includes("copilot")) {
        this.copilotOnlineAt = 0;
        this.online = [];
      }
      this.updateShown(now);
    }
    if (repoll && !restarting) {
      const id = ++this.pollId;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        if (id === this.pollId) await this.look(cx, true);
      });
    }
    return true;
  }

  compactRows(now) {
    // A hidden sidebar can miss a settings redraw. Respect the current
    // switches and aliases without scheduling tasks under a borrowed view.
    return this.rows(now, quotaPrefs(shared), limitRows, quotaAgentsOn(shared));
  }

  render(cx) {
    if (!this.follow(cx)) return div().size_0();
    const rows = this.shown ?? [];
    if (this.rowCount !== rows.length && !checking()) {
      this.rowCount = rows.length;
      cx.spawn(async (cx) => { await cx.sleep(0); if (usageOn()) this.fitBlock(this.rowCount); });
    }
    const t = theme(), width = sidebarWidth();
    return width < 160
      ? v_flex().size_full().items_center().pb(2).child(this.rail(t, rows)).child(this.refreshButton(t))
      : this.side(t, rows, width);
  }

  open() { run("mod.open", { name: "agent-usage" }); }

  refreshButton(t) {
    const busy = Boolean(this.refreshing);
    return C.icon(t, "usage-refresh", "mods/agent-usage/refresh.svg", busy ? "Refreshing usage" : "Refresh usage", (cx) => {
      if (!this.inFlight) cx.spawn(async (cx) => this.look(cx, true, true));
    }, { place: "row", spin: busy, still: busy }).text_color(t.dim);
  }

  // The widget itself opens the dialog on a click.
  logIn(cx) {
    cx.stop_propagation();
    logInToMistral(run, setShared, home());
  }

  // In the narrowest rail (44 px) the button has less padding, or its ends would be cut.
  loginButton(t) {
    const b = C.button(t, "usage-mistral-login", "Log in", (cx) => this.logIn(cx), { kind: "primary", place: "panel", name: "Log in to Mistral" }).h(20);
    return sidebarWidth() < RAIL_ONE_LINE ? b.px(4) : b;
  }

  track(t, x, h, tickH) {
    const color = x.old ? t.dim : levelColor(x.level, t);
    return div().relative().w_full().h(h).flex_none().rounded(h / 2).bg(t.border)
      .child(div().absolute().left(0).top(0).h_full().w(`${Math.max(0, Math.min(100, x.pct))}%`).rounded(h / 2).bg(color))
      .when(tickH > 0, (d) => d.child(div().absolute().left(`${Math.max(0, Math.min(100, x.even))}%`).top((h - tickH) / 2).w(2).h(tickH).ml(-1).bg(x.old ? t.dim : t.foreground)));
  }

  tip(x) {
    if (x.login) return "Mistral Vibe is signed out on this computer. Log in to see its limit.";
    if (x.reset) return `${x.label} · Awaiting reading since the reset`;
    const reading = x.old && x.level !== "out" ? x.words : `${x.pct}% used · ${x.words}`;
    const source = x.source && !x.label.split(" · ").includes(x.source) ? ` · ${x.source}` : "";
    const age = x.at ? ` · read ${dur(Math.max(0, Date.now() - x.at))} ago` : "";
    return `${x.label}${x.weekly ? " week" : x.month ? " month" : ""} · ${reading}${x.rate ? ` · last hour ${x.rate}` : ""}${source}${age}`;
  }

  scrollRows(rows) {
    return rows.length > MAX_ROWS || (find(layout(), SIDE_ID)?.size?.px ?? Infinity) < heightFor(rows.length);
  }

  side(t, rows, width) {
    // The part that lights up is as wide as a space's row, and its content starts and ends where a row's does.
    const block = (inner) => v_flex().size_full().px(8).child(inner);
    const el = v_flex().id("usage-side").size_full().px(8).rounded(7).justify_center().gap(4).cursor_pointer()
      .hover((st) => st.bg(t.hover)).on_click(() => this.open());
    // The icon in the button ends on that line, not the button's box.
    const refresh = this.refreshButton(t).mr(-4);
    if (!rows.length) return block(el.child(h_flex().items_center()
      .child(div().flex_1().text_size(12).text_color(t.dim).child(this.allHidden ? "Limits hidden" : "No reading yet"))
      .child(refresh)));

    const preview = (row, x) => row.id(`usage-row-${x.agent}`)
      .when(width < 250 || x.agent === "mistral" || Boolean(x.source) || x.agent.startsWith("q:") || x.agent.startsWith("agy:"), (d) => d.tooltip(this.tip(x)))
      .on_hover((over, cx) => {
        if (!over && this.hoverAgent !== x.agent) return;
        this.hoverAgent = over ? x.agent : null;
        cx.notify();
      });
    if (rows.length === 1) {
      const x = rows[0];
      const row = preview(v_flex().gap(4), x);
      row.child(h_flex().gap(5).items_center()
        .child(agentIcon(x.agent, 12))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(x.old ? t.dim : t.muted).child(x.weekly ? `${x.label} week` : x.month ? `${x.label} month` : x.label))
        .when(Boolean(x.login), (d) => d.child(this.loginButton(t)))
        .when(!x.reset && !x.login, (d) => d.child(div().text_size(12).font_semibold().text_color(x.old ? t.dim : t.foreground).child(`${x.pct}%`))));
      if (!x.reset && !x.login) row.child(this.track(t, x, 4, 8));
      el.child(row);
    } else {
      // With a "Log in" row the block still fits in SIDE_H.
      el.gap(rows.some((x) => x.login) ? 4 : 5);
      // The names' column is as wide as the longest name ("Copilot Chat"), up to 45% of the row,
      // and the bars start a clear gap after it.
      const longest = Math.max(...rows.map((x) => x.label.length));
      const nameW = Math.min(Math.round((width - 32) * 0.45), Math.max(width < 210 ? 62 : 74, 17 + Math.ceil(longest * 11.5 * 0.56)));
      const list = this.scrollRows(rows) ? v_flex().id("usage-scroll").flex_1().min_h(0).gap(5).overflow_y_scroll() : el;
      for (const x of rows) {
        const row = preview(h_flex().h(x.login ? 20 : 13).flex_none().gap(width < 210 ? 6 : 10).items_center(), x);
        row.child(h_flex().w(nameW).flex_none().gap(5).items_center()
          .child(agentIcon(x.agent, 12))
          .child(div().min_w(0).truncate().text_size(11.5).text_color(x.old ? t.dim : t.muted).child(x.label)))
          .when(Boolean(x.reset), (d) => d.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(x.words)))
          .when(Boolean(x.login), (d) => d.child(div().flex_1()).child(this.loginButton(t)))
          .when(!x.reset && !x.login, (d) => d.child(div().flex_1().min_w(0).child(this.track(t, x, 4, 8)))
            .child(div().w(32).flex_none().text_right().whitespace_nowrap().text_size(12).font_semibold().text_color(x.old ? t.dim : t.foreground).child(`${x.pct}%`)));
        list.child(row);
      }
      if (list !== el) el.child(list);
    }

    const read = rows.filter((r) => !r.login);
    const x = widgetForecast(read, this.hoverAgent);
    const footer = h_flex().id("usage-forecast").gap(6).items_center().text_size(11.5);
    if (x) {
      const color = x.old ? t.dim : x.level === "ok" ? t.muted : levelColor(x.level, t);
      footer.tooltip(x.agent ? this.tip(x) : read.map((r) => this.tip(r)).join("\n"));
      if (x.agent) footer.child(agentIcon(x.agent, 12));
      footer.child(div().flex_1().min_w(0).truncate().text_color(color).child(x.words));
      if (x.rate && width >= 250) footer.child(div().flex_none().text_size(12).text_color(t.muted).child(x.rate));
    } else {
      footer.child(div().flex_1());
    }
    return block(el.child(footer.child(refresh)));
  }

  rail(t, rows) {
    const el = v_flex().id("usage-rail").flex_1().min_h(0).w_full().rounded(6).items_center().gap(2).cursor_pointer()
      .hover((st) => st.bg(t.hover)).on_click(() => this.open());
    // In the narrowest rail "Log in" stands under its icon, and that leaves too little room for another row.
    const tall = sidebarWidth() < RAIL_ONE_LINE && rows.length > 1 && rows.some((x) => x.login);
    if (tall || this.scrollRows(rows)) el.overflow_y_scroll();
    else el.justify_center();
    if (!rows.length) return el.tooltip(this.allHidden ? "Limits hidden" : "No reading yet").child(div().text_size(11.5).text_color(t.dim).child("—"));
    for (const x of rows) {
      if (x.login) {
        el.child(h_flex().id("usage-rail-login").w_full().flex_none().flex_wrap().items_center().justify_center().gap(2).tooltip(this.tip(x))
          .child(agentIcon(x.agent, 10)).child(this.loginButton(t)));
        continue;
      }
      el.child(v_flex().id(`usage-rail-${x.agent}`).flex_none().items_center().tooltip(this.tip(x))
        .child(h_flex().gap(2).items_center().h(14)
          .child(agentIcon(x.agent, 10))
          .child(div().font_family(MONO()).text_size(10.5).font_semibold().text_color(x.old ? t.dim : levelColor(x.level, t)).child(x.reset ? "—" : `${x.pct}%`)))
        .when(!x.reset, (d) => d.child(div().w(28).child(this.track(t, x, 2, 0)))));
    }
    return el;
  }
}
