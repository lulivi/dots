// collect.mjs: Claude Code, Codex, Copilot, OpenCode, Mistral Vibe, Antigravity CLI and local subscription
// readings on this machine, as one JSON document.
//
//   node collect.mjs [flags]
//
// Flags:
//   --home <dir>    the home folder every source is read from (default: the user's)
//   --state <dir>   where history and caches are kept (default: <home>/.local/state/herdr-usage)
//   --no-state      read and write no history and no cache
//   --no-rg         don't use ripgrep even when it is on PATH
//   --now <ms>      the time to count days from (tests)
//   --no-devcontainers  skip Docker and show only host usage, without removing container history
//   --no-claude, --no-codex, --no-copilot, --no-opencode, --no-agy, --no-mistral  skip that agent and leave its history,
//                   limits and models out of the answer (kept on disk)
//   --docker-timeout <ms>  how long docker may take to answer (default 3000; a copy gets 10 times that)
//   --pretty        indent the JSON
//   --limits        local quota files and caches, optional Claude, Codex, Mistral and Copilot checks
//   --no-quotas     skip local quota files (for connected machines)
//   --claude-quota-network   allow Claude Code to read weekly account and Fable limits online
//   --codex-quota-network    allow Codex CLI to read ChatGPT account limits online
//   --mistral-quota-network  allow Vibe to read the monthly and weekly limits
//   --copilot-quota-network  allow Copilot CLI to refresh its quota online
//   --agy-quota-network  allow `agy usage --json` to refresh quotas (may contact its backend)
//   --agy-limits    only Agy's limits and limits.json: the sidebar's 5-minute poll
//   --omp-quotas    write omp's recorded limits as quota files first (ompQuotas, at most every 5 minutes)
//   --omp-quota-network  with --omp-quotas, ask omp for live limits (omp may contact every service
//                   it has a login or an API key for)
//   --no-omp-quotas  remove the quota files --omp-quotas wrote (ompOff)
//
// Environment:
//   VIBE_HOME           where Vibe keeps its files (default <home>/.vibe), unless --home is given
//   COPILOT_HOME        where Copilot CLI keeps its files (default <home>/.copilot), when --home
//                       is not given
//   COPILOT_CACHE_HOME  where Copilot CLI keeps its cache, with copilot-user-cache.json (default the
//                       platform's cache folder: %LOCALAPPDATA%\copilot, ~/Library/Caches/copilot,
//                       $XDG_CACHE_HOME/copilot), when --home is not given; LOCALAPPDATA and
//                       XDG_CACHE_HOME too
//   XDG_DATA_HOME, OPENCODE_DB  OpenCode's data root and database override, when --home is not given
//   HERDR_USAGE_SQLITE  empty: node:sqlite or sqlite3 on PATH. Tests can force "cli", "none" or
//                       a JSON command array (program and initial arguments) for the sqlite3 CLI.
//   HERDR_USAGE_DOCKER  the command run in place of `docker`, as a JSON array whose first item is the
//                       program and the rest its first arguments: ["node","/tmp/fake-docker.js"].
//                       For the tests, whose stand-in for docker is a script: Windows starts no
//                       script by its name. Unset or empty: `docker`, from PATH.
//   HERDR_USAGE_AGY     the command run in place of `agy`, as a JSON array of strings (for tests).
//   HERDR_USAGE_CLAUDE  the same for Claude Code's optional quota request.
//   HERDR_USAGE_COPILOT the same for Copilot CLI's optional quota request.
//   HERDR_USAGE_VIBE_APP_SERVER  the same for Vibe's optional quota request.
//   HERDR_USAGE_OMP     the same for omp's limits (--omp-quotas).
//
// Node >= 18, no dependencies. Prints one JSON document on stdout; errors go to
// stderr with exit code 1. Missing sources are empty parts, never errors.
//
// The document (v3):
//   rows      one per local day (and hour, for the last HOURLY_DAYS), agent, place, project, model
//             and subagent flag: replies (n), tokens (in: uncached input, out, cr: cache read, cw:
//             cache write) and cost in USD. Claude's cost is Claude Code's own; Codex's is an
//             estimate from CODEX_PRICES (est: true), worked out when the document is printed, so
//             a new price table re-prices the past. A model with no price has cost null. `where`:
//             host (this machine's transcripts), container (a dev container's, `box` its name) or
//             eval (a `claude plugin eval` run of the project, from its result file: tokens only
//             while its trace was kept, else its cost alone; the judge's cost a row with n 0)
//   sessions  sessions a day, per project (an eval run is one)
//   limits    claude: the statusline's reading as believed (claudeStep), its trail, its restarts
//             (resets of the limit inside the window) and earlier weeks; codex: the newest
//             rate_limits (primary, secondary, plan) and, for its weekly window, the reading, the
//             hourly trail, recent samples and its restarts (week: { pct, resets, trail, samples, restarts },
//             codexTrail) and the earlier weeks' peaks (weeks)
//             agy: optional Antigravity five-hour and weekly windows by model group
//             mistral: optional Vibe month and week
//             claudeOnline: optional weekly account and Fable limits, separate from the statusline
//             codexOnline: optional five-hour and weekly account windows, separate from sessions
//             copilotOnline: optional CLI snapshot, isolated from the cache and its history
//   cacheAt   local Copilot cache scan time, including scans that find no entry
//   quotas    additional readings from local files, by source, provider and optional account, with
//             `acct` when the file names the account (accountDigest), and Claude Code's readings of
//             the accounts it isn't on now (claudeSources())
//   limits.claude.acct, limits.codex.acct, limits.codexOnline.acct: the same digest, when known
//             A Claude reading that knows its organization has `plan` too (planDigest()), here and
//             in `quotas`: two plans on one email have one `acct`. omp's have `plan` alone while it
//             is signed in to both
//   codexLogin  --limits only: the host Codex login's digest and from when a session reading is its
//             ({ acct, since }, codexFrom()), for the widget, which reads the session file itself
//   quotasAt  time of that directory scan, even when it found no readings
//   claudeInstalled  true when Claude Code's projects directory is present locally
//   top       the TOP_MOST biggest sessions by tokens of the last TOP_DAYS, both agents, no eval run,
//             each with its models' tokens and cost (models: { model: [tok, cost or null, input,
//             output, cache write, cache read] })
//   recent    what each project spent in the last 60 and 15 minutes with each model (replies,
//             tokens, cost)
//   other     the models each agent ran that are not its own vendor's, by this machine's own
//             record (otherModels): { claude: [model], codex: [model] }. Their rows are as any
//             other's, with the cost Claude Code made up for them: the dialog sorts them out
//   older     Claude Code's own daily counts from before the first transcript
//   punch, punchDays, took (evals: { files, runs, traces, ms } when there is an eval result file)
//   off       the agents left out by a --no-<agent> flag
//
// Copilot (copilotLine): its rows carry `pr`, its calls' multipliers (the record's `cost`, not
// dollars), `aiu`, their AI Credits when the record has them, and `byok: true` for a
// call on the person's own key (neither, out of the quota). Its cost is null. limits.copilot is
// the newest premium_interactions snapshot: { at, entitlement, unlimited, tb (billed by tokens,
// if the cache says), month: { pct, resets, trail, samples, restarts } } and the earlier months'
// peaks (months), kept in copilot.json.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const V = 3; // the document
const STATE_V = 1; // history.json and limits.json
const PATHS_V = 1; // history.json's `paths`: its Windows paths are mapped as a scan maps them now (remapHistory)
const TOP_DAYS = 31; // `top`: sessions whose last reply is this recent
const TOP_MOST = 60;
// Codex's weekly window: readings whose reset is this close to another's are of the same window.
// resets_at jitters by a few seconds between readings, and once was seen 90 minutes off.
const CODEX_JITTER_MS = 3 * 3600000;
const CODEX_WEEK_MIN = 10080;
const CODEX_SAMPLE_MS = 90 * 60000; // Recent weekly readings for pace.js burn().
const PUNCH_DAYS = 28; // `punch`: this many full days before today, and today
const RECENT_MS = 60 * 60000; // `recent`: the projects with a reply this recent
const RECENT_SHORT_MS = 15 * 60000;
const HOURLY_DAYS = 8; // the days (today included) whose rows keep their hour
const SETTLED_DAYS = 2; // a day at least this old is merged into history
const TRAIL_WEEKS = 12; // weekly-limit trails kept
const CACHE_WINDOWS = 64; // bounded across login entries and resets
const TRAIL_MONTHS = 13; // Copilot's monthly ones, the current month and 12 earlier
// A weekly reading this many points under the believed one can be a reset of the limit, not
// noise (two servers a tick apart). Claude's (claudeStep) and Codex's (codexTrail) are believed
// once a second reading at least CONFIRM_MS later says it too (Claude's at once when its
// statusline saw the reset).
const CHECK_POINTS = 3;
const CONFIRM_MS = 10 * 60000;
// Codex's token_count events of one file this close in time are a copy of another thread's
// history (a sub-agent's thread starts with its parent's, stamped at its own start): their limits
// are that thread's old readings, and are left out.
const CODEX_BURST_MS = 50;
const HEAD_MOST = 1 << 20; // bytes read from a transcript's start to find its first cwd
const LOCK_WAIT = 15000;
const LOCK_STALE = 60000;

// Codex's files carry no cost: it is estimated from OpenAI's API prices, USD per 1M tokens:
// [input, cached input, output, cache write or null]. Fetched 2026-11-25 from OpenAI's pricing
// page, standard tier, prompts under 272K tokens (the long-context surcharge is ignored). The
// cache-write column is the 30-minute price (the page also lists a 12-hour one). Cache
// writes without a price of their own are priced as input; reasoning tokens are output (Codex
// counts them in output_tokens). A model not listed has no price. To update: edit this table,
// say when it was fetched, and run the tests (collect.test.mjs).
const CODEX_PRICES = {
  'gpt-6.2-sol': [2.00, 0.10, 10.00, 2.50],
  'gpt-6.1-sol': [2.00, 0.10, 10.00, 2.50],
  'gpt-6.3-astra': [8.00, 0.40, 40.00, 10.00], // OpenAI model page, 2026-12-12
  'gpt-6.2-astra': [8.00, 0.40, 40.00, 10.00],
  'gpt-6-astra': [10.00, 1.00, 50.00, 12.50],
  'gpt-6-luna': [0.10, 0.01, 0.50, 0.125],
  'gpt-5.6-sol': [4.00, 0.40, 20.00, 5.00], // promotional price until 2026-11-30
  'gpt-5.6-terra': [2.00, 0.20, 12.00, 2.50],
  'gpt-5.6-luna': [0.20, 0.02, 1.20, 0.25],
  'gpt-5.5': [5.00, 0.50, 30.00, null],
  'gpt-5.4': [2.50, 0.25, 15.00, null],
  'gpt-5.4-mini': [0.75, 0.075, 4.50, null],
  'gpt-5.3-codex': [1.75, 0.175, 14.00, null],
  'gpt-5.2-codex': [1.75, 0.175, 14.00, null],
  'gpt-5.2': [1.75, 0.175, 14.00, null],
  'gpt-5.1-codex-mini': [0.25, 0.025, 2.00, null],
  // No public price. An assumption, by the owner's choice: priced as gpt-5.6-luna.
  'codex-auto-review': [0.20, 0.02, 1.20, 0.25],
};
// The estimate for tokens { in (uncached), out, cr (cached), cw } of a model, or null.
function codexCost(model, t) {
  const p = Object.prototype.hasOwnProperty.call(CODEX_PRICES, model) ? CODEX_PRICES[model] : null;
  if (!p) return null;
  return ((t.in || 0) * p[0] + (t.cr || 0) * p[1] + (t.out || 0) * p[2] + (t.cw || 0) * (p[3] ?? p[0])) / 1e6;
}
const tokSum = (t) => (t.in || 0) + (t.out || 0) + (t.cr || 0) + (t.cw || 0);

// Other models (issue #38): the models that are not Anthropic's through Claude Code or OpenAI's
// through Codex. They may run on the person's own machine (Ollama, LM Studio) or be another
// vendor's, paid (DeepSeek, GLM, a gateway's): the transcripts don't say which, only that the agent
// has no price for them. Claude Code run against such a model (through ANTHROPIC_BASE_URL) counts
// it at its default model's price and sets `hasUnknownModelCost` on the session's cost-state (read
// in Claude Code 2.1.337's own code: no price found marks the flag and takes the default model's
// price, else a built-in one). The flag is the session's, not a model's, and it stays set: a
// resumed or forked session inherits it, and an older Claude Code sets it for a Claude model
// released after it. So a model is other when it ran in a flagged session and never in one without
// the flag, and its name doesn't say Claude. Codex: a session's `model_provider` other than
// OpenAI's (ollama, lmstudio, the older oss, a provider of the person's config), for a model never
// run on OpenAI's and with no price in CODEX_PRICES. What each machine saw is kept in models.json,
// so a model stays other after its transcripts are gone. Another vendor's model served under a
// Claude name (DeepSeek and Z.ai accept Claude names and answer with their own models), and a
// Claude or OpenAI model served under a name of its own, can't be told from this: the person says
// so in Agent Usage settings, and the dialog applies it, with the prices they give.
// seen: { claude: { flagged: Set, priced: Set }, codex: { ... } } → { claude: [model], codex: [model] }
function otherModels(seen) {
  const out = {};
  for (const agent of ['claude', 'codex']) {
    const s = seen[agent];
    const paid = agent === 'claude' ? (m) => /claude/i.test(m) : (m) => Object.prototype.hasOwnProperty.call(CODEX_PRICES, m);
    out[agent] = [...s.flagged].filter((m) => !s.priced.has(m) && !paid(m)).sort();
  }
  return out;
}
const isOpenAI = (provider) => typeof provider !== 'string' || provider === '' || provider.toLowerCase() === 'openai';

const CLAUDE_NEEDLES = ['"usage":{', '"type":"cost-state"', '"type":"ai-title"'];
const CODEX_NEEDLES = ['"type":"session_meta"', '"type":"turn_context"', '"type":"token_count"'];
const COPILOT_NEEDLES = ['"type":"assistant.message"', '"type":"session.model_change"', '"type":"session.shutdown"', '"type":"session.start"', '"type":"session.resume"', '"type":"session.usage_record"', '"premium_interactions":{'];
const NEEDLES = { claude: CLAUDE_NEEDLES, codex: CODEX_NEEDLES, copilot: COPILOT_NEEDLES, mistral: ['"completion_succeeded"', '"agent_config"'] };
const AGENTS = [...Object.keys(NEEDLES), 'opencode', 'agy'];
// These keep their own state by conversation, so their rows never enter history.json.
const OWN_HISTORY = new Set(['agy', 'mistral']);

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const o = { home: null, state: undefined, rg: true, now: null, pretty: false, help: false, limits: false,
    quotas: true, agyLimits: false, agyQuotaNetwork: false, claudeQuotaNetwork: false, codexQuotaNetwork: false, copilotQuotaNetwork: false,
    ompQuotas: false, ompQuotaNetwork: false, ompOff: false, devcontainers: true, dockerTimeout: 3000, off: [] };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline = null;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) { inline = a.slice(eq + 1); a = a.slice(0, eq); }
    const val = () => {
      if (inline !== null) return inline;
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--home') o.home = val();
    else if (a === '--state') o.state = val();
    else if (a === '--no-state') o.state = null;
    else if (a === '--no-rg') o.rg = false;
    else if (a === '--now') { o.now = Number(val()); if (!Number.isFinite(o.now)) throw new Error('--now needs a number of ms'); }
    else if (a === '--no-devcontainers') o.devcontainers = false;
    else if (a === '--no-quotas') o.quotas = false;
    else if (a === '--agy-limits') o.agyLimits = true;
    else if (a === '--agy-quota-network' && inline === null) o.agyQuotaNetwork = true;
    else if (a === '--claude-quota-network' && inline === null) o.claudeQuotaNetwork = true;
    else if (a === '--mistral-quota-network' && inline === null) o.mistralQuotaNetwork = true;
    else if (a === '--codex-quota-network' && inline === null) o.codexQuotaNetwork = true;
    else if (a === '--copilot-quota-network' && inline === null) o.copilotQuotaNetwork = true;
    else if (a === '--omp-quotas' && inline === null) o.ompQuotas = true;
    else if (a === '--omp-quota-network' && inline === null) o.ompQuotaNetwork = true;
    else if (a === '--no-omp-quotas' && inline === null) o.ompOff = true;
    else if (/^--no-/.test(a) && AGENTS.includes(a.slice(5))) { if (!o.off.includes(a.slice(5))) o.off.push(a.slice(5)); }
    else if (a === '--docker-timeout') { o.dockerTimeout = Number(val()); if (!Number.isFinite(o.dockerTimeout) || o.dockerTimeout <= 0) throw new Error('--docker-timeout needs a number of ms'); }
    else if (a === '--pretty') o.pretty = true;
    else if (a === '--limits') o.limits = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown flag ${argv[i]}`);
  }
  return o;
}

// ---------------------------------------------------------------- time

const pad = (n) => (n < 10 ? '0' : '') + n;
const partsCache = new Map();
function localParts(ms) {
  const k = Math.floor(ms / 60000); // every zone offset is a whole number of minutes
  let p = partsCache.get(k);
  if (!p) {
    const t = new Date(ms);
    p = { d: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`, h: t.getHours(), dow: (t.getDay() + 6) % 7 };
    partsCache.set(k, p);
  }
  return p;
}
function dayShift(d, k) {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(y, m - 1, dd + k, 12);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

// ---------------------------------------------------------------- files

function exists(p) { try { fs.statSync(p); return true; } catch { return false; } }
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
function readJson(p) {
  let text;
  try { text = fs.readFileSync(p, 'utf8'); } catch { return undefined; }
  try { return JSON.parse(text); } catch { return undefined; }
}

// Every regular *.jsonl under root, symlinks not followed (as ripgrep does).
function walk(root, out) {
  let ents;
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  for (const e of ents) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return ents;
}

// Calls onLine(start, end) for each whole line of data that holds one of the needles.
function matchLines(data, needles, onLine) {
  const hits = [];
  for (const nd of needles) {
    let i = 0;
    while ((i = data.indexOf(nd, i)) !== -1) {
      const s = i === 0 ? 0 : data.lastIndexOf(10, i - 1) + 1;
      let e = data.indexOf(10, i);
      if (e < 0) e = data.length;
      hits.push(s, e);
      i = e + 1;
    }
  }
  if (needles.length > 1 && hits.length > 2) {
    const pairs = [];
    for (let j = 0; j < hits.length; j += 2) pairs.push([hits[j], hits[j + 1]]);
    pairs.sort((a, b) => a[0] - b[0]);
    let last = -1;
    for (const [s, e] of pairs) if (s !== last) { last = s; onLine(s, e); }
  } else {
    for (let j = 0; j < hits.length; j += 2) onLine(hits[j], hits[j + 1]);
  }
}

// The plain Node prefilter: reads a file in large pieces and decodes only the lines that match.
function scanFile(file, needles, onLine, requireNewline = false) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return; }
  const CH = 1 << 20;
  const buf = Buffer.allocUnsafe(CH);
  let pending = [];
  const emit = (data) => matchLines(data, needles, (s, e) => onLine(data.toString('utf8', s, e)));
  try {
    for (;;) {
      let n;
      try { n = fs.readSync(fd, buf, 0, CH, null); } catch { break; }
      if (n === 0) break;
      const chunk = buf.subarray(0, n);
      const last = chunk.lastIndexOf(10);
      if (last < 0) { pending.push(Buffer.from(chunk)); continue; }
      let data;
      if (pending.length) { pending.push(chunk.subarray(0, last + 1)); data = Buffer.concat(pending); pending = []; }
      else data = chunk.subarray(0, last + 1);
      emit(data);
      if (last + 1 < n) pending.push(Buffer.from(chunk.subarray(last + 1)));
    }
    if (pending.length && !requireNewline) emit(Buffer.concat(pending));
  } finally {
    fs.closeSync(fd);
  }
}

function hasRg() {
  try { return spawnSync('rg', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0; } catch { return false; }
}

// ripgrep prefilter: onLine(file, line) for every matching line under roots.
function rgScan(roots, needles, onLine, glob = '*.jsonl') {
  return new Promise((resolve, reject) => {
    const args = ['--no-config', '-uu', '-a', '-F', '-H', '--null', '-N', '--no-heading', '--color', 'never', '-g', glob];
    for (const n of needles) args.push('-e', n);
    args.push('--', ...roots);
    const rg = spawn('rg', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let pending = [];
    let err = '';
    const line = (b, s, e) => {
      const z = b.indexOf(0, s);
      if (z < 0 || z >= e) return;
      onLine(b.toString('utf8', s, z), b.toString('utf8', z + 1, e));
    };
    rg.stdout.on('data', (chunk) => {
      let s = 0;
      let nl = chunk.indexOf(10);
      if (nl < 0) { pending.push(chunk); return; }
      if (pending.length) {
        pending.push(chunk.subarray(0, nl));
        const b = Buffer.concat(pending);
        pending = [];
        line(b, 0, b.length);
        s = nl + 1;
        nl = chunk.indexOf(10, s);
      }
      while (nl >= 0) { line(chunk, s, nl); s = nl + 1; nl = chunk.indexOf(10, s); }
      if (s < chunk.length) pending.push(chunk.subarray(s));
    });
    rg.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    rg.on('error', reject);
    rg.on('close', (code) => {
      if (pending.length) { const b = Buffer.concat(pending); line(b, 0, b.length); }
      // 1: nothing matched; 2: some file could not be read (the walk skips those too)
      if (code === 0 || code === 1 || code === 2) resolve();
      else reject(new Error(`rg exited with ${code}: ${err.trim()}`));
    });
  });
}

// The first top-level cwd in a transcript.
function firstCwd(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let pending = [];
    let read = 0;
    const look = (s) => {
      try { const o = JSON.parse(s); return o && typeof o.cwd === 'string' && o.cwd ? o.cwd : null; } catch { return null; }
    };
    while (read < HEAD_MOST) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      read += n;
      let s = 0;
      let nl = buf.indexOf(10);
      while (nl >= 0 && nl < n) {
        let text;
        if (pending.length) { pending.push(buf.subarray(0, nl)); text = Buffer.concat(pending).toString('utf8'); pending = []; }
        else text = buf.toString('utf8', s, nl);
        const c = look(text);
        if (c) return c;
        s = nl + 1;
        nl = buf.indexOf(10, s);
      }
      if (s < n) pending.push(Buffer.from(buf.subarray(s, n)));
    }
    if (pending.length) return look(Buffer.concat(pending).toString('utf8'));
    return null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------- sources

// A Windows path: a drive letter, then a slash either way (C:\Users\me\app). Only such a path has
// `\` between its parts and is the same in any case: on macOS and Linux a backslash is a legal
// character in a folder's name. Paths are printed as they were read; reduce.js rewrites them.
const WIN_PATH = /^[a-z]:[\\/]/i;
const baseName = (p) => (WIN_PATH.test(p) ? path.win32 : path.posix).basename(p);

function expandHome(p, home) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return path.resolve(p);
}

// copilotHome: Copilot CLI's folder (COPILOT_HOME, else <home>/.copilot). off: agents not read.
function findSources(home, copilotHome = path.join(home, '.copilot'), off = [], vibeHome = path.join(home, '.vibe')) {
  const src = [];
  const add = (agent, roots) => {
    const r = off.includes(agent) ? [] : roots.filter(isDir);
    if (r.length) src.push({ id: src.length, agent, where: 'host', box: null, project: null, roots: r, files: [], bytes: 0 });
  };
  add('claude', [path.join(home, '.claude', 'projects')]);
  add('codex', [path.join(home, '.codex', 'sessions'), path.join(home, '.codex', 'archived_sessions')]);
  add('copilot', [path.join(copilotHome, 'session-state')]);
  add('mistral', [path.join(vibeHome, 'logs', 'session', 'unified')]);
  for (const s of src) {
    for (const r of s.roots) {
      const entries = walk(r, s.files);
      if (s.agent === 'mistral') s.sessions = entries.filter(e => e.isDirectory()).map(e => path.join(r, e.name));
    }
    s.files.sort();
    s.fileTimes = new Map();
    for (const f of s.files) {
      try {
        const st = fs.statSync(f);
        s.bytes += st.size;
        // A session can continue for days. Appending a later turn does
        // not make the older usage in the same file a new source.
        const first = st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, st.mtimeMs) : st.mtimeMs;
        s.fileTimes.set(f, { first, last: st.mtimeMs, changed: st.ctimeMs });
      } catch {}
    }
  }
  return src;
}

// ---------------------------------------------------------------- OpenCode, on the host

function openCodeFile(home, useEnv) {
  const root = (useEnv && process.env.XDG_DATA_HOME) || path.join(home, '.local', 'share');
  const file = useEnv && process.env.OPENCODE_DB;
  return path.resolve(root, 'opencode', file && file !== ':memory:' ? file : 'opencode.db');
}

function hasWalSidecars(file) {
  return fs.existsSync(file + '-wal') || fs.existsSync(file + '-shm');
}

// SQLite normally opens a WAL and its shared-memory index even for a read-only connection.
// A checkpointed and closed WAL database needs neither. A live WAL must be read with its locks.
function sqliteTarget(file) {
  const header = Buffer.alloc(20);
  const fd = fs.openSync(file, 'r');
  try { if (fs.readSync(fd, header, 0, header.length, 0) < header.length) return file; } finally { fs.closeSync(fd); }
  if (header.toString('latin1', 0, 16) === 'SQLite format 3\0' && (header[18] === 2 || header[19] === 2)
      && !hasWalSidecars(file)) {
    return pathToFileURL(path.resolve(file)).href + '?mode=ro&immutable=1';
  }
  return file;
}

async function nativeSqlite() {
  // Earlier experimental builds ignore readOnly. Use the CLI on those releases.
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) return;
  const emit = process.emitWarning;
  process.emitWarning = function (warning, type, ...args) {
    if ((type?.type ?? type ?? warning?.name) === 'ExperimentalWarning' && /sqlite/i.test(String(warning))) return;
    return emit.call(this, warning, type, ...args);
  };
  try { return (await import('node:sqlite')).DatabaseSync; }
  catch (e) { if (e.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw e; }
  finally { process.emitWarning = emit; }
}

async function querySqlite(file, queryRows) {
  const mode = process.env.HERDR_USAGE_SQLITE;
  if (mode === 'none') throw new Error('SQLite unavailable');
  const DatabaseSync = !mode && await nativeSqlite();
  const real = fs.realpathSync(file);
  const read = target => readSqliteTarget(target, DatabaseSync, mode, queryRows);
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = fs.statSync(real);
    const target = sqliteTarget(real);
    if (target === real) return read(real);

    let rows, error;
    try { rows = read(target); } catch (e) { error = e; }
    // A writer can commit while an immutable reader is ignoring the WAL, then checkpoint
    // and remove the sidecars before the read finishes. Discard that read in either case.
    const after = fs.statSync(real);
    if (!hasWalSidecars(real) && before.mtimeMs === after.mtimeMs && before.size === after.size) {
      if (error) throw error;
      return rows;
    }
  }
  throw new Error('SQLite database changed while reading');
}

function readSqliteTarget(target, DatabaseSync, mode, queryRows) {
  if (DatabaseSync) {
    let db;
    try {
      db = new DatabaseSync(target, { readOnly: true, timeout: 1000 });
      db.exec('PRAGMA busy_timeout = 1000');
      return queryRows(sql => db.prepare(sql).all());
    } catch (e) {
      // Older native SQLite builds treat an immutable URI as a literal filename. Let the
      // CLI open the same URI; only an open failure (SQLITE_CANTOPEN) takes this fallback.
      if (db || !target.startsWith('file:') || (e.errcode & 0xff) !== 14) throw e;
    } finally { db?.close(); }
  }
  const cmd = mode && mode !== 'cli' ? JSON.parse(mode) : ['sqlite3'];
  if (!Array.isArray(cmd) || !cmd.length || !cmd.every(arg => typeof arg === 'string')) throw new Error('Invalid HERDR_USAGE_SQLITE command');
  return queryRows(sql => {
    const r = spawnSync(cmd[0], [...cmd.slice(1), '-readonly', '-json', '-cmd', '.timeout 1000', target, sql],
      { encoding: 'utf8', timeout: 15000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(r.stderr || `sqlite3 exited ${r.status}`);
    return JSON.parse(r.stdout.trim() || '[]');
  });
}

// The accounting query sees one snapshot, including parents with no messages. Only the
// columns used below cross the CLI boundary, never the conversation or a message's parts.
function openCodeRows(query) {
  const tables = new Set(query("SELECT name FROM sqlite_master WHERE type = 'table'").map(r => r.name));
  const sessions = [], usage = [];
  const ts = "coalesce(m.time_created, json_extract(m.data, '$.time.created'))";
  const columns = table => new Set(query(`PRAGMA table_info('${table}')`).map(r => r.name));
  function replies(table, version, role, model, dir, seq = 'NULL') {
    return `SELECT 'reply', s.id, m.id, NULL, ${dir}, json_extract(m.data, '${model}'), ${ts},
                   json_extract(m.data, '$.tokens'), json_extract(m.data, '$.cost'), ${seq}, NULL
              FROM ${table} m JOIN sessions s ON s.id = m.session_id AND s.version = ${version}
             WHERE ${role} = 'assistant' AND (s.created IS NULL OR ${ts} >= s.created)`;
  }
  if (tables.has('session_v2')) {
    const cols = columns('session_v2');
    const col = name => cols.has(name) ? name : 'NULL';
    sessions.push(`SELECT id, 2, ${col('parent_id')}, ${col('title')}, ${col('directory')},
                          json_extract(${col('model')}, '$.id'), ${col('time_created')}, ${col('time_updated')} FROM session_v2`);
    if (tables.has('session_message')) {
      const seq = columns('session_message').has('seq') ? 'm.seq' : 'NULL';
      usage.push(replies('session_message', 2, 'm.type', '$.model.id', 's.directory', seq));
      usage.push(`SELECT 'switch', s.id, m.id, NULL, json_extract(m.data, '$.location.directory'), NULL,
                         ${ts}, NULL, NULL, ${seq}, json_extract(m.data, '$.previous.location.directory')
                    FROM session_message m JOIN sessions s ON s.id = m.session_id AND s.version = 2
                   WHERE m.type = 'location-switched' AND (s.created IS NULL OR ${ts} >= s.created)`);
    }
    if (tables.has('event')) {
      const seq = columns('event').has('seq') ? 'e.seq' : 'NULL';
      usage.push(`SELECT 'compaction', s.id, e.id, NULL, s.directory,
              coalesce(nullif(json_extract(e.data, '$.model.id'), ''), s.model),
              CASE WHEN e.created > 0 THEN e.created ELSE coalesce(nullif(s.updated, 0), s.created) END,
              json_extract(e.data, '$.tokens'), json_extract(e.data, '$.cost'), ${seq}, NULL
         FROM event e JOIN sessions s ON s.id = e.aggregate_id AND s.version = 2
        WHERE e.type LIKE 'session.usage.recorded.%' AND json_extract(e.data, '$.source') = 'compaction'`);
      usage.push(`SELECT 'location', s.id, e.id, NULL, json_extract(e.data, '$.location.directory'), NULL,
                         e.created, NULL, NULL, ${seq}, NULL
                    FROM event e JOIN sessions s ON s.id = e.aggregate_id AND s.version = 2
                   WHERE e.type LIKE 'session.created.%' OR e.type LIKE 'session.moved.%'`);
    }
  }
  if (tables.has('session') && tables.has('message')) {
    const unmigrated = tables.has('session_v2') ? 'WHERE NOT EXISTS (SELECT 1 FROM session_v2 v WHERE v.id = s.id)' : '';
    sessions.push(`SELECT id, 1, parent_id, title, directory, NULL, time_created, NULL FROM session s ${unmigrated}`);
    usage.push(replies('message', 1, "json_extract(m.data, '$.role')", '$.modelID',
      "coalesce(nullif(s.directory, ''), json_extract(m.data, '$.path.cwd'))"));
  }
  if (!sessions.length) return [];
  const metadata = `SELECT 'session' AS kind, id AS sid, parent AS id, title, directory, model,
                           NULL AS ts, NULL AS tokens, NULL AS cost, NULL AS seq, NULL AS previous FROM sessions`;
  return query(`WITH sessions(id, version, parent, title, directory, model, created, updated) AS (
    ${sessions.join(' UNION ALL ')}
  ) ${[metadata, ...usage].join(' UNION ALL ')}`);
}

// The projected message and its durable event share a sequence within their session. When only
// the time is comparable (in particular for a child's activity), a move takes effect at that time.
function openCodeDirAt(s, ts, seq) {
  const bySeq = seq != null && s.switches != null;
  const moves = bySeq ? s.switches : s.locations;
  if (!moves) return s.dir;
  let lo = 0, hi = moves.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2), move = moves[mid];
    const active = bySeq ? move.seq <= seq : move.ts < ts ||
      (move.ts === ts && (seq == null || move.seq == null || move.seq <= seq));
    if (active) lo = mid + 1;
    else hi = mid;
  }
  return lo ? moves[lo - 1].dir : moves[0].previous ?? s.dir;
}

