// A subscription can be reported by several apps. A source joins another only by the owner's
// link or by the same account digest (`acct`), never by a guess. Never add account percentages together.
import { agentOn, CLAUDE_QUOTA_NETWORK, MISTRAL_QUOTA_NETWORK, CODEX_QUOTA_NETWORK, AGY_QUOTA_NETWORK, COPILOT_QUOTA_NETWORK, OMP_QUOTAS, OMP_QUOTA_NETWORK, ACCOUNT_NAMES, agentOf, QUOTA_AGENTS } from "./usage-agents.js";
import { readSchedule } from "./forecast-schedule.js";
import { project, machine } from "./alias.js";

export const HIDDEN_QUOTAS = "agent-usage.hiddenQuotas";
export const QUOTA_LINKS = "agent-usage.quotaLinks";
const CLAUDE_SOURCES = "agent-usage.claudeSources";
const FABLE = "cli:claude:fable:";
const claudeEnabled = shared => shared(CLAUDE_QUOTA_NETWORK) === true && agentOn(shared, "claude");
export const CODEX_SOURCES = "agent-usage.codexSources";
const codexEnabled = shared => shared(CODEX_QUOTA_NETWORK) === true && agentOn(shared, "codex");
// The owner's names for accounts, by account key (accountReader()).
const NAME_MOST = 24;
export const cleanName = text => [...String(text ?? "").replace(/\s+/g, " ").trim()].slice(0, NAME_MOST).join("").trim();
function readNames(shared) {
  const names = {};
  for (const [key, text] of Object.entries(shared(ACCOUNT_NAMES) ?? {})) {
    const name = typeof text === "string" ? cleanName(text) : "";
    if (name) names[key] = name;
  }
  return names;
}
// Storage is ordered by recency. Keep the display order stable across polls.
const byHost = rows => [...(rows ?? [])].sort((a, b) =>
  (a.machine ?? "") < (b.machine ?? "") ? -1 : (a.machine ?? "") > (b.machine ?? "") ? 1 : 0);
export function quotaPrefs(shared) {
  const claudeOnline = claudeEnabled(shared);
  const claudeSources = [];
  if (claudeOnline) for (const { machine, at, week, fable } of byHost(shared(CLAUDE_SOURCES))) {
    if (machine == null && week) claudeSources.push({ id: "claude", source: "CLI", at: week.at ?? at, week });
    if (fable) claudeSources.push({ id: FABLE + (machine ?? ""), source: "CLI", at: fable.at ?? at, week: fable });
  }
  const codexOnline = codexEnabled(shared);
  const mistralOnline = shared(MISTRAL_QUOTA_NETWORK) === true && agentOn(shared, "mistral");
  return {
    schedule: readSchedule(shared),
    claudeOnline, claudeSources,
    codexOnline,
    codexSources: codexOnline ? byHost(shared(CODEX_SOURCES)) : [],
    online: shared(AGY_QUOTA_NETWORK) === true,
    mistralOnline,
    mistralSignedOut: mistralOnline && shared(HIDDEN_QUOTAS)?.mistral !== true &&
      (shared(ONLINE_CHECKS) ?? []).some(c => c.id === "mistral" && c.host == null && c.signedOut === true),
    copilotOnline: shared(COPILOT_QUOTA_NETWORK) === true,
    // omp's limits are local quota files: no agent switch, and on unless turned off.
    ompQuotas: shared(OMP_QUOTAS) !== false,
    ompNetwork: shared(OMP_QUOTA_NETWORK) === true,
    hidden: shared(HIDDEN_QUOTAS) ?? {},
    links: shared(QUOTA_LINKS) ?? {},
    names: readNames(shared),
    masked: shared("names.hidden") === true,
  };
}

// File source slugs are lower case. Keep CLI identities outside that namespace.
const CODEX_CLI = "cli:codex:";
export const isCodexCli = id => id.startsWith(CODEX_CLI);
export const quotaId = q => q.source === "CLI" && q.provider === "codex"
  ? CODEX_CLI + (q.key ?? "") + ":" + (q.machine ?? "")
  : `q:${q.provider}:${q.source}:${q.account ?? ""}`;
const title = s => s.charAt(0).toUpperCase() + s.slice(1);
const CLI = "cli:copilot:";
export const cliId = q => CLI + (q.machine ?? "");
export const isCli = id => id.startsWith(CLI);
export const hostName = (host, masked) => !host ? "This computer" : masked ? machine(host) : host;

// A CLI reports no account id. A confirmation covers one CLI host and one
// particular native cache. Session-only readings and old links stay separate.
export const copilotTarget = cache => cache?.cacheKey
  ? JSON.stringify(["copilot", cache.cacheMachine ?? null, cache.cacheKey]) : null;

