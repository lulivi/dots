// Agent tasks: the task list each coding agent keeps (OMP's todos, Claude Code's tasks, Codex's
// plan), drawn under the agent's row. `TaskReader` reads them, `TaskView` draws them.
//
// Reading: every 4 s while the window shows, one `sh` run looks at the log of every agent on this
// computer whose log it can find (task-data.js, `locate`). The first read of a log takes its last
// lists, reading the file from its end (`tac`, or `tail -r` on macOS); after that only the
// complete lines appended since are read, while the bytes before them are unchanged. OMP's logs reach tens of MB. Agents on other machines show no
// tasks.
//
// Drawing: the agent you are looking at, and one that needs you, show their whole list (folded past
// 8 lines: task-data.js, `windowed`); another agent shows one line, the task it is on, while it
// works, and only its count, on its row, once it is done. The count on the row folds and unfolds
// the list by hand; that choice lasts until the mod reloads.
//
// This file is the same in mark-agents-unread and spaces-sidebar (docs/check-shared.py): the list
// reads and draws tasks in its own rows, the sidebar under its spaces' agents, never both at once.
// The Agent tasks switch (shared `powertools.features`, `agent_tasks`) turns both off: no reads,
// and no chip or rows.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, exec, home, window, checking, shared } from "herdr";
import { needsGit, sh } from "./sh.js";
import { isPowerShell, windowsTaskChildren } from "./task-processes.mjs";
import { KINDS, CLAUDE_SESSION_BYTES, kindOf, foregroundPid, locate, parse, nextState, readOutput, windowed, earlier, current, drawnStatus } from "./task-data.js";

const EVERY_MS = 4000;

// The Agent tasks switch in Power Tools Settings → Features. On unless set to false, so an install
// without the shared preferences shows tasks.
export const enabled = () => (shared("powertools.features") ?? {}).agent_tasks !== false;
// The home folder with forward slashes, as the script's globs want it on Windows too.
const homeDir = () => String(home() ?? "").replace(/\\/g, "/");

