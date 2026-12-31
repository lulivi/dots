// The task lists coding agents keep, read from their session logs. Pure: no Herdr, so the tests
// run it under node. tasks.js reads the files and draws the lists.
//
// What each harness writes, and the line of its log that holds the latest whole list:
// - OMP (oh-my-pi): its `todo` tool's result, `"toolName":"todo"`, whose `details.phases[].tasks[]`
//   is every task with its status, after each change; and a `/todo` edit by hand, a
//   `user_todo_edit` entry whose `data.phases` is the same. The tool's start marker matches too,
//   and holds no list.
// - Claude Code: since its Task tools (TaskCreate, TaskUpdate), a file per task in
//   `~/.claude/tasks/<session id>/<n>.json` with its `subject` and `status`, which the reading script
//   joins into one JSON array. Claude Code deletes the files once every task is done: the list is
//   then rebuilt from the transcript, every TaskCreate result (`"task":{"id"…`, its id and subject)
//   and TaskUpdate call in order (`replayClaude`). Before them (or with
//   CLAUDE_CODE_ENABLE_TASKS=0), a `TodoWrite` call, `"name":"TodoWrite"`, whose `input.todos[]` is
//   the whole list.
// - Codex: an `update_plan` call, `"name":"update_plan"`, whose `arguments` (a JSON string) has
//   `plan[]`, the whole plan. Code mode records the call as JavaScript in `exec`'s input.
// A harness that keeps none (Copilot CLI keeps its in an SQLite database) shows none.

export const KINDS = {
  omp: { needle: '"toolName":"todo"\n"customType":"user_todo_edit"', parse: parseOmp },
  claude: { needle: '"name":"TodoWrite"\n"name":"TaskUpdate"\n"task":{"id"', parse: parseClaude, all: replayClaude },
  codex: { needle: '"name":"update_plan"\ntools.update_plan', parse: parseCodex },
};

// Each harness's words for a task's state, in four: done, active, pending, blocked.
// Dropped tasks (abandoned, cancelled, skipped) are left out of the list.
const STATUS = {
  completed: "done", done: "done", complete: "done",
  in_progress: "active", active: "active", "in-progress": "active",
  pending: "pending", todo: "pending", not_started: "pending",
  blocked: "blocked",
};
const task = (text, status) => {
  const s = STATUS[String(status ?? "pending").toLowerCase()];
  return s && typeof text === "string" && text.trim() ? { text: text.trim(), status: s } : null;
};
const clean = (list) => (Array.isArray(list) ? list.filter(Boolean) : null);

export function parseOmp(line) {
  const j = JSON.parse(line);
  const phases = j?.customType === "user_todo_edit" ? j?.data?.phases : j?.message?.details?.phases;
  if (!Array.isArray(phases)) return null;
  return clean(phases.flatMap((p) => (Array.isArray(p?.tasks) ? p.tasks : []).map((t) => task(t?.content, t?.status))));
}

export function parseClaude(line) {
  // The task files, joined: in the order of their ids; a deleted task is left out.
  if (line.startsWith("[")) {
    const files = JSON.parse(line);
    if (!Array.isArray(files)) return null;
    return clean([...files].sort((a, b) => Number(a?.id) - Number(b?.id)).map((t) => task(t?.subject, t?.status)));
  }
  const content = JSON.parse(line)?.message?.content;
  if (!Array.isArray(content)) return null;
  const call = content.filter((c) => c?.type === "tool_use" && c?.name === "TodoWrite").at(-1);
  return clean(call?.input?.todos?.map((t) => task(t?.content, t?.status)));
}

// A Claude Code transcript's task list, from its lines that mention one, in log order: the newest
// of a TodoWrite list and the Task tools' list. A TaskCreate result adds its task, a TaskUpdate call
// changes one (`deleted` removes it). A task created once every known one is done starts a new
// list, as Claude Code does. A line seen twice (a transcript repeats some after compacting)
// changes nothing.
export function replayClaude(lines) {
  if (lines.length === 1 && lines[0].startsWith("[")) return parseClaude(lines[0]);
  const tasks = new Map();
  const seen = new Set(); // ids made so far, deleted ones too (ids never come back)
  let last = null, todo = null;
  for (const line of lines) {
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    const made = j?.toolUseResult?.task;
    if (made?.id != null && typeof made.subject === "string") {
      const id = String(made.id);
      if (!seen.has(id)) {
        seen.add(id);
        if ([...tasks.values()].every((t) => t.status === "completed")) tasks.clear();
        tasks.set(id, { subject: made.subject, status: "pending" });
      }
      last = "tasks";
      continue;
    }
    for (const c of Array.isArray(j?.message?.content) ? j.message.content : []) {
      if (c?.type !== "tool_use") continue;
      if (c.name === "TodoWrite" && Array.isArray(c.input?.todos)) { todo = c.input.todos; last = "todo"; }
      if (c.name === "TaskUpdate" && tasks.has(String(c.input?.taskId))) {
        const id = String(c.input.taskId), t = tasks.get(id);
        if (c.input.status === "deleted") tasks.delete(id);
        else {
          if (typeof c.input.status === "string") t.status = c.input.status;
          if (typeof c.input.subject === "string") t.subject = c.input.subject;
        }
        last = "tasks";
      }
    }
  }
  if (last === "todo") return clean(todo.map((t) => task(t?.content, t?.status)));
  if (last !== "tasks") return null;
  // Every task deleted: an empty list, so the one shown goes too.
  if (!tasks.size) return [];
  return clean([...tasks].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, t]) => task(t.subject, t.status)));
}

