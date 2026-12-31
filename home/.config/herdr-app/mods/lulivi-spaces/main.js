// The spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list (or under each space, below). Click to
// switch, right-click for its menu, drag to reorder.
//
// Modified from Herdr's `spaces` mod (version 0.1.16, Apache-2.0): see NOTICE at the repository root.
// A clone of Herdr's `spaces` with folders: named, foldable groups of spaces, which can hold folders
// of their own (model.js). Drag a space onto a folder or out of it, drag a folder to reorder it or onto
// another folder to put it inside, or use the
// right-click menus (menu.js) and the naming dialog (naming.js): this mod opens itself for both.
// The real space order follows the sidebar, so space.next and space.select:N do too.
// Keys can run `spaces-sidebar.new-folder`, `spaces-sidebar.fold-all` and `spaces-sidebar.unfold-all`.
// A space's menu also opens its local project (the repo's top folder, else where it is) in a desktop app.
// A space whose project has DDEV projects or Docker Compose stacks shows their state at the row's
// end, a button that starts or stops them (stacks.js); its menu does it one stack at a time. The
// avatar carries how many agent sessions the space has, in the color of the most urgent one (an idle
// one marked unread in mark-agents-unread counts as done).
// Drawn as Herdr 0.1.19's sheet-side spaces list: its heading (not its "Search or run" field, which only
// opened the palette: Cmd+Shift+P and the status bar do that),
// and the layout's Space marks option (a color dot, or the lettered square; letters without it).
// With the layout's Agents option on "spaces", each space's agents are listed under it (agents.js).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, agents, terminals, setAgentOrder, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, layoutOptions, props, home, nextCommand, notify, checking } from "herdr";
import * as C from "./controls.js";
import * as model from "./model.js";
import { needsGit, sh } from "./sh.js";
import * as opening from "./open.js";
import * as external from "./external-apps.js";
import * as stacks from "./stacks.js";
import Menu, { naming, openMenu } from "./menu.js";
import Appearance, { removeImport } from "./appearance.js";
import { EMOJI, folderMark, spaceTile, letterMark } from "./marks.js";
import Naming from "./naming.js";
import * as names from "./names.js";
import { PALETTE, DEFAULT_COLOR, lettersOn, markFill } from "./colors.js";
import { statsRow, statsSide, currentStats, STATS_KEY } from "./stats-row.js";
import { StatsScroll } from "./stats-scroll.js";
import { UnderSpaces, under, agentSnapshot, agentOrder } from "./agents.js";
import AgentMenu from "./agent-menu.js";
import { marks } from "./unread.js";
import { RANK, status } from "./agent-row.js";
import { PreviewHeader } from "./preview.js";

const MOD = "lulivi-spaces";
const machineOf = model.machineOf;
// The machine new folders go on when nothing else says: the shown space's.
const here = () => spaces().find((s) => s.active)?.machine ?? null;
// A closed space leaves the folders once its machine's layout has been readable this long:
// while a layout loads, its spaces aren't gone, only not listed yet.
const QUIET = 5000;
// Indent of a folder's rows, and the top of a folder's header that means "before it" to a dragged space.
const INDENT = 14;
const MARK_SIZE = 18, MARK_GAP = 9;
const WORKTREE_INSET = 17;
// Every mark at one depth shares both its center and the start of its label.
const markSlot = () => h_flex().relative().size(MARK_SIZE).flex_none().items_center().justify_center();
const BEFORE_ZONE = 8;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const sidebarWidth = () => find(layout(), "sidebar")?.size?.px ?? Infinity;

// The rail's » while the agents are under their spaces: the agents list, which draws it otherwise,
// is a 0 px block then. The same as `expandSidebar()` in mark-agents-unread: change both together.
const expanded = (width) => typeof width === "number" && width >= 160;
const widthKey = (name = shared("layout")) => JSON.stringify(["sidebar.width", name]);
function expandSidebar() {
  const root = layout();
  const sidebar = find(root, "sidebar");
  if (!sidebar) return;
  const source = root?.cloned_from?.name;
  const width = [sidebar.size?.px, shared(widthKey()), source ? shared(widthKey(source)) : null, shared("sidebar.width")].find(expanded) ?? 268;
  run("layout.resize", { id: "sidebar", px: width });
}

// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};

// Where each space is now: its first terminal's live folder (the first in pane order with one), else
// where it was made. One pass over the panes for all the spaces (sheet-side's `spaceLocations`), not
// one per space. `sp`, `ps`: spaces() and panes(), read once by the caller (each read copies the list).
// `locations`: space id -> { cwd, key }, the key `JSON [machine, cwd]` naming the place (git and stacks
// are kept by it); `spaceByTab`: tab id -> its space's id.
function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  const cwdBySpace = new Map();
  for (const p of ps) {
    const id = spaceByTab.get(p.tab);
    if (id !== undefined && p.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, p.cwd);
  }
  const locations = new Map();
  for (const s of sp) {
    const cwd = cwdBySpace.get(s.id) || s.folder;
    locations.set(s.id, { cwd, key: JSON.stringify([s.machine ?? null, cwd]) });
  }
  return { spaceByTab, locations };
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together. All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;
// The Git state switch (shared `powertools.features`, `space_git`, on unless false). Off: no Git reads
// and no repo watches; every place counts as no repo (see `noGit()`).
const gitEnabled = () => (shared("powertools.features") ?? {}).space_git !== false;
// Containers: each machine's stack lists and a project folder's stack files are polled at separate
// intervals while Herdr is in front (stacks.js).
const STACK_POLL = 15000;
const STACK_FIND = 300000;

// Read refs without scanning the worktree or waking the index watch. Stream
// paths straight from Git with NUL separators. Command substitution would
// eat trailing newlines in a folder's name.
const GIT_STATE = `export LC_ALL=C
git rev-parse --path-format=absolute --show-toplevel || exit 1
printf '\\0'
git rev-parse --path-format=absolute --git-common-dir || exit 1
printf '\\0'
git symbolic-ref -q HEAD || [ "$?" = 1 ] || exit 1
printf '\\0'
git rev-list --left-right --count 'HEAD...@{upstream}' || echo '0 0'`;

// Four sequential reads, each previously allowed 30 seconds. On a remote
// machine the core stops the whole process group. Herdr 0.1.21 only kills
// the direct child locally. Let timeout signal the group five seconds earlier.
// Use TERM first. Ubuntu's uutils 0.10 sends KILL only to the immediate child.
const GIT_SECONDS = 4 * 30;
const LOCAL_GIT = 'exec timeout --kill-after 2 "$1" sh -c "$2"';

async function gitState(cwd, on) {
  // Windows' timeout.exe waits for input. Use direct Git there, including
  // on remote Windows. WSL runs Linux commands.
  const remoteWindows = on && /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(cwd);
  if (!remoteWindows && !needsGit(on)) {
    try {
      if (on) return await sh(["-c", GIT_STATE], { cwd, on, timeout: GIT_SECONDS * 1000 });
      const r = await sh(["-c", LOCAL_GIT, "spaces-git", String(GIT_SECONDS), GIT_STATE],
        { cwd, on, timeout: (GIT_SECONDS + 5) * 1000 });
      // Missing or incompatible timeout utility. Never repeat a timed-out read.
      const unavailable = [125, 126, 127].includes(r.code) || (r.code === 1 && /^timeout:/.test(r.stderr));
      if (!unavailable) return r;
    } catch (e) {
      if (!/cannot (?:start|run) (?:(?:[a-z]:)?[\\/].*[\\/])?sh(?:\.exe)?:/i.test(String(e))) throw e;
    }
  }
  const git = (...args) => exec("git", args, { cwd, on });
  const top = await git("rev-parse", "--path-format=absolute", "--show-toplevel");
  if (top.code !== 0) return top;
  const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
  if (common.code !== 0) return common;
  const branch = await git("symbolic-ref", "-q", "HEAD");
  if (branch.code !== 0 && branch.code !== 1) return branch;
  const counts = await git("rev-list", "--left-right", "--count", "HEAD...@{upstream}");
  return { code: 0, stdout: [top.stdout, common.stdout, branch.stdout, counts.code === 0 ? counts.stdout : "0 0"].join("\0") };
}

// A mark set on another, with a 1 px ring in the row's color around it (the selected row's color is
// translucent: it goes over the sidebar's, so the ring hides what is under it).
function cutout(el, selected, t, radius) {
  const ring = div().rounded(radius).p(1).child(el);
  return div().rounded(radius).bg(t.chrome).child(selected ? ring.bg(t.selected) : ring);
}

// The agents' own mark for "Needs you" and "Done", at the right end of a cell of the rail. The dot
// stands in the middle of a slot of 14 px: 3 px of its empty side hang out of the cell, so it is beside
// a mark of 18 px.
function railStatus(t, state) {
  return div().absolute().right(state === "done" ? -3 : 0).child(status(t, { status: state }, true));
}