// `own`: the owner's name for its account, shown instead of the digest or label the source gives.
export function subscriptionName(id, masked = false, own = null) {
  const named = own && (masked ? project(own) : own);
  if (id.startsWith(FABLE)) {
    const host = id.slice(FABLE.length);
    return host ? `Fable · ${hostName(host, masked)}` : "Fable";
  }
  if (isCodexCli(id)) {
    const host = id.slice(id.indexOf(":", CODEX_CLI.length) + 1);
    return ["Codex CLI", host && hostName(host, masked), named].filter(Boolean).join(" · ");
  }
  if (isCli(id)) {
    const host = id.slice(CLI.length);
    return `Copilot CLI · ${hostName(host, masked)}`;
  }
  if (!id.startsWith("q:")) return [agentOf(id)?.name ?? id, named].filter(Boolean).join(" · ");
  const [, provider, source, account] = id.split(":");
  const name = agentOf(provider)?.name ?? title(provider);
  return [name, title(source), named || account && (masked ? project(account) : account)].filter(Boolean).join(" · ");
}

// A link targets the built-in subscription or another independent reading of
// the same provider. A missing destination leaves the source usable on its own.
export function linkTargets(q, quotas, links) {
  // Anonymous checks can be displayed but cannot establish a lasting link.
  if (isCodexCli(quotaId(q)) && !q.key) return [];
  const targets = [];
  const native = agentOf(q.provider)?.window === "week" && q.provider !== "agy";
  if (native) targets.push(q.provider);
  const present = new Set(quotas.filter(r => r.provider === q.provider).map(quotaId));
  for (const other of quotas) {
    const id = quotaId(other);
    if (isCodexCli(id)) continue; // Link from a CLI to a stable file or the built-in row.
    // A self-link only keeps a source out of the automatic merge: it can still receive links.
    const outgoing = links[id] === id ? undefined : links[id];
    if (other.provider === q.provider && id !== quotaId(q) &&
        !(native && outgoing === q.provider) && !present.has(outgoing)) targets.push(id);
  }
  return targets;
}

const OWN_ROWS = ["claude", "codex"];
const hasAcct = q => typeof q?.acct === "string" && q.acct !== "";
// Codex's other short windows count too (`shorts` of the poll, `primary` and `secondary` of a
// collection): they are drawn in its row.
const hasReading = r => [r, r?.week, r?.fiveHour, r?.primary, r?.secondary, ...(r?.shorts ?? [])].some(w => w?.pct != null);
const ownAccounts = native => OWN_ROWS.filter(p => hasAcct(native?.[p])).map(p => ({ provider: p, acct: native[p].acct, plan: native[p].plan }));

// What a reading is of: { key }, or null when it names neither a plan nor an account, or an
// account with two plans. `bare`: the key of the account alone, when `key` is its only plan
// known: a name given before the plan was known is still under it.
export function accountReader(native, quotas) {
  const plans = new Map();
  for (const q of [...ownAccounts(native), ...quotas]) if (hasAcct(q) && q.plan) {
    const account = q.provider + ":" + q.acct;
    plans.set(account, (plans.get(account) ?? new Set()).add(q.plan));
  }
  return q => {
    const account = hasAcct(q) ? q.provider + ":" + q.acct : null, all = plans.get(account);
    const plan = q?.plan || (all?.size === 1 ? [...all][0] : null);
    if (plan) return { key: q.provider + ":" + plan, ...(all?.size === 1 && { bare: account }) };
    return account && !all ? { key: account } : null;
  };
}

// The account of every row that has a known one, by row id: the built-in reading's or the
// destination's own, else that of the first source in the row that names one. A row with a reading
// that names another account or plan, or an account without saying which of its two plans, has none
// (a link from before a login switch): it can show either's usage, so neither's name belongs on it.
// A linked reading that names no account is the owner's word, and the name stays.
export function rowAccounts(native, quotas, groups) {
  const of = accountReader(native, quotas), rows = new Map();
  const idOf = q => groups.get(quotaId(q)).id;
  const readings = [...ownAccounts(native).map(q => [q.provider, q]),
    ...quotas.filter(q => idOf(q) === quotaId(q)).map(q => [quotaId(q), q]), ...quotas.map(q => [idOf(q), q])];
  for (const [id, q] of readings) {
    const account = of(q);
    if (account && !rows.has(id)) rows.set(id, account);
  }
  for (const [id, q] of readings) if ((hasAcct(q) || q.plan) && rows.get(id)?.key !== of(q)?.key) rows.delete(id);
  return rows;
}

