// Optional Claude Code statusLine command. Append -- PROGRAM [ARGS ...] to keep
// using an existing statusline that doesn't already write Agent Usage's cache.
// The command is launched directly. On Windows pass an executable (e.g.
// node and a script path) rather than a .cmd or .bat shell launcher.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Every Claude Code session runs this with the reading of its own last reply, idle ones too
// (a resize redraws them all), so the last writer alone can put an older, lower reading back.
// Each window therefore keeps each session's last reading (`seen`, by a hash of the session id:
// [its reading, when it moved there, its cost.total_api_duration_ms]) and a `peak` that only
// rises, but at a reset of the limit inside the window (the reset time stays): a session it
// knows with a fresh reading RESET_POINTS or more under the peak. A reading is fresh when the
// session made an API call since its last one (its API time grew) or, without that time, when
// it moved: an older reading put back with its older API time is not. An idle session's redraw
// is neither, and one it hasn't seen yet can only raise the peak until its next reply. The
// top-level fields are the peak, so `fiveHour` is judged as well; the weekly window's `week` is
// what claudeLimits() in collect.mjs reads as `judged`.
//
// The windows at the top are the readings of one account, the one the cache names (`acct`, see
// account()). The other accounts' are kept as they were left, in `accounts` by digest, each with
// the time of its last reading (`at`), while one of their windows runs. Two plans on one email (a
// Team seat and a personal one) have one account ID and limits of their own: each is an account
// here, told apart by `plan` (nameOf()).
// A session signed in to another account changes the cache only with a fresh reading (its API
// time grew, or without one its reading moved, since the cache last saw it under any account):
// then that account's windows go to the top, with that reading, and the ones there are kept
// under theirs. A session the cache hasn't seen yet only leaves its reading in `stale` (by
// window: readings that are maybe another account's), to be fresh against at its next reply. So
// no reading of one account is ever counted for another, a login's last reply before switching
// included.
const RESET_POINTS = 5;
const SEEN_MOST = 64; // sessions kept per window, the most recently moved
const SAMPLE_MS = 3 * 3600_000; // the peak's recent rises, for the burst line
const ACCOUNTS_MOST = 8; // accounts kept, the current one included
const WINDOWS = [['sevenDay', 'week'], ['fiveHour', 'fiveHourWindow']];
const digest = (a) => typeof a === 'string' && /^[0-9a-f]{64}$/.test(a);
// What an account's windows are kept under: its plan's digest when it names one, else its own.
const nameOf = (x) => (!digest(x?.acct) ? null : digest(x.plan) ? x.plan : x.acct);

// A session's reading against the entry it had: fresh when its API time grew (both have one),
// else when it moved.
function fresh(e, pct, api) {
  return api !== null && Number.isFinite(e[2]) ? api > e[2] : e[0] !== pct;
}

// Of two readings of a session, whether `a` is the later: by API time, else by when it moved there.
function later(a, b) {
  return Number.isFinite(a[2]) && Number.isFinite(b[2]) && a[2] !== b[2] ? a[2] > b[2] : a[1] > b[1];
}

function step(win, pct, resets, id, api, now) {
  const entry = (at) => (api === null ? [pct, at] : [pct, at, api]);
  if (id && win?.stale?.[id]) {
    if (!fresh(win.stale[id], pct, api)) return win; // still the account before's reading
    const { [id]: _, ...stale } = win.stale;
    win = { ...win, stale }; // replied since: a session the window hasn't seen
  }
  const keep = (w) => (win?.stale && Object.keys(win.stale).length ? { ...w, stale: win.stale } : w);
  if (!win || win.resets !== resets) {
    if (win && win.resets > resets) return win; // a session still on the window before
    return keep({ resets, peak: pct, samples: [[now, pct]], seen: id ? { [id]: entry(now) } : {} });
  }
  const was = id ? win.seen[id] : undefined;
  const moved = !was || was[0] !== pct;
  const timed = Boolean(was) && api !== null && Number.isFinite(was[2]); // API time on both readings
  const called = timed && api > was[2];
  if (!moved && !called && (api === null || was[2] === api)) return win; // a redraw: nothing new
  const seen = { ...win.seen };
  if (id) seen[id] = entry(moved ? now : was[1]);
  const ids = Object.keys(seen);
  if (ids.length > SEEN_MOST) for (const k of ids.sort((a, b) => seen[a][1] - seen[b][1]).slice(0, ids.length - SEEN_MOST)) delete seen[k];
  // Only a fresh reading moves the peak: a redraw that only brings the session's API time (its
  // first, or a smaller one after a restart) records it and leaves the peak as it was.
  if (!moved && !called) return { ...win, seen };
  // A reset needs a fresh reading of a session it knows: its API time grew when both readings
  // have one (an older reading put back with its older API time is not), else its reading moved.
  const reset = Boolean(was) && (timed ? called : moved) && pct <= win.peak - RESET_POINTS;
  const peak = reset ? pct : Math.max(win.peak, pct);
  const samples = reset ? [[now, pct]]
    : peak > win.peak ? [...win.samples.filter((x) => x[0] >= now - SAMPLE_MS), [now, peak]] : win.samples;
  return keep({ resets, peak, samples, seen });
}