// What the color of a space's agent count says, in words. It says nothing when all are idle.
const URGENT = { blocked: "Needs you", done: "Done", working: "Working" };

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

// The spaces of `want` that a write from order `from` moves: not those that keep their order, and
// not new spaces at the end, since Herdr opens a new space last. Those stay only when the real
// order `have` ends with them in the sidebar's order: two spaces opened together can be drawn the
// other way round (the later one a worktree of the last repo). With no `from` (start), all.
function moving(from, want, have) {
  if (!from) return new Set(want);
  const kept = keptInOrder(from.filter((id) => want.includes(id)), want);
  const old = new Set(from);
  let end = want.length;
  while (end > 0 && !old.has(want[end - 1])) end--;
  const tail = want.slice(end);
  if (!tail.every((id, i) => id === have[have.length - tail.length + i])) end = want.length;
  return new Set(want.filter((id, k) => k < end && !kept.has(id)));
}

// The ids of `a` that keep their order in `b`: a longest common subsequence of the two.
function keptInOrder(a, b) {
  const len = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const kept = new Set();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { kept.add(a[i]); i++; j++; }
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return kept;
}

export default class Spaces extends View {
  init(_props, cx) {
    // Opened by itself as a popup or a dialog: the menu, the naming prompt.
    const p = props();
    if (p?.previewTerminal) {
      this.other = new PreviewHeader();
      this.other.init();
      return;
    }
    const Other = p?.appearance ? Appearance : p?.menu ? Menu : p?.naming ? Naming : p?.agentMenu ? AgentMenu : null;
    if (Other) {
      this.other = new Other();
      this.other.init(cx);
      return;
    }
    this.git = {}; // a place's key (spaceLocations) -> { name, branch, ahead, behind, repo, top, linked }, null: not a repo
    this.checked = {}; // place -> completion time, null during a read, absent if abandoned
    this.unsure = new Set(); // places' keys git couldn't answer for (a machine away)
    this.pending = new Set(); // places' keys to look at next
    this.checking = new Map(); // place being read -> has a visible tick passed since it started?
    this.gitChanged = false;
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its place's key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    this.gitOff = false; // Off was seen (a visible tick, a read, a watch or a queue) since the last On tick
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.drag = null; // what's pressed: { kind: "space" | "folder", id, fixed?, kids? }
    this.over = null; // where it would land: { on: "space" | "folder" | "end", id?, folder?, pos? }
    this.keys = {}; // space -> what its place is remembered by (projectKey)
    this.lastKey = {}; // space -> its key the last time its git was known
    this.lastAt = {}; // space -> its place's key at that time
    this.readySince = {}; // machine -> since when its layout has been readable
    this.unplaced = false; // a space is waiting for its git before it's put in the folders
    this.targets = new Map(); // machine ("" here) -> JSON of its space ids as last settled in the sidebar
    this.syncing = new Map(); // machine ("" here) -> { at, from }: a real-order write tried at `at`, from order `from`
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.statsScroll = new StatsScroll(this.scroll);
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false; // `hc machine ls` has answered once
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    this.resetStacks();
    this.hotFolder = null; // the folder whose header the pointer is on: its + shows
    this.agentsUnder = new UnderSpaces(); // the agents under their spaces (agents.js), when the layout says so
    // Background work: not in a check, which would run `hc` for real and leave the host calls,
    // timers and loop stranded. What the first draw needs is set above.
    if (checking()) return;
    model.importLegacy(spaces().map((s) => s.id));
    this.agentsUnder.start(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        this.command(await nextCommand());
        cx.notify();
      }
    });
    this.refreshMachines(cx);
    // Only while the window shows (as sheet-side): a hidden window has nothing to draw.
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    this.syncStacks(cx);
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => {
      if (window()?.visible) this.checkNew(cx);
      else if (!gitEnabled()) this.stopGit(); // switched off while hidden: no idle watch is kept
      else if (this.pending.size) this.refreshGit([], cx); // existing watches still fire while hidden
    });
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    if (gitEnabled()) {
      // Back on: every place is read again, which also starts its repo's watch.
      if (this.gitOff) [this.gitOff, this.git, this.checked] = [false, {}, {}];
      const due = this.due(now, sp, panes());
      if (due.size || this.pending.size) this.refreshGit(due, cx);
    } else if (this.noGit(sp, panes())) this.gitChanged = true;
    if (this.gitChanged || sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now) || this.unplaced) cx.notify();
    this.gitChanged = false;
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = {};
    const keys = new Set();
    const retained = new Set(); // at least one space stayed at this place
    for (const s of sp) {
      const loc = locations.get(s.id);
      at[s.id] = loc.key;
      if (loc.cwd) keys.add(loc.key);
      if (this.at[s.id] === loc.key) retained.add(loc.key);
    }
    for (const k of this.pending) if (!keys.has(k)) this.pending.delete(k);
    // Drop even an unfinished read when its last space leaves. A different
    // space can reopen the same folder before the old answer gets back.
    for (const k of Object.keys(this.checked)) if (!retained.has(k)) {
      // The command still occupies a slot until it returns.
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    for (const k of this.checking.keys()) this.checking.set(k, true);
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    // A move, an observed completion or a reconnect can request another
    // read while one is underway. A missing or old answer alone can't.
    const idle = k => !this.pending.has(k) && !this.checking.has(k);
    const due = new Set([...keys].filter((k) => !(k in this.checked) && !this.pending.has(k)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || space === undefined) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window()?.active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && idle(k) && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  // Off, seen by any tick (visible or hidden): cancel the repo watches, drop queued reads and forget
  // what was read, so a read under way drops its answer.
  stopGit() {
    this.gitOff = true;
    for (const pending of this.watching.values()) pending.cancel();
    this.watching.clear();
    this.pending.clear();
    this.unsure.clear();
    this.checked = {};
  }

  // Git state switched off, on each visible tick: cancel the repo watches, drop queued reads and
  // forget what was read, so a read still under way finds its place gone and drops its answer
  // (`check()`). Take each place as no repo (null), as for a folder outside Git, and keep `at`
  // current, so `arrange()` counts the places as known: the order settles, new spaces are placed at
  // once and a cd into a filed project still joins its folder, all by folder. Never leave a place
  // out of `git` while off: an unknown place holds placement back. Returns whether anything
  // changed, a space's place included, so a cd is filed without waiting for another redraw.
  noGit(sp, ps) {
    this.stopGit();
    const { locations } = spaceLocations(sp, ps);
    const before = this.at, at = {}, git = {};
    for (const s of sp) {
      const loc = locations.get(s.id);
      at[s.id] = loc.key;
      if (loc.cwd) git[loc.key] = null;
    }
    this.at = at;
    const moved = sp.some((s) => before[s.id] !== at[s.id]);
    const keys = Object.keys(git);
    if (!moved && keys.length === Object.keys(this.git).length && keys.every((k) => this.git[k] === null)) return false;
    this.git = git;
    return true;
  }

  // A space's project folder: its repo's top, else where it is. `loc`: its spaceLocations() entry.
  projectFolder(loc) {
    return this.git[loc.key]?.top ?? loc.cwd;
  }

  resetStacks() {
    this.stackTimer?.cancel();
    this.stackTimer = null;
    this.stackLists = {}; // machine ("" here) -> { ddev, compose, containers }: what runs there
    this.listAt = {}; // machine -> when they were last asked
    this.listing = new Set(); // machines being asked now
    this.stackFiles = {}; // the key of a project folder -> { at, found }
    this.finding = new Set(); // those being looked in now
    this.stackMap = {}; // space -> its stacks, as last drawn
    this.acting = {}; // stack id -> "starting" | "stopping", while that runs
    this.hot = null; // "<space>:<stack|dev>": the stack button the pointer is on
  }

  // A result can be the first callback to see Off, before a redraw or timer tick.
  // Retire that entire scan, but never clear the next scan's busy entries.
  currentStacks(timer) {
    if (!timer || timer !== this.stackTimer) return false;
    if (stacks.enabled()) return true;
    this.resetStacks();
    return false;
  }

  syncStacks(cx) {
    if (!stacks.enabled()) {
      if (this.stackTimer) this.resetStacks();
    } else if (!this.stackTimer) {
      this.stackTimer = cx.timer.every(2000, cx => this.pollStacks(cx));
      this.pollStacks(cx, true);
    }
  }

  // Asks each shown machine what runs there, and looks in project folders not looked in lately.
  // Only while Herdr is in front, unless `force` (at start, after a start or a stop).
  pollStacks(cx, force = false) {
    if (!stacks.enabled()) return this.resetStacks();
    if (!force && !window()?.active) return;
    const timer = this.stackTimer;
    const current = () => this.currentStacks(timer);
    const now = Date.now(), sp = spaces(), on = new Set();
    const { locations } = spaceLocations(sp, panes());
    for (const s of sp) {
      const m = s.machine ?? null;
      if (!this.shown.has(s.id) || this.folded.has(m)) continue;
      on.add(m);
      const folder = this.projectFolder(locations.get(s.id));
      if (!folder || stacks.tooWide(folder, m ? "/home" : home())) continue;
      const k = JSON.stringify([m, folder]);
      if (this.finding.has(k) || now - (this.stackFiles[k]?.at ?? 0) < STACK_FIND) continue;
      this.finding.add(k);
      cx.spawn(async (cx) => {
        const found = await stacks.found(folder, m);
        if (!current()) return;
        // Couldn't look (a machine away): keep what was found, and look again next time.
        if (found) this.stackFiles[k] = { at: Date.now(), found };
        this.finding.delete(k);
        cx.notify();
      });
    }
    for (const m of on) {
      const k = m ?? "";
      if (this.listing.has(k) || (!force && now - (this.listAt[k] ?? 0) < STACK_POLL)) continue;
      this.listing.add(k);
      this.listAt[k] = now;
      cx.spawn(async (cx) => {
        const result = await stacks.lists(m, (summary) => {
          this.stackLists[k] = summary;
          cx.notify();
        }, current);
        if (!current()) return;
        this.stackLists[k] = result;
        this.listAt[k] = Date.now();
        this.listing.delete(k);
        cx.notify();
      });
    }
  }

  // A space's stacks, from what its machine and its folder said.
  stacksOf(w, folder) {
    const m = w.machine ?? null;
    if (!folder) return [];
    const files = this.stackFiles[JSON.stringify([m, folder])]?.found;
    return stacks.stacksFor(folder, m ? "/home" : home(), this.stackLists[m ?? ""], files);
  }

  // Starts or stops stacks on a machine, one after another, and asks again what runs when done.
  runStacks(op, list, on, cx) {
    const timer = this.stackTimer;
    if (!timer || !stacks.enabled()) return;
    const todo = list.filter((s) => !this.acting[s.id]);
    if (!todo.length) return;
    for (const s of todo) this.acting[s.id] = op === "start" ? "starting" : "stopping";
    cx.notify();
    cx.spawn(async (cx) => {
      for (const s of todo) {
        const done = await stacks.act(op, s, on);
        if (!this.currentStacks(timer)) return;
        delete this.acting[s.id];
        if (done.error) notify({ title: `Couldn't ${op} ${names.stack(s)}`, body: done.error, level: "error" });
        this.listAt[on ?? ""] = 0;
        // Brought up for the first time: its compose stack has a name now.
        if (s.kind === "compose" && !s.project) for (const k of Object.keys(this.stackFiles)) if (JSON.parse(k)[0] === on) this.stackFiles[k].at = 0;
        this.pollStacks(cx, true);
        cx.notify();
      }
    });
  }

  // A local space's project, for the app actions offered by its menu.
  project(w, g) {
    const folder = g?.top ?? spaceLocations([w], panes()).locations.get(w.id).cwd;
    return folder && !w.machine ? { path: folder, dir: true, on: null } : null;
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
          this.machinesLoaded = true;
          // Connected again (another copy or Herdr's own sidebar may have re-paired it): its
          // reconnect record has served, unless a reconnect of this copy's is still running.
          let repaired = false;
          for (const machine of this.machines) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // Fill free slots without waiting for the slowest place. A change during
  // a read stays pending until that particular place is free again.
  refreshGit(keys, cx) {
    // Off: a watch that fired or a read that finished queues nothing more.
    if (!gitEnabled()) {
      this.gitOff = true;
      this.pending.clear();
      return;
    }
    for (const k of keys) this.pending.add(k);
    for (const key of this.pending) {
      if (this.checking.size >= AT_ONCE) break;
      if (this.checking.has(key)) continue;
      this.pending.delete(key);
      this.checking.set(key, false);
      cx.spawn(async (cx) => {
        try { await this.check(key, cx); }
        finally {
          this.checking.delete(key);
          if (key in this.checked) {
            this.checked[key] = Date.now();
            this.gitChanged = true;
          }
          if (this.pending.size) this.refreshGit([], cx);
          // Show partial results on the next tick and the last result at once.
          if (!this.checking.size && this.gitChanged) {
            this.gitChanged = false;
            cx.notify();
          }
        }
      });
    }
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    const first = !(key in this.checked);
    this.checked[key] = null;
    try {
      const r = await gitState(cwd, on);
      if (!(key in this.checked)) return;
      // The switch went off meanwhile, maybe while hidden (no `noGit()` tick yet): record nothing,
      // start no watch, and leave the place unread so that switching back on reads it again.
      if (!gitEnabled()) {
        this.gitOff = true;
        delete this.checked[key];
        return;
      }
      this.unsure.delete(key);
      if (r.code !== 0) {
        // Only Git's own "no" is remembered as no repo.
        if (!/not a git repository/i.test(r.stderr)) throw new Error(r.stderr);
        // A negative gets neither a watch nor a fallback poll. Confirm a
        // delayed first negative once before filing spaces by directory.
        if (first && this.checking.get(key)) {
          this.pending.add(key);
          return;
        }
        this.git[key] = null;
        return;
      }
      const fields = r.stdout.split("\0");
      const [top, repo, head, counts] = fields.map(field => field.replace(/\n$/, ""));
      if (fields.length !== 4 || !top || !repo || !/^\d+\s+\d+$/.test(counts)) throw new Error("Incomplete Git state");
      const branch = head ? head.replace(/^refs\/heads\//, "") : "(detached)";
      const [ahead, behind] = counts.split(/\s+/).map(Number);
      this.git[key] = { name: repoName(repo), branch, ahead, behind, repo: JSON.stringify([on, repo]), top, linked: repo !== `${top}/.git` };
      if (!on) this.watch(repo, cx);
    } catch {
      if (!(key in this.checked)) return;
      if (!gitEnabled()) {
        this.gitOff = true;
        delete this.checked[key];
        return;
      }
      // Keep any previous answer. A failed first read leaves the project
      // unknown until a retry succeeds, including while that retry runs.
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          if (!gitEnabled()) {
            this.gitOff = true;
            break;
          }
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          // A completion noticed before the worker starts can share this read.
          for (const key of keys) this.pending.add(key);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  // The menus are this mod again, as a popup (menu.js). A popup is as tall as its items; height is only the most.
  menu(kind, target = {}) {
    openMenu(kind, target, this.keys);
  }

  // Key commands, e.g. "cmd-shift-n": "spaces-sidebar.new-folder" in keys.json.
  command(name) {
    if (name === "new-folder") naming({ title: "New folder", on: here() });
    else if (name === "fold-all" || name === "unfold-all") this.change((m) => model.folders(m).forEach((f) => model.setFolded(m, f.id, name === "fold-all")));
  }

  change(fn) {
    const m = model.load();
    fn(m);
    model.save(m);
  }

  // What a space's place in the folders is remembered by: its repo, else its folder; nothing at home.
  // `loc`: its spaceLocations() entry.
  projectKey(w, loc) {
    const k = loc.key;
    const g = this.git[k];
    if (g) return `repo:${g.repo}`;
    const dir = (loc.cwd ?? "").replace(/\/+$/, "");
    if (!dir || (!w.named && w.name === "~") || (!w.machine && dir === home().replace(/\/+$/, ""))) return null;
    return `dir:${k}`;
  }

  orderingDue(now) {
    if (!this.syncing) return false;
    for (const [mk, { at }] of this.syncing) {
      if (now - at >= 1000 && machines().some((m) => (m.name ?? "") === mk && m.layout === "ready")) return true;
    }
    return false;
  }

  // The sidebar top to bottom, from the folders' model: [{ r, kids }] for a space and the worktree
  // spaces under it, [{ f, members }] for a folder. Brings the model up to date with the spaces there
  // are, and the real space order in line with it.
  arrange() {
    const sp = spaces(), now = Date.now();
    const { locations } = spaceLocations(sp, panes());
    const loc = (w) => locations.get(w.id);
    // A render can see a new space or a cd before the timer does. Never
    // file it using a result left by a previous occupant of the folder.
    const list = sp.map((w, i) => {
      const { key } = loc(w);
      const current = this.at[w.id] === key;
      const known = current && key in this.git;
      const failed = current && !known && this.unsure.has(key);
      if (!this.shown.has(w.id) && (known || failed || now - (this.born[w.id] ??= now) > 1500)) this.shown.add(w.id);
      return { w, i, known, failed, g: known ? this.git[key] : null };
    });
    const byId = new Map(list.map((r) => [r.w.id, r]));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => Boolean(r.g?.linked && mains.has(r.g.repo));
    const keys = {};
    for (const r of list) keys[r.w.id] = r.known ? this.projectKey(r.w, loc(r.w)) : null;
    this.keys = keys;
    this.stackMap = {};
    if (this.stackTimer && stacks.enabled()) {
      for (const r of list) this.stackMap[r.w.id] = this.stacksOf(r.w, r.g?.top ?? loc(r.w).cwd);
    }

    const m = model.load();
    // New spaces, once their git is known (or isn't coming): next to their repo's space, else where
    // their project was filed, else last.
    this.unplaced = false;
    for (const r of list) {
      if (model.has(m, r.w.id) || r.failed) continue;
      if (!r.known) {
        if (now - (this.born[r.w.id] ??= now) <= 1500) {
          this.unplaced = true;
          continue;
        }
        // Show the row after 1.5 s, but let a pending discovery choose its
        // folder. Once filed, a space never moves on its own.
        if (loc(r.w).cwd) continue;
      }
      const main = nested(r) ? list.find((o) => o.g && !o.g.linked && o.g.repo === r.g.repo && model.has(m, o.w.id)) : null;
      if (!main || !model.moveSpace(m, r.w.id, { folder: model.folderOf(m, main.w.id)?.id ?? null, after: main.w.id })) model.admit(m, r.w.id, keys[r.w.id]);
    }
    // A loose space that went into a filed project (a cd) joins that project's folder. Only a change
    // seen while this runs counts: after a restart, spaces stay where they were left. And only when
    // the space's folder changed: the Git state switch, or a folder becoming a repo, changes what
    // names the project without a cd, and must not undo a move the person made. The switch changes
    // every key from one naming to the other, so after it flips the sidebar starts over as after a
    // restart: a key recorded under the other naming is never compared with a new one.
    const off = this.gitOff === true; // as the last tick applied it
    const flipped = this.placedOff !== undefined && this.placedOff !== off;
    this.placedOff = off;
    const last = {}, lastAt = {};
    const wasKey = flipped ? {} : this.lastKey, wasAt = flipped ? {} : this.lastAt ?? {};
    for (const r of list) {
      const id = r.w.id, before = wasKey[id], where = loc(r.w).key;
      last[id] = r.known ? keys[id] : before;
      lastAt[id] = r.known ? where : wasAt[id];
      if (!r.known || before === undefined || !keys[id] || keys[id] === before) continue;
      if (wasAt[id] === where) continue;
      const f = model.folder(m, m.projects[keys[id]]);
      if (f && m.root.includes(id) && !nested(r)) model.moveSpace(m, id, { folder: f.id });
    }
    this.lastKey = last;
    this.lastAt = lastAt;
    // A filed space keeps its project remembered there, also when what names the project changes
    // (its folder becomes a repo).
    for (const f of model.folders(m)) for (const id of f.spaces) {
      const r = byId.get(id);
      if (r?.known && keys[id]) m.projects[keys[id]] ??= f.id;
    }
    // Closed spaces leave, once it's sure they're closed and not just unlisted while a layout loads.
    for (const k of machines()) {
      if (k.layout === "ready") this.readySince[k.name ?? ""] ??= now;
      else delete this.readySince[k.name ?? ""];
    }
    const live = new Set(sp.map((w) => w.id));
    const listed = new Set(sp.map((w) => w.machine ?? ""));
    model.prune(m, (id) => {
      const on = machineOf(id) ?? "";
      return !live.has(id) && listed.has(on) && now - (this.readySince[on] ?? Infinity) > QUIET;
    });
    model.save(m);

    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    const node = (id) => {
      const r = byId.get(id);
      if (!r || nested(r)) return null;
      let kids = [];
      if (r.g && !r.g.linked && !placed.has(r.g.repo)) {
        placed.add(r.g.repo);
        kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      }
      return { r, kids };
    };
    this.tree = m;
    // A folder's subfolders come before its spaces, as they are drawn (worktrees go under the first of
    // their repo's spaces drawn).
    const build = (f) => ({ f, subs: model.subfolders(m, f.id).map(build), members: f.spaces.map(node).filter(Boolean) });
    const top = [];
    for (const e of m.root) {
      if (typeof e === "string") {
        const n = node(e);
        if (n) top.push(n);
      } else if (model.parentOf(m, e.id) === null) top.push(build(e));
    }
    // Still waiting for their git: last meanwhile.
    for (const r of list) {
      const n = model.has(m, r.w.id) ? null : node(r.w.id);
      if (n) top.push(n);
    }

    // The real order: the sidebar's, within each machine's block. Write a machine's order only when
    // this screen's own order for it changes, never because the real order changed (e.g. another
    // screen writing): each screen keeps its own "space.folders", so reacting to real-order changes
    // would loop. And write only what changed in this sidebar: the spaces that moved between its
    // last order and the new one (a new space placed before older ones, a cd under a repo or into a
    // folder, a drag) go right after the space above them, and the rest of the real order stays. A
    // closed space or a new one at the end (Herdr opens it last) moves nothing. With one screen the real
    // order is its last order, so this gives the sidebar's order exactly; with two, a change on one
    // screen no longer rewrites the other's whole arrangement (and one another screen wrote before it
    // quit stays until this screen starts again). On start there is no last order, so
    // the whole block is written. A move refused because that machine's layout was not ready is
    // retried once after 1 s; a write that later loses a sync conflict is not retried (the other
    // screen's layout wins).
    const spread = (e) => (e.f ? [...e.subs.flatMap(spread), ...e.members.flatMap(spread)] : [e.r, ...e.kids]);
    const flat = top.flatMap(spread);
    const emitted = new Set(flat.map((r) => r.w.id));
    for (const r of list) if (!emitted.has(r.w.id)) flat.push(r);
    // The order this screen draws, folded folders included: the agents' order follows it. `grouped()`
    // draws this computer's spaces first, then each other machine's, by name (a stable sort keeps
    // each machine's own order).
    const on = (r) => r.w.machine ?? "";
    this.drawnOrder = [...flat].sort((a, b) => (on(a) === on(b) ? 0 : !on(a) ? -1 : !on(b) ? 1 : on(a) < on(b) ? -1 : 1)).map((r) => r.w.id);
    this.targets ??= new Map();
    this.syncing ??= new Map();
    const readySet = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name ?? ""));
    const blocks = [...new Set(sp.map((w) => w.machine ?? null))];
    const blockSet = new Set(blocks.map((on) => on ?? ""));
    for (const mk of this.syncing.keys()) if (!blockSet.has(mk) && readySet.has(mk)) this.syncing.delete(mk);
    const runFrom = new Map(); // machine -> the order the write is from (null: write the whole block)
    for (const on of blocks) {
      const mk = on ?? "";
      const own = list.filter((r) => (r.w.machine ?? null) === on);
      const have = own.map((r) => r.w.id);
      const want = flat.filter((r) => (r.w.machine ?? null) === on).map((r) => r.w.id);
      // A failed first check can leave a space at the end for a minute or
      // longer. Keep the machine's order usable without saving a guess.
      const settled = readySet.has(mk) && own.every((r) => r.failed || (model.has(m, r.w.id) && (!loc(r.w).cwd || r.known)));
      const last = this.targets.get(mk);
      let changed = false;
      if (settled) {
        const wantKey = JSON.stringify(want);
        if (wantKey !== last) {
          this.targets.set(mk, wantKey);
          changed = true;
        }
      }
      // A write has landed when what it moves sits right after the space above it here (the block's
      // start for the first): the rest may differ, written by another screen.
      const landed = (from) => {
        const moved = moving(from, want, have);
        return want.every((id, k) => !moved.has(id) || have.indexOf(id) === (k > 0 ? have.indexOf(want[k - 1]) + 1 : 0));
      };
      const pending = this.syncing.get(mk);
      if (changed) {
        const from = last ? JSON.parse(last) : null;
        if (!landed(from)) {
          this.syncing.set(mk, { at: now, from });
          runFrom.set(on, from);
        } else this.syncing.delete(mk);
      } else if (pending && landed(pending.from)) {
        this.syncing.delete(mk);
      } else if (settled && pending && now - pending.at >= 1000) {
        this.syncing.delete(mk);
        runFrom.set(on, pending.from);
      }
    }
    // Simulate the batch so later indexes include earlier moves.
    const order = sp.map((w) => w.id);
    for (const [on, from] of runFrom) {
      const want = flat.filter((r) => (r.w.machine ?? null) === on).map((r) => r.w.id);
      const moved = moving(from, want, order.filter((x) => (byId.get(x).w.machine ?? null) === on));
      for (let k = 0; k < want.length; k++) {
        const id = want[k];
        if (!moved.has(id)) continue;
        const was = order.indexOf(id);
        order.splice(was, 1);
        const at = k > 0 ? order.indexOf(want[k - 1]) + 1 : order.findIndex((x) => (byId.get(x).w.machine ?? null) === on);
        order.splice(at < 0 ? was : at, 0, id);
        if (at >= 0 && at !== was) run("space.move", { id, index: at + 1 });
      }
    }
    return top;
  }

  // One machine's part of the sidebar (`only`; all of it when there is one machine): its loose
  // spaces, and its own folders, each folder's subfolders indented under it before its spaces.
  // With one machine, that is this computer's folders.
  // Returns [{ el, reveal }]: `reveal` marks what to bring into view for the active space.
  section(top, t, collapsed, only) {
    const mine = (n) => this.shown.has(n.r.w.id) && (only === undefined || (n.r.w.machine ?? null) === only);
    const out = [];
    // `closes`: the folders whose last row this block's last row is.
    const block = (n, f, depth, closes) => {
      const kids = n.kids.filter((k) => this.shown.has(k.w.id));
      const rows = [{ ...n.r, tree: null }, ...kids.map((k, j) => ({ ...k, tree: j === kids.length - 1 ? "└─" : "├─" }))];
      rows.forEach((r, j) => {
        const last = j === rows.length - 1;
        // Its agents (agents.js): lined up with the name, after the mark (or a worktree's branch icon).
        const below = this.showAgents && !collapsed ? this.agentsUnder.rows(t, r.w.id, 8 + INDENT * depth + (r.tree ? WORKTREE_INSET : 0) + MARK_SIZE + MARK_GAP) : [];
        const ends = last && !below.length;
        const at = { node: n.r.w.id, kids: n.kids.map((k) => k.w.id), folder: f?.id ?? null, depth, first: j === 0, last: ends, closes: ends ? closes : [] };
        out.push({ el: collapsed ? this.compact(r, t) : this.row(r, t, at), reveal: r.w.active });
        below.forEach((el, k) => {
          const end = last && k === below.length - 1;
          out.push({ el: this.underRow(el, r.w, { ...at, first: false, last: end, closes: end ? closes : [] }, t, `${r.w.id}-${k}`), reveal: false });
        });
      });
    };
    // Every space a folder holds, its subfolders' too: what a folded folder speaks for.
    const inside = (e) => [...e.subs.flatMap(inside), ...e.members.filter(mine).flatMap((n) => [n.r.w, ...n.kids.map((k) => k.w)])];
    const folder = (e, depth, closes) => {
      const members = e.members.filter(mine);
      const all = inside(e);
      out.push({ el: this.folderRow(e.f, all, t, collapsed, depth), reveal: e.f.folded && all.some((w) => w.active) });
      if (e.f.folded) return;
      if (!members.length && !e.subs.length) {
        if (!collapsed) out.push({ el: this.emptyRow(e.f, t, depth), reveal: false });
        return;
      }
      const shut = [e.f.id, ...closes];
      e.subs.forEach((s, j) => folder(s, depth + 1, !members.length && j === e.subs.length - 1 ? shut : []));
      members.forEach((n, j) => block(n, e.f, depth + 1, j === members.length - 1 ? shut : []));
    };
    for (const e of top) {
      if (!e.f) {
        if (mine(e)) block(e, null, 0, []);
        continue;
      }
      if (e.f.on === (only ?? null)) folder(e, 0, []);
    }
    return out;
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const top = this.arrange();
    // Hide names: the folders' made-up names, distinct among them (names.js).
    const every = (e) => (e.f ? [e.f, ...e.subs.flatMap(every)] : []);
    this.fakeFolders = names.hidden() ? names.folderNames(top.flatMap(every)) : null;
    const remote = [...new Set([...spaces().filter(s => this.shown.has(s.id)).map(s => s.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    // Machine Stats: a row under each machine header, from what the machine-stats package publishes.
    // None in the rail, with the Machine Stats switch off, or before a machine's first read
    // (so without the package, nothing shows).
    const showStats = !collapsed && (shared("powertools.features") ?? layoutOptions()).machine_stats !== false;
    // Not an old sample (stats-row.js, currentStats).
    const sample = m => (showStats ? currentStats(shared(STATS_KEY), m) : null);
    const drawStats = (s, machine, hideBars) => statsRow(s, t, {
      machine, id: machine ?? "local", namesHidden: names.hidden(), mod: MOD, hideBars,
    });
    const narrow = this.width < (remote.length ? 230 : 200);
    const side = s => statsSide(s, t, { mod: MOD, wrap: narrow });
    // Keep the name and controls legible when the readings need their own line.
    const extra = figures => h_flex().flex_none().px(8).items_center().child(figures);
    // With only this computer, power and temperature stand on the Spaces heading.
    this.headSide = null;
    if (!remote.length) {
      const rows = this.section(top, t, collapsed);
      if (loading(null) && !rows.length) rows.push({ el: loadingRow(null) });
      const stats = sample(null);
      const figures = side(stats);
      if (!narrow) this.headSide = figures;
      const header = figures && narrow ? [extra(figures)] : [];
      return this.statsScroll.layout([{ machine: null, header, stats, rows }], drawStats);
    }
    const sections = [null, ...remote].map((m) => {
      const mine = this.section(top, t, collapsed, m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      // Hide names: what is drawn of the machine (the Copy button still copies the real command).
      const shownM = names.machine(m);
      const shownLogin = login && `hc machine login ${shownM}`;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const stats = connected && !rebuilt && !login ? sample(m) : null;
      const figures = side(stats);
      const head = h_flex().id(`machine-${m ?? "local"}`).on_mouse_down("right", () => this.menu("root", { machine: m })).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${shownM} needs a login: run ${shownLogin}. Click for Copy.` : m ? `${shownM} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(shownM ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().when(Boolean(repair?.error), el => el.text_color(t.ansi1)).child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.ansi1 : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(Boolean(figures) && !narrow, el => el.child(figures))
          .when(connected, el => el.child(h_flex().id(`machine-add-${m ?? "local"}`).w(14).h(18).flex_none().items_center().justify_center().rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).tooltip(`New space on ${shownM ?? "this computer"}`).child(svg("mods/workspace-chrome/plus.svg").size(12).flex_none())))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${shownM ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) return { machine: m, header: [head], rows: [] };
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(shownLogin).text_size(11).text_color(t.muted).child(shownLogin))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const rows = guidance.map(el => ({ el }));
      if (!folded) rows.push(...(mine.length ? mine : [{ el: loading(m) ? loadingRow(m) : cell(empty) }]));
      return { machine: m, header: figures && narrow ? [head, extra(figures)] : [cell(head)], stats, rows };
    });
    return this.statsScroll.layout(sections, drawStats);
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  // Its tooltip (as sheet-side's) says it all: the repo, the branch and how far ahead and behind.
  gitTail(g, tree, name, t, id, compact = false) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    // Hide names: decided on the real names, drawn made up.
    const where = [repo && names.repo(repo), branch && names.branch(branch)].filter(Boolean).join(" \u00b7 ");
    const counts = [g.ahead > 0 ? `\u2191${g.ahead}` : "", g.behind > 0 ? `\u2193${g.behind}` : ""].filter(Boolean).join(" ");
    const full = [`${names.repo(g.name)} \u00b7 ${names.branch(raw)}`, counts].filter(Boolean).join(" ");
    return h_flex()
      .flex_auto()
      .min_w(where && !compact ? SIDE_MIN : 0)
      .when(compact, el => el.overflow_hidden())
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      // Only what is drawn carries the tooltip, not the empty room before it.
      .when(Boolean(where || counts), (el) => el.child(h_flex()
        .id(`git-${id}`)
        .min_w(0)
        .gap(5)
        .items_center()
        .tooltip(full)
        .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
        .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.muted).child(`\u2191${g.ahead}`)))
        .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.muted).child(`\u2193${g.behind}`)))));
  }

  // Where a drop would land: a line on a row's top or bottom edge.
  line(t, edge, inset) {
    const el = div().absolute().left(inset).right(0).h(2).rounded(1).bg(t.accent);
    return edge === "top" ? el.top(0) : el.bottom(0);
  }

  aim(next, cx) {
    if (JSON.stringify(next) === JSON.stringify(this.over)) return;
    this.over = next;
    cx.notify();
  }

  // The button went up on a row: a drop where the drag was aimed, else a click on what was pressed.
  release(cx, click) {
    const d = this.drag, o = this.over;
    this.drag = null;
    this.over = null;
    if (d && o) this.drop(d, o);
    else if (d && click) click(d);
    cx.notify();
  }

  drop(d, o) {
    this.change((m) => {
      if (d.kind === "folder") model.moveFolder(m, d.id, o.on === "end" ? {} : o.pos === "into" ? { into: o.id } : { [o.pos]: o.id });
      else {
        const dest = o.on === "end" ? { folder: null }
          : o.on === "space" ? { folder: o.folder, [o.pos]: o.id }
          : o.pos === "into" ? { folder: o.id, start: true }
          : { folder: null, [o.pos]: o.id };
        model.file(m, d.id, dest, { kids: d.kids, keys: this.keys });
      }
    });
  }

  // The folder header's +: a new space in that machine's home folder, filed straight into the folder.
  // Through `herdr-app do`, which says the new space's id (`run()` says nothing), so the space filed is
  // the one made here, not whichever new space shows up next. The folder unfolds so it is seen.
  newSpaceIn(f, cx) {
    this.change((m) => model.setFolded(m, f.id, false));
    cx.spawn(async (cx) => {
      try {
        const on = f.on ?? null;
        const dir = on
          ? (await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 15000 })).stdout.trim()
          : home();
        if (!dir) throw new Error(`no home folder on ${on}`);
        const r = await exec("herdr-app", ["do", "space.new", "--folder", dir, "--machine", on ?? ""], { timeout: 30000 });
        let said = null;
        try { said = JSON.parse(r.stdout); } catch {}
        if (!said?.space) throw new Error(said?.error || r.stderr.trim() || "no space was made");
        // A space on another machine is known by "<machine>/<id>" here.
        const id = on && model.machineOf(said.space) === null ? `${on}/${said.space}` : said.space;
        this.change((m) => model.moveSpace(m, id, { folder: f.id }));
      } catch (e) {
        notify({ title: "New space failed", body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  // A folder's header: click folds, drag reorders it, a space dropped on it goes in (on a top-level
  // folder's top edge: before it), and so does a folder dropped on its lower part. Folded, it speaks
  // for its spaces and its subfolders': how many, and a warning when one needs you.
  // Hovered (and nothing dragged), a + makes a new space in it. `depth`: 0 at the top.
  folderRow(f, inside, t, collapsed, depth = 0) {
    const style = this.folderStyles?.[f.id];
    const indent = INDENT * depth;
    const d = this.drag, o = this.over;
    const aimed = o?.on === "folder" && o.id === f.id;
    const into = aimed && o.pos === "into";
    const urgent = f.folded ? ["blocked", "done"].find((s) => inside.some((w) => this.statusOf(w) === s)) : null;
    const active = f.folded && inside.some((w) => w.active);
    const toggle = () => this.change((m) => model.setFolded(m, f.id, !f.folded));
    const open = () => this.menu("folder", { id: f.id });
    const label = this.fakeFolders?.get(f.id) ?? f.name; // hide names
    if (collapsed)
      return railCell(h_flex()
        .id(`folder-${f.id}`)
        .relative()
        .w(RAIL_CELL)
        .h(26)
        .rounded(6)
        .justify_center()
        .items_center()
        .tooltip(f.folded && inside.length ? `${label} · ${inside.length}` : label)
        .when(active, (el) => el.bg(t.selected))
        .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(toggle)
        .on_mouse_down("right", open)
        .child(folderMark(t, style, 13, f.folded ? t.muted : t.dim))
        .when(Boolean(urgent), (el) => el.child(railStatus(t, urgent))));
    return h_flex()
      .relative()
      .id(`folder-${f.id}`)
      .h(28)
      .flex_none()
      .pl(8 + indent)
      .pr(8)
      .gap(MARK_GAP)
      .items_center()
      .rounded(7)
      .text_color(active ? t.foreground : t.muted)
      .when(into, (el) => el.bg(t.selected))
      .when(!into, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(o) && d?.kind === "folder" && d.id === f.id, (el) => el.opacity(0.5))
      .when(aimed && o.pos === "before", (el) => el.child(this.line(t, "top", indent)))
      .when(aimed && o.pos === "after" && f.folded, (el) => el.child(this.line(t, "bottom", indent)))
      .on_mouse_down("left", () => {
        this.drag = { kind: "folder", id: f.id, on: f.on };
        this.over = null;
      })
      .on_mouse_move((e, cx) => {
        const d = this.drag;
        if (!d) return;
        const y = e.local_position?.y ?? 0, h = e.bounds?.height ?? 0;
        let next = null;
        // Only among one machine's folders, and only that machine's spaces go in. A folder never goes
        // into itself or a folder inside it.
        if (d.on !== f.on) next = null;
        else if (d.kind === "folder") {
          if (!model.within(this.tree, f.id, d.id)) next = { on: "folder", id: f.id, pos: y < h * 0.3 ? "before" : y > h * 0.7 && f.folded ? "after" : "into" };
        } else if (!d.fixed) next = { on: "folder", id: f.id, pos: y < BEFORE_ZONE && model.parentOf(this.tree, f.id) === null ? "before" : "into" };
        this.aim(next, cx);
      })
      .on_mouse_up("left", (_e, cx) => this.release(cx, (d) => { if (d.kind === "folder" && d.id === f.id) toggle(); }))
      .on_mouse_down("right", open)
      .on_hover((hovered, cx) => {
        const next = hovered ? f.id : this.hotFolder === f.id ? null : this.hotFolder;
        if (next !== this.hotFolder) { this.hotFolder = next; cx.notify(); }
      })
      .child(markSlot()
        .child(folderMark(t, style, 14, active ? t.muted : t.dim)))
      .child(div().flex_1().min_w(0).truncate().font_medium().child(label))
      .when(Boolean(urgent), (el) => el.child(status(t, { status: urgent }, true)))
      .when(f.folded && inside.length > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(String(inside.length))))
      .when(this.hotFolder === f.id && !d, (el) => el.child(h_flex()
        .id(`folder-new-${f.id}`)
        .size(20)
        .mx(-4)
        .flex_none()
        .rounded(4)
        .items_center()
        .justify_center()
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(f.on ? `New space in ${label}, on ${names.machine(f.on)}` : `New space in ${label}`)
        // Its own press: the row's would begin a drag, and the release would fold the folder.
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.newSpaceIn(f, cx); })
        .child(svg("mods/workspace-chrome/plus.svg").size(12))))
      .child(svg(`mods/workspace-chrome/chevron-${f.folded ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim));
  }

  // An open folder with nothing in it: somewhere to drop the first space.
  emptyRow(f, t, depth = 0) {
    const o = this.over;
    const aimed = o?.on === "folder" && o.id === f.id;
    return h_flex()
      .relative()
      .id(`folder-empty-${f.id}`)
      .flex_none()
      .pl(8 + INDENT * (depth + 1) + MARK_SIZE + MARK_GAP)
      .pr(8)
      .py(8)
      .items_center()
      .rounded(7)
      .text_size(12)
      .text_color(t.dim)
      .when(aimed && o.pos === "into", (el) => el.bg(t.selected))
      .when(aimed && o.pos === "after", (el) => el.child(this.line(t, "bottom", 0)))
      .on_mouse_move((_e, cx) => {
        const d = this.drag;
        if (!d) return;
        if (d.on !== f.on) this.aim(null, cx);
        else if (d.kind === "folder") this.aim(model.within(this.tree, f.id, d.id) ? null : { on: "folder", id: f.id, pos: "into" }, cx);
        else this.aim(d.fixed ? null : { on: "folder", id: f.id, pos: "into" }, cx);
      })
      .on_mouse_up("left", (_e, cx) => this.release(cx))
      .on_mouse_down("right", () => this.menu("folder", { id: f.id }))
      .child("No spaces");
  }

  // The room under the list: a drop there goes last, out of every folder. Right-click: new folder.
  tail(t) {
    return div()
      .relative()
      .id("spaces-tail")
      .flex_1()
      .min_h(18)
      .when(this.over?.on === "end", (el) => el.child(this.line(t, "top", 0)))
      .on_mouse_move((_e, cx) => {
        const d = this.drag;
        if (d) this.aim(d.fixed ? null : { on: "end" }, cx);
      })
      .on_mouse_up("left", (_e, cx) => this.release(cx))
      .on_mouse_down("right", () => this.menu("root"));
  }

  // `at`: the row's place. { node: the space it's drawn under (itself, or its repo's for a worktree
  // row), kids: the worktree spaces under that one, folder, first/last: of its node's rows,
  // closes: the last row of its folder }.
  row({ w, i, g, tree }, t, at) {
    const on = w.active;
    const d = this.drag, o = this.over;
    const aimed = o?.on === "space" && o.id === at.node;
    const inset = INDENT * (at.depth ?? 0);
    const letters = lettersOn();
    const icon = this.spaceIcons?.[w.id];
    const fill = markFill(t, (shared("space.colors") ?? {})[w.id], letters);
    const own = this.stackMap[w.id] ?? [];
    const sessions = this.activity.get(w.id)?.count ?? 0;
    const canFold = this.showAgents && this.agentsUnder.count(w.id) > 0;
    const foldSlot = canFold || (this.showAgents && own.length > 0);
    // Leave the fold and container buttons reachable when the branch and name compete for room.
    const compact = foldSlot && this.width - inset < 230;
    const urgent = this.statusOf(w);
    const label = names.space(w.name); // hide names
    // With dots, a leading emoji is the mark and leaves the name (as sheet-side).
    const emoji = !icon && !letters && !tree ? EMOJI.exec(label)?.[0] : null;
    const text = emoji ? label.slice(emoji.length).trimStart() : label;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .pl(8 + inset)
      .pr(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(o) && d?.kind === "space" && d.id === at.node, (el) => el.opacity(0.5))
      .when(aimed && o.pos === "before" && at.first, (el) => el.child(this.line(t, "top", inset)))
      .when(aimed && o.pos === "after" && at.last, (el) => el.child(this.line(t, "bottom", inset)))
      .when(o?.on === "folder" && o.pos === "after" && at.closes.includes(o.id), (el) => el.child(this.line(t, "bottom", 0)))
      .on_mouse_down("left", () => {
        // A worktree row stays under its repo's space: it's clicked, never dragged.
        this.drag = { kind: "space", id: at.node, kids: at.kids, fixed: Boolean(tree), row: w.id, on: w.machine ?? null };
        this.over = null;
      })
      .on_mouse_move((e, cx) => {
        if (!this.drag) return;
        const upper = (e.local_position?.y ?? 0) < (e.bounds?.height ?? 0) / 2;
        this.aimAt(w, at, at.first && upper ? "before" : "after", cx);
      })
      .on_mouse_up("left", (_e, cx) => this.release(cx, (d) => { if (d.row === w.id) run("space.select", { id: w.id }); }))
      .on_mouse_down("right", () => this.menu("space", { id: w.id, git: g ? (g.linked ? "linked" : "main") : null, nested: Boolean(tree), kids: tree ? [] : at.kids, open: this.project(w, g), stacks: own.map((s) => ({ ...s, acting: this.acting[s.id] ?? null })), on: w.machine ?? null, local: !w.machine }))
      .child(
        h_flex()
          .gap(MARK_GAP)
          .items_center()
          .when(Boolean(tree), el => el.pl(WORKTREE_INSET).child(markSlot()
            .child(icon ? spaceTile(icon, fill) : svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim))
            .when(sessions > 0, mark => mark.child(this.sessionBadge(sessions, urgent, on, t)))))
          .when(!tree && (letters || Boolean(icon)), el => el.child(markSlot()
            .child(icon ? spaceTile(icon, fill) : letterMark(label, fill))
            .when(sessions > 0, el => el.child(this.sessionBadge(sessions, urgent, on, t)))))
          .when(!tree && !letters && !icon, el => el.child(this.dotMark(emoji, fill, sessions > 0 ? this.sessionBadge(sessions, urgent, on, t, "dot") : null)))
          .child(div().flex_initial().min_w(compact ? 32 : SIDE_MIN).truncate().text_color(on ? t.foreground : t.muted).child(text))
          .child(g ? this.gitTail(g, tree, w.name, t, w.id, compact) : div().flex_1())
          // A dev container's stacks have a button of their own, after the project's.
          .when(own.some((s) => !s.dev), el => el.child(this.stackButton(w, own.filter((s) => !s.dev), t, "stack")))
          .when(own.some((s) => s.dev), el => el.child(this.stackButton(w, own.filter((s) => s.dev), t, "dev", own.some((s) => !s.dev))))
          .when(foldSlot, el => el.child(this.agentsFold(w, t, canFold))),
      );
  }

  // Where a drag over a space's row (or an agent row under it) would land. `pos`: "before" or "after".
  aimAt(w, at, pos, cx) {
    const d = this.drag;
    let next = null;
    // Only within the machine's own part of the sidebar.
    if (d.on !== (w.machine ?? null)) next = null;
    else if (d.kind === "folder") {
      // Over a loose space: beside it. Over another folder's spaces: after that folder (never after
      // the dragged folder or one inside it).
      if (!at.folder) next = { on: "space", id: at.node, folder: null, pos };
      else if (!model.within(this.tree, at.folder, d.id)) next = { on: "folder", id: at.folder, pos: "after" };
    } else if (!d.fixed && d.id !== at.node) next = { on: "space", id: at.node, folder: at.folder, pos };
    this.aim(next, cx);
  }

  // An agent row under space `w`: a drag over it aims after the space's block, as over the block's last
  // row, and the drop line goes under the block's last agent row. `at`: the space row's, `last` and
  // `closes` this row's.
  underRow(el, w, at, t, key) {
    const o = this.over;
    const aimed = o?.on === "space" && o.id === at.node;
    const inset = INDENT * (at.depth ?? 0);
    return div()
      .relative()
      .id(`under-${key}`)
      .flex_none()
      .when(aimed && o.pos === "after" && at.last, (el) => el.child(this.line(t, "bottom", inset)))
      .when(o?.on === "folder" && o.pos === "after" && at.closes.includes(o.id), (el) => el.child(this.line(t, "bottom", 0)))
      .on_mouse_move((_e, cx) => { if (this.drag) this.aimAt(w, at, "after", cx); })
      .on_mouse_up("left", (_e, cx) => this.release(cx))
      .child(el);
  }

  // The badge, folded folders and rail all include blocked helpers and unread marks.
  statusOf(w) {
    const own = this.activity.get(w.id)?.status;
    return (RANK[own] ?? 0) > (RANK[w.status] ?? 0) ? own : w.status;
  }

  // Keep container buttons aligned even on a row without agents. The empty slot has no handlers.
  agentsFold(w, t, canFold) {
    const slot = h_flex().size(18).mr(-4).flex_none();
    if (!canFold) return slot;
    const folded = this.agentsUnder.isFolded(w.id);
    return slot
      .id(`agents-fold-${w.id}`)
      .rounded(4)
      .items_center()
      .justify_center()
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(folded ? "Show agents" : "Hide agents")
      // Its own press: the row's would begin a drag, and the release would select the space.
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.agentsUnder.toggle(w.id);
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none());
  }

  // Space marks "color": a 12 px dot (sheet-side draws 9; the owner wanted it bigger) in the shared slot, or the leading emoji in its place.
  // `badge`: the agent count, set beside the dot's top right (see sessionBadge).
  dotMark(emoji, fill, badge) {
    return markSlot()
      .child(emoji ? div().text_size(13).child(emoji) : div().size(12).rounded(4).bg(fill))
      .when(Boolean(badge), (el) => el.child(badge));
  }

  // How many agent sessions a space has. `at`: undefined on the letter's corner, "dot" beside the
  // dot's top right. Worktrees also use the corner. The color is the space's most
  // urgent agent's; idle is quiet. Top right, where a count goes. Its ring is cut out of the row's
  // own color, so where it overlaps the mark it reads as set on it. Its tooltip says the count and
  // what the color says.
  sessionBadge(n, status, selected, t, at) {
    const loud = status === "blocked" || status === "done" || status === "working";
    // On the avatar's corner only, clear of its letter and of the name 9 px to the right.
    const badge = h_flex().h(11).min_w(11).px(n > 9 ? 2 : 0).rounded(6)
      .when(loud, (el) => el.bg(tone(t, status)))
      .when(!loud, (el) => el.border_1().border_color(t.dim))
      .items_center().justify_center()
      .text_size(8.5).font_semibold().text_color(loud ? t.chrome : t.foreground)
      .child(String(n));
    // On the dot: its ring 2 px over the dot's right edge and raised above its top, so the dot
    // stays whole enough to read and a single digit keeps clear of the name.
    return div().id("agent-count").tooltip([n === 1 ? "1 agent" : `${n} agents`, URGENT[status]].filter(Boolean).join(" · "))
      .when(!at, (el) => el.absolute().top(-5).right(-6))
      .when(at === "dot", (el) => el.absolute().top(-4).left(11))
      .flex_none().child(cutout(badge, selected, t, 7));
  }

  // The row's stacks button. The glyph says what they are (a browser window for a DDEV site, the whale
  // for Docker, a square of code for a dev container), the dot how they are: green running, amber in
  // part, none stopped (the machine header's dot means live the same way). A spinner while one starts
  // or stops; on hover, what a click does (start, or stop what runs). `key`: "stack" or "dev".
  // `after`: another one stands before it. The boxes are then 4 px apart: the row's gap of 9 px, less the
  // 4 px that the other one's margin takes at its right and the 1 px that this one's takes at its left.
  stackButton(w, own, t, key, after = false) {
    const state = stacks.overall(own, this.acting);
    const up = own.filter((s) => s.state !== "stopped");
    const op = up.length ? "stop" : "start";
    const me = `${w.id}:${key}`;
    const hot = this.hot === me && state !== "busy";
    const dot = { running: t.ansi2, partial: t.ansi3 }[state];
    const glyph = key === "dev" ? `mods/${MOD}/devcontainer.svg` : own.every((s) => s.kind === "ddev") ? `mods/${MOD}/site.svg` : "icons/docker.svg";
    const says = own.map((s) => `${names.stack(s)}: ${this.acting[s.id] ?? (s.state === "partial" ? "partly running" : s.state)}`).join(", ");
    const icon = state === "busy" ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900)
      : hot ? svg(`mods/${MOD}/${op === "stop" ? "stop" : "play"}.svg`).size(12)
      : div().relative().size(14)
        .child(svg(glyph).size(14).text_color(dot ? t.muted : t.dim))
        .when(Boolean(dot), (el) => el.child(div().absolute().bottom(-3).right(-2)
          .child(cutout(div().size(6).rounded(3).bg(dot), w.active, t, 4))));
    return h_flex()
      .id(`${key}-${w.id}`)
      .size(20)
      .ml(after ? 8 - MARK_GAP : -4)
      .mr(-4)
      .flex_none()
      .rounded(5)
      .items_center()
      .justify_center()
      .text_color(t.foreground)
      .when(hot, (el) => el.bg(t.raised))
      .tooltip(state === "busy" ? says : `${says}. Click to ${op}.`)
      .on_hover((hovered, cx) => {
        const next = hovered ? me : this.hot === me ? null : this.hot;
        if (next !== this.hot) { this.hot = next; cx.notify(); }
      })
      // Its own press: the row's would begin a drag. The row's release then finds no drag, and does nothing.
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (state !== "busy") this.runStacks(op, op === "stop" ? up : own, w.machine ?? null, cx);
      })
      .child(icon);
  }

  // A space on the rail: the same mark as the open list (the color dot a size up), so a folded
  // space is still recognised, and its name in a tooltip (as sheet-side).
  compact({ w }, t) {
    const label = names.space(w.name); // hide names
    const letters = lettersOn();
    const icon = this.spaceIcons?.[w.id];
    const fill = markFill(t, (shared("space.colors") ?? {})[w.id], letters);
    const emoji = letters ? null : EMOJI.exec(label)?.[0];
    const state = this.statusOf(w);
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      // The "!" is wider than the room beside the mark, which moves 4 px to the left for it.
      .when(state === "blocked", (el) => el.pr(8))
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .tooltip(label)
      .child(icon ? spaceTile(icon, fill)
        : letters ? div().size(18).flex_none().child(letterMark(label, fill))
        : emoji ? div().text_size(14).child(emoji)
        : div().size(14).rounded(5).bg(fill).opacity(w.active ? 1 : 0.75))
      // A space speaks up only when something in it needs you or is done.
      .child(state === "blocked" || state === "done" ? railStatus(t, state)
        : div().absolute().right(2).text_size(10).text_color(tone(t, state)).child("·")));
  }

  // A color for each space that has none, the least used first. A space no longer listed loses its
  // color only once every machine is known and connected and its layout readable: before that, a
  // space may only be unlisted while its layout loads (as sheet-side).
  assignColors(sp, cx) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    if (sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name))) {
      const ids = new Set(sp.map(p => p.id));
      const icons = this.spaceIcons ?? {};
      const expired = Object.keys(icons).filter(id => !ids.has(id));
      if (expired.length) {
        setShared("space.icons", Object.fromEntries(Object.entries(icons).filter(([id]) => ids.has(id))));
        cx.spawn(async cx => {
          await cx.sleep(0);
          await Promise.all(expired.map(id => removeImport(icons[id])));
        });
      }
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      // A space with a color keeps it, including a manual choice.
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
  }

  close() {
    return this.other?.close?.();
  }

  render(cx) {
    if (this.other) return this.other.render();
    // The tasks begun here first wait `cx.sleep(0)`: out of the draw, and still this sidebar. Not
    // `await null`: that continuation waits in the job queue every mod shares and can run under
    // another mod, which would then own what it makes (a localStorage write, a task).
    if (stacks.enabled() !== Boolean(this.stackTimer) && !checking()) cx.spawn(async cx => {
      await cx.sleep(0);
      this.syncStacks(cx);
      cx.notify();
    });
    if (shared(model.CREATE)) cx.spawn(async cx => {
      await cx.sleep(0);
      const request = shared(model.CREATE);
      if (!request) return;
      setShared(model.CREATE, null);
      const f = model.folder(model.load(), request.folder);
      if (f && Date.now() - request.at < 10000) this.newSpaceIn(f, cx);
    });
    // The menu left a project to open. Taken in a task: only one copy gets it.
    if (opening.waiting()) cx.spawn(async (cx) => {
      await cx.sleep(0);
      const r = opening.take();
      if (!r) return;
      const done = await external.open(r.app, r);
      if (done.error) notify({ title: done.title, body: done.error, level: "error" });
    });
    // The menu left a start or a stop, or a site to open.
    if (stacks.waiting()) cx.spawn(async (cx) => {
      await cx.sleep(0);
      const r = stacks.take();
      if (!r || !stacks.enabled()) return;
      if (r.op === "site") {
        if (!r.on && stacks.webUrl(r.url)) cx.open_url(r.url);
        return;
      }
      this.runStacks(r.op, r.stacks, r.on ?? null, cx);
    });
    const t = theme();
    this.width = sidebarWidth();
    const collapsed = this.width < 160;
    const sp = spaces();
    this.spaceIcons = shared("space.icons") ?? {};
    this.folderStyles = shared("space.folders.styles") ?? {};
    this.assignColors(sp, cx);
    const raw = agents();
    // The agents under their spaces (the layout's Agents option): the agents list, in a 0 px block,
    // leaves the order to this one.
    this.showAgents = under();
    const snapshot = agentSnapshot(raw, raw.length ? terminals() : [], marks(), this.showAgents);
    this.activity = snapshot.activity;
    // The Agent tasks switch, in either mode: off and on while the list draws the agents must still
    // leave nothing stale here for when they come back under their spaces (tasks.js).
    this.agentsUnder.tasks.observe();
    if (this.showAgents) {
      this.agentsUnder.prepare(snapshot, this.width);
      if (!checking()) {
        this.agentsUnder.prune(sp);
        this.agentsUnder.wake(cx);
      }
    }
    const { list, fixed, at, position, follow } = this.grouped(t, collapsed);
    this.activeAt = at;
    const tracker = this.statsScroll;
    if (this.showAgents) setAgentOrder(agentOrder(this.agentsUnder.groups, this.drawnOrder ?? sp.map((s) => s.id)));
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find(p => p.active)?.id;
    if (follow || active !== this.revealed || position !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = position;
      if (at >= 0) tracker.reveal(at, cx);
    }
    // Sheet-side's heading: "Spaces", then this mod's New folder, then New space.
    return v_flex().size_full().min_h(0).text_size(13)
      .child(h_flex().id("spaces-head").h(30).flex_none().mt(1).mx(collapsed ? 0 : 8).px(collapsed ? 0 : 8).items_center().justify_between()
        .text_size(11.5).font_medium().text_color(t.dim)
        .on_mouse_down("right", () => this.menu("root"))
        .when(collapsed, el => el.justify_center())
        // Too narrow for all: the title gives way first, then the figures. The buttons stay.
        .when(!collapsed, el => el.child(div().flex_1().min_w(0).truncate().child("Spaces"))
          .children(this.headSide ? [h_flex().min_w(0).overflow_hidden().mr(2).font_normal().child(this.headSide)] : [])
          .child(C.icon(t, "folder-new", C.chrome("folder-plus"), "New folder…", () => naming({ title: "New folder", on: here() }), { place: "sidebar" })))
        .child(C.icon(t, "space-new", C.chrome("plus"), "New space", () => run("space.new"), { place: "sidebar" })))
      // Only a resize of the whole area should reveal the active space. The
      // bars change the list height while the user is scrolling away from it.
      .child(v_flex().id("spaces-body").flex_1().min_h(0).overflow_hidden()
        .on_size_change((size, cx) => tracker.resize(size, this.activeAt, cx))
        .children(fixed ? [fixed] : [])
        .child(v_flex().id("spaces-list").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(4).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
          // As the old header leaves, give the list the same amount of padding.
          // The next machine then moves with the scroll through the handover.
          .pt(tracker.pin?.push ?? 0)
          .when(tracker.groups.length, el => el
            .on_scroll_wheel((_e, cx) => tracker.measure(cx))
            .on_window_mouse_move((e, cx) => { if (e.pressed_button === "left") tracker.measure(cx); })
            .on_window_mouse_up("left", (_e, cx) => tracker.measure(cx)))
          // A drag ends where the button goes up, or when the pointer leaves the list: a release
          // elsewhere never reaches it, and must not turn the next one here into a drop.
          .on_hover((hovered, cx) => { if (!hovered && this.drag) { this.drag = null; this.over = null; cx.notify(); } })
          .on_mouse_up("left", (_e, cx) => { this.drag = null; this.over = null; cx.notify(); })
          .children([...list, this.tail(t)])))
      .when(collapsed && this.showAgents, (el) =>
        el.child(h_flex().h(28).flex_none().items_center().justify_center()
          .child(div().id("collapse").text_color(t.dim).hover((s) => s.text_color(t.foreground)).tooltip("Expand sidebar")
            .on_click(expandSidebar).child("»"))),
      );
  }
}