async function readOpenCode(file) {
  const source = { agent: 'opencode', where: 'host' };
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    const rows = await querySqlite(file, openCodeRows);
    const sessions = new Map();
    const text = value => typeof value === 'string' && value ? value : null;
    for (const r of rows) if (r.kind === 'session') {
      sessions.set(r.sid, { id: r.sid, parent: r.id, title: text(r.title), dir: text(r.directory), messages: [], models: new Map() });
    }
    const replies = new Set(), events = new Set();
    const num = n => Number.isFinite(n) && n > 0 ? n : 0;
    for (const r of rows) {
      if (r.kind === 'session' || !Number.isFinite(r.ts)) continue;
      const s = sessions.get(r.sid), dir = text(r.directory);
      if (r.kind === 'switch' || r.kind === 'location') {
        if (dir) {
          const moves = r.kind === 'switch' ? (s.switches ??= []) : (s.locations ??= []);
          moves.push({ ts: r.ts, seq: r.seq, dir, previous: text(r.previous) });
        }
        continue;
      }
      const auxiliary = r.kind === 'compaction';
      const seen = auxiliary ? events : replies;
      if (seen.has(r.id)) continue;
      // Keep a separately recorded charge even if this step's token counters cannot be read.
      let t;
      try { t = JSON.parse(r.tokens); } catch {}
      if (!t || typeof t !== 'object' || Array.isArray(t)) t = {};
      const cost = num(r.cost) || null;
      const m = { ts: r.ts, seq: r.seq, model: text(r.model) ?? (auxiliary ? null : 'unknown'), dir: dir ?? '/',
        in: num(t.input), out: num(t.output) + num(t.reasoning), cr: num(t.cache?.read), cw: num(t.cache?.write), cost, count: auxiliary ? 0 : 1 };
      if (!tokSum(m) && cost === null) continue;
      seen.add(r.id);
      s.messages.push(m);
      s.dir ??= dir;
      if (!auxiliary) used(s.models, m, cost);
    }
    for (const s of sessions.values()) {
      if (!s.switches && !s.locations) continue;
      // A move can survive only as an event after a revert, or predate location-switched messages.
      const merged = new Map();
      for (const move of [...(s.switches ?? []), ...(s.locations ?? [])]) {
        const key = move.seq ?? `${move.ts}:${move.dir}`;
        const existing = merged.get(key);
        if (!existing) merged.set(key, move);
        else {
          if (existing.ts <= 0 && move.ts > 0) existing.ts = move.ts;
          existing.previous ??= move.previous;
        }
      }
      const moves = [...merged.values()];
      // A creation event in the current folder alone gives the same answer at every time.
      if (moves.length === 1 && moves[0].dir === s.dir && moves[0].previous == null) {
        s.switches = null;
        s.locations = null;
        continue;
      }
      s.switches = moves.every(m => m.seq != null) ? [...moves].sort((a, b) => a.seq - b.seq) : null;
      // At equal times an unsequenced move is already in effect. OpenCode sequences start at zero.
      s.locations = moves.sort((a, b) => a.ts - b.ts || (a.seq ?? -1) - (b.seq ?? -1));
      for (const m of s.messages) m.dir = openCodeDirAt(s, m.ts, m.seq) || '/';
    }
    return { sessions, source: { ...source, box: null, files: 1, bytes: stat.size } };
  } catch (e) {
    return { source: { ...source, error: firstLine(e.message) } };
  }
}

// ---------------------------------------------------------------- Optional quota commands

// The account a reading is of, the same whichever tool read it, so the app can show one
// subscription once (`acct`). provider: Agent Usage's slug (claude, codex), not the tool's. Only
// this digest leaves the producer: never the raw id, email or name.
const ACCT = /^[0-9a-f]{64}$/;
const accountDigest = (provider, id) => createHash('sha256').update(`agent-usage-account:${provider}:${id}`).digest('hex');
// One email can have a Team seat and a plan of its own: two limits under one Claude account ID,
// told apart by the organization. `plan` names one of them, beside `acct`, also as a digest only
// (claude-statusline.mjs has the same formula).
const planDigest = (id, org) => accountDigest('claude', `${id}|org:${org}`);
// What a Claude reading's history is kept under: its plan when it names one, else its account.
const nameOf = (r) => r.plan ?? r.acct;

// The account a Codex sign-in file (`doc`, a parsed auth.json) is of. The file holds the tokens too:
// nothing of it but this digest is ever kept, printed or logged. → digest, or null (an API key)
function codexAcctOf(doc) {
  const id = doc?.tokens?.account_id;
  return typeof id === 'string' && id ? accountDigest('codex', id) : null;
}

// Codex CLI's ChatGPT login on the host: the account of the auth.json beside the transcripts read
// (<home>/.codex; $CODEX_HOME's sessions aren't read, so neither is its login), and since when the
// file is what it is (`at`, its ctime: a login, a token refresh or a switcher's rename moves it). An
// API key login has none. Read before the stat: a login in between only makes `at` later.
// → { acct, at } or null
function codexLogin(home) {
  const file = path.join(home, '.codex', 'auth.json');
  const acct = codexAcctOf(readJson(file));
  if (!acct) return null;
  try { return { acct, at: fs.statSync(file).ctimeMs }; } catch { return null; }
}

// The account the Codex history in limits.json is of (`codexAcct`), and since when (`codexSince`).
// A host login of another account is a switch: the weeks are kept under the account they are of
// (`codexOthers`: { digest: { at, weeks } }, at the switch's time), the new one's come back, and a
// host transcript's reading from before the time auth.json became the new login's is the account's
// before, never this one's (history() leaves it out). `codexPast` keeps who was signed in until
// then ([digest, from (null: always), to], oldest first), so a reading no full collection had seen
// at the switch still reaches its own account (codexLate()). The switch's time is kept: a token
// refresh moves auth.json later but keeps the account, and changes nothing. History kept before
// accounts were recorded is the first account's (no `codexSince`). → whether `l` changed
function codexAccount(l, login) {
  if (!login || l.codexAcct === login.acct) return false;
  if (l.codexAcct !== undefined) {
    const others = new Map(accountEntries(l.codexOthers));
    others.set(l.codexAcct, { at: login.at, weeks: l.codexWeeks ?? {} });
    l.codexWeeks = plain(others.get(login.acct)?.weeks);
    others.delete(login.acct);
    l.codexOthers = newestAccounts(others);
    l.codexPast = [...codexPast(l), [l.codexAcct, l.codexSince ?? null, login.at]].slice(-CODEX_PAST);
    l.codexSince = login.at;
  }
  l.codexAcct = login.acct;
  return true;
}

const CODEX_PAST = 64; // sign-ins kept: a reading of an older one has long been collected
const codexPast = (l) => (Array.isArray(l.codexPast) ? l.codexPast : [])
  .filter((p) => Array.isArray(p) && ACCT.test(p[0]) && (p[1] === null || Number.isFinite(p[1])) && Number.isFinite(p[2]));

// What limits.json keeps of the accounts not in use, by digest: valid entries, and the newest.
const ACCOUNTS_KEPT = 8; // the current one included
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const accountEntries = (v) => Object.entries(plain(v)).filter(([a, e]) => ACCT.test(a) && e && typeof e === 'object');
const newestAccounts = (map) => (map.size
  ? Object.fromEntries([...map].sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, ACCOUNTS_KEPT - 1)) : undefined);

// From when a host transcript's reading is the login's: since the recorded switch to it, or all of
// them when none was recorded. Without that record (no state, or limits.json of another account),
// since auth.json became what it is.
const codexFrom = (l, login) => (l && l.codexAcct === login.acct ? l.codexSince ?? null : login.at);

function quotaCommand(name, home, customHome) {
  const mock = process.env['HERDR_USAGE_' + name.toUpperCase().replaceAll('-', '_')];
  if (mock) {
    try {
      const cmd = JSON.parse(mock);
      if (Array.isArray(cmd) && cmd.length && cmd.every(a => typeof a === 'string' && a)) return cmd;
    } catch {}
    return null;
  }
  // An explicit --home selects a data directory. Never run programs from a fixture.
  if (customHome) return null;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd'] : [''];
  const dirs = [path.join(home, '.local', 'bin')];
  const agy = path.join(home, '.gemini', 'antigravity-cli');
  if (name === 'agy') dirs.push(path.join(agy, 'bin'));
  if (name !== 'agy' || isDir(agy)) dirs.push(...(process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute));
  for (const root of dirs) for (const ext of exts) {
    const file = path.join(root, name + ext);
    if (exists(file)) return [file];
  }
  return null;
}

// The launcher can exit while a descendant still owns the output pipe.
// On Windows put the supervisor itself into a kill-on-close job before
// starting anything. Its non-inheritable handle lives until the supervisor
// exits, so cleanup never needs a lookup by a possibly recycled process id.
const WINDOWS_QUOTA = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Usage -Name QuotaJob -MemberDefinition @'
[DllImport("kernel32.dll")]
static extern IntPtr CreateJobObject(IntPtr attributes, string name);
[DllImport("kernel32.dll")]
static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits info, int size);
[DllImport("kernel32.dll")]
static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

[StructLayout(LayoutKind.Sequential)]
struct Limits {
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    public long processTime, jobTime;
    public uint flags;
    public UIntPtr minWorkingSet, maxWorkingSet;
    public uint activeProcesses;
    public UIntPtr affinity;
    public uint priority, scheduling;
    public ulong reads, writes, other, readBytes, writtenBytes, otherBytes;
    public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
}