// Valid `seen` or `stale` entries: { id: [reading, when it moved there, API time?] }, the
// SEEN_MOST most recently moved.
function entries(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, e] of Object.entries(v)) if (Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1])) out[k] = Number.isFinite(e[2]) ? [e[0], e[1], e[2]] : [e[0], e[1]];
  const ids = Object.keys(out);
  if (ids.length > SEEN_MOST) for (const k of ids.sort((a, b) => out[a][1] - out[b][1]).slice(0, ids.length - SEEN_MOST)) delete out[k];
  return out;
}

// The cache's window, when it hasn't reset yet: one this helper wrote, or else what an older
// helper or another script wrote (the four fields, maybe a `week` without `seen`), its highest
// reading as the peak and no session seen yet, so the first readings after an upgrade can't be a
// reset. Its `stale` sessions stay when the window has none left (expired, or not read since a
// switch): `{ stale }` alone.
function cached(c, key, meta, now) {
  const w = c?.[meta];
  const stale = entries(w?.stale);
  const only = Object.keys(stale).length ? { stale } : null;
  if (!w || typeof w !== 'object' || !w.seen || typeof w.seen !== 'object') return older(c, key, meta, now) ?? only;
  if (w.resets !== c[key + 'Resets'] || !Number.isSafeInteger(w.resets) || w.resets <= now) return only;
  if (!Number.isFinite(w.peak) || !Array.isArray(w.samples)) return only;
  const samples = w.samples.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]));
  return { resets: w.resets, peak: w.peak, samples, seen: entries(w.seen), ...only };
}

function older(c, key, meta, now) {
  const ms = (x) => (typeof x === 'number' ? x : typeof x === 'string' ? Date.parse(x) : NaN);
  const pct = c?.[key], resets = ms(c?.[key + 'Resets']);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100 || !Number.isSafeInteger(resets) || resets <= now) return null;
  const w = c[meta] && typeof c[meta] === 'object' && ms(c[meta].resets) === resets ? c[meta] : null;
  const samples = Array.isArray(w?.samples) ? w.samples.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1])).map((x) => [x[0], x[1]]) : [];
  // The highest of the reading, the peak and the samples, as limits.fromCache() reads such a cache.
  const peak = Math.max(pct, Number.isFinite(w?.peak) ? w.peak : -Infinity, ...samples.map((x) => x[1]));
  return { resets, peak, samples, seen: {} };
}

// An account's windows from its fields in the cache, and back.
const windows = (c, now) => Object.fromEntries(WINDOWS.map(([key, meta]) => [key, cached(c, key, meta, now)]));
const running = (wins) => WINDOWS.some(([key]) => wins[key]?.peak !== undefined);
function fields(wins) {
  const out = {};
  for (const [key, meta] of WINDOWS) {
    const win = wins[key];
    if (!win) continue;
    if (win.peak !== undefined) {
      out[key] = win.peak;
      out[key + 'Resets'] = win.resets;
    }
    out[meta] = win;
  }
  return out;
}