export const accountName = (names, account) => account ? names?.[account.key] ?? names?.[account.bare] ?? null : null;

// Every named row's name as both views show it, by row id: "Claude · Work", whichever app reads
// the account. A source's own row says its source too when it would read like another row
// (a source kept separate).
export function rowNames(native, quotas, prefs, groups) {
  const shown = new Map();
  if (!Object.keys(prefs.names ?? {}).length) return shown;
  const used = new Map();
  for (const [id, account] of rowAccounts(native, quotas, groups ?? sourceGroups(native, quotas, prefs))) {
    const own = accountName(prefs.names, account);
    if (!own) continue;
    const short = subscriptionName(account.key.slice(0, account.key.indexOf(":")), prefs.masked, own);
    shown.set(id, { own, short });
    used.set(short, (used.get(short) ?? 0) + 1);
  }
  for (const [id, { own, short }] of shown) shown.set(id, used.get(short) > 1 ? subscriptionName(id, prefs.masked, own) : short);
  return shown;
}

// The group of every source (quotaId → { id, how }), in the owner's order: a link that still
// resolves wins ("link"), and a self-link keeps the source on its own ("self"). Else a source
// with an account digest joins a group known to read that account ("auto"): the built-in row of
// its provider first, then a linked destination. A group knows the accounts of its own reading
// and of every source the owner linked into it, so a built-in row with no account of its own
// (Codex without session files) is still known through a linked source that names one. Else the
// sources of a provider sharing an account form a group under the smallest id. A hidden source
// takes no part in the automatic merge, as a source or as a destination. Different accounts never
// merge by themselves. A member of a group that itself joined another goes with it.
// Two Claude plans on one email share an account ID: a reading that knows its plan (`plan`, a
// digest of the account and its organization) is of that plan, whether or not it names the
// account. One that names only the account is of the one plan known of it, and with two known it
// could be of either, so it joins nothing by itself.
export function sourceGroups(native, quotas, prefs = {}) {
  const { links = {}, hidden = {} } = prefs;
  const groups = new Map(), heads = new Map(), pooled = [], known = new Map();
  const own = ownAccounts(native), of = accountReader(native, quotas);
  const subject = q => of(q)?.key ?? null;
  const know = (id, q) => { const s = subject(q); if (s) known.set(s, [...(known.get(s) ?? []), id]); };
  for (const q of own) know(q.provider, q);
  const rest = [];
  for (const q of quotas) {
    const key = quotaId(q), dest = links[key];
    if (dest === key) groups.set(key, { id: key, how: "self" });
    else if (dest && linkTargets(q, quotas, links).includes(dest)) {
      groups.set(key, { id: dest, how: "link" });
      know(dest, q);
      const target = quotas.find(r => quotaId(r) === dest);
      if (target) know(dest, target);
    } else rest.push(q);
  }
  // A built-in row with no reading, no account and nothing linked into it is the subscription of
  // its provider's sources when they all name one account: Codex used only through other apps
  // (no session files) is still Codex, with its place, projects and name. Two accounts: neither.
  for (const p of OWN_ROWS) {
    const own = native?.[p];
    if (hasReading(own) || hasAcct(own) || [...groups.values()].some(g => g.id === p)) continue;
    const named = rest.filter(q => q.provider === p && hasAcct(q) && hidden[quotaId(q)] !== true);
    if (new Set(named.map(subject)).size === 1) know(p, named[0]);
  }
  // A built-in row before a file destination; among those, the smallest id.
  const rank = id => [OWN_ROWS.includes(id) ? 0 : 1, id];
  const first = ids => [...ids].sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0); })[0];
  for (const q of rest) {
    const key = quotaId(q);
    const account = subject(q);
    const holder = account ? (known.get(account) ?? []).filter(id => hidden[id] !== true) : [];
    if (!account || hidden[key] === true) groups.set(key, { id: key, how: null });
    else if (holder.length) {
      const id = first(holder);
      groups.set(key, { id, how: id === key ? null : "auto" });
    }
    else {
      if (!heads.has(account) || key < heads.get(account)) heads.set(account, key);
      pooled.push([key, account]);
    }
  }
  for (const [key, account] of pooled) {
    const head = heads.get(account);
    groups.set(key, { id: head, how: head === key ? null : "auto" });
  }
  // A member of a source that joined another group goes with it, to the group that holds it last.
  for (const [key, g] of groups) {
    let id = g.id;
    for (const seen = new Set([key]); groups.get(id) && groups.get(id).id !== id && !seen.has(id);) {
      seen.add(id);
      id = groups.get(id).id;
    }
    if (id !== g.id) groups.set(key, { ...g, id });
  }
  return groups;
}