public static void Enter() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    var info = new Limits { flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (job == IntPtr.Zero ||
        !SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(info)) ||
        !AssignProcessToJobObject(job, System.Diagnostics.Process.GetCurrentProcess().Handle))
        throw new InvalidOperationException("Cannot contain the quota command");
}
'@
[Usage.QuotaJob]::Enter()
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.FileName = $env:HERDR_QUOTA_EXE
$start.Arguments = $env:HERDR_QUOTA_ARGS
$start.RedirectStandardOutput = $true
$process = [System.Diagnostics.Process]::Start($start)
# Pass binary RPC frames unchanged. Wait for EOF even if the launcher exits.
$process.StandardOutput.BaseStream.CopyTo([Console]::OpenStandardOutput())
$process.WaitForExit()
exit $process.ExitCode
`;

// ProcessStartInfo on Windows PowerShell takes a single argument string.
// Quote each native argument separately, including trailing backslashes.
const winArg = value => '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, s => s + s) + '"';

function spawnQuota(cmd, args, stdin = 'ignore', launch = {}) {
  const options = { ...launch, stdio: [stdin, 'pipe', 'ignore'], windowsHide: true };
  if (process.platform !== 'win32') {
    return spawn(cmd[0], [...cmd.slice(1), ...args], { ...options, detached: true });
  }
  let exe = cmd[0], line = [...cmd.slice(1), ...args].map(winArg).join(' ');
  if (/\.cmd$/i.test(exe)) {
    // Only fixed lists of CLI flags are eligible for a command shim.
    if (cmd.length !== 1 || /["%\r\n]/.test(exe)) return null;
    line = `/d /v:off /s /c ""${exe}" "${args.join('" "')}""`;
    exe = process.env.ComSpec || 'cmd.exe';
  }
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_QUOTA],
    { ...options, env: { ...(options.env ?? process.env), HERDR_QUOTA_EXE: exe, HERDR_QUOTA_ARGS: line } });
}

function watchQuota(child, timeout, closed, grace = 0) {
  let stopping = false;
  // Give a CLI renewing a sign-in time to save its answer. Windows stops
  // the entire job on exit, so let it run until the final deadline there.
  const timer = setTimeout(() => {
    if (stopping) return;
    if (!grace || process.platform === 'win32' || !(child.pid > 1)) return stop();
    try { process.kill(-child.pid, 'SIGTERM'); } catch { return stop(); }
    stopping = true;
    force = setTimeout(kill, grace);
  }, timeout + (process.platform === 'win32' ? grace : 0));
  let force;
  function stop() {
    if (stopping) return;
    stopping = true;
    kill();
  }
  function kill() {
    const pid = child.pid;
    if (pid > 1) {
      if (process.platform !== 'win32') {
        try { process.kill(-pid, 'SIGKILL'); } catch { /* group already gone */ }
      } else if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }
    child.stdin?.destroy();
    child.stdout.destroy();
  }
  child.on('error', stop);
  child.stdin?.once('error', stop);
  child.stdout.once('error', stop);
  child.once('close', code => {
    clearTimeout(timer);
    clearTimeout(force);
    closed(!stopping && code === 0);
  });
  return stop;
}

// The fields the Agent SDK declares in SDKControlGetUsageResponse. A window that is unreadable
// or unknown is null, so its last reading stands. One that isn't reported is absent, so its
// last reading goes (beginClaudeCheck()).
function claudeObservation(result, at) {
  const { seven_day: week, model_scoped: models } = result?.rate_limits ?? {};
  const known = Array.isArray(models);
  if (!week && !known) return null;
  const read = w => {
    const pct = w.utilization, resets = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
    return Number.isFinite(pct) && pct >= 0 && pct <= 100 && resets > at && resets <= at + (10080 + 5) * 60_000
      ? { pct, resets } : null;
  };
  const reading = { at };
  if (week) reading.week = read(week);
  // An empty list means no model has a limit. Without a list, nothing is known about them.
  const fable = known ? models.find(w => w?.display_name === 'Fable') : null;
  if (fable) reading.fable = read(fable);
  else if (!known) reading.fable = null;
  return reading.week === null && reading.fable === null ? null : reading;
}

// The statusline omits model-specific limits. Send one control request and close
// stdin without a user message. Claude Code handles the subscription login.
function refreshClaudeQuota(home, customHome, fixedTime) {
  const cmd = quotaCommand('claude', home, customHome);
  if (!cmd) return null;
  return new Promise(resolve => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    const args = ['-p', '--safe-mode', '--no-session-persistence',
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
    let child;
    try { child = spawnQuota(cmd, args, 'pipe', { env }); } catch { return resolve(null); }
    if (!child) return resolve(null);
    let reply;
    const stop = watchQuota(child, 15_000, ok => resolve(ok ? reply ?? null : null), 3000);
    const bytes = Buffer.alloc(256 * 1024);
    let offset = 0, size = 0;
    child.stdout.on('data', chunk => {
      if (reply !== undefined) return;
      if (size + chunk.length > bytes.length) return stop();
      size += chunk.copy(bytes, size);
      while (offset < size) {
        const end = bytes.subarray(0, size).indexOf(10, offset);
        if (end < 0) return;
        const line = bytes.toString('utf8', offset, end);
        offset = end + 1;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; } // Startup diagnostics.
        const r = msg?.type === 'control_response' ? msg.response : null;
        if (r?.request_id !== 'usage' || r.subtype !== 'success') continue;
        reply = claudeObservation(r.response, fixedTime ?? Date.now());
        return;
      }
    });
    child.stdin.end(JSON.stringify({ type: 'control_request', request_id: 'usage',
      request: { subtype: 'get_usage', skip_behaviors: true } }) + '\n');
  });
}

// Vibe uses resetAt for the month and resetsAt for the week. A week
// that starts on the next request has no reset time yet.
function vibeBudget(budget, at) {
  const reading = { at };
  const resets = typeof budget?.resetAt === 'string' ? Date.parse(budget.resetAt) : NaN;
  const pct = budget?.usagePercentage;
  const start = monthBefore(resets);
  if (Number.isFinite(pct) && pct >= 0 && resets > at && start <= at) {
    reading.month = { start, resets, pct: Math.min(100, pct) };
  }
  if (Array.isArray(budget?.windows)) {
    for (const w of budget.windows) {
      if (w?.name !== 'week' || typeof w.resetsAt !== 'string') continue;
      const end = Date.parse(w.resetsAt), used = w.usagePercentage;
      if (Number.isFinite(used) && used >= 0 && end > at && end <= at + 7 * 86400000) {
        reading.week = { pct: Math.min(100, used), resets: end };
        break;
      }
    }
  }
  return reading.month || reading.week ? reading : null;
}

// Both app servers use newline-delimited JSON over stdio. Ask only for
// account information and quota. The CLI owns its login and any token refresh.
function requestQuota(cmd, fixedTime, provider, mistralKey) {
  return new Promise(resolve => {
    const vibe = provider === 'mistral';
    const child = vibe
      ? spawnQuota(cmd, ['--disable-external-monitoring', '--no-target-preload'], 'pipe', {
          cwd: os.tmpdir(),
          env: { ...process.env, MISTRAL_API_KEY: mistralKey, VIBE_ENABLE_MCP: 'false',
            VIBE_INCLUDE_PROJECT_CONTEXT: 'false', VIBE_SESSION_LOGGING__ENABLED: 'false' },
        })
      : spawnQuota(cmd, ['-s', 'read-only', '-a', 'never', 'app-server'], 'pipe');
    if (!child) return resolve(null);
    let reply;
    // A Vibe budget stands however the process ends: without it, the browser login's would replace it.
    // Vibe's browser sign-in can spend 20 seconds renewing its token.
    const browser = vibe && !mistralKey;
    const stop = watchQuota(child, browser ? 22_000 : 15_000, ok => resolve(ok || vibe ? reply : null), browser ? 3000 : 0);
    const send = (method, params, id) => child.stdin.write(JSON.stringify({ ...(vibe && { jsonrpc: '2.0' }), method, params, id }) + '\n');
    const bytes = Buffer.alloc(256 * 1024);
    let offset = 0, size = 0, expected = 1;
    child.stdout.on('data', chunk => {
      if (reply !== undefined) return;
      if (size + chunk.length > bytes.length) return stop();
      size += chunk.copy(bytes, size);
      while (offset < size) {
        const end = bytes.subarray(0, size).indexOf(10, offset);
        if (end < 0) return;
        const line = bytes.toString('utf8', offset, end);
        offset = end + 1;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; } // Startup diagnostics.
        if (msg?.id !== expected || msg.method) continue;
        // Older app-servers expect null parameters for this account read.
        // Use a new request id and keep the original deadline and byte cap.
        if (!vibe && expected === 3 && (msg.error?.code === -32600 || msg.error?.code === -32602)) {
          send('account/rateLimits/read', null, ++expected);
          continue;
        }
        // Vibe reads the stored sign-in here, before it uses the network.
        if (vibe && !mistralKey && expected === 2 && msg.error?.code === 'unauthorized') {
          reply = { mistralSignedOut: true };
          return child.stdin.end();
        }
        if (msg.error || !msg.result) return stop();
        if (expected === 1) {
          send('initialized', {});
          if (vibe) {
            // Vibe scopes account/read to a session. An ephemeral session runs no turn.
            send('session/start', { kind: 'ephemeral', agentConfig: { headless: true, disabledTools: ['*'] } }, ++expected);
          } else send('account/read', { refreshToken: false }, ++expected);
        } else if (vibe && expected === 2) {
          const sessionId = msg.result.state?.session?.id;
          if (!sessionId) return stop();
          send('account/read', { sessionId }, ++expected);
        } else if (vibe) {
          const { budget, status } = msg.result.account ?? {};
          const mistral = vibeBudget(budget, fixedTime ?? Date.now());
          reply = mistral ? { mistral }
            // Vibe also answers when the sign-in was rejected or the request failed.
            : mistralKey ? null
            : status === 'ready' ? { mistralSignedOut: false }
            : status === 'unauthorized' || status === 'missing_key' ? { mistralSignedOut: true } : null;
          return child.stdin.end();
        } else if (expected === 2) {
          const account = msg.result.account;
          if (account?.type !== 'chatgpt') {
            reply = account === null || account?.type ? { codexSignedOut: true } : null;
            return child.stdin.end();
          }
          send('account/rateLimits/read', { excludeResetCreditDetails: true }, ++expected);
        } else {
          reply = codexObservation(msg.result, fixedTime ?? Date.now());
          return child.stdin.end();
        }
      }
    });
    send('initialize', { clientInfo: { name: 'herdr_agent_usage', version: '1', ...(vibe && { entrypoint: 'programmatic' }) } }, expected);
  });
}

function codexObservation(result, at) {
  const limits = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  // Never send the raw login, workspace, account id or RPC output to the host.
  const key = typeof result.accountId === 'string' && result.accountId.trim()
    ? createHash('sha256').update('codex-cli:' + result.accountId).digest('hex') : null;
  if (!limits || limits.limitName || (limits.limitId != null && limits.limitId !== 'codex')) {
    return key ? { codexAccountKey: key } : null;
  }
  // `key` stays as it was: saved links name it. `acct` is the account's, as every producer has it.
  const acct = key && accountDigest('codex', result.accountId);
  const reading = { at, key, ...(acct && { acct }), provider: 'codex', source: 'CLI' };
  for (const w of [limits.primary, limits.secondary]) {
    const mins = w?.windowDurationMins;
    const name = mins === 300 ? 'fiveHour' : mins === 10080 ? 'week' : null;
    if (!name || reading[name] || !Number.isSafeInteger(w.resetsAt)) continue;
    const resets = w.resetsAt * 1000, pct = w.usedPercent;
    if (!Number.isFinite(pct) || pct < 0 || pct > 100 ||
        resets <= at || resets > at + (mins + 5) * 60_000) continue;
    reading[name] = { pct, resets };
  }
  return reading.week || reading.fiveHour ? { codexOnline: reading } : { codexAccountKey: key };
}

async function refreshQuota(provider, home, customHome, fixedTime) {
  try {
    const cmd = quotaCommand(provider === 'mistral' ? 'vibe-app-server' : 'codex', home, customHome);
    if (!cmd) return null;
    if (provider === 'mistral' && process.env.MISTRAL_API_KEY?.trim()) {
      // An API key can authenticate without a budget. Vibe binds the login at initialization.
      const quota = await requestQuota(cmd, fixedTime, provider, process.env.MISTRAL_API_KEY);
      if (quota) return quota;
    }
    return await requestQuota(cmd, fixedTime, provider);
  } catch { return null; }
}

// ---------------------------------------------------------------- omp (oh-my-pi)

// omp keeps its own limits per provider and account: its readings become quota files,
// quotas/omp-<provider>-<acct12>[-<plan12>].json, which readQuotas() then reads like any other. Live
// (`omp usage --json`) only with --omp-quota-network, else the hourly snapshots omp has recorded
// (`--history`), which asks no service, only omp's own login server (its auth broker) when it uses
// one. A failed live read falls back to them in the same run. For a live read omp loads the
// person's extensions and asks every service it has a login or an API key for, not only the two
// used here. Its `--provider` filters the answers, not the requests (omp 19.8.14).
const OMP_MS = 15_000;
const OMP_BYTES = 16 << 20; // 8 days of hourly snapshots of one account can take half a MiB
const OMP_EVERY = 5 * 60_000; // both views poll more often: omp runs at most this often per mode
const OMP_DAYS = 8; // how far back the record is read, and a live report counts
const OMP_PROVIDERS = { anthropic: 'claude', 'openai-codex': 'codex' };
const OMP_FILE = /^omp-((claude|codex)-[0-9a-f]{12})(-[0-9a-f]{12})?\.json$/; // 1: the account, 2: its provider, 3: the plan
const WINDOW_MS = { week: 168 * 3600_000, fiveHour: 5 * 3600_000 };

function ompRun(cmd, args) {
  return new Promise(resolve => {
    let child;
    try { child = spawnQuota(cmd, args); } catch { return resolve(null); }
    if (!child) return resolve(null);
    const chunks = [];
    let bytes = 0;
    const stop = watchQuota(child, OMP_MS, ok => {
      if (!ok) return resolve(null);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); }
    });
    child.stdout.on('data', b => {
      const over = bytes > OMP_BYTES;
      bytes += b.length;
      if (bytes <= OMP_BYTES) return chunks.push(b);
      if (!over) process.stderr.write(`collect: omp limits not read: more than ${OMP_BYTES >> 20} MiB\n`);
      stop();
    });
  });
}

// What a reading is of: `${provider}:${acct}`, with `:${plan}` for a Claude login that names its
// organization. One email can have a Team seat and a plan of its own: two limits under one
// accountId, which omp tells apart by the organization. Like the account, it is kept as a digest only.
function ompKey(provider, id, org) {
  const key = `${provider}:${accountDigest(provider, id)}`;
  const o = provider === 'claude' && typeof org === 'string' ? org.trim().toLowerCase() : '';
  return o ? `${key}:${planDigest(id, o)}` : key;
}
const ompAccount = (key) => key.split(':').slice(0, 2).join(':');
const ompName = (key) => `omp-${key.split(':').map((d, i) => (i ? d.slice(0, 12) : d)).join('-')}.json`;

// A recorded snapshot names the organization only inside its accountKey, parts joined with "|"
// (`oauth|account:…|email:…|org:…`). It holds the email: nothing else of it is ever read or kept.
const ompOrg = (e) => (typeof e.accountKey === 'string' ? e.accountKey.split('|').find((p) => p.startsWith('org:'))?.slice(4) : undefined);

// One plan's reading, by its ompKey(), checked as quotaObservation() checks a file: a window that
// would fail it is left out, not the reading.
function ompPut(out, key, at, name, fraction, resets, now) {
  if (!Number.isSafeInteger(at) || at < 1e12 || at > now) return;
  const pct = Number.isFinite(fraction) ? Math.round(fraction * 10000) / 100 : NaN;
  if (!(pct >= 0 && pct <= 100) || !Number.isSafeInteger(resets) || resets <= at || resets > at + WINDOW_MS[name] + 5 * 60_000) return;
  const r = out.get(key) ?? { windows: {} };
  r.windows[name] = { pct, resets, at };
  out.set(key, r);
}

// What a run read, by ompKey(): the readings, what it names (`seen`) and the providers with a
// report of no account (`unsure`), whose files a run must not take for signed out.
const ompRead = () => ({ readings: new Map(), seen: new Set(), unsure: new Set() });

// `omp usage --json`: reports[] of { provider, fetchedAt, metadata: { accountId, orgId }, limits[] }.
// A limit with a tier is one model's, not the account's; a window is known by its length alone.
// accountsWithoutUsage[] of { provider, type, accountId, orgId } are signed in too, without a report.
function ompLive(doc, now) {
  if (!Array.isArray(doc?.reports)) return null;
  const got = ompRead();
  for (const r of doc.reports) {
    const provider = OMP_PROVIDERS[r?.provider], id = r?.metadata?.accountId;
    if (!provider) continue;
    if (typeof id !== 'string' || !id) { got.unsure.add(provider); continue; }
    const key = ompKey(provider, id, r.metadata.orgId);
    got.seen.add(key);
    for (const l of Array.isArray(r.limits) ? r.limits : []) {
      if (l?.scope?.tier || l?.amount?.unit !== 'percent') continue;
      const name = l.window?.durationMs === WINDOW_MS.week ? 'week' : l.window?.durationMs === WINDOW_MS.fiveHour ? 'fiveHour' : null;
      if (name) ompPut(got.readings, key, r.fetchedAt, name, l.amount.usedFraction, l.window.resetsAt, now);
    }
  }
  for (const a of Array.isArray(doc.accountsWithoutUsage) ? doc.accountsWithoutUsage : []) {
    const provider = OMP_PROVIDERS[a?.provider], id = a?.accountId;
    if (!provider) continue;
    if (typeof id === 'string' && id) got.seen.add(ompKey(provider, id, a.orgId));
    else if (a.type === 'oauth') got.unsure.add(provider); // an API key has no limits of its own
  }
  return got;
}

// `omp usage --history --json`: entries[] of hourly snapshots. The newest of each plan's window
// wins. Claude's windows are named by their limit id; Codex's slots by their label. Any
// other id or label is no window of ours: never guess one.
function ompWindow(provider, e) {
  const label = typeof e.windowLabel === 'string' ? e.windowLabel.trim() : '';
  return provider === 'claude'
    ? (e.limitId === 'anthropic:7d' ? 'week' : e.limitId === 'anthropic:5h' ? 'fiveHour' : null)
    : e.limitId === 'openai-codex:primary' || e.limitId === 'openai-codex:secondary'
      ? (/^7 days?$/i.test(label) ? 'week' : /^5 hours?$/i.test(label) ? 'fiveHour' : null) : null;
}

// The record's snapshots, each with the ompKey() of its login (null without an account id).
function ompEntries(doc) {
  if (!Array.isArray(doc?.entries)) return null;
  return doc.entries.flatMap((e) => {
    const provider = OMP_PROVIDERS[e?.provider], id = e?.accountId;
    return provider ? [{ e, provider, key: typeof id === 'string' && id ? ompKey(provider, id, ompOrg(e)) : null }] : [];
  });
}

// Which plan a login is, where its own key doesn't say: key → the plan's key, or null for snapshots
// to leave out. An older Claude login names no organization ("bare"). omp keeps at most one an
// account, and records every login as it is stored.
// - A live report (`got`) can name the bare login by an organization omp looked up, which it does
//   only while the account has saved resets: the one organization the record doesn't know.
// - The next login that names its organization replaces the bare one, also when it is of the other
//   plan. So bare snapshots that all end before the first of an organization could be of either,
//   and are left out. Not when the last live report (`live`) named the bare login beside or after
//   the other: then both were signed in.
function ompLogins(entries, now, got, live) {
  const times = new Map(), is = new Map();
  for (const { key, e } of entries ?? []) {
    if (!key || !Number.isSafeInteger(e.recordedAt) || e.recordedAt > now) continue;
    const t = times.get(key) ?? { first: Infinity, last: 0 };
    times.set(key, { first: Math.min(t.first, e.recordedAt), last: Math.max(t.last, e.recordedAt) });
  }
  for (const bare of [...times.keys()].filter((k) => ompAccount(k) === k)) {
    const plans = (keys) => [...keys].filter((k) => k !== bare && ompAccount(k) === bare);
    if (got) {
      const unknown = got.seen.has(bare) ? [] : plans(got.seen).filter((k) => !times.has(k));
      if (unknown.length === 1) is.set(unknown[0], bare);
      continue;
    }
    const recorded = plans(times.keys()), since = Math.min(...recorded.map((k) => times.get(k).first));
    const beside = live?.plans.includes(bare) && (plans(live.plans).length > 0 || since <= live.at);
    if (recorded.length && times.get(bare).last < since && !beside) is.set(bare, null);
  }
  return (key) => (is.has(key) ? is.get(key) : key);
}

function ompHistory(entries, now, plan) {
  const got = ompRead(), newest = new Map();
  for (const { e, provider, key: login } of entries) {
    if (!login) { got.unsure.add(provider); continue; }
    const key = plan(login), name = ompWindow(provider, e);
    if (!key) continue;
    got.seen.add(key);
    if (!name || !Number.isSafeInteger(e.recordedAt) || e.recordedAt > now) continue;
    // The newest snapshot of the window is its reading, checked only then: an older one is of a
    // moment since gone, never a stand-in.
    const k = `${key} ${name}`;
    if (!(newest.get(k)?.e.recordedAt >= e.recordedAt)) newest.set(k, { key, name, e });
  }
  for (const { key, name, e } of newest.values()) ompPut(got.readings, key, e.recordedAt, name, e.usedFraction, e.resetsAt, now);
  return got;
}

// Each plan's recorded weekly snapshots, by its ompKey(): [ms, pct, resets], the trail a first
// reading alone can't tell (22% may be a week's use, not an hour's).
function ompTrails(entries, now, plan) {
  const out = new Map();
  for (const { e, provider, key: login } of entries ?? []) {
    const key = login && ompWindow(provider, e) === 'week' ? plan(login) : null;
    const pct = Number.isFinite(e.usedFraction) ? Math.round(e.usedFraction * 10000) / 100 : NaN;
    if (!key || !Number.isSafeInteger(e.recordedAt) || e.recordedAt > now || !(pct >= 0 && pct <= 100) || !Number.isSafeInteger(e.resetsAt)) continue;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push([e.recordedAt, pct, e.resetsAt]);
  }
  return out;
}

const TRAIL_MOST = 200; // a quota file's week.trail: hourly snapshots of a week fit

// The points of this window only (the reset jitters, as Codex's does), within what
// quotaObservation() accepts: sorted, one a time, the newest TRAIL_MOST.
function windowTrail(points, week, at) {
  const from = week.resets - WINDOW_MS.week - 5 * 60_000;
  const by = new Map();
  for (const [ms, pct, resets] of points) {
    if (Math.abs(resets - week.resets) <= CODEX_JITTER_MS && ms >= from && ms <= at) by.set(ms, pct);
  }
  return [...by].sort((a, b) => a[0] - b[0]).slice(-TRAIL_MOST);
}

// One file per plan: dated by its newest window, and a window then no longer live (a five-hour
// one recorded hours before the week) left out, as quotaObservation() would refuse the file. The
// source is named by its plan, so its history, links and visibility stay when another plan of the
// account comes or goes. ompPublish() takes `acct` out while the account has two.
function ompFile(key, r, trail) {
  const at = Math.max(...Object.values(r.windows).map(w => w.at));
  const [provider, acct, plan] = key.split(':');
  const file = { v: 1, source: 'omp', provider, account: (plan ?? acct).slice(0, 12), acct, ...(plan && { plan }), at };
  for (const name of ['week', 'fiveHour']) {
    const w = r.windows[name];
    if (w && w.resets > at) file[name] = { pct: w.pct, resets: w.resets };
  }
  if (file.week && trail) {
    const points = windowTrail(trail, file.week, at);
    if (points.length) file.week.trail = points;
  }
  return file.week || file.fiveHour ? file : null;
}

// Throttled by quotas/.omp-checked (each mode's last run, { history, network }), written before
// omp starts so collectors that overlap don't both run it; a dotfile, which readQuotas() skips.
// quotas/.omp-published says when the run whose files these are started: one that started before it
// and ends after it changes nothing. Both under the folder's own lock, never held while omp runs.
// After a run that read omp, the files of accounts it no longer reports go; a failed run deletes
// nothing. The live report leaves out an account that signed out. The record names it until its
// snapshots are over 8 days old, so with recorded readings alone its file stays that long; after a
// live report (`live` in .omp-published: when its run started and the `plans` it named by ompKey(), a
// provider for an account without an id) only a later snapshot brings back one it didn't name.
// `clock`: the time now, read again after each command, since a live report is fetched while omp runs.
async function ompQuotas(dir, home, customHome, network, clock) {
  const cmd = quotaCommand('omp', home, customHome);
  if (!cmd) return;
  const marker = path.join(dir, '.omp-checked');
  const mode = network ? 'network' : 'history';
  // → the marks to write to take a run at `at`, or null when this mode's last is too recent
  const take = (at) => {
    const saved = readJson(marker), checked = {};
    for (const m of ['history', 'network']) if (Number.isFinite(saved?.[m]) && saved[m] <= at) checked[m] = saved[m];
    return at - checked[mode] < OMP_EVERY ? null : { ...checked, [mode]: at };
  };
  if (!take(clock())) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Again under the lock, by the time it is then: another collector may have taken this run while
  // this one waited, and its mark must not look like one from the future.
  const now = withLock(dir, () => {
    const at = clock(), marks = take(at);
    if (marks) writeAtomic(marker, marks);
    return marks && at;
  });
  if (now === null) return;
  const live = network ? await ompRun(cmd, ['usage', '--json']) : null;
  const got = ompLive(live, clock());
  // Live readings take their trail from the recorded ones too: one more bounded read, whose
  // failure only leaves the trail out.
  const doc = await ompRun(cmd, ['usage', '--history', '--json', '--days', String(OMP_DAYS)]);
  const entries = ompEntries(doc);
  if (!got && !entries) return;
  withLock(dir, () => {
    if (readJson(marker)?.[mode] !== now) return; // turned off meanwhile (ompOff()), maybe on again since
    const published = path.join(dir, '.omp-published'), last = readJson(published);
    if (last?.at > now && last.at <= clock()) return;
    // By OMP_DAYS every snapshot is later than the live report: it has nothing left to say.
    const said = got ? { at: now, plans: [...got.seen, ...got.unsure] }
      : last?.live?.at <= now && now - last.live.at < OMP_DAYS * 24 * 3600_000 && Array.isArray(last.live.plans) ? last.live : null;
    const plan = ompLogins(entries, clock(), got, said);
    const known = said && { at: said.at, plans: [...new Set(said.plans.map(plan).filter(Boolean))] };
    writeAtomic(published, { at: now, ...(known && { live: known }) });
    const past = entries && ompHistory(entries, clock(), plan), trails = ompTrails(entries, clock(), plan);
    if (got) {
      got.seen = new Set([...got.seen].map(plan));
      got.readings = new Map([...got.readings].map(([k, r]) => [plan(k), r]));
      // An account the live report names without a reading it can use takes its recorded one. An
      // account it doesn't name is signed out: this run doesn't bring it back from the record.
      for (const k of got.seen) if (!got.readings.has(k) && past?.readings.has(k)) got.readings.set(k, past.readings.get(k));
    }
    ompPublish(dir, got ?? past, trails, clock, known);
  });
}

// omp's limits turned off: its files go, so a row only omp fills goes too. The marks go with them,
// so omp is read at once when they are turned on again, every account of its record included, and a
// run still under way, which finds its mark gone, publishes nothing.
function ompOff(dir) {
  const ours = () => fs.readdirSync(dir).filter((name) => name === '.omp-checked' || name === '.omp-published' || OMP_FILE.test(name));
  if (!exists(dir) || !ours().length) return;
  withLock(dir, () => { for (const name of ours()) fs.rmSync(path.join(dir, name), { force: true }); });
}

// Writes the files of what a run read (`got`), and removes those of accounts it didn't name.
// `live`: omp's last live report of who is signed in. An account it didn't name gets no file from
// the record unless omp has recorded it later.
function ompPublish(dir, got, trails, clock, live) {
  const saved = (name) => readJson(path.join(dir, name));
  const files = new Map(); // by name: what each is to hold, undefined for one there isn't
  const accts = new Map(); // by name: its account's digest
  // An account omp still names, with no reading this time, keeps its last file.
  for (const k of got.seen) {
    files.set(ompName(k), saved(ompName(k)));
    accts.set(ompName(k), k.split(':')[1]);
  }
  for (const [k, r] of got.readings) {
    const file = ompFile(k, r, trails.get(k)), old = files.get(ompName(k));
    if (!file) continue;
    if (!old && live && file.at <= live.at && !live.plans.includes(k) && !live.plans.includes(k.split(':')[0])) continue;
    // A recorded snapshot never replaces a newer live reading.
    if (!(old?.at > file.at && old.at <= clock())) files.set(ompName(k), file);
  }
  const signedIn = (live ? live.plans : [...got.seen]).filter((k) => k.includes(':')).map(ompName);
  for (const name of fs.readdirSync(dir)) {
    const m = OMP_FILE.exec(name);
    if (!m || files.has(name)) continue;
    // From before the account's login named its organization: that plan's file has taken its place.
    const replaced = !m[3] && !signedIn.includes(name) && [...files].some(([n, file]) => file && OMP_FILE.exec(n)[1] === m[1]);
    if (got.unsure.has(m[2]) && !replaced) files.set(name, saved(name));
    else try { fs.rmSync(path.join(dir, name), { force: true }); } catch {}
  }
  // Two plans of one account: `acct` can't say which of them a row of that account is, so neither
  // names it, and neither joins a row that names only the account by itself. `plan` stays: it joins
  // the row of that very plan. A plan omp names counts before it has a file.
  const plans = new Map();
  for (const name of new Set([...signedIn, ...[...files.keys()].filter((n) => files.get(n))])) {
    const account = OMP_FILE.exec(name)[1];
    plans.set(account, (plans.get(account) ?? 0) + 1);
  }
  for (const [name, file] of files) {
    if (!file) continue;
    const text = JSON.stringify({ ...file, acct: plans.get(OMP_FILE.exec(name)[1]) > 1 ? undefined : accts.get(name) ?? file.acct });
    if (JSON.stringify(saved(name)) !== text) writeAtomic(path.join(dir, name), JSON.parse(text));
  }
}

// ---------------------------------------------------------------- Agy (Antigravity CLI)

const AGY_USAGE_MS = 12000;
const AGY_NEEDLES = [Buffer.from('"PLANNER_RESPONSE"')];
const AGY_BUCKET = Symbol('agyBucket'); // For local history only, absent from the printed document.
const AGY_BUCKETS = 16;

// Bound stdout and discard diagnostics.
function agyUsage(cmd) {
  return new Promise(resolve => {
    let child;
    try { child = spawnQuota(cmd, ['usage', '--json']); } catch { return resolve(null); }
    if (!child) return resolve(null);
    const chunks = [];
    let bytes = 0;
    const max = 4 << 20;
    const stop = watchQuota(child, AGY_USAGE_MS, ok => {
      if (!ok) return resolve(null);
      const text = Buffer.concat(chunks).toString('utf8').trim();
      try { return resolve(JSON.parse(text)); } catch {}
      // Some builds log a line before the JSON.
      for (const line of text.split('\n').reverse()) {
        try {
          const doc = JSON.parse(line);
          if (doc?.command?.data) return resolve(doc);
        } catch {}
      }
      resolve(null);
    });
    child.stdout.on('data', b => {
      bytes += b.length;
      if (bytes > max) stop();
      else chunks.push(b);
    });
  });
}

function parseAgyLimits(doc, now) {
  const groups = doc?.command?.data?.groups;
  if (!Array.isArray(groups) || (typeof doc.status === 'string' && /^(error|failed|failure)$/i.test(doc.status))) return null;
  const readings = Object.create(null);
  const identity = x => [x?.id, x?.name].find(v => Number.isSafeInteger(v) || (typeof v === 'string' && v.length));
  const pick = (old, next) => {
    if (!old) return next;
    if (next.resets <= now || old.resets <= now) return next.resets > old.resets ? next : old;
    return next.pct > old.pct ? next : old;
  };
  for (const g of groups) {
    if (!Array.isArray(g?.buckets)) continue;
    const id = g.buckets.find(b => typeof b?.id === 'string' && b.id.lastIndexOf('-') > 0)?.id;
    const key = id ? id.slice(0, id.lastIndexOf('-')) : g.name;
    if (!key) continue;
    let bestWeek = null, bestFive = null, bucket;
    for (const b of g.buckets) {
      if (!Number.isFinite(b?.remaining_fraction) || b.remaining_fraction < 0 || b.remaining_fraction > 1) continue;
      const resets = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : NaN;
      if (!Number.isFinite(resets)) continue;
      const pct = Math.round((1 - b.remaining_fraction) * 10000) / 100;
      if (b.window === 'weekly') {
        const next = { pct, resets };
        if (pick(bestWeek, next) === next) { bestWeek = next; bucket = b; }
      }
      else if (b.window === '5h') bestFive = pick(bestFive, { pct, resets });
    }
    if (!bestWeek && !bestFive) continue;
    // Preserve the pre-grouping hash so a saved live trail can be matched exactly.
    const ids = [identity(g), identity(bucket)];
    readings[key] = {
      [AGY_BUCKET]: bestWeek && ids.some(v => v !== undefined)
        ? createHash('sha256').update(JSON.stringify([...ids, bestWeek.resets])).digest('hex') : null,
      label: key === 'gemini' ? 'Agy Gemini' : key === '3p' ? 'Agy Claude/GPT' : `Agy ${g.name ?? key}`,
      at: now,
      fiveHour: bestFive,
      week: bestWeek ? { ...bestWeek, samples: [], trail: [], restarts: [] } : null,
      weeks: [],
    };
  }
  return Object.keys(readings).length ? readings : null;
}

async function agyLimits(home, now, customHome) {
  const cmd = quotaCommand('agy', home, customHome);
  if (!cmd) return null;
  return parseAgyLimits(await agyUsage(cmd), now);
}

function agyUriToPath(uri) {
  if (typeof uri !== 'string' || !uri) return null;
  if (uri.startsWith('file://')) {
    try {
      const { hostname, pathname } = new URL(uri);
      return (hostname ? '//' + hostname : '') + decodeURIComponent(pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
    } catch { return null; }
  }
  return uri;
}

async function readAgyMeta(agyDir) {
  const meta = new Map();
  const dbPath = path.join(agyDir, 'conversation_summaries.db');
  if (exists(dbPath)) {
    try {
      const rows = await querySqlite(dbPath, query => {
        const parents = query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_parents'").length
          ? 'EXISTS (SELECT 1 FROM conversation_parents p WHERE p.conversation_id = s.conversation_id)' : '0';
        return query(`SELECT conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth,
          ${parents} AS has_parent FROM conversation_summaries s`);
      });
      for (const r of rows) {
        let project;
        try {
          const dirs = JSON.parse(r.workspace_uris);
          if (Array.isArray(dirs)) project = dirs.map(agyUriToPath).find(Boolean);
        } catch {}
        const title = typeof r.title === 'string' ? r.title.trim().slice(0, 200) || null : null;
        const sub = Boolean(r.parent_conversation_id || Number(r.nesting_depth) > 0 || r.has_parent);
        meta.set(r.conversation_id, { project, title, sub, dbProject: Boolean(project) });
      }
    } catch {} // No SQLite, a lock or another schema: the workspace can still be in history.
  }
  scanFile(path.join(agyDir, 'history.jsonl'), [Buffer.from('"conversationId"')], line => {
    let o;
    try { o = JSON.parse(line); } catch { return; }
    if (typeof o?.conversationId !== 'string' || !o.conversationId || !o.workspace) return;
    const cur = meta.get(o.conversationId);
    if (!cur?.project) meta.set(o.conversationId, { ...cur, project: agyUriToPath(o.workspace) });
  });
  return meta;
}

async function readAgy(home, stateDir, now) {
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  const brainDir = path.join(agyDir, 'brain');
  const historyFile = stateDir && path.join(stateDir, 'agy.json');
  let dirs = [];
  try { dirs = fs.readdirSync(brainDir, { withFileTypes: true }); } catch {}
  const transcripts = [];
  let bytes = 0;
  for (const ent of dirs) {
    if (!ent.isDirectory()) continue;
    const file = path.join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
    let st;
    try { st = fs.lstatSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    bytes += st.size;
    const steps = agySteps(file);
    transcripts.push({ id: ent.name, steps });
  }
  const files = transcripts.length;
  if (!files && !(historyFile && exists(historyFile))) return null;
  transcripts.sort((a, b) => a.id < b.id ? -1 : 1);
  const meta = await readAgyMeta(agyDir);
  for (const s of transcripts) Object.assign(s, { title: null }, meta.get(s.id));
  if (historyFile) {
    const settled = dayShift(localParts(now).d, -SETTLED_DAYS);
    for (const s of transcripts) s.days = agyDays(s.steps, settled);
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      withLock(stateDir, () => keepAgy(historyFile, transcripts, meta));
    } catch (e) {
      process.stderr.write(`collect: Agy history not kept: ${e.message}\n`);
    }
  }
  return { transcripts, source: { agent: 'agy', where: 'host', box: null, files, bytes, via: 'brain' } };
}

function agySteps(file) {
  const steps = new Map();
  const num = n => Number.isFinite(n) && n > 0 ? n : 0;
  scanFile(file, AGY_NEEDLES, line => {
    let o;
    try { o = JSON.parse(line); } catch { return; }
    if (o?.type !== 'PLANNER_RESPONSE' || typeof o.created_at !== 'string') return;
    const ts = Date.parse(o.created_at);
    if (!Number.isFinite(ts)) return;
    const message = {
      ts, model: typeof o.model === 'string' && o.model ? o.model : 'unknown',
      in: num(o.input_tokens), out: num(o.output_tokens) + num(o.thinking_tokens),
      cr: num(o.cache_read_tokens), cw: num(o.cache_creation_tokens),
    };
    if (tokSum(message)) steps.set(Number.isInteger(o.step_index) ? o.step_index : Symbol(), message);
  });
  return steps;
}

// Project and parentage can change when SQLite becomes available. Keep each
// conversation's daily totals by model before assigning either of those labels.
const agyDayKey = r => r.d + SEP + r.model;
function agyDays(steps, settled) {
  const days = new Map();
  for (const m of steps.values()) {
    const d = localParts(m.ts).d;
    if (d > settled) continue;
    const key = agyDayKey({ d, model: m.model });
    let row = days.get(key);
    if (!row) {
      row = { d, model: m.model, n: 0, in: 0, out: 0, cr: 0, cw: 0 };
      days.set(key, row);
    }
    row.n++;
    row.in += m.in; row.out += m.out; row.cr += m.cr; row.cw += m.cw;
  }
  return days;
}

// Under the state lock, with the transcript scan already complete. Keeping this
// separately also lets older collectors update history.json without losing ids.
function keepAgy(file, transcripts, meta) {
  const kept = readState(file, () => ({ v: STATE_V, conversations: [] }));
  const conversations = new Map(kept.conversations.map(c => [c.id, c]));
  // Metadata may arrive after a transcript is gone. Resolve it for saved days too.
  const present = new Set(transcripts.map(s => s.id));
  for (const c of conversations.values()) {
    if (!present.has(c.id) && c.days.length) transcripts.push({ id: c.id, days: new Map(), ...meta.get(c.id) });
  }
  let changed = false;
  for (const s of transcripts) {
    const old = conversations.get(s.id);
    if (!s.steps?.size && !old) continue;
    // A fallback from history.jsonl cannot override a known database folder.
    // Only the database can tell whether a conversation is a subagent.
    if (old?.project && (!s.project || (!s.dbProject && old.dbProject))) {
      s.project = old.project;
      s.dbProject = old.dbProject;
    }
    s.sub ??= old?.sub ?? false;
    for (const row of old?.days ?? []) {
      const key = agyDayKey(row);
      if (!s.days.has(key) || bigger(row, s.days.get(key))) {
        (s.savedDays ??= new Set()).add(key);
        s.days.set(key, row);
      }
    }
    const entry = { id: s.id, project: s.project, dbProject: s.dbProject, sub: s.sub, days: [...s.days.values()] };
    if (JSON.stringify(entry) !== JSON.stringify(old)) {
      conversations.set(s.id, entry);
      changed = true;
    }
  }
  if (changed) writeAtomic(file, { v: STATE_V, conversations: [...conversations.values()] });
}

// ---------------------------------------------------------------- Mistral Vibe

// Vibe ADR 0022. A plain log uses the same records as a journal. Only
// the newline commits a record, so read these files without ripgrep.
const vibeLog = file => path.basename(path.dirname(file)) === 'logs' &&
  /^\d{16}-[0-9a-f]{32}\.jsonl$/.test(path.basename(file));

// Under the state lock, after the journal scan. Keep the summary's total, never the
// part of it still without a reply: that part shrinks when a reply is recovered.
// `seen` is that total at each scan that found more, `[time, in, out, cr]`, for vibeUnseen():
// the newest of an hour, and always the first.
// Adds the saved sessions whose folder is gone to `sessions`.
function keepVibe(file, sessions, now) {
  const hour = at => Math.floor(at / 3600_000);
  const kept = new Map(readState(file, () => ({ v: STATE_V, sessions: [] })).sessions.map(s => [s.id, s]));
  const present = new Set(sessions.map(s => s.id));
  for (const id of kept.keys()) {
    if (!present.has(id)) sessions.push({ id, project: null, model: null, sub: null, total: null, steps: new Map() });
  }
  let changed = false;
  for (const s of sessions) {
    const old = kept.get(s.id);
    s.project ??= old?.project ?? null;
    s.model ??= old?.model ?? null;
    s.sub ??= old?.sub ?? false;
    if (old?.total && !(s.total && tokSum(s.total) >= tokSum(old.total))) s.total = old.total;
    for (const [seq, ts, input, out, cr, model] of old?.steps ?? []) {
      const step = s.steps.get(seq);
      if (!step) s.steps.set(seq, { ts, in: input, out, cr, cw: 0, model });
      else step.model ??= model;
    }
    if (!s.steps.size && !s.total) continue;
    s.seen = [...old?.seen ?? []];
    const last = s.seen.at(-1);
    if (s.total && !(last && last[1] + last[2] + last[3] >= tokSum(s.total))) {
      if (s.seen.length > 1 && hour(last[0]) === hour(now)) s.seen.pop();
      s.seen.push([now, s.total.in, s.total.out, s.total.cr]);
    }
    const steps = Array.from(s.steps, ([seq, m]) => [seq, m.ts, m.in, m.out, m.cr, m.model ?? null]).sort((a, b) => a[0] - b[0]);
    const entry = { id: s.id, project: s.project, model: s.model, sub: s.sub, total: s.total, seen: s.seen, steps };
    if (JSON.stringify(entry) !== JSON.stringify(old)) {
      kept.set(s.id, entry);
      changed = true;
    }
  }
  if (changed) writeAtomic(file, { v: STATE_V, sessions: [...kept.values()] });
}

// The tokens of a session that no known reply accounts for, by when they were used. Vibe deletes a
// reply with its journal, about two turns later, so between two scans most of them are lost. What
// the total gained between two scans was used between them: it gets the time of the first reply
// known from there, or of the later scan. What was there at the first scan gets the session's start.
function vibeUnseen({ total, seen, steps }) {
  if (!total) return [];
  const F = ['in', 'out', 'cr'];
  const scans = seen?.length ? seen : [[Infinity, total.in, total.out, total.cr]];
  const parts = scans.map(([at, ...sums], i) => {
    const [from, ...before] = i ? scans[i - 1] : [-Infinity, 0, 0, 0];
    const known = [...steps.values()].filter(m => m.ts > from && (m.ts <= at || i === scans.length - 1));
    const part = { ts: i ? known.reduce((ts, m) => Math.min(ts, m.ts), at) : total.ts };
    F.forEach((f, k) => { part[f] = known.reduce((left, m) => left - m[f], sums[k] - before[k]); });
    return part;
  });
  // A total can be written after its reply was read: more replies than total then, and less in the
  // next part. Take it from there, else from the part before, so that the sum stays the total's.
  const move = (a, b) => { for (const f of F) if (a[f] < 0) { b[f] += a[f]; a[f] = 0; } };
  for (let i = 0; i < parts.length - 1; i++) move(parts[i], parts[i + 1]);
  for (let i = parts.length - 1; i > 0; i--) move(parts[i], parts[i - 1]);
  return F.every(f => parts[0][f] >= 0) ? parts.filter(p => p.in + p.out + p.cr > 0) : [];
}

// ---------------------------------------------------------------- dev containers, through docker
//
// Dev containers are found by the label devcontainer.local_folder, running or not. Their transcripts
// are read with `docker cp <id>:<dir> -` (a tar on stdout, which works on an exited container too)
// and kept, slimmed to what the collector uses, in <state>/containers/<id>.json:
//   - an exited container whose FinishedAt is unchanged is not asked again;
//   - a running one is listed with `docker exec find` and only the files whose size or mtime changed
//     are fetched (`docker exec tar`); if exec fails there, the whole folder is copied again;
//   - without state, everything is copied on every run.
// Every docker child has a timeout and is killed after it.
// A container's Codex has a sign-in of its own: its auth.json is read the same way (containerLogin()),
// with no program of the container run for it.

const CACHE_FMT = 2; // bump when what is kept per file changes (2: session_meta keeps model_provider)
const AIC = '/home/vscode/.aic-sessions/tool-homes';

// The program that is docker and its first arguments: HERDR_USAGE_DOCKER (see the header), else `docker`.
function dockerCommand() {
  const v = process.env.HERDR_USAGE_DOCKER;
  if (!v) return ['docker'];
  let a;
  try { a = JSON.parse(v); } catch {}
  if (!Array.isArray(a) || !a.length || !a.every((x) => typeof x === 'string' && x)) throw new Error('HERDR_USAGE_DOCKER is not a JSON array of strings');
  return a;
}

function dockerRun(args, timeout, onData) {
  return new Promise((resolve) => {
    let child;
    try { const [cmd, ...first] = dockerCommand(); child = spawn(cmd, [...first, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (e) {
      resolve({ code: null, out: Buffer.alloc(0), err: '', fail: e.code === 'ENOENT' ? 'absent' : String(e.message || e) });
      return;
    }
    const out = [];
    let err = '';
    let fail = null;
    let done = false;
    const timer = setTimeout(() => { fail = 'timeout'; try { child.kill('SIGKILL'); } catch {} }, timeout);
    child.stdout.on('data', (d) => {
      if (!onData) { out.push(d); return; }
      try { onData(d); } catch (e) { fail = fail || String(e.message || e); try { child.kill('SIGKILL'); } catch {} }
    });
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    const end = (code, e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (e) fail = fail || (e.code === 'ENOENT' ? 'absent' : String(e.message || e));
      resolve({ code, out: Buffer.concat(out), err, fail });
    };
    child.on('error', (e) => end(null, e));
    child.on('close', (code) => end(code, null));
  });
}
const firstLine = (s) => String(s || '').trim().split('\n')[0].trim() || 'failed';

// A tar stream: onFile(name, size, mtimeSeconds, content) for each regular file.
class TarReader {
  constructor(onFile) { this.onFile = onFile; this.parts = []; this.have = 0; this.need = 512; this.hdr = null; this.pax = {}; this.longName = null; this.ended = false; }
  take(n) {
    const b = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts);
    this.parts = b.length > n ? [b.subarray(n)] : [];
    this.have = b.length - n;
    return b.subarray(0, n);
  }
  push(chunk) {
    if (this.ended) return;
    this.parts.push(chunk);
    this.have += chunk.length;
    while (!this.ended && this.have >= this.need) {
      if (!this.hdr) {
        const h = this.take(512);
        if (h.every((x) => x === 0)) { this.ended = true; break; }
        const str = (o, n) => { const s = h.subarray(o, o + n); const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('utf8'); };
        const num = (o, n) => {
          if (h[o] & 0x80) { let v = 0; for (let i = o + 1; i < o + n; i++) v = v * 256 + h[i]; return v; }
          const v = parseInt(str(o, n).trim() || '0', 8);
          return Number.isFinite(v) ? v : 0;
        };
        let name = str(0, 100);
        if (str(257, 5) === 'ustar') { const pre = str(345, 155); if (pre) name = pre + '/' + name; }
        const type = String.fromCharCode(h[156] || 48);
        const size = num(124, 12);
        this.hdr = { name, size, mtime: num(136, 12), type };
        this.need = Math.ceil(size / 512) * 512;
        if (this.need === 0) this.entry(Buffer.alloc(0));
      } else {
        const data = this.take(this.need).subarray(0, this.hdr.size);
        this.entry(data);
      }
    }
  }
  entry(data) {
    const h = this.hdr;
    this.hdr = null;
    this.need = 512;
    if (h.type === 'x') {
      const s = data.toString('utf8');
      let i = 0;
      while (i < s.length) {
        const sp = s.indexOf(' ', i);
        if (sp < 0) break;
        const len = parseInt(s.slice(i, sp), 10);
        if (!(len > 0)) break;
        const rec = s.slice(sp + 1, i + len - 1);
        const eq = rec.indexOf('=');
        if (eq > 0) this.pax[rec.slice(0, eq)] = rec.slice(eq + 1);
        i += len;
      }
      return;
    }
    if (h.type === 'L') { this.longName = data.toString('utf8').replace(/\0+$/, ''); return; }
    if (h.type === 'g' || h.type === 'K') return;
    const name = this.pax.path || this.longName || h.name;
    const mtime = this.pax.mtime ? Math.floor(Number(this.pax.mtime)) : h.mtime;
    this.pax = {};
    this.longName = null;
    if (h.type === '0' || h.type === '7' || h.type === '\0') this.onFile(name, data.length, mtime, data);
  }
}

// The first top-level cwd in a transcript held in memory (as firstCwd does on a file).
function firstCwdBuf(buf) {
  const end = Math.min(buf.length, HEAD_MOST);
  let s = 0;
  while (s < end) {
    let nl = buf.indexOf(10, s);
    if (nl < 0 || nl > end) nl = end;
    try { const o = JSON.parse(buf.toString('utf8', s, nl)); if (o && typeof o.cwd === 'string' && o.cwd) return o.cwd; } catch {}
    s = nl + 1;
  }
  return null;
}

// What the collector needs of a matched line, so the cache stays small. '!' stands for a line that
// does not parse (the collector counts it as bad).
function slim(agent, text) {
  let o;
  try { o = JSON.parse(text); } catch { return '!'; }
  if (!o || typeof o !== 'object') return '!';
  const p = o.payload && typeof o.payload === 'object' ? o.payload : null;
  if (agent === 'claude') {
    if (o.type === 'assistant') {
      const m = o.message && typeof o.message === 'object' ? { id: o.message.id, model: o.message.model, usage: o.message.usage } : o.message;
      return JSON.stringify({ type: o.type, timestamp: o.timestamp, cwd: o.cwd, sessionId: o.sessionId, isSidechain: o.isSidechain, requestId: o.requestId, uuid: o.uuid, message: m });
    }
    if (o.type === 'cost-state') return text;
    if (o.type === 'ai-title') return JSON.stringify({ type: o.type, aiTitle: o.aiTitle, sessionId: o.sessionId });
    return JSON.stringify({ type: o.type });
  }
  if (o.type === 'session_meta' && p) {
    const keep = {};
    for (const k of ['id', 'session_id', 'cwd', 'source', 'thread_source', 'forked_from_id', 'model', 'model_provider']) if (k in p) keep[k] = p[k];
    return JSON.stringify({ timestamp: o.timestamp, type: o.type, payload: keep });
  }
  if (o.type === 'turn_context' && p) return JSON.stringify({ timestamp: o.timestamp, type: o.type, payload: { model: p.model } });
  if (o.type === 'event_msg' && p && p.type === 'token_count') return text;
  return JSON.stringify({ type: o.type });
}

function readFileEntry(agent, size, mtime, content) {
  const needles = (agent === 'claude' ? CLAUDE_NEEDLES : CODEX_NEEDLES).map((n) => Buffer.from(n));
  const lines = [];
  matchLines(content, needles, (s, e) => lines.push(slim(agent, content.toString('utf8', s, e))));
  return { size, mtime, cwd: agent === 'claude' ? firstCwdBuf(content) : null, lines };
}

// Copies a folder out of a container. → Map(rel -> entry) or throws.
async function copyFolder(id, dir, agent, timeout, reuse) {
  const files = new Map();
  const tar = new TarReader((name, size, mtime, content) => {
    const rel = name.split('/').slice(1).join('/'); // the copied folder's own name comes first
    if (!rel.endsWith('.jsonl')) return;
    const old = reuse && reuse[rel];
    files.set(rel, old && old.size === size && old.mtime === mtime ? old : readFileEntry(agent, size, mtime, content));
  });
  const r = await dockerRun(['cp', '-L', `${id}:${dir}`, '-'], timeout, (d) => tar.push(d));
  if (r.fail) throw new Error(r.fail);
  if (r.code !== 0) { const e = new Error(firstLine(r.err)); e.missing = /no such|could not find|not found/i.test(r.err); throw e; }
  return files;
}

// Fetches some files of a folder from a running container. → Map(rel -> entry) or throws.
async function fetchFiles(id, dir, rels, agent, timeout) {
  const files = new Map();
  const tar = new TarReader((name, size, mtime, content) => {
    const rel = name.replace(/^\.\//, '');
    if (rels.includes(rel)) files.set(rel, readFileEntry(agent, size, mtime, content));
  });
  const r = await dockerRun(['exec', '-w', '/', id, 'tar', '-cf', '-', '-C', dir, '--', ...rels], timeout, (d) => tar.push(d));
  if (r.fail) throw new Error(r.fail);
  if (r.code !== 0 && r.code !== 1) throw new Error(firstLine(r.err)); // 1: a file changed while read
  return files;
}

const LOGIN_BYTES = 1 << 20; // an auth.json is a few KB; what a container links there may be anything

// Whose the Codex sign-in beside a container's sessions (`dir`) is, running or not, and since when
// (`at`: the copy has the file's mtime alone, in whole seconds, so the account counts from the next).
// Of the file only the account's digest leaves this function (codexAcctOf()).
// → { acct, at }, null without an account, or undefined when docker couldn't tell
async function containerLogin(id, dir, timeout) {
  let login = null, bytes = 0;
  const tar = new TarReader((name, size, mtime, content) => {
    let doc;
    try { doc = JSON.parse(content.toString('utf8')); } catch { return; } // its message would quote the file
    const acct = codexAcctOf(doc);
    login = acct && { acct, at: (mtime + 1) * 1000 };
  });
  const r = await dockerRun(['cp', '-L', `${id}:${path.posix.dirname(dir)}/auth.json`, '-'], timeout, (d) => {
    bytes += d.length;
    if (bytes > LOGIN_BYTES) throw new Error('auth.json too large');
    tar.push(d);
  });
  if (r.fail) return undefined;
  return r.code === 0 ? login : /no such|could not find|not found/i.test(r.err) ? null : undefined;
}

// What is known of a container's Codex account (`old`) with what its sign-in says now (`login`):
// { acct, since, until, gap }. Its readings from `since` (null: all) to `until`, the last time it was
// seen signed in, are the account's. As on the host, the history from before the first look is the
// first account's; without state (`kept` false) nothing says so, and it counts since the sign-in
// became what it is. Another account's count since its sign-in, and so do those of the same account
// after a look that found none (`gap`): what was used in between may be another's. A sign-in file
// older than the last look was put back by something that keeps its time: nothing says when, so only
// what is used from now on counts.
function boxLogin(old, login, now, until, kept) {
  if (login === undefined) return old;
  if (!login) return { ...old, gap: true };
  const { acct, at } = login;
  let since = kept ? old?.since ?? null : at;
  if (old && (old.gap || old.acct !== acct)) since = at > (old.until ?? 0) ? at : now;
  return { acct, since, until };
}

// Lists the transcripts under each candidate folder of a running container. → Map(dir -> Map(rel -> {size, mtime})) or null.
async function listFolders(id, dirs, timeout) {
  const r = await dockerRun(['exec', '-w', '/', id, 'find', ...dirs, '-type', 'f', '-name', '*.jsonl', '-printf', '%H\\t%s\\t%T@\\t%P\\n'], timeout);
  if (r.fail || (r.code !== 0 && r.code !== 1)) return null;
  const errs = r.err.split('\n').filter((l) => l.trim() && !/no such file/i.test(l));
  if (errs.length) return null; // no GNU find, or another failure
  const out = new Map();
  for (const line of r.out.toString('utf8').split('\n')) {
    const f = line.split('\t');
    if (f.length !== 4) continue;
    const dir = f[0].replace(/\/+$/, '');
    if (!out.has(dir)) out.set(dir, new Map());
    out.get(dir).set(f[3], { size: Number(f[1]), mtime: Math.floor(Number(f[2])) });
  }
  return out;
}

function candidates(info) {
  const env = {};
  for (const e of (info.Config && info.Config.Env) || []) { const i = e.indexOf('='); if (i > 0) env[e.slice(0, i)] = e.slice(i + 1); }
  const labels = (info.Config && info.Config.Labels) || {};
  let user = null;
  try {
    const meta = JSON.parse(labels['devcontainer.metadata'] || '[]');
    for (const m of Array.isArray(meta) ? meta : []) if (m && typeof m.remoteUser === 'string') user = m.remoteUser;
    if (!user) for (const m of Array.isArray(meta) ? meta : []) if (m && typeof m.containerUser === 'string') user = m.containerUser;
  } catch {}
  if (!user && info.Config && typeof info.Config.User === 'string') user = info.Config.User.split(':')[0];
  let home = env.HOME || null;
  if (!home && user !== null) home = user === '' || user === 'root' ? '/root' : /^[a-z_][a-z0-9_.-]*$/i.test(user) ? `/home/${user}` : null;
  if (!home && user === null) home = '/root';
  const uniq = (xs) => [...new Set(xs.filter(Boolean).map((x) => x.replace(/\/+$/, '')))];
  return {
    claude: uniq([env.CLAUDE_CONFIG_DIR && `${env.CLAUDE_CONFIG_DIR}/projects`, home && `${home}/.claude/projects`, `${AIC}/claude/projects`]),
    codex: uniq([env.CODEX_HOME && `${env.CODEX_HOME}/sessions`, home && `${home}/.codex/sessions`, `${AIC}/codex/sessions`]),
  };
}

async function readContainer(info, stateDir, timeout, agents, now) {
  const id = info.Id;
  const st = info.State || {};
  const running = !!st.Running;
  const finished = String(st.FinishedAt || '');
  const cands = candidates(info);
  const cfile = stateDir ? path.join(stateDir, 'containers', `${id}.json`) : null;
  let cache = cfile ? readJson(cfile) : null;
  if (!cache || cache.fmt !== CACHE_FMT || cache.id !== id) cache = null;
  const longer = timeout * 10;
  const out = { roots: {}, files: {}, via: null, login: cache?.login };
  // The agents whose files the cache holds, up to date (a cache from before the switches holds
  // both): one read while an agent was off has nothing of it, and an off agent's files stay fresh
  // only while the container has not run since, so neither stands in for it once it is on.
  const held = cache ? (Array.isArray(cache.read) ? cache.read : ['claude', 'codex']) : [];
  const same = cache && !running && !cache.running && cache.finished === finished;
  out.read = [...new Set([...agents, ...held.filter(() => same)])].sort();
  // Whose its Codex readings are, read after them: a login in between only leaves some out. An exited
  // container is asked until it told once (`told`), and all it held by then is seen: up to its end.
  const signIn = async () => {
    if (!agents.includes('codex') || !out.roots.codex) return;
    const login = await containerLogin(id, out.roots.codex, timeout);
    const until = running ? now : Math.max(now, Date.parse(finished) || 0);
    out.login = boxLogin(out.login, login, now, until, !!cfile);
    out.told = login !== undefined;
  };

  if (cache && !running && cache.finished === finished && !cache.running && agents.every((a) => held.includes(a))) {
    out.roots = cache.roots; out.files = cache.files; out.via = 'cache';
    if (!cache.told) await signIn();
    return { out, cfile, write: !!out.told, finished, running };
  }

  let listed = null;
  if (running && cache) listed = await listFolders(id, agents.flatMap((a) => cands[a]), timeout);
  for (const agent of ['claude', 'codex']) {
    const old = cache && cache.files[agent] ? cache.files[agent] : null;
    // An agent turned off: nothing of the container is read; what the cache holds stays for later.
    if (!agents.includes(agent)) { out.roots[agent] = cache ? cache.roots[agent] ?? null : null; out.files[agent] = old ?? {}; continue; }
    if (listed) {
      const dir = cands[agent].find((d) => listed.has(d)) || null;
      out.roots[agent] = dir;
      if (!dir) { out.files[agent] = {}; continue; }
      const now = listed.get(dir);
      const reuse = old && cache.roots[agent] === dir ? old : {};
      const files = {};
      const changed = [];
      for (const [rel, m] of now) {
        const o = reuse[rel];
        if (o && o.size === m.size && o.mtime === m.mtime) files[rel] = o; else changed.push(rel);
      }
      if (changed.length) {
        let got;
        try { got = await fetchFiles(id, dir, changed, agent, longer); } catch { got = null; }
        if (got) for (const [rel, e] of got) files[rel] = e;
        else { const all = await copyFolder(id, dir, agent, longer, reuse); for (const k of Object.keys(files)) delete files[k]; for (const [rel, e] of all) files[rel] = e; }
      }
      out.files[agent] = files;
      out.via = out.via === 'full' ? 'full' : changed.length ? 'changed' : 'cache';
      continue;
    }
    // Copy the whole folder: the cached root first, then each candidate until one exists.
    const tryDirs = [...new Set([cache && cache.roots[agent], ...cands[agent]].filter(Boolean))];
    out.roots[agent] = null;
    out.files[agent] = {};
    for (const dir of tryDirs) {
      try {
        const files = await copyFolder(id, dir, agent, longer, old && cache.roots[agent] === dir ? old : null);
        out.roots[agent] = dir;
        out.files[agent] = Object.fromEntries(files);
        break;
      } catch (e) {
        if (!e.missing) throw e;
      }
    }
    out.via = 'full';
  }
  // Another folder has another sign-in: what was known is of the one before.
  if (cache && cache.roots.codex !== out.roots.codex) out.login = undefined;
  await signIn();
  return { out, cfile, write: !!cfile, finished, running };
}

// → { status, sources: [...], entries: [...] }
// agents: those whose files are read (the switches); the others' cached files stay unread.
async function readContainers(stateDir, timeout, agents, now) {
  const t0 = Date.now();
  const ps = await dockerRun(['ps', '-a', '--no-trunc', '-q', '--filter', 'label=devcontainer.local_folder'], timeout);
  if (ps.fail) return { status: ps.fail, sources: [], entries: [], ms: Date.now() - t0 };
  if (ps.code !== 0) return { status: firstLine(ps.err), sources: [], entries: [], ms: Date.now() - t0 };
  const ids = ps.out.toString('utf8').split('\n').map((x) => x.trim()).filter(Boolean);
  let infos = [];
  if (ids.length) {
    const ins = await dockerRun(['inspect', ...ids], timeout);
    if (ins.fail) return { status: ins.fail, sources: [], entries: [], ms: Date.now() - t0 };
    try { infos = JSON.parse(ins.out.toString('utf8')); } catch { infos = []; }
    if (!Array.isArray(infos) || (ins.code !== 0 && !infos.length)) return { status: firstLine(ins.err), sources: [], entries: [], ms: Date.now() - t0 };
  }
  infos.sort((a, b) => (String(a.Id) < String(b.Id) ? -1 : 1));
  const results = await Promise.all(infos.map(async (info) => {
    const folder = ((info.Config && info.Config.Labels) || {})['devcontainer.local_folder'];
    const box = folder ? baseName(folder) : String(info.Name || info.Id).replace(/^\//, '');
    try { return { info, folder, box, ...(await readContainer(info, stateDir, timeout, agents, now)) }; } catch (e) {
      return { info, folder, box, error: firstLine(e.message) };
    }
  }));
  const sources = [];
  const entries = [];
  for (const r of results) {
    if (r.error) { entries.push({ where: 'container', box: r.box, error: r.error }); continue; }
    const id12 = r.info.Id.slice(0, 12);
    for (const agent of agents) {
      const files = r.out.files[agent] || {};
      const rels = Object.keys(files).sort();
      const root = `/docker/${id12}/${agent}`;
      const src = { agent, where: 'container', box: r.box, project: r.folder || null, roots: [root], files: [], bytes: 0, data: new Map(), via: r.out.via, ...(agent === 'codex' && { login: r.out.login }) };
      for (const rel of rels) { const f = `${root}/${rel}`; src.files.push(f); src.bytes += files[rel].size; src.data.set(f, files[rel]); }
      if (src.files.length) sources.push(src);
    }
    if (r.write) {
      try {
        fs.mkdirSync(path.dirname(r.cfile), { recursive: true });
        writeAtomic(r.cfile, { fmt: CACHE_FMT, id: r.info.Id, finished: r.finished, running: r.running, roots: r.out.roots, files: r.out.files, read: r.out.read, login: r.out.login, told: r.out.told });
      } catch (e) { process.stderr.write(`collect: container cache not kept: ${e.message}\n`); }
    }
  }
  // Caches of containers that are gone
  if (stateDir) {
    const dir = path.join(stateDir, 'containers');
    const keep = new Set(infos.map((i) => `${i.Id}.json`));
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    for (const n of names) if (n.endsWith('.json') && !keep.has(n)) { try { fs.rmSync(path.join(dir, n), { force: true }); } catch {} }
  }
  return { status: 'ok', sources, entries, ms: Date.now() - t0 };
}

// ---------------------------------------------------------------- plugin evals
//
// `claude plugin eval` gives each run a config folder of its own, so its transcripts never reach
// ~/.claude/projects. What a run spent is in the result file the harness keeps under the plugin's
// project, <project>/<eval dir>/results/.../aggregate-result.json (schemaVersion 1): its cost, the
// judge's included, and its turns. Its tokens are only in its trace, which lives as long as the
// temp folder kept with --keep-temp. <state>/evals.json keeps every result file's runs and what
// each trace gave, so a trace is read once, its tokens outlive it, and an unchanged file (a project
// can hold 2,500 of them) is never parsed again.

const EVALS_V = 1; // evals.json
const EVAL_DEPTH = 4; // folders under results/ a result file can be in (--output-dir: <suite>/<case>/)
const EVAL_DIRS_MOST = 20000; // folders looked at under all results/ together, a collection
const TRACE_TAIL = 256 * 1024; // a trace's last bytes, where its last result line is

// A project's eval folders: `evals`, and the manifest's experimental.evals when it is a relative
// path of plain names.
function evalDirs(p) {
  const out = ['evals'];
  const m = readJson(path.join(p, '.claude-plugin', 'plugin.json'));
  const d = m && m.experimental && typeof m.experimental === 'object' ? m.experimental.evals : null;
  if (typeof d === 'string' && !path.posix.isAbsolute(d) && !path.win32.isAbsolute(d)) {
    const parts = d.split(/[\\/]/);
    if (parts.every((x) => x && x !== '.' && x !== '..')) { const j = path.join(...parts); if (!out.includes(j)) out.push(j); }
  }
  return out;
}

// Every aggregate-result.json under dir, at most EVAL_DEPTH folders down, symlinks not followed.
function findResults(dir, depth, out, budget) {
  if (budget.n-- <= 0) return;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.isFile() && e.name === 'aggregate-result.json') out.push(path.join(dir, e.name));
    else if (e.isDirectory() && depth < EVAL_DEPTH) findResults(path.join(dir, e.name), depth + 1, out, budget);
  }
}

// A plugin eval's result → { model, judge, runs } or null. Claude Code's code-review evals write a
// file of the same name and another shape: only the shape tells them apart.
function evalResult(doc) {
  if (!doc || typeof doc !== 'object' || doc.schemaVersion !== 1 || !doc.suite || typeof doc.suite !== 'object' || !Array.isArray(doc.suite.plugins) || !Array.isArray(doc.cases)) return null;
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  const str = (x) => (typeof x === 'string' && x ? x : null);
  const runs = [];
  for (const c of doc.cases) {
    if (!c || typeof c !== 'object' || !c.arms || typeof c.arms !== 'object') continue;
    const name = typeof c.name === 'string' ? c.name : '';
    for (const [arm, list] of Object.entries(c.arms)) {
      if (!Array.isArray(list)) continue;
      list.forEach((r, i) => {
        const start = r && typeof r === 'object' && typeof r.startedAt === 'string' ? Date.parse(r.startedAt) : NaN;
        if (!Number.isFinite(start)) return;
        const cost = Math.max(0, num(r.costUsd)); // the judge's included
        const trace = str(r.tracePath);
        runs.push({
          id: [r.startedAt, name, arm, trace ?? i], ts: start + Math.max(0, num(r.durationSeconds)) * 1000,
          cost, judge: Math.min(cost, Math.max(0, num(r.judgeCostUsd))), n: Math.max(0, Math.round(num(r.turns))), trace, tried: false, use: null,
        });
      });
    }
  }
  return { model: str(doc.suite.modelOverride), judge: str(doc.suite.judgeModel), runs };
}

// A kept trace's tokens and cost by model, { model: [in, out, cr, cw, usd] }, from its last result
// line (each is cumulative), or null.
function traceUsage(file) {
  if (path.basename(file) !== 'trace.jsonl') return null;
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    const last = (from) => {
      const buf = Buffer.allocUnsafe(size - from);
      let got = 0;
      while (got < buf.length) { const n = fs.readSync(fd, buf, got, buf.length - got, from + got); if (!n) break; got += n; }
      const lines = buf.toString('utf8', 0, got).split('\n');
      if (from > 0) lines.shift(); // cut
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"type":"result"')) continue;
        let o;
        try { o = JSON.parse(lines[i]); } catch { continue; }
        if (o && o.type === 'result' && o.modelUsage && typeof o.modelUsage === 'object' && !Array.isArray(o.modelUsage)) return o.modelUsage;
      }
      return null;
    };
    const mu = (size > TRACE_TAIL && last(size - TRACE_TAIL)) || last(0);
    if (!mu) return null;
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    const use = {};
    for (const [model, u] of Object.entries(mu)) {
      if (u && typeof u === 'object') use[model] = [num(u.inputTokens), num(u.outputTokens), num(u.cacheReadInputTokens), num(u.cacheCreationInputTokens), num(u.costUSD)];
    }
    return Object.keys(use).length ? use : null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// The runs of every plugin eval result under the folders, and under those evals.json remembers (a
// project whose transcripts are gone), each run once: a run in two files (a copied results folder)
// is the first file's, by path. → { found: [{ dir, model, judge, runs }], took } or null when
// there is no result file.
function readEvals(folders, stateDir) {
  const t0 = Date.now();
  const cfile = stateDir ? path.join(stateDir, 'evals.json') : null;
  let cache = cfile ? readJson(cfile) : null;
  let changed = false;
  // A cache, not a record: one that can't be read is made again (readState would set it aside).
  if (!cache || typeof cache !== 'object' || cache.v !== EVALS_V || !cache.files || typeof cache.files !== 'object') {
    changed = !!cfile && exists(cfile);
    cache = { files: {} };
  }
  const old = cache.files;
  const own = (f) => Object.prototype.hasOwnProperty.call(old, f) && old[f] && typeof old[f] === 'object' ? old[f] : null;
  const dirs = [...new Set([...folders, ...Object.keys(old).map((f) => own(f)?.dir)].filter((d) => typeof d === 'string' && d))].sort();
  const at = new Map(); // result file -> the project it was found in
  const budget = { n: EVAL_DIRS_MOST };
  for (const p of dirs) {
    for (const d of evalDirs(p)) {
      const found = [];
      findResults(path.join(p, d, 'results'), 0, found, budget);
      for (const f of found) if (!at.has(f)) at.set(f, p);
    }
  }
  const paths = [...at.keys()].sort();
  const files = {};
  for (const f of paths) {
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    const o = own(f);
    const dir = at.get(f);
    if (o && o.size === st.size && o.mtime === st.mtimeMs && (o.runs === null || Array.isArray(o.runs))) {
      if (o.dir !== dir) { o.dir = dir; changed = true; }
      files[f] = o;
      continue;
    }
    changed = true;
    const r = evalResult(readJson(f)); // null: another shape, or unreadable; kept so, until the file changes
    const e = { dir, size: st.size, mtime: st.mtimeMs, model: r ? r.model : null, judge: r ? r.judge : null, runs: r ? r.runs : null };
    if (r && o && Array.isArray(o.runs)) { // written again: a run already known keeps what its trace gave
      const known = new Map(o.runs.filter((x) => x && Array.isArray(x.id)).map((x) => [JSON.stringify(x.id), x]));
      for (const x of e.runs) { const k = known.get(JSON.stringify(x.id)); if (k) { x.tried = !!k.tried; x.use = k.use ?? null; } }
    }
    files[f] = e;
  }
  // A file no longer found is forgotten, but not while its project can't be reached (a volume not
  // mounted): its traces may be gone by the time it is back. Kept, it counts for nothing.
  for (const f of Object.keys(old)) {
    if (files[f]) continue;
    const o = own(f);
    if (o && typeof o.dir === 'string' && o.dir && !isDir(o.dir)) files[f] = o; else changed = true;
  }

  const seen = new Set();
  const found = [];
  let n = 0, runs = 0, traces = 0;
  for (const f of paths) {
    const e = files[f];
    if (!e || !Array.isArray(e.runs)) continue;
    n++;
    const mine = [];
    for (const x of e.runs) {
      if (!x || !Array.isArray(x.id)) continue;
      const k = JSON.stringify(x.id);
      if (seen.has(k)) continue;
      seen.add(k);
      // Looked at once, found or not: a deleted trace doesn't come back.
      if (!x.tried && typeof x.trace === 'string') { x.tried = true; x.use = traceUsage(x.trace); changed = true; }
      if (x.use) traces++;
      mine.push(x);
    }
    runs += mine.length;
    if (mine.length) found.push({ dir: e.dir, model: e.model, judge: e.judge, runs: mine, mtime: e.mtime });
  }
  if (cfile && changed) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      writeAtomic(cfile, { v: EVALS_V, files });
    } catch (e) { process.stderr.write(`collect: eval results not kept: ${e.message}\n`); }
  }
  return n ? { found, took: { files: n, runs, traces, ms: Date.now() - t0 } } : null;
}

// ---------------------------------------------------------------- collecting

class Collector {
  constructor() {
    this.bad = 0;
    this.lines = 0;
    this.claude = new Map(); // file -> state
    this.codex = new Map();
    this.copilot = new Map();
    this.mistral = new Map();
    this.mistralModels = new Map(); // session folder -> [sequence, model] of each recorded change
    this.heads = new Map(); // file -> its first cwd, for files that are not on this disk
  }

  line(src, file, s) {
    this.lines++;
    // A Copilot line with a quota snapshot holds the whole request (about 100 KB): only the
    // snapshot and the line's own time are read from it.
    if (src.agent === 'copilot' && s.length > 32768 && !s.startsWith('{"type":"assistant.message"') && !s.startsWith('{"type":"session.shutdown"') && !s.startsWith('{"type":"session.usage_record"')) { this.copilotQuota(this.copilotFile(src, file), s); return; }
    let o;
    try { o = JSON.parse(s); } catch { this.bad++; return; }
    if (!o || typeof o !== 'object') { this.bad++; return; }
    if (src.agent === 'claude') this.claudeLine(src, file, o);
    else if (src.agent === 'copilot') this.copilotLine(src, file, o);
    else if (src.agent === 'mistral') this.vibeLine(file, o);
    else this.codexLine(src, file, o);
  }

  vibeLine(file, record) {
    const folder = path.dirname(file);
    if (path.basename(folder) !== 'journal' && !vibeLog(file)) return;
    const dir = path.dirname(folder);
    // A result also appears as an action_result and in a cumulative snapshot.
    // Only the accepted core input has both the per-request usage and its time.
    const input = record.payload?.input;
    if (record.type === 'projection_delta') {
      const model = record.payload?.session_api?.agent_config?.completion?.model;
      if (typeof model !== 'string' || !Number.isSafeInteger(record.sequence)) return;
      if (!this.mistralModels.has(dir)) this.mistralModels.set(dir, []);
      this.mistralModels.get(dir).push([record.sequence, model]);
      return;
    }
    if (record.type !== 'core_input' || input?.command?.type !== 'completion_succeeded') return;
    const usage = input.command.result?.usage, ts = input.determinism?.time_unix_ms;
    const cached = usage?.cached_input_tokens ?? 0;
    if (!Number.isSafeInteger(record.sequence) || !Number.isSafeInteger(ts) || ts <= 0 ||
        ![usage?.input_tokens, usage?.output_tokens, cached].every(n => Number.isSafeInteger(n) && n >= 0) ||
        cached > usage.input_tokens) return;
    if (!this.mistral.has(dir)) this.mistral.set(dir, new Map());
    this.mistral.get(dir).set(record.sequence, { ts, in: usage.input_tokens - cached,
      out: usage.output_tokens, cr: cached, cw: 0 });
  }

  // The journal names the model only when it changes. Each generation's snapshot, named
  // after its last sequence number, holds the one in use when the next segment starts.
  vibeModels(dir, steps) {
    const models = [...(this.mistralModels.get(dir) ?? [])];
    let generations = [];
    try { generations = fs.readdirSync(path.join(dir, 'generations')); } catch {}
    for (const name of generations) {
      const model = readJson(path.join(dir, 'generations', name, 'projection-state.json'))?.session_api?.agent_config?.completion?.model;
      if (/^\d+$/.test(name) && typeof model === 'string') models.push([Number(name), model]);
    }
    models.sort((a, b) => a[0] - b[0]);
    for (const [seq, step] of steps) step.model = models.findLast(([from]) => from < seq)?.[1];
  }

  vibeSession(dir) {
    const steps = this.mistral.get(dir) ?? new Map();
    if (steps.size) this.vibeModels(dir, steps);
    const entry = readJson(path.join(dir, 'listing-summary.json'))?.entry;
    const meta = readJson(path.join(dir, 'meta.json'));
    const project = entry?.metadata?.cwd ?? meta?.environment?.working_directory ?? meta?.repository_root;
    const model = meta?.config?.model_name ?? entry?.metadata?.active_model ?? meta?.config?.active_model;
    const title = entry?.session?.title;
    const usage = entry?.session?.tokenUsage;
    const cached = usage?.cachedInputTokens ?? 0;
    const total = { ts: entry?.session?.createdAt, in: usage?.inputTokens - cached, out: usage?.outputTokens, cr: cached };
    return {
      id: path.basename(dir),
      title: typeof title === 'string' ? title.trim().slice(0, 200) || null : null,
      project: typeof project === 'string' ? project : null,
      model: typeof model === 'string' ? model : null,
      sub: entry || meta ? Boolean(entry?.metadata?.parent_session_id ?? meta?.parent_session_id) : null,
      total: total.ts > 0 && Object.values(total).every(n => Number.isSafeInteger(n) && n >= 0) ? total : null,
      steps,
    };
  }

  vibeSessions(sources, stateDir, now) {
    const sessions = (sources.find(s => s.agent === 'mistral')?.sessions ?? []).map(dir => this.vibeSession(dir));
    const file = stateDir && path.join(stateDir, 'mistral.json');
    if (file && (sessions.length || exists(file))) {
      try {
        fs.mkdirSync(stateDir, { recursive: true });
        withLock(stateDir, () => keepVibe(file, sessions, now));
      } catch (e) {
        process.stderr.write(`collect: Vibe history not kept: ${e.message}\n`);
      }
    }
    for (const s of sessions) {
      const model = s.model ?? 'unknown';
      for (const step of s.steps.values()) step.model ??= model;
      for (const [i, part] of vibeUnseen(s).entries()) s.steps.set(`unseen ${i}`, { ...part, model, count: 0, cw: 0 });
    }
    return sessions.filter(s => s.steps.size);
  }

  claudeFile(src, file) {
    let st = this.claude.get(file);
    if (!st) {
      const root = src.roots.find((r) => file.startsWith(r + path.sep)) || src.roots[0];
      const rel = path.relative(root, file).split(path.sep);
      // <projdir>/<session>.jsonl, or <projdir>/<session>/subagents/agent-*.jsonl
      const session = rel.length >= 3 ? rel[1] : path.basename(file, '.jsonl');
      st = { src, file, projdir: path.join(root, rel[0]), session, sub: rel.length >= 3, msgs: new Map(), costs: [], cwd: null, title: null, maxTs: -Infinity };
      this.claude.set(file, st);
    }
    return st;
  }

  claudeLine(src, file, o) {
    const st = this.claudeFile(src, file);
    if (o.type === 'ai-title') { if (typeof o.aiTitle === 'string' && o.aiTitle) st.title = o.aiTitle; return; }
    if (o.type === 'cost-state') {
      if (typeof o.totalCostUSD === 'number' && o.modelUsage && typeof o.modelUsage === 'object') st.costs.push(o);
      return;
    }
    if (o.type !== 'assistant') return;
    const m = o.message;
    const u = m && m.usage;
    if (!u || typeof u !== 'object') return;
    const model = typeof m.model === 'string' ? m.model : 'unknown';
    if (model === '<synthetic>') return;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) { this.bad++; return; }
    const id = m.id || o.requestId || o.uuid;
    if (!id) return;
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    const cw = num(u.cache_creation_input_tokens);
    const split = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
    const cw1h = split ? Math.min(cw, num(split.ephemeral_1h_input_tokens)) : 0;
    if (st.cwd === null && typeof o.cwd === 'string' && o.cwd) st.cwd = o.cwd;
    if (ts > st.maxTs) st.maxTs = ts;
    st.msgs.set(id, {
      id, ts, model, sub: st.sub || o.isSidechain === true,
      in: num(u.input_tokens), out: num(u.output_tokens), cr: num(u.cache_read_input_tokens), cw, cw5: cw - cw1h, cw1h,
    });
  }

  codexFile(src, file) {
    let st = this.codex.get(file);
    if (!st) { st = { src, file, meta: null, model: null, prevTotal: undefined, events: [], limits: [] }; this.codex.set(file, st); }
    return st;
  }

  codexLine(src, file, o) {
    const st = this.codexFile(src, file);
    const p = o.payload;
    if (!p || typeof p !== 'object') return;
    if (o.type === 'session_meta') { if (!st.meta) st.meta = p; return; }
    if (o.type === 'turn_context') { if (typeof p.model === 'string' && p.model) st.model = p.model; return; }
    if (o.type !== 'event_msg' || p.type !== 'token_count') return;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) { this.bad++; return; }
    if (p.rate_limits && typeof p.rate_limits === 'object') {
      st.limits.push({ ts, fp: JSON.stringify(p), rl: p.rate_limits });
    }
    const info = p.info;
    const last = info && info.last_token_usage;
    if (!last || typeof last !== 'object') return;
    const total = info.total_token_usage ? info.total_token_usage.total_tokens : undefined;
    if (total !== undefined && total === st.prevTotal) return; // repeats the previous event
    if (total !== undefined) st.prevTotal = total;
    st.events.push({ ts, fp: JSON.stringify([info.total_token_usage ?? null, last]), model: st.model, u: last });
  }

  copilotFile(src, file) {
    let st = this.copilot.get(file);
    if (!st) { st = { src, file, cwd: null, first: null, recs: [], replies: new Map(), hasUsage: false, model: null, quota: [] }; this.copilot.set(file, st); }
    return st;
  }

  // <session-state>/<session>/events.jsonl, in order: a session.start or session.resume gives the
  // folder the calls after it ran in; a usage record is one model call.
  copilotLine(src, file, o) {
    const st = this.copilotFile(src, file);
    const d = o.data;
    if (!d || typeof d !== 'object') return;
    const q = d.quotaSnapshots && d.quotaSnapshots.premium_interactions;
    if (q) this.copilotPoint(st, Date.parse(o.timestamp), q);
    if (o.type === 'session.start' || o.type === 'session.resume') {
      this.finishCopilotReplies(st);
      const cwd = d.context && d.context.cwd;
      if (typeof cwd === 'string' && cwd) { st.cwd = cwd; if (st.first === null) st.first = cwd; }
      return;
    }
    if (o.type === 'session.model_change') { st.model = d.newModel; return; }
    if (o.type === 'session.shutdown') { this.finishCopilotReplies(st, d.modelMetrics, Date.parse(o.timestamp)); return; }
    if (o.type === 'assistant.message') {
      const id = d.messageId || o.id, ts = Date.parse(o.timestamp);
      if (id && !st.hasUsage && Number.isFinite(ts) && Number.isFinite(d.outputTokens) && d.outputTokens > 0) {
        st.replies.set(id, { id: 'reply:' + id, ts, cwd: st.cwd, model: st.model || 'unknown',
          out: d.outputTokens, in: 0, cr: 0, cw: 0, pr: 0 });
      }
      return;
    }
    const u = d.usage;
    if (o.type !== 'session.usage_record' || !u || typeof u !== 'object') return;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) { this.bad++; return; }
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
    const id = (u.accounting && u.accounting.usageId) || o.id;
    if (!id) return;
    st.hasUsage = true;
    st.replies.clear();
    // inputTokens counts the cache's reads and writes; outputTokens the reasoning.
    const cr = num(u.cacheReadTokens), cw = num(u.cacheWriteTokens);
    const byok = u.isByok === true, aiu = !byok && u.copilotUsage?.totalNanoAiu;
    st.recs.push({
      id, ts, cwd: st.cwd, model: typeof u.model === 'string' && u.model ? u.model : 'unknown', sub: false, byok,
      in: Math.max(0, num(u.inputTokens) - cr - cw), out: num(u.outputTokens), cr, cw, pr: byok ? 0 : num(u.cost),
      ...(Number.isFinite(aiu) && { aiu: aiu / 1e9 }),
    });
  }

  // Older CLIs report output on each reply. A one-call shutdown summary also identifies
  // its input and cache usage unambiguously; a multi-call total has no per-reply timestamps.
  finishCopilotReplies(st, metrics, closedAt) {
    if (st.replies.size === 1 && metrics && Object.keys(metrics).length === 1) {
      const [model, m] = Object.entries(metrics)[0];
      const reply = st.replies.values().next().value;
      const u = m?.usage;
      if (m?.requests?.count === 1 && u?.outputTokens === reply.out && (reply.model === 'unknown' || reply.model === model)) {
        // A reply already eligible for saved history must keep its row key on later scans.
        if (Number.isFinite(closedAt) && localParts(reply.ts).d > dayShift(localParts(closedAt).d, -SETTLED_DAYS)) reply.model = model;
        reply.beforeShutdown = { in: reply.in, cr: reply.cr, cw: reply.cw, pr: reply.pr };
        reply.cr = Math.max(0, u.cacheReadTokens || 0);
        reply.cw = Math.max(0, u.cacheWriteTokens || 0);
        reply.in = Math.max(0, (u.inputTokens || 0) - reply.cr - reply.cw);
        reply.pr = Math.max(0, m.requests.cost || 0);
      }
    }
    for (const reply of st.replies.values()) st.recs.push(reply);
    st.replies.clear();
    st.hasUsage = false;
  }

  copilotQuota(st, s) {
    const m = /"premium_interactions":(\{[^{}]*\})/.exec(s);
    const t = s.lastIndexOf('"timestamp":"');
    if (!m || t < 0) return;
    let q;
    try { q = JSON.parse(m[1]); } catch { this.bad++; return; }
    this.copilotPoint(st, Date.parse(s.slice(t + 13, s.indexOf('"', t + 13))), q);
  }

  copilotPoint(st, ts, q) {
    if (!Number.isFinite(ts) || !q || typeof q !== 'object') return;
    const point = premiumReading(ts, Date.parse(q.resetDate), q.remainingPercentage, q.entitlementRequests, q.isUnlimitedEntitlement, q.hasQuota);
    if (point) st.quota.push(point);
  }
}

// ---------------------------------------------------------------- projects

function herdrWorktrees(home) {
  const s = readJson(path.join(home, '.config', 'herdr-app', 'settings.json'));
  const d = s && s.worktrees && typeof s.worktrees.directory === 'string' && s.worktrees.directory;
  return d ? expandHome(d, home) : path.join(home, '.herdr', 'worktrees');
}

const sepOf = (p) => (WIN_PATH.test(p) && p.includes('\\') ? '\\' : '/');
// The parts of p under the folder dir: [] for dir itself, null when p is not inside it.
function partsUnder(p, dir) {
  if (WIN_PATH.test(p) && WIN_PATH.test(dir)) {
    const rel = path.win32.relative(dir, p);
    if (rel === '') return [];
    return rel === '..' || rel.startsWith('..\\') || path.win32.isAbsolute(rel) ? null : rel.split('\\');
  }
  if (p === dir) return [];
  return p.startsWith(dir + '/') ? p.slice(dir.length + 1).split('/') : null;
}

function claudeWorktree(p) {
  const m = p.match(WIN_PATH.test(p) ? /^(.+?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+([\\/].*)?$/ : /^(.+?)\/\.claude\/worktrees\/[^/]+(\/.*)?$/);
  return m && !/^[a-z]:$/i.test(m[1]) ? m[1] + (m[2] || '') : p; // not C:\.claude\worktrees\x, as not /.claude/worktrees/x
}

function decodeProjdir(dir) {
  // Lossy: Claude Code writes every '/', '.' and '_' as '-'. Used only when no transcript says its cwd.
  return path.basename(dir).replace(/-/g, '/') || '/';
}

// Maps raw project paths to the paths rows show.
function projectMapper(raws, wt) {
  const byBase = new Map();
  for (const r of raws) {
    if (r.where !== 'host') continue;
    const p = claudeWorktree(r.path);
    if (partsUnder(p, wt)) continue;
    const win = WIN_PATH.test(p);
    const b = win ? baseName(p).toLowerCase() : baseName(p);
    if (!byBase.has(b)) byBase.set(b, new Map());
    const k = win ? p.replace(/\\/g, '/').toLowerCase() : p; // one folder, however it is written
    if (!byBase.get(b).has(k)) byBase.get(b).set(k, p);
  }
  const unique = (b) => { const s = byBase.get(b); return s && s.size === 1 ? [...s.values()][0] : null; };
  return (p) => {
    p = claudeWorktree(p);
    const rest = partsUnder(p, wt);
    if (rest && rest.length >= 2 && rest[0]) {
      const repo = unique(WIN_PATH.test(p) ? rest[0].toLowerCase() : rest[0]) || wt + sepOf(wt) + rest[0];
      const tail = rest.slice(2).join(sepOf(repo));
      p = repo + (tail ? sepOf(repo) + tail : '');
    }
    return p;
  };
}

// ---------------------------------------------------------------- aggregation

const SEP = '\u0001';
const rowKey = (r, withHour) => [r.d, withHour ? r.h : null, r.agent, r.where, r.box, r.project, r.model, r.sub].join(SEP) + (r.byok ? SEP + 'byok' : '');
const sessKey = (r) => [r.d, r.agent, r.where, r.box, r.project].join(SEP);
const hourKey = r => rowKey(r, true);
const dayKey = r => rowKey(r, false);
// A session can also start in the literal parent of the branches.
const sourceKey = (key, r, origin = r.origin) => origin ? 'tree' + SEP + key({ ...r, project: origin }) : key(r);
const weight = (m) => m.in + 5 * m.out + 0.1 * m.cr + 1.25 * m.cw5 + 2 * m.cw1h;
const round6 = (x) => Math.round(x * 1e6) / 1e6;
// Adds a Copilot row's pr and aiu (AI Credits) to another's.
const charge = (o, r) => { for (const f of ['pr', 'aiu']) if (r[f] != null) o[f] = round6((o[f] ?? 0) + r[f]); };

function sumUsage(o, r) {
  for (const f of ['n', 'in', 'out', 'cr', 'cw']) o[f] += r[f];
  if (r.cost !== null) o.cost = round6((o.cost ?? 0) + r.cost);
  charge(o, r);
}

// A Codex window's readings [ms, pct] (copies and other limits already left out) as its trail.
// Inside a window it only rises, at most one point an hour (a rise inside the hour of the last
// point moves that point). A reading under the last by fewer than CHECK_POINTS is noise; one by
// CHECK_POINTS or more is held, and believed as a reset of the limit once a reading at least
// CONFIRM_MS later is as low, with none in between that denies it: OpenAI's servers have
// disagreed for an hour about the window (0% from one, 9% from another, turn by turn), and in 60
// weeks of readings no reset was found that way. A reset is a restart [the time of the first low
// reading, the reading before it], and two points that a later rise never moves (the first low
// reading and the one that confirmed it), so the trail read again says the same.
// Keep recent readings, including flat ones, for the chart's burst projection. One per minute
// bounds the snapshot even when many sessions report the same account limit.
function codexTrail(points, now = Infinity, keepPending = false) {
  const trail = [], restarts = [], samples = [];
  const sample = (ts, pct) => {
    if (ts < now - CODEX_SAMPLE_MS || ts > now) return;
    const last = samples[samples.length - 1];
    if (last && Math.floor(last[0] / 60000) === Math.floor(ts / 60000)) samples.pop();
    samples.push([ts, pct]);
  };
  let fixed = -1, pend = null;
  for (const [ts, pct] of [...points].sort((a, b) => a[0] - b[0])) {
    const last = trail[trail.length - 1];
    if (last && pct <= last[1] - CHECK_POINTS) {
      if (!pend) pend = [ts, pct];
      else if (ts - pend[0] >= CONFIRM_MS) {
        restarts.push([pend[0], last[1]]);
        trail.push([pend[0], pend[1]], [ts, Math.max(pct, pend[1])]);
        samples.length = 0;
        sample(pend[0], pend[1]);
        sample(ts, Math.max(pct, pend[1]));
        fixed = trail.length - 1;
        pend = null;
      }
      continue;
    }
    pend = null;
    if (!last || pct >= last[1]) sample(ts, pct);
    if (last && pct <= last[1]) continue;
    if (last && trail.length - 1 !== fixed && Math.floor(ts / 3600000) === Math.floor(last[0] / 3600000)) { last[0] = ts; last[1] = pct; continue; }
    trail.push([ts, pct]);
  }
  return { trail, restarts, samples, pct: trail.length ? trail[trail.length - 1][1] : null, ...(keepPending && { pending: pend }) };
}

// Copilot's month: it starts a calendar month before its reset, at the same time of day (UTC, as
// GitHub gives the reset).
function monthBefore(resets) {
  const t = new Date(resets);
  // Day zero is the final day of the preceding month. Starting there
  // avoids carrying March 31 into March again when February is shorter.
  const day = t.getUTCDate();
  t.setUTCDate(0);
  t.setUTCDate(Math.min(day, t.getUTCDate()));
  return t.getTime();
}

// A Codex reading of a model's own limit (Spark's: a limit_name, a limit_id other than codex),
// not the account's.
const codexOwnLimit = (rl) => (typeof rl.limit_name === 'string' && rl.limit_name !== '') || (typeof rl.limit_id === 'string' && rl.limit_id !== 'codex');

// The earlier weeks of a limit, newest first, from { resets: trail }: the highest reading each reached.
function earlierWeeks(weeks, current) {
  return Object.keys(weeks).sort((a, b) => Number(a) - Number(b)).filter((k) => k !== current && Array.isArray(weeks[k])).reverse().map((k) => ({
    resets: Number(k), peak: weeks[k].reduce((m, x) => (Array.isArray(x) && typeof x[1] === 'number' && x[1] > m ? x[1] : m), 0),
  }));
}

// A later reset can appear briefly while the earlier-reset window is still in use.
// Keep it in the cache in case it resumes. Leave it out of history when its entire
// trail falls between readings of the earlier-reset window.
function earlierCodexWeeks(weeks, current) {
  const spans = Object.keys(weeks).flatMap((key) => {
    const trail = pairs(weeks[key]);
    return trail.length ? [{ key, resets: Number(key), first: trail[0][0], last: trail.at(-1)[0] }] : [];
  });
  const prior = Object.fromEntries(spans
    .filter((w) => !spans.some((other) => other.resets < w.resets && other.first < w.first && other.last > w.last))
    .map(({ key }) => [key, weeks[key]]));
  return earlierWeeks(prior, current);
}

// evals: (the folders host sessions started in) → readEvals()'s answer, or null for none.
// ---------------------------------------------------------------- Copilot's quota cache
//
// Copilot keeps the account's last answer about its plan in copilot-user-cache.json: two `//`
// lines, then { copilotUserCache: { <key>: { retrievedAt, response } } } (a login can have several
// entries), a response with quota_snapshots.premium_interactions (percent_remaining, entitlement,
// unlimited, timestamp_utc) and quota_reset_date_utc. It counts every Copilot client's use up to
// its time. Copilot CLI (from 1.0.81) and VS Code's Copilot write it when one starts and asks
// GitHub again, and on the CLI's /usage: never for a message. The CLI stopped writing the snapshot
// into its session files after 1.0.108 (issue #42): this is the month's reading now, those a
// fallback. Only --copilot-quota-network also asks the installed CLI to refresh.