// The shell returns pages of matching records: newest first for snapshots, oldest first for
// Claude replay. `skip` is a byte offset in that filtered stream, with tabs ending records.
// A page can end inside a record, but not inside a UTF-8 character. The per-call byte budget
// leaves room for headers under exec's 8 MiB stdout limit, even with a full batch.
const PAGE_BYTES = 128 * 1024;
const BATCH_AGENTS = 32;
// The capped Claude session record (32 KiB, hex encoded) and its 128 KiB log page fit together
// for every agent under the batch's stdout limit.
// A log's stamp is `<end>|<sig>|<path>`: `end` is where its last complete line ends, found within
// the bytes counted (a line still being written, or one finished after the count, is read next
// time), and `sig` the checksum of the 64 bytes before `end`. Reuse an offset only for the same
// path and matching checksum. The stamp starts with `+` when only appended lines were read.
// A Claude Code session with task files prints them joined into a JSON array, stamped
// `t<checksum>||<folder>`; without them (Claude Code deletes them once all are done), every
// matching line of its transcript from the start, as the list is rebuilt from them all
// (task-data.js, `replayClaude`). After a replay, an append with no new task record doesn't
// require another one. The script uses shell tools from macOS, Linux or Git for Windows.
// Plain strings, not a template: the shell's ${...} would be read as JavaScript.
const SCRIPT = [
  "home=$1; po=$2; pc=$3; px=$4; shift 4; LC_ALL=C; export LC_ALL; NL=$(printf '\\n.'); NL=${NL%.}",
  "c=${CLAUDE_CONFIG_DIR:-$home/.claude}; x=${CODEX_HOME:-$home/.codex}",
  "if command -v tac >/dev/null 2>&1; then rev() { tac \"$@\"; }; else rev() { tail -r \"$@\"; }; fi",
  // Bytes [from, to) of $f; the checksum of the 64 before `n`.
  "range() { tail -c +$(($1 + 1)) \"$f\" | head -c $(($2 - $1)); }",
  "sig() { if [ \"$1\" -le 0 ]; then echo 0; else s=$(($1 - 64)); [ $s -lt 0 ] && s=0; range $s $1 | cksum | tr ' ' .; fi; }",
  "bytes() { stat -c %s -- \"$f\" 2>/dev/null || stat -f %z -- \"$f\"; }",
  `page() { awk -v skip="$skip" -v limit=${PAGE_BYTES} '
    {
      row = $0 "\\t"
      if (skip >= length(row)) { skip -= length(row); next }
      if (skip) { row = substr(row, skip + 1); skip = 0 }
      room = limit - sent
      if (length(row) > room) {
        while (room > 0 && substr(row, room + 1, 1) ~ /[\\200-\\277]/) room--
        row = substr(row, 1, room)
        more = 1
      }
      printf "%s", row
      sent += length(row)
      if (more) exit
    }
    END { printf "\\n%s", more ? sent : "-" }
  '; }`,
  "out() { n=${2##*\"$NL\"}; [ \"$n\" = - ] || n=$((skip + n)); printf '%s\\t%s\\t%s\\t%s\\n' \"$key\" \"$1\" \"$n\" \"${2%\"$NL\"*}\"; }",
  "scan() {",
  // The optional Codex hook atomically replaces the whole plan. The last 64 bytes
  // can be identical even when the first step changes, so stamp the whole file.
  '  if [ "$kind" = codex ] && [ -n "$plan" ] && [ -f "$plan" ]; then',
  '    s="p$(cksum < "$plan" | tr " " .)||$plan"',
  "    if [ \"$s\" = \"$prev\" ]; then printf '%s\\tsame\\n' \"$key\"; return; fi",
  '    p=$(page < "$plan")',
  '    [ "$s" = "p$(cksum < "$plan" | tr " " .)||$plan" ] && out "$s" "$p"',
  '    return',
  '  fi',
  "  case $kind in omp) pat=$po ;; claude) pat=$pc ;; *) pat=$px ;; esac",
  "  case $f in",
  "    @claude:*)",
  "      id=${f#@claude:}; d=\"$c/tasks/$id\"",
  "      if ls \"$d\"/*.json >/dev/null 2>&1; then",
  "        s=\"t$(cat \"$d\"/*.json | cksum | tr ' ' .)||$d\"",
  "        if [ \"$s\" = \"$prev\" ]; then printf '%s\\tsame\\n' \"$key\"; return; fi",
  "        line=\"[$(for j in \"$d\"/*.json; do tr -d '\\r\\n\\t' < \"$j\"; printf ','; done)\"",
  "        p=$(printf '%s]\\n' \"${line%,}\" | page)",
  // The files can change between the checksum and the read: stamp only a list read whole.
  "        [ \"$s\" = \"t$(cat \"$d\"/*.json | cksum | tr ' ' .)||$d\" ] && out \"$s\" \"$p\"; return",
  "      fi",
  "      f=$(ls \"$c\"/projects/*/\"$id\".jsonl 2>/dev/null | head -n 1); all=1 ;;",
  "    @codex:*) f=$(ls \"$x\"/sessions/*/*/*/rollout-*-\"${f#@codex:}\".jsonl 2>/dev/null | head -n 1) ;;",
  "  esac",
  "  if [ -z \"$f\" ] || [ ! -f \"$f\" ]; then printf '%s\\tnone\\n' \"$key\"; return; fi",
  "  size=$(bytes)",
  "  case $size in ''|*[!0-9]*) printf '%s\\tnone\\n' \"$key\"; return ;; esac",
  // Read on from the last end only while the bytes before it are as they were.
  "  was=${prev%%|*}; rest=${prev#*|}; inc=; from=0",
  "  case $was in ''|*[!0-9]*) ;; *) if [ \"${rest#*|}\" = \"$f\" ] && [ \"$was\" -le \"$size\" ] && [ \"$(sig \"$was\")\" = \"${rest%%|*}\" ]; then inc=1; from=$was; fi ;; esac",
  // The end of the last complete line among the bytes counted, not the file as it is now.
  "  end=$size",
  "  if [ \"$size\" -gt 0 ] && [ \"$(range $((size - 1)) \"$size\" | od -An -tx1 | tr -d ' \\n')\" != 0a ]; then",
  "    end=$((size - $(range \"$from\" \"$size\" | tail -n 1 | wc -c | tr -d ' ')))",
  "  fi",
  "  s=\"$end|$(sig \"$end\")|$f\"",
  "  if [ \"$s\" = \"$prev\" ]; then printf '%s\\tsame\\n' \"$key\"; return; fi",
  "  if [ -n \"$all\" ]; then",
  "    if [ \"$skip\" = 0 ] && [ -n \"$inc\" ] && ! range \"$from\" \"$end\" | grep -qF -- \"$pat\"; then out \"+$s\" \"${NL}-\"; return; fi",
  "    p=$(head -c \"$end\" \"$f\" | grep -F -- \"$pat\" | page)",
  "  elif [ -n \"$inc\" ]; then",
  "    s=+$s; p=$(range \"$from\" \"$end\" | rev | grep -F -- \"$pat\" | page)",
  "  elif [ \"$end\" = \"$size\" ]; then",
  "    p=$(rev \"$f\" | grep -F -- \"$pat\" | page)",
  "    [ \"$(bytes)\" = \"$size\" ] || return",
  "  else p=$(head -c \"$end\" \"$f\" | rev | grep -F -- \"$pat\" | page)",
  "  fi",
  "  out \"$s\" \"$p\"",
  "}",
  "while [ $# -ge 7 ]; do",
  "  key=$1; kind=$2; f=$3; prev=$4; plan=$5; skip=$6; pid=$7; all=; shift 7",
  "  scan",
  // Observe the PID record after the scan so a session switch during the read invalidates it.
  `  if [ -n "$pid" ]; then
    printf '%s\\tsession\\t' "$key"
    meta="$c/sessions/$pid.json"
    if [ -f "$meta" ]; then
      head -c ${CLAUDE_SESSION_BYTES + 1} -- "$meta" 2>/dev/null | od -An -v -tx1 | tr -d ' \\n'
    fi
    printf '\\n'
  fi`,
  "done",
].join("\n");

