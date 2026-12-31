// The Issues panel: the open issues of the repository the focused pane is in, on GitHub or a Forgejo
// server, grouped by priority, flow, area or type, with what blocks what. A click on an issue unfolds
// its body under it, where its priority and labels can be set and its title and body edited.
//
//   refresh()   finds the repository (git, then forge.js) and reads its issues (data.js)
//   due()       on a timer: reads again when the folder changed, every few minutes while shown,
//               and soon after a commit, merge, pull or push moves the repository's branches
//   listKey()   the keys of the list, while the panel has the keyboard
//   draw()      the header, Group by and the search field, a one-line summary, and the grouped list
//
// Switching projects is instant for a folder seen before: which repository a folder belongs to is
// remembered (the refresh button looks it up again), and the last few repositories' issues are kept
// and shown at once while the server is read again in the background.
//
// The panel writes to the server only when asked to in an unfolded card: its labels (priority among
// them), and its title and body (data.js). A label the repository lacks is made only after a yes.
//
// An agent can be started on an issue, in a new tab or a new worktree (`begin()`), and a
// right-click on an issue opens a menu, which is this mod again as a popup (menu.js).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Popover, Scrollbar, ScrollHandle, TextView, InputState, TextareaState } from "gpui-base";
import { spaces, panes, focused, exec, theme, props, window, layout, layoutOptions, shared, nextCommand, openOverlay, run, checking, keys, knownAgents, notify } from "herdr";
import { repoOf, listLabels, addLabel, addListed, removeLabel, forgeName, repoName, keepLogin, loginOf } from "./forge.js";
import { fetchIssues, isDenied, search, grouped, VIEWS, forAgent, ago, age, setPriority, editIssue, isPriority, isBlocked, isWaiting, classify, areaOf, typeOf,
  priorityLabel, priorityLevels, priorityNames, createLabel, addPriority, tidyBody, branchFor, startArgs, START_TEXT,
  inProgress, PULL_WORDS, UNIX, COPY_TEXT, CUT_UNREAD } from "./data.js";
import Menu, { token, waiting, take } from "./menu.js";
import * as C from "./controls.js";

const MOD = "issues";
const EVERY = 5 * 60 * 1000;
const SETTLE = 5 * 1000;       // after branches move, GitHub takes a moment to close the issues a push names
const FRESH = 60 * 1000;       // a repository read this recently isn't read again on a switch
const KEEP_REPOS = 6;          // repositories whose issues are kept between switches and restarts
const KEEP_PLACES = 60;        // folders whose repository is remembered
const KEEP_REFS = 20;          // checkouts whose branches are remembered, to see them move
const KEEP_VIEWS = 60;         // repositories whose chosen view is remembered
const KEEP_BYTES = 900 << 10;  // most UTF-8 bytes the kept issues may take (the store refuses a value over 1 MiB)
const CAPTION = 46;            // width of "Priority" and "Labels" in a card, so that what follows them lines up
const AGE = 24;                // width of a row's age ("13h", "3mo"), so that every title ends at the same place
const INSET = 8;               // where an issue starts: at its group heading's fold mark, not set in under the title
const NO_FILL = "#00000000";
const NO_TITLE = "The title can't be empty.";
// When a menu that M opened last went without giving the keyboard back, and how long after it one
// `focus` from Herdr is not answered (takeKeys()). For every copy of this mod: the menu is another
// copy than the panel, and copies share what a module holds.
let passedAt = 0;
const PASS_FOR = 500;

function load(name, fallback) {
  try { return JSON.parse(localStorage.getItem(name) ?? "null") ?? fallback; } catch { return fallback; }
}

// Everything stored is a convenience: a write the store refuses must not stop the panel.
function store(name, text) {
  try { localStorage.setItem(name, text); } catch (e) { console.log(`issues: couldn't keep ${name}: ${e?.message ?? e}`); }
}

// UTF-8 size of a string (Korean is 3 bytes a character, `length` counts it as 1).
function bytes(text) {
  let n = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) { n += 4; k++; }   // a surrogate pair
    else n += 3;
  }
  return n;
}

// Where a repository's issues were read: each machine has its own `gh` login, which may see other
// issues, so what one read is never shown for another.
const source = (repo, on) => JSON.stringify([on, repo]);

// The folder and machine of the focused terminal. A mod pane (the editor, a diff) is in no folder:
// the one the tab's terminal had last stays, else a terminal's of that tab or space.
const held = new Map();
function location() {
  const space = spaces().find(s => s.active), f = focused(), all = panes();
  const pane = f?.pane ? all.find(p => p.pane === f.pane) : null;
  if (pane?.mod && held.has(pane.tab)) return held.get(pane.tab);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const at = { cwd: pane?.cwd || f?.cwd || terminalFolder(all, space, pane?.tab ?? f?.tab) || space?.folder || null, on };
  if (pane && !pane.mod) held.set(pane.tab, at);
  return at;
}

function terminalFolder(all, space, tab) {
  const open = all.filter(p => p.terminal && p.cwd), tabs = new Set((space?.tabs ?? []).map(t => t.id));
  return (open.find(p => p.tab === tab) ?? open.find(p => tabs.has(p.tab)))?.cwd ?? null;
}

// The switch in Power Tools Settings: on unless it is turned off. Off, the panel runs nothing.
const enabled = () => (shared("powertools.features") ?? layoutOptions())?.issues !== false;

const mac = () => window()?.platform === "macos";

// Cmd+Enter (Ctrl+Enter on Windows and Linux) in a description. The field itself takes it for a line
// break, in place of any selected text, and only then says `submit`: saved from there, that break went
// to GitHub. So the key is bound as deep as the field, which then never gets it, and arrives as the
// command `save`. Herdr drops every binding when keys.json changes: bound again then (`render`).
let boundKeys = null;
const keysMoved = () => boundKeys !== JSON.stringify(keys());
function bindSave(cx) {
  if (!keysMoved()) return;
  cx.bind_keys([{ keystroke: mac() ? "cmd-enter" : "ctrl-enter", action: `${MOD}.save`, context: `mod == ${MOD} > IssueDescription > Input` }]);
  boundKeys = JSON.stringify(keys());
}

// The letter keys of the list, as a Korean keyboard types them.
const HANGUL = { "ㅊ": "c", "ㅐ": "o", "ㅎ": "g", "ㄱ": "r", "ㄴ": "s", "ㅡ": "m" };

// Is a block showing this mod on screen: nothing hidden around it, and every stack around it on its
// child? Null when the layout has no block of this mod, so it was opened some other way (a pane, a window).
function shownInLayout(node, shown = true) {
  if (!node || typeof node !== "object") return null;
  const here = shown && !node.hidden;
  if (node.content?.mod === MOD) return here;
  let found = null;
  for (const c of node.children ?? []) {
    const r = shownInLayout(c, here && (node.type !== "stack" || node.active === c.id));
    if (r) return true;
    if (r === false) found = false;
  }
  return found;
}

// Whether the block is inside the `sheet`, where the panels are drawn bare. Not a prop: views with
// the same props share `localStorage`.
function inSheet(node, inside = false) {
  if (!node || typeof node !== "object") return null;
  const here = inside || node.id === "sheet";
  if (node.content?.mod === MOD) return here;
  for (const c of node.children ?? []) {
    const found = inSheet(c, here);
    if (found !== null) return found;
  }
  return null;
}