function copilotCacheFile(home, env) {
  if (env && process.env.COPILOT_CACHE_HOME) return path.join(path.resolve(process.env.COPILOT_CACHE_HOME), 'copilot-user-cache.json');
  const dir = process.platform === 'win32' ? path.join(env && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : path.join(home, 'AppData', 'Local'), 'copilot')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Caches', 'copilot')
    : path.join(env && process.env.XDG_CACHE_HOME ? process.env.XDG_CACHE_HOME : path.join(home, '.cache'), 'copilot');
  return path.join(dir, 'copilot-user-cache.json');
}

// A zero allowance has no percentage used. Keep its timestamp so it supersedes older readings.
function premiumReading(ts, resets, left, entitlement, unlimited, hasQuota) {
  unlimited = unlimited === true;
  const noQuota = !unlimited && (entitlement === 0 || (hasQuota === false && entitlement == null));
  if (!Number.isFinite(ts) || (!unlimited && !noQuota && (!Number.isFinite(left) || !Number.isFinite(resets)))) return null;
  return { ts, resets: Number.isFinite(resets) ? resets : null, unlimited,
    pct: unlimited || noQuota ? null : Math.round(Math.min(100, Math.max(0, 100 - left)) * 10) / 10,
    entitlement: noQuota ? 0 : typeof entitlement === 'number' && entitlement > 0 ? entitlement : null };
}