// Windows starts no program whose command line passes 32,767 characters: the agents are read in
// as many runs as keep each well under it.
const MAX_ARGS = 20000;

// Collect one complete Claude replay, or stop as soon as the newest readable snapshot is found.
// A continuation from a changed file must not be joined to the previous page.
function collect(w, page) {
  if (!w.page && (page === "same" || page === "none")) return page;
  if (typeof page !== "object" || (w.page && w.page.stamp !== page.stamp)) return undefined;
  w.page = page;
  if (w.kind === "claude") {
    if (page.line) (w.parts ??= []).push(page.line);
    if (page.next !== "-") return undefined;
    const line = w.parts?.join("").slice(0, -1) ?? "";
    return { stamp: page.stamp, tasks: parse(w.kind, line), matched: Boolean(line) };
  }
  const lines = w.tail ? w.tail + page.line : page.line;
  let from = 0;
  for (let to; (to = lines.indexOf("\t", from)) >= 0; from = to + 1) {
    w.matched = true;
    const tasks = parse(w.kind, lines.slice(from, to));
    if (tasks) return { stamp: page.stamp, tasks, matched: true };
  }
  w.tail = lines.slice(from);
  if (page.next === "-") return { stamp: page.stamp, tasks: null, matched: Boolean(w.matched) };
}

function work(binding, rebound = false) {
  const { address, kind, before, where, claudeId, session, pid } = binding;
  const plan = kind === "codex" && session ? `${homeDir()}/.cache/herdr-powertools/codex-plans/${pid}-${session}.json` : "";
  return { binding, kind, before, rebound, args: [address, kind, claudeId ? `@claude:${claudeId}` : where, before ?? "-", plan] };
}

export class TaskReader {
  constructor() {
    this.bindings = new Map(); // agent address -> current source, cursor and checklist
    this.children = new Map(); // validated agent children of Windows shells
    this.busy = false;
    this.gen = 0; // bumped by reset(): a read begun before it accepts nothing after
    this.wanted = () => true;
  }

  // From `init`: reads now and every 4 s, while the window shows, the switch is on and `wanted()`
  // says so. Not in a check.
  start(cx, wanted = () => true) {
    if (checking()) return;
    this.wanted = wanted;
    const tick = (cx) => {
      if (this.observe() && this.live()) this.poll(cx);
    };
    tick(cx);
    cx.timer.every(EVERY_MS, tick);
  }

  // Whether a read may go on: checked again before every command, so a read already running stops
  // once the switch is off, the window hides or the other mod draws the agents.
  live() {
    return enabled() && window()?.visible !== false && this.wanted();
  }

  // Off, it forgets what it read and invalidates a read in flight: turned on again, lists start
  // fresh. Called on every tick, every get() and every render, so a quick off and on is seen too.
  observe() {
    if (enabled()) return true;
    if (this.bindings.size || this.children.size || this.busy) this.reset();
    return false;
  }

  reset() {
    this.gen++;
    this.bindings.clear();
    this.children.clear();
  }

  get(address) {
    if (!this.observe()) return null;
    return this.bindings.get(address)?.tasks ?? null;
  }