// A linked source reports the built-in reading's own account, so the two are one window's
// readings and follow the collector's rules for one (collect.mjs, codexTrail()): resets this
// close are the same window; the reading only rises, so one under the other by fewer than
// RESET_POINTS is noise and the higher stays; a newer one lower by more is held until it is at
// least CONFIRM_MS newer than the higher one, then believed as a reset of the limit.
const JITTER = 3 * 3_600_000;
const RESET_POINTS = 3;
const CONFIRM_MS = 10 * 60_000;
export const sameWindow = (a, b) => Math.abs(a.resets - b.resets) <= JITTER;
const pairs = list => (Array.isArray(list) ? list : []);

// The built-in reading (`own`) and a linked one of the same window, each { at, week }, as one
// week: the built-in trail, samples and restarts with the linked reading added to them, so a
// chart still passes through every reading on record. `from` is the row the reading is dated by.
export function joinWeek(own, other) {
  // The built-in row saw a reset after the linked reading: that one is of the limit before it.
  if (pairs(own.week.restarts).some(r => Array.isArray(r) && r[0] > other.at)) return { week: own.week, at: own.at, from: own };
  const [older, newer] = other.at >= own.at ? [own, other] : [other, own];
  const drop = older.week.pct - newer.week.pct;
  const held = drop >= RESET_POINTS && newer.at - older.at < CONFIRM_MS;
  const reset = drop >= RESET_POINTS && !held;
  const from = held ? older : newer;
  // The linked source's own history is more readings of the window, up to its reading. Points from
  // before a restart either row recorded are of the limit before it, as its reading would be.
  const restarts = [...pairs(own.week.restarts), ...pairs(other.week.restarts)].filter(Array.isArray).map(r => r[0]);
  const theirs = pairs(other.week.trail).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
    p[0] <= other.at && !restarts.some(r => r > p[0]));
  const week = {
    // The earlier reset: the chart then starts no later than the built-in trail does, and the
    // join is looked at again when the first of the two readings runs out.
    ...own.week, resets: Math.min(own.week.resets, other.week.resets),
    pct: reset ? newer.week.pct : Math.max(older.week.pct, newer.week.pct),
    trail: [...pairs(own.week.trail), ...theirs, ...(held ? [] : [[older.at, older.week.pct]])].sort((a, b) => a[0] - b[0]),
    restarts: [...pairs(own.week.restarts), ...(reset ? [[newer.at, older.week.pct]] : [])],
    // Readings from before a reset the linked source saw are of the limit before it.
    samples: reset && newer === other ? [] : pairs(own.week.samples),
  };
  return { week, at: from.at, from };
}

// The RPC carries no verified account id. Each host's CLI is its own source.
// Only a user link permits mixing it with the cache, even on the same host.
export function copilotReadings(cache, online, prefs, now) {
  const out = [], linked = [], target = copilotTarget(cache);
  if (prefs?.copilotOnline) for (const q of online ?? []) {
    const id = cliId(q);
    if (target && prefs.links?.[id] === target) linked.push(q);
    else if (prefs.showHidden || !prefs.hidden?.[id]) out.push({ ...q, id, name: subscriptionName(id, prefs.masked), source: "CLI" });
  }
  if (!prefs?.showHidden && prefs?.hidden?.copilot) return out;
  if (!linked.length) {
    if (cache) out.unshift({ ...cache, id: "copilot", name: "Copilot" });
    return out;
  }
  const sources = [...linked, ...(cache ? [cache] : [])].sort((a, b) => b.at - a.at);
  const live = q => !q.unlimited && q.pct != null && q.resets > now;
  let latest = sources.find(q => q.unlimited || (q.pct != null && q.resets > now))
    ?? sources.find(q => Object.values(q.free ?? {}).some(b => b.resets > now)) ?? sources[0];
  // The month of the cache and of a linked CLI is one window: the cache's trail goes on, with
  // the CLI's reading added to it.
  const cli = cache && live(cache) && latest && live(latest)
    ? linked.filter(q => live(q) && sameWindow(q, cache)).sort((a, b) => b.at - a.at)[0] : null;
  let joined = null;
  if (cli && (latest === cache || sameWindow(latest, cache))) {
    joined = joinWeek({ at: cache.at, week: cache }, { at: cli.at, week: cli });
    latest = joined.from.week;
  }
  const result = { ...latest, id: "copilot", name: "Copilot", source: latest === cache ? "Cache" : "CLI" };
  if (joined) {
    const { pct, resets, trail, restarts, samples } = joined.week;
    Object.assign(result, { pct, resets, trail, restarts, samples });
  }
  if (sources.some(q => q.free)) {
    const free = {};
    for (const kind of ["chat", "completions"]) {
      // A partial response has no authority over a different balance. Prefer
      // exact cache figures to an RPC value rounded down in the same window.
      const options = sources.map(q => q.free?.[kind]).filter(Boolean)
        .sort((a, b) => Number(b.resets > now) - Number(a.resets > now) || b.at - a.at);
      const best = options[0];
      if (!best) continue;
      const old = cache?.free?.[kind];
      const rounded = old?.resets === best.resets && old.entitlement === best.entitlement &&
        Math.floor(old.remaining) === best.remaining && old.remaining !== best.remaining;
      const selected = rounded ? old : best;
      free[kind] = { ...selected, source: selected === old ? "Cache" : "CLI" };
    }
    result.free = free;
  }
  if (cache && latest.resets === cache.resets && latest.entitlement === cache.entitlement) {
    result.tb ??= cache.tb;
  }
  out.unshift(result);
  return out;
}