// The account Claude Code is signed in to, as Agent Usage names it: a digest of its
// `oauthAccount.accountUuid`, never the id, and `plan`, one of that id with its organization
// (`organizationUuid`; the formula of collect.mjs's planDigest()), null when the file names none.
// `.claude.json` is large and every redraw runs this, so it is read again only when its
// [mtimeMs, size, ino] differ from what the cache recorded (`acctFrom`; the inode tells two
// profiles' files apart). No file: no `acct`, `acctFrom` null.
// Unreadable (half written by Claude Code): the cache's, read again next time.
function account(old) {
  const file = join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json');
  let st;
  try { st = statSync(file); } catch { return { acctFrom: null }; }
  const from = [st.mtimeMs, st.size, st.ino];
  // A cache from before plans were recorded (an `acct` without `plan`) doesn't say: read the file.
  if (Array.isArray(old?.acctFrom) && from.every((x, i) => old.acctFrom[i] === x) && (!digest(old.acct) || 'plan' in old)) {
    return digest(old.acct) ? { ...named(old), acctFrom: from } : { acctFrom: from };
  }
  try {
    const { accountUuid: id, organizationUuid: org } = JSON.parse(readFileSync(file, 'utf8'))?.oauthAccount ?? {};
    if (typeof id !== 'string' || !id) return { acctFrom: from };
    const hash = (s) => createHash('sha256').update('agent-usage-account:claude:' + s).digest('hex');
    const o = typeof org === 'string' ? org.trim().toLowerCase() : '';
    return { acct: hash(id), plan: o ? hash(`${id}|org:${o}`) : null, acctFrom: from };
  } catch {
    return old ? { ...named(old), ...('acctFrom' in old && { acctFrom: old.acctFrom }) } : {};
  }
}

// The account a cache names, as it names it: `plan` only when it was recorded.
const named = (c) => (digest(c?.acct) ? { acct: c.acct, ...('plan' in c && { plan: digest(c.plan) ? c.plan : null }) } : {});