  // Invalidate before invoking the shell and again on return: a label or foreground can change
  // while a read is in flight. Work holds the actual binding object, not just the address, so an
  // observed switch away and back also invalidates a read that began before the switch.
  sync(roots) {
    const terms = new Map(terminals().map((t) => [t.address, t]));
    const keep = new Set();
    let dropped = false;
    for (const { address, app, program } of agents()) {
      if (address.includes("/")) continue;
      const kind = kindOf(app || program?.key);
      if (!kind) continue;
      const t = terms.get(address);
      const root = foregroundPid(t?.foreground?.pid);
      if (!root) continue;
      const wrapped = kind !== "codex" && isPowerShell(t.foreground.name) && needsGit();
      const label = t.labels?.["powertools.tasks"];
      if (wrapped && (kind === "claude" || label)) roots?.add(root);
      const child = wrapped ? this.children.get(root) : null;
      if (wrapped && child?.kind !== kind) continue;
      const pid = child?.pid ?? root;
      const started = child?.started;
      const resolvePid = kind === "claude" ? String(pid) : "";
      const target = resolvePid ? { where: "", session: null } : locate(kind, label, pid, started);
      if (!target) continue;
      const { where, session } = target;
      keep.add(address);
      const old = this.bindings.get(address);
      if (old && old.kind === kind && old.root === root && old.pid === pid && old.started === started && old.where === where && old.session === session) continue;
      dropped ||= Boolean(old?.tasks);
      this.bindings.set(address, { address, kind, root, pid, started, resolvePid, where, session, claudeId: null });
    }
    for (const [address, binding] of this.bindings) {
      if (keep.has(address)) continue;
      dropped ||= Boolean(binding.tasks);
      this.bindings.delete(address);
    }
    return dropped;
  }

  poll(cx) {
    const roots = this.busy ? null : new Set();
    if (this.sync(roots)) cx.notify();
    if (this.busy || (!this.bindings.size && !roots.size)) return;
    this.busy = true;
    const gen = this.gen;
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        if (roots.size || this.children.size) {
          // A process lookup already running may finish; after a reset its answer is dropped.
          const children = roots.size ? await windowsTaskChildren(roots, exec) : new Map();
          if (gen !== this.gen) return;
          this.children = children;
          if (this.sync()) cx.notify();
        }
        const head = [homeDir(), KINDS.omp.needle, KINDS.claude.needle, KINDS.codex.needle];
        const runs = [];
        let batch = null, size = 0;
        for (const binding of this.bindings.values()) {
          const w = work(binding);
          // Leave room for a PID, continuation offset, and a newly discovered Claude session ID.
          const len = w.args.reduce((n, s) => n + s.length + 4, binding.resolvePid ? 192 : 16);
          if (!batch || batch.length >= BATCH_AGENTS || size + len > MAX_ARGS) { batch = []; runs.push(batch); size = 0; }
          batch.push(w);
          size += len;
        }
        for (const run of runs) {
          let pending = run;
          while (pending.length && gen === this.gen && this.live()) {
            const args = [];
            for (const w of pending) {
              if (this.bindings.get(w.binding.address) === w.binding) args.push(...w.args, w.page?.next ?? "0", w.binding.resolvePid);
            }
            if (!args.length) break;
            let result;
            try { result = await sh(["-c", SCRIPT, "sh", ...head, ...args], { timeout: 20000 }); }
            catch { /* no shell, or it timed out: retry next poll */ }
            if (gen !== this.gen) return;
            if (this.sync()) cx.notify();
            if (result?.code !== 0) break;
            const sessions = new Map();
            const out = readOutput(result.stdout, sessions);
            const more = [];
            for (const w of pending) {
              const b = w.binding;
              if (this.bindings.get(b.address) !== b) continue;
              if (b.resolvePid) {
                const id = sessions.get(b.address);
                if (id === undefined) continue;
                if (id !== b.claudeId) {
                  // Normally the batch reads the already validated session.
                  // On discovery/switch, discard that result and read the newly resolved session
                  // cold. A second switch in one batch is picked up on the next poll.
                  b.claudeId = id;
                  b.before = null;
                  if (b.tasks) { b.tasks = null; cx.notify(); }
                  if (!w.rebound && id) more.push(work(b, true));
                  continue;
                }
              }
              const prior = w.page;
              const read = collect(w, out.get(b.address));
              if (read === undefined) {
                if (w.page !== prior && w.page.next !== "-") more.push(w);
                continue;
              }
              const next = nextState(w.before, read);
              b.before = next.stamp;
              if (next.tasks) { b.tasks = next.tasks; changed = true; }
              else if (next.drop && b.tasks) { b.tasks = null; changed = true; }
            }
            pending = more;
          }
        }
      } finally {
        this.busy = false;
        if (changed) cx.notify();
      }
    });
  }
}