function freshest(rows, key, now) {
  const at = r => key === "fiveHour" ? r.shortAt ?? r.at : r.at;
  let best;
  for (const r of rows) {
    if (!r[key]) continue;
    const live = r[key].resets > now;
    if (!best || (live !== (best[key].resets > now) ? live : at(r) > at(best))) best = r;
  }
  return best;
}

// Agy can return only one window on a machine. Compare each window with
// its own timestamp, including when merging a previous merged result.
export function mergeAgy(previous, incoming, now, machine) {
  // A pre-grouping snapshot is one reading with its windows at the top, not a map of groups.
  // It is ignored on either side.
  // A group named "week" is still a group: it has a label, a legacy window does not.
  const single = x => !!x && ["week", "fiveHour", "weeks"].some(k => Object.hasOwn(x, k) && !x[k]?.label);
  const groups = single(previous) ? {} : { ...previous };
  for (const [key, reading] of Object.entries(single(incoming) ? {} : incoming ?? {})) {
    if (!reading?.label) continue;
    const next = machine === undefined ? reading : { ...reading, weekMachine: machine, shortMachine: machine };
    const merged = mergeAgyGroup(groups[key], next, now);
    if (merged) Object.defineProperty(groups, key, { value: merged, enumerable: true });
  }
  return groups;
}

function mergeAgyGroup(a, b, now) {
  const rows = [a, b].filter(Boolean);
  const week = freshest(rows, "week", now), short = freshest(rows, "fiveHour", now);
  if (!week && !short) return null;
  const shortAt = short?.shortAt ?? short?.at;
  return { ...(week ?? short), at: week?.at ?? shortAt, week: week?.week ?? null,
    fiveHour: short?.fiveHour ?? null, shortAt,
    weekMachine: week?.weekMachine, shortMachine: short?.shortMachine };
}

// Both the dashboard's week views and the collector's readings retain idle groups.
export function visibleAgy(groups) {
  const rank = key => key === "gemini" || key === "Gemini Models" ? 0
    : key === "3p" || key === "Claude and GPT models" ? 1 : 2;
  const ordered = Object.entries(groups).filter(([, r]) => r?.label)
    .sort(([a, x], [b, y]) => rank(a) - rank(b) || x.label.localeCompare(y.label));
  const used = ordered.filter(([, r]) => (r.week?.pct ?? r.pct) > 0 || r.fiveHour?.pct > 0);
  return used.length ? used : ordered.slice(0, 1);
}

// Codex may report the same duration in both slots during a reset.
export function codexFiveHour(windows, now) {
  const five = windows.filter(x => x?.pct != null && x.resets &&
    (x.windowMs ?? x.windowMinutes * 60_000) === 300 * 60_000);
  return five.find(x => x.resets > now) ?? five[0];
}