// Each login's reading, as copilotPoint() keeps a session file's: { ts, unlimited, resets, pct, entitlement }.
function readCopilotCache(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  let doc;
  try { doc = JSON.parse(text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')); } catch { return []; }
  const out = [];
  for (const [key, e] of Object.entries(doc?.copilotUserCache ?? {})) {
    const r = e?.response, snapshots = r?.quota_snapshots;
    if (!snapshots) continue;
    const q = snapshots.premium_interactions;
    const retrieved = Date.parse(e.retrievedAt);
    const resets = Date.parse(r.quota_reset_date_utc);
    let point = q && premiumReading(Date.parse(q.timestamp_utc) || retrieved, resets, q.percent_remaining, q.entitlement, q.unlimited, q.has_quota);
    if (r.access_type_sku === 'free_limited_copilot' && Number.isFinite(resets)) {
      const free = {};
      for (const kind of ['chat', 'completions']) {
        const balance = snapshots[kind];
        // quota_remaining is the exact balance (197.1); remaining is that rounded down.
        const left = Number.isFinite(balance?.quota_remaining) ? balance.quota_remaining : balance?.remaining;
        if (!balance || balance.unlimited || !(balance.entitlement > 0) || !Number.isFinite(left)) continue;
        const at = Date.parse(balance.timestamp_utc) || retrieved;
        if (!Number.isFinite(at)) continue;
        const remaining = Math.min(balance.entitlement, Math.max(0, left));
        free[kind] = { at, resets, start: monthBefore(resets), remaining, entitlement: balance.entitlement,
          pct: 100 * (1 - remaining / balance.entitlement) };
      }
      if (Object.keys(free).length) {
        if (!point) point = { ts: (free.chat ?? free.completions).at, resets, unlimited: false, pct: null, entitlement: null };
        point.free = free;
      }
    }
    const tb = r.token_based_billing ?? q?.token_based_billing;
    if (point) {
      // Identify a change of cache entry without sharing a login or the raw key.
      if (key) point.cacheKey = createHash('sha256').update('copilot-cache:' + key).digest('hex');
      if (tb != null) point.tb = tb === true;
      out.push(point);
    }
  }
  return out;
}

// Copilot CLI's stdio server speaks Content-Length framed JSON-RPC. Ask for the
// current account's quota only. No prompts, login, credentials or session creation.
function copilotRequest(cmd) {
  return new Promise(resolve => {
    const child = spawnQuota(cmd, ['--headless', '--stdio', '--no-auto-update'], 'pipe');
    if (!child) return resolve(null);
    const bytes = Buffer.alloc(256 * 1024);
    let size = 0, offset = 0, reply;
    const stop = watchQuota(child, 10_000, ok => resolve(ok ? reply : null));
    child.stdout.on('data', chunk => {
      if (reply !== undefined) return;
      if (size + chunk.length > bytes.length) return stop();
      size += chunk.copy(bytes, size);
      // Frames may span chunks or arrive together with unrelated notifications.
      while (offset < size) {
        const end = bytes.subarray(0, size).indexOf('\r\n\r\n', offset);
        if (end < 0) return;
        const header = bytes.toString('ascii', offset, end);
        const len = Number(/^Content-Length: *(\d+) *$/im.exec(header)?.[1]);
        const start = end + 4;
        if (!(len > 0) || start + len > bytes.length) return stop();
        if (start + len > size) return;
        offset = start + len;
        let frame;
        try { frame = JSON.parse(bytes.toString('utf8', start, offset)); } catch { return stop(); }
        if (frame?.jsonrpc !== '2.0' || frame.id !== 1 || frame.method) continue;
        // Timestamp the reply before waiting for a potentially slow CLI exit.
        reply = frame.error ? null : { at: Date.now(), snapshots: frame.result?.quotaSnapshots };
        child.stdin.end(); // EOF shuts down the headless CLI.
        return;
      }
    });
    const request = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'account.getQuota', params: {} });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(request)}\r\n\r\n${request}`);
  });
}

// The CLI can be signed into a different account from any cached login. Keep
// its observation out of the cache, billing decisions and stored month trails.
// The views may combine sources only after an explicit same-account choice.
async function refreshCopilotQuota(home, customHome, fixedTime) {
  try {
    const cmd = quotaCommand('copilot', home, customHome);
    const reply = cmd && await copilotRequest(cmd);
    if (!reply?.snapshots) return null;
    const { snapshots } = reply;
    const now = fixedTime ?? reply.at;
    const valid = pct => Number.isFinite(pct) && pct >= 0 && pct <= 100;
    const q = snapshots.premium_interactions;
    const unlimited = q?.isUnlimitedEntitlement === true || q?.entitlementRequests === -1;
    const reset = Date.parse(q?.resetDate);
    let reading = unlimited ? { at: now, unlimited: true, pct: null } : null;
    if (!unlimited && Number.isFinite(q?.entitlementRequests) && q.entitlementRequests > 0 &&
        valid(q.remainingPercentage) && reset > now) {
      const point = premiumReading(now, reset, q.remainingPercentage, q.entitlementRequests, false, q.hasQuota);
      reading = { ...copilotReading([point], now), ...(typeof q.tokenBasedBilling === 'boolean' && { tb: q.tokenBasedBilling }) };
    }
    // A partial reply can still have a valid balance. Never treat a missing
    // window as zero or give a cached balance the timestamp of this request.
    const free = {};
    for (const kind of ['chat', 'completions']) {
      const balance = snapshots[kind];
      const entitlement = balance?.entitlementRequests;
      const resets = Date.parse(balance?.resetDate);
      if (balance?.isUnlimitedEntitlement || !Number.isFinite(entitlement) || entitlement <= 0 ||
          !valid(balance.remainingPercentage) || !(resets > now)) continue;
      const remaining = round6(entitlement * balance.remainingPercentage / 100);
      free[kind] = { at: now, resets, start: monthBefore(resets), remaining, entitlement, pct: 100 - balance.remainingPercentage };
    }
    if (Object.keys(free).length) {
      reading ??= { at: now, entitlement: 0, pct: null };
      reading.free = free;
    }
    return reading;
  } catch { return null; }
}

// A cache key identifies one login entry. Session snapshots and old unscoped
// trails have no such identity, even when their reset times match exactly.
function cacheTrail(entries, key, resets, points, now) {
  const prior = key && Array.isArray(entries) && entries.find(e => e?.key === key && e.resets === resets);
  const input = pairs(prior?.trail);
  if (prior?.pending) input.push(...pairs([prior.pending]));
  return codexTrail([...input, ...points], now, true);
}

function setCopilotPeaks(copilot, months, entries, now) {
  // Native history keeps completed legacy months. When linking to a CLI,
  // only peaks attributable to this exact cache entry can travel with it.
  const scoped = {};
  for (const e of entries) {
    if (copilot.cacheKey && e.key !== copilot.cacheKey) continue;
    if (e.resets > now || !e.trail.length) continue;
    const previous = scoped[e.resets];
    if (!previous || previous.at(-1)[0] < e.trail.at(-1)[0]) scoped[e.resets] = e.trail;
  }
  const current = copilot.month ? String(copilot.month.resets) : null;
  const peaks = trails => earlierWeeks(trails, current).filter(w => w.resets <= now).slice(0, TRAIL_MONTHS - 1);
  copilot.months = peaks({ ...months, ...scoped });
  if (copilot.cacheKey) copilot.cacheMonths = peaks(scoped);
}

// The widget applies the same trail rules as the dialog, reading copilot.json without writing it.
const latest = (l) => l.reduce((a, b) => (!a || b.ts > a.ts ? b : a), null);
function copilotReading(points, now, stateDir = null) {
  const q = latest(points);
  if (!q) return null;
  if (q.pct !== null && q.resets <= now) return { at: q.ts, cacheKey: q.cacheKey, resets: q.resets, pct: null, ...(q.free && { free: q.free }) };
  let pct = q.pct;
  if (pct !== null && q.resets !== null) {
    const kept = stateDir ? readJson(path.join(stateDir, 'copilot.json')) : null;
    const win = cacheTrail(kept?.entries, q.cacheKey, q.resets, [[q.ts, q.pct]], now);
    if (win.pct != null) pct = win.pct;
  }
  return { at: q.ts, cacheKey: q.cacheKey, unlimited: q.unlimited, resets: q.resets, start: q.resets === null ? null : monthBefore(q.resets), pct, entitlement: q.entitlement, ...(q.free && { free: q.free }) };
}

function finish(col, sources, home, now, evals = null, cpCache = [], openCode = new Map(), agy = [], mistral = []) {
  const today = localParts(now).d;
  const hourlyFrom = dayShift(today, -(HOURLY_DAYS - 1));
  const wt = herdrWorktrees(home);

  // --- Claude: one copy of each message. A resumed session copies its parent's messages into a
  // new file and goes on from there, so the copy kept is the one in the file that ends first.
  const cfiles = [...col.claude.values()].sort((a, b) => a.maxTs - b.maxTs || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const owner = new Map(); // message id -> file state
  for (const st of cfiles) for (const id of st.msgs.keys()) if (!owner.has(id)) owner.set(id, st);

  // sessions: their files, cost-state and starting folder
  const sessions = new Map(); // src.id:session -> {src, main, files, cs, msgs}
  const byPath = [...col.claude.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const sess = (st) => {
    const k = st.src.id + ':' + st.session;
    let s = sessions.get(k);
    if (!s) { s = { key: k, src: st.src, projdir: st.projdir, session: st.session, main: null, subs: [], cs: null, msgs: [], raw: null, project: null }; sessions.set(k, s); }
    return s;
  };
  for (const st of byPath) {
    const s = sess(st);
    if (st.sub) s.subs.push(st); else s.main = st;
    for (const c of st.costs) if (!s.cs || c.totalCostUSD > s.cs.totalCostUSD) s.cs = c;
    for (const m of st.msgs.values()) if (owner.get(m.id) === st) {
      m.fileTime = st.src.fileTimes?.get(st.file);
      s.msgs.push(m);
    }
  }
  // sessions whose main file has no usage line still need their files known
  for (const src of sources) {
    if (src.agent !== 'claude') continue;
    for (const f of src.files) if (!col.claude.has(f)) col.claudeFile(src, f);
  }
  for (const st of col.claude.values()) { const s = sess(st); if (!st.sub && !s.main) s.main = st; else if (st.sub && !s.subs.includes(st)) s.subs.push(st); }

  // A resumed session's cost-state goes on counting from its parent's (the same startTime): what a
  // session spent itself is its total less the one before it in that chain.
  {
    const chains = new Map();
    for (const s of sessions.values()) {
      if (!s.cs) continue;
      s.own = s.cs.modelUsage;
      const t = s.cs.startTime;
      if (typeof t !== 'number') continue;
      const k = [s.src.id, s.projdir, t].join(SEP);
      if (!chains.has(k)) chains.set(k, []);
      chains.get(k).push(s);
    }
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    for (const chain of chains.values()) {
      if (chain.length < 2) continue;
      chain.sort((a, b) => a.cs.totalCostUSD - b.cs.totalCostUSD || (a.key < b.key ? -1 : 1));
      for (let i = chain.length - 1; i > 0; i--) {
        const cur = chain[i].cs.modelUsage;
        const prev = chain[i - 1].cs.modelUsage;
        const own = {};
        for (const [model, mu] of Object.entries(cur)) {
          const pu = prev[model] || {};
          const d = {};
          for (const f of ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'costUSD']) d[f] = Math.max(0, num(mu[f]) - num(pu[f]));
          if (d.costUSD > 0 || d.outputTokens > 0) own[model] = d;
        }
        chain[i].own = own;
      }
    }
  }

  const raws = [];
  for (const s of sessions.values()) {
    const head = (st) => (col.heads.has(st.file) ? col.heads.get(st.file) : firstCwd(st.file));
    let cwd = s.main ? head(s.main) : null;
    if (!cwd) for (const st of s.subs) { cwd = head(st); if (cwd) break; }
    if (!cwd) cwd = (s.main && s.main.cwd) || (s.subs.find((x) => x.cwd) || {}).cwd || decodeProjdir(s.projdir);
    s.raw = cwd;
    s.title = (s.main && s.main.title) || (s.subs.find((x) => x.title) || {}).title || null;
    if (s.src.where === 'host') raws.push({ path: cwd, where: s.src.where });
  }

  // --- Codex: one copy of each event, the earliest (a forked thread replays its parent's)
  const xfiles = [...col.codex.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const best = new Map();
  for (const st of xfiles) for (const ev of st.events) {
    const b = best.get(ev.fp);
    if (!b || ev.ts < b.ev.ts) best.set(ev.fp, { ev, st });
  }
  for (const st of xfiles) {
    const cwd = st.meta && typeof st.meta.cwd === 'string' && st.meta.cwd ? st.meta.cwd : null;
    st.raw = cwd || '/';
    if (cwd && st.src.where === 'host') raws.push({ path: cwd, where: st.src.where });
  }

  // --- Copilot: one copy of each call (by its usage id), in the folder its session was in then.
  const pfiles = [...col.copilot.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  for (const st of pfiles) col.finishCopilotReplies(st);
  for (const st of pfiles) for (const r of st.recs) {
    r.cwd = r.cwd || st.first || '/';
    if (st.src.where === 'host') raws.push({ path: r.cwd, where: st.src.where });
  }

  // --- Which models were priced, and which ran only where nothing knew a price (otherModels).
  const seen = { claude: { flagged: new Set(), priced: new Set() }, codex: { flagged: new Set(), priced: new Set() } };
  for (const st of col.claude.values()) for (const c of st.costs) for (const model of Object.keys(c.modelUsage)) {
    if (model !== '<synthetic>') seen.claude[c.hasUnknownModelCost === true ? 'flagged' : 'priced'].add(model);
  }
  for (const st of xfiles) {
    const kind = isOpenAI(st.meta && st.meta.model_provider) ? 'priced' : 'flagged';
    for (const ev of st.events) { const model = ev.model || (st.meta && st.meta.model); if (model) seen.codex[kind].add(model); }
  }

  const mapProject = projectMapper(raws, wt);
  // Plugin evals are run from their project: look where host sessions started, and in the
  // repository of a worktree.
  let ev = null;
  if (evals) {
    const starts = [...new Set(raws.map((r) => r.path))];
    try { ev = evals([...new Set([...starts, ...starts.map(mapProject)])]); } catch (e) {
      process.stderr.write(`collect: plugin evals left out: ${e.message}\n`);
    }
  }

  // --- Claude cost
  const rate = new Map(); // model -> [usd, weight]
  for (const s of sessions.values()) {
    s.project = s.src.project || mapProject(s.raw);
    s.groups = new Map();
    for (const m of s.msgs) {
      let g = s.groups.get(m.model);
      if (!g) { g = { w: 0, n: 0 }; s.groups.set(m.model, g); }
      g.w += weight(m);
      g.n++;
    }
    if (!s.own) continue;
    for (const [model, mu] of Object.entries(s.own)) {
      const g = s.groups.get(model);
      if (!g || !(g.w > 0) || typeof mu.costUSD !== 'number') continue;
      const r = rate.get(model) || [0, 0];
      r[0] += mu.costUSD;
      r[1] += g.w;
      rate.set(model, r);
    }
  }

  const rows = new Map();
  const sessRows = new Map();
  const punchFrom = dayShift(today, -PUNCH_DAYS);
  const punch = new Map(); // dow*24+h -> {n, cost}
  const recent = new Map(); // agent, where, box, project, model -> what the last 60 and 15 minutes cost
  let firstDay = null;
  // The folders the mapper moved (a worktree), and the day rows and session rows read there, by the
  // keys they would have under the folder itself: remapHistory.
  const readAt = new Map(); // base -> the folder it was read at
  const unmapped = { rows: new Set(), sessions: new Set() };
  // Keep the branch-independent worktree folder even when this scan can name its
  // repository. A later scan can find no repository, or two with the same name.
  const fallback = projectMapper([], wt);
  const origins = new Map(), modified = new Map(), contributions = new Map();
  const settled = dayShift(today, -SETTLED_DAYS);
  const inputs = k => {
    if (!contributions.has(k)) contributions.set(k, new Map());
    return contributions.get(k);
  };
  const from = (base, raw, fileTime) => {
    if (fileTime != null) modified.set(base, fileTime);
    if (base.where === 'host' && raw !== base.project) readAt.set(base, raw);
    if (base.where !== 'container' && raw !== base.project) {
      const origin = fallback(raw);
      if (origin !== claudeWorktree(raw)) origins.set(base, origin);
    }
    return base;
  };
  const add = (base, m, cost, sessionId, sessionBase = base, agySession) => {
    const { d, h, dow } = localParts(m.ts);
    if (m.ts > now - RECENT_MS && m.ts <= now + RECENT_SHORT_MS) {
      const k = JSON.stringify([base.agent, base.where, base.box, base.project, m.model, !!base.byok]);
      let x = recent.get(k);
      if (!x) { x = { agent: base.agent, where: base.where, box: base.box, project: base.project, model: m.model, cost15: 0, cost60: 0, n15: 0, n60: 0, tok60: 0, last: 0, ...(base.agent === 'codex' ? { est: true } : {}), ...(m.pr != null ? { pr15: 0, pr60: 0 } : {}), ...(base.byok ? { byok: true } : {}) }; recent.set(k, x); }
      const n = m.count ?? 1;
      // Codex's rows are priced when the document is printed; its recent cost is priced here.
      const rc = cost ?? (base.agent === 'codex' ? codexCost(m.model, m) : null);
      x.n60 += n; x.tok60 += tokSum(m); if (rc !== null) x.cost60 += rc;
      if (m.pr != null) x.pr60 += m.pr;
      if (m.aiu != null) x.aiu60 = round6((x.aiu60 ?? 0) + m.aiu);
      if (m.ts > now - RECENT_SHORT_MS) { x.n15 += n; if (rc !== null) x.cost15 += rc; if (m.pr != null) x.pr15 += m.pr; }
      if (n > 0 && m.ts > x.last) x.last = m.ts;
    }
    if (firstDay === null || d < firstDay) firstDay = d; // the days before it have no record at all
    if (d >= punchFrom && d <= today) {
      const k = dow * 24 + h;
      let p = punch.get(k);
      if (!p) { p = { dow, h, cost: 0, n: 0 }; punch.set(k, p); }
      p.n += m.count ?? 1;
      if (cost !== null) p.cost += cost;
    }
    // Daily totals replace rows and sessions only. Each surviving step
    // still contributes activity at its original time.
    if (agySession?.days && (d < hourlyFrom || agySession.savedDays?.has(agyDayKey({ d, model: m.model })))) return;
    addRow(base, m, cost, sessionId, sessionBase, d, d >= hourlyFrom ? h : null);
  };
  const accumulate = (row, m, cost) => {
    row.n += m.count ?? 1;
    row.in += m.in; row.out += m.out; row.cr += m.cr; row.cw += m.cw;
    if (cost !== null) row.cost = (row.cost ?? 0) + cost;
    charge(row, m);
  };
  const addRow = (base, m, cost, sessionId, sessionBase, d, h) => {
    const r = { d, h, ...base, model: m.model, sub: !!m.sub };
    if (readAt.has(base)) {
      const there = { ...r, project: readAt.get(base) };
      unmapped.rows.add(rowKey(there, false));
    }
    const origin = origins.get(base);
    const k = sourceKey(hourKey, r, origin);
    // Migration needs the portion already readable at an older write. Group
    // by input time, never by the latest file in a whole day. OpenCode has
    // one database, so use the reply or compaction time for each record.
    // So does any source that gives no file times: undated rows would
    // never be matched with an older total, and stay counted twice.
    const file = m.fileTime ?? modified.get(base);
    const time = base.agent === 'opencode' ? m.ts : file?.first ?? m.ts;
    const dated = d <= settled && time > 0;
    if (dated) {
      const day = h === null ? k : sourceKey(dayKey, r, origin);
      const byInput = inputs(day), input = file ?? time;
      if (!byInput.has(input)) byInput.set(input, { time, n: 0, in: 0, out: 0, cr: 0, cw: 0, cost: null });
      const usage = byInput.get(input);
      accumulate(usage, m, cost);
      if ((origin || m.beforeShutdown) && file?.last > time && (m.count ?? 1) === 1) (usage.replies ??= []).push(m);
    }
    let row = rows.get(k);
    if (!row) { row = { ...r, ...(origin && { origin }), n: 0, in: 0, out: 0, cr: 0, cw: 0, cost: null }; rows.set(k, row); }
    accumulate(row, m, cost);
    if (sessionId !== null) {
      const srBase = sessionBase === base ? r : { d, ...sessionBase };
      if (readAt.has(sessionBase)) unmapped.sessions.add(sessKey({ ...srBase, project: readAt.get(sessionBase) }));
      const origin = origins.get(sessionBase);
      const sk = sourceKey(sessKey, srBase, origin);
      if (dated) {
        const bySession = inputs(sk);
        bySession.set(sessionId, Math.min(time, bySession.get(sessionId) ?? Infinity));
      }
      let sr = sessRows.get(sk);
      if (!sr) { sr = { d, agent: sessionBase.agent, where: sessionBase.where, box: sessionBase.box, project: sessionBase.project, ...(origin && { origin }), ids: new Set() }; sessRows.set(sk, sr); }
      sr.ids.add(sessionId);
    }
  };

  const tops = [];
  const sortedSessions = [...sessions.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const s of sortedSessions) {
    const fileTime = [s.main, ...s.subs].map(f => s.src.fileTimes?.get(f?.file))
      .reduce((latest, file) => file && (!latest || file.first > latest.first) ? file : latest, null);
    const base = from({ agent: 'claude', where: s.src.where, box: s.src.box, project: s.project }, s.raw, fileTime);
    const cs = s.own || null;
    const t = { cost: 0, tok: 0, subTok: 0, models: new Map(), use: new Map() };
    const spent = (m, cost) => {
      const model = m.model;
      const tok = tokSum(m);
      t.tok += tok;
      if (m.sub) t.subTok += tok;
      used(t.use, m, cost);
      if (cost === null) return;
      t.cost += cost;
      t.models.set(model, (t.models.get(model) || 0) + cost);
    };
    for (const m of s.msgs) {
      const g = s.groups.get(m.model);
      const mu = cs && cs[m.model];
      let cost = null;
      if (mu && typeof mu.costUSD === 'number' && g) cost = g.w > 0 ? (mu.costUSD * weight(m)) / g.w : mu.costUSD / g.n;
      else { const r = rate.get(m.model); if (r && r[1] > 0) cost = (weight(m) * r[0]) / r[1]; }
      add(base, m, cost, s.key);
      spent(m, cost);
    }
    // Cost Claude Code counted for a model with no message in the transcripts (title and summary
    // calls): a row with n 0, so the total matches its own figure.
    if (cs) {
      const lastTs = s.msgs.length ? s.msgs.reduce((a, m) => (m.ts > a ? m.ts : a), -Infinity) : Number(s.cs.startTime);
      if (Number.isFinite(lastTs)) for (const [model, mu] of Object.entries(cs)) {
        if (s.groups.has(model) || typeof mu.costUSD !== 'number' || model === '<synthetic>') continue;
        const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
        const m = {
          ts: lastTs, model, sub: false, count: 0,
          in: num(mu.inputTokens), out: num(mu.outputTokens), cr: num(mu.cacheReadInputTokens), cw: num(mu.cacheCreationInputTokens),
        };
        add(base, m, mu.costUSD, null);
        spent(m, mu.costUSD);
      }
    }
    if (s.msgs.length) {
      let first = Infinity;
      let last = -Infinity;
      for (const m of s.msgs) { if (m.ts < first) first = m.ts; if (m.ts > last) last = m.ts; }
      let model = null;
      let most = -1;
      for (const [k, v] of [...t.models].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (v > most) { most = v; model = k; }
      if (model === null) model = s.msgs[0].model;
      tops.push({
        agent: 'claude', sessionId: s.session, project: s.project, where: s.src.where, box: s.src.box, title: s.title,
        first, last, n: s.msgs.length, tok: t.tok, cost: round6(t.cost), model, sub: t.tok > 0 ? Math.round((t.subTok / t.tok) * 1e4) / 1e4 : 0,
        models: useOut(t.use),
      });
    }
  }

  // A Codex session is its thread and the sub-agent threads forked from it (one session_id).
  const xtops = new Map();
  for (const st of xfiles) {
    const meta = st.meta || {};
    const src = meta.source;
    const sub = !!(src && typeof src === 'object' && src.subagent) || meta.thread_source === 'subagent';
    const base = from({ agent: 'codex', where: st.src.where, box: st.src.box, project: st.src.project || mapProject(st.raw) }, st.raw, st.src.fileTimes?.get(st.file));
    const sid = `${st.src.id}:${meta.session_id || meta.id || path.basename(st.file, '.jsonl')}`;
    for (const ev of st.events) {
      const b = best.get(ev.fp);
      if (!b || b.ev !== ev) continue;
      const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
      const u = ev.u;
      const input = num(u.input_tokens);
      const cached = Math.min(input, num(u.cached_input_tokens));
      const m = {
        ts: ev.ts, model: ev.model || meta.model || 'unknown', sub,
        in: input - cached, out: num(u.output_tokens), cr: cached, cw: num(u.cache_write_input_tokens),
      };
      add(base, m, null, sid);
      let x = xtops.get(sid);
      if (!x) {
        x = { agent: 'codex', sessionId: meta.session_id || meta.id || path.basename(st.file, '.jsonl'), project: base.project, where: base.where, box: base.box, title: null,
          first: Infinity, last: -Infinity, n: 0, tok: 0, subTok: 0, cost: null, models: new Map(), use: new Map() };
        xtops.set(sid, x);
      }
      if (!sub) { x.project = base.project; x.where = base.where; x.box = base.box; }
      const tok = tokSum(m);
      const c = codexCost(m.model, m);
      x.n++; x.tok += tok; if (sub) x.subTok += tok;
      if (c !== null) x.cost = (x.cost ?? 0) + c;
      x.models.set(m.model, (x.models.get(m.model) || 0) + tok);
      used(x.use, m, c);
      if (m.ts < x.first) x.first = m.ts;
      if (m.ts > x.last) x.last = m.ts;
    }
  }
  for (const x of [...xtops.keys()].sort().map((k) => xtops.get(k))) {
    let model = null;
    let most = -1;
    for (const [k, v] of [...x.models].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (v > most) { most = v; model = k; }
    const { models, subTok, use, ...rest } = x;
    tops.push({ ...rest, model, cost: x.cost === null ? null : round6(x.cost), est: true, sub: x.tok > 0 ? Math.round((subTok / x.tok) * 1e4) / 1e4 : 0, models: useOut(use) });
  }

  // A Copilot session is its folder under session-state. A call on the person's own key (BYOK)
  // is a row of its own, marked byok.
  const pseen = new Set();
  for (const st of pfiles) {
    const session = path.basename(path.dirname(st.file));
    const bases = new Map();
    let x = null;
    for (const r of st.recs) {
      if (pseen.has(r.id)) continue;
      pseen.add(r.id);
      const bk = r.cwd + SEP + r.byok;
      if (!bases.has(bk)) bases.set(bk, from({ agent: 'copilot', where: st.src.where, box: st.src.box, project: st.src.project || mapProject(r.cwd), ...(r.byok ? { byok: true } : {}) }, r.cwd, st.src.fileTimes?.get(st.file)));
      const base = bases.get(bk);
      add(base, r, null, `${st.src.id}:${session}`);
      if (!x) x = { agent: 'copilot', sessionId: session, project: base.project, where: base.where, box: base.box, title: null, first: Infinity, last: -Infinity, n: 0, tok: 0, cost: null, pr: 0, byokTok: 0, models: new Map(), use: new Map() };
      const tok = tokSum(r);
      x.n++; x.tok += tok; charge(x, r);
      if (r.byok) x.byokTok += tok;
      x.models.set(r.model, (x.models.get(r.model) || 0) + tok);
      used(x.use, r, null);
      if (r.ts < x.first) x.first = r.ts;
      if (r.ts > x.last) { x.last = r.ts; x.project = base.project; }
    }
    if (!x) continue;
    let model = null, most = -1;
    for (const [k, v] of [...x.models].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (v > most) { most = v; model = k; }
    // byokTok: its tokens on the person's own key, an other model's (prepare() weighs them).
    const { models, use, byokTok, ...rest } = x;
    tops.push({ ...rest, model, sub: 0, models: useOut(use), ...(byokTok ? { byokTok } : {}) });
  }

  const addSteps = (s, base) => {
    // Keep an already settled day even if its transcript disappears while
    // other conversations are still reported by the hour.
    for (const [key, row] of s.days ?? []) {
      if (row.d < hourlyFrom || s.savedDays?.has(key)) addRow(base, { ...row, count: row.n, sub: s.sub }, null, s.id, base, row.d, null);
    }
    const steps = s.steps;
    if (!steps?.size) return;
    const use = new Map();
    let first = Infinity, last = -Infinity, tok = 0, count = 0;
    for (const m of steps.values()) {
      m.sub = s.sub;
      count += m.count ?? 1;
      add(base, m, null, s.id, base, s);
      used(use, m, null);
      first = Math.min(first, m.ts);
      last = Math.max(last, m.ts);
      tok += tokSum(m);
    }
    tops.push({ ...base, title: s.title, sessionId: s.id, first, last, n: count, tok, cost: null,
      model: dominantModel(use), sub: s.sub ? 1 : 0, models: useOut(use) });
  };

  // Each agent can use known repositories to resolve worktrees without
  // changing the mapping of other agents' settled rows.
  for (const [agent, records] of [['agy', agy], ['mistral', mistral]]) {
    const dirs = records.filter(s => s.project).map(s => ({ path: s.project, where: 'host' }));
    const map = dirs.length ? projectMapper([...raws, ...dirs], wt) : mapProject;
    for (const s of records) {
      const dir = s.project || '/';
      addSteps(s, from({ agent, where: 'host', box: null, project: map(dir) }, dir));
    }
  }

  // A reply counts in its own folder. Its daily session counts in the root's folder at that
  // time, even if only a child replied. Biggest sessions shows the root's current folder.
  const openCodeDirs = new Set();
  for (const s of openCode.values()) {
    if (s.dir) openCodeDirs.add(s.dir);
    for (const move of s.locations ?? []) {
      openCodeDirs.add(move.dir);
      if (move.previous) openCodeDirs.add(move.previous);
    }
    for (const m of s.messages) openCodeDirs.add(m.dir);
  }
  // OpenCode folders can identify its own worktrees without changing any quota's project split.
  const mapOpenCode = openCodeDirs.size ? projectMapper([...raws, ...Array.from(openCodeDirs, path => ({ path, where: 'host' }))], wt) : mapProject;
  const ocBases = new Map(), ocTops = new Map();
  const ocBase = dir => {
    if (!ocBases.has(dir)) ocBases.set(dir, from({ agent: 'opencode', where: 'host', box: null, project: mapOpenCode(dir) }, dir));
    return ocBases.get(dir);
  };
  for (const s of openCode.values()) {
    if (!s.messages.length) continue;
    const root = openCodeRoot(s, openCode);
    let top = ocTops.get(root.id);
    if (!top) {
      top = { ...ocBase(root.dir || '/'), title: root.title, sessionId: root.id, n: 0, first: Infinity, last: -Infinity, tok: 0, subTok: 0, cost: null, use: new Map() };
      ocTops.set(root.id, top);
    }
    const fallback = dominantModel(s.models);
    for (const m of s.messages) {
      m.model ??= fallback;
      m.sub = Boolean(s.parent);
      const rootDir = openCodeDirAt(root, m.ts, s === root ? m.seq : null);
      add(ocBase(m.dir), m, m.cost, m.count ? root.id : null, ocBase(rootDir || '/'));
      const tok = tokSum(m);
      top.n += m.count;
      top.tok += tok;
      if (m.sub) top.subTok += tok;
      if (m.cost !== null) top.cost = (top.cost ?? 0) + m.cost;
      top.first = Math.min(top.first, m.ts);
      top.last = Math.max(top.last, m.ts);
      used(top.use, m, m.cost);
    }
  }
  for (const { use, subTok, ...top } of ocTops.values()) {
    tops.push({ ...top, cost: top.cost === null ? null : round6(top.cost), model: dominantModel(use),
      sub: top.tok ? Math.round(subTok / top.tok * 1e4) / 1e4 : 0, models: useOut(use) });
  }

  // --- Plugin evals: a run is a session of its project, at its end, marked where 'eval'. With its
  // trace's tokens, a row a model and its turns on the costliest; without, its cost alone, on the
  // suite's model. The judge's cost is a row of its own. Not among the biggest sessions.
  for (const e of ev ? ev.found : []) {
    const base = from({ agent: 'claude', where: 'eval', box: null, project: mapProject(e.dir) }, e.dir, { first: e.mtime });
    for (const x of e.runs) {
      const sid = 'eval:' + JSON.stringify(x.id);
      const none = { ts: x.ts, sub: false, in: 0, out: 0, cr: 0, cw: 0 };
      const use = x.use && typeof x.use === 'object' ? Object.entries(x.use).filter(([, u]) => Array.isArray(u)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) : [];
      let model = e.model || 'unknown';
      if (use.length) {
        model = use.reduce((a, b) => (b[1][4] > a[1][4] ? b : a))[0]; // ties: the first by name
        for (const [m, u] of use) {
          add(base, { ts: x.ts, model: m, sub: false, count: m === model ? x.n : 0, in: u[0], out: u[1], cr: u[2], cw: u[3] }, u[4], m === model ? sid : null);
        }
      } else add(base, { ...none, model, count: x.n }, x.cost - x.judge, sid);
      if (x.judge > 0) add(base, { ...none, model: e.judge || model, count: 0 }, x.judge, null);
    }
  }

  // --- Codex limits: the events carrying them, replays of other files' events left out, and
  // copies of another thread's history (CODEX_BURST_MS) and a model's own limits too (codexResult).
  const codexReadings = [];
  {
    // fingerprint -> [minTs, file, host, acct]: `host` when a host transcript holds it at that time
    // too (a dev container can share the host's sessions); `acct` the container's account then, none
    // when containers of different accounts hold it.
    const firstFile = new Map();
    const boxAcct = ({ login }, ts) => (login?.acct && ts >= (login.since ?? -Infinity) && ts <= login.until ? login.acct : undefined);
    for (const st of xfiles) for (const l of st.limits) {
      const f = firstFile.get(l.fp), host = st.src.where === 'host', acct = boxAcct(st.src, l.ts);
      if (!f || l.ts < f[0]) firstFile.set(l.fp, [l.ts, st.file, host, acct]);
      else if (l.ts === f[0]) {
        if (host) f[2] = true;
        else if (f[3] !== acct) f[3] = undefined;
      }
    }
    for (const st of xfiles) st.limits.forEach((l, i, a) => {
      const near = (j) => j >= 0 && j < a.length && Math.abs(a[j].ts - l.ts) <= CODEX_BURST_MS;
      l.copy = near(i - 1) || near(i + 1);
    });
    for (const st of xfiles) for (const l of st.limits) {
      const [, file, host, acct] = firstFile.get(l.fp);
      if (file !== st.file || l.copy || codexOwnLimit(l.rl)) continue;
      codexReadings.push({ ts: l.ts, rl: l.rl, host, ...(!host && acct && { acct }) });
    }
  }
  const { codexLimits, codexNewest, codexWindows } = codexResult(codexReadings, now);

  // Keep the premium_interactions trail per cache entry and reset. Session
  // snapshots have their own unkeyed trail. The newest point sets the plan.
  let copilotLimits = null;
  const copilotWindows = [];
  const noQuotaPoints = [];
  {
    const once = new Set();
    let newest = null;
    for (const q of [...cpCache, ...pfiles.flatMap((st) => st.quota)]) {
      if (q.entitlement === 0) noQuotaPoints.push(q);
      const k = [q.cacheKey, q.ts, q.pct, q.resets].join(SEP);
      if (once.has(k)) continue;
      once.add(k);
      if (!newest || q.ts > newest.ts) newest = q;
      if (q.pct === null) continue;
      let win = copilotWindows.find(w => w.resets === q.resets && w.cacheKey === q.cacheKey);
      if (!win) { win = { resets: q.resets, cacheKey: q.cacheKey, points: [] }; copilotWindows.push(win); }
      win.points.push([q.ts, q.pct]);
    }
    copilotWindows.sort((a, b) => a.resets - b.resets);
    for (const win of copilotWindows) Object.assign(win, codexTrail(win.points, now));
    if (newest) {
      const c = latest(cpCache);
      copilotLimits = { at: newest.ts, cacheKey: newest.cacheKey, entitlement: newest.entitlement, unlimited: newest.unlimited, ...(c?.tb != null && { tb: c.tb }), ...(c?.free && { free: c.free }), month: null, months: [] };
      const win = newest.pct === null ? null : copilotWindows.find(w => w.resets === newest.resets && w.cacheKey === newest.cacheKey);
      if (win) {
        copilotLimits.month = { pct: win.pct, resets: win.resets, start: monthBefore(win.resets), trail: win.trail, restarts: win.restarts, samples: win.samples };
        win.current = true;
      }
    }
  }

  const splitRows = [...rows.values()].map((r) => ({ ...r, cost: r.cost === null ? null : round6(r.cost) }));
  const outRows = origins.size ? projectTotals(splitRows, hourKey, sumUsage) : splitRows;
  const grouped = origins.size ? projectTotals(sessRows.values(), sessKey, (o, r) => {
    o.ids = new Set([...o.ids, ...r.ids]);
  }) : [...sessRows.values()];
  const outSess = grouped.map(({ ids, ...r }) => ({ ...r, n: ids.size }));
  const topFrom = now - TOP_DAYS * 86400000;
  const top = tops.filter((x) => x.last >= topFrom).sort((a, b) => b.tok - a.tok || (a.sessionId < b.sessionId ? -1 : 1)).slice(0, TOP_MOST);
  const punchOut = [...punch.values()].filter((p) => p.n > 0).sort((a, b) => a.dow - b.dow || a.h - b.h).map((p) => ({ ...p, cost: round6(p.cost) }));
  let punchDays = 0;
  if (firstDay !== null) for (let d = firstDay < punchFrom ? punchFrom : firstDay; d <= today; d = dayShift(d, 1)) punchDays++;
  // Only projects with a reply in the last hour, the costliest first; with each of their models,
  // also one with a cost and no reply (Claude Code's title calls).
  const live = new Set([...recent.values()].filter((x) => x.n60 > 0).map((x) => JSON.stringify([x.agent, x.where, x.box, x.project])));
  const recentOut = [...recent.values()].filter((x) => live.has(JSON.stringify([x.agent, x.where, x.box, x.project])))
    .map((x) => ({ ...x, cost15: round6(x.cost15), cost60: round6(x.cost60) }))
    .sort((a, b) => b.tok60 - a.tok60 || b.n60 - a.n60 || (a.project < b.project ? -1 : a.project > b.project ? 1 : a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
  return { rows: outRows, sessions: outSess, splitRows, sessRows, contributions, codexReadings, codexLimits, codexNewest, codexWindows, copilotLimits, copilotWindows, noQuotaPoints, today, hourlyFrom, top, punch: punchOut, punchDays, recent: recentOut, mapProject, unmapped, evals: ev ? ev.took : null, seen };
}

// Remember exactly which sources shared a session, even while their projects
// are separate. The host source index in front of the id varies with the
// enabled agents. Exclude it from the per-day digest kept in local history.
const sessionIdentity = (r, id) => JSON.stringify([r.d, r.agent,
  ['claude', 'codex', 'copilot'].includes(r.agent) ? id.slice(id.indexOf(':') + 1) : id]);

function sessionSources(rows, saved) {
  const out = new Map(), trees = new Map();
  for (const r of rows.values()) if (r.origin && r.where === 'host') {
    for (const id of r.ids) trees.set(sessionIdentity(r, id), []);
  }
  for (const [k, { ids, ...r }] of rows) {
    r.n = ids.size;
    out.set(k, r);
    // Keep an earlier link if this side of a partial transcript survives.
    const shared = saved.get(k)?.shared;
    const prior = Array.isArray(shared) ? new Set(shared) : null;
    if (r.where !== 'host' || (!trees.size && !prior)) continue;
    for (const id of ids) {
      const session = sessionIdentity(r, id);
      trees.get(session)?.push(r);
      if (prior) {
        const tag = sessionTag(session);
        if (prior.has(tag)) (r.shared ??= new Set()).add(tag);
      }
    }
  }
  for (const [id, sources] of trees) if (sources.length > 1) {
    const tag = sessionTag(id);
    for (const r of sources) (r.shared ??= new Set()).add(tag);
  }
  for (const r of out.values()) if (r.shared) r.shared = [...r.shared].sort();
  return out;
}

const sessionTag = id => createHash('sha256').update(id).digest('hex');

function sharedCount(parts) {
  const seen = new Set();
  let repeated = 0;
  for (const part of parts) {
    if (!Array.isArray(part.shared)) continue;
    for (const id of part.shared) {
      if (seen.has(id)) repeated++;
      else seen.add(id);
    }
  }
  return repeated;
}

function projectTotals(rows, key, add) {
  const out = new Map();
  for (const { origin, ...r } of rows) {
    const k = key(r);
    if (out.has(k)) add(out.get(k), r);
    else out.set(k, r);
  }
  return [...out.values()];
}

function openCodeRoot(s, sessions) {
  const visited = new Set();
  let root = s;
  while (!root.root && sessions.has(root.parent)) {
    if (visited.has(root)) {
      // A broken cycle still names one root, independent of SQLite's row order.
      let p = sessions.get(root.parent);
      const first = root;
      while (p !== first) {
        if (p.id < root.id) root = p;
        p = sessions.get(p.parent);
      }
      break;
    }
    visited.add(root);
    root = sessions.get(root.parent);
  }
  root = root.root ?? root;
  for (const p of visited) p.root = root;
  return root;
}

function dominantModel(use) {
  let best = 'unknown', most = -1;
  for (const [name, [tokens]] of use) if (tokens > most || (tokens === most && name < best)) {
    most = tokens;
    best = name;
  }
  return best;
}

// A session's models: what one reply (or a model's cost-only entry) adds to its model's
// [tokens, cost or null, input, output, cache write, cache read].
function used(use, m, cost) {
  const u = use.get(m.model) || [0, null, 0, 0, 0, 0];
  u[0] += tokSum(m);
  if (cost !== null) u[1] = (u[1] ?? 0) + cost;
  u[2] += m.in || 0; u[3] += m.out || 0; u[4] += m.cw || 0; u[5] += m.cr || 0;
  use.set(m.model, u);
}

// A session's models, by name: { model: [tokens, cost or null, input, output, cache write, cache
// read] }. The dialog prices an other model's part from the kinds.
function useOut(use) {
  const out = {};
  for (const [m, [tok, cost, ...kinds]] of [...use].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) out[m] = [tok, cost === null ? null : round6(cost), ...kinds];
  return out;
}

// models.json: every model each agent ran, flagged (its agent had no price) or priced, on this machine,
// kept so a model's kind outlives its transcripts. → the sets, the kept ones added.
function keepModels(stateDir, seen) {
  fs.mkdirSync(stateDir, { recursive: true });
  return withLock(stateDir, () => {
    const file = path.join(stateDir, 'models.json');
    const kept = readState(file, () => ({ v: STATE_V }));
    let changed = !exists(file);
    const out = {};
    for (const agent of ['claude', 'codex']) {
      out[agent] = {};
      for (const kind of ['flagged', 'priced']) {
        const old = Array.isArray(kept[agent]?.[kind]) ? kept[agent][kind].filter((m) => typeof m === 'string') : [];
        const set = new Set(old);
        for (const m of seen[agent][kind]) set.add(m);
        if (set.size !== old.length) changed = true;
        out[agent][kind] = set;
      }
    }
    if (changed) {
      const value = { v: STATE_V };
      for (const agent of ['claude', 'codex']) value[agent] = { flagged: [...out[agent].flagged].sort(), priced: [...out[agent].priced].sort() };
      writeAtomic(file, value);
    }
    return out;
  });
}

// ---------------------------------------------------------------- limits and history

// Claude Code's limits as the statusline's cache holds them: the account it replied with last,
// and in `others` those of the other accounts the bundled helper keeps (`accounts`, by the plan's
// digest with its `acct`, or by the account's), each at its own time. The history step
// (claudeWeek()) takes both.
function claudeLimits(home) {
  const p = path.join(home, '.claude', 'statusline', '.usage-cache.json');
  let st;
  try { st = fs.statSync(p); } catch { return null; }
  const c = readJson(p);
  if (!c || typeof c !== 'object') return null;
  const at = Math.round(st.mtimeMs);
  const top = claudeReading(c, at);
  const others = accountEntries(c.accounts).filter(([a, o]) => a !== nameOf(top) && Number.isFinite(o.at) && o.at <= at)
    .map(([a, o]) => claudeReading({ ...o, ...(ACCT.test(o.acct) ? { plan: a } : { acct: a }) }, o.at));
  return { ...top, others };
}

function claudeReading(c, at) {
  const ms = (x) => { if (x === null || x === undefined) return null; const t = typeof x === 'number' ? x : Date.parse(x); return Number.isFinite(t) ? t : null; };
  const fiveHour = typeof c.fiveHour === 'number' ? { pct: c.fiveHour, resets: ms(c.fiveHourResets) } : null;
  let week = null, obs = null;
  if (typeof c.sevenDay === 'number') {
    const resets = ms(c.sevenDayResets);
    const w = c.week && typeof c.week === 'object' ? c.week : null;
    const same = w && ms(w.resets) === resets;
    // The statusline's own peak and samples of the window. `judged`: it keeps each session's last
    // reading (`week.seen`), so its peak is what it believes, a reset it saw included.
    obs = {
      at, pct: c.sevenDay, peak: same && typeof w.peak === 'number' ? w.peak : null, samples: same ? pairs(w.samples) : [],
      judged: Boolean(same && w.seen && typeof w.seen === 'object' && typeof w.peak === 'number'),
    };
    if (obs.judged) obs.seen = seenMap(w.seen);
    // Without a state folder there is nothing to check a lower reading against: the highest.
    const r = claudeStep(null, obs);
    week = { pct: r.pct, resets, samples: r.samples, trail: [], restarts: [] };
  }
  // `obs` is the history step's (claudeWeek) and is taken out before printing. `acct` and `plan`:
  // the account Claude Code is signed in to, as the bundled statusline helper found it. `plan` is
  // null for a login that names no organization, and left out when the helper didn't look.
  const is = (d) => typeof d === 'string' && ACCT.test(d);
  return { at, fiveHour, week, weeks: [], obs, ...(is(c.acct) && { acct: c.acct, ...((is(c.plan) || c.plan === null) && { plan: c.plan }) }) };
}

// The other accounts' readings (claudeLimits()'s `others`) as subscription sources, like a local
// quota file's: both views then group, link, hide and chart them as any source. Taken out of
// `limits` with the history step's `obs`, for printing.
function claudeSources(limits, now) {
  const { others = [] } = limits ?? {};
  if (limits) {
    delete limits.obs;
    delete limits.others;
  }
  const live = (w) => w && Number.isFinite(w.resets) && w.resets > now;
  return others.filter((o) => live(o.week) || live(o.fiveHour)).map(({ acct, plan, at, week, fiveHour, weeks }) => ({
    v: 1, source: 'code', provider: 'claude', at, account: (plan ?? acct).slice(0, 12), acct, ...(plan && { plan }),
    ...(live(week) && { week }), ...(live(fiveHour) && { fiveHour }), weeks,
  }));
}

// The statusline's `week.seen`: { session id: [its last reading, when it moved there] }.
function seenMap(v) {
  const out = {};
  if (v && typeof v === 'object') for (const [id, e] of Object.entries(v)) if (Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1])) out[id] = [e[0], e[1]];
  return out;
}

const pairs = (a) => (Array.isArray(a) ? a.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1])).map((x) => [x[0], x[1]]) : []);

// What to believe of the statusline's file, in one weekly window. Every Claude Code session writes
// the file with the reading of its own last reply, so an idle session puts an older, lower one
// back (57% after 59% was seen). A reset of the limit lowers the reading too, inside the same
// window: the reset time stays.
//
// A statusline that keeps each session's last reading (`week.seen`, obs.judged) tells the two
// apart itself: its `peak` only rises, but at a reset, which it sees as a session's own reading
// moving well under the peak (an idle session's reading doesn't move). Then the peak is the
// reading, and a peak CHECK_POINTS or more under the believed reading is a restart at
// once, at the first of the statusline's samples after it (they start again at its reset).
// `sevenDay`, whoever wrote last, is left out: idle sessions all write theirs when a resize
// redraws every statusline.
//
// Without `seen` the file can't tell them apart, so a reading that would undo what is believed is
// held (`pend`) until a second write of the file, CONFIRM_MS later at least, says it too,
// with no reading in between that denies it:
//   - a drop of CHECK_POINTS or more under the believed reading: a reset, once confirmed,
//     kept as a restart [the time of the first lower reading, the reading before it];
//   - after a restart, a rise of as many that goes no higher than the week had been before it: a
//     session with no reply since the reset puts its old reading back (the statusline's peak too,
//     when that session is one it hasn't seen yet); believed once confirmed. Judged, there is no
//     waiting: against the `seen` of the last look (prev.seen), only sessions that were in it
//     and whose reading moved since are believed (a session puts a peak back by being new to
//     the statusline), so the reading rises to the highest of theirs, or stays; without one,
//     it stays, and this look's `seen` is kept for the next.
// Anything else is the old rule: inside a window the reading only rises, and the statusline's own
// peak and samples count; after a restart, without `seen`, its peak only above what the week had
// before it (a stale reading is never higher), and its samples taken after the restart or above.
//
// prev: { trail: [[ms, pct]], restarts: [[ms, pct]], pend: { dir, at, pct, last } | null, seen },
// or null for no state (the highest of the window). obs: { at, pct, peak, samples, judged, seen },
// from the file. → { trail, restarts, pend, pct, samples, seen }, new: prev is left as it was.
function claudeStep(prev, obs) {
  const trail = prev ? prev.trail.map((x) => [x[0], x[1]]) : [];
  const restarts = prev ? prev.restarts.map((x) => [x[0], x[1]]) : [];
  let pend = prev ? prev.pend : null;
  // The last restart, and the highest the week had before it.
  const cutOf = () => restarts[restarts.length - 1] ?? null;
  const ceilOf = (c) => (c ? trail.reduce((m, x) => (x[0] < c[0] && x[1] > m ? x[1] : m), c[1]) : -Infinity);
  const after = (c) => { const top = ceilOf(c); return obs.samples.filter((x) => !c || x[0] >= c[0] || x[1] > top); };
  const cut = cutOf(), ceil = ceilOf(cut);
  const judged = obs.judged === true && obs.peak !== null;
  const samples = after(cut);
  const hi = judged ? obs.peak
    : Math.max(obs.pct, obs.peak !== null && obs.peak > ceil ? obs.peak : -Infinity, ...samples.map((x) => x[1]));
  // The samples given back are those after the last restart, one made by this step too, and none
  // above the reading believed: one on hold (a peak put back) would make a burst that never was.
  const out = (pct) => ({ trail, restarts, pend, pct, samples: (cutOf() === cut ? samples : after(cutOf())).filter((x) => x[1] <= pct), seen: judged ? obs.seen ?? null : null });
  const last = trail[trail.length - 1];
  if (!last) {
    if (prev) trail.push([obs.at, hi]);
    return out(hi);
  }
  const b = last[1];
  if (judged && hi <= b - CHECK_POINTS) {
    const first = obs.samples.find((x) => x[0] > last[0] && x[0] < obs.at && x[1] <= hi);
    const at0 = first ? first[0] : Math.max(obs.at, last[0] + 1);
    restarts.push([at0, b]);
    trail.push([at0, first ? first[1] : hi]);
    if (hi > trail[trail.length - 1][1] && obs.at > at0) trail.push([obs.at, hi]);
    pend = null;
    return out(hi);
  }
  const dir = !judged && obs.pct <= b - CHECK_POINTS ? 'down'
    : cut && hi >= b + CHECK_POINTS && hi <= ceil ? 'up' : null;
  if (dir === 'up' && judged) {
    pend = null;
    // No look to compare with yet: this one's `seen` is kept, and the next look decides.
    if (!prev.seen || !obs.seen) return out(b);
    const moved = Object.entries(obs.seen).filter(([id, e]) => prev.seen[id] && prev.seen[id][0] !== e[0]).map(([, e]) => e[0]);
    const v = Math.min(hi, Math.max(b, ...moved));
    if (v > b && obs.at > last[0]) { trail.push([obs.at, v]); return out(v); }
    return out(b);
  }
  if (!dir) {
    pend = null;
    if (hi > b && obs.at > last[0]) { trail.push([obs.at, hi]); return out(hi); }
    return out(b);
  }
  const seen = dir === 'down' ? obs.pct : hi;
  if (!pend || pend.dir !== dir) { pend = { dir, at: obs.at, pct: seen, last: obs.at }; return out(b); }
  if (obs.at <= pend.last) return out(b); // the same write again
  if (obs.at - pend.at < CONFIRM_MS) { pend = { ...pend, last: obs.at }; return out(b); }
  const at0 = Math.max(pend.at, last[0] + 1);
  if (dir === 'down') restarts.push([at0, b]);
  trail.push([at0, pend.pct]);
  if (seen > pend.pct && obs.at > at0) trail.push([obs.at, seen]);
  pend = null;
  return out(trail[trail.length - 1][1]);
}

// Which readings are of the account `acct`: a dev container's by the account it was signed in to
// then, a host transcript's by its time, since the switch to it (`since`).
const codexOwn = (acct, since) => (x) => (x.acct ? x.acct === acct : x.host && x.ts >= (since ?? -Infinity));

// Codex's limits of its transcripts' readings (`readings`: { ts, rl, host, acct }). The newest is
// the reading; every reading of the weekly window, grouped by its reset (codexWindows), is that
// window's trail (codexTrail): at most one point an hour, only a rise but at a reset of the limit.
// → { codexLimits, codexNewest, codexWindows }; codexNewest: the newest of `readings`
function codexResult(readings, now) {
  let codexLimits = null, newest = null;
  const codexWindows = [], weekly = [];
  for (const l of readings) {
    if (!newest || l.ts > newest.ts) newest = l;
    const w = [l.rl.primary, l.rl.secondary].find((x) => x && typeof x === 'object' && x.window_minutes === CODEX_WEEK_MIN && typeof x.used_percent === 'number' && typeof x.resets_at === 'number');
    if (w) weekly.push([l.ts, w.used_percent, w.resets_at * 1000]);
  }
  weekly.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [ts, pct, resets] of weekly) {
    let win = codexWindows.find((x) => Math.abs(x.resets - resets) <= CODEX_JITTER_MS);
    if (!win) { win = { resets, points: [] }; codexWindows.push(win); }
    win.points.push([ts, pct]);
  }
  for (const win of codexWindows) Object.assign(win, codexTrail(win.points, now));
  if (newest) {
    const w = (p) => (p && typeof p === 'object' ? {
      pct: typeof p.used_percent === 'number' ? p.used_percent : null,
      windowMinutes: typeof p.window_minutes === 'number' ? p.window_minutes : null,
      resets: typeof p.resets_at === 'number' ? p.resets_at * 1000 : null,
    } : null);
    codexLimits = { at: newest.ts, plan: newest.rl.plan_type ?? null, primary: w(newest.rl.primary), secondary: w(newest.rl.secondary) };
    const wk = [codexLimits.primary, codexLimits.secondary].find((x) => x && x.windowMinutes === CODEX_WEEK_MIN && x.resets !== null && x.pct !== null);
    const win = wk ? codexWindows.find((x) => Math.abs(x.resets - wk.resets) <= CODEX_JITTER_MS) : null;
    if (wk && win) {
      codexLimits.week = { pct: win.pct, resets: wk.resets, trail: win.trail, restarts: win.restarts, samples: win.samples };
      win.current = true;
    }
    codexLimits.weeks = [];
  }
  return { codexLimits, codexNewest: newest, codexWindows };
}

// Joins the windows of codexResult() to the weeks kept (`weeks`, by reset, changed in place): every
// window the transcripts still hold joins the one kept under a reset close to its own; the trail,
// its restarts and the reading are worked out again from both.
// → the current window's { key, week }, and whether `weeks` changed
function joinCodexWeeks(weeks, windows, now) {
  let key = null, week = null, changed = false;
  for (const win of windows || []) {
    const k = Object.keys(weeks).find((x) => Math.abs(Number(x) - win.resets) <= CODEX_JITTER_MS) ?? String(win.resets);
    const old = pairs(weeks[k]);
    const merged = win.current ? codexTrail([...old, ...win.points], now)
      : codexTrail([...old, ...win.trail]);
    if (JSON.stringify(merged.trail) !== JSON.stringify(weeks[k])) { weeks[k] = merged.trail; changed = true; }
    if (win.current) { key = k; week = merged; }
  }
  const keys = Object.keys(weeks).sort((a, b) => Number(a) - Number(b));
  while (keys.length > TRAIL_WEEKS) { delete weeks[keys.shift()]; changed = true; }
  return { key, week, changed };
}

// Joins the host transcripts' readings from before the switch to the account signed in now to the
// weeks of the account signed in at their time (`codexPast`): the full collection before a switch
// can be older than that account's last replies. One switched back to has them in the weeks in use.
// A dev container's reading joins the kept account it names, whatever its time.
// → whether `l` changed
function codexLate(l, readings, now) {
  const past = codexPast(l);
  let changed = false;
  for (const acct of new Set(past.map((p) => p[0]))) {
    const weeks = acct === l.codexAcct ? l.codexWeeks : plain(l.codexOthers)[acct]?.weeks;
    if (!weeks || typeof weeks !== 'object') continue; // no longer among those kept
    const theirs = readings.filter((x) => (x.acct ? x.acct === acct
      : x.host && past.some(([a, from, to]) => a === acct && x.ts >= (from ?? -Infinity) && x.ts < to)));
    if (joinCodexWeeks(weeks, codexResult(theirs, now).codexWindows, now).changed) changed = true;
  }
  return changed;
}

// Claude's readings (`limits`, claudeLimits()'s, with its `others`) against what limits.json keeps
// (`l`), each in the history of its own account, so no week of one is shown for another, one with
// the same reset time included. → { key: the reset of `limits`' week, changed }
// `claudeAcct`, `claudeAt`, `claudeWeeks` and `claudeChecks` are the account Claude Code replied
// with last, `claudeOthers` ({ digest: { at, weeks, checks } }) the others', each under its plan's
// digest when a reading named one (nameOf()): a switch only moves them.
// `at`: the time of the newest reading a history took. A reading of another account older
// than `claudeAt` was read before a newer one was kept (a full collection reads the file long
// before it saves): it joins its own account's history and moves nothing. History kept before
// accounts were recorded is the first account's, and a reading that names none joins the last's,
// unless the cache holds that account's own beside it (signed out since): then it is kept nowhere.
// History from before plans were recorded is its account's first plan's to be read, unless a
// reading of the account still names no plan. That of a login that names no organization (`bare`,
// `claudeBare` for the last account) is no plan's.
function claudeWeek(l, limits) {
  const state = () => JSON.stringify([l.claudeAcct, l.claudeAt, l.claudeBare, l.claudeWeeks, l.claudeChecks, l.claudeOthers]);
  const before = state();
  const kept = new Map(accountEntries(l.claudeOthers).map(([a, e]) => [a, { at: e.at, bare: e.bare, weeks: plain(e.weeks), checks: plain(e.checks) }]));
  const history = (acct) => {
    if (!kept.has(acct)) kept.set(acct, { weeks: {}, checks: {} });
    return kept.get(acct);
  };
  let own = l.claudeAcct ?? '';
  const last = { at: l.claudeAt, bare: l.claudeBare, weeks: plain(l.claudeWeeks), checks: plain(l.claudeChecks) };
  const { others = [] } = limits, all = [limits, ...others];
  if (own === '' && limits.acct) own = nameOf(limits);
  for (const { acct, plan } of all) {
    if (!plan || own === plan || kept.has(plan) || all.some((r) => r.acct === acct && !r.plan)) continue;
    if ((own === acct ? last : kept.get(acct))?.bare) continue;
    if (own === acct) own = plan;
    else if (kept.has(acct)) {
      kept.set(plan, kept.get(acct));
      kept.delete(acct);
    }
  }
  kept.set(own, last);
  const name = nameOf(limits) ?? own;
  if (!(Number.isFinite(last.at) && limits.at < last.at)) own = name;
  const nobody = !limits.acct && others.some((o) => nameOf(o) === name);
  const key = claudeHistory(nobody ? { weeks: {}, checks: {} } : history(name), limits);
  for (const o of others) claudeHistory(history(nameOf(o)), o);
  for (const r of all) if (r.acct && r.plan === null) history(r.acct).bare = true;
  const now = history(own);
  kept.delete(own);
  Object.assign(l, { claudeAcct: own || undefined, claudeAt: now.at, claudeBare: now.bare, claudeWeeks: now.weeks, claudeChecks: now.checks, claudeOthers: newestAccounts(kept) });
  return { key, changed: state() !== before };
}

// The current window's claudeStep against one account's history (`h`): its trail in `weeks`, its
// restarts, the reading on hold and the statusline's `seen` of the last look in `checks`. Sets the
// reading, its samples, trail and restarts, and the earlier weeks on `limits`, and takes its `obs`
// out. A reading older than the newest the history took changes nothing in a week it has: a lower
// one would pass for a reset. → the reset of its week, or null
function claudeHistory(h, limits) {
  const { weeks, checks } = h;
  let key = null;
  const late = h.at > limits.at;
  if (!(h.at >= limits.at)) h.at = limits.at;
  if (limits.week && limits.week.resets !== null && limits.obs) {
    key = String(limits.week.resets);
    const ck = checks[key] && typeof checks[key] === 'object' ? checks[key] : {};
    const p = ck.pend;
    const pend = p && typeof p === 'object' && (p.dir === 'down' || p.dir === 'up') && [p.at, p.pct, p.last].every(Number.isFinite) ? p : null;
    const prevSeen = ck.seen && typeof ck.seen === 'object' ? seenMap(ck.seen) : null;
    const prev = { trail: pairs(weeks[key]), restarts: pairs(ck.restarts), pend, seen: prevSeen };
    const newest = late ? prev.trail[prev.trail.length - 1] : null;
    const r = newest ? { ...prev, pct: newest[1], samples: [] } : claudeStep(prev, limits.obs);
    if (!newest) {
      weeks[key] = r.trail;
      if (r.restarts.length || r.pend || r.seen) checks[key] = { restarts: r.restarts, pend: r.pend, ...(r.seen ? { seen: r.seen } : {}) };
      else delete checks[key];
    }
    Object.assign(limits.week, { pct: r.pct, samples: r.samples, trail: r.trail, restarts: r.restarts });
  }
  delete limits.obs;
  const keys = Object.keys(weeks).sort((a, b) => Number(a) - Number(b));
  while (keys.length > TRAIL_WEEKS) delete weeks[keys.shift()];
  for (const k of Object.keys(checks)) if (!(k in weeks)) delete checks[k];
  // The earlier windows, newest first: the highest reading each reached.
  limits.weeks = earlierWeeks(weeks, key);
  return key;
}

// Local integrations write one small snapshot each. Only carry quota fields across this
// boundary. The identifying slugs also keep histories apart when the app links sources.
const QUOTA_FILES = 32;
const QUOTA_BYTES = 8192;
const quotaKey = q => [q.source, q.provider, q.account ?? ''].join(':');
const QUOTA_TRAIL = Symbol('quotaTrail'); // a file's week.trail, for its history only

function quotaObservation(q, now) {
  const slug = s => typeof s === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(s);
  if (q?.v !== 1 || !slug(q.provider) || !slug(q.source)) return;
  if (q.account !== undefined && (typeof q.account !== 'string' || !/^[a-z0-9][a-z0-9-]{0,23}$/.test(q.account))) return;
  // Epoch milliseconds only. An expired window is a known limit awaiting a new reading.
  if (!Number.isSafeInteger(q.at) || q.at < 1e12 || q.at > now) return;
  const reading = { v: 1, source: q.source, provider: q.provider, at: q.at };
  if (q.account) reading.account = q.account;
  // A malformed account digest is the producer's bug: the reading stays, as one of no known account.
  if (typeof q.acct === 'string' && ACCT.test(q.acct)) reading.acct = q.acct;
  if (typeof q.plan === 'string' && ACCT.test(q.plan)) reading.plan = q.plan;
  for (const [name, hours] of [['week', 168], ['fiveHour', 5]]) {
    const w = q[name];
    if (w === undefined) continue;
    if (!Number.isFinite(w?.pct) || w.pct < 0 || w.pct > 100 ||
        !Number.isSafeInteger(w.resets) || w.resets <= q.at || w.resets > q.at + (hours * 60 + 5) * 60000) return;
    reading[name] = { pct: w.pct, resets: w.resets };
  }
  // The producer's own record of the week so far: [ms, pct], sorted, none after the reading nor
  // before the window. Not printed as given: its points join the source's history as samples
  // (sampledTrail), so the printed trail is the merged one. A bad trail is dropped, the reading kept.
  const trail = reading.week && q.week.trail;
  if (Array.isArray(trail) && trail.length <= TRAIL_MOST && trail.every((p, i) => Array.isArray(p) && p.length === 2 &&
    Number.isSafeInteger(p[0]) && p[0] <= q.at && p[0] >= q.week.resets - WINDOW_MS.week - 5 * 60_000 &&
    Number.isFinite(p[1]) && p[1] >= 0 && p[1] <= 100 && (i === 0 || trail[i - 1][0] <= p[0]))) {
    if (trail.length) Object.defineProperty(reading, QUOTA_TRAIL, { value: trail.map((p) => [p[0], p[1]]) });
  }
  if (reading.week || reading.fiveHour) return reading;
}

function readQuotas(dir, now) {
  const files = [];
  let handle;
  try {
    if (!fs.lstatSync(dir).isDirectory()) return [];
    handle = fs.opendirSync(dir);
    for (let i = 0; i < 256; i++) {
      const e = handle.readSync();
      if (!e) break;
      if (e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.')) files.push(e.name);
    }
  } catch { return []; }
  finally { handle?.closeSync(); }
  const readings = new Map();
  const buf = Buffer.alloc(QUOTA_BYTES + 1);
  for (const name of files.sort().slice(0, QUOTA_FILES)) {
    let fd;
    try {
      const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
      fd = fs.openSync(path.join(dir, name), O_RDONLY | (O_NOFOLLOW || 0) | (O_NONBLOCK || 0));
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > QUOTA_BYTES) continue;
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      if (n !== st.size) continue;
      const q = quotaObservation(JSON.parse(buf.toString('utf8', 0, n)), now);
      if (!q) continue;
      const key = quotaKey(q);
      if (!readings.has(key) || readings.get(key).at < q.at) readings.set(key, q);
    } catch {} // A malformed or unavailable source doesn't affect the rest.
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return [...readings.values()];
}

// Keep hourly points for previous weeks. Short-term samples include unconfirmed drops.
// Keep one pending drop outside the last 90 minutes too, since an agent may be idle
// for hours. Only a new observation can confirm it, however often the file is polled.
function sampledTrail(trail, samples, { week, at, [QUOTA_TRAIL]: own = [] }, now) {
  const raw = [...pairs(samples), ...own, [at, week.pct]];
  const { pending, ...merged } = codexTrail([...pairs(trail), ...raw], now, true);
  const recent = new Map();
  if (pending) recent.set(Math.floor(pending[0] / 60000), pending);
  for (const point of raw) if (point[0] >= now - CODEX_SAMPLE_MS) recent.set(Math.floor(point[0] / 60000), point);
  Object.assign(week, merged);
  return { trail: merged.trail, samples: [...recent.values()] };
}

function priorWeeks(weeks, key, now) {
  const keys = Object.keys(weeks).sort((a, b) => Number(a) - Number(b));
  while (keys.length > TRAIL_WEEKS) delete weeks[keys.shift()];
  return earlierWeeks(weeks, key).filter(w => w.resets <= now);
}

// A source gives the reset of one week a little differently each time (omp keeps Anthropic's
// fraction of a second, Codex's moves by seconds): resets as close as in Codex's own history are
// one week, under the earliest. Weeks saved apart before are joined (`weeks` and `samples`, by
// reset, changed in place).
function joinSplitWeeks(weeks, samples) {
  let kept = null;
  for (const k of Object.keys(weeks).sort((a, b) => Number(a) - Number(b))) {
    if (kept === null || Number(k) - Number(kept) > CODEX_JITTER_MS) { kept = k; continue; }
    weeks[kept] = codexTrail([...pairs(weeks[kept]), ...pairs(weeks[k])]).trail;
    if (samples[k]) samples[kept] = [...pairs(samples[kept]), ...pairs(samples[k])];
    delete weeks[k];
    delete samples[k];
  }
}

// Whether anything was used in a week (its trail).
const usedWeek = (trail) => pairs(trail).some(([, pct]) => pct > 0);

// Until something is used a Codex week has not begun: OpenAI answers 0% with a reset 7 days from each
// question, so every reading would be a week of its own. Such a week is kept only while it is the
// current one, under its newest reset.
function sampledWeek(weeks, samples, reading, now) {
  joinSplitWeeks(weeks, samples);
  const resets = reading.week?.resets;
  let key = null;
  if (reading.week) {
    const known = Object.keys(weeks).find((k) => Math.abs(Number(k) - resets) <= CODEX_JITTER_MS);
    key = known !== undefined && usedWeek(weeks[known]) ? known : String(resets);
    const saved = sampledTrail(weeks[known], samples[known], reading, now);
    weeks[key] = saved.trail;
    samples[key] = saved.samples;
  }
  for (const k of Object.keys(weeks)) if (k !== key && !usedWeek(weeks[k])) delete weeks[k];
  reading.weeks = priorWeeks(weeks, key, now);
  for (const k of Object.keys(samples)) if (!weeks[k] || k !== key) delete samples[k];
}

function agyHistory(l, readings, now) {
  // Old peaks by reset alone could mix groups. Only the opaque bucket hash
  // identifies a particular group's live trail, even when resets coincide.
  const legacy = Object.values(l.agyBuckets ?? {}).some(b => typeof b?.resets === 'number')
    || Object.values(l.agyWeeks ?? {}).some(Array.isArray);
  const old = legacy ? l.agyBuckets : null;
  if (legacy) {
    l.agyWeeks = {};
    l.agySamples = {};
    l.agyBuckets = {};
  }
  const group = (map, key) => {
    if (!Object.hasOwn(map, key)) Object.defineProperty(map, key, { value: {}, enumerable: true });
    return map[key];
  };
  for (const [key, reading] of Object.entries(readings)) {
    const weeks = group(l.agyWeeks ??= {}, key);
    const samples = group(l.agySamples ??= {}, key);
    const buckets = group(l.agyBuckets ??= {}, key);
    const hash = reading[AGY_BUCKET];
    if (hash && old?.[hash]) {
      const saved = buckets[hash] = old[hash];
      weeks[saved.resets] = saved.trail;
    }
    agyGroupHistory(weeks, samples, buckets, reading, now);
  }
}

function agyGroupHistory(weeks, samples, buckets, reading, now) {
  const { week, at } = reading;
  const key = week ? String(week.resets) : null;
  if (week && week.resets > now) {
    if (!pairs(weeks[key]).some(([, pct]) => pct >= week.pct)) weeks[key] = [[at, week.pct]];
    const id = reading[AGY_BUCKET];
    if (id) {
      const old = buckets[id];
      if (!old || old.at <= at) {
        buckets[id] = { at, resets: week.resets, ...sampledTrail(old?.trail, old?.samples, reading, now) };
        samples[key] = buckets[id].samples;
      }
    }
  }
  for (const id of Object.keys(buckets)) if (buckets[id].resets <= now) delete buckets[id];
  for (const id of Object.keys(buckets).sort((a, b) => buckets[b].at - buckets[a].at).slice(AGY_BUCKETS)) delete buckets[id];
  reading.weeks = priorWeeks(weeks, key, now);
  for (const k of Object.keys(samples)) if (!weeks[k] || Number(k) <= now) delete samples[k];
}

function extraWeeks(l, agy, quotas, now) {
  if (!agy && !quotas.length) return false;
  const snapshot = () => JSON.stringify([l.agyWeeks, l.agySamples, l.agyBuckets, l.quotaHistory]);
  const before = snapshot();
  if (agy) agyHistory(l, agy, now);
  if (quotas.length) {
    const store = l.quotaHistory ??= {};
    for (const q of quotas) {
      const key = quotaKey(q);
      let entry = store[key] ??= { weeks: {}, samples: {} };
      if (entry.at > q.at) continue; // An overlapping poll already saved a newer reading.
      // Another known account under the same slugs: its history starts over, so no trail or week
      // of the account before is shown for it. A reading or entry with no digest keeps the trail.
      if (q.acct && entry.acct && entry.acct !== q.acct) entry = store[key] = { weeks: {}, samples: {} };
      if (q.acct) entry.acct = q.acct;
      entry.at = q.at;
      sampledWeek(entry.weeks, entry.samples, q, now);
    }
    // Bound state even when an integration changes its account slug on every refresh.
    for (const key of Object.keys(store).sort((a, b) => store[b].at - store[a].at).slice(QUOTA_FILES * 2)) delete store[key];
  }
  return before !== snapshot();
}

const limitsState = (l) => ({
  v: STATE_V, claudeAcct: l.claudeAcct, claudeAt: l.claudeAt, claudeBare: l.claudeBare, claudeWeeks: l.claudeWeeks ?? {}, claudeChecks: l.claudeChecks ?? {}, claudeOthers: l.claudeOthers,
  codexAcct: l.codexAcct, codexSince: l.codexSince, codexWeeks: l.codexWeeks ?? {}, codexOthers: l.codexOthers, codexPast: l.codexPast,
  agyWeeks: l.agyWeeks, agySamples: l.agySamples, agyBuckets: l.agyBuckets, quotaHistory: l.quotaHistory,
});

function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function withLock(dir, fn) {
  const lock = path.join(dir, '.lock');
  const start = Date.now();
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      } catch {}
      if (Date.now() - start > LOCK_WAIT) throw new Error(`the state folder stays locked: ${lock}`);
      sleep(20 + Math.random() * 40);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

function writeAtomic(file, value) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    if (e.code !== 'EEXIST') try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

function readState(file, empty) {
  if (!exists(file)) return empty();
  const v = readJson(file);
  if (v && typeof v === 'object' && v.v === STATE_V) return v;
  // Unreadable: kept aside, never overwritten.
  const aside = `${file}.corrupt-${Date.now()}`;
  try { fs.renameSync(file, aside); } catch {}
  process.stderr.write(`collect: ${file} could not be read; kept as ${aside}\n`);
  return empty();
}

// A history.json without `paths` was written when a worktree on Windows stayed a project of its
// own, and a dev container there was named by its whole folder (their paths have `\` between
// their parts, which nothing looked for). Only Windows paths are looked at, and a project the scan
// prints now for this machine itself is mapped already.
//   - A worktree's row that the scan still reads (the same day, agent, model and the rest, in
//     that folder) is dropped: the scan's row for the repository has it. Any other moves to the
//     project the mapper gives it now, added to what is there: nothing else knows that usage any
//     more, be it of the same day and folder (another agent's or model's transcript, deleted).
//   - A container's row is renamed. Where the new name has a row already, they are the same row
//     under two names, and the bigger stays.
// So a file an older collector wrote in between (it drops `paths`, and puts the old rows back
// for the days it can still read) is put right again and nothing is counted twice.
// → whether anything changed.
function remapHistory(h, res) {
  const made = new Set(res.rows.filter((r) => r.where === 'host' && !OWN_HISTORY.has(r.agent)).map((r) => r.project)); // a container's project is its label, not mapped
  const to = (r) => (r.where === 'host' && typeof r.project === 'string' && WIN_PATH.test(r.project) && !made.has(r.project) ? res.mapProject(r.project) : r.project);
  const box = (r) => (r.where === 'container' && typeof r.box === 'string' && WIN_PATH.test(r.box) ? baseName(r.box) : r.box);
  const lists = [h.rows, h.sessions].map((l) => (Array.isArray(l) ? l : []));
  if (!lists.some((l) => l.some((r) => to(r) !== r.project || box(r) !== r.box))) return false; // as every other machine's
  const move = (list, key, read, more, add) => {
    const out = new Map();
    for (const r of list) {
      const x = { ...r, project: to(r), box: box(r) };
      if (x.project !== r.project && read.has(key(r))) continue;
      const k = key(x);
      const o = out.get(k);
      if (!o) out.set(k, x);
      else if (x.where === 'container') { if (more(x, o)) out.set(k, x); }
      else add(o, x);
    }
    return [...out.values()];
  };
  h.rows = move(lists[0], dayKey, res.unmapped.rows, bigger, sumUsage);
  h.sessions = move(lists[1], sessKey, res.unmapped.sessions, moreSessions, (o, r) => { o.n += r.n; });
  return true;
}

const bigger = (a, b) => a.n > b.n || (a.n === b.n && a.in + a.out + a.cr + a.cw > b.in + b.out + b.cr + b.cw);
// A scan that still covers a saved day can supply its missing AI Credits.
const preferUsage = (a, b) => bigger(a, b) || (a.aiu != null && b.aiu == null && !bigger(b, a));
const moreSessions = (a, b) => a.n > b.n;

function sameUsage(a, b) {
  // Model averages and credit availability change between scans. Cost-only
  // evals have no tokens to compare, so keep the charge in their comparison.
  return ['n', 'in', 'out', 'cr', 'cw'].every(f => a[f] === b[f]) &&
    (!!(a.in || a.out || a.cr || a.cw) || ['cost', 'pr', 'aiu'].every(f => a[f] === b[f]));
}

function combined(parts, sessions) {
  const total = { ...parts[0] };
  if (sessions) total.n = parts.reduce((n, r) => n + r.n, 0) - sharedCount(parts);
  else for (const r of parts.slice(1)) sumUsage(total, r);
  return total;
}

// Restrict both usage and session membership to the evidence available at
// the saved write. An undated input cannot explain an older contribution.
function beforeWrite(r, key, cutoff, contributions, includeShutdown = false) {
  const inputs = contributions.get(sourceKey(key, r));
  if (!inputs) return null;
  if (key === sessKey) {
    let n = 0;
    const shared = [];
    for (const [id, time] of inputs) if (time < cutoff) {
      n++;
      if (r.shared) {
        const tag = sessionTag(sessionIdentity(r, id));
        if (r.shared.includes(tag)) shared.push(tag);
      }
    }
    return n ? { ...r, n, shared: shared.length ? shared.sort() : undefined } : null;
  }
  const earlier = { ...r, n: 0, in: 0, out: 0, cr: 0, cw: 0, cost: null, pr: undefined, aiu: undefined };
  let found = false;
  for (const [file, usage] of inputs) if (usage.time < cutoff) {
    sumUsage(earlier, usage);
    // The reply can predate the save while its shutdown summary does not.
    // Reconstruct all files at the same cutoff, including for pending usage.
    if (!includeShutdown && file.last >= cutoff && usage.replies) {
      for (const m of usage.replies) if (m.beforeShutdown) {
        for (const f of ['in', 'cr', 'cw', 'pr']) earlier[f] -= m[f] - m.beforeShutdown[f];
      }
    }
    found = true;
  }
  return found ? earlier : null;
}

function covers(total, part) {
  if (!part || total.n < part.n) return false;
  if (total.n === part.n) return sameUsage(total, part);
  return ['in', 'out', 'cr', 'cw'].every(f => (total[f] ?? 0) >= (part[f] ?? 0));
}

// A transcript can span the old write. Check the retained prefix using
// the same counters as beforeWrite, including any shutdown adjustments.
function matchesPrefix(old, tree, direct, written, contributions, includeShutdown = false) {
  const total = direct ? combined([tree, direct], false) : tree;
  const added = total.n - old.n;
  if (added <= 0 || !tokSum(old)) return false;
  for (const [file, { replies }] of contributions.get(sourceKey(dayKey, tree))) {
    if (!replies || file.first >= written || file.last < written || replies.length <= added) continue;
    const earlier = { ...total, n: old.n };
    for (const m of replies.slice(-added)) {
      const counters = !includeShutdown && m.beforeShutdown ? m.beforeShutdown : m;
      earlier.out -= m.out;
      for (const f of ['in', 'cr', 'cw']) earlier[f] -= counters[f];
    }
    if (sameUsage(old, earlier)) return true;
  }
  return false;
}

// A rename or permission change can bring back an old file without
// changing its contents. Its age alone cannot justify subtracting it
// from an otherwise unexplained repository total.
function restoredFiles(tree, written, contributions) {
  const inputs = contributions.get(sourceKey(dayKey, tree));
  return inputs && [...inputs.keys()].every(file => file.last < written && file.changed > written);
}

// An unmarked total might be entirely unrelated to today's readable tree.
// Only retire a total reproduced by its sources. Session counts alone are
// particularly easy to match by accident, so require matching usage too.
function splitLegacy(parts, scanned, key, { confirmed, contributions, written }, replaced) {
  const sessions = key === sessKey;
  const groups = new Map();
  for (const r of scanned.values()) {
    if (!r.origin) continue;
    for (const k of new Set([key(r), key({ ...r, project: r.origin })])) {
      const old = parts.get(k);
      if (!old || old.origin !== undefined || (sessions && !confirmed.has(sessKey(old)))) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
  }
  for (const [k, trees] of groups) {
    const old = parts.get(k);
    if (!old) continue;
    const direct = scanned.has(k) ? beforeWrite(scanned.get(k), key, written, contributions) : null;
    const matches = (sources, local = direct) => sameUsage(old, combined(local ? [...sources, local] : sources, sessions));
    // On a normal upgrade one old total already includes the worktree.
    // Keep any unreadable excess as a minimum for the original project.
    const earlier = trees.map(r => beforeWrite(r, key, written, contributions)).filter(Boolean);
    if (trees.length === 1) {
      const tree = trees[0];
      const counterpart = tree.project === old.project ? tree.origin : tree.project;
      const other = key({ ...old, project: counterpart });
      const source = sourceKey(key, tree);
      const paired = other !== k && (groups.has(other) || replaced.has(other));
      if (!paired && !parts.has(source)) {
        // A later append can also touch a file whose shutdown counters
        // were already in the saved total. Accept either exact match.
        if (!sessions && earlier.length && old.agent === 'copilot') {
          const enriched = beforeWrite(tree, key, written, contributions, true);
          const local = direct && beforeWrite(scanned.get(k), key, written, contributions, true);
          if (matches([enriched], local) || matchesPrefix(old, enriched, local, written, contributions, true)) {
            parts.delete(k);
            confirmed.add(sessKey(old));
            continue;
          }
        }
        if (!sessions && earlier.length && matchesPrefix(old, earlier[0], direct, written, contributions)) {
          parts.delete(k);
          confirmed.add(sessKey(old));
          continue;
        }
        if (!covers(old, earlier[0]) || (!sessions && !matches(earlier) && restoredFiles(tree, written, contributions))) {
          // A file can predate the old write and still have been unreadable.
          // Incompatible counts cannot have included this worktree. A changed
          // permission or name leaves the same file times as a restored file,
          // so those times count only when the counters differ too.
          parts.set(k, { ...old, origin: null });
          continue;
        }
        if (!matches(earlier)) {
          parts.delete(k);
          replaced.set(k, { total: old, baseline: earlier, cutoff: written, additional: [] });
          if (!sessions) confirmed.add(sessKey(old));
          continue;
        }
      }
    }
    if (earlier.length && matches(earlier)) {
      parts.delete(k);
      if (!sessions) confirmed.add(sessKey(old));
      continue;
    }
    // A partial scan can still prove a duplicate when the older fallback
    // plus the direct usage exactly reproduces the saved repository total.
    if (earlier.length !== 1 || earlier[0].project !== old.project) continue;
    const tree = earlier[0], fallback = key({ ...tree, project: tree.origin });
    const previous = parts.get(fallback);
    if (k === fallback || !groups.has(fallback) || !previous || scanned.has(fallback) || parts.has(sourceKey(key, tree))) continue;
    if (sameUsage(previous, tree) && sameUsage(old, tree)) {
      parts.delete(k);
      if (!sessions) confirmed.add(sessKey(old));
      continue;
    }
    if (!covers(previous, tree) || !matches([previous])) continue;
    parts.delete(fallback);
    parts.delete(k);
    parts.set(sourceKey(key, tree), { ...previous, origin: tree.origin, project: tree.project });
    if (!sessions) {
      confirmed.add(sessKey(previous));
      confirmed.add(sessKey(old));
    }
  }
  // Session keys span models and subagents. A match for one model cannot
  // account for another model's unidentified sessions on the same day.
  if (!sessions && confirmed.size) for (const [k, old] of parts) {
    if (old.origin === undefined && (!scanned.has(k) || !sameUsage(old, scanned.get(k)))) confirmed.delete(sessKey(old));
  }
}

// An older writer replaces a growing project total wholesale. Reapply the
// last known split, keeping any excess at that project until its sources can
// account for it. Never commit that excess to a source by guesswork.
function keepGrowth(totals, scanned, replaced, key, sessions, contributions) {
  for (const [k, { total, baseline, cutoff, additional }] of replaced) {
    // Keep credit per source, including a direct source first seen on a
    // retry. A disappearing file cannot reopen a previously covered gap.
    const credit = new Map(baseline.map(r => [sourceKey(key, r), r]));
    const more = sessions ? moreSessions : preferUsage;
    for (const id of new Set([...credit.keys(), ...additional])) {
      const live = scanned.get(id);
      if (!live) continue;
      const earlier = beforeWrite(live, key, cutoff, contributions);
      const saved = credit.get(id);
      if (!earlier || (saved && !more(earlier, saved))) continue;
      // The reconstruction leaves out what a shutdown summary added once
      // its file changed after the cutoff. A source accounting for more
      // replies keeps the counts it was already credited, up to what its
      // files show now.
      if (saved && !sessions) {
        const enriched = beforeWrite(live, key, cutoff, contributions, true);
        for (const f of ['in', 'cr', 'cw', 'pr']) {
          const kept = Math.min(enriched?.[f] ?? 0, saved[f] ?? 0);
          if (kept > (earlier[f] ?? 0)) earlier[f] = kept;
        }
      }
      credit.set(id, earlier);
    }
    const sources = [...credit.values()];
    if (!sources.length) continue;
    const accounted = combined(sources, sessions);
    const current = totals.get(k);
    const extra = { ...total };
    let grew = false;
    for (const f of ['n', 'in', 'out', 'cr', 'cw', 'cost', 'pr', 'aiu']) {
      if (total[f] == null) continue;
      const difference = round6(total[f] - (accounted[f] ?? 0));
      if (difference > 0) grew = true;
      extra[f] = Math.max(0, difference);
    }
    if (!grew) continue;
    if (current) {
      if (sessions) extra.n += current.n;
      else sumUsage(extra, current);
    }
    extra.parts = current ? current.parts ?? [current] : [];
    extra.pending = { total, baseline: sources, cutoff };
    totals.set(k, extra);
  }
}

// Keep the usual project totals on disk for older collectors. No session
// digests or extra fields go into the document.
function mergeDays(saved, backup, scanned, key, context) {
  const parts = new Map();
  const sessions = key === sessKey, more = sessions ? moreSessions : preferUsage;
  const prior = new Map(backup.map(r => [key(r), r]));
  // An older collector can rewrite the file and leave some entries
  // untouched. Restore their exact source information, including pending
  // usage, without treating the whole file as an interrupted save.
  saved = saved.map(r => {
    const previous = prior.get(key(r));
    if (!previous || hasDetails(r)) return r;
    return ['n', 'in', 'out', 'cr', 'cw', 'cost', 'pr', 'aiu'].every(f => previous[f] === r[f]) ? previous : r;
  });
  const replaced = new Map();
  for (const r of saved) {
    const k = key(r);
    const priorRow = hasDetails(r) ? null : prior.get(k);
    const previous = priorRow?.origin || priorRow?.parts || priorRow?.shared ? priorRow : null;
    const entry = previous || r;
    const sources = entry.parts ?? [entry];
    for (const part of sources) parts.set(sourceKey(key, part), part);
    // The last protected worktree may have been unavailable for an older
    // writer's entire replacement. Keep that replacement at its own key.
    if (previous?.origin && r.n > previous.n &&
        (sessions ? context.independent.has(k) : restoredFiles(previous, context.written, context.contributions))) {
      parts.set(k, { ...r, origin: null });
      if (!sessions) context.independent.add(sessKey(r));
      continue;
    }
    if (previous || r.pending) {
      const pending = previous ? { total: r, baseline: sources, cutoff: context.written } : r.pending;
      replaced.set(k, { ...pending, additional: [] });
    }
  }
  if (sessions) scanned = sessionSources(scanned, parts);
  splitLegacy(parts, scanned, key, context, replaced);
  for (const [k, r] of scanned) {
    // The old writer may be the first to see direct usage at this key.
    if (replaced.size) replaced.get(key(r))?.additional.push(k);
    const old = parts.get(k);
    const replace = !old || more(r, old);
    // A null origin identifies known direct usage. A missing one may still
    // include worktree sessions saved by another version of the collector.
    const origin = r.origin ?? null;
    const stale = old?.observedAt > context.now;
    const project = stale ? old.project : r.project;
    let shared = r.shared;
    if (sessions && old?.n > r.n) {
      shared = old.shared;
      if (r.shared) shared = [...new Set([...r.shared, ...(Array.isArray(shared) ? shared : [])])].slice(0, old.n).sort();
    }
    if (stale) shared = old.shared;
    const newOverlap = sessions && JSON.stringify(old?.shared) !== JSON.stringify(shared);
    const dated = origin || (sessions && (shared || old?.observedAt));
    if (replace || newOverlap || old.project !== project || (dated && !stale && old.observedAt !== context.now) ||
        (old.origin === undefined && !more(old, r))) {
      const part = { ...(replace ? r : old), project, origin };
      if (dated) part.observedAt = stale ? old.observedAt : context.now;
      if (sessions) part.shared = shared;
      parts.set(k, part);
    }
  }
  const totals = new Map();
  for (const part of parts.values()) {
    const k = key(part), old = totals.get(k);
    if (!old) { totals.set(k, part); continue; }
    if (old.parts) old.parts.push(part);
    else totals.set(k, { parts: [old, part] });
  }
  for (const [k, r] of totals) {
    if (r.parts) totals.set(k, { ...withoutParts(combined(r.parts, sessions)), parts: r.parts });
  }
  keepGrowth(totals, scanned, replaced, key, sessions, context.contributions);
  // Only mixed totals are rebuilt on every scan. Unchanged single sources
  // retain the saved object, so no need to serialize the whole file twice.
  const changed = saved.length !== totals.size || saved.some(r => {
    const next = totals.get(key(r));
    return r !== next && (!r.parts || JSON.stringify(r) !== JSON.stringify(next));
  });
  return { totals, changed };
}

function withoutParts({ origin, parts, shared, pending, observedAt, ...r }) { return r; }

// The recovery file contains the source breakdown. Older collectors
// forward rows and sessions verbatim, so history.json gets only totals.
const historyId = h => createHash('sha256').update(JSON.stringify(h)).digest('hex');
const hasDetails = r => r.origin !== undefined || r.parts || r.shared || r.pending || r.observedAt;

// Merges settled days into history and returns rows and sessions to show, and the Codex reading
// (`codex`, of its account: codexAccount(); `codexHome`: the home whose login is read, null with
// Codex off).
function history(stateDir, res, limits, codex, now, copilot, agy, localQuotas, codexHome) {
  const settled = dayShift(res.today, -SETTLED_DAYS);
  const daily = new Map();
  for (const r of res.splitRows) {
    if (OWN_HISTORY.has(r.agent) || r.d > settled) continue;
    const k = sourceKey(dayKey, r);
    let d = daily.get(k);
    if (!d) { d = { ...r, h: null, n: 0, in: 0, out: 0, cr: 0, cw: 0, cost: null, pr: undefined, aiu: undefined }; daily.set(k, d); }
    sumUsage(d, r);
  }
  const sess = new Map();
  for (const [k, s] of res.sessRows) if (!OWN_HISTORY.has(s.agent) && s.d <= settled) sess.set(k, s);

  let rowsOut = null;
  let sessOut = null;
  fs.mkdirSync(stateDir, { recursive: true });
  withLock(stateDir, () => {
    const hfile = path.join(stateDir, 'history.json');
    const treeFile = path.join(stateDir, 'worktrees.json');
    const disk = readState(hfile, () => ({ v: STATE_V, paths: PATHS_V, rows: [], sessions: [] }));
    const backup = readState(treeFile, () => ({ v: STATE_V, rows: [], sessions: [] }));
    const written = fs.statSync(hfile, { throwIfNoEntry: false })?.mtimeMs;
    // Replay a complete save only if no intervening collector has changed
    // the aggregate. Otherwise reconcile its individual entries below.
    const retry = backup.previous && backup.previous.written === written && backup.previous.id === historyId(disk);
    const h = { ...(retry ? backup : disk) };
    const remapped = h.paths !== PATHS_V && remapHistory(h, res);
    const context = { confirmed: new Set(), independent: new Set(), contributions: res.contributions, written, now };
    const { totals: hr, changed: rowsChanged } = mergeDays(h.rows || [], backup.rows || [], daily, dayKey, context);
    const { totals: hs, changed: sessionsChanged } = mergeDays(h.sessions || [], backup.sessions || [], sess, sessKey, context);
    const sanitize = disk.rows?.some(hasDetails) || disk.sessions?.some(hasDetails);
    if (remapped || rowsChanged || sessionsChanged || written === undefined || retry || sanitize) {
      const rows = [...hr.values()], sessions = [...hs.values()];
      // Include direct usage even on the first failure with no worktree
      // changes. A failed recovery write must not block the main save.
      try {
        writeAtomic(treeFile, { v: STATE_V, paths: PATHS_V, rows, sessions, previous: { written, id: historyId(disk) } });
      } catch (e) {
        process.stderr.write(`collect: worktree backup not saved: ${e.message}\n`);
      }
      try {
        writeAtomic(hfile, { v: STATE_V, paths: PATHS_V, rows: rows.map(withoutParts), sessions: sessions.map(withoutParts) });
      } catch (e) {
        process.stderr.write(`collect: daily history not saved: ${e.message}\n`);
      }
    }

    // Agy and Vibe have already reconciled their own history by conversation. Fold in
    // any old aggregate-only records for display without persisting a second copy.
    for (const r of res.rows) if (OWN_HISTORY.has(r.agent) && r.d < res.hourlyFrom) {
      const k = rowKey(r, false);
      if (!hr.has(k) || bigger(r, hr.get(k))) hr.set(k, r);
    }
    for (const s of res.sessions) if (OWN_HISTORY.has(s.agent) && s.d < res.hourlyFrom) {
      const k = sessKey(s);
      if (!hs.has(k) || s.n > hs.get(k).n) hs.set(k, s);
    }
    // Older days come from history (the larger of stored and scanned), recent ones from the scan.
    rowsOut = res.rows.filter((r) => r.d >= res.hourlyFrom);
    for (const r of hr.values()) if (r.d < res.hourlyFrom) rowsOut.push(withoutParts(r));
    sessOut = res.sessions.filter((s) => s.d >= res.hourlyFrom);
    for (const s of hs.values()) if (s.d < res.hourlyFrom) sessOut.push(withoutParts(s));

    const lfile = path.join(stateDir, 'limits.json');
    const l = readState(lfile, () => ({ v: STATE_V, claudeWeeks: {}, codexWeeks: {} }));
    // Read under the lock: a login read before it could undo a newer poll's switch.
    const login = codexHome ? codexLogin(codexHome) : null;
    let lchanged = codexAccount(l, login);
    if (codexLate(l, res.codexReadings, now)) lchanged = true;
    // Readings from before the switch are the account's before, but a container's own by name.
    const own = codexOwn(l.codexAcct, l.codexSince);
    const since = res.codexReadings.filter((x) => own(x) || x.ts >= (l.codexSince ?? -Infinity));
    if (since.length < res.codexReadings.length) {
      Object.assign(res, codexResult(since, now), { codexReadings: since });
      codex = res.codexLimits;
    }
    const xweeks = l.codexWeeks && typeof l.codexWeeks === 'object' ? l.codexWeeks : {};
    // The weeks kept are the recorded account's: a dev container's readings join them only when its
    // sign-in was that account's.
    const mine = l.codexAcct !== undefined && res.codexReadings.some((x) => !own(x))
      ? codexResult(res.codexReadings.filter(own), now) : res;
    const named = l.codexAcct !== undefined && !!res.codexNewest && own(res.codexNewest);
    let joined = joinCodexWeeks(xweeks, mine.codexWindows, now), shown = xweeks;
    if (joined.changed) lchanged = true;
    if (named) codex = mine.codexLimits;
    else if (mine !== res) {
      // The newest reading is of another account, or of none known: it is shown with every reading,
      // and none of that kept.
      shown = { ...xweeks };
      joined = joinCodexWeeks(shown, res.codexWindows, now);
    }
    const { key: xkey, week: xnow } = joined;
    if (codex) {
      if (codex.week && xnow) Object.assign(codex.week, xnow);
      codex.weeks = earlierCodexWeeks(shown, xkey);
      if (login && named) codex.acct = login.acct;
    }
    let key = null;
    if (limits) {
      const r = claudeWeek(l, limits);
      key = r.key;
      if (r.changed) lchanged = true;
    }
    l.codexWeeks = xweeks;
    const { quotas = [], quotasAt = now } = localQuotas();
    if (extraWeeks(l, agy, quotas, quotasAt)) lchanged = true;
    if (lchanged || ((key !== null || xkey !== null) && !exists(lfile))) writeAtomic(lfile, limitsState(l));

    // Copilot: each month's trail, by its reset, in copilot.json.
    // Read whenever Copilot is on: a month with no finite reading (an unlimited plan) still shows
    // the earlier ones. Written only when there is something to keep.
    if (copilot || (res.copilotWindows && res.copilotWindows.length)) {
      const pfile = path.join(stateDir, 'copilot.json');
      const p = readState(pfile, () => ({ v: STATE_V, months: {} }));
      const months = p.months && typeof p.months === 'object' ? p.months : {};
      const entries = Array.isArray(p.entries) ? p.entries.filter(e => e?.key && Number.isFinite(e.resets))
        .map(e => ({ ...e, trail: pairs(e.trail) })) : [];
      let pchanged = false;
      // Older versions saved zero-allowance readings as 100%. Remove only a matching sample.
      for (const q of res.noQuotaPoints) {
        const own = q.cacheKey && entries.find(e => e.key === q.cacheKey && e.resets === q.resets);
        if (own) {
          own.trail = own.trail.filter(([ts, pct]) => ts !== q.ts || pct !== 100);
          if (own.pending?.[0] === q.ts) delete own.pending;
        }
        const k = String(q.resets), trail = months[k];
        if (!Array.isArray(trail)) continue;
        const kept = trail.filter(([ts, pct]) => ts !== q.ts || pct !== 100);
        if (kept.length === trail.length) continue;
        if (kept.length) months[k] = kept;
        else delete months[k];
        pchanged = true;
      }
      for (const win of res.copilotWindows) {
        if (win.cacheKey) {
          const { cacheKey: key, resets } = win;
          const { pending, ...merged } = cacheTrail(entries, key, resets, win.points, now);
          const prior = entries.find(e => e.key === key && e.resets === resets);
          const entry = { key, resets, trail: merged.trail, pending };
          if (prior) Object.assign(prior, entry);
          else entries.push(entry);
          if (win.current && copilot?.month) Object.assign(copilot.month, merged);
          continue;
        }
        const k = String(win.resets);
        const merged = win.current ? codexTrail([...pairs(months[k]), ...win.points], now) : codexTrail([...pairs(months[k]), ...win.trail]);
        if (JSON.stringify(merged.trail) !== JSON.stringify(months[k])) { months[k] = merged.trail; pchanged = true; }
        if (win.current && copilot?.month) Object.assign(copilot.month, merged);
      }
      const keys = Object.keys(months).sort((a, b) => Number(a) - Number(b));
      while (keys.length > TRAIL_MONTHS) { delete months[keys.shift()]; pchanged = true; }
      entries.sort((a, b) => b.resets - a.resets || (b.trail.at(-1)?.[0] ?? 0) - (a.trail.at(-1)?.[0] ?? 0));
      entries.splice(CACHE_WINDOWS);
      if (copilot) setCopilotPeaks(copilot, months, entries, now);
      if (pchanged || JSON.stringify(entries) !== JSON.stringify(p.entries ?? [])) {
        writeAtomic(pfile, { v: STATE_V, months, ...(entries.length && { entries }) });
      }
    }
  });
  return { rows: rowsOut, sessions: sessOut, codex };
}

// ---------------------------------------------------------------- main

function cmp(a, b) {
  const ka = [a.d, a.h ?? -1, a.agent, a.where, a.box ?? '', a.project, a.model ?? '', a.sub ? 1 : 0];
  const kb = [b.d, b.h ?? -1, b.agent, b.where, b.box ?? '', b.project, b.model ?? '', b.sub ? 1 : 0];
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
  return 0;
}

const HELP = `usage: node collect.mjs [--home <dir>] [--state <dir> | --no-state] [--no-rg] [--now <ms>] [--no-devcontainers] [--no-claude] [--no-codex] [--no-copilot] [--no-opencode] [--no-agy] [--no-mistral] [--no-quotas] [--docker-timeout <ms>] [--pretty] [--limits | --agy-limits] [--agy-quota-network] [--claude-quota-network] [--copilot-quota-network] [--codex-quota-network] [--mistral-quota-network] [--omp-quotas [--omp-quota-network] | --no-omp-quotas]\n`;

async function main(argv) {
  const t0 = Date.now();
  const opt = parseArgs(argv);
  if (opt.help) { process.stdout.write(HELP); return; }
  const home = opt.home ? path.resolve(opt.home) : os.homedir();
  const now = opt.now ?? Date.now();
  const stateDir = opt.state === null ? null : opt.state ? path.resolve(opt.state) : path.join(home, '.local', 'state', 'herdr-usage');

  // The widget polls Agy separately. Never let the ordinary --limits poll start its command.
  const on = (agent) => !opt.off.includes(agent);
  const customHome = opt.home !== null;
  // Read once, under the history lock after slow commands and scans. A widget poll
  // may have saved a newer reading meanwhile. Without state, read at output time.
  const quotaDir = opt.quotas && !opt.agyLimits && path.join(home, '.local', 'state', 'herdr-usage', 'quotas');
  let imports;
  const localQuotas = () => {
    if (!quotaDir) return {};
    if (!imports) {
      const quotasAt = opt.now ?? Date.now();
      const quotas = readQuotas(quotaDir, quotasAt);
      imports = { quotasAt, ...(quotas.length && { quotas }) };
    }
    return imports;
  };
  // The quota sources printed: the files', and Claude Code's of its other accounts.
  const printedQuotas = (claude) => {
    const { quotas = [], ...rest } = localQuotas();
    const sources = claudeSources(claude, rest.quotasAt ?? now);
    if (!quotaDir || !sources.length) return localQuotas();
    const own = new Set(sources.map(quotaKey));
    return { ...rest, quotas: [...sources, ...quotas.filter((q) => !own.has(quotaKey(q)))] };
  };
  // omp's files are written before the folder is read, so this run already shows them. Local
  // only: connected machines get --no-quotas.
  const [agyLim, freshCopilot, codexCheck, mistral, claudeOnline] = await Promise.all([
    on('agy') && opt.agyQuotaNetwork && !opt.limits ? agyLimits(home, now, customHome) : null,
    on('copilot') && opt.copilotQuotaNetwork && !opt.agyLimits ? refreshCopilotQuota(home, customHome, opt.now) : null,
    on('codex') && opt.codexQuotaNetwork && !opt.agyLimits ? refreshQuota('codex', home, customHome, opt.now) : null,
    on('mistral') && opt.mistralQuotaNetwork && !opt.agyLimits ? refreshQuota('mistral', home, customHome, opt.now) : null,
    on('claude') && opt.claudeQuotaNetwork && !opt.agyLimits ? refreshClaudeQuota(home, customHome, opt.now) : null,
    quotaDir && (opt.ompQuotas || opt.ompOff) && (async () => (opt.ompQuotas
      ? ompQuotas(quotaDir, home, customHome, opt.ompQuotaNetwork, () => opt.now ?? Date.now()) : ompOff(quotaDir)))().catch((e) => {
      process.stderr.write(`collect: omp limits not ${opt.ompQuotas ? 'kept' : 'removed'}: ${e.message}\n`);
    }),
  ]);
  const readCache = on('copilot') && !opt.agyLimits;
  const cacheAt = readCache ? opt.now ?? Date.now() : undefined;
  const cpCache = readCache ? readCopilotCache(copilotCacheFile(home, !customHome)) : [];
  const online = { ...codexCheck, ...mistral, ...(freshCopilot && { copilotOnline: freshCopilot }), ...(claudeOnline && { claudeOnline }) };
  if (opt.limits || opt.agyLimits) {
    const limits = on('claude') && !opt.agyLimits ? claudeLimits(home) : null;
    // The widget reads Codex's session file itself: `codexLogin` tells it whose a reading is
    // (codexFrom()), and a switch is recorded here too, as soon as the widget polls.
    let login = on('codex') && !opt.agyLimits ? codexLogin(home) : null;
    let from = login ? codexFrom(null, login) : null;
    if (stateDir && (limits || agyLim || login || (quotaDir && exists(quotaDir)))) {
      try {
        fs.mkdirSync(stateDir, { recursive: true });
        withLock(stateDir, () => {
          const { quotas = [], quotasAt = now } = localQuotas();
          if (login) login = codexLogin(home); // under the lock: see history()
          if (!limits && !agyLim && !quotas.length && !login) return;
          const lfile = path.join(stateDir, 'limits.json');
          const l = readState(lfile, () => ({ v: STATE_V, claudeWeeks: {}, codexWeeks: {} }));
          const claude = limits && claudeWeek(l, limits);
          const switched = codexAccount(l, login);
          if (login) from = codexFrom(l, login);
          if (extraWeeks(l, agyLim, quotas, quotasAt) || claude?.changed || switched || (limits && claude.key !== null && !exists(lfile))) {
            writeAtomic(lfile, limitsState(l));
          }
        });
      } catch (e) {
        process.stderr.write(`collect: limits not kept: ${e.message}\n`);
      }
    }
    const quotas = printedQuotas(limits);
    const readings = opt.agyLimits ? { agy: agyLim } : { claude: limits, copilot: copilotReading(cpCache, now, stateDir), ...online };
    process.stdout.write(JSON.stringify({ v: V, at: now, cacheAt, limits: readings, ...(login && { codexLogin: { acct: login.acct, since: from } }), ...quotas }, null, opt.pretty ? 1 : 0) + '\n');
    return;
  }

  const sources = findSources(home, !opt.home && process.env.COPILOT_HOME ? path.resolve(process.env.COPILOT_HOME) : path.join(home, '.copilot'), opt.off,
    !opt.home && process.env.VIBE_HOME ? path.resolve(process.env.VIBE_HOME) : path.join(home, '.vibe'));
  const col = new Collector();
  const useRg = opt.rg && hasRg();
  const boxAgents = ['claude', 'codex'].filter(on);
  const containers = opt.devcontainers && boxAgents.length ? readContainers(stateDir, opt.dockerTimeout, boxAgents, now) : null; // runs while the host is scanned
  if (useRg) {
    const owner = (file) => sources.find((s) => s.roots.some((r) => file.startsWith(r + path.sep)));
    const run = (agent, needles) => {
      const roots = sources.filter((s) => s.agent === agent).flatMap((s) => s.roots);
      if (!roots.length) return Promise.resolve();
      let lastFile = null;
      let lastSrc = null;
      return rgScan(roots, needles, (file, line) => {
        if (file !== lastFile) { lastFile = file; lastSrc = owner(file); }
        if (lastSrc) col.line(lastSrc, file, line);
      }, agent === 'mistral' ? '**/journal/*.jsonl' : '*.jsonl');
    };
    await Promise.all(Object.entries(NEEDLES).map(([agent, needles]) => run(agent, needles)));
  }
  // Finish Docker before the synchronous reads so its timers run on time.
  const dk = await containers;
  for (const s of sources) {
    if (useRg && s.agent !== 'mistral') continue;
    const needles = NEEDLES[s.agent].map(n => Buffer.from(n));
    for (const file of s.files) {
      const log = s.agent === 'mistral' && vibeLog(file);
      if (!useRg || log) scanFile(file, needles, line => col.line(s, file, line), log);
    }
  }
  for (const s of dk?.sources ?? []) {
    if (!on(s.agent)) continue;
    s.id = sources.length;
    sources.push(s);
    for (const f of s.files) {
      const e = s.data.get(f);
      if (s.agent === 'claude') col.heads.set(f, e.cwd);
      for (const line of e.lines) col.line(s, f, line);
    }
  }

  const openCode = on('opencode') ? await readOpenCode(openCodeFile(home, !opt.home)) : null;
  const agy = on('agy') ? await readAgy(home, stateDir, now) : null;
  const res = finish(col, sources, home, now, on('claude') ? (folders) => readEvals(folders, stateDir) : null,
    cpCache, openCode?.sessions, agy?.transcripts, on('mistral') ? col.vibeSessions(sources, stateDir, now) : []);
  const limits = on('claude') ? claudeLimits(home) : null;
  let codex = res.codexLimits;
  if (codex) {
    // Without state, no switch is recorded (history() names the reading otherwise): the login's are
    // the readings since auth.json became what it is, and when the newest is one, only they count.
    const alone = !stateDir && on('codex') ? codexLogin(home) : null;
    const own = alone && codexOwn(alone.acct, codexFrom(null, alone));
    const named = !!own && own(res.codexNewest);
    if (named && !res.codexReadings.every(own)) {
      Object.assign(res, codexResult(res.codexReadings.filter(own), now));
      codex = res.codexLimits;
    }
    codex.weeks = earlierCodexWeeks(Object.fromEntries(res.codexWindows.slice(-TRAIL_WEEKS).map((w) => [String(w.resets), w.trail])), codex.week ? String(res.codexWindows.find((w) => w.current).resets) : null);
    if (named) codex.acct = alone.acct;
  }
  // Copilot on with no reading at all: an empty one, so history() still gives its earlier months;
  // left out again when there are none.
  let copilot = res.copilotLimits ?? (on('copilot') && stateDir ? { at: null, entitlement: null, unlimited: false, month: null, months: [] } : null);
  if (res.copilotLimits) {
    const months = {}, entries = [];
    for (const w of res.copilotWindows) {
      if (w.cacheKey) entries.push({ key: w.cacheKey, resets: w.resets, trail: w.trail });
      else months[w.resets] = w.trail;
    }
    setCopilotPeaks(copilot, months, entries, now);
  }
  let rows = res.rows;
  let sessions = res.sessions;
  let seen = res.seen;
  if (stateDir) {
    try { ({ rows, sessions, codex } = history(stateDir, res, limits, codex, now, copilot, agyLim, localQuotas, on('codex') ? home : null)); } catch (e) {
      process.stderr.write(`collect: history not kept: ${e.message}\n`);
    }
    if (copilot && copilot.at === null && !copilot.months.length) copilot = null;
    try { seen = keepModels(stateDir, res.seen); } catch (e) {
      process.stderr.write(`collect: models not kept: ${e.message}\n`);
    }
  }
  // Hide previously collected container usage, and an agent turned off, from the answer, not
  // from the saved history.
  const shown = (r) => (opt.devcontainers || r.where !== 'container') && on(r.agent);
  rows = rows.filter(shown);
  sessions = sessions.filter(shown);
  const printed = printedQuotas(limits);
  // Codex's estimates, from history's rows too, never kept there.
  rows = rows.map((r) => {
    if (r.agent !== 'codex') return r;
    const c = codexCost(r.model, r);
    return { ...r, cost: c === null ? null : round6(c), est: true };
  });
  rows.sort(cmp);
  sessions.sort(cmp);

  // Eval results are no transcripts: a run before the first transcript leaves Claude Code's own counts.
  const firstClaude = rows.reduce((m, r) => (r.agent === 'claude' && r.where !== 'eval' && (m === null || r.d < m) ? r.d : m), null);
  const stats = on('claude') ? readJson(path.join(home, '.claude', 'stats-cache.json')) : null;
  const before = (x) => x && typeof x.date === 'string' && (firstClaude === null || x.date < firstClaude);
  const older = {
    activity: stats && Array.isArray(stats.dailyActivity) ? stats.dailyActivity.filter(before) : [],
    tokens: stats && Array.isArray(stats.dailyModelTokens) ? stats.dailyModelTokens.filter(before) : [],
  };

  const doc = {
    v: V,
    at: now,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    took: {
      ms: Date.now() - t0,
      via: useRg ? 'rg' : 'node',
      files: sources.reduce((a, s) => a + s.files.length, openCode?.source.files ?? 0) + (agy?.source.files ?? 0),
      bytes: sources.reduce((a, s) => a + s.bytes, openCode?.source.bytes ?? 0) + (agy?.source.bytes ?? 0),
      lines: col.lines,
      bad: col.bad,
      sources: [
        ...sources.filter((s) => s.files.length).map((s) => ({ agent: s.agent, where: s.where, box: s.box, files: s.files.length, bytes: s.bytes, ...(s.via ? { via: s.via } : {}) })),
        ...(openCode ? [openCode.source] : []),
        ...(agy ? [agy.source] : []),
        ...(dk?.entries ?? []),
      ],
      // "ok", "absent" (no docker on PATH), "timeout", or the first line of docker's error
      ...(dk ? { docker: dk.status, dockerMs: dk.ms } : {}),
      ...(res.evals ? { evals: res.evals } : {}),
    },
    cacheAt,
    limits: { claude: limits, codex, ...(copilot ? { copilot } : {}), ...(agyLim ? { agy: agyLim } : {}), ...online },
    ...printed,
    ...(opt.quotas && on('claude') && isDir(path.join(home, '.claude', 'projects')) && { claudeInstalled: true }),
    rows,
    sessions,
    older,
    top: res.top,
    punch: res.punch,
    punchDays: res.punchDays,
    recent: res.recent,
    other: Object.fromEntries(Object.entries(otherModels(seen)).map(([a, m]) => [a, on(a) ? m : []])),
    ...(opt.off.length ? { off: opt.off } : {}),
  };
  process.stdout.write(JSON.stringify(doc, null, opt.pretty ? 1 : 0) + '\n');
}

const evalMode = /\[eval\d*\]$/.test(import.meta.url);
main(process.argv.slice(evalMode ? 1 : 2)).catch((e) => {
  process.stderr.write(`collect: ${e && e.stack ? e.stack : e}\n`);
  process.exit(1);
});