// A JavaScript string literal's value, quotes included in `literal`. Only the escapes the language
// defines; a malformed one throws, and the plan is not read.
const SIMPLE = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
function jsString(literal) {
  return literal.slice(1, -1).replace(/\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|(\r\n|[\n\r\u2028\u2029])|0(?![0-9])|([^xu0-9])|([\s\S]))/g,
    (_s, hex, point, unit, newline, simple, bad) => {
      if (hex) return String.fromCharCode(parseInt(hex, 16));
      if (point) return String.fromCodePoint(parseInt(point, 16));
      if (unit) return String.fromCharCode(parseInt(unit, 16));
      if (newline) return "";
      if (simple !== undefined) return SIMPLE[simple] ?? simple;
      if (bad !== undefined) throw new SyntaxError("unsupported escape");
      return "\0";
    });
}

// In code mode the transcript keeps the source, not the arguments passed to the tool.
// Accept a standalone call, optionally wrapped in text(). Never evaluate transcript code.
// Convert only literal strings, keys and punctuation to JSON, leaving structure to JSON.parse.
function execPlan(input) {
  if (typeof input !== "string") return null;
  const call = /^\s*(?:\/\/ @exec:[^\n]*\n\s*)?(text\s*\(\s*)?await\s+tools\.update_plan\s*\(\s*/.exec(input);
  if (!call) return null;
  // A string may hold an escaped line break (a line continuation) but not a raw LF or CR, which
  // JavaScript rejects; raw U+2028 and U+2029 are allowed.
  const token = /\s*("(?:\\(?:\r\n|[\s\S])|[^"\\\n\r])*"|'(?:\\(?:\r\n|[\s\S])|[^'\\\n\r])*'|[a-zA-Z_]\w*(?=\s*:)|[{}\[\],:])/y;
  let at = call[0].length;
  const json = [];
  for (;;) {
    token.lastIndex = at;
    const match = token.exec(input);
    if (!match) break;
    at = token.lastIndex;
    const value = match[1];
    if ((value === "}" || value === "]") && json.at(-1) === ",") json.pop();
    if (value.startsWith("'") || value.startsWith('"')) json.push(JSON.stringify(jsString(value)));
    else if (/^[a-zA-Z_]/.test(value)) json.push(JSON.stringify(value));
    else json.push(value);
  }
  const end = call[1] ? /^\s*\)\s*\)\s*;?\s*$/ : /^\s*\)\s*;?\s*$/;
  return end.test(input.slice(at)) ? JSON.parse(json.join("")) : null;
}

export function parseCodex(line) {
  const p = JSON.parse(line)?.payload;
  let args;
  if (p?.name === "update_plan") {
    args = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
  } else if (p?.name === "exec" && p.type === "custom_tool_call" && (!p.status || p.status === "completed")) {
    args = execPlan(p.input);
  } else return null;
  return clean(args?.plan?.map((t) => task(t?.step, t?.status)));
}

// The newest list the log lines hold (tab-separated, in log order), or null when none holds one
// we can read (a tool's start marker, an error result: the list shown stays the last one read).
// A harness whose list is built from many lines (`all`) gets them all.
export function parse(kind, lines) {
  if (!lines || !KINDS[kind]) return null;
  if (KINDS[kind].all) {
    try { return KINDS[kind].all(lines.split("\t")); } catch { return null; }
  }
  for (const line of lines.split("\t").reverse()) {
    try {
      const list = KINDS[kind].parse(line);
      if (list) return list;
    } catch { /* not this one */ }
  }
  return null;
}

// Which task provider the running agent reports.
export function kindOf(app) {
  const a = String(app ?? "").toLowerCase();
  if (a === "omp" || a.includes("oh-my-pi")) return "omp";
  if (a.includes("claude")) return "claude";
  if (a.includes("codex")) return "codex";
  return null;
}

const safeId = (id) => typeof id === "string" && id.length > 0 && id.length <= 128 && id !== "." && id !== ".." && !/[^\w.-]/.test(id) ? id : null;
const absolute = (file) => typeof file === "string" && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(file) && !/[\x00-\x1f\x7f-\x9f]/.test(file) ? file : null;
export const foregroundPid = (pid) => Number.isSafeInteger(pid) && pid > 0 ? pid : null;

// OMP and Codex report their session on the terminal. Claude is resolved in the reading batch.
export function locate(kind, label, pid, started) {
  if (!label) return null;
  let binding;
  try { binding = JSON.parse(label); } catch { return null; }
  if (binding?.kind !== kind || binding.pid !== pid || (started && binding.started !== started)) return null;
  const session = kind === "codex" ? safeId(binding.session) : null;
  const where = absolute(binding.transcript) ?? (session && `@codex:${session}`);
  return where ? { where, session } : null;
}