// Both views pass built-in readings keyed by id, before linking, with their `acct` when known. Native Copilot
// keeps its monthly and Free plan representation. Other windows use pct/resets.
// `prefs.showHidden`: list hidden subscriptions too. Grouping still honours hidden sources.
export function subscriptionReadings(native, quotas = [], prefs = {}, now = Date.now(), withFallbacks = false) {
  const { hidden = {}, masked = false } = prefs;
  const groups = new Map();
  for (const { id } of QUOTA_AGENTS) {
    const r = native[id];
    if (!r) continue;
    if (id !== "agy") groups.set(id, [r]);
    else if (prefs.online && (prefs.showHidden || !hidden.agy)) {
      for (const [key, reading] of visibleAgy(r)) groups.set(`agy:${key}`, [reading]);
    }
  }
  const of = sourceGroups(native, quotas, prefs), names = rowNames(native, quotas, prefs, of);
  for (const q of quotas) {
    const id = of.get(quotaId(q)).id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(q);
  }
  const out = [];
  for (const [id, rows] of groups) {
    if (!prefs.showHidden && hidden[id] === true) continue;
    const name = id.startsWith("agy:") ? rows[0].label : names.get(id) ?? subscriptionName(id, masked);
    if (rows.length === 1 && !rows[0].source) {
      out.push({ ...rows[0], id, name });
      continue;
    }
    const label = r => r.source ? title(r.source) : agentOf(id)?.long;
    // The built-in reading and the newest linked one of its window are joined (joinWeek()), once
    // per linked row: the fallbacks below tell a change of window by the week's identity.
    const own = rows[0].source ? null : rows[0];
    const usable = r => r.week?.pct != null && r.week.resets > 0;
    // Without a built-in reading, the source with the most history of the window stands in for
    // it, so a newer reading with none (an online check) doesn't drop the trail another source
    // recorded (omp's snapshots): Codex without session files charts its week from the start.
    // Sources without a trail keep the old rule, the newest wins.
    const history = r => pairs(r.week?.trail).length;
    const baseFor = (long, at) => own ?? (long && rows.filter(r => usable(r) && r.week.resets > at && history(r) > 0 &&
      sameWindow(r.week, long.week)).sort((a, b) => history(b) - history(a) || (quotaId(a) < quotaId(b) ? -1 : 1))[0]);
    const joins = new Map();
    const join = (long, at) => {
      const base = baseFor(long, at);
      if (!base || !usable(base) || base.week.resets <= at) return null;
      const other = long !== base ? long
        : freshest(rows.filter(r => r !== base && usable(r) && r.week.resets > at && sameWindow(r.week, base.week)), "week", at);
      if (!other || !usable(other) || !sameWindow(other.week, base.week)) return null;
      if (!joins.has(base)) joins.set(base, new Map());
      const mine = joins.get(base);
      if (!mine.has(other)) mine.set(other, joinWeek(base, other));
      return mine.get(other);
    };
    const select = at => {
      const long = freshest(rows, "week", at), short = freshest(rows, "fiveHour", at);
      const main = long ?? short;
      if (!main) return main;
      const joined = long && join(long, at);
      const from = joined?.from ?? long;
      return { source: label(joined?.from ?? main), at: joined?.at ?? main.at, week: joined?.week ?? long?.week, fiveHour: short?.fiveHour,
        shortAt: short?.shortAt ?? short?.at, shortSource: short && label(short),
        weekFrom: from?.source ? quotaId(from) : id, shortFrom: short?.source ? quotaId(short) : id };
    };
    const selected = select(now);
    if (!selected) continue;
    // Past peaks belong to windows. Linking a new source must not drop earlier
    // weeks from the previous source, nor count the same week twice: each
    // source gives its reset a little differently. Compare with the first
    // one of a week, never its replacement, so matches can't chain.
    const earlier = [];
    for (const r of rows) for (const w of r.weeks ?? []) {
      const same = earlier.find(x => sameWindow(x.first, w));
      if (!same) earlier.push({ first: w, best: w });
      else if (same.best.peak < w.peak) same.best = w;
    }
    const reading = { id, name, ...selected, weeks: earlier.map(x => x.best) };
    // Prepare alternate choices during collection, never build a chart in render().
    // Only the chosen window expiring can change a choice between collections.
    if (withFallbacks && rows.length > 1) {
      let current = selected, time = now;
      for (;;) {
        time = Math.min(...[current.week?.resets, current.fiveHour?.resets].filter(t => t > time));
        if (!Number.isFinite(time)) break;
        const next = select(time);
        if (next.week !== current.week || next.fiveHour !== current.fiveHour) {
          (reading.fallbacks ??= []).push({ time, next });
        }
        current = next;
      }
    }
    out.push(reading);
  }
  return out;
}

const codexShorts = codex => codex?.shorts ?? (codex?.short ? [codex.short] : []);

// The built-in readings keyed by id, as both views group them (sourceGroups()).
export function pollNative(claude, codex, now, copilot, agy) {
  const weekly = (r) => r && { at: r.at, shortAt: r.shortAt, week: r.resets ? r : null, fiveHour: r.fiveHour, acct: r.acct, plan: r.plan };
  const five = codexFiveHour(codexShorts(codex), now);
  return {
    claude: weekly(claude), copilot, agy,
    codex: codex && { at: codex.week?.at ?? codex.at, week: codex.week, fiveHour: five, shorts: codexShorts(codex), shortAt: five?.at ?? codex.at, acct: codex.acct },
  };
}