function save(reading, session, apiMs) {
  const dir = join(homedir(), '.claude', 'statusline');
  const file = join(dir, '.usage-cache.json');
  const temp = `${file}.${randomUUID()}`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    let old = null, text = null, at = 0;
    try { at = Math.round(statSync(file).mtimeMs); text = readFileSync(file, 'utf8'); old = JSON.parse(text); } catch {}
    const now = Date.now();
    const id = typeof session === 'string' && session ? createHash('sha256').update(session).digest('hex').slice(0, 16) : null;
    const api = Number.isFinite(apiMs) && apiMs >= 0 ? apiMs : null;
    let who = {};
    try { who = account(old); } catch {}
    let wins = windows(old, now);
    const top = nameOf(old), me = nameOf(who);
    // The other accounts' windows: nameOf() -> { at, wins, acct, plan }. An entry kept under its
    // plan says its `acct`; one without a plan says so (null), or is from before plans were recorded.
    const kept = new Map();
    for (const [a, c] of Object.entries(old?.accounts ?? {})) {
      const w = digest(a) && a !== top && Number.isFinite(c?.at) ? windows(c, now) : null;
      if (w && running(w)) kept.set(a, { at: c.at, wins: w, ...(digest(c.acct) ? { acct: c.acct, plan: a } : named({ ...c, acct: a })) });
    }
    // This account's kept windows: under its name, or its account's from before plans were recorded.
    const early = who.plan ? kept.get(who.acct) : undefined;
    const mine = kept.has(me) ? me : early && !('plan' in early) ? who.acct : null;
    // The session's last reading of a window, whichever account it was counted for.
    const last = (key) => {
      let e;
      for (const w of [wins, ...[...kept.values()].map((k) => k.wins)]) {
        for (const x of id ? [w[key]?.seen?.[id], w[key]?.stale?.[id]] : []) if (x && (!e || later(x, e))) e = x;
      }
      return e;
    };
    // A session's API time starts again when Claude Code does: no account's entry of it stays ahead
    // of the one just taken, or its next replies would look older than that entry.
    const recount = (key) => {
      for (const w of [wins, ...[...kept.values()].map((k) => k.wins)]) {
        for (const x of [w[key]?.seen?.[id], w[key]?.stale?.[id]]) if (x && x[2] > api) x[2] = api;
      }
    };
    let restarted = false;
    // A cache written before accounts were recorded (no `acctFrom`) is this account's, and one
    // written before plans were is this plan's when it names the same account.
    const untold = Boolean(who.plan) && old?.acct === who.acct && !('plan' in old);
    const same = !old || !('acctFrom' in old) || top === me || untold;
    // The windows this reading counts in: of the account at the top, not one whose last reading
    // of the session was counted for another account and is still that one.
    let counted = same ? WINDOWS.filter(([key]) => {
      const e = last(key);
      return !e || e === wins[key]?.seen?.[id] || fresh(e, reading[key], api);
    }) : [];
    let names = who;
    // Only a fresh reading names the plan: a redraw may still bring the other plan's last reply.
    if (untold && !counted.some(([key]) => key in reading && last(key) && fresh(last(key), reading[key], api))) {
      names = { ...named(old), acctFrom: old.acctFrom };
    }
    if (!same) {
      const any = kept.size || WINDOWS.some(([key]) => wins[key]);
      if (!any || WINDOWS.some(([key]) => key in reading && last(key) && fresh(last(key), reading[key], api))) {
        // This account's fresh reading: its windows go to the top, as it left them.
        counted = WINDOWS;
        const before = wins;
        const park = top !== null && running(before);
        wins = { ...kept.get(mine)?.wins };
        kept.delete(mine);
        if (park) kept.set(top, { at, wins: before, ...named(old) });
        // Windows of no known account, or none running, aren't kept: the sessions they knew are.
        if (!park) for (const [key] of WINDOWS) {
          const { [id]: _, ...stale } = { ...before[key]?.stale, ...before[key]?.seen, ...wins[key]?.stale };
          if (Object.keys(stale).length) wins[key] = { ...wins[key], stale: entries(stale) };
        }
      } else {
        for (const [key] of WINDOWS) if (id && key in reading) {
          const known = last(key);
          if (!known) {
            // Not seen yet: its reading is maybe the other account's until its next reply, in a
            // window the cache has no reading of too (`{ stale }` alone).
            const e = api === null ? [reading[key], now] : [reading[key], now, api];
            wins[key] = { ...wins[key], stale: entries({ ...wins[key]?.stale, [id]: e }) };
          } else if (api !== null && known[2] > api && known === kept.get(mine)?.wins[key]?.seen?.[id]) {
            recount(key); // last counted for this very account, and started again: its next reply is fresh
            restarted = true;
          }
        }
        names = { ...named(old), acctFrom: old.acctFrom };
      }
    }
    for (const [key] of counted) if (key in reading) {
      wins[key] = step(wins[key], reading[key], reading[key + 'Resets'], id, api, now);
      if (id && api !== null && wins[key].seen?.[id]?.[2] === api) recount(key);
    }
    const out = fields(wins);
    // Nothing new but `acctFrom` or another account's window that ended: no write, so the file's
    // time stays the reading's (its `at`).
    if (!restarted && JSON.stringify(out) === JSON.stringify({ ...old, accounts: undefined, acct: undefined, plan: undefined, acctFrom: undefined }) && nameOf(names) === top) return;
    const others = [...kept].sort((a, b) => b[1].at - a[1].at).slice(0, ACCOUNTS_MOST - 1);
    const accounts = Object.fromEntries(others.map(([a, k]) => [a, { at: k.at, ...(k.plan ? { acct: k.acct } : 'plan' in k && { plan: null }), ...fields(k.wins) }]));
    const next = JSON.stringify({ ...out, ...(others.length && { accounts }), ...names });
    if (next === text) return; // nothing new: an idle session's redraw
    writeFileSync(temp, next, { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } catch {
    try { unlinkSync(temp); } catch {}
  }
}

const input = readFileSync(0);
const reading = {};
try {
  const payload = JSON.parse(input);
  const limits = payload?.rate_limits;
  const now = Date.now();
  for (const [key, window, hours] of [['sevenDay', limits?.seven_day, 168], ['fiveHour', limits?.five_hour, 5]]) {
    const pct = window?.used_percentage;
    const reset = window?.resets_at;
    if (!Number.isFinite(pct) || pct < 0 || pct > 100 || !Number.isSafeInteger(reset)) continue;
    if (reset * 1000 <= now || reset * 1000 > now + (hours * 60 + 5) * 60_000) continue;
    reading[key] = Math.round(pct);
    reading[key + 'Resets'] = reset * 1000;
  }
  if (Object.keys(reading).length) save(reading, payload.session_id, payload.cost?.total_api_duration_ms);
} catch {} // No valid reading or no writable cache. Keep the statusline working.

if (process.argv[2] === '--' && process.argv[3]) {
  const result = spawnSync(process.argv[3], process.argv.slice(4), {
    input, stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (result.error) console.error('Unable to run the configured statusline:', result.error.code);
  process.exitCode = result.status ?? 1;
} else if (reading.sevenDay != null) {
  console.log(`week ${reading.sevenDay}%`);
} else if (reading.fiveHour != null) {
  console.log(`5h ${reading.fiveHour}%`);
}