export class TaskView {
  constructor() {
    this.open = {}; // agent address -> shown (true) or folded (false), as clicked
    this.all = {}; // agent address -> the whole list asked for
  }

  isOpen(a, tasks) {
    return Boolean(tasks?.length) && (this.open[a.address] ?? (a.focused || a.status === "blocked"));
  }

  // On the agent's row: "2/5" and the fold chevron, or "✓ 3/3" once all are done.
  chip(t, a, tasks) {
    if (!tasks?.length) return null;
    const open = this.isOpen(a, tasks);
    const done = tasks.filter((x) => x.status === "done").length;
    const all = done === tasks.length;
    return h_flex()
      .id(`tasks-chip-${a.address}`)
      .h(18)
      .px(3)
      .gap(2)
      .rounded(4)
      .flex_none()
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${done} of ${tasks.length} tasks done. Click to ${open ? "fold" : "show"} them.`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.open[a.address] = !open;
        cx.notify();
      })
      .when(all, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(10).flex_none().text_color(t.ansi2)))
      .child(`${done}/${tasks.length}`)
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none());
  }

  glyph(t, status) {
    const slot = h_flex().w(12).flex_none().items_center().justify_center();
    if (status === "done") return slot.child(svg("mods/workspace-chrome/check.svg").size(11).text_color(t.ansi2));
    if (status === "active") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(10).text_color(t.working).spin(900));
    if (status === "blocked") return slot.child(div().size(7).rounded(2).bg(t.blocked));
    // Begun, and the agent stopped before it finished (drawnStatus).
    if (status === "stopped") return slot.child(svg("mods/workspace-chrome/x.svg").size(11).text_color(t.muted));
    return slot.child(div().size(9).rounded(2).border_1().border_color(t.dim));
  }

  // The rows under the agent's row. `indent`: where the row's icon starts; `hidden`: hide names
  // is on, and a task's words could tell what the work is.
  rows(t, a, tasks, { indent = 8, hidden = false } = {}) {
    if (!tasks?.length) return [];
    const say = (x) => (hidden ? `Task ${tasks.indexOf(x) + 1}` : x.text);
    if (!this.isOpen(a, tasks)) {
      const now = current(tasks);
      if (!now || a.status === "idle" || a.status === "done") return [];
      return [h_flex()
        .id(`tasks-now-${a.address}`)
        .h(20)
        .mt(-3)
        .pl(indent + 22)
        .pr(8)
        .gap(6)
        .flex_none()
        .items_center()
        .text_size(11.5)
        .text_color(t.muted)
        .child(this.glyph(t, drawnStatus(now.status, a.status)))
        .child(div().flex_1().min_w(0).truncate().child(say(now)))];
    }
    const view = windowed(tasks, this.all[a.address]);
    const line = (x) => {
      const st = drawnStatus(x.status, a.status);
      return h_flex()
        .h(22)
        .gap(7)
        .pr(8)
        .flex_none()
        .items_center()
        .text_size(12)
        .child(this.glyph(t, st))
        .child(div().flex_1().min_w(0).truncate()
          .text_color(st === "done" ? t.dim : st === "pending" || st === "stopped" ? t.muted : t.foreground)
          .when(st === "done", (el) => el.line_through())
          .child(say(x)));
    };
    const more = (id, text, tip) => h_flex()
      .id(`tasks-${id}-${a.address}`)
      .h(22)
      .gap(7)
      .pr(8)
      .flex_none()
      .items_center()
      .text_size(12)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.all[a.address] = !this.all[a.address];
        cx.notify();
      })
      .child(div().w(12).flex_none())
      .child(text);
    const folded = earlier(tasks.slice(0, view.earlier));
    return [v_flex()
      .id(`tasks-${a.address}`)
      .ml(indent + 7)
      .mb(4)
      .pl(8)
      .flex_none()
      .border_l(1)
      .border_color(t.border)
      .when(view.earlier > 0, (el) => el.child(more("earlier", folded.text, hidden ? null : folded.tip)))
      .children(view.shown.map(line))
      .when(view.more > 0, (el) => el.child(more("more", `${view.more} more`)))
      .when(Boolean(this.all[a.address]) && tasks.length > 8, (el) => el.child(more("less", "Show less")))];
  }
}