// Readings shared by the widget and the settings panel. Keep forecasts and
// chart calculations out of the settings package.
export function pollReadings(claude, codex, now, copilot, agy, quotas, prefs, online, mistral) {
  const fiveHours = 300 * 60_000;
  const native = { ...pollNative(claude, codex, now, copilot, agy),
    mistral: prefs?.mistralOnline && mistral && { ...mistral, monthly: true } };
  const rows = subscriptionReadings(native, [...quotas, ...(prefs?.codexSources ?? [])], prefs, now);
  const claudeIndex = rows.findIndex(row => row.id === "claude");
  const extra = (prefs?.claudeSources ?? [])
    .filter(q => (prefs.showHidden || !prefs.hidden?.[q.id]) && (q.id !== "claude" || claudeIndex < 0))
    .map(q => ({ ...q, name: subscriptionName(q.id, prefs.masked) }));
  rows.splice(claudeIndex + 1, 0, ...extra);
  const x = rows.find(row => row.id === "codex");
  if (x) x.shorts = codexShorts(codex).filter(s => s.windowMs !== fiveHours);
  if (online.length && prefs?.copilotOnline) {
    const index = rows.findIndex(row => row.id === "copilot");
    const accounts = copilotReadings(copilot, online, prefs, now).map(q => ({ ...q, monthly: true }));
    rows.splice(index < 0 ? rows.length : index, index < 0 ? 0 : 1, ...accounts);
  }
  return rows;
}

// Select the precomputed alternative when a linked source expires between scans.
export function linkedViewAt(view, now) {
  for (const change of view?.fallbacks ?? []) {
    if (change.time > now) break;
    view = change.view;
  }
  return view;
}

// Online permission is independent of visibility. If a collector was started with
// different permissions or links, its answer must not replace the current one.
export function collectionKey(agents, prefs) {
  return JSON.stringify([agents, prefs.online, prefs.mistralOnline, prefs.copilotOnline, prefs.codexOnline, prefs.claudeOnline, prefs.links, prefs.ompQuotas, prefs.ompNetwork]);
}

// omp writes quota files on this computer only: never on a connected machine (`local` false).
// Turned off, the files it wrote go.
export const ompFlags = prefs => prefs.ompQuotas ? ["--omp-quotas", ...(prefs.ompNetwork ? ["--omp-quota-network"] : [])] : ["--no-omp-quotas"];
export function quotaFlags(agents, prefs, local = true) {
  return [
    ...(prefs.claudeOnline && agents.includes("claude") ? ["--claude-quota-network"] : []),
    ...(prefs.codexOnline && agents.includes("codex") ? ["--codex-quota-network"] : []),
    ...(prefs.online && agents.includes("agy") ? ["--agy-quota-network"] : []),
    ...(prefs.mistralOnline && agents.includes("mistral") ? ["--mistral-quota-network"] : []),
    ...(prefs.copilotOnline && agents.includes("copilot") ? ["--copilot-quota-network"] : []),
    ...(local ? ompFlags(prefs) : []),
  ];
}

// Keep settings passive. The widget can finish a file scan (including a
// deletion) before the dashboard, and only polls the CLI on this computer.
export const POLL_SOURCES = "agent-usage.pollSources";
export const ONLINE_CHECKS = "agent-usage.onlineChecks";
// When a dashboard collection last read this agent: one with the agent off keeps the reading
// from before it. A poll settled at the same time or later stands, in the sidebar and here.
export const collectedAt = (limits, id) => limits.readAt?.[id] ?? limits.at ?? 0;
export function settingsSources(shared) {
  const limits = { ...shared("agent-usage.limits") };
  const poll = shared(POLL_SOURCES);
  if (!poll) return limits;
  if (poll.mistral?.at > (limits.mistral?.at ?? 0)) limits.mistral = poll.mistral;
  if (poll.quotasAt > (limits.quotasAt ?? limits.at ?? 0)) {
    limits.quotasAt = poll.quotasAt;
    limits.quotas = poll.quotas;
  }
  // The sidebar's Claude and Codex readings stand as they are, account (or none) and all, so
  // Settings groups and names the row on screen, also without a dashboard or after a login switch.
  // A poll that found none on this computer says nothing about a connected machine's: the
  // collected one stays, as in the sidebar.
  for (const id of ["claude", "codex"]) if (poll[id] && poll[id + "At"] >= collectedAt(limits, id)) limits[id] = poll[id];
  const scanAt = limits.scanAt ?? limits.at ?? 0;
  if (poll.cacheAt > (limits.cacheAt ?? scanAt)) {
    // A changed or removed local cache supersedes that cache even if the
    // new login has an older reading. A remote or session reading competes by age.
    const native = limits.copilot;
    if ((native?.cacheKey && !native.cacheMachine) || poll.copilot?.at > (native?.at ?? 0)) {
      limits.copilot = poll.copilot;
    }
  }
  // A slow collector can read last even when its scan started first.
  // A failed attempt has no reading, so only then use its start time.
  const local = limits.online?.find(q => q.machine == null);
  if ((poll.cli?.at ?? poll.onlineAt) > (local?.at ?? scanAt)) {
    const remote = (limits.online ?? []).filter(q => q.machine != null);
    limits.online = poll.cli ? [poll.cli, ...remote] : remote;
  }
  return limits;
}