// What an open list shows, in at most `max` lines, its "N earlier" and "N more" lines included.
// Every task while they fit. Past that, early on, the first lines and "N more"; further in, the
// current task and the next two, as many tasks above them as fit, and "N earlier" for the rest:
// the earlier ones by position, done or not (`earlier()` says which). `all`: the person asked for
// the whole list.
export function windowed(tasks, all = false, max = 8) {
  const n = tasks.length;
  if (all || n <= max) return { earlier: 0, shown: tasks, more: 0 };
  const at = tasks.findIndex((t) => t.status === "active" || t.status === "blocked");
  const cur = at < 0 ? tasks.findIndex((t) => t.status !== "done") : at;
  const here = cur < 0 ? n : cur;
  if (here + 3 <= max - 1) return { earlier: 0, shown: tasks.slice(0, max - 1), more: n - (max - 1) };
  const to = Math.min(n, here + 3);
  const from = to - (max - 1 - (to < n ? 1 : 0));
  return { earlier: from, shown: tasks.slice(from, to), more: n - to };
}

// The "N earlier" line: its text, and its tooltip, each task with its mark. Unfinished ones are
// counted in the text, so a fold never passes them off as done.
export function earlier(tasks) {
  const open = tasks.filter((t) => t.status !== "done").length;
  const mark = { done: "✓", active: "◐", blocked: "■", pending: "○" };
  return {
    text: open ? `${tasks.length} earlier, ${open} not done` : `${tasks.length} earlier`,
    tip: tasks.map((t) => `${mark[t.status] ?? "○"} ${t.text}`).join("\n"),
  };
}

// What a completed read does to the cached list. `before` is the previous stamp; `v` is
// `same`, `none`, or the collected scan with its parsed tasks. Returns `{ stamp, tasks, drop }`:
// the stamp to keep (null: forget it), the new list (null: none read), and whether the list
// shown so far goes. Nothing new appended keeps it; a log read whole with no list, or a list it
// can't read in another log than before (a new session in the same terminal), or an empty list,
// drops it.
export function nextState(before, v) {
  if (v === undefined || v === "same") return { stamp: before ?? null, tasks: null, drop: false };
  if (v === "none") return { stamp: null, tasks: null, drop: true };
  const appended = v.stamp.startsWith("+");
  const stamp = appended ? v.stamp.slice(1) : v.stamp;
  const path = (x) => x.split("|").slice(2).join("|");
  const samePath = typeof before === "string" && path(before) === path(stamp);
  // An empty list (every task deleted) replaces the one shown, even on an append.
  if (v.tasks && !v.tasks.length) return { stamp, tasks: null, drop: true };
  return { stamp, tasks: v.tasks, drop: !v.tasks && !appended && (!v.matched || !samePath) };
}

// How a task is drawn, by its own status and its agent's. A log keeps a task "in progress" when
// the agent was stopped in the middle of it: in progress is only drawn so while the agent works;
// while it needs you the task waits on you (blocked), and once it stopped the task is "stopped".
export function drawnStatus(task, agent) {
  if (task !== "active" || agent === "working") return task;
  return agent === "blocked" ? "blocked" : "stopped";
}

// The task the agent is on: the one in progress or blocked, else the next to do.
export function current(tasks) {
  return tasks.find((t) => t.status === "active" || t.status === "blocked") ?? tasks.find((t) => t.status === "pending") ?? null;
}

// Decode a non-truncated UTF-8 session file before trusting its ID. Hex keeps arbitrary JSON
// (including a partly written file, or pretty-printed JSON) from changing the output framing.
export const CLAUDE_SESSION_BYTES = 32 * 1024;
function claudeSession(hex) {
  if (!hex || hex.length > 2 * CLAUDE_SESSION_BYTES) return null;
  try { return safeId(JSON.parse(decodeURIComponent(hex.replace(/../g, "%$&")))?.sessionId); }
  catch { return null; }
}

// The script emits `key \t same`, `key \t none`, or
// `key \t <stamp> \t <next offset or -> \t <record bytes>`. Claude Code PID lookups also emit
// `key \t session \t <hex>` (empty if missing); distinguish those from a missing response.
export function readOutput(stdout, sessions) {
  const out = new Map();
  for (const raw of stdout.split("\n")) {
    if (!raw) continue;
    const a = raw.indexOf("\t");
    if (a < 0) continue;
    const key = raw.slice(0, a);
    const rest = raw.slice(a + 1);
    if (rest === "same" || rest === "none") { out.set(key, rest); continue; }
    if (rest.startsWith("session\t")) { sessions?.set(key, claudeSession(rest.slice(8))); continue; }
    const b = rest.indexOf("\t");
    const c = rest.indexOf("\t", b + 1);
    if (b < 0 || c < 0) continue;
    const next = rest.slice(b + 1, c);
    if (next === "-" || /^[1-9]\d*$/.test(next)) out.set(key, { stamp: rest.slice(0, b), next, line: rest.slice(c + 1) });
  }
  return out;
}