export default class Issues extends View {
  init(_props, cx) {
    // Opened by itself as a popup: an issue's right-click menu (menu.js). It reads nothing and keeps nothing.
    if (props()?.menu) { this.other = new Menu(); this.other.init(cx); this.refocus = props().refocus === true; return; }
    // This panel's name for what its menu asks of it (`act`).
    this.panelId = token();
    // Repository → the view chosen for it. `view` is the shown repository's (null: none chosen), and
    // `start` the one it has until then (`startOn`), null before its issues are known. `ranked`:
    // the shown repository has priority labels.
    this.views = load("views", {}); this.view = null; this.start = null; this.ranked = false;
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem("collapsed") ?? "[]")); } catch { this.collapsed = new Set(); }
    this.issues = []; this.repo = null; this.root = null; this.on = null; this.key = null;
    // The last repository shown and its machine: what is typed and unfolded is theirs (`show`).
    this.last = { repo: null, on: null };
    // `error`: what failed. `none`: why there is no repository when nothing did ("No folder").
    this.loading = false; this.error = null; this.none = null; this.fetched = 0; this.flash = null; this.copied = null;
    this.expanded = new Set();
    // Writes to GitHub: an issue being saved (`id()` → "priority" | "labels" | "edit"), kept
    // across repositories so coming back can't start a second one; the last failure per issue of
    // the shown repository; and the issues whose title and
    // body are being edited (number → { number, title, body, base }), each with a draft of its own.
    this.saving = new Map(); this.failed = new Map(); this.drafts = new Map();
    // A label that isn't in the repository yet is only made after a yes: the question a card shows,
    // { number, name, why, yes(cx) }.
    this.asking = null;
    // The one card whose label picker is open ({ number, filter: InputState, text }), and each
    // repository's labels on a machine, once read (`source()` → array, or a mark while they are read).
    this.picking = null; this.repoLabels = new Map(); this.labelsOwed = false;
    // Starting an agent on an issue. `startWith`: the agent and the place chosen last ({ agent: its
    // key, place: "tab" | "worktree" }), kept for every repository; null until one is chosen.
    // `choosing`: the card whose chooser is open ({ number, agent, place }). `wary`: an issue an
    // outsider wrote, whose card asks before an agent gets its text ({ number, how, text }: `how` is
    // "start" or "copy", and `text` is what the card shows and, after a yes, what is sent or
    // copied). `agents`: the agents of each
    // machine, once asked (machine → list, or a mark while it is asked). `systems`: whether a
    // machine hands a program its arguments as they are (`literalArgs`). `started`: the issue whose
    // button says so for a moment.
    this.startWith = load("start", null); this.choosing = null; this.wary = null; this.agents = new Map(); this.systems = new Map(); this.started = null;
    // Folder (`{cwd, on}`) → { root, repo }, and repository on a machine (source()) → { issues, fetched,
    // ranked, total, login }, most recent last. `login` is Forgejo's: what it read is changed with it, also
    // after a restart.
    this.places = load("places", {});
    this.cache = new Map(load("cache", []));
    for (const [from, { login }] of this.cache) {
      if (!login) continue;
      const [on, repo] = JSON.parse(from);
      keepLogin(repo, on, login);
    }
    // Checkout (`{root, on}`) → its branches as last read, the last looked at last.
    this.refs = new Map();
    // Reads are numbered as they begin: the last one kept for each source() (`newest`), so that a
    // slow one never replaces a later one's issues. `owed`: a read was given up out of sight.
    this.turn = 0; this.newest = new Map(); this.owed = false; this.total = 0;
    this.scroll = ScrollHandle.new(); this.drawn = false;
    // The keyboard: the panel's own handle, and the row the keys act on ({ group, number }, number
    // null for a group's header). That row tracks the handle, and keys go up from it to the panel.
    this.handle = cx.focus_handle(); this.cursor = null;
    // The Group by menu while it is open: { at }, the view the arrow keys are on.
    this.menu = null; this.menuFocus = cx.focus_handle();
    // The search field. While it has text every group starts unfolded, and the ones folded
    // meanwhile are kept apart from the saved ones.
    this.query = InputState.new({ placeholder: "Search" }); this.foldedInSearch = new Set();
    this.query.on("change", (_e, cx) => this.searched(cx));
    this.query.on("submit", (_e, cx) => this.toList(cx));
    if (checking()) return;
    bindSave(cx);
    this.due(cx);
    cx.timer.every(20000, cx => this.due(cx));
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "refresh") this.refresh(cx, true);
        if (command === "focus") this.takeKeys(cx);
        if (command === "save") this.saveTyped(cx);
      }
    });
  }

  // A menu goes. One that M opened gives the keyboard back to the list, but not after a click beside
  // it, when the keyboard is for what was clicked, or after a choice the panel does, which says where
  // it goes (`back`, menu.js, and `act`).
  async close() {
    if (!this.refocus) return;
    if (!this.other.back) { passedAt = Date.now(); return; }
    passedAt = 0;
    // With the panel off the screen no copy hears the command, and Herdr shows an error.
    if (shownInLayout(layout()) || panes().some(p => p.mod === MOD && p.tab === focused()?.tab)) run(`${MOD}.focus`);
  }

  // The command `focus`. Herdr sends it too: when `pane.go` comes to the panel, and from then on each
  // time a popup or a dialog closes. The one it sends as a menu goes that did not give the keyboard
  // back is not answered: it could come after a field or a dialog took the keyboard.
  takeKeys(cx) {
    const passed = Date.now() - passedAt < PASS_FOR;
    passedAt = 0;
    if (passed) return;
    this.handle.focus();
    cx.notify();
  }

  // Turned on, on screen, and Herdr the active app.
  shown() {
    return enabled() && window()?.visible !== false && window()?.active !== false && shownInLayout(layout()) !== false;
  }

  // Otherwise the panel runs nothing, not even for a new folder; `render` calls this once it is again.
  due(cx) {
    this.wasShown = this.shown();
    if (!this.wasShown) return this.peek(cx);
    if (JSON.stringify(location()) !== this.key) return this.refresh(cx);
    if (this.owed || Date.now() - this.fetched > EVERY) this.refresh(cx);
    if (this.labelsOwed && this.repo) { this.labelsOwed = false; if (this.expanded.size) this.loadLabels(cx); }
    this.checkRefs(cx);
  }

  // Out of sight nothing runs. But when the mod loads or the app starts with another app in front,
  // the panel would stay empty until Herdr is in front again: what was kept of a folder seen before
  // shows meanwhile. The folder isn't noted as looked at, so it is read once the panel may.
  peek(cx) {
    if (this.key !== null || this.repo || !enabled()) return;
    const { cwd, on } = location(), place = this.places[JSON.stringify({ cwd, on })];
    if (!place?.repo || !this.kept(place.repo, on)) return;
    this.show(place.repo, place.root, on);
    cx.notify();
  }

  // A commit, merge, pull or push moves a branch: read GitHub again once it has settled, so an
  // issue closed by it goes without waiting for the next read. Only `git` runs here, not `gh`;
  // a move while the panel was hidden is seen when it shows again.
  checkRefs(cx) {
    const { root, on } = this, at = JSON.stringify({ root, on });
    if (!root || this.refsChecking) return;
    this.refsChecking = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("git", ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes"], { cwd: root, on });
        if (r.code !== 0) return;
        const seen = this.refs.get(at);
        if (seen !== undefined && seen !== r.stdout) {
          await cx.sleep(SETTLE);
          // Hidden or on another project meanwhile: not noted, so found again once this one shows.
          if (!this.shown()) { this.wasShown = false; return; }
          if (JSON.stringify(location()) !== this.key || JSON.stringify({ root: this.root, on: this.on }) !== at) return;
          this.reread(cx);
        }
        this.refs.delete(at);
        this.refs.set(at, r.stdout);
        if (this.refs.size > KEEP_REFS) this.refs.delete(this.refs.keys().next().value);
      } catch {
        // git couldn't run or the machine is away: the timed read still comes
      } finally {
        this.refsChecking = false;
      }
    });
  }

  refresh(cx, force = false) {
    if (!enabled()) return;
    const { cwd, on } = location(), key = JSON.stringify({ cwd, on });
    const moved = key !== this.key;
    if (this.loading && !moved && !force) return;
    this.key = key;
    if (!cwd) { this.show(null, null, on); this.none = "No folder"; this.ticket = null; this.loading = false; cx.notify(); return; }
    // A folder seen before: show its repository's kept issues now, and skip the lookups.
    const place = force ? null : this.places[key];
    if (moved) this.show(place?.repo ?? null, place?.root ?? null, on);
    if (moved && place && Date.now() - this.fetched < FRESH) { this.ticket = null; this.loading = false; cx.notify(); return; }
    const ticket = this.ticket = {}, turn = ++this.turn;
    // Asked before each program: once the panel is out of sight a read goes no further, and is owed
    // for when it shows again. One asked for by hand is finished, unless Issues is turned off.
    const go = () => enabled() && (force || this.shown());
    const stop = () => { if (this.ticket === ticket) { this.owed = true; this.wasShown = false; } };
    this.owed = false;
    this.loading = true; cx.notify();
    cx.spawn(async cx => {
      let root = place?.root, repo = place?.repo;
      try {
        if (!repo) {
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
          if (this.ticket !== ticket) return;
          root = top.code === 0 ? top.stdout.trim() : null;
          if (!root) { this.forget(key); this.show(null, null, on); this.none = "Not a Git repository"; return; }
          // Several folders share a git root: ask only for a root not seen yet (or on ↻).
          repo = force ? null : Object.values(this.places).find(p => p.root === root && p.on === on)?.repo;
          if (!repo) {
            if (!go()) return stop();
            const found = await repoOf(root, on, go);
            if (this.ticket !== ticket) return;
            if (!found) return stop();
            const was = this.places[key]?.repo;
            // A remote belongs to the whole checkout. Keep other machines and nested roots separate.
            if (force) {
              for (const [folder, entry] of Object.entries(this.places)) {
                if (entry.root !== root || entry.on !== on) continue;
                if (found.repo) entry.repo = found.repo;
                else delete this.places[folder];
              }
            }
            if (!found.repo) {
              if (was && isDenied(found.error ?? "")) this.drop(source(was, on), turn);
              this.forget(key); this.show(null, root, on);
              this.error = /no git remotes/i.test(found.error ?? "") ? "This Git repository has no remote. Add one with `git remote add origin <url>`, then refresh."
                : /known GitHub host/i.test(found.error ?? "") ? "There is no login for this repository's server. Add one with `gh auth login` for GitHub or `tea login add` for Forgejo, then refresh."
                : `Couldn't find the ${found.forge} repository${found.error ? `: ${found.error}` : ""}`;
              return;
            }
            repo = found.repo;
          }
          this.remember(key, root, repo, on);
          // The same repository from another checkout (a nested one, made since): watch that one's branches.
          if (repo !== this.repo) this.show(repo, root, on); else this.root = root;
        }
        if (!go()) return stop();
        const read = await fetchIssues(repo, root, on, go), fetched = Date.now();
        if (!read) return stop();
        const { issues, total, ranked, login } = read;
        // Kept even if the panel has moved on meanwhile, but not over what a later read brought.
        const from = source(repo, on);
        if (turn <= (this.newest.get(from) ?? 0)) return;
        this.newest.set(from, turn); this.keep(from, issues, fetched, { ranked, total, login });
        if (login) keepLogin(repo, on, login);
        // Shown whenever its repository is, also when the panel went to another one and came back meanwhile.
        if (source(this.repo, this.on) !== from) return;
        this.issues = issues; this.total = total; this.fetched = fetched; this.ranked = ranked;
        if (this.ticket === ticket) this.error = null;   // a later read's error stays
        this.startOn(ranked, issues);
        if (force) this.labelsAgain(repo, on, cx);
      } catch (e) {
        const error = String(e?.message ?? e);
        const gone = isDenied(error) && this.drop(source(repo, on), turn);
        if (gone || this.ticket === ticket) { this.error = error; this.fetched = Date.now(); }
      } finally {
        if (this.ticket === ticket) this.loading = false;
        cx.notify();
      }
    });
  }

  // Switch the panel to a repository, with its kept issues if there are any. To none (null) while a new
  // folder's isn't known yet, after a lookup that failed, or outside a checkout: what is typed and
  // unfolded waits then, unseen, and goes only once another repository shows.
  show(repo, root, on) {
    // Marks of a moment are the repository's they were made in: its issue 1 is not another's.
    if (repo !== this.repo) { this.flash = null; this.menu = null; this.started = null; this.copied = null; }
    if (repo) {
      if (repo !== this.last.repo) { this.expanded.clear(); this.clearSearch(); this.start = null; }
      // A draft or a question belongs to the machine too: its `gh` login is the one that would write.
      if (!this.visited(repo, on)) {
        this.failed.clear(); for (const number of [...this.drafts.keys()]) this.stopEditing(number); this.stopPicking(); this.asking = null;
        this.choosing = null; this.wary = null;
        // Cards still unfolded need the labels this machine's login reads.
        if (this.expanded.size) { this.labelsOwed = true; this.wasShown = false; }
      }
      this.last = { repo, on };
    }
    const kept = repo ? this.kept(repo, on) : null;
    this.view = this.views[repo] ?? null;
    if (kept) this.startOn(kept.ranked, kept.issues);
    this.repo = repo; this.root = root; this.on = on; this.error = null; this.none = null;
    this.issues = kept?.issues ?? []; this.fetched = kept?.fetched ?? 0;
    this.total = kept?.total ?? 0; this.ranked = Boolean(kept?.ranked);
  }

  // The view a repository has until one is chosen: Priority with priority labels, else Flow when an
  // issue waits or is blocked (it then has more than one group), else Type. Settled once per visit
  // to a repository: the view doesn't change under the pointer when the repository gets its first
  // priority label, or an issue its first blocker.
  startOn(ranked, issues) {
    this.start ??= ranked ? "priority" : issues.some(isWaiting) ? "flow" : "type";   // waiting: blocked, split, or in progress
  }

  remember(key, root, repo, on) {
    delete this.places[key];
    this.places[key] = { root, repo, on };
    const keys = Object.keys(this.places);
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_PLACES))) delete this.places[k];
    store("places", JSON.stringify(this.places));
  }

  forget(key) {
    delete this.places[key];
    store("places", JSON.stringify(this.places));
  }

  kept(repo, on) {
    return this.cache.get(source(repo, on));
  }

  // Keep a repository's issues for the next switch; the oldest go when there are too many.
  keep(from, issues, fetched, { ranked, total, login } = this.cache.get(from) ?? {}) {
    this.cache.delete(from);
    this.cache.set(from, { issues, fetched, ranked, total, login });
    this.saveCache();
  }

  // GitHub refused a read: what was kept from before goes, also from the list. True if it was on screen.
  drop(from, turn) {
    if (turn <= (this.newest.get(from) ?? 0)) return false;   // a later read was let in
    this.newest.set(from, turn);
    if (this.cache.delete(from)) this.saveCache();
    if (source(this.repo, this.on) !== from) return false;
    this.issues = []; this.total = 0;
    return true;
  }

  saveCache() {
    while (this.cache.size > KEEP_REPOS) this.cache.delete(this.cache.keys().next().value);
    let text = JSON.stringify([...this.cache]);
    while (bytes(text) > KEEP_BYTES && this.cache.size > 1) {
      this.cache.delete(this.cache.keys().next().value);
      text = JSON.stringify([...this.cache]);
    }
    store("cache", bytes(text) > KEEP_BYTES ? "[]" : text);
  }

  setView(view, cx) {
    this.view = view;
    this.closeMenu(cx);
    if (this.repo) {
      delete this.views[this.repo];
      this.views[this.repo] = view;
      for (const repo of Object.keys(this.views).slice(0, -KEEP_VIEWS)) delete this.views[repo];
      store("views", JSON.stringify(this.views));
    }
    cx.notify();
  }

  // The groups folded now, as `view:group`: the saved ones, or a search's own.
  folded() {
    return this.query.value().trim() ? this.foldedInSearch : this.collapsed;
  }

  fold(k, on) {
    const set = this.folded();
    if (on) set.add(k); else set.delete(k);
    if (set === this.collapsed) store("collapsed", JSON.stringify([...set]));
  }

  // The search text changed: start again at the top of the list.
  searched(cx) {
    if (!this.query.value().trim()) this.foldedInSearch.clear();
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  clearSearch() {
    if (this.query.value()) this.query.set_value("");
    this.foldedInSearch.clear();
  }

  // Escape in the search field: clear it, or leave it when it is empty.
  searchKey(key, cx) {
    if (key !== "escape") return false;
    if (this.query.value()) { this.clearSearch(); this.searched(cx); } else this.query.blur();
    return true;
  }

  // A key in the open Group by menu: ↑/↓ move, Enter chooses (Escape is the popover's). True when taken.
  menuKey(key, views, cx) {
    if (!this.menu) return false;
    const at = Math.max(0, views.findIndex(v => v.id === this.menu.at)), n = views.length;
    if (key === "down") this.menu.at = views[(at + 1) % n].id;
    else if (key === "up") this.menu.at = views[(at + n - 1) % n].id;
    else if (key === "enter") this.setView(views[at].id, cx);
    else return false;
    cx.notify();
    return true;
  }

  searchField(t) {
    return div().id("issues-search").flex_1().min_w(0)
      .tooltip("Search titles, numbers, labels and assignees (#12 for a number, @name for an assignee)")
      .on_key_down((e, cx) => { if (this.searchKey(e.key, cx)) cx.stop_propagation(); })
      .child(C.filter(t, this.query, { clear: cx => { this.clearSearch(); this.searched(cx); this.query.focus(); } }));
  }

  // What the list shows, top to bottom: { g } for a group's header and { g, i } for an issue. Their
  // places are the list's children, so an index here is one to scroll to.
  rows() {
    const folded = this.folded(), out = [];
    for (const g of grouped(this.shownView, search(this.issues, this.query.value()))) {
      out.push({ g });
      if (!folded.has(`${this.shownView}:${g.id}`)) for (const i of g.issues) out.push({ g, i });
    }
    return out;
  }

  // A row in its frame. The frame of the row the keys act on holds the keyboard, and has a background only
  // while it does (the app draws that by itself: the panel isn't drawn again when the keyboard leaves).
  // The frame, not the row: Enter and Space on the element that holds the keyboard also count as a
  // click on it, which folded again what the key had just unfolded. The color of an unfolded card
  // (`open`) is behind the frame: `t.selected` is see-through, and on the card it can still be seen.
  framed(id, row, active, t, open = false) {
    const frame = div().id(`row-${id}`).flex_none().rounded(6).child(row);
    if (active) frame.track_focus(this.handle).focus(s => s.bg(t.selected));
    return open ? div().flex_none().rounded(6).bg(t.raised).child(frame) : frame;
  }

  // A click on a row: the keys go on from it.
  clicked(g, i) {
    this.cursor = { group: g.id, number: i?.number ?? null };
    this.handle.focus();
  }

  // Where the keyboard is among the rows: its own row, else the same issue in another group (after
  // another view was chosen), else its group's header, else the first row.
  at(rows) {
    const c = this.cursor;
    if (!c) return 0;
    const own = rows.findIndex(r => r.g.id === c.group && (r.i?.number ?? null) === c.number);
    if (own >= 0) return own;
    const same = c.number === null ? -1 : rows.findIndex(r => r.i?.number === c.number);
    return Math.max(0, same >= 0 ? same : rows.findIndex(r => r.g.id === c.group));
  }

  moveTo(rows, index) {
    const r = rows[index];
    if (!r) return;
    this.cursor = { group: r.g.id, number: r.i?.number ?? null };
    this.scroll.scroll_to_item(index);
  }

  // From the search field to the list: its first issue.
  toList(cx) {
    const rows = this.rows();
    this.handle.focus();
    this.moveTo(rows, rows.findIndex(r => r.i));
    cx.notify();
  }

  // Give the keyboard back to the pane it came from.
  leave() {
    const f = focused();
    if (f?.pane) {
      run("pane.focus", { pane: f.pane });
      if (panes().some(p => p.pane === f.pane && p.mod === "file-editor")) run("file-editor.focus");
    } else if (f?.terminal) run("pane.focus", { terminal: f.terminal });
  }

  // A key for the list. Only while the panel itself has the keyboard: a text field or the Group by
  // menu in it keeps its own keys, and one with ⌘, Ctrl or Alt is a shortcut of the app.
  listKey(e, cx) {
    const m = e.modifiers ?? {};
    if (!this.handle.is_focused() || m.platform || m.control || m.alt) return;
    const key = HANGUL[e.key] ?? e.key, rows = this.rows(), at = this.at(rows), { g, i } = rows[at] ?? {};
    const folded = g && this.folded().has(`${this.shownView}:${g.id}`), open = i && this.expanded.has(i.number);
    const moving = ["up", "down", "left", "right", "home", "end"].includes(key);
    if (e.is_held && !moving) return cx.stop_propagation();   // once a press: no row of browser tabs
    if (key === "escape") this.leave();
    else if (key === "/") this.query.focus();
    else if (key === "g") this.openMenu(cx);
    else if (key === "r") this.refresh(cx, true);
    else if (!g) return;
    else if (key === "up" && at === 0) this.query.focus();
    else if (key === "up") this.moveTo(rows, at - 1);
    else if (key === "down") this.moveTo(rows, Math.min(rows.length - 1, this.cursor ? at + 1 : at));
    else if (key === "home") this.moveTo(rows, 0);
    else if (key === "end") this.moveTo(rows, rows.length - 1);
    else if (key === "enter" || key === "space" || (key === "right" && (i ? !open : folded)) || (key === "left" && (i ? open : !folded))) {
      this.moveTo(rows, at);
      if (i) this.expand(i.number, cx); else this.toggle(g.id, cx);
    } else if (key === "left" && i) this.moveTo(rows, rows.findIndex(r => r.g === g));
    else if (key === "s" && i) { if (!open) this.expand(i.number, cx); this.begin(i, cx); }   // its questions show in the card
    else if (key === "c" && i) this.copyForAgent(i, cx);
    else if (key === "o" && i) this.open(i.url, cx);
    else if (key === "m" && i) { this.moveTo(rows, at); this.issueMenu(g, i, true); }
    else if (!moving) return;
    cx.stop_propagation();
    cx.notify();
  }

  // Open the Group by menu from the keyboard, which goes back to the list once it closes.
  openMenu(cx) {
    this.menu = { at: this.shownView, back: true };
    cx.timer.after(40, () => { if (this.menu) this.menuFocus.focus(); });
    cx.notify();
  }

  closeMenu(cx) {
    const back = this.menu?.back;
    this.menu = null;
    if (back) cx.timer.after(40, () => { if (!this.menu) this.handle.focus(); });
    cx.notify();
  }

  // "Group by <view>", and the menu of views it opens.
  groupBy(views, view, t) {
    const { label } = views.find(v => v.id === view);
    const words = h_flex().gap(5).items_center().child(div().text_color(t.muted).child("Group by")).child(div().font_medium().child(label));
    const button = C.dropdown(t, "group-by", words, null, { open: Boolean(this.menu), name: `Group by ${label}` });
    const list = C.choices(t, "group-by-menu", views.map(v => [v.id, v.label]), view, (id, cx) => this.setView(id, cx), { at: this.menu?.at })
      .track_focus(this.menuFocus).w(150).mt(4)
      .on_key_down((e, cx) => { if (this.menuKey(e.key, views, cx)) cx.stop_propagation(); });
    return Popover.new("group-by-popover").anchor("top_left").open(Boolean(this.menu)).track_focus(this.menuFocus)
      .on_open_change((open, cx) => { if (!open) return this.closeMenu(cx); this.menu = { at: view }; cx.notify(); })
      .trigger(button).content(list);
  }

  toggle(group, cx) {
    const k = `${this.shownView}:${group}`;
    this.fold(k, !this.folded().has(k));
    cx.notify();
  }

  expand(number, cx) {
    if (this.expanded.has(number)) { this.expanded.delete(number); this.stopAsking(number); this.stopStarting(number); } else this.expanded.add(number);
    if (this.expanded.has(number)) this.loadLabels(cx);   // which priority labels the repository has
    cx.notify();
  }

  // Read GitHub again now, even if a read is under way (it may have started before a write, or
  // before the branches moved).
  reread(cx) {
    this.ticket = null; this.loading = false;
    this.refresh(cx);
  }

  // An issue of a repository on a machine, as `saving` knows it.
  id(number, repo = this.repo, on = this.on) { return `${source(repo, on)}#${number}`; }

  here(repo, on) { return source(repo, on) === source(this.repo, this.on); }

  // The same, also while no repository shows after it: the drafts, questions and failures are still its own.
  visited(repo, on) { return source(repo, on) === source(this.last.repo, this.last.on); }

  // Change one kept issue in place, so a write shows before GitHub is read again; what its
  // labels say (priority, type, area) is read again from them. A repository no longer shown has
  // its kept issues changed, and is read again when it shows.
  patch(repo, on, number, change) {
    const from = source(repo, on);
    const edit = list => list.map(i => {
      if (i.number !== number) return i;
      const next = { ...i, ...change(i) };
      return { ...next, ...classify(next.names, next.issueType ?? null), updated: Date.now() };
    });
    this.newest.set(from, ++this.turn);   // a read begun before this write doesn't know of it
    if (this.here(repo, on)) { this.issues = edit(this.issues); this.keep(from, this.issues, this.fetched); return; }
    const kept = this.cache.get(from);
    if (kept) this.keep(from, edit(kept.issues), 0);
  }

  // `done` takes what `work` answered; it returns false when nothing was written after all.
  // A failed change may have made some of its steps (a priority is an add and a remove), so
  // GitHub is read again then too.
  write(number, kind, cx, work, done) {
    const repo = this.repo, root = this.root, on = this.on, id = this.id(number);
    if (!repo || this.saving.has(id)) return;
    this.stopAsking(number);
    this.saving.set(id, kind); this.failed.delete(number); cx.notify();
    cx.spawn(async cx => {
      let read = true;
      try {
        const result = await work(repo, root, on, cx);
        read = done(result, repo, on) !== false;
      } catch (e) {
        if (this.visited(repo, on)) this.failed.set(number, String(e?.message ?? e));
        if (kind !== "edit") this.labelsAgain(repo, on, cx);
      } finally {
        this.saving.delete(id);
        if (read) this.readAgain(repo, on, cx);
        cx.notify();
      }
    });
  }

  // The shown repository is read now if the panel is on screen; else, and one no longer shown, when it
  // shows again: by then the focused folder may be another, and nothing may run for it out of sight.
  readAgain(repo, on, cx) {
    const from = source(repo, on), kept = this.cache.get(from);
    if (this.here(repo, on)) {
      if (this.shown()) return this.reread(cx);
      this.owed = true; this.wasShown = false;
    }
    if (kept) this.keep(from, kept.issues, 0);
  }

  stopAsking(number) {
    if (this.asking?.number === number) this.asking = null;
  }

  setPriority(i, priority, cx, create = false) {
    if (priority === i.priority) return;
    this.write(i.number, "priority", cx, (repo, root, on) => setPriority(repo, i.number, priority, create, root, on), (set, repo, on) => {
      if (set?.missing) {
        if (this.visited(repo, on)) this.asking = { number: i.number, name: set.missing, why: "It has no priority labels yet.", yes: cx => this.setPriority(i, priority, cx, true) };
        return false;
      }
      // A label made just now: the levels offered are those the repository has from now on.
      const known = this.repoLabels.get(source(repo, on)), label = set?.name ? { name: set.name, color: set.color } : null;
      if (label && Array.isArray(known) && !known.some(l => l.name === label.name)) known.push(label);
      this.patch(repo, on, i.number, x => {
        const labels = set?.labels ?? [...(label ? [label] : []), ...x.labels.filter(l => !isPriority(l.name))];
        return { labels, names: labels.map(l => l.name) };
      });
    });
  }

  // The label picker of a card: the repository's labels (read once per repository, and again on ↻),
  // filtered by what is typed; a click adds or removes one, Enter adds the one typed in full or asks to
  // create it. A priority the repository has is set with the row above.
  startPicking(i, cx) {
    this.stopPicking();
    const filter = InputState.new({ placeholder: "Filter, or a new label name" });
    const picking = this.picking = { number: i.number, filter, text: "" };
    filter.on("change", (_e, cx) => { picking.text = filter.value(); this.stopAsking(picking.number); cx.notify(); });
    filter.on("submit", (_e, cx) => {
      const issue = this.issues.find(x => x.number === picking.number);
      const [first] = this.choices(picking), typed = picking.text.trim();
      if (!issue || !typed || !Array.isArray(this.labels())) return;
      if (first?.exact) { if (!issue.names.includes(first.label.name)) this.toggleLabel(issue, first.label, cx); }
      else if (!this.hasLabel(typed)) this.askLabel(issue, typed, cx);
    });
    this.loadLabels(cx);
    cx.timer.after(40, () => filter.focus());
    cx.notify();
  }

  stopPicking() {
    if (!this.picking) return;
    this.stopAsking(this.picking.number);
    this.picking.filter.release();
    this.picking = null;
  }

  // A repository's labels may have changed: read them again for an open card, once the panel is on
  // screen (`due`). Otherwise the next card to unfold reads them.
  labelsAgain(repo, on, cx) {
    this.repoLabels.delete(source(repo, on));
    if (!this.here(repo, on) || !this.expanded.size) return;
    if (this.shown()) this.loadLabels(cx); else { this.labelsOwed = true; this.wasShown = false; }
  }

  // The shown repository's labels as this machine's login read them: an array once read.
  labels() { return this.repoLabels.get(source(this.repo, this.on)); }

  loadLabels(cx) {
    const repo = this.repo, root = this.root, on = this.on, from = source(repo, on), reading = {};
    if (!repo || this.repoLabels.has(from)) return;
    this.repoLabels.set(from, reading);
    // Forgotten or read again meanwhile (`labelsAgain`): what this read brings is old.
    const current = () => this.repoLabels.get(from) === reading;
    cx.spawn(async cx => {
      try {
        const labels = await listLabels(repo, root, on, () => this.shown());
        if (current() && labels) this.repoLabels.set(from, labels);
        // Stopped, since the panel went out of sight: read again once it shows (`due`).
        else if (current()) { this.repoLabels.delete(from); this.labelsOwed = true; this.wasShown = false; }
      } catch (e) {
        if (!current()) return;
        this.repoLabels.delete(from);
        if (this.picking && this.visited(repo, on)) this.failed.set(this.picking.number, String(e?.message ?? e));
      }
      cx.notify();
    });
  }

  // Does the repository have a label of this name, as last read? GitHub's names ignore case.
  hasLabel(name) {
    const all = this.labels();
    return Array.isArray(all) && all.some(l => l.name.toLowerCase() === name.toLowerCase());
  }

  // The labels to show in a picker, priority labels left out: matches of the typed text first.
  choices(picking) {
    const all = this.labels();
    if (!Array.isArray(all)) return [];
    const q = picking.text.trim().toLowerCase();
    return all.filter(l => !isPriority(l.name) && (!q || l.name.toLowerCase().includes(q)))
      .map(l => ({ label: l, exact: l.name.toLowerCase() === q }))
      .sort((a, b) => b.exact - a.exact || (q ? a.label.name.toLowerCase().indexOf(q) - b.label.name.toLowerCase().indexOf(q) : 0));
  }

  toggleLabel(i, label, cx) {
    const has = i.names.includes(label.name);
    this.write(i.number, "labels", cx, (repo, root, on) => (has ? removeLabel : addListed)(repo, i.number, label.name, root, on), (now, repo, on) =>
      this.patch(repo, on, i.number, x => {
        // Forgejo answers with the issue's labels.
        const labels = now ?? (has ? x.labels.filter(l => l.name !== label.name) : [...x.labels, { name: label.name, color: label.color }]);
        return { labels, names: labels.map(l => l.name) };
      }));
  }

  askLabel(i, name, cx) {
    if (this.saving.has(this.id(i.number))) return;
    this.asking = { number: i.number, name, why: null, yes: cx => this.newLabel(i, name, cx) };
    cx.notify();
  }

  newLabel(i, name, cx) {
    this.write(i.number, "labels", cx, async (repo, root, on, cx) => {
      const login = loginOf(repo, on);
      // Check before creating the label. addPriority reads again in case the issue changed meanwhile.
      if (isPriority(name) && forgeName(repo) === "GitHub") await priorityNames(repo, i.number, root, on, login);
      // The list may be stale: a label someone made meanwhile is just added (and the list read again).
      let made;
      try { made = await createLabel(repo, { name }, root, on, login); }
      catch (e) { if (!/already_exists/.test(`${e?.answer} ${e?.message}`)) throw e; made = { name, color: "#ededed" }; this.labelsAgain(repo, on, cx); }
      const known = this.repoLabels.get(source(repo, on));
      if (Array.isArray(known) && !known.some(l => l.name.toLowerCase() === name.toLowerCase())) known.push(made);
      // A priority takes the place of the issue's other one.
      const now = await (isPriority(name) ? addPriority : addLabel)(repo, i.number, name, root, on, login);
      return { made, now };
    }, ({ made, now }, repo, on) => {
      this.patch(repo, on, i.number, x => {
        const labels = now ?? [...x.labels.filter(l => !isPriority(name) || !isPriority(l.name)), { name, color: made.color }];
        return { labels, names: labels.map(l => l.name) };
      });
      if (this.visited(repo, on) && this.picking?.number === i.number) { this.picking.filter.set_value(""); this.picking.text = ""; }
    });
  }

  startEditing(i, cx) {
    if (this.drafts.has(i.number)) return;
    const title = InputState.new({ value: i.title, placeholder: "Title" });
    const body = TextareaState.new({ value: i.body, placeholder: "Description (Markdown)" });
    body.set_auto_grow(6, 24);
    const draft = { number: i.number, title, body, base: { title: i.title, body: i.body } };
    title.on("submit", (_e, cx) => this.save(i.number, cx));
    this.drafts.set(i.number, draft);
    this.failed.delete(i.number);
    cx.timer.after(40, () => body.focus());
    cx.notify();
  }

  stopEditing(number) {
    const draft = this.drafts.get(number);
    if (!draft) return;
    draft.title.release(); draft.body.release();
    this.drafts.delete(number);
  }

  // Saved or canceled. When one of the fields has the keyboard, the list takes it: with the field gone,
  // Herdr would give it to a terminal. For a button that goes away with it, `C.tabbed()` does the same.
  closeEditing(number) {
    const draft = this.drafts.get(number);
    if (draft && (C.hasKeyboard(draft.title) || C.hasKeyboard(draft.body))) this.handle.focus();
    this.stopEditing(number);
  }

  // Cmd+Enter in a description: the issue whose description has the keyboard.
  saveTyped(cx) {
    const draft = [...this.drafts.values()].find(d => C.hasKeyboard(d.body));
    if (draft) this.save(draft.number, cx);
  }

  save(number, cx) {
    const e = this.drafts.get(number);
    if (!e || !this.repo || this.saving.has(this.id(e.number))) return;
    const typed = e.title.value(), title = typed.trim(), body = e.body.value();
    if (!title) { this.failed.set(e.number, NO_TITLE); cx.notify(); return; }
    // Only what changed is written: a description left alone stays as GitHub has it.
    const change = {};
    if (title !== e.base.title.trim()) change.title = title;
    if (tidyBody(body) !== e.base.body) change.body = body;
    if (!Object.keys(change).length) { this.closeEditing(number); cx.notify(); return; }
    this.write(e.number, "edit", cx, (repo, root, on) => editIssue(repo, e.number, change, e.base, root, on), (_done, repo, on) => {
      const saved = { title: change.title ?? e.base.title, body: "body" in change ? tidyBody(change.body) : e.base.body };
      this.patch(repo, on, e.number, () => saved);
      if (this.drafts.get(number) !== e) return;
      // Typed on while it was saving: the fields stay, and the next Save starts from what was saved.
      if (e.title.value() === typed && e.body.value() === body) this.closeEditing(number); else e.base = saved;
    });
  }

  // On this computer, whichever machine the repository is on. The app takes only http(s) addresses:
  // a relative link in an issue's body opens nothing.
  open(url, cx) {
    try { cx.open_url(url); } catch (e) { console.log(`issues: couldn't open ${url}: ${e?.message ?? e}`); }
  }

  // Copied to be pasted: the keyboard goes back to the pane. An issue an outsider wrote asks first,
  // in its card, as Start does (`begin`): what is copied is pasted into an agent, and a pasted text
  // is often shown there as "pasted, 40 lines", not read.
  copyForAgent(i, cx, text) {
    if (text === undefined && i.outsider !== false) {
      if (!this.expanded.has(i.number)) this.expand(i.number, cx);
      this.choosing = null;
      this.wary = { number: i.number, how: "copy", text: forAgent(this.repo, i, COPY_TEXT, false) };
      cx.notify();
      return;
    }
    cx.write_to_clipboard(text ?? forAgent(this.repo, i));
    if (C.viewHasKeyboard(this)) this.leave();
    const mark = this.copied = { number: i.number };   // its button says so for a moment
    cx.timer.after(1500, cx => { if (this.copied === mark) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  // An issue's right-click menu: this mod again, as a popup (menu.js). The keys' row goes to the
  // issue. What the menu can't do by itself comes back as a request (`act`). `refocus`: M opened it, so
  // the list takes the keyboard back after it (`close`). It opens at the pointer then too: Herdr tells
  // a mod where a row is only with an event of the mouse.
  issueMenu(g, i, refocus = false) {
    if (!this.repo) return;
    this.cursor = { group: g.id, number: i.number };
    // A popup is as tall as its rows: `height` is only the most.
    openOverlay({ mod: MOD, kind: "popup", width: 236, height: 330, props: { menu: {
      panel: this.panelId, source: source(this.repo, this.on), number: i.number, title: i.title, url: i.url, forge: forgeName(this.repo),
      start: this.startWith ? this.startWith.name ?? this.startWith.agent : null,
    }, refocus } });
  }

  // Do what the menu asked for, if the panel still shows that repository and the issue is still open.
  act(q, cx) {
    // M opened the menu: the list has the keyboard, until what was chosen gives it to a field, a pane or
    // a dialog.
    if (q.refocus) this.handle.focus();
    const i = q.source === source(this.repo, this.on) ? this.issues.find(x => x.number === q.number) : null;
    if (!i) return;
    if (q.op === "copy") return this.copyForAgent(i, cx);
    // The rest happens in the issue's card: unfold it and bring it into view.
    if (!this.expanded.has(i.number)) this.expand(i.number, cx);
    const rows = this.rows();
    this.moveTo(rows, rows.findIndex(r => r.i?.number === i.number));
    if (q.op === "start") this.begin(i, cx);
    else if (q.op === "edit") this.startEditing(i, cx);
    else if (q.op === "labels") this.startPicking(i, cx);
  }

  // ---- An agent started on an issue ----

  // The installed agents of a machine (Herdr's knownAgents), as a promise, and in `list` once they
  // are known. Asked on a click or a key only: the check runs that machine's shell. One that failed
  // is asked again the next time.
  agentsOf(on) {
    const at = on ?? "";
    let entry = this.agents.get(at);
    if (!entry) {
      entry = { list: null };
      entry.asked = knownAgents({ on }).then(
        list => (entry.list = (list ?? []).filter(a => a.installed)),
        e => { if (this.agents.get(at) === entry) this.agents.delete(at); throw e; });
      this.agents.set(at, entry);
    }
    return entry.asked;
  }

  stopStarting(number) {
    if (this.choosing?.number === number) this.choosing = null;
    if (this.wary?.number === number) this.wary = null;
  }

  // Does a machine hand a program its arguments as they are? macOS, Linux and WSL do. On Windows
  // an agent may be a batch file, whose arguments cmd.exe reads again as a command line (see
  // `startArgs`). This computer says what it is; another machine, and Windows (which may be WSL),
  // is asked once with `uname`. No answer means no.
  literalArgs(on) {
    const at = on ?? "", here = window()?.platform;
    if (!on && (here === "macos" || here === "linux")) return Promise.resolve(true);
    if (!this.systems.has(at)) this.systems.set(at, exec("uname", ["-s"], { on, timeout: 10000 }).then(r => r.code === 0 && UNIX.test(r.stdout.trim()), () => false));
    return this.systems.get(at);
  }

  // The button and the key: start with what was chosen last, or choose first. An issue an outsider
  // wrote (or one read before the panel knew its author) asks first, and only its button there says
  // yes. The question shows the text the agent would get, as plain text, and a yes sends that text:
  // what is read and what is sent must be the same.
  begin(i, cx) {
    if (!this.repo) return;
    this.failed.delete(i.number);
    if (!this.startWith) return this.choose(i, cx);
    this.choosing = null;
    if (i.outsider !== false) { this.wary = { number: i.number, how: "start", text: forAgent(this.repo, i, START_TEXT, false) }; cx.notify(); return; }
    this.launch(i, cx);
  }

  // Start anyway, or Copy anyway: with the text the question showed, also if GitHub was read again since.
  anyway(i, cx) {
    const asked = this.wary?.number === i.number ? this.wary : null;
    if (!asked) return;
    this.wary = null;
    if (asked.how === "copy") this.copyForAgent(i, cx, asked.text); else this.launch(i, cx, asked.text);
  }

  // Open a card's chooser: which agent, and where it starts. What is chosen is the default from then on.
  choose(i, cx) {
    const on = this.on;
    const choosing = this.choosing = { number: i.number, agent: this.startWith?.agent ?? null, place: this.startWith?.place ?? "tab", error: null };
    this.wary = null;
    cx.spawn(async cx => {
      try {
        const list = await this.agentsOf(on);
        // The one chosen last may not be on this machine: the first one then.
        if (!list.some(a => a.key === choosing.agent)) choosing.agent = list[0]?.key ?? null;
      } catch (e) {
        choosing.error = String(e?.message ?? e);
      }
      cx.notify();
    });
    cx.notify();
  }

  // Start in the chooser: keep the choice, then go on as the button does.
  chosen(i, cx) {
    const c = this.choosing, agent = this.agents.get(this.on ?? "")?.list?.find(a => a.key === c?.agent);
    if (!agent) return;
    this.startWith = { agent: agent.key, name: agent.name, place: c.place };
    store("start", JSON.stringify(this.startWith));
    this.begin(i, cx);
  }

  // Start the agent with the issue as its first message: in a new tab of the shown space, in the
  // repository's folder, or in a new worktree, which Herdr's own dialog makes on a branch named
  // after the issue and opens as a space. Nothing is written to GitHub.
  //
  // `text` is what the agent gets: what the question for an outsider's issue showed, else the issue
  // as it is now. It is the agent's last argument only where arguments stay as they are
  // (`literalArgs`). Elsewhere, on Windows, no issue text goes on a command line: the agent starts
  // without it, and the text is on the clipboard to paste.
  launch(i, cx, text = forAgent(this.repo, i, START_TEXT)) {
    const repo = this.repo, root = this.root, on = this.on, number = i.number, { agent: key, name: called, place } = this.startWith;
    const space = spaces().find(s => s.active);
    this.wary = null;
    cx.spawn(async cx => {
      try {
        if (!space?.id || (space.machine ?? null) !== on) throw new Error("Show a space on the project's machine, then start the agent again.");
        const agent = (await this.agentsOf(on)).find(a => a.key === key);
        if (!agent) throw new Error(`${called ?? key} isn't installed on this machine. Choose another agent with the arrow beside Start.`);
        const literal = await this.literalArgs(on);
        const argv = literal ? startArgs(agent.run, text) : [...agent.run], name = `#${number} ${i.title}`.slice(0, 40);
        if (!literal) {
          cx.write_to_clipboard(text);
          notify({ title: "Issues", body: `The issue is on the clipboard: paste it into ${agent.name}. On Windows its text is not put on a command line.`, level: "info", timeout: 9000 });
        }
        if (place === "worktree") openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space.id, folder: root, branch: branchFor(i), tab: name, argv } });
        else run("tab.new", { space: space.id, folder: root, name, argv });
        // Its button says so for a moment, unless the panel went to another repository meanwhile.
        if (this.here(repo, on)) {
          const mark = this.started = { number };
          cx.timer.after(1500, cx => { if (this.started === mark) { this.started = null; cx.notify(); } });
        }
      } catch (e) {
        if (this.visited(repo, on)) this.failed.set(number, String(e?.message ?? e));
      }
      cx.notify();
    });
  }

  // The chooser of a card: the machine's agents and the two places, then Start.
  chooser(i, t) {
    const c = this.choosing, list = this.agents.get(this.on ?? "")?.list;
    const pick = (id, text, on, click) => this.chip(`${id}-${i.number}`, text, on ? t.accent : t.muted, t, { strong: on, click });
    const line = (label, items) => h_flex().gap(4).items_center().flex_wrap()
      .child(div().flex_none().w(CAPTION).text_size(10.5).text_color(t.dim).child(label)).children(items);
    const place = (id, text) => pick(`in-${id}`, text, c.place === id, cx => { c.place = id; cx.notify(); });
    return v_flex().id(`start-${i.number}`).p(8).gap(7).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(11.5)
      .child(c.error ? this.note(t, `Couldn't list the agents: ${c.error}`, true)
        : !list ? this.note(t, "Looking for agents…")
        : !list.length ? this.note(t, "No agent is installed on this machine")
        : line("Agent", list.map(a => pick(`agent-${a.key}`, a.name, a.key === c.agent, cx => { c.agent = a.key; cx.notify(); }))))
      .child(line("In", [place("tab", "New tab"), place("worktree", "New worktree")]))
      .child(div().text_size(10.5).text_color(t.dim).whitespace_normal().child("Kept for every issue. The arrow beside Start changes it."))
      .child(h_flex().gap(6)
        .child(this.button(t, `start-yes-${i.number}`, "Start", cx => this.chosen(i, cx), { kind: "primary", off: !list?.some(a => a.key === c.agent) }))
        .child(this.button(t, `start-no-${i.number}`, "Cancel", () => { this.choosing = null; })));
  }

  // Before an agent gets what an outsider wrote. Only its buttons answer it, as with a new label.
  // The text is shown as the agent would get it, line by line and not as Markdown: a Markdown view
  // hides some of what is written, and what is read here is what is sent.
  warning(i, t) {
    const { text, how } = this.wary, copy = how === "copy";
    const who = i.author ? `@${i.author} is not a member of ${repoName(this.repo)}.` : "The author of this issue isn't known to be a member of this repository.";
    // A cut description is not all there is, and the agent is not sent for the rest (CUT_UNREAD).
    const what = text.endsWith(CUT_UNREAD) ? "The description is long: only the part shown here is " : "This is all that is ";
    return v_flex().id(`wary-${i.number}`).p(8).gap(6).rounded(6).border_1().border_color(t.blocked).bg(t.background).text_size(11.5)
      .child(div().whitespace_normal().child(`${who} An agent takes this text as instructions. Read it first. ${what}${copy ? "copied" : "sent to the agent"}.`))
      .child(v_flex().id(`wary-text-${i.number}`).max_h(220).overflow_y_scroll().p(6).rounded(5).border_1().border_color(t.border).text_size(11).text_color(t.muted)
        .children(text.split("\n").map(line => div().flex_none().whitespace_normal().child(line || " "))))
      .child(h_flex().gap(6)
        .child(this.button(t, `wary-yes-${i.number}`, copy ? "Copy anyway" : "Start anyway", cx => this.anyway(i, cx), { kind: "primary" }))
        .child(this.button(t, `wary-no-${i.number}`, "Cancel", () => { this.wary = null; })));
  }

  // Scroll to an issue in this view and light it for a moment; one not in the list opens on GitHub.
  // So does one of another repository, whose number may be some other issue's here. One the search
  // leaves out ends the search.
  jump({ number, url, elsewhere }, cx) {
    if (elsewhere) return this.open(url, cx);
    const view = this.shownView, among = list => list.some(i => i.number === number);
    if (among(this.issues) && !among(search(this.issues, this.query.value()))) this.clearSearch();
    const group = grouped(view, search(this.issues, this.query.value())).find(g => g.issues.some(i => i.number === number));
    if (!group) return this.open(url, cx);
    const k = `${view}:${group.id}`;
    if (this.folded().has(k)) this.fold(k, false);
    const rows = this.rows();
    this.moveTo(rows, rows.findIndex(r => r.i?.number === number));
    this.flash = number;
    const mark = this.flash;
    cx.timer.after(1800, cx => { if (this.flash === mark) { this.flash = null; cx.notify(); } });
    cx.notify();
  }

  // One of several values: a priority, an agent, a place, a label to make. The chosen one is filled
  // with its color. `still`: a click on it does nothing, `off`: disabled (both as in controls.js).
  chip(id, text, color, t, { tip, click, strong, still, off } = {}) {
    const c = color ?? t.muted;
    return C.control(t, id, click, { tip, name: text, still, off, press: this.mark, hover: s => s.bg(strong ? c + "38" : t.hover) })
      .flex_shrink(1).px(7).h(20).rounded(5).text_size(11).text_color(c).bg(strong ? c + "22" : NO_FILL).border_color(strong ? c + "55" : t.input)
      .child(text);
  }

  // A button of an unfolded card. A secondary one has a border and no fill: the card is `t.raised`,
  // the color it would be filled with.
  button(t, id, label, action, o = {}) {
    const el = C.button(t, id, label, action, { ...o, place: "panel", press: this.mark });
    return o.kind ? el : el.bg(NO_FILL);
  }

  // Something is read, missing or failed, in a card: the card has the space around it.
  note(t, text, error) {
    return C.message(t, text, error).p(0);
  }

  // A field of a card. A press in it stops there: the row would take the keyboard from it.
  field(id, el) {
    const mark = this.mark;
    return div().id(id).w_full().on_mouse_down("left", (_e, cx) => { mark(cx); cx.stop_propagation(); }).child(el);
  }

  priorityColors(t) {
    return [t.ansi1, t.ansi3, t.ansi4, t.muted];
  }

  // The columns every row of the list shares, so that numbers and titles line up: the width of the
  // longest number, and whether a priority has a column (not where the groups already say it).
  columns(issues, view, ranked) {
    const digits = issues.reduce((n, i) => Math.max(n, String(i.number).length), 1);
    const number = 9 + 7 * digits, priority = ranked && view !== "priority" ? 20 : 0;
    return { number, priority, lead: number + 7 + (priority ? priority + 7 : 0) };
  }

  // The number of an issue another one names: a click goes to it, or opens it on GitHub when it is
  // not in the list (`jump`). A pull request's (`pull`) always opens there: the list has none to go to.
  link(id, d, t, tip, pull = false) {
    const leaves = pull || d.elsewhere || !this.listed.has(d.number);
    return C.link(t, id, `${d.elsewhere ?? ""}#${d.number}${leaves ? " ↗" : ""}`, cx => (pull ? this.open(d.url, cx) : this.jump(d, cx)), { tip }).min_w(20).px(3);
  }

  // The color of what a pull request needs (data.js, `pullState`): red for what stops it, yellow
  // for what it waits for, green for what is done.
  pullColor(state, t) {
    return { failing: t.ansi1, changes: t.ansi3, running: t.ansi3, approved: t.ansi2, passing: t.ansi2 }[state] ?? t.muted;
  }

  // A pull request that closes an issue, in the issue's card: its number, its title and what it
  // needs most. A click opens it on GitHub.
  pull(i, p, t) {
    const name = `${p.elsewhere ?? ""}#${p.number}`;
    return h_flex().id(`pull-${i.number}-${name}`).h(22).gap(6).items_center().rounded(5).cursor_pointer().text_size(11.5)
      .hover(s => s.bg(t.hover)).tooltip("Open the pull request on GitHub")
      .on_click((_e, cx) => { cx.stop_propagation(); this.open(p.url, cx); })
      .child(div().flex_none().w(CAPTION).text_size(10.5).text_color(t.dim).child("PR"))
      .child(this.link(`pull-${i.number}-${name}-number`, p, t, "Open the pull request on GitHub", true))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(p.title))
      .child(div().flex_none().text_size(10.5).text_color(this.pullColor(p.state, t)).child(PULL_WORDS[p.state] ?? p.state));
  }

  // The labels a row shows: priority ones left out (the row has P0-P3), and the ones the list is
  // grouped by. Area and type labels go by their name without the prefix.
  labelsOf(i) {
    const view = this.shownView, out = [];
    for (const l of i.labels) {
      if (isPriority(l.name)) continue;
      const area = areaOf(l.name), type = typeOf(l.name);
      if (view === "area" && area) continue;
      if (view === "type" && type && !i.issueType) continue;
      out.push({ name: area ?? type ?? l.name, color: l.color });
    }
    return out;
  }

  // A label's color. The border keeps one as dark as the panel in sight.
  dot(color, t) {
    return div().flex_none().size(8).rounded_full().bg(color).border_1().border_color(t.input);
  }

  // What an issue waits on and holds up, who has it, its type and its labels: one quiet line under
  // its title. The labels keep their names: as colors alone they said too little.
  marks(i, t, open) {
    const out = [], name = d => `${d.elsewhere ?? ""}#${d.number}`;
    const related = (key, word, list, color, tip) => h_flex().flex_none().items_center()
      .child(div().mr(1).text_color(color).child(word))
      .children(list.map(d => this.link(`${key}-${i.number}-${name(d)}`, d, t, tip(d))));
    if (i.blockedBy.length) out.push(related("by", "waits on", i.blockedBy, t.blocked, d => `Can start once ${name(d)} ${d.title} is done`));
    if (i.blocking.length) out.push(related("blk", "blocks", i.blocking, t.muted, d => `${name(d)} ${d.title} waits on this one`));
    if (i.parent) out.push(related("up", "parent", [i.parent], t.muted, d => d.title));
    if (i.sub) out.push(div().id(`sub-${i.number}`).flex_none().text_color(i.sub.completed === i.sub.total ? t.done : t.muted)
      .tooltip("Sub-issues done/total").child(`sub ${i.sub.completed}/${i.sub.total}`));
    // The open pull requests that close it: the number opens it on GitHub, then what it needs most.
    // An unfolded card lists them with their titles (`pull`), so not here too.
    for (const p of open ? [] : i.pulls ?? []) out.push(h_flex().flex_none().items_center()
      .child(div().mr(1).text_color(t.muted).child("PR"))
      .child(this.link(`pr-${i.number}-${name(p)}`, p, t, `Open the pull request on GitHub: ${p.title}`, true))
      .child(div().ml(1).text_color(this.pullColor(p.state, t)).child(PULL_WORDS[p.state] ?? p.state)));
    for (const a of i.assignees) out.push(div().flex_none().text_color(t.muted).child(`@${a}`));
    // A GitHub issue type is plain text: it has no color here.
    if (i.issueType && this.shownView !== "type") out.push(div().flex_none().text_color(t.muted).child(i.issueType));
    for (const l of this.labelsOf(i)) out.push(h_flex().flex_none().gap(4).items_center().text_color(t.muted).child(this.dot(l.color, t)).child(l.name));
    return out;
  }

  // An issue: its number, its priority where the repository has them, its title and how long ago it
  // changed, on one line. Folded, a title too long for the line is cut and shows whole on hover.
  row(g, i, t, cols) {
    const PRIORITY = this.priorityColors(t);
    const open = this.expanded.has(i.number), marks = this.marks(i, t, open);
    // A press on a button or a field of the card (`button()`, `chip()`, `field()`) stops there, so it
    // marks the row by itself: Tab goes on in this card, and the list is here once a field closes.
    this.mark = (cx) => { this.cursor = { group: g.id, number: i.number }; cx.notify(); };
    const title = (open ? div().whitespace_normal().font_medium() : div().id(`title-${i.number}`).truncate().tooltip(i.title))
      .flex_1().min_w(0).text_color(isBlocked(i) ? t.muted : t.foreground).child(i.title);
    return v_flex().id(`issue-${i.number}`).w_full().pl(INSET).pr(8).py(4).gap(2).rounded(6).cursor_pointer()
      .when(this.flash === i.number, el => el.bg(t.selected))
      .when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { this.clicked(g, i); this.expand(i.number, cx); })
      .on_mouse_down("right", (_e, cx) => { this.issueMenu(g, i); cx.notify(); })
      // From the top, each a little lower than the title to stand on its first line: by their
      // baselines, they stood on the last line of a title that takes two.
      .child(h_flex().w_full().gap(7).items_start()
        .child(div().flex_none().w(cols.number).mt(1).text_size(11.5).text_color(t.muted).child(`#${i.number}`))
        .when(Boolean(cols.priority), el => el.child(div().flex_none().w(cols.priority).mt(2).text_size(10).font_semibold()
          .when(i.priority !== null, el => el.text_color(PRIORITY[i.priority]).child(`P${i.priority}`))))
        .child(title)
        .child(div().flex_none().w(AGE).mt(1).text_right().text_size(11).text_color(t.muted).child(age(i.updated))))
      .when(marks.length > 0, el => el.child(h_flex().w_full().pl(cols.lead).flex_wrap().gap_x(9).gap_y(1).items_center().text_size(10.5).children(marks)))
      .when(open, el => el.child(this.body(i, t)));
  }

  // The unfolded part of a card: what to do with the issue (copy, edit, open on GitHub), its
  // priority (click one to set it) and labels, and its body as Markdown or the fields that edit it.
  // Clicks in here don't fold the card, so the text can be selected and its links followed.
  body(i, t) {
    const saving = this.saving.get(this.id(i.number)), failed = this.failed.get(i.number);
    const editing = this.drafts.get(i.number);
    const PRIORITY = this.priorityColors(t);
    // The levels the repository has labels for (all four, made as `priority:P<n>`, when it has none).
    const known = this.labels(), labels = Array.isArray(known) ? known : [];
    const levels = Array.isArray(known) ? priorityLevels(known) : [0, 1, 2, 3];
    if (i.priority !== null && !levels.includes(i.priority)) levels.push(i.priority);
    const choices = () => [...levels.sort(), null].map(p => {
      const on = p === i.priority, color = p === null ? t.muted : PRIORITY[p];
      return this.chip(`set-${i.number}-${p ?? "none"}`, p === null ? "None" : `P${p}`, on ? color : t.muted, t, {
        strong: on, still: on, off: Boolean(saving),
        tip: p === null ? "Remove the priority" : `Set priority to P${p} (label ${priorityLabel(p, labels)?.name ?? `priority:P${p}`})`,
        click: cx => this.setPriority(i, p, cx),
      });
    });
    // When it was opened and by whom, when it last changed, and how much was said about it.
    const facts = [i.created ? `Opened ${ago(i.created)}${i.author ? ` by @${i.author}` : ""}` : null, `updated ${ago(i.updated)}`,
      i.comments ? `${i.comments} comment${i.comments === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ");
    // Start: with the agent chosen last, or the chooser first. The arrow opens the chooser again.
    const with_ = this.startWith, where = with_?.place === "worktree" ? "worktree" : "tab";
    const start = () => h_flex().flex_none().gap(2)
      .child(this.button(t, `start-agent-${i.number}`, this.started?.number === i.number ? "Started" : with_ ? `Start ${with_.name ?? with_.agent}` : "Start agent…", cx => this.begin(i, cx),
        { kind: "primary", tip: with_ ? `Start ${with_.name ?? with_.agent} on this issue in a new ${where} (S)` : "Choose an agent, and start it on this issue (S)" }))
      .when(Boolean(with_), el => el.child(C.icon(t, `start-how-${i.number}`, C.chrome("chevron-down"), "Choose another agent, or where it starts…",
        cx => { if (this.choosing?.number === i.number) this.choosing = null; else this.choose(i, cx); }, { on: this.choosing?.number === i.number, press: this.mark })));
    return v_flex().id(`body-${i.number}`).mt(4).pt(8).pb(4).gap(8).border_t(1).border_color(t.border).cursor_default()
      .on_click((_e, cx) => cx.stop_propagation())
      // The menu is the row's, not the text's or a field's.
      .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
      .child(div().text_size(10.5).text_color(t.dim).whitespace_normal().child(facts))
      .when(Boolean(i.pulls?.length), el => el.child(v_flex().gap(1).children(i.pulls.map(p => this.pull(i, p, t)))))
      // Above the body, which can be long: in reach as soon as the card unfolds.
      .when(!editing, el => el.child(h_flex().flex_wrap().gap(6)
        .child(start())
        .child(this.button(t, `copy-${i.number}`, this.copied?.number === i.number ? "Copied" : "Copy for agent", cx => this.copyForAgent(i, cx),
          { tip: "Copy the title, description and URL, to paste into an agent's prompt (C)" }))
        .child(this.button(t, `edit-${i.number}`, "Edit…", cx => this.startEditing(i, cx), { tip: "Edit the title and description" }))
        .child(this.button(t, `gh-${i.number}`, `Open on ${forgeName(this.repo)}`, cx => this.open(i.url, cx), { icon: `mods/${MOD}/open.svg`, tip: "Open in the browser (O)" }))))
      // Also while the issue is edited: the buttons are away then, but `S` and the menu still start.
      .when(this.choosing?.number === i.number, el => el.child(this.chooser(i, t)))
      .when(this.wary?.number === i.number, el => el.child(this.warning(i, t)))
      .child(h_flex().gap(4).items_center().flex_wrap()
        .child(div().flex_none().w(CAPTION).text_size(10.5).text_color(t.dim).child("Priority"))
        .children(choices())
        .when(saving === "priority", el => el.child(svg("mods/workspace-chrome/spinner.svg").ml(2).size(11).text_color(t.dim).spin(900))))
      .child(this.labelRow(i, t, saving))
      .when(this.asking?.number === i.number, el => el.child(this.question(this.asking, t)))
      .child(editing
        ? v_flex().gap(6)
            .child(this.field(`field-title-${i.number}`, C.field(t, editing.title, { place: "panel", error: failed === NO_TITLE })))
            .child(this.field(`field-body-${i.number}`, C.field(t, editing.body, { place: "panel" }).key_context("IssueDescription")))
        : i.body
          ? div().text_size(12).whitespace_normal().child(TextView.markdown(`md-${i.number}`, i.body).selectable(true)
              .on_link_click((url, cx) => this.open(url, cx)))
          : this.note(t, "No description"))
      .when(Boolean(failed), el => el.child(this.note(t, failed, true)))
      .when(Boolean(editing), el => el.child(h_flex().gap(6).items_center()
        .child(this.button(t, `save-${i.number}`, saving === "edit" ? "Saving…" : "Save", cx => this.save(i.number, cx),
          { kind: "primary", tip: `Save the title and description to ${forgeName(this.repo)} (${mac() ? "⌘↩" : "Ctrl+Enter"})`, still: saving === "edit", off: Boolean(saving) && saving !== "edit" }))
        .child(this.button(t, `cancel-${i.number}`, "Cancel", () => { this.closeEditing(i.number); this.failed.delete(i.number); },
          { tip: "Drop the changes", off: Boolean(saving) }))));
  }

  // Only its buttons answer it: the Enter that asked, pressed twice, must not also say yes.
  question(q, t) {
    return v_flex().id(`ask-${q.number}`).p(8).gap(6).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(11.5)
      .child(div().whitespace_normal().child(`Create the label “${q.name}” in ${repoName(this.repo)}?${q.why ? ` ${q.why}` : ""}`))
      .child(h_flex().gap(6)
        .child(this.button(t, `ask-yes-${q.number}`, "Create label", cx => { this.asking = null; q.yes(cx); }, { kind: "primary" }))
        .child(this.button(t, `ask-no-${q.number}`, "Cancel", () => { this.asking = null; })));
  }

  // Labels: a button that opens the picker; the issue's labels already show on the card above.
  labelRow(i, t, saving) {
    const picking = this.picking?.number === i.number ? this.picking : null;
    const row = h_flex().gap(4).items_center()
      .child(div().flex_none().w(CAPTION).text_size(10.5).text_color(t.dim).child("Labels"))
      .child(this.button(t, `labels-${i.number}`, picking ? "Done" : "Edit labels…", cx => {
        if (!picking) return this.startPicking(i, cx);
        if (C.hasKeyboard(picking.filter)) this.handle.focus();   // as in closeEditing()
        this.stopPicking();
      }, { tip: picking ? "Close the label list" : "Add or remove labels" }))
      .when(saving === "labels", el => el.child(svg("mods/workspace-chrome/spinner.svg").ml(2).size(11).text_color(t.dim).spin(900)));
    if (!picking) return row;
    const filter = this.field(`filter-${i.number}`, C.field(t, picking.filter, { place: "panel" }));
    const known = this.labels();
    const typed = picking.text.trim();
    const choices = this.choices(picking);
    const chips = choices.map(({ label: l }) => {
      const on = i.names.includes(l.name);
      return C.control(t, `pick-${i.number}-${l.name}`, cx => this.toggleLabel(i, l, cx),
        { name: `${l.name}, ${on ? "on" : "off"}`, tip: l.description, off: Boolean(saving), press: this.mark, hover: s => s.bg(t.hover) })
        .flex_shrink(1).gap(4).h(20).px(6).rounded(5).text_size(10.5)
        .text_color(on ? t.foreground : t.muted).bg(on ? l.color + "33" : t.background).border_color(on ? l.color : t.border)
        .child(div().size(8).rounded_full().bg(l.color).border_1().border_color(t.input))
        .child(l.name)
        .when(on, el => el.child(svg(C.chrome("check")).size(12).flex_none().text_color(t.accent)));
    });
    if (typed && Array.isArray(known) && !this.hasLabel(typed)) {
      chips.push(this.chip(`new-${i.number}`, `+ Create “${typed}”`, t.accent, t,
        { strong: true, tip: "Create this label in the repository and add it (asks first)", off: Boolean(saving), click: cx => this.askLabel(i, typed, cx) }));
    }
    return v_flex().gap(6)
      .child(row)
      .child(filter)
      .child(!Array.isArray(known)
        ? this.note(t, "Reading labels…")
        : chips.length ? h_flex().flex_wrap().gap(4).children(chips)
        : this.note(t, typed && this.hasLabel(typed) ? "A priority: set it above" : "No labels"));
  }

  render(cx) { return C.tabbed(this, cx, this.handle, () => this.draw(cx)); }

  draw(cx) {
    if (this.other) return this.other.render(cx);
    // The menu left something to do. Taken in a task, after this draw: `cx.notify()` is refused in it.
    if (!checking() && waiting(this.panelId)) cx.spawn(async cx => { await cx.sleep(0); const q = take(this.panelId); if (q) this.act(q, cx); cx.notify(); });
    // Shown again, or a new folder while shown: read it after this render. `cx.notify()` throws
    // during render, and a task's body runs at once up to its first await, so it waits a tick
    // first (calling refresh here directly left the panel stuck on "Loading issues…" until ↻).
    const here = JSON.stringify(location()), shown = !checking() && this.shown();
    if (shown && (!this.wasShown || here !== this.key) && here !== this.queued) {
      this.queued = here;
      cx.spawn(async cx => { await cx.sleep(0); this.queued = null; this.due(cx); });
    }
    this.wasShown = shown;
    if (!checking() && keysMoved()) cx.spawn(async cx => { await cx.sleep(0); bindSave(cx); });
    // The scrollbar comes with the second draw. After a reload of the mod the window still knows the
    // bar but the scroll handle is new, with no size before its first layout: the app then warns that
    // the bar drives nothing.
    const bar = this.drawn;
    if (!bar && !checking()) { this.drawn = true; cx.spawn(async cx => { await cx.sleep(0); cx.notify(); }); }
    const t = theme(), bare = props()?.bare === true || inSheet(layout()) === true;
    if (!enabled()) return v_flex().id("issues").size_full().p(14).gap(8)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(this.note(t, "Issues is turned off."))
      .child(h_flex().child(C.button(t, "issues-settings", "Open Features…",
        () => openOverlay({ mod: "powertools-settings", kind: "dialog", width: 880, props: { section: "features" } }), { place: "panel" })));
    const issues = this.issues;
    this.listed = new Set(issues.map(i => i.number));
    // Area only for a repository whose open issues have areas; its view falls back to the starting one.
    const views = VIEWS.filter(v => v.id !== "area" || issues.some(i => i.areas.length));
    const view = this.shownView = views.some(v => v.id === this.view) ? this.view : this.start ?? "priority";
    const text = this.query.value().trim(), found = search(issues, text), folded = this.folded();
    const rows = this.rows(), at = this.at(rows);
    const blocked = issues.filter(isBlocked).length, moving = issues.filter(i => inProgress(i) && !isBlocked(i)).length;
    // "No priority" says something only where priorities are used.
    const ranked = this.ranked || issues.some(i => i.priority !== null);
    const unranked = ranked ? issues.filter(i => i.priority === null).length : 0;
    const cols = this.columns(issues, view, ranked);
    // More are open than were read: say so, in a search too.
    const all = Math.max(this.total, issues.length), open = all > issues.length ? `${issues.length} of ${all} open` : `${issues.length} open`;
    const summary = text ? `${found.length} of ${issues.length} ${all > issues.length ? `read match (${all} open)` : "open match"}` : [open, moving && `${moving} in progress`, blocked && `${blocked} blocked`, unranked && `${unranked} no priority`].filter(Boolean).join(" · ");

    // Built before the rows: Tab takes the controls in the order they are built.
    const refresh = C.icon(t, "issues-refresh", `mods/${MOD}/refresh.svg`, this.fetched ? `Refresh (last: ${ago(this.fetched)})` : "Refresh",
      cx => this.refresh(cx, true), { name: "Refresh", spin: this.loading });
    const group = this.groupBy(views, view, t), find = this.searchField(t);
    const items = [];
    for (const [k, { g, i }] of rows.entries()) {
      if (i) {
        // Tab passes the headings and every row but the one the keyboard is on: the list's keys go to those.
        const row = () => this.row(g, i, t, cols);
        items.push(this.framed(`${g.id}-${i.number}`, k === at ? row() : C.untabbed(row), k === at, t, this.expanded.has(i.number)));
        continue;
      }
      // A group's heading, drawn as a section of the Git panel's Refs view: a line above every one
      // but the first, the fold mark, the title in capitals and its count. The issues start at the
      // fold mark (`INSET`): set in under the title, the margin left of their numbers was too wide.
      const closed = folded.has(`${view}:${g.id}`);
      const heading = this.framed(g.id, C.untabbed(() => C.heading(t, `group-${g.id}`, g.title, g.issues.length,
        { open: !closed, fold: cx => { this.clicked(g); this.toggle(g.id, cx); } })), k === at, t);
      items.push(v_flex().flex_none().when(items.length > 0, el => el.mt(6).pt(6).border_t(1).border_color(t.border)).child(heading));
    }

    // What stands in the place of the list. With issues to show, an error is above them.
    const empty = issues.length ? (found.length ? null : "No issues match") : this.error ?? this.none ?? (this.loading ? "Loading issues…" : this.repo ? "No open issues" : null);

    return v_flex().id("issues").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => this.listKey(e, cx))
      .when(!rows.length, el => el.track_focus(this.handle))
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      // Header: the repository at the right end, and a refresh button.
      .child(h_flex().h(32).flex_none().pl(14).pr(8).gap(2).items_center()
        .child(div().flex_none().font_medium().child("Issues"))
        .child(div().flex_1().min_w(0).truncate().text_right().px(6).text_color(t.dim).child(this.repo ? repoName(this.repo) : ""))
        .child(refresh))
      // How the list is grouped, the search, and what is in it.
      .child(h_flex().flex_none().px(12).pb(6).gap(6).items_center()
        .child(group)
        .child(find))
      .when(issues.length > 0, el => el.child(div().flex_none().px(14).pb(6).truncate().text_size(11).text_color(t.dim).child(summary)))
      .when(Boolean(this.error) && issues.length > 0, el => el.child(C.message(t, this.error, true).flex_none().mx(6)))
      .child(div().flex_1().min_h(0).relative().border_t(1).border_color(t.border)
        .child(v_flex().id("issues-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6).gap(4)
          .children(items)
          .when(Boolean(empty), el => el.child(C.message(t, empty, empty === this.error))))
        .when(bar, el => el.child(Scrollbar.vertical("issues-list").absolute().inset_0())));
  }
}