export function beginClaudeCheck(shared, setShared, machine = null) {
  const finish = beginCheck(shared, setShared, "claude", machine);
  return reading => {
    if (!claudeEnabled(shared) || !finish(reading) || !reading) return;
    const all = shared(CLAUDE_SOURCES) ?? [];
    const others = all.filter(r => r.machine !== machine);
    const old = all.find(r => r.machine === machine);
    const next = { ...reading, machine };
    // A limit reported but unreadable (null) keeps its last reading, with that reading's time.
    // One that Claude Code left out is gone.
    for (const key of ["week", "fable"]) {
      if (next[key] === null && old?.[key]) next[key] = { ...old[key], at: old[key].at ?? old.at };
    }
    setShared(CLAUDE_SOURCES, [next, ...others].slice(0, 64));
  };
}

// Both the sidebar and the dashboard may be checking this host. Publish only
// the current attempt. A failed check is not a new observation, and a change
// of login must never inherit either window (or the links) of the old one.
export function beginCodexCheck(shared, setShared, machine = null) {
  const finish = beginCheck(shared, setShared, "codex", machine);
  return limits => {
    const q = limits?.codexOnline;
    if (!codexEnabled(shared) || !finish(q)) return;
    const all = shared(CODEX_SOURCES) ?? [];
    const others = all.filter(r => r.machine !== machine);
    const old = all.find(r => r.machine === machine);
    if (!q) {
      if (old && (limits?.codexSignedOut || (limits?.codexAccountKey !== undefined && limits.codexAccountKey !== old.key))) {
        setShared(CODEX_SOURCES, others);
      }
      return;
    }
    const next = { ...q, machine };
    if (q.key && old?.key === q.key) {
      if (!q.week && old.week) {
        next.week = old.week;
        next.shortAt = q.at;
        next.at = old.at;
      }
      if (!q.fiveHour && old.fiveHour) {
        next.fiveHour = old.fiveHour;
        next.shortAt = old.shortAt ?? old.at;
      }
    }
    setShared(CODEX_SOURCES, [next, ...others].slice(0, 64));
  };
}

// The time of the last sign-in started here. The sidebar then checks more often for a while.
export const MISTRAL_LOGIN = "agent-usage.mistralLogin";

// Only the program and its arguments: Herdr runs them through the person's shell, and fish and
// PowerShell look for a program named "exec". So the space stays open, with a shell, when Vibe exits.
// An empty machine name is this computer, also while a remote space is shown.
export function logInToMistral(run, setShared, folder) {
  setShared(MISTRAL_LOGIN, Date.now());
  run("space.new", { name: "Mistral sign-in", machine: "", folder, argv: ["vibe", "--setup"] });
}

// Status is about the actual attempt, independent of any previous quota the
// widget still displays. Never persist command output or error text. A slower
// collector must not complete a newer check, even in the same millisecond.
// `signedOut` is undefined when the check could not tell: what was known then stands.
export function beginCheck(shared, setShared, id, host = null) {
  const read = () => shared(ONLINE_CHECKS) ?? [];
  const matches = c => c.id === id && c.host === host;
  const previous = read().find(matches);
  const started = Math.max(Date.now(), (previous?.started ?? 0) + 1);
  const entry = { id, host, started, success: previous?.success ?? null, ...(previous?.signedOut && { signedOut: true }) };
  setShared(ONLINE_CHECKS, [entry, ...read().filter(c => !matches(c))].slice(0, 64));
  return (reading, signedOut) => {
    const list = read();
    const current = list.find(matches);
    if (current?.started !== started) return false;
    const ok = Boolean(reading);
    let at = reading?.at;
    if (ok && id === "agy") {
      at = undefined;
      for (const group of Object.values(reading)) {
        if (Number.isFinite(group.at) && (at == null || group.at > at)) at = group.at;
      }
    }
    const done = { ...entry, ok, success: ok ? at ?? started : entry.success };
    if (ok || signedOut === false) delete done.signedOut;
    else if (signedOut) done.signedOut = true;
    setShared(ONLINE_CHECKS, list.map(c => matches(c) ? done : c));
    return true;
  };
}
