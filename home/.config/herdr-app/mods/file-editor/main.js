// A text editor that opens as a pane beside the terminals: the files of a tab as a strip of
// tabs, long lines wrapped (or not, a file at a time), find and replace, Markdown shortcuts and a
// rendered preview, the find bar's matches lit in it too.
//
// One editor a tab. The Files panel (`file-explorer`) and the Search panel (`project-search`)
// split it in with props { tab } and ask for a file through shared state; the editor that
// belongs to that tab takes the request:
//   file-editor.open   { tab, path, on, at, select?, temporary?, aside?, keep? }   path is absolute; on:
//                      the machine, null for here; select: { line (from 1), start, end (in that line) },
//                      what a search found there, to show selected; aside: on the other side;
//                      keep: shown without taking the keyboard (a single click in Files)
//
// The pane has one side or two, left and right or one above the other (`sides`, `split`): each
// has its own strip of tabs, file shown and find bar, and a file is on one side at a time. The
// side that last took the keyboard (`cur`) is the one key commands and requests go to. A side
// left with no file goes. A Markdown file's rendered page can be a tab of the other side while
// its text is edited on this one (a doc with `of`: no file of its own).
//   file-editor.moved  { from, to, on, at, moves? }  a file or a folder was renamed or moved
//                      (moves: [{ from, to }], every item of a move of several)
// And it says which file it shows, for the panel to mark it in the tree:
//   file-editor.shown  { [tab]: { path, on } }  no entry: the tab's editor shows no file
//
// Only whole files are edited: one cut short for its size is shown read-only. A file on another
// machine is saved through a shell script there (remote.js). Nothing is saved until asked
// (`save`), and a save is refused when the file changed since it was read: the editor then asks.
// What is open, and every unsaved text, is kept in this copy's localStorage as it is typed, so
// closing the pane, a reload of the mod or a restart loses nothing.
//
// A file git has is held against the last commit: a strip beside the text marks where its
// lines were added, changed or deleted (diff.js), and next-change and prev-change go there.
//
// The editing itself is Herdr's `Editor`: undo, several cursors (Alt-click, Cmd-Alt-Up/Down),
// indenting, bracket pairs, folding. What this mod adds is in edit.js, and reaches it as key
// commands (keys.json, section `mod:file-editor`): save, find, replace, find-next, find-prev,
// escape, preview, wrap, close, close-all, close-others, close-right, toggle-pin,
// split-right, split-down, rotate, other-side, preview-aside,
// bold, italic, code, strike, link, bullets, numbers, tasks, comment,
// line-up, line-down, duplicate, next-same, next-change, prev-change, search-project.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, TextareaState, Textarea, TextView, v_virtual_list, VirtualListScrollHandle, ScrollHandle, Scrollbar } from "gpui-base";
import { props, shared, setShared, readTextFile, writeTextFile, exec, theme, settings, nextCommand, notify, keys, checking, panes, focused, layout, run, openOverlay, closeOverlay, appHome, window as app } from "herdr";
import { needsGit as nativeWindows } from "./sh.js";
import * as edit from "./edit.js";
import * as diff from "./diff.js";
import * as remote from "./remote.js";
import * as fieldKeys from "./fieldkeys.js";
import * as previews from "./preview.js";
import * as mediaZoom from "./media-zoom.mjs";
import { formatShortcut } from "./shortcut.js";
import { scanMarkdownImages } from "./markdown-images.mjs";
import { closeMedia, mediaFor, prepareMedia, retryMedia } from "./markdown-media.js";
import * as C from "./controls.js";

const MOD = "file-editor";
// The pane's name while it shows no file.
const TITLE = "File Editor";
const OPEN = "file-editor.open", MOVED = "file-editor.moved", SHOWN = "file-editor.shown";
const TAB_ACTION = "file-editor.tab-action";
const TAB_ACTIONS = {
  "close": "Close",
  "close-others": "Close others",
  "close-right": "Close to the right",
  "close-all": "Close all",
};
// A tab's menu: the icons of its items, where another menu has one for the same action, and the
// items that begin a group, under a line.
const MENU_ICONS = {
  "Close": "mods/workspace-chrome/x.svg", "Pin": "mods/workspace-chrome/pin.svg", "Unpin": "mods/workspace-chrome/pin-off.svg",
  "Split right": "mods/workspace-chrome/panel-right.svg", "Split down": "mods/workspace-chrome/panel-bottom.svg",
  "Copy path": `mods/${MOD}/copy.svg`, "Copy relative path": `mods/${MOD}/copy.svg`, "Open history": "mods/workspace-chrome/clock.svg",
};
const MENU_GROUPS = new Set(["split-right", "preview-aside", "copy-path"]);
// The height of an item, and of the line over a group with the room around it.
const MENU_ROW = 31, MENU_LINE = 9;
// The diff pane (`git-diff`), which shows a file's history, and what it reads in shared state.
const DIFF = "git-diff", DIFF_OPEN = "git-diff.open";
// The Search panel (`project-search`), and what it reads in shared state (its header).
const SEARCH = "project-search", ASK = "project-search.toggle-ask";
// A request older than this was left by a window that closed before it was taken.
const FRESH = 10000;
// More text than this is shown cut short, and read-only.
const MOST = 400000;
// How often the file shown is read again, to notice a change made elsewhere (an agent, git),
// and how often the timer asks whether that is due: coming back to Herdr reads at the next tick.
const LOOK_EVERY = 5000, LOOK_TICK = 1000;
// How long after the last key the unsaved text is put in localStorage.
const STASH_AFTER = 800;
// How long after a key the marks of what changed are worked out again, and the least time
// between two looks at what the last commit has.
const MARK_AFTER = 200, HEAD_EVERY = 2000;
// The strip of marks: its width, and the least height of a mark.
const RULER = 8, MARK = 4;
// Herdr 0.1.21 input/base/element.rs uses window pixels for the gutter and
// wrap margin. The scrollbar's hit area (scrollbar.rs) is wider than the margin.
const MIN_DIGITS = 3, FOLD_WIDTH = 18, NUMBER_GAP = 6, RIGHT_MARGIN = 10;
const SCROLLBAR_WIDTH = 16;
// The text's size: the terminals' (as Herdr's own Files preview has it since 0.1.17), else SIZE.
// And how tall a row of it is for that size (GPUI's line height, the golden ratio, on whole
// pixels of the zoomed window).
const SIZE = 13;
const textSize = () => Number(settings()?.font_size) || SIZE;
const rowHeight = (zoom, size) => Math.round(size * 1.618034 * zoom) / zoom;
const NO_MARKS = { marks: [], lines: 1 };
// Going to a change: how many lines around it are brought into sight with it, and how long
// the editor is given to scroll between two moves of the cursor.
const AROUND = 3, MOVE_AFTER = 40;
// How long a place asked for is gone to again, when the file turns out to have changed on disk.
const GOAL_FOR = 3000;
const STORE = "state";
const REFOCUS = 300, REFOCUS_SOON = 60, KEEP_FOR = 1000;
const CSV_WIDTH = 150, CSV_MIN_WIDTH = 64, CSV_MAX_WIDTH = 800, CSV_GUTTER = 52;
const CSV_ROW = 27, CSV_EDIT_ROW = 76;
const csvWidth = width => Math.max(CSV_MIN_WIDTH, Math.min(CSV_MAX_WIDTH, width));
const zoomable = d => d?.media && !d.mediaError && (d.kind === "image" || d.media.pages || (d.kind === "svg" && d.preview));
const mediaViewport = d => d.side.mediaSize ?? { width: 360, height: 360 };
const mediaLayout = d => d.media.cache
  ? mediaZoom.pageLayout(d.media, d.media.page, mediaViewport(d), d.mediaView, d.flowY)
  : mediaZoom.layout(mediaZoom.dimensions(d.media.pages ? "pdf" : d.kind, d.media), mediaViewport(d), d.mediaView);
const sameMediaView = (a, b) => a.mode === b.mode && (a.mode === "fit"
  || (a.scale === b.scale && a.panX === b.panX && a.panY === b.panY));
function constrainMedia(d) {
  if (d.mediaView?.mode !== "custom" || !zoomable(d)) return;
  const { scale, panX, panY } = mediaLayout(d);
  d.mediaView = { mode: "custom", scale, panX, panY };
}
const linkModifier = e => (app()?.platform === "macos" ? e.modifiers?.platform : e.modifiers?.control)
  && !e.modifiers?.alt && !e.modifiers?.shift;
function openWeb(url, cx) {
  try { cx.open_url(url); }
  catch { notify({ title: "This is not a valid web link", level: "info" }); }
}
// At most this many of the find bar's matches are lit in the preview: each is a call in render().
const LIT_MOST = 300;
// The most characters of a web address in the bar of source links. Its tooltip has all of it.
const LINK_CHARS = 42;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html", markdown: "md", mdx: "md" };
// The step a task begun in render() waits before it does anything: out of the draw, and
// still this pane's. Not `await null`: that continuation waits in the one job queue every mod
// shares, and runs in whichever view's drain comes first, under that mod's scope. What it then
// makes (a file's EditorState, a task) belongs to that mod and is released when that mod
// reloads, and localStorage goes to that mod's store. A sleep is resumed in this task's own.
// A task begun by a click (sourceLink()) waits the same step, to keep one rule.
const step = cx => cx.sleep(0);

// The two sides. The share of the pane the first one may have, and the width under which a
// side puts its buttons in a row of their own, under its tabs.
const SHARE_MIN = 0.15, SHARE_MAX = 0.85, NARROW = 520;
const share = n => Math.max(SHARE_MIN, Math.min(SHARE_MAX, Number(n) || 0.5));
// A tab is dragged once the pointer is this far from its press. With one side, a drop within
// EDGE of the pane from an edge makes a side there, never from the strip (STRIP tall). Over a
// strip it lands between two tabs: they start STRIP_PAD from the side's edge, TAB_SPACE apart,
// and are TAB_HEIGHT tall.
const DRAG_FROM = 6, EDGE = 0.3, STRIP = 36, STRIP_PAD = 6, TAB_SPACE = 2, TAB_HEIGHT = 26;
const SPLIT_SAYS = { left: "Split left", right: "Split right", up: "Split up", down: "Split down" };

// Resolve dot segments without walking above a filesystem root, drive or network share.
// Only Windows paths treat a backslash as a separator.
function normalizedPath(path, windows) {
  if (windows) path = path.replaceAll("\\", "/");
  const anchor = windows ? path.match(/^(?:[a-z]:\/|\/\/[^/]+\/[^/]+(?:\/|$))/i)?.[0]
    : path.startsWith("/") ? "/" : null;
  if (!anchor) return null;
  const parts = [];
  for (const part of path.slice(anchor.length).split("/")) {
    if (part === "..") {
      // Unix resolves links before .., so removing a segment can change the file.
      if (!windows) return null;
      parts.pop();
    }
    else if (part && part !== ".") parts.push(part);
  }
  return (/^[a-z]:/i.test(anchor) ? anchor.toUpperCase() : anchor) + parts.join("/");
}

const base = path => path.slice(path.lastIndexOf("/") + 1);
const same = (a, b) => Boolean(a && b) && a.start === b.start && a.end === b.end;
const idOf = (path, on) => `${on ?? ""}\n${path}`;
// The tab that shows a file's rendered page on the other side.
const pageOf = id => `page\n${id}`;
// How much the tab block's panes fade when they are not the one in use (the layout's `veil`).
const veilOf = node => (node?.content?.tab ? Number(node.content.pane?.veil) || 0
  : (node?.children ?? []).reduce((found, child) => found || veilOf(child), 0));
// A theme color at `alpha` (two hex digits), when it is a plain #rrggbb.
const tint = (color, alpha) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + alpha : color);
// Whether the selection `sel` is the range `m` of the text.
const selects = (text, m, sel) => same(edit.selectable(text, m), edit.selectable(text, sel));
// The editor's indent for a text (edit.indent()).
const indentOf = d => edit.indent(d.text, d.name);
const codeColors = t => ({
  keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, operator: t.ansi6,
  heading: t.ansi5, list: t.ansi5, code: t.ansi2, quote: t.dim, link: t.ansi4, strong: t.ansi3, emphasis: t.ansi6,
});

// A key as Herdr's own labels write it ("cmd-shift-z": "⇧⌘Z" on a Mac, "Super ⇧ Z" elsewhere).
const keyLabel = chord => formatShortcut(chord, app()?.platform === "macos");
// The key bound to a command, or null. `all`: what keys() says, for several commands at once. It is slow.
function keyOf(command, all = keys()) {
  const bound = all.find(k => k.action === `${MOD}.${command}` && !k.keys.includes(" "));
  return bound ? keyLabel(bound.keys) : null;
}
// What a control says when pointed at: what it does, and the key bound to it.
function hint(text, command) {
  const key = keyOf(command);
  return key ? `${text} (${key})` : text;
}

export default class FileEditor extends View {
  init(_props, cx) {
    const menu = props()?.tabMenu;
    if (menu) {
      this.menu = menu;
      if (menu.file?.tab) {
        this.request = `${menu.editor}-${Math.random()}`;
        setShared("file-explorer.folder", { request: this.request, tab: menu.file.tab });
      }
      this.menuAt = menu.items.findIndex(([, , enabled]) => enabled);
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.tab = props()?.tab ?? null;
    this.editor = `${Date.now()}-${Math.random()}`;
    this.docs = []; // the open files: each side's are its strip, in this order (see load())
    this.sides = [this.newSide()]; // one, or two: left and right, or one above the other
    this.cur = this.sides[0]; // the side that last took the keyboard
    this.split = null; // with two sides: { dir: "right" | "down", ratio: the first side's share }
    this.drag = null; // a tab pressed, or being dragged (pointer())
    this.mediaDrag = null; // the enlarged picture or PDF page being panned
    this.sizing = false; // the line between the sides is being dragged
    this.closing = null;
    this.serial = 0;
    this.seen = { open: 0, moved: Date.now() };
    // The pane's own place for the keyboard, for when no text can take it (the preview, no
    // file): the keys in `mod:file-editor` count only while the keyboard is in this pane.
    this.handle = cx.focus_handle();
    // Keys that need to win inside native text fields: see fieldkeys.js.
    fieldKeys.bind(MOD, cx);
    this.restore(cx);
    // Background work: not in a check, which would leave the loop and the timer stranded.
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) { const command = await nextCommand(); this.command(command, cx); cx.notify(); }
    });
    // Whether the diff pane is installed: a tab's menu offers a file's history only then.
    cx.spawn(async () => { this.diffThere = await readTextFile(`${appHome()}/mods/${DIFF}/mod.json`).then(text => text != null, () => false); });
    // A file on another machine is read again when its tab is shown, not on a timer.
    previews.prune();
    cx.timer.every(LOOK_TICK, cx => this.poll(cx));
  }

  // The timed look at the file shown. Not while Herdr is not the active app; the first tick
  // with Herdr active again looks at once, since the file may have been changed in another
  // app. Only the timer waits: a save, a request and a tab shown look by themselves.
  // `app` is Herdr's `window()`, null in a check.
  poll(cx) {
    if (app()?.active === false) { this.away = true; return; }
    const now = Date.now();
    if (!this.away && now - (this.lookedAt ?? 0) < LOOK_EVERY) return;
    this.away = false; this.lookedAt = now;
    for (const side of this.sides) {
      const d = this.doc(side);
      if (d && !d.on) { this.look(d, cx); this.head(d, cx); }
    }
  }

  // The pane is going (or the app): what was typed is kept for the next time.
  async close() {
    if (this.menu) {
      if (this.request && shared("file-explorer.folder")?.request === this.request) setShared("file-explorer.folder", null);
      return;
    }
    this.store();
    if (this.tab) this.say(null);
    await Promise.all(this.docs.map(d => this.clearMarkdown(d)));
    await Promise.all(this.docs.map(d => previews.discard(d.media?.dir)));
  }

  // A side of the pane: the file it shows (`active`, an id), its find bar and the two fields
  // of it. Its tabs are the docs whose `side` it is.
  newSide() {
    const side = {
      k: this.sideSerial = (this.sideSerial ?? 0) + 1, active: null, mediaSize: null,
      find: { open: false, replacing: false, cs: false, regex: false, matches: [], at: -1, error: null, focused: null },
      query: InputState.new({ placeholder: "Find" }), to: InputState.new({ placeholder: "Replace" }),
      scroll: ScrollHandle.new(), // how far its strip of tabs is scrolled (overStrip())
    };
    side.query.on("change", (_e, cx) => { this.search(true, side); cx.notify(); });
    side.query.on("submit", (e, cx) => { if (e.secondary) this.goTo(cx, side); else this.step(e.shift ? -1 : 1, side); cx.notify(); });
    side.to.on("submit", (_e, cx) => { this.replaceOne(cx, side); cx.notify(); });
    for (const [name, input] of [["query", side.query], ["to", side.to]]) {
      input.on("focus", (_e, cx) => { side.find.focused = name; this.enter(side); this.found(side); cx.notify(); });
      input.on("blur", (_e, cx) => {
        if (side.find.focused === name) {
          this.finishAlignment(side);
          side.find.focused = null;
        }
        cx.notify();
      });
    }
    return side;
  }

  // The keyboard is on `side` now: key commands and requests go there.
  enter(side) {
    if (this.sides.includes(side)) this.cur = side;
  }

  // The file `side` shows.
  doc(side = this.cur) {
    return this.docs.find(d => d.id === side.active) ?? null;
  }

  // Whether `d` is the file its side shows.
  shown(d) {
    return d.side.active === d.id;
  }

  // The tabs of `side`, in its strip's order.
  of(side) {
    return this.docs.filter(d => d.side === side);
  }

  other(side = this.cur) {
    return this.sides.find(s => s !== side) ?? null;
  }

  // The tab that shows `d`'s rendered page on the other side (a doc with `of`), if there is one.
  pageBeside(d) {
    return this.docs.find(o => o.of === d) ?? null;
  }

  // The file `side` shows, when it can be changed now.
  editable(side = this.cur) {
    const d = this.doc(side);
    return d && d.state && !d.readonly && !d.preview ? d : null;
  }

  // What is open and what is unsaved, in localStorage.
  store() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        active: this.sides[0].active,
        ...(this.split ? { split: this.split, shown: this.sides.map(s => s.active), at: this.sides.indexOf(this.cur) } : {}),
        open: this.docs.map(d => {
          const side = this.sides.indexOf(d.side) === 1 ? { side: 1 } : {};
          if (d.of) return { path: d.path, on: d.on, page: true, ...side };
          const cell = this.csvReplacement(d);
          const draft = cell ? d.text.slice(0, cell.range.start) + cell.insert + d.text.slice(cell.range.end) : d.text;
          return { path: d.path, on: d.on, preview: d.preview, wrap: d.wrap, pinned: d.pinned, temporary: d.temporary, ...side,
            ...(d.csvWidths ? { csvWidths: d.csvWidths } : {}),
            ...(d.dirty || Boolean(cell) ? { draft, base: d.base } : {}) };
        }),
      }));
    } catch (e) { console.log(`${MOD}: could not keep the open files: ${e}`); }
  }

  // Soon: once for a burst of typing.
  stash(cx) {
    if (this.stashing) return;
    this.stashing = true;
    cx.timer.after(STASH_AFTER, () => { this.stashing = false; this.store(); });
  }

  restore(cx) {
    let kept = null;
    try { kept = JSON.parse(localStorage.getItem(STORE) ?? "null"); } catch { kept = null; }
    const two = kept?.split?.dir === "right" || kept?.split?.dir === "down";
    if (two) {
      this.sides.push(this.newSide());
      this.split = { dir: kept.split.dir, ratio: share(kept.split.ratio) };
    }
    const pages = [];
    for (const o of kept?.open ?? []) {
      if (typeof o?.path !== "string") continue;
      const side = this.sides[two && o.side === 1 ? 1 : 0];
      if (o.page) pages.push({ id: idOf(o.path, o.on), side });
      else this.load({ ...o, side }, cx, false);
    }
    for (const p of pages) {
      const d = this.docs.find(d => d.id === p.id && d.markdown);
      if (d && d.side !== p.side && !this.pageBeside(d)) this.docs.push(this.pageDoc(d, p.side));
    }
    this.sides.forEach((side, i) => {
      const id = two ? kept.shown?.[i] : kept?.active, mine = this.of(side);
      if (mine.some(d => d.id === id)) side.active = id;
      else if (!mine.some(d => d.id === side.active)) side.active = mine[0]?.id ?? null;
    });
    this.cur = this.sides[two && kept.at === 1 ? 1 : 0];
    this.settle();
    for (const side of this.sides) if (previews.binary(this.doc(side)?.kind)) this.refreshPreview(this.doc(side), cx);
  }

  // Opens `path` on the side the keyboard is on: on the other one for `aside` (made for it when
  // there is none), on `side` when it is given (restore()). One open already is shown where it is.
  // `kept`: what was unsaved the last time ({ draft, base: the file's text the draft began from }).
  load(o, cx, show = true) {
    const id = idOf(o.path, o.on);
    let d = this.docs.find(d => d.id === id);
    // `keep`: the keyboard stays where it is (a single click in Files, which keeps it), and the
    // pane, made the focused one for it, doesn't take it either (arrived()) for KEEP_FOR.
    const grab = show && o.keep !== true;
    // What the last request wants (`want`): the delayed focus below and the one when the text is
    // read follow it, not the request that began them, which may have been overtaken.
    if (show) { this.keptAt = grab ? 0 : Date.now(); this.want = { id, grab }; }
    const want = this.want;
    // Herdr focuses the pane after the click that asked for the file, which can take the
    // keyboard from the text again: so it is taken once more, a moment later.
    if (grab) cx.timer.after(REFOCUS, () => {
      if (this.want !== want) return;
      const d = this.docs.find(d => d.id === id);
      if (d && this.shown(d) && d.side === this.cur && !d.side.find.focused) this.focus();
    });
    // What a search found is gone to a moment later: once the text is drawn, and after
    // Herdr has focused the pane, which takes the keyboard (and so the selection) from it.
    const reveal = d => { if (show && o.select) cx.timer.after(REFOCUS_SOON, cx => { if (this.docs.includes(d) && this.shown(d)) this.reveal(d, o.select, cx); }); };
    // Beside what is here: with nothing here there is nothing to be beside.
    const aside = show && o.aside === true && this.of(this.cur).length > 0;
    if (d) {
      if (show) {
        if (this.doc(d.side) !== d || o.select) this.finishCsv(this.doc(d.side), cx);
        if (!o.temporary) d.temporary = false;
        // Where it is, also when asked for aside: a double click asks twice.
        this.show(d, cx, grab);
        reveal(d);
      }
      return;
    }
    const side = o.side ?? (aside ? this.other() ?? this.addSide("right") : this.cur);
    if (show) this.finishCsv(this.doc(side), cx);
    const draft = typeof o.draft === "string" ? o.draft : null;
    d = {
      id, side, n: ++this.serial, path: o.path, on: o.on ?? null, name: base(o.path), kind: previews.format(o.path),
      state: null, // Herdr's editor for it, once read
      base: o.base ?? null, // the file's text as last read or saved: what a save must still find there. null: no file
      text: draft ?? "", prev: draft ?? "", // preserve a restored draft even before the file is read
      dirty: draft !== null && draft !== (o.base ?? null), readonly: null, // or why, as the pane says it
      preview: Boolean(o.preview), error: null,
      info: null, stats: null, media: null, mediaError: null, page: 1, csvPage: 0, csvColumnPage: 0,
      csvWidths: o.csvWidths && typeof o.csvWidths === "object" ? o.csvWidths : null,
      wrap: o.wrap !== false, // long lines wrapped (the default), or scrolled sideways
      pinned: Boolean(o.pinned),
      temporary: o.temporary === true && !o.pinned && draft === null,
      place: null, picked: "", // the preview's last selection: its range in the text, and what it says
      notice: null, // "changed": on disk under unsaved text (`disk` has it); "gone": deleted on disk
      disk: null, saving: false, looking: false,
      head: null, oid: null, // the file as the last commit has it, and git's name for that. null: git has none
      diff: NO_MARKS, drawn: "", // the lines that differ from `head` (diff.js), and the same as drawn
      stale: false, marking: false, cost: 0, heading: false, headAt: 0,
    };
    // Older versions could edit RTF source. Preserve existing unsaved drafts.
    if (draft !== null && previews.binary(d.kind)) d.kind = null;
    d.markdown = d.kind === "markdown";
    d.preview = Boolean(d.kind && !previews.binary(d.kind) && d.preview);
    // Each side has one temporary tab, used again in place.
    const previous = d.temporary && this.docs.find(file => file.temporary && file.side === side);
    // A native text change can already be visible before its change callback runs.
    if (previous?.state && !previous.readonly) this.changed(previous, cx);
    if (previous?.temporary && !previous.dirty && !previous.saving) {
      this.docs.splice(this.docs.indexOf(previous), 1, d);
      if (this.closing?.back === previous) this.closing.back = d;
      this.releaseDoc(previous);
    } else {
      this.docs.push(d);
    }
    this.labels = null;
    if (show || !side.active) { side.active = id; this.found(side); }
    if (show) { this.enter(side); this.store(); }
    if (previews.binary(d.kind)) {
      if (show || side.active === id) this.refreshPreview(d, cx);
      return;
    }
    this.measure(d, cx);
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(d.path, { on: d.on });
        if (!this.docs.includes(d)) return;
        if (text === null && draft === null) { d.error = "This file is no longer there"; return; }
        if (text?.includes("\0")) { d.error = "A binary file: there is no text to show"; return; }
        const long = (text?.length ?? 0) > MOST;
        // From another machine the text comes decoded leniently: bytes that are not UTF-8 would
        // be saved back as something else.
        d.readonly = long ? "Read-only: the file is too large to edit here"
          : d.on && text?.includes("\ufffd") ? "Read-only: the file is not plain UTF-8 text" : null;
        const shown = draft ?? (long ? text.slice(0, MOST) + "\n… (cut short)" : text);
        d.base = draft !== null ? o.base ?? null : text;
        d.text = d.prev = shown;
        if (!long || draft !== null) this.textStats(d, draft ?? text);
        d.dirty = draft !== null && draft !== d.base;
        // The file moved on while the unsaved text waited.
        if (draft !== null && text !== d.base) { if (text === null) { d.base = null; d.notice = "gone"; } else { d.notice = "changed"; d.disk = text; } }
        const t = theme(), ext = d.name.includes(".") ? d.name.split(".").pop().toLowerCase() : "txt";
        const indent = indentOf(d);
        d.state = EditorState.new({
          language: LANG[ext] ?? ext, value: shown, readonly: Boolean(d.readonly), soft_wrap: d.wrap,
          font_family: settings().font_family, font_size: textSize(), tab_size: indent.size, hard_tabs: indent.hard,
          syntax: codeColors(t),
        });
        d.state.on("change", (_e, cx) => this.changed(d, cx));
        d.state.on("submit", (e, cx) => this.entered(d, e, cx));
        d.state.on("blur", () => { d.typing = false; });
        d.state.on("focus", (_e, cx) => {
          d.typing = true;
          if (this.cur !== d.side) { this.enter(d.side); cx.notify(); }
          this.look(d, cx); this.head(d, cx);
        });
        if (this.shown(d)) this.found(d.side);
        if (show && this.want?.id === id && this.want.grab && this.shown(d) && d.side === this.cur) this.focus();
        reveal(d);
        this.head(d, cx);
        if (d.preview && this.shown(d)) this.refreshPreview(d, cx);
        if (this.pageBeside(d)) this.refreshMarkdown(d, cx);
      } catch (e) {
        d.error = "This file can't be shown (too large, or unreadable)";
        console.log(`${MOD}: ${d.path}: ${e}`);
      } finally {
        cx.notify();
      }
    });
  }

  // The keyboard comes here: to the text, or to the pane itself when there is none to type in.
  focus() {
    const d = this.doc();
    if (d?.csvEdit) d.csvEdit.state.focus();
    else if (d?.state && !d.preview) d.state.focus();
    else this.handle.focus();
  }

  // Whether the keyboard is here: on a control, in a find field or at the pane's own place, which
  // controls.js knows, or in the text or a cell of the side in use.
  hasKeyboard() {
    const d = this.doc();
    return C.viewHasKeyboard(this) || Boolean(d?.csvEdit ? d.csvEdit.typing : d?.typing && !d.preview);
  }

  // The text changed, by typing or by a command.
  changed(d, cx) {
    if (!this.docs.includes(d)) return;
    const text = d.state.value();
    if (text === d.text) return;
    d.prev = d.text;
    d.text = text;
    const dirty = !d.readonly && text !== d.base;
    if (dirty) d.temporary = false;
    const searching = d.side.find.open && this.shown(d);
    if (searching) this.search(false, d.side);
    if (dirty !== d.dirty || searching) { d.dirty = dirty; cx.notify(); }
    if (!d.counting) {
      d.counting = true;
      cx.timer.after(140, cx => {
        d.counting = false;
        if (!this.docs.includes(d)) return;
        this.textStats(d);
        // The page beside follows the typing, a burst at a time.
        if (this.pageBeside(d)) this.refreshMarkdown(d, cx);
        cx.notify();
      });
    }
    if (!d.readonly) this.stash(cx);
    this.remark(d, cx);
  }

  // Enter was pressed: its line break is in already. In Markdown, a list goes on.
  entered(d, e, cx) {
    if (!d.markdown || d.readonly || e?.shift || e?.secondary) return;
    const sel = d.state.selected_range();
    if (sel.start !== sel.end) return;
    this.apply(d, edit.continued(d.prev, d.text, sel.start));
    cx.notify();
  }

  // One change to the text, and where the selection goes after it (edit.js).
  apply(d, r) {
    if (!r || !d?.state) return false;
    if (r.range) { d.state.set_selected_range(r.range); d.state.replace(r.insert); }
    if (r.select) d.state.set_selected_range(r.select);
    return true;
  }

  // Reads the file again: a change made elsewhere is shown at once when nothing is unsaved
  // here, and asked about when something is.
  look(d, cx) {
    if (!d) return;
    // A page beside has no file of its own: its text's is the one to read.
    if (d.of) return this.look(d.of, cx);
    if (previews.binary(d.kind)) return this.refreshPreview(d, cx);
    this.measure(d, cx);
    const page = d.markdown && this.pageBeside(d);
    if ((d.preview && this.shown(d)) || (page && this.shown(page))) this.refreshPreview(d, cx);
    if (!d.state || d.looking || d.saving || d.csvEdit || d.notice === "changed") return;
    const path = d.path;
    d.looking = true;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(path, { on: d.on });
        if (!this.docs.includes(d) || d.path !== path || d.saving || d.csvEdit) return;
        if (text === null) {
          if (d.base !== null && !d.readonly) { d.base = null; d.dirty = true; d.temporary = false; d.notice = "gone"; this.store(); cx.notify(); }
          return;
        }
        if (text === d.base || text.includes("\0") || text.length > MOST) return;
        if (d.dirty && d.text !== text) { d.notice = "changed"; d.disk = text; }
        else {
          this.take(d, text, cx);
          // The place just asked for is another one in the new text.
          if (d.goal && Date.now() - d.goal.at < GOAL_FOR && this.shown(d)) this.reveal(d, d.goal.select, cx);
        }
        cx.notify();
      } catch { /* unreadable for now: the next look tries again */ }
      finally { d.looking = false; }
    });
  }

  measure(d, cx) {
    const { path, on } = d;
    if (d.measuring === path) return;
    d.measuring = path;
    cx.spawn(async cx => {
      try {
        const info = await previews.stamp(path, on);
        if (!this.docs.includes(d) || d.path !== path || (d.info?.key === info?.key && !d.infoError)) return;
        d.info = info; d.infoError = false;
        cx.notify();
      } catch {
        if (this.docs.includes(d) && d.path === path && !d.info && !d.infoError) {
          d.infoError = true;
          cx.notify();
        }
      } finally {
        if (d.measuring === path) d.measuring = null;
      }
    });
  }

  refreshMarkdown(d, cx, mode) {
    if (!d.markdown) return;
    let preview = d.markdownPreview;
    if (preview?.source !== d.text) {
      const links = edit.markdownLinks(d.text);
      const blocks = d.text.includes("![") && app()?.platform !== "windows" ? scanMarkdownImages(links?.text ?? d.text) : null;
      const paths = blocks?.filter(block => block.type === "image").map(block => block.path) ?? [];
      if (!paths.length && preview?.paths.length) closeMedia(d);
      preview = d.markdownPreview = { source: d.text, links, blocks, paths };
      this.indexPreviewMatches(d);
    }
    if (preview.paths.length) prepareMedia(d, preview.paths, cx, mode);
  }

  clearMarkdown(d, cx) {
    const preview = d.markdownPreview;
    d.markdownPreview = null;
    if (preview?.paths.length) return closeMedia(d, cx);
  }

  // Text previews use the draft. Raster and PDF data is refreshed when the file changes.
  refreshPreview(d, cx, force = false) {
    d = d.of ?? d;
    if (!this.docs.includes(d)) return;
    if (d.markdown && d.state && (d.preview || this.pageBeside(d))) {
      return this.refreshMarkdown(d, cx, force ? "reload" : "check");
    }
    const { kind, path, on, text } = d, binary = previews.binary(kind);
    if (!binary && (!d.preview || !d.state)) return;
    if (kind === "csv") { this.loadCsv(d); return; }
    if (!binary && kind !== "svg" && kind !== "html") return;
    if (d.previewJob) {
      if ((force && kind !== "image") || path !== d.previewJob.path || kind !== d.previewJob.kind || (!binary && text !== d.previewJob.text)) d.previewAgain = true;
      return;
    }
    if (!binary && !force && d.media?.text === text && d.media.path === path) return;
    const job = d.previewJob = { text, path, kind }, old = d.media;
    const current = () => d.previewJob === job && this.docs.includes(d) && d.path === path && d.kind === kind && (binary || d.text === text);
    if (force) {
      d.mediaError = null;
      if (binary && kind !== "image") previews.retryTools?.();
    }
    if (kind === "image") cx.timer.after(on ? 45000 : 20000, cx => {
      if (d.previewJob !== job) return;
      const wasCurrent = current();
      d.previewJob = null;
      if (wasCurrent) {
        d.mediaError = "Image preview timed out";
        d.previewFailed = { path, key: job.key };
      }
      if (d.previewAgain) { d.previewAgain = false; this.refreshPreview(d, cx, true); }
      cx.notify();
    });
    cx.spawn(async cx => {
      let result;
      try {
        if (binary) {
          const info = await previews.stamp(path, on);
          if (!current()) return;
          d.info = info;
          job.key = info?.key ?? null;
          if (!force && d.previewFailed?.path === path && d.previewFailed.key === job.key) return;
          result = await previews.readMedia(path, on, kind, info, force ? null : old, d.page);
        } else {
          if (d.readonly) throw new Error(d.readonly);
          result = await previews.readTextPreview(kind, path, on, text);
        }
        if (!current()) {
          if (result.dir !== old?.dir) await previews.discard(result.dir);
          else if (!result.cache && result.file !== old?.file) await previews.removePage(result.file);
          return;
        }
        d.media = binary ? result : { ...result, text, path };
        d.mediaError = null;
        d.previewFailed = null;
        if (result !== old) {
          d.pendingScroll = d.flowY = d.thumbY = null;
          if (result.sheets) this.selectSheet(d, Math.min(d.sheet ?? 0, result.sheets.length - 1));
          if (result.page) d.page = result.page;
        }
        if (result.pages && old && result.page !== old.page && d.mediaView?.mode === "custom") {
          d.mediaView.alignTop = true;
          if (this.mediaDrag?.doc === d) this.mediaDrag = null;
          if (this.shown(d) && d.side.measuredPdf === d) constrainMedia(d);
        }
        if (old?.dir && old.dir !== result.dir) await previews.discard(old.dir);
        else if (!old?.cache && old?.file && old.file !== result.file) await previews.removePage(old.file);
      } catch (e) {
        if (current()) {
          d.mediaError = String(e.message ?? e);
          if (binary) d.previewFailed = { path, key: job.key };
        }
      } finally {
        if (d.previewJob === job) {
          d.previewJob = null;
          if (d.previewAgain) { d.previewAgain = false; this.refreshPreview(d, cx, true); }
          cx.notify();
        }
      }
    });
  }

  textStats(d, text = d.text) {
    d.stats = previews.textInfo(text);
    if (d.kind === "svg") d.stats.dimensions = previews.svgDimensions(text);
    if (d.kind === "csv") this.loadCsv(d);
    if (d.kind === "html" || d.kind === "svg") d.sourceLinks = edit.sourceUrls(text);
  }

  selectSheet(d, index) {
    d.sheet = index;
    d.csv = null;
    d.csvPage = d.csvColumnPage = 0;
    this.loadCsv(d);
    d.csvScroll.scroll_to_item(0);
  }

  loadCsv(d) {
    if (d.readonly || (d.csv && d.csv.text === d.text && d.csv.page === d.csvPage && d.csv.columnPage === d.csvColumnPage)) return;
    d.csvScroll ??= VirtualListScrollHandle.new();
    const read = () => d.kind === "sheet" ? previews.sheetPage(d.media.sheets[d.sheet], d.csvPage, d.csvColumnPage)
      : previews.csv(d.text, d.csvPage, d.csvColumnPage);
    let result = read();
    const lastRowPage = Math.max(0, Math.ceil(result.rowCount / previews.CSV_ROWS) - 1);
    const lastColumnPage = Math.max(0, Math.ceil(result.columns / previews.CSV_COLS) - 1);
    if (d.csvPage > lastRowPage || d.csvColumnPage > lastColumnPage) {
      d.csvPage = Math.min(d.csvPage, lastRowPage);
      d.csvColumnPage = Math.min(d.csvColumnPage, lastColumnPage);
      result = read();
    }
    for (const row of result.rows) for (const cell of row.cells) {
      cell.link = d.kind === "csv" && Boolean(edit.firstUrl(cell.display));
      cell.label = cell.display.replace(/\r\n|\r|\n/g, " ↵ ");
    }
    d.csv = { ...result, text: d.text, page: d.csvPage, columnPage: d.csvColumnPage };
  }

  startCsv(d, rowIndex, column, cx) {
    if (!this.shown(d) || !d.preview || d.readonly || d.csv?.unclosed || this.closing) return;
    if (d.csvEdit?.rowIndex === rowIndex && d.csvEdit.column === column) return;
    this.finishCsv(d, cx);
    const result = d.csv, row = result.rows[rowIndex], cell = row?.cells[column - result.columnPage * previews.CSV_COLS];
    if (!row || column >= result.columns) return;
    const value = cell ? previews.csvValue(d.text.slice(cell.start, cell.end)) : "";
    const state = TextareaState.new({ value, rows: 2 });
    const editing = d.csvEdit = { state, row, cell, rowIndex, column, separator: result.separator, text: d.text, initial: state.value(), changed: false };
    state.on("change", (_e, cx) => {
      if (d.csvEdit !== editing) return;
      const changed = state.value() !== editing.initial;
      if (changed) d.temporary = false;
      if (changed !== editing.changed) { editing.changed = changed; cx.notify(); }
      this.stash(cx);
    });
    state.on("focus", () => { editing.typing = true; });
    state.on("blur", () => { editing.typing = false; });
    cx.timer.after(REFOCUS_SOON, () => { if (d.csvEdit === editing && this.shown(d)) state.focus(); });
  }

  csvReplacement(d) {
    const e = d?.csvEdit;
    if (!e || e.text !== d.text) return null;
    const value = e.state.value();
    return value === e.initial ? null : previews.csvEdit(d.text, e.row, e.cell, e.column, e.separator, value);
  }

  finishCsv(d, cx, cancel = false) {
    if (!d?.csvEdit) return;
    const replacement = cancel ? null : this.csvReplacement(d);
    const { state } = d.csvEdit;
    d.csvEdit = null;
    if (this.doc() === d) this.handle.focus();
    state.release();
    if (this.apply(d, replacement)) {
      this.changed(d, cx);
      if (d.kind === "csv") this.loadCsv(d);
    }
    this.store();
    if (cancel) this.look(d, cx);
  }

  previewPage(d, step, cx) {
    if (!d || d.previewJob) return;
    if (d.media?.pages) {
      d.pendingScroll = null;
      if (!step) {
        d.flowY = null;
        if (d.mediaView?.mode === "custom") {
          d.mediaView.alignTop = true;
          constrainMedia(d);
        }
        return;
      }
      d.page = Math.max(1, Math.min(d.media.pages, d.media.page + step));
      if (d.page !== d.media.page) this.refreshPreview(d, cx);
    }
    if (((d.kind === "csv" && d.preview) || d.kind === "sheet") && d.csv) {
      this.finishCsv(d, cx);
      d.csvPage = Math.max(0, Math.min(Math.ceil(d.csv.rowCount / previews.CSV_ROWS) - 1, d.csvPage + step));
      this.loadCsv(d);
    }
  }

  csvColumns(d, step, cx) {
    this.finishCsv(d, cx);
    const last = Math.max(0, Math.ceil(d.csv.columns / previews.CSV_COLS) - 1);
    d.csvColumnPage = Math.max(0, Math.min(last, d.csvColumnPage + step));
    this.loadCsv(d);
  }

  // The file's text, as it is on disk, becomes the editor's.
  take(d, text, cx) {
    this.finishAlignment(d.side);
    const sel = d.state.selected_range();
    d.base = d.text = d.prev = text;
    this.textStats(d);
    d.dirty = false; d.notice = null; d.disk = null;
    d.state.set_value(text);
    const indent = indentOf(d);
    d.state.set_tab_size(indent.size, indent.hard);
    d.place = null;
    const at = Math.min(sel.start, text.length);
    d.state.set_selected_range({ start: at, end: at });
    if (d.side.find.open && this.shown(d)) this.search(false, d.side);
    this.mark(d);
    this.store();
    if (d.preview && this.shown(d)) this.refreshPreview(d, cx);
    if (this.pageBeside(d)) this.refreshMarkdown(d, cx);
  }

  // Reads the file as the last commit has it, when that is not what was read before: the
  // lines that differ from it are marked. A file git doesn't have, in a repository or outside
  // one, has no marks. Only whole files: one cut short would differ in its end.
  head(d, cx) {
    if (!d?.state || d.readonly || d.heading || Date.now() - d.headAt < HEAD_EVERY) return;
    d.heading = true; d.headAt = Date.now();
    const path = d.path, here = () => this.docs.includes(d) && d.path === path;
    const git = (...args) => exec("git", args, { cwd: path.slice(0, path.lastIndexOf("/")) || "/", on: d.on, timeout: 10000 });
    cx.spawn(async cx => {
      try {
        const at = await git("rev-parse", "--verify", "--quiet", `HEAD:./${d.name}`);
        const oid = at.code === 0 ? at.stdout.trim() : null;
        if (!here() || oid === d.oid) return;
        let text = null;
        if (oid) {
          const blob = await git("cat-file", "blob", oid);
          if (!here() || blob.code !== 0) return;
          if (!blob.stdout.includes("\0") && blob.stdout.length <= MOST) text = blob.stdout;
        }
        d.oid = oid; d.head = text;
        if (this.mark(d)) cx.notify();
      } catch { /* no git, or the machine is away: the next look tries again */ }
      finally { d.heading = false; }
    });
  }

  // Works the marks out again. True when they are no longer the ones drawn.
  mark(d) {
    const began = Date.now();
    d.stale = false;
    d.diff = d.head === null ? NO_MARKS : diff.compare(d.head, d.text);
    d.cost = Date.now() - began;
    const now = JSON.stringify(d.diff), differs = now !== d.drawn;
    d.drawn = now;
    return differs;
  }

  // Soon, and once for a burst of typing: the longer the last time took, the later.
  remark(d, cx) {
    d.stale = true;
    if (d.marking || d.head === null) return;
    d.marking = true;
    cx.timer.after(Math.max(MARK_AFTER, d.cost * 10), cx => {
      d.marking = false;
      if (d.stale && this.docs.includes(d) && this.mark(d)) cx.notify();
    });
  }

  // To the next change (`by` 1) or the one before (-1), from the cursor and going round, or
  // to `mark`. Its lines are selected, which is what shows them: the keyboard goes to the text.
  //
  // The editor scrolls only as far as the first line selected needs, which coming from above
  // is the pane's last row: the change itself would stay out of sight. And of two moves made
  // at once it follows the last only. So the cursor goes there in three moves, a frame or
  // two apart: under the change, above it, then the change. Whichever side it comes from,
  // the change's first lines end up in sight, with a few of the lines around them.
  change(by, mark, cx, d = this.doc()) {
    if (!d?.state || d.preview) return;
    if (d.stale) this.mark(d);
    const m = mark ?? diff.next(d.diff.marks, edit.position(d.text, d.state.selected_range().start).line - 1, by);
    if (!m) return;
    const text = d.text, lines = d.diff.lines;
    const at = line => { const o = diff.range(text, { line: Math.max(0, Math.min(lines - 1, line)), count: 0 }).start; return { start: o, end: o }; };
    this.travel(d, [at(m.line + m.count + AROUND), at(m.line - AROUND), diff.range(text, m)], cx);
  }

  // The cursor goes through `moves` (selections of the text as it is now), a frame or two
  // apart, and the keyboard goes to the text: see change().
  travel(d, moves, cx) {
    this.finishAlignment(d.side);
    const text = d.text;
    const turn = this.turn = (this.turn ?? 0) + 1;
    const move = (i, cx) => {
      // Not when another jump began meanwhile, or the text is no longer what was measured.
      if (turn !== this.turn || !this.docs.includes(d) || !this.shown(d) || d.text !== text) return;
      d.state.set_selected_range(moves[i]);
      if (i + 1 < moves.length) cx.timer.after(MOVE_AFTER, cx => move(i + 1, cx));
    };
    move(0, cx);
    d.state.focus();
  }

  // Shows what a search found: `select` is { line (from 1), start, end (in that line) }. Its
  // text is selected, which is what shows it, and brought into sight as a change is. The line
  // is counted in the editor's text: with unsaved typing above it, it is the wrong one.
  //
  // A file in preview goes back to its text: the rendered page can light the match, but can't
  // be scrolled to it, and the match may be anywhere in the file.
  reveal(d, select, cx) {
    const line = Math.floor(Number(select?.line)) - 1;
    if (!d?.state || !(line >= 0)) return;
    d.goal = { select, at: d.goal?.select === select ? d.goal.at : Date.now() };
    const text = d.text, whole = diff.range(text, { line, count: 1 });
    const within = n => Math.max(whole.start, Math.min(whole.end, whole.start + (Number(n) || 0)));
    const range = { start: within(select.start), end: within(select.end) };
    if (d.preview) { this.unpreview(d, range, cx); cx.notify(); return; }
    this.bring(d, range, cx);
  }

  // `range` of the text is selected and brought into sight, a few lines around it, and the
  // keyboard goes to the text: as a change is gone to (change()).
  bring(d, range, cx) {
    const text = d.text, end = text.length;
    const sel = { start: Math.min(range.start, end), end: Math.min(range.end, end) };
    const line = edit.position(text, sel.start).line - 1;
    const at = n => { const o = diff.range(text, { line: Math.max(0, n), count: 0 }).start; return { start: o, end: o }; };
    this.travel(d, [at(line + AROUND), at(line - AROUND), sel], cx);
  }

  save(d, cx) {
    this.finishCsv(d, cx);
    if (!d?.state || d.readonly || d.saving || !d.dirty) return;
    const text = d.state.value();
    d.saving = true;
    cx.spawn(async cx => {
      try {
        if (d.on) await remote.write(d.path, d.on, text, d.base); else await writeTextFile(d.path, text, d.base);
        d.base = text;
        d.dirty = d.state.value() !== text;
        d.notice = null; d.disk = null;
        this.measure(d, cx);
        this.store();
      } catch (e) {
        // Refused: the file is not what was read. See what it is now, and ask.
        const disk = await readTextFile(d.path, { on: d.on }).catch(() => undefined);
        if (disk === null) { d.base = null; d.notice = "gone"; }
        else if (typeof disk === "string" && disk !== d.base) { d.notice = "changed"; d.disk = disk; }
        else notify({ title: `Couldn't save “${d.name}”`, body: String(e?.message ?? e), level: "error" });
      } finally {
        d.saving = false;
        if (!d.dirty && this.closing?.files.includes(d)) this.advanceClose();
        cx.notify();
      }
    });
  }

  // Clean tabs close together. Ask about each remaining file before closing it. The files
  // are of one side.
  closeFiles(files, preferred) {
    if (!files.length) return;
    const side = files[0].side, active = this.doc(side);
    this.closing = { side, files, back: files.includes(active) ? preferred : active };
    this.advanceClose();
  }

  advanceClose(discard = null) {
    const closing = this.closing;
    const gone = new Set(closing.files.filter(d => !d.saving && (!d.dirty || d === discard)));
    const was = this.fronts();
    this.drop(gone, closing.back);
    closing.files = closing.files.filter(d => !gone.has(d));
    if (closing.files.length) closing.side.active = closing.files[0].id;
    else this.closing = null;
    this.resettle(was);
    this.store();
    if (gone.size && !this.docs.length && !this.closing) this.leave();
  }

  // What each side shows, to tell afterwards which of them shows another file (resettle()).
  fronts() {
    return new Map(this.sides.map(side => [side, this.doc(side)]));
  }

  // Takes the files in `gone` out of their strips, each with its page beside. A side whose
  // shown file went shows `back`, else the tab after it, else the one before.
  drop(gone, back = null) {
    for (const d of [...gone]) { const page = this.pageBeside(d); if (page) gone.add(page); }
    for (const side of this.sides) {
      const active = this.doc(side);
      if (!active || !gone.has(active)) continue;
      const mine = this.of(side), at = mine.indexOf(active);
      const next = (back?.side === side && !gone.has(back) ? back : null)
        ?? mine.slice(at + 1).find(d => !gone.has(d)) ?? mine.slice(0, at).reverse().find(d => !gone.has(d));
      side.active = next?.id ?? null;
    }
    this.docs = this.docs.filter(d => !gone.has(d));
    this.labels = null;
    if (this.closing && gone.has(this.closing.back)) this.closing.back = null;
    for (const d of gone) this.releaseDoc(d);
  }

  // A side left with no tab goes, and the other is the whole pane again.
  settle() {
    if (this.sides.length < 2) return;
    const empty = this.sides.find(side => !this.docs.some(d => d.side === side));
    if (!empty) return;
    this.sides = this.sides.filter(side => side !== empty);
    this.split = null;
    if (this.cur === empty) this.cur = this.sides[0];
    if (this.closing?.side === empty) this.closing = null;
    empty.query?.release();
    empty.to?.release();
    empty.scroll?.release();
    empty.find.scroll?.release();
  }

  // After tabs went or changed sides: an empty side goes, and a side that shows another file
  // than in `was` (fronts()) finds again and looks at it. The keyboard follows when any did.
  resettle(was) {
    this.settle();
    let moved = this.sides.length !== was.size;
    for (const side of this.sides) {
      const now = this.doc(side);
      if (now === was.get(side)) continue;
      moved = true;
      this.found(side);
      if (now) now.needsLook = true;
    }
    if (moved) this.focus();
  }

  // A second side: to the right of the first or below it (`dir`), or before it (`first`).
  // Whoever makes it puts a tab on it at once: a side with none goes (settle()).
  addSide(dir, first = false) {
    const side = this.newSide();
    if (first) this.sides.unshift(side); else this.sides.push(side);
    this.split = { dir: dir === "down" ? "down" : "right", ratio: 0.5 };
    return side;
  }

  // The tab `d` goes to the other side, which is made for it when there is none (`dir`, `first`:
  // addSide()), and is shown there, with the keyboard. A file is on one side at a time, so the
  // last tab of the only side stays where it is. Its page beside comes over to the side it left.
  // `gap`: the place in the other side's strip, as it was drawn (moveTab()); else after its tabs.
  send(d, dir, cx, first = false, gap = null) {
    // A page beside stays beside its text: it has no other side to go to.
    if (d.of) return;
    const from = d.side;
    if (!this.other(from) && this.of(from).length < 2) {
      return void notify({ title: "Open another file first", body: "A file gets a side to itself next to another one.", level: "info" });
    }
    this.finishCsv(this.doc(from), cx);
    if (this.mediaDrag?.doc === d) this.mediaDrag = null;
    const to = this.other(from) ?? this.addSide(dir, first);
    this.finishCsv(this.doc(to), cx);
    if (this.closing?.files.includes(d) || this.closing?.back === d) this.closing = null;
    const was = this.fronts(), mine = this.of(from), at = mine.indexOf(d);
    const drawn = gap === null ? null : this.of(to);
    if (from.active === d.id) from.active = (mine[at + 1] ?? mine[at - 1])?.id ?? null;
    d.side = to;
    d.temporary = false;
    this.docs.splice(this.docs.indexOf(d), 1);
    this.docs.push(d);
    if (d.pinned) this.place(d);
    to.active = d.id;
    // Its page beside was on that side: the two change places.
    const page = this.pageBeside(d);
    if (page) {
      page.side = from;
      this.docs.splice(this.docs.indexOf(page), 1);
      this.docs.push(page);
      from.active = page.id;
    }
    // At the place it was dropped: the gap counts the tabs as drawn, the page among them, which
    // has left.
    if (drawn) {
      const rest = drawn.filter(o => o.side === to);
      const slot = edit.tabSlot(rest, d, gap - drawn.slice(0, gap).filter(o => o.side !== to).length);
      if (slot) this.docs = edit.moveTab(this.docs, d, rest, slot.at);
    }
    this.cur = to;
    this.resettle(was);
    this.focus();
    this.store();
  }

  // `d` goes where its strip keeps it: a pinned tab after the other pinned ones of its side,
  // one not pinned before the others.
  place(d) {
    this.docs.splice(this.docs.indexOf(d), 1);
    const at = this.docs.findIndex(o => o.side === d.side && !o.pinned);
    this.docs.splice(at < 0 ? this.docs.length : at, 0, d);
  }

  // The two sides side by side, or one above the other.
  rotate() {
    if (!this.split) return;
    this.split.dir = this.split.dir === "right" ? "down" : "right";
    this.store();
  }

  // The tab of the other side that shows `d`'s rendered page while its text is edited here: it
  // has no file of its own (`of`), and goes with `d`. Markdown only.
  pageDoc(d, side) {
    return {
      id: pageOf(d.id), side, n: ++this.serial, of: d, path: d.path, on: d.on, name: d.name, kind: null, markdown: false,
      state: null, base: null, text: "", prev: "", dirty: false, readonly: null, preview: false, error: null,
      info: null, stats: null, media: null, mediaError: null, wrap: true, pinned: false, temporary: false,
      notice: null, disk: null, saving: false, looking: false, head: null, oid: null, diff: NO_MARKS,
    };
  }

  // Shows `d`'s rendered page on the other side, made for it when there is none, or closes
  // that page when it is open. The keyboard stays in the text.
  previewAside(d, cx) {
    if (d?.of) d = d.of;
    if (!d) return;
    const was = this.fronts(), page = this.pageBeside(d);
    if (page) this.drop(new Set([page]));
    else if (!d.markdown || !d.state) return;
    else {
      const to = this.other(d.side) ?? this.addSide("right");
      this.finishCsv(this.doc(to), cx);
      d.temporary = false;
      this.docs.push(this.pageDoc(d, to));
      this.labels = null;
      to.active = pageOf(d.id);
      this.refreshMarkdown(d, cx);
    }
    this.resettle(was);
    this.store();
  }

  // The last file tab closed: the pane goes with it, as an editor group does in VS Code. Not
  // when it is its Herdr tab's only pane, since closing that pane would close the tab.
  leave() {
    const here = panes().filter(p => p.tab === this.tab);
    const me = here.find(p => p.mod === MOD);
    if (me && here.length > 1) run("pane.close", { pane: me.pane });
  }

  releaseDoc(d) {
    if (this.mediaDrag?.doc === d) this.mediaDrag = null;
    const source = d.of ?? d;
    if (!d.of || !source.preview) this.clearMarkdown(source);
    d.state?.release();
    d.csvScroll?.release();
    previews.discard(d.media?.dir);
  }

  cancelClose() {
    this.closing = null;
    this.focus();
  }

  // The tabs an action closes: `d`, or those of its side.
  closeTargets(action, d) {
    if (!d) return [];
    if (action === "close") return d.pinned ? [] : [d];
    const mine = this.of(d.side);
    if (action === "close-all") return mine.filter(o => !o.pinned);
    if (action === "close-others") return mine.filter(o => !o.pinned && o !== d);
    if (action === "close-right") return mine.slice(mine.indexOf(d) + 1).filter(o => !o.pinned);
    return [];
  }

  tabAction(action, d, cx) {
    if (!d) return;
    // What it asks, it asks on the tab's side: the keyboard goes there.
    this.enter(d.side);
    if (action === "split-right" || action === "split-down") return this.send(d, action === "split-down" ? "down" : "right", cx);
    if (action === "preview-aside") return this.previewAside(d, cx);
    if (action === "history") return this.history(d.of ?? d, cx);
    if (action === "toggle-pin") {
      if (d.of) return;
      d.temporary = false;
      d.pinned = !d.pinned;
      this.place(d);
      if (d.pinned && this.closing?.files.includes(d)) {
        this.closing.files = this.closing.files.filter(o => o !== d);
        this.advanceClose();
        return;
      }
      this.store();
      return;
    }
    const files = this.closeTargets(action, d);
    if (action === "close" && !files.length) {
      notify({ title: "Unpin the tab before closing it", level: "info" });
      return;
    }
    this.finishCsv(this.doc(d.side), cx);
    this.closeFiles(files, action === "close-others" || action === "close-right" ? d : null);
  }

  // Back from the preview to the text, at `range` when there is one: selected and in sight. The
  // editor is not drawn yet, so that waits a moment (it also has to be drawn to scroll).
  unpreview(d, range, cx) {
    if (!d?.preview) return;
    if (!this.pageBeside(d)) this.clearMarkdown(d);
    this.finishCsv(d, cx);
    d.preview = false; d.place = null;
    this.store();
    this.enter(d.side);
    this.focus();
    if (range) cx.timer.after(REFOCUS_SOON, cx => { if (this.docs.includes(d) && this.shown(d) && !d.preview && d.state) this.bring(d, range, cx); });
  }

  // Where finding goes on from: the text's selection, or in the preview the place there (the
  // reader's last selection, or the match the find bar is at). The preview doesn't move the
  // text's selection: going back to the text goes to that place (command("preview")).
  cursor(d) {
    this.finishAlignment(d.side);
    return d.preview && d.place ? d.place : d.state.selected_range();
  }

  // The current match `m` becomes where the reader is.
  at(d, m) {
    if (d.preview) d.place = { start: m.start, end: m.end };
    else d.state.set_selected_range(m);
  }

  // Finds the query again in the file `side` shows. `reveal`: go to the first match from the cursor on.
  search(reveal, side = this.cur) {
    const f = side.find, d = this.doc(side);
    const r = d?.state ? edit.find(d.text, side.query.value(), f) : { matches: [] };
    f.matches = r.matches; f.error = r.error ?? null;
    const sel = d?.state ? this.cursor(d) : { start: 0, end: 0 };
    f.at = f.matches.findIndex(m => selects(d.text, m, sel));
    if (reveal && f.matches.length && d) {
      const from = f.at >= 0 ? f.at : f.matches.findIndex(m => m.start >= sel.start);
      f.at = from < 0 ? 0 : from;
      this.at(d, f.matches[f.at]);
    }
    this.indexPreviewMatches(d);
  }

  indexPreviewMatches(d) {
    if (!d || !this.shown(d)) return;
    const f = d.side.find;
    this.locateMatch(d);
    f.highlights = null;
    if (!f.open || !f.matches.length || (!d.preview && !this.pageBeside(d))) return;
    const preview = d.markdownPreview?.source === d.text ? d.markdownPreview : null;
    const length = (preview?.links?.text ?? d.text).length;
    const blocks = preview?.blocks ?? [{ type: "text", start: 0, end: length }];
    f.highlights = edit.previewHighlights(blocks, f.matches, f.at, LIT_MOST, preview?.links);
  }

  // Another file is shown on `side`: its find bar's matches are of it.
  found(side = this.cur) {
    if (side.find.open) this.search(false, side);
  }

  // To the next match (`by` 1) or the one before (-1), from the cursor, going round. In the
  // preview the match is lit, and the page stays where it is: it can't be scrolled to it.
  step(by, side = this.cur) {
    const f = side.find, d = this.doc(side), n = f.matches.length;
    if (!d?.state || !n) return;
    const sel = this.cursor(d);
    let at = f.matches.findIndex(m => selects(d.text, m, sel));
    if (at >= 0) at = (at + by + n) % n;
    else if (by > 0) { at = f.matches.findIndex(m => m.start >= sel.start); if (at < 0) at = 0; }
    else { at = n - 1; while (at > 0 && f.matches[at].end > sel.start) at--; if (f.matches[at].end > sel.start) at = n - 1; }
    f.at = at;
    this.at(d, f.matches[at]);
    this.indexPreviewMatches(d);
  }

  // The keyboard goes to the text, with the current match selected: there it shows. From the
  // preview too, which can't be scrolled to it.
  goTo(cx, side = this.cur) {
    this.finishAlignment(side);
    const f = side.find, d = this.doc(side);
    if (!d?.state) return;
    const m = f.at >= 0 ? f.matches[f.at] : null;
    if (d.preview) return this.unpreview(d, m, cx);
    if (m) d.state.set_selected_range(m);
    d.state.focus();
  }

  // Replaces the match selected and goes to the next; with none selected, only goes to one.
  replaceOne(cx, side = this.cur) {
    const f = side.find, d = this.editable(side);
    if (!d || !f.matches.length) return;
    const sel = this.cursor(d), i = f.matches.findIndex(m => selects(d.text, m, sel));
    if (i < 0) return this.step(1, side);
    // Another match was selected in the text: show it first, never replace one the bar doesn't name.
    if (i !== f.at) { f.at = i; return this.indexPreviewMatches(d); }
    const m = f.matches[i];
    const insert = edit.replacement(d.text.slice(m.start, m.end), side.query.value(), f, side.to.value());
    const at = m.start + insert.length;
    // Herdr can't select half of a \r\n: take it whole, and put back the half not matched.
    const range = edit.selectable(d.text, m), { start } = range, end = range.end < m.end ? m.end + 1 : m.end;
    this.apply(d, { range: { start, end }, insert: d.text.slice(start, m.start) + insert + d.text.slice(m.end, end), select: { start: at, end: at } });
    // The native change event may arrive after this handler. Use the new
    // offsets now so a longer or shorter replacement selects the next hit.
    this.changed(d, cx);
    this.step(1, side);
  }

  replaceAll(side = this.cur) {
    const d = this.editable(side);
    if (!d) return;
    const r = edit.replaceAll(d.text, side.query.value(), side.find, side.to.value());
    if (!r.count) return;
    const at = Math.min(this.cursor(d).start, r.text.length);
    this.apply(d, { range: { start: 0, end: d.text.length }, insert: r.text, select: { start: at, end: at } });
    this.search(false, side);
    notify({ title: `Replaced ${r.count} ${r.count === 1 ? "match" : "matches"}`, body: `in ${d.name}` });
  }

  openFind(replacing, side = this.cur) {
    const f = side.find, d = this.doc(side);
    f.open = true;
    if (replacing && !d?.preview) f.replacing = true;
    // What is selected, on one line, is what is looked for: in the preview, what its selection says.
    const sel = d?.state && !d.preview ? this.cursor(d) : null;
    const picked = d?.preview ? d.picked ?? "" : sel && sel.end > sel.start ? d.text.slice(sel.start, sel.end) : "";
    if (picked && !picked.includes("\n")) side.query.set_value(picked);
    side.query.set_selected_range({ start: 0, end: side.query.value().length });
    side.query.focus();
    this.search(false, side);
  }

  closeFind(side = this.cur) {
    this.finishAlignment(side);
    side.find.open = false;
    side.find.source = null;
    side.find.replacing = false;
    this.enter(side);
    this.focus();
  }

  revealInFiles(d) {
    if (!d || focused()?.tab !== this.tab) return;
    const find = (node) => {
      if (node?.content?.mod === "file-explorer") return [node];
      for (const child of node?.children ?? []) {
        const path = find(child);
        if (path) return [node, ...path];
      }
    };
    const path = find(layout());
    if (!path) return notify({ title: "This layout has no Files panel" });
    setShared("file-explorer.reveal", { tab: this.tab, path: d.path, on: d.on, at: Date.now() });
    for (let i = 0; i < path.length; i++) {
      const node = path[i];
      if (node.type === "stack") run("layout.select", { stack: node.id, child: path[i + 1].id });
      if (node.hidden) run("layout.show", { id: node.id });
    }
  }

  // A key command (keys.json), or a button here.
  command(name, cx) {
    this.finishAlignment(this.cur);
    const side = this.cur, d = this.doc(), f = side.find;
    if (name === "focus") return this.focus();
    if (name === "split-right" || name === "split-down") return d ? this.tabAction(name, d, cx) : undefined;
    if (name === "preview-aside") return this.previewAside(d, cx);
    if (name === "rotate") return this.rotate();
    if (name === "other-side") {
      if (this.other()) { this.cur = this.other(); this.focus(); this.store(); }
      return;
    }
    if (name === "reveal") return this.revealInFiles(d);
    if (name === "save") return this.save(d, cx);
    if ((name === "find" || name === "replace") && d?.state) {
      if (d.preview && !d.markdown) this.unpreview(d, null, cx);
      return this.openFind(name === "replace");
    }
    if (name === "open-browser" && d?.kind === "html") {
      const { path, on } = d;
      return cx.spawn(async cx => {
        try { cx.open_url(await previews.openBrowser(path, on)); }
        catch (e) { notify({ title: "Couldn't open the HTML file", body: String(e.message ?? e), level: "error" }); }
      });
    }
    if (name === "open-link" && d?.state && !d.preview) {
      const url = edit.urlAt(d.text, d.state.selected_range());
      if (url) openWeb(url, cx);
      else notify({ title: "No web link at the cursor", level: "info" });
      return;
    }
    if (name === "refresh-preview" && d) return this.refreshPreview(d, cx, true);
    if (["zoom-in", "zoom-out", "zoom-fit", "zoom-actual"].includes(name)) return this.zoomCommand(d, name);
    if (name === "page-next" || name === "page-prev") return this.previewPage(d, name === "page-next" ? 1 : -1, cx);
    if (name === "find-next") return this.step(1);
    if (name === "find-prev") return this.step(-1);
    if (name === "escape") {
      if (this.mediaDrag) {
        const { doc, panX, panY } = this.mediaDrag;
        this.mediaDrag = null;
        if (zoomable(doc)) this.panMedia(doc, mediaLayout(doc), panX, panY);
      } else if (this.drag?.moving) this.drag = null;
      else if (d?.csvEdit) this.finishCsv(d, cx, true);
      else if (this.closing) this.cancelClose();
      else if (f.open) this.closeFind();
      return;
    }
    if (name === "toggle-pin" || name === "history" || Object.hasOwn(TAB_ACTIONS, name)) return this.tabAction(name, d, cx);
    if (name === "next-change") return this.change(1, null, cx);
    if (name === "prev-change") return this.change(-1, null, cx);
    if (name === "search-project") {
      // What is selected, on one line, is what is looked for: as in the find bar.
      const sel = d?.state && !d.preview ? this.cursor(d) : null;
      const picked = sel && sel.end > sel.start ? d.text.slice(sel.start, sel.end) : "";
      setShared(ASK, { ...(picked && !picked.includes("\n") ? { query: picked } : {}), at: Date.now() });
      return void run(`${SEARCH}.toggle`);
    }
    if (name === "preview") {
      if (!d?.kind || !d.state) return;
      // Back to the text where the reader was in the page: what they selected last there.
      if (d.preview) return this.unpreview(d, d.place, cx);
      d.preview = true; d.place = null; d.picked = "";
      f.replacing = false;
      if (!d.markdown) f.open = false;
      this.refreshPreview(d, cx, d.kind === "html");
      this.store();
      return this.focus();
    }
    if (name === "wrap") {
      if (!d?.state) return;
      d.wrap = !d.wrap;
      d.state.set_soft_wrap(d.wrap);
      this.locateMatch(d);
      this.store();
      return this.focus();
    }
    // The rest changes the text: not while a find field has the keyboard.
    const e = this.editable();
    if (!e || f.focused) return;
    const text = e.text, sel = e.state.selected_range();
    const r = name === "bold" ? edit.wrap(text, sel, "**") : name === "italic" ? edit.wrap(text, sel, "_")
      : name === "code" ? edit.wrap(text, sel, "`") : name === "strike" ? edit.wrap(text, sel, "~~")
      : name === "link" ? edit.link(text, sel)
      : name === "bullets" ? edit.list(text, sel, "bullet") : name === "numbers" ? edit.list(text, sel, "number") : name === "tasks" ? edit.list(text, sel, "task")
      : name === "comment" ? edit.comment(text, sel, edit.commentOf(e.name))
      : name === "line-up" ? edit.move(text, sel, -1) : name === "line-down" ? edit.move(text, sel, 1)
      : name === "duplicate" ? edit.duplicate(text, sel)
      : name === "next-same" ? edit.nextSame(text, sel) : null;
    this.apply(e, r);
  }

  // What the Files panel left in shared state, for this tab's editor.
  requests(cx) {
    if (shared(TAB_ACTION)?.editor === this.editor) {
      cx.spawn(async cx => {
        await step(cx);
        const action = shared(TAB_ACTION);
        if (action?.editor !== this.editor) return;
        setShared(TAB_ACTION, null);
        this.tabAction(action.name, this.docs.find(d => d.n === action.tab), cx);
        cx.notify();
      });
    }
    const o = shared(OPEN);
    if (o && o.tab === this.tab && o.at !== this.seen.open && typeof o.path === "string") {
      this.seen.open = o.at;
      // Begun in the draw: it waits one step, or what it starts (a timer, a draw) is refused.
      cx.spawn(async cx => {
        await step(cx);
        if (shared(OPEN)?.at === o.at) setShared(OPEN, null);
        if (Date.now() - o.at < FRESH) this.load({ path: o.path, on: o.on ?? null, select: o.select ?? null, temporary: o.temporary === true, aside: o.aside === true, keep: o.keep === true }, cx);
        cx.notify();
      });
    }
    const m = shared(MOVED);
    if (m && m.at > this.seen.moved && typeof m.from === "string" && typeof m.to === "string") {
      this.seen.moved = m.at;
      let any = false;
      // Several moved at once (Files' selection) come as `moves`, each `{ from, to }` on `on`. A
      // file is moved once: the next move of the batch doesn't look at its new name.
      const moves = Array.isArray(m.moves) ? m.moves.filter(o => typeof o?.from === "string" && typeof o?.to === "string") : [m];
      const went = new Set();
      for (const { from, to } of moves) for (const d of this.docs) {
        if (d.of || went.has(d) || (d.on ?? null) !== (m.on ?? null) || !(d.path === from || d.path.startsWith(from + "/"))) continue;
        went.add(d);
        const was = d.id;
        this.labels = null;
        d.path = to + d.path.slice(from.length); d.name = base(d.path); d.id = idOf(d.path, d.on);
        const kind = previews.format(d.path);
        if (previews.binary(kind) === previews.binary(d.kind)) {
          if (d.csvEdit && kind !== d.kind) {
            const editing = d.csvEdit;
            cx.spawn(async cx => {
              await step(cx);
              if (this.docs.includes(d) && d.csvEdit === editing) this.finishCsv(d, cx);
              cx.notify();
            });
          }
          if (d.markdownPreview && kind !== "markdown") this.clearMarkdown(d, cx);
          d.kind = kind; d.markdown = kind === "markdown";
          if (!kind) d.preview = false;
        }
        d.needsLook = true;
        if (d.side.active === was) d.side.active = d.id;
        if (d.notice === "gone") d.notice = null;
        // Under its new name git may have another file, or none.
        d.head = d.oid = null; d.headAt = 0; this.mark(d);
        // Its page beside is named after it.
        const page = this.pageBeside(d);
        if (page) {
          if (page.side.active === page.id) page.side.active = pageOf(d.id);
          page.id = pageOf(d.id); page.path = d.path; page.name = d.name;
        }
        any = true;
      }
      if (any) cx.spawn(async () => this.store());
    }
  }

  // Leaves the file shown in shared state, where the Files panel reads it. Only when it is
  // another one than the last told: setting shared state draws every mod again, this one too.
  tell(cx) {
    const now = this.doc()?.id ?? "";
    if (!this.tab || now === this.told) return;
    this.told = now;
    cx.spawn(async cx => { const d = this.doc(); this.told = d?.id ?? ""; this.say(d); await step(cx); this.name(d); });
  }

  // The pane is named after the file it shows (its header says so), and TITLE with none: a mod
  // pane's own title is its folder's name. A name someone gave it is left alone: one that is
  // none of TITLE, the last this copy gave and an open file's. Herdr keeps the name with the tab,
  // so after a restart it is one of those.
  name(d) {
    const me = panes().find(p => p.mod === MOD && p.tab === this.tab);
    if (!me) return;
    const want = d?.name ?? TITLE, has = me.name ?? "";
    const ours = !has || has === TITLE || has === this.named || this.docs.some(o => o.name === has);
    if (!ours) return;
    this.named = want;
    if (has !== want) run("pane.rename", { pane: me.pane, name: want });
  }

  say(d) {
    const all = { ...shared(SHOWN) };
    if (d) all[this.tab] = { path: d.path, on: d.on }; else delete all[this.tab];
    setShared(SHOWN, all);
  }

  // Shows the open file `o`: a tab of the strip clicked, or a mouse's back or forward button.
  // `focus`: false leaves the keyboard where it is (a file asked for with `keep`).
  show(o, cx, focus = true) {
    const side = o.side;
    if (this.doc(side) !== o) this.finishCsv(this.doc(side), cx);
    side.active = o.id;
    this.enter(side);
    this.found(side);
    if (focus) this.focus();
    this.look(o, cx); this.head(o, cx); this.store();
  }

  // The tab of `side` before (`by` -1) or after (1) the one shown, not going round.
  cycle(by, cx, side = this.cur) {
    const mine = this.of(side), at = mine.findIndex(d => d.id === side.active), o = mine[at + by];
    if (at >= 0 && o) this.show(o, cx);
  }

  // The commits that changed the file, in the tab's diff pane (`git-diff`), which is split in
  // under this one when the tab has none. The file is named as git has it: by its checkout's
  // top folder and its path under that, read on the file's own machine.
  history(d, cx) {
    if (!d?.path || !this.tab) return;
    const path = d.path, tab = this.tab;
    cx.spawn(async cx => {
      let top = null, prefix = "";
      try {
        const r = await exec("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd: path.slice(0, path.lastIndexOf("/")) || "/", on: d.on, timeout: 10000 });
        const lines = r.code === 0 ? r.stdout.split(/\r?\n/) : [];
        if (lines[0]) { top = lines[0]; prefix = lines[1] ?? ""; }
      } catch { /* no git, or the machine is away */ }
      if (!top) return void notify({ title: "This file is not in a Git repository", body: d.name, level: "info" });
      const here = panes().filter(p => p.tab === tab), there = here.find(p => p.mod === DIFF), me = here.find(p => p.mod === MOD) ?? here[0];
      if (!there && !me) return;
      setShared(DIFF_OPEN, { tab, root: top, on: d.on ?? null, source: { kind: "history", path: prefix + d.name }, at: Date.now() });
      if (there) run("pane.focus", { pane: there.pane });
      else run("pane.split", { pane: me.pane, direction: "down", mod: DIFF, props: { tab } });
      cx.notify();
    });
  }

  // The popup asks Files for its displayed folder. Never borrow another
  // menu's answer or guess a terminal when Files is absent or out of date.
  copyText(relative) {
    const file = this.menu.file;
    if (!file || focused()?.tab !== file.tab || (shared(MOVED)?.at ?? null) !== file.moved) return null;
    if (!relative) return file.path;
    const folder = shared("file-explorer.folder");
    if (!folder?.root || folder.request !== this.request || folder.tab !== file.tab || folder.on !== file.on) return null;
    const windows = nativeWindows(file.on);
    const root = normalizedPath(folder.root, windows), path = normalizedPath(file.path, windows);
    if (!root || !path) return null;
    const prefix = root.endsWith("/") ? root : root + "/";
    return path.startsWith(prefix) ? path.slice(prefix.length) : null;
  }

  copyPath(relative, cx) {
    const text = this.copyText(relative);
    if (!text) return;
    cx.write_to_clipboard(text);
    notify({ title: `Copied the ${relative ? "relative path" : "path"} of “${this.menu.file.name}”`, body: text });
  }

  // The tab's menu: what closes, the pin, and the other side. With one side a tab can make a
  // second one (not the only tab: send()); with two it goes across.
  openTabMenu(d) {
    const items = Object.entries(TAB_ACTIONS).map(([name, label]) => [name, label, this.closeTargets(name, d).length > 0]);
    items.splice(1, 0, ["toggle-pin", d.pinned ? "Unpin" : "Pin", !d.of]);
    if (this.split) items.push(["split-right", "Move to other side", !d.of]);
    else {
      const can = this.of(d.side).length > 1;
      items.push(["split-right", "Split right", can], ["split-down", "Split down", can]);
    }
    const src = d.of ?? d;
    if (this.pageBeside(src)) items.push(["preview-aside", "Close preview to the side", true]);
    else if (src.markdown && src.state) items.push(["preview-aside", "Preview to the side", true]);
    const file = { tab: this.tab, path: src.path, name: src.name, on: src.on, moved: shared(MOVED)?.at ?? null };
    items.push(["copy-path", "Copy path", true], ["copy-relative-path", "Copy relative path", false]);
    if (this.diffThere && src.path) items.push(["history", "Open history", true]);
    const groups = items.filter(([name]) => MENU_GROUPS.has(name)).length;
    // 12: the menu's padding, and the border Herdr draws inside this height. The width holds "Close
    // preview to the side" with a key such as "Ctrl ⇧ V".
    openOverlay({ mod: MOD, kind: "popup", width: 268, height: items.length * MENU_ROW + groups * MENU_LINE + 12,
      props: { tabMenu: { editor: this.editor, tab: d.n, items, file } } });
  }

  renderTabMenu() {
    const t = theme();
    const { editor, tab } = this.menu;
    const items = this.menu.items, bound = keys();
    const available = name => {
      if (name === "copy-path" || name === "copy-relative-path") return !!this.copyText(name === "copy-relative-path");
      return items.some(item => item[0] === name && item[2]);
    };
    const choose = (name, cx) => {
      if (!available(name)) return;
      if (name === "copy-path" || name === "copy-relative-path") this.copyPath(name === "copy-relative-path", cx);
      else setShared(TAB_ACTION, { editor, tab, name });
      closeOverlay(props().overlay);
    };
    return v_flex().id("fe-tab-menu").w_full().min_h(0).p(5).bg(t.popover).text_size(12.8).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") choose(items[this.menuAt][0], cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "up" || e.key === "down") {
          const by = e.key === "up" ? -1 : 1;
          do { this.menuAt = (this.menuAt + by + items.length) % items.length; }
          while (!available(items[this.menuAt][0]));
          cx.notify();
        } else return;
        cx.stop_propagation();
      })
      .children(items.map(([name, label], i) => {
        const can = available(name), icon = MENU_ICONS[label];
        // An item has the name of the command that does the same to the file shown. The copies have none.
        const key = name.startsWith("copy-") ? null : keyOf(name, bound);
        return v_flex().flex_none()
          .when(MENU_GROUPS.has(name), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
          .child(h_flex().id(`fe-menu-${name}`).h(MENU_ROW).px(8).gap(9).items_center().rounded(7).text_color(t.foreground)
            .when(i === this.menuAt, el => el.bg(t.selected))
            .when(can, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => choose(name, cx)))
            .when(!can, el => el.opacity(0.4))
            .child(icon ? svg(icon).size(14).flex_none().text_color(t.muted) : div().size(14).flex_none())
            .child(div().flex_1().min_w(0).truncate().child(label))
            .when(key !== null, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(key))));
      }));
  }

  // What a control of controls.js needs here, on the side that is being drawn: its action, which
  // brings that side into use first, and what a press on it does. The press ends at the control, so
  // neither the side nor Herdr hears of it: the side and the pane are brought into use here. The
  // keyboard stays with what has it on this side. From anywhere else, such as the other side or a
  // side panel, it comes here.
  uses(action) {
    const side = this.drawing;
    return [(cx, e) => { this.enter(side); action(cx, e); }, cx => {
      if (this.cur !== side || !this.hasKeyboard()) { this.enter(side); this.focus(); cx.notify(); }
      const me = panes().find(p => p.mod === MOD && p.tab === this.tab);
      if (me && !me.focused) run("pane.focus", { pane: me.pane });
    }];
  }

  // A button of a bar. `o`: as in controls.js, and `bold`, `italic`; `press` runs after a press.
  button(t, id, label, tip, action, o = {}) {
    const [act, press] = this.uses(action);
    const el = C.tool(t, id, label, act, { ...o, tip, press: cx => { press(cx); o.press?.(cx); } });
    if (o.bold) el.font_semibold();
    if (o.italic) el.italic();
    return el;
  }

  // One that is only an icon: `icon` is the name of one of Herdr's.
  iconButton(t, id, icon, tip, action, o = {}) {
    const [act, press] = this.uses(action);
    return C.icon(t, id, C.chrome(icon), tip, act, { ...o, press });
  }

  // The end of a tab: the button that closes it. A dot in it says that the file has unsaved text.
  // A pinned tab has no such button, only the dot.
  closeMark(t, o, dirty) {
    const id = `fe-shut-${o.n}`, dot = () => div().size(6).flex_none().rounded(3).bg(t.foreground);
    if (o.pinned) return h_flex().id(id).size(20).flex_none().items_center().justify_center().tooltip("Unsaved").child(dot());
    const tip = hint(dirty ? "Unsaved · close" : "Close", "close");
    // The button goes with its tab, and the keyboard may be on it.
    const [act, press] = this.uses(cx => { this.tabAction("close", o, cx); if (!this.docs.includes(o)) this.focus(); });
    return dirty ? C.control(t, id, act, { tip, hover: s => s.bg(t.hover), press }).size(20).rounded(6).child(dot())
      : C.icon(t, id, "mods/pane/close.svg", tip, act, { place: "row", press });
  }

  // A side's row of tabs. Its buttons (acts()) go beside them, or in a row of their own. With two
  // sides, the tab shown on the side the keyboard is not on is drawn fainter.
  strip(t, side) {
    const labels = this.labels ??= edit.tabLabels(this.docs.filter(o => !o.of));
    const k = side.k, here = side === this.cur;
    return h_flex().id(`fe-strip-${k}`).h(STRIP).flex_none().pl(STRIP_PAD).pr(8).gap(2).items_center().border_b(1).border_color(t.border).bg(t.background)
      // On the click, not the press: the press gives the keyboard to the pane itself.
      .on_click(() => { this.enter(side); this.focus(); })
      // Where its tabs are, for a tab dropped between them (overStrip()): the row's scroll and
      // each tab's width.
      .child(h_flex().id(`fe-tabs-${k}`).flex_1().min_w(0).h_full().gap(TAB_SPACE).items_center().overflow_x_scroll()
        .track_scroll(side.scroll)
        .children(this.of(side).map(o => {
          const on = o.id === side.active;
          const dirty = o.dirty || o.csvEdit?.changed;
          // A page beside is named after its text.
          const src = o.of ?? o, label = labels.get(src.id) ?? src.name, where = o.on ? `${o.on}: ${o.path}` : o.path;
          return h_flex().id(`fe-tab-${o.n}`).h(TAB_HEIGHT).flex_none().max_w(220).pl(9).pr(4).gap(6).items_center().rounded(7).cursor_pointer()
            .text_size(12.5).text_color(on && here ? t.foreground : t.muted)
            .when(on, el => el.bg(here ? t.selected : t.hover))
            .when(!on, el => el.hover(s => s.bg(t.hover)))
            .when(Boolean(this.drag?.moving && this.drag.doc === o), el => el.opacity(0.45))
            .on_size_change(size => { o.tabWidth = size.width / (settings().zoom || 1); })
            .tooltip(o.of ? `The rendered page of ${where}` : `${o.pinned ? "Pinned · " : ""}${where}`)
            // A press that then moves is a drag (pointer()): the tab goes to another place in
            // its strip, or to the other side.
            .on_mouse_down("left", e => {
              this.mediaDrag = null;
              this.drag = { doc: o, x: e.position.x, y: e.position.y, moving: false, zone: null, at: null };
            })
            .on_click((e, cx) => { if (e.click_count === 2) o.temporary = false; this.show(o, cx); cx.notify(); })
            .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openTabMenu(o); })
            .when(o.pinned, el => el.child(svg("mods/workspace-chrome/pin.svg").size(12).flex_none().text_color(t.accent)))
            .when(Boolean(o.of), el => el.child(div().flex_none().text_color(t.dim).child("Preview")))
            // Herdr bundles Geist Mono's italic face. Its default UI font only has an upright face.
            .child(div().min_w(0).truncate().when(o.temporary, el => el.font_family("Geist Mono").italic()).child(label))
            .when(!o.pinned || dirty, el => el.child(this.closeMark(t, o, dirty)));
        })));
  }

  // The buttons of the file `side` shows: beside its tabs, or under them when the side is narrow.
  acts(t, side, d) {
    const k = side.k, out = [];
    // A button's command is for its own side, which the keyboard may not be on yet.
    const does = name => cx => { this.enter(side); this.command(name, cx); };
    if (d?.state) {
      if (!d.preview) out.push(this.button(t, `fe-wrap-${k}`, "Wrap", hint(d.wrap ? "Don't wrap long lines" : "Wrap long lines", "wrap"), does("wrap"), { on: d.wrap }));
      if (d.kind) out.push(this.button(t, `fe-preview-${k}`, "Preview", hint(d.preview ? "Back to the text" : "Show it rendered", "preview"), does("preview"), { on: d.preview }));
      if (d.diff.marks.length > 0 && !d.preview) {
        const says = `${d.diff.marks.length === 1 ? "1 change" : `${d.diff.marks.length} changes`} since the last commit: go to the next`;
        out.push(this.button(t, `fe-changes-${k}`, `±${d.diff.marks.length}`, hint(says, "next-change"), does("next-change"), { name: says }));
      }
      out.push(this.button(t, `fe-find-${k}`, "Find", hint("Find in this file", "find"), does("find"), { on: side.find.open }));
      if (!d.readonly) {
        const dirty = d.dirty || d.csvEdit?.changed;
        out.push(this.button(t, `fe-save-${k}`, d.saving ? "Saving…" : "Save", hint(dirty ? "Save" : "Nothing to save", "save"), does("save"), { off: !dirty }));
      }
    }
    if (["document", "sheet", "pdf"].includes(d?.kind)) {
      out.push(this.button(t, `fe-external-${k}`, d.on ? "Open local copy" : "Open with default app",
        d.on ? "Open a temporary copy. Changes will not be sent back" : "Open in the default application", cx => {
          const { path, on } = d;
          cx.spawn(async () => {
            try { await previews.openExternal(path, on); }
            catch { notify({ title: "Couldn't open this file externally", level: "info" }); }
          });
        }));
    }
    if (d?.kind === "html") out.push(this.button(t, `fe-browser-${k}`, "Open in browser",
      "Open trusted pages only. Scripts can read and share project web files, including JSON.", does("open-browser")));
    if (d?.kind === "image" && d.media && !d.mediaError) out.push(this.button(t, `fe-reload-image-${k}`, "Reload",
      "Reload this image", cx => this.refreshPreview(d, cx, true), { off: Boolean(d.previewJob) }));
    return out;
  }

  // Markdown's own row: what the shortcuts do, as buttons.
  tools(t, side) {
    const b = (name, label, tip, o) => this.button(t, `fe-md-${name}-${side.k}`, label, hint(tip, name), cx => {
      this.enter(side);
      // The press leaves the keyboard in a find field, where command() would do nothing.
      side.find.focused = null;
      this.command(name, cx); this.focus();
    }, { ...o, name: tip });
    return h_flex().id(`fe-tools-${side.k}`).h(32).flex_none().px(6).gap(1).items_center().border_b(1).border_color(t.border).overflow_hidden()
      .child(b("bold", "B", "Bold", { bold: true }))
      .child(b("italic", "I", "Italic", { italic: true }))
      .child(b("strike", "S", "Strikethrough"))
      .child(b("code", "</>", "Code"))
      .child(b("link", "Link", "Link"))
      .child(div().w(1).h(14).mx(5).flex_none().bg(t.border))
      .child(b("bullets", "• List", "Bulleted list"))
      .child(b("numbers", "1. List", "Numbered list"))
      .child(b("tasks", "☐ Tasks", "Task list: again ticks them"));
  }

  // Editor hides its selection while Find owns the keyboard. Keep it mounted
  // underneath a scrollable source view so returning to editing preserves undo.
  locateMatch(d) {
    if (!d) return;
    this.finishAlignment(d.side);
    const f = d.side.find, m = f.matches[f.at];
    if (!f.open || !m || d.preview || !d.state) { f.source = null; return; }
    if (f.source?.text !== d.text || f.source.doc !== d.n || f.source.name !== d.name) {
      const starts = [0];
      for (let i = d.text.indexOf("\n"); i >= 0; i = d.text.indexOf("\n", i + 1)) starts.push(i + 1);
      f.source = { doc: d.n, name: d.name, text: d.text, starts, tab: indentOf(d).size,
        styles: edit.findStyles(d.name, d.text, starts) };
    }
    if (!f.cell || !f.width) return; // Keep the editor visible until the first measurement.
    const s = f.source, zoom = settings().zoom || 1;
    const digits = Math.max(MIN_DIGITS, String(s.starts.length).length);
    const gap = FOLD_WIDTH + NUMBER_GAP;
    s.numberGap = gap / zoom;
    s.gutter = s.numberGap + digits * f.cell;
    // Keep the editor's margin when all the rows fit. Once the list scrolls,
    // the last column must clear the scrollbar's wider pointer area.
    const capacity = margin => Math.max(1, Math.floor((f.width * zoom - gap - margin) / (f.cell * zoom)) - digits);
    s.capacity = capacity(SCROLLBAR_WIDTH);
    let columns = d.wrap ? s.capacity : 0;
    const wide = capacity(RIGHT_MARGIN);
    let fitted;
    if (d.wrap && wide > columns) {
      const visible = f.height ? Math.floor(f.height / rowHeight(zoom, textSize())) : Infinity;
      if (s.fit?.columns !== wide || s.fit.visible !== visible) {
        s.fit = { columns: wide, visible, rows: edit.findRows(s.text, s.starts, wide, s.tab, visible) };
      }
      fitted = s.fit.rows;
      if (fitted) columns = wide;
    }
    if (s.columns !== columns) {
      s.columns = columns;
      s.rows = fitted ?? edit.findRows(s.text, s.starts, columns, s.tab);
    }
    f.scroll ??= VirtualListScrollHandle.new();
    // Clip the active row outside the draw, even for a match far into a long line.
    s.activeRow = edit.rowAt(s.rows, m.start);
    s.activeRange = edit.findRow(s, s.activeRow, m);
    s.press = s.click = null;
    s.reveal = true;
    s.aligned = false;
    f.scroll.scroll_to_item(s.activeRow, "center");
  }

  // Herdr exposes no editor scroll offset. Like travel(), reveal a row below
  // the viewport, then the first visible row, then the match. Only do this
  // behind Find. Never let a temporary caret become an edit or search origin.
  finishAlignment(side) {
    const f = side.find, move = f.align;
    if (!move) return;
    f.align = null;
    const { doc, caret, match, text } = move;
    if (caret && this.docs.includes(doc) && doc.text === text && same(doc.state.selected_range(), caret))
      doc.state.set_selected_range(match);
  }

  alignFind(d, height, cx) {
    const side = d.side, f = side.find, source = f.source, match = f.matches[f.at];
    if (!source?.rows || !match || !f.height) return;
    // With Wrap off the editor can also be scrolled sideways: a caret at a row's start undoes that.
    source.aligned = d.wrap && source.rows.length * height <= f.height;
    if (source.aligned) return;
    const move = f.align = { doc: d, text: d.text, match };
    const current = () => f.align === move && d.side === side && this.docs.includes(d) && this.shown(d);
    cx.spawn(async cx => {
      // The list applies scroll_to_item during layout. Let rapid typing settle.
      await step(cx);
      await cx.sleep(MOVE_AFTER);
      try {
        if (!current() || !f.focused || !f.open || f.source !== source) return;
        const top = Math.round(f.scroll.offset().y / height);
        source.top = top;
        const visible = f.height / height;
        const { rows, activeRow } = source;
        if (activeRow < top || activeRow >= top + visible) return;
        for (const i of [Math.min(rows.length - 1, top + Math.ceil(visible)), top]) {
          if (d.preview || d.text !== move.text || !selects(d.text, move.caret ?? match, d.state.selected_range())) return;
          move.caret = { start: rows[i], end: rows[i] };
          d.state.set_selected_range(move.caret);
          await cx.sleep(MOVE_AFTER);
          if (!current()) return;
        }
        // Going back to a match past the pane's width scrolls the editor sideways again.
        const row = source.activeRange;
        source.aligned = d.wrap || (row.start === rows[activeRow] && match.end <= row.end);
      } finally {
        if (f.align === move) this.finishAlignment(side);
      }
    });
  }

  // Virtual rows only draw. The parent uses the same bounds for pointer input.
  sourceRows(t, f, id, height, bounds) {
    const source = f.source, { text, starts, rows, tab, gutter } = source;
    const palette = codeColors(t);
    // Divide the work across the viewport. The list can request rows in any order.
    const visible = Math.min(rows.length, Math.ceil(f.height / height) + 1);
    const maxLength = Math.min(4096, Math.floor(16384 / Math.min(visible, starts.length)));
    const maxTokens = Math.floor(1024 / visible);
    const span = value => {
      const runs = edit.findRuns(value, tab);
      const part = r => div().flex_none().whitespace_nowrap().w(r.width * f.cell)
        .child(r.text.replace(/\t/g, " ".repeat(tab)).replace(/ /g, "\u00a0"));
      return runs.length === 1 ? part(runs[0]) : h_flex().flex_none().children(runs.map(part));
    };
    return i => {
      const range = bounds(i), { start, line, end, a, b, hit, newline } = range;
      const el = h_flex().id(`${id}-${i}`).h(height).items_center().overflow_hidden()
        .child(div().w(gutter).pr(source.numberGap).flex_none().whitespace_nowrap().text_right()
          .text_color(hit ? t.accent : t.muted).child(rows[i] === starts[line] ? String(line + 1) : ""));
      const pieces = source.styles?.(range, maxLength, maxTokens);
      if (pieces) return el.children(pieces.map(p => span(p.text).text_color(palette[p.tone] ?? t.foreground)
        .when(p.tone === "strong" || p.tone === "heading", part => part.font_bold())
        .when(p.tone === "emphasis", part => part.italic())
        .when(p.marked, part => part.bg(t.selection))));
      const before = text.slice(start, hit ? a : end);
      return el
        .child(h_flex().min_w(0).flex_shrink_1().overflow_hidden().child(span(before)))
        .when(hit, el => el.child(span(newline ? " " : text.slice(a, b)).bg(t.selection))
          .child(span(text.slice(b, end)).flex_1().min_w(0).overflow_hidden()));
    };
  }

  findSource(t, d, cx) {
    const f = d.side.find, m = f.matches[f.at], source = f.source;
    const { text, starts, rows, gutter } = source;
    const id = `fe-source-${d.n}`, size = textSize(), zoom = settings().zoom || 1, height = rowHeight(zoom, size);
    const bounds = i => i === source.activeRow ? source.activeRange : edit.findRow(source, i, m);
    const measure = (key, count = 1) => ({ width, height }, cx) => {
      const value = width / zoom / count;
      if (value <= 0 || !this.shown(d) || d.side.find !== f) return;
      if (value === f[key] && (key !== "width" || (f.height === height / zoom && f.zoom === zoom))) return;
      if (key === "width") { f.height = height / zoom; f.zoom = zoom; }
      f[key] = value;
      this.locateMatch(d);
      cx.notify();
    };
    const point = e => {
      if (!e.local_position || f.source !== source || !this.shown(d) || d.text !== text) return;
      const x = e.local_position.x / zoom - gutter;
      const i = Math.floor((e.local_position.y / zoom + f.scroll.offset().y) / height);
      const margin = rows.length * height > f.height ? SCROLLBAR_WIDTH : RIGHT_MARGIN;
      if (i < 0 || i >= rows.length || x < 0 || x + gutter >= f.width - margin / zoom) return;
      const range = bounds(i), p = edit.findPoint(source, range, x, f.cell);
      p.onMatch = range.hit && p.glyph >= range.a && (p.glyph < range.b || range.newline);
      return p;
    };
    // Average several line numbers so rounding a single digit to pixels
    // doesn't shift the caret near the far edge of a long row.
    const label = String(starts.length).repeat(8);
    const body = v_flex().id(id + "-body").absolute().inset_0().size_full()
      .font_family(settings().font_family).text_size(size).overflow_hidden()
      .on_size_change(measure("width"))
      .child(div().id(id + "-cell").absolute().top(0).left(0).opacity(0).whitespace_nowrap()
        .child(label).on_size_change(measure("cell", label.length)));
    if (!rows) return body;
    if (source.reveal) {
      source.reveal = false;
      this.alignFind(d, height, cx);
    }
    const row = this.sourceRows(t, f, id, height, bounds);
    const realign = (_e, cx) => {
      source.press = null;
      this.finishAlignment(d.side);
      this.alignFind(d, height, cx);
    };
    // A translucent fill would show the editor's text through the Find rows.
    return body.bg(t.background?.slice(0, 7)).text_color(t.foreground)
      .on_scroll_wheel(realign)
      // A scrollbar drag moves the list without a wheel event.
      .on_window_mouse_up("left", (e, cx) => {
        if (f.source !== source || !f.focused || source.press || source.click || !this.shown(d)) return;
        if (source.top !== Math.round(f.scroll.offset().y / height)) realign(e, cx);
      })
      .on_mouse_down("left", (e, cx) => {
        // Only the editor itself can add a cursor or select a block. Until it shows the same
        // rows, its cursor would land on another line: the press is a plain click then.
        const native = source.aligned && (e.modifiers?.alt || e.modifiers?.shift);
        source.press = native ? null : point(e);
        if (!source.press) return;
        source.press.link = linkModifier(e);
        cx.stop_propagation();
      })
      .on_mouse_up("left", (e, cx) => {
        const from = source.press, to = point(e);
        source.press = null;
        if (!from || !to) return;
        cx.stop_propagation();
        this.finishAlignment(d.side);
        const click = from.at === to.at;
        const url = click && from.link && linkModifier(e) && to.glyph >= 0 && edit.urlAt(text, { start: to.glyph, end: to.glyph + 1 });
        const range = click && to.onMatch && !url ? m : { start: Math.min(from.at, to.at), end: Math.max(from.at, to.at) };
        source.click = click ? { range, glyph: to.glyph } : null;
        d.state.set_selected_range(range);
        d.state.focus();
        if (url) openWeb(url, cx);
        cx.notify();
      })
      .child(v_virtual_list(id, rows.length, height, i => String(i),
        range => Array.from({ length: range.end - range.start }, (_, i) => row(range.start + i)))
        .track_scroll(f.scroll).flex_1().min_h(0))
      .child(Scrollbar.vertical(id).absolute().inset_0());
  }

  // The second press can land on another word after the list disappears.
  // Use the first press's source offset. A new single press passes through.
  findClick(d) {
    const s = d.side.find.source;
    return div().id(`fe-find-click-${d.n}`).absolute().inset_0()
      .on_mouse_down("left", (e, cx) => {
        const click = s.click;
        if (e.click_count > 1 && click && s.text === d.text && selects(d.text, click.range, d.state.selected_range())) {
          cx.stop_propagation();
          const word = click.glyph >= 0 && edit.wordAt(d.text, click.glyph);
          if (e.click_count >= 3) click.range = edit.lines(d.text, click.range);
          else if (word && word.end > click.glyph) click.range = word;
          d.state.set_selected_range(click.range);
        } else s.click = null;
        cx.notify();
      });
  }

  finder(t, side, d) {
    const f = side.find, k = side.k, n = f.matches.length, has = Boolean(side.query.value());
    const count = f.error ? "Not a pattern" : !has ? "" : !n ? "No results" : f.at >= 0 ? `${f.at + 1} of ${n}` : `${n} found`;
    const wrong = Boolean(f.error);
    const field = (state, error) => C.field(t, state, { place: "panel", error }).flex_1().min_w(60);
    const can = !d.readonly && !d.preview;
    // The replace field is made right after the search field, for Tab to go there before the buttons.
    let to = null;
    const query = () => { const el = field(side.query, wrong); if (f.replacing && can) to = field(side.to); return el; };
    // The line shortcut returns the keyboard to the native selection.
    const m = f.at >= 0 ? f.matches[f.at] : null;
    const at = m ? edit.position(d.text, m.start, f.source?.starts) : null;
    const part = m ? edit.findPreview(d.text, m, m.start - at.column + 1) : null;
    const move = by => { if (!f.focused) side.query.focus(); this.step(by, side); };
    const goTip = `${d.preview ? "Go to this line in the text, with the keyboard there" : "Go to this line, with the keyboard in the text"} (${keyLabel("secondary-enter")})`;
    const goLink = () => {
      const [act, press] = this.uses(cx => this.goTo(cx, side));
      return C.link(t, `fe-find-go-${k}`, `Go to line ${at.line}`, act, { tip: goTip, press });
    };
    // Each row is as tall as a bar, 32 px. The last one leaves 1 px for the line under them.
    const replacing = f.replacing && can;
    const row = last => h_flex().h(last ? 31 : 32).flex_none().items_center();
    return v_flex().id(`fe-find-bar-${k}`).flex_none().px(8).border_b(1).border_color(t.border).bg(t.surface)
      .child(row(!part && !replacing).gap(4)
        .child(this.button(t, `fe-find-more-${k}`, C.chevron(t, f.replacing), hint("Replace", "replace"), () => {
          f.replacing = !f.replacing;
          // Its field goes, and the press left the keyboard there.
          if (!f.replacing && f.focused === "to") side.query.focus();
        }, { off: !can, name: `Replace, ${f.replacing ? "open" : "folded"}` }).px(0))
        .child(query())
        .child(div().w(74).flex_none().text_right().text_size(11.5).text_color(wrong ? t.ansi1 : t.dim).child(count))
        .child(this.button(t, `fe-find-cs-${k}`, "Aa", "Match case", () => { f.cs = !f.cs; this.search(true, side); }, { on: f.cs, name: "Match case" }))
        .child(this.button(t, `fe-find-re-${k}`, ".*", "Regular expression", () => { f.regex = !f.regex; this.search(true, side); }, { on: f.regex, name: "Regular expression" }))
        .child(this.button(t, `fe-find-prev-${k}`, "↑", hint("Previous match", "find-prev"), () => move(-1), { off: !n, name: "Previous match" }))
        .child(this.button(t, `fe-find-next-${k}`, "↓", hint("Next match", "find-next"), () => move(1), { off: !n, name: "Next match" }))
        .child(this.iconButton(t, `fe-find-shut-${k}`, "x", hint("Close", "escape"), () => this.closeFind(side))))
      .when(Boolean(part), el => el.child(row(!replacing).id(`fe-find-line-${k}`).ml(26).pl(4).pr(4).gap(10).cursor_pointer().text_size(11.5)
        .tooltip(goTip)
        .on_click((_e, cx) => { this.goTo(cx, side); cx.notify(); })
        .child(goLink())
        .child(h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_color(t.muted)
          .child(div().flex_none().child(part.before))
          .child(div().flex_none().px(1).rounded(3).bg(t.selection).text_color(t.foreground).child(part.hit))
          .child(div().flex_1().min_w(0).truncate().child(part.after)))))
      .when(replacing, el => el.child(row(true).gap(4).pl(28)
        .child(to)
        .child(this.button(t, `fe-find-one-${k}`, "Replace", `Replace this match, and go to the next (${keyLabel("enter")})`, cx => this.replaceOne(cx, side), { off: !n }))
        .child(this.button(t, `fe-find-all-${k}`, "Replace all", "Replace every match", () => this.replaceAll(side), { off: !n }))));
  }

  // The strip beside the text: the file from top to bottom, with a mark where its lines differ
  // from the last commit. It is a map and not a margin: Herdr's editor gives a mod nothing to
  // draw beside a line, and doesn't say how far it is scrolled. So the strip is as tall as the
  // file's lines would be, and no taller than the pane: a short file's marks are level with
  // their lines (until a long line wraps above them), a long file's show where to scroll to.
  // A click goes to the lines.
  ruler(t, d) {
    const lines = Math.max(1, d.diff.lines), color = { added: t.ansi2, changed: t.ansi4, deleted: t.ansi1 };
    return div().w(RULER).flex_none().border_l(1).border_color(t.border)
      .child(div().id(`fe-ruler-${d.n}`).relative().w_full().h(lines * rowHeight(settings().zoom || 1, textSize())).max_h("100%").overflow_hidden()
        .children(d.diff.marks.map((m, i) => {
          // What reaches the last line hangs from the bottom, so its least height stays inside.
          const last = m.line + Math.max(1, m.count) >= lines;
          return div().id(`fe-mark-${d.n}-${i}`).absolute().left(0).w_full().min_h(MARK).cursor_pointer()
            .when(last, el => el.bottom(0))
            .when(!last, el => el.top(`${(m.line / lines) * 100}%`))
            .h(`${(m.count / lines) * 100}%`)
            .tooltip(diff.say(m))
            .on_click((_e, cx) => { this.change(0, m, cx, d); cx.notify(); })
            .child(div().ml(2).w(4).h_full().min_h(MARK).rounded(1).bg(color[m.kind]));
        })));
  }

  // The rendered Markdown. HTML in it is shown as text. What the reader selects is kept (`place`,
  // in the text), for going back to the text there. While the find bar has a query its matches
  // are lit, the one it is at in the theme's yellow: no more than LIT_MOST of them, and found
  // by search(), never here.
  //
  // `tab`: the tab that shows the page. Another one than `d` is its page beside, on the other
  // side: what is selected there is not a place in a preview to go back from, and the matches
  // lit are those of the find bar over the text, while the text is what its side shows.
  page(t, d, tab = d) {
    const preview = d.markdownPreview?.source === d.text ? d.markdownPreview : null;
    const links = preview?.links;
    const source = links?.text ?? d.text;
    const blocks = preview?.blocks;
    if (!blocks) return this.markdownText(t, d, tab, links, { text: source, start: 0, end: source.length });
    return v_flex().id(`fe-md-page-${tab.n}`).w_full().min_w(0).gap(8)
      .on_size_change((size, cx) => {
        const width = Math.floor(size.width / (settings().zoom || 1));
        if (width > 0 && width !== tab.markdownWidth) { tab.markdownWidth = width; cx.notify(); }
      })
      .children(blocks.map(block => {
        if (block.type === "text") return this.markdownText(t, d, tab, links, block).scrollable(false);
        const media = mediaFor(d, block.path);
        const label = block.alt || block.path;
        const figure = div().id(`fe-md-figure-${tab.n}-${block.start}`).min_w(0).flex_none();
        if (!media) return figure.text_color(t.muted).child(label);
        if (media.error) return figure.child(h_flex().gap(8).items_center()
          .child(div().text_color(t.ansi1).child(label + " — " + media.error))
          .when(media.retryable, el => el.child(this.button(t, `fe-md-retry-${tab.n}-${block.start}`, "Try again",
            "Reload this image", cx => { retryMedia(d, block.path, cx); this.focus(); }))));
        const natural = Math.min(media.width, media.displayWidth);
        const width = Math.min(tab.markdownWidth || 600, natural);
        const height = width * media.displayHeight / media.displayWidth;
        return figure.child(image(media.asset).w(width).h(height)).tooltip(label);
      }));
  }

  markdownText(t, d, tab, links, block) {
    const { text, start, end, prefixLength = 0 } = block;
    const original = pos => {
      const offset = Math.max(start, Math.min(end, start + pos - prefixLength));
      return links?.source(offset) ?? offset;
    };
    let view = TextView.markdown(`fe-md-${tab.n}-${start}`, text).raw_html(false).selectable(true);
    if (tab === d) view = view.on_selection_change(s => {
      if (!this.docs.includes(d) || !d.preview) return;
      d.place = s?.range ? { start: original(s.range.start), end: original(s.range.end) } : null;
      d.picked = s?.text ?? "";
    });
    if (d.side.find.open && this.shown(d)) for (const mark of d.side.find.highlights?.get(start) ?? []) {
      const color = mark.active ? tint(t.ansi3, "66") : t.selection;
      view = view.highlight_range(prefixLength + mark.start - start, prefixLength + mark.end - start, color);
    }
    return view;
  }

  pageButtons(t, d, label, before, after) {
    return [this.iconButton(t, `fe-prev-page-${d.n}`, "chevron-left", "Previous page", cx => this.previewPage(d, -1, cx), { off: !before }),
      div().px(4).flex_none().whitespace_nowrap().child(label),
      this.iconButton(t, `fe-next-page-${d.n}`, "chevron-right", "Next page", cx => this.previewPage(d, 1, cx), { off: !after })];
  }

  pager(t, d, label, before, after) {
    return h_flex().h(32).flex_none().gap(8).items_center().justify_center()
      .border_b(1).border_color(t.border).bg(t.surface).text_size(12).text_color(t.muted)
      .children(this.pageButtons(t, d, label, before, after));
  }

  csvTable(t, d, empty) {
    if (d.readonly) return empty(d.readonly, true);
    const result = d.csv;
    const sheet = d.kind === "sheet";
    if (!result?.rowCount) return empty(sheet ? "This sheet is empty" : "This CSV file is empty");
    const firstCol = result.columnPage * previews.CSV_COLS;
    const cols = Math.min(result.columns - firstCol, previews.CSV_COLS);
    const id = `fe-csv-${d.n}-${d.sheet ?? "csv"}-${result.page}-${result.columnPage}`, first = result.page * previews.CSV_ROWS;
    const widths = Array.from({ length: cols }, (_, i) => {
      const width = d.csvWidths?.[firstCol + i];
      return Number.isFinite(width) ? csvWidth(width) : CSV_WIDTH;
    });
    const editing = d.csvEdit;
    const sizes = editing ? result.rows.map((_, i) => i === editing.rowIndex ? CSV_EDIT_ROW : CSV_ROW) : null;
    const cell = width => div().w(width).h_full().flex_none().flex().items_center().px(8).border_r(1).border_color(t.border);
    const label = (value, color) => div().min_w(0).truncate().text_color(color).child(value);
    const gutter = value => cell(CSV_GUTTER).child(label(value, t.dim));
    const row = (record, index) => h_flex().h(editing?.rowIndex === index ? CSV_EDIT_ROW : CSV_ROW)
      .items_center().border_b(1).border_color(t.border).bg(index % 2 ? t.surface : t.background)
      .child(gutter(String(first + index + 1)))
      .children(widths.map((width, i) => {
        const value = record.cells[i];
        if (editing?.rowIndex === index && editing.column === firstCol + i) {
          return cell(width).px(3).child(Textarea.new(editing.state).w_full().h(CSV_EDIT_ROW - 8).p(4).rounded(4)
            .bg(t.background).border(1).border_color(t.accent).text_size(12));
        }
        return cell(width).child(label(value?.label ?? "", value?.link ? t.accent : t.foreground));
      }));
    const header = h_flex().h(CSV_ROW).flex_none().items_center().border_b(1).border_color(t.border).bg(t.raised)
      .child(gutter("#")).children(widths.map((width, i) => {
        const col = firstCol + i;
        return cell(width).relative().child(label(String(col + 1), t.dim))
          .child(div().id(`fe-csv-grip-${d.n}-${col}`).absolute().right(0).top(0).bottom(0).w(8).cursor_col_resize()
            .when(this.csvDrag?.doc === d && this.csvDrag.col === col, el => el.bg(t.accent))
            .hover(s => s.bg(t.accent)).tooltip("Drag to resize column")
            .on_mouse_down("left", (e, cx) => {
              cx.stop_propagation();
              if (e.click_count === 2) {
                if (d.csvWidths) delete d.csvWidths[col];
                this.csvDrag = null;
                this.store();
              } else this.csvDrag = { doc: d, col, x: e.position.x, width };
              cx.notify();
            }));
      }));
    const hitCell = (e, cx) => {
      if (sheet || !e.local_position || (!linkModifier(e) && e.click_count !== 2)) return;
      const zoom = settings().zoom || 1;
      let x = e.local_position.x / zoom - CSV_GUTTER;
      if (x < 0) return;
      let y = e.local_position.y / zoom + d.csvScroll.offset().y;
      let index = 0;
      while (index < result.rows.length && y >= (sizes?.[index] ?? CSV_ROW)) {
        y -= sizes?.[index] ?? CSV_ROW;
        index++;
      }
      if (y < 0 || index >= result.rows.length) return;
      let col = 0;
      while (col < cols && x >= widths[col]) x -= widths[col++];
      if (col >= cols || (editing?.rowIndex === index && editing.column === firstCol + col)) return;
      if (linkModifier(e)) {
        const field = result.rows[index].cells[col];
        const url = field && edit.firstUrl(previews.csvValue(d.text.slice(field.start, field.end)));
        if (url) { cx.stop_propagation(); openWeb(url, cx); }
      } else {
        cx.stop_propagation();
        this.startCsv(d, index, firstCol + col, cx);
        cx.notify();
      }
    };
    return v_flex().id(`fe-csv-${d.n}`).flex_1().min_h(0)
      .on_window_mouse_move((e, cx) => {
        const drag = this.csvDrag;
        if (drag?.doc !== d) return;
        if (e.pressed_button !== "left") { this.csvDrag = null; this.store(); cx.notify(); return; }
        const width = csvWidth(Math.round(drag.width + (e.position.x - drag.x) / (settings().zoom || 1)));
        if (width === (d.csvWidths?.[drag.col] ?? CSV_WIDTH)) return;
        (d.csvWidths ??= {})[drag.col] = width;
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.csvDrag?.doc !== d) return;
        this.csvDrag = null;
        this.store();
        cx.notify();
      })
      .child(this.pager(t, d, `Rows ${first + 1}–${first + result.rows.length} of ${result.rowCount}`,
        first > 0, first + result.rows.length < result.rowCount))
      .when(result.columns > previews.CSV_COLS, el => el.child(h_flex().h(32).flex_none().gap(6).items_center().justify_center()
        .text_size(11).text_color(t.muted).border_b(1).border_color(t.border)
        .child(this.iconButton(t, `fe-prev-col-${d.n}`, "chevron-left", "Previous columns", cx => this.csvColumns(d, -1, cx), { off: !firstCol }))
        .child(`Columns ${firstCol + 1}–${firstCol + cols} of ${result.columns}`)
        .child(this.iconButton(t, `fe-next-col-${d.n}`, "chevron-right", "Next columns", cx => this.csvColumns(d, 1, cx), { off: firstCol + cols >= result.columns }))))
      .when(result.clipped || result.unclosed, el => el.child(div().px(8).py(4).flex_none().text_size(11).text_color(t.muted)
        .child([result.clipped ? "Long cells shortened in the grid" : "", result.unclosed ? "Fix the unclosed quote in source to edit cells" : ""].filter(Boolean).join(" · "))))
      .child(div().id(`fe-csv-scroll-${d.n}`).flex_1().min_h(0).min_w(0).overflow_x_scrollbar()
        .child(v_flex().w(CSV_GUTTER + widths.reduce((sum, width) => sum + width, 0)).h_full().min_h(0)
          .child(header)
          .child(v_flex().id(`${id}-body`).relative().flex_1().min_h(0).on_mouse_down("left", hitCell)
            .child(v_virtual_list(id, result.rows.length, sizes ?? CSV_ROW,
              i => String(first + i),
              range => result.rows.slice(range.start, range.end).map((record, i) => row(record, i + range.start)))
              .track_scroll(d.csvScroll).flex_1().min_h(0))
            .child(Scrollbar.vertical(id).absolute().inset_0()))))
      .child(h_flex().h(32).flex_none().items_center().px(8).gap(6).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(sheet ? "Read-only · drag a column edge to resize" : editing ? "Editing cell · changes are saved with the file" : "Double-click a cell to edit · drag a column edge to resize"))
        .when(Boolean(editing), el => el
          .child(this.button(t, `fe-csv-cancel-${d.n}`, "Cancel", "Discard typing in this cell", cx => this.finishCsv(d, cx, true)))
          .child(this.button(t, `fe-csv-apply-${d.n}`, "Apply cell", "Apply to the unsaved CSV draft", cx => this.finishCsv(d, cx), { on: true }))));
  }

  zoomCommand(d, name) {
    if (!zoomable(d)) return;
    const current = mediaLayout(d);
    if (name === "zoom-actual" && !current.size.hasIntrinsicSize) return;
    if (name === "zoom-out" && current.scale <= current.minScale) return;
    if (name === "zoom-in" && current.scale >= current.maxScale) return;
    let next;
    if (name === "zoom-fit") next = { mode: "fit" };
    else if (name === "zoom-actual") {
      next = current.mode === "fit" && !current.panY ? { mode: "custom", scale: 1, panX: 0, panY: 0 } : mediaZoom.zoomAt(current, 1);
    } else next = mediaZoom.zoomAt(current, mediaZoom.stepScale(current, name === "zoom-in" ? 1 : -1));
    if (d.flowY == null && !d.mediaView?.alignTop && sameMediaView(next, current)) return;
    if (this.mediaDrag?.doc === d) this.mediaDrag = null;
    d.pendingScroll = d.flowY = null;
    d.mediaView = next;
  }

  previewKey(e, cx) {
    const d = this.doc(), m = e.modifiers ?? {};
    if (!zoomable(d) || this.closing || d.csvEdit || (d.state && (d.side.find.open || d.side.find.focused))
      || m.control || m.alt || m.platform || m.function) return;
    // A reported character already accounts for the keyboard layout and Shift.
    const key = e.key_char || e.key;
    if (!e.key_char && m.shift && key !== "+" && key !== "=") return;
    const name = key === "+" || key === "=" ? "zoom-in" : key === "-" || key === "−" ? "zoom-out" : key === "0" ? "zoom-fit" : null;
    if (!name) return;
    this.zoomCommand(d, name);
    cx.stop_propagation();
    cx.notify();
  }

  zoomBar(t, d, current) {
    const labels = mediaZoom.labels(current);
    // A press brings the keyboard here, for the plain zoom keys. Enter on one leaves it on the button.
    const button = (id, label, tip, name, options) => this.button(t, `fe-zoom-${id}-${d.n}`, label, tip, () => this.zoomCommand(d, name),
      { ...options, name: C.spoken(tip), press: () => this.handle.focus() });
    const row = h_flex().min_w("100%").flex_none().gap(2).px(4).items_center().justify_center();
    if (d.media.pages) {
      const { page, pages } = d.media;
      if (d.media.cache && pages > 1) row.child(this.button(t, `fe-thumbs-${d.n}`, "Pages", "Toggle page thumbnails", () => {
        d.hideThumbs = !d.hideThumbs;
        d.thumbY = null;
      }, { on: !d.hideThumbs }));
      const label = current.vw < 420 ? `${page} / ${pages}` : `Page ${page} of ${pages}`;
      row.children(this.pageButtons(t, d, label, !d.previewJob && page > 1, !d.previewJob && page < pages))
        .child(div().w(1).h(14).mx(3).flex_none().bg(t.border));
    }
    row.child(button("out", "−", "Zoom out (-)", "zoom-out", { off: current.scale <= current.minScale }))
      .child(button("percent", labels.pct, labels.tip, "zoom-fit"))
      .child(button("in", "+", "Zoom in (+)", "zoom-in", { off: current.scale >= current.maxScale }))
      .child(button("fit", "Fit", "Fit to pane (0)", "zoom-fit", { on: current.mode === "fit" }));
    if (labels.actual) row.child(button("actual", labels.actual, labels.actualTip, "zoom-actual", { on: labels.actualOn }));
    if (labels.resolution) row.child(div().ml(4).flex_none().text_size(11).text_color(t.dim).child(labels.resolution));
    return h_flex().id(`fe-zoom-bar-${d.n}`).h(32).flex_none().min_w(0).overflow_x_scroll().items_center()
      .border_b(1).border_color(t.border).bg(t.surface).text_size(12).text_color(t.muted).child(row);
  }

  panMedia(d, current, x, y) {
    const panX = mediaZoom.clamp(x, -current.maxPanX, current.maxPanX);
    const panY = mediaZoom.clampPanY(current, y);
    if (panX === current.panX && panY === current.panY) return false;
    d.pendingScroll = d.flowY = null;
    d.mediaView = { mode: "custom", scale: current.scale, panX, panY };
    return true;
  }

  mediaFrame(d, frame, shown, current) {
    const point = (e, zoom) => e.local_position && { x: e.local_position.x / zoom, y: e.local_position.y / zoom };
    // Several events can arrive before the next draw. Take the scale and pan at each event.
    const zoomBy = (e, cx, delta, zoom) => {
      const at = mediaLayout(d);
      const next = mediaZoom.zoomAt(at, at.scale * Math.exp(delta), point(e, zoom));
      cx.stop_propagation();
      if (sameMediaView(next, at)) return;
      d.pendingScroll = d.flowY = null;
      d.mediaView = next;
      if (this.mediaDrag?.doc === d) this.mediaDrag = null;
      cx.notify();
    };
    const interactive = frame.relative().overflow_hidden()
      .when(this.mediaDrag?.doc === d, el => el.cursor_grabbing())
      .when(this.mediaDrag?.doc !== d && current.canPan, el => el.cursor_grab())
      .on_pinch((e, cx) => {
        if (e.touch_phase === "ended" || e.touch_phase === "cancelled" || !Number.isFinite(e.delta) || !e.delta) return;
        zoomBy(e, cx, mediaZoom.clamp(e.delta, -0.5, 0.5), settings().zoom || 1);
      })
      .on_scroll_wheel((e, cx) => {
        const zoom = settings().zoom || 1;
        let dx = (e.delta?.x ?? 0) / zoom, dy = (e.delta?.y ?? 0) / zoom;
        if (e.modifiers?.platform || e.modifiers?.control) {
          const delta = e.delta_lines ? mediaZoom.clamp(e.delta_lines.y, -4, 4) * 0.12 : mediaZoom.clamp(dy * 0.004, -0.45, 0.45);
          if (Number.isFinite(delta) && delta !== 0) zoomBy(e, cx, delta, zoom);
          return;
        }
        const at = mediaLayout(d);
        if (d.media.cache && d.media.pages > 1 && dy && !e.modifiers?.shift) {
          cx.stop_propagation();
          if (this.mediaDrag?.doc !== d && d.page === d.media.page) {
            mediaZoom.scrollPages(d, mediaViewport(d), dx, dy);
            cx.notify();
          }
          return;
        }
        if (!at.canPan) return;
        cx.stop_propagation();
        if (this.mediaDrag?.doc === d) return;
        if (e.modifiers?.shift && dx === 0) { dx = dy; dy = 0; }
        if (this.panMedia(d, at, at.panX + dx, at.panY + dy)) cx.notify();
      })
      .on_mouse_down("left", (e, cx) => {
        const changedSide = this.cur !== d.side;
        this.enter(d.side); this.handle.focus();
        const at = mediaLayout(d);
        if (e.click_count === 2) {
          this.mediaDrag = null;
          d.pendingScroll = d.flowY = null;
          d.mediaView = mediaZoom.doubleClick(at, point(e, settings().zoom || 1));
        } else if (e.click_count === 1 && at.canPan) {
          this.mediaDrag = { doc: d, x: e.position.x, y: e.position.y, panX: at.panX, panY: at.panY };
        } else {
          if (changedSide) cx.notify();
          return;
        }
        this.drag = null; this.sizing = false;
        cx.stop_propagation(); cx.notify();
      });
    if (!shown) return interactive;
    return interactive.child(div().absolute().left(current.left).top(current.top).w(current.width).h(current.height).flex_none()
        .child(shown.w(current.width).h(current.height)));
  }

  // Only render the visible strip and its immediate neighbours. Re-evaluate the
  // queue after each render so jumping far ahead never queues the intervening pages.
  requestPages(d, wanted, cx) {
    const m = d.media;
    m.wanted = wanted;
    if (m.loading || !wanted.some(key => !m.cache.has(key))) return;
    m.loading = true;
    cx.spawn(async cx => {
      await step(cx);
      try {
        while (this.docs.includes(d) && d.media === m && this.shown(d)) {
          const key = m.wanted.find(k => !m.cache.has(k));
          if (!key) break;
          try { await previews.pageImage(m, Math.abs(key), key < 0); }
          catch { m.cache.set(key, { failed: true }); }
          // A jump starts a new queue but keeps the revision's in-flight tiles.
          // Wake its view too, without running the old queue's eviction policy.
          const current = d.media;
          if (!this.docs.includes(d) || current?.cache !== m.cache) break;
          if (d.pendingScroll?.page === key && d.page === current.page && this.shown(d)) {
            mediaZoom.scrollPages(d, mediaViewport(d), 0, d.pendingScroll.dy);
          }
          cx.notify();
          if (current !== m) break;
          for (const [k, item] of m.cache) {
            if (k === d.page || m.wanted.includes(k) || (!item.asset && !item.failed)) continue;
            if (Math.abs(Math.abs(k) - m.page) <= (k > 0 ? 2 : 10)) continue;
            m.cache.delete(k);
            if (item.file) previews.removePage(item.file);
          }
        }
      } finally { m.loading = false; }
    });
  }

  pageStrip(t, d, frame, current, cx) {
    const m = d.media, { page, pages } = m;
    const items = mediaZoom.visiblePages(d, mediaViewport(d), current);
    const wanted = items.map(item => item.page);
    const canvas = this.mediaFrame(d, frame, null, current);
    for (const item of items) {
      const tile = m.cache.get(item.page), at = item.at;
      const box = div().absolute().left(at.left).top(item.top).w(at.width).h(at.height).flex_none();
      canvas.child(tile?.asset ? box.child(image(tile.asset).w(at.width).h(at.height))
        : box.bg(t.raised).flex().items_center().justify_center().text_color(tile?.failed ? t.ansi1 : t.muted)
          .child(tile?.failed ? "Page unavailable" : String(item.page)));
    }
    const row = h_flex().flex_1().min_h(0).min_w(0).items_stretch();
    if (!d.hideThumbs) {
      const height = 120, max = Math.max(0, pages * height - current.vh);
      const offset = mediaZoom.clamp(d.thumbY ?? (page - 0.5) * height - current.vh / 2, 0, max);
      const rail = div().id(`fe-rail-${d.n}`).w(94).flex_none().relative().overflow_hidden().bg(t.surface)
        .border_r(1).border_color(t.border)
        .on_scroll_wheel((e, cx) => {
          cx.stop_propagation();
          d.thumbY = mediaZoom.clamp((d.thumbY ?? offset) - e.delta.y / (settings().zoom || 1), 0, max);
          cx.notify();
        });
      const end = Math.min(pages, Math.ceil((offset + current.vh) / height));
      for (let i = Math.floor(offset / height); i < end; i++) {
        const n = i + 1, tile = m.cache.get(-n), active = n === page;
        wanted.push(-n);
        const scale = tile?.asset && Math.min(70 / tile.width, 88 / tile.height);
        rail.child(v_flex().id(`fe-thumb-${d.n}-${n}`).absolute().left(5).top(i * height - offset + 4)
          .w(83).h(height - 8).items_center().justify_center().gap(2).rounded(5).cursor_pointer()
          .border(1).border_color(active ? t.accent : t.surface).bg(active ? t.selected : t.surface)
          .hover(s => s.border_color(t.accent)).text_color(active ? t.accent : t.muted).text_size(11)
          .on_click((_e, cx) => {
            this.enter(d.side);
            this.handle.focus();
            this.previewPage(d, n - d.media.page, cx);
            cx.notify();
          })
          .child(tile?.asset ? image(tile.asset).w(tile.width * scale).h(tile.height * scale)
            : div().w(60).h(80).bg(t.raised))
          .child(String(n)));
      }
      row.child(rail);
    }
    this.requestPages(d, wanted, cx);
    return row.child(canvas);
  }

  previewContent(t, d, empty, cx) {
    if (d.kind === "csv") return this.csvTable(t, d, empty);
    const media = d.media;
    const message = d.mediaError ?? "Loading preview…";
    if (!media || d.mediaError) return v_flex().flex_1().min_h(0)
      .child(empty(message, Boolean(d.mediaError)))
      .when(!d.previewJob && Boolean(d.mediaError), el => el.child(h_flex().justify_center().pb(16)
        .child(this.button(t, `fe-retry-${d.n}`, "Try again", "Try the preview again", cx => { this.refreshPreview(d, cx, true); this.focus(); }))));
    if (media.plain != null) return v_flex().flex_1().min_h(0)
      .child(div().px(12).py(6).text_color(t.muted).bg(t.surface).child("Text-only preview"))
      .child(div().id(`fe-plain-${d.n}`).flex_1().min_h(0).overflow_y_scrollbar().p(18)
        .child(div().w_full().child(media.plain)));
    if (media.sheets) return v_flex().flex_1().min_h(0)
      .child(this.csvTable(t, d, empty))
      .child(h_flex().id(`fe-sheets-${d.n}`).h(32).flex_none().items_center().overflow_x_scroll().px(6).gap(4)
        .children(media.sheets.map((sheet, i) => this.button(t, `fe-sheet-${d.n}-${i}`, sheet.name, sheet.name, () => {
          this.selectSheet(d, i);
        }, { on: i === d.sheet }))));
    const shown = image(media.asset);
    const isHtml = d.kind === "html";
    const side = d.side;
    const frame = div().id(`fe-media-frame-${d.n}`).flex_1().min_h(0).min_w(0)
      .on_size_change((size, cx) => {
        if (d.side !== side || !this.shown(d)) return;
        if (media.pages) side.measuredPdf = d;
        const zoom = settings().zoom || 1, width = size.width / zoom, height = size.height / zoom;
        const old = side.mediaSize;
        const resized = !old || Math.abs(old.width - width) >= 0.5 || Math.abs(old.height - height) >= 0.5;
        if (!resized && !d.mediaView?.alignTop) return;
        if (resized) {
          side.mediaSize = { width, height };
          if (media.cache && d.flowY != null) mediaZoom.scrollPages(d, side.mediaSize, 0, 0);
        }
        if (d.mediaView?.alignTop) constrainMedia(d);
        cx.notify();
      });
    const current = isHtml ? null : mediaLayout(d);
    let body;
    if (isHtml) {
      const width = Math.min(1080, Math.max(20, mediaViewport(d).width - 26));
      const ratio = (media.displayHeight || media.height || 150) / (media.displayWidth || media.width || 300);
      body = frame.overflow_y_scrollbar().px(10).py(10).child(shown.w(width).h(width * ratio));
    } else if (media.cache && media.pages > 1) body = this.pageStrip(t, d, frame, current, cx);
    else body = this.mediaFrame(d, frame, shown, current);
    return v_flex().flex_1().min_h(0)
      .when(!isHtml, el => el.child(this.zoomBar(t, d, current)))
      .when(d.kind === "html", el => el.child(h_flex().h(32).flex_none().min_w(0).px(8).gap(8).items_center()
        .border_b(1).border_color(t.border).bg(t.surface)
        .child(this.button(t, `fe-refresh-${d.n}`, d.previewJob ? "Rendering…" : "Refresh", "Refresh this HTML snapshot",
          cx => this.refreshPreview(d, cx, true), { off: Boolean(d.previewJob) }))
        .when(Boolean(media.cut), bar => bar.child(div().id(`fe-cut-${d.n}`).flex_1().min_w(0).truncate()
          .text_size(11).text_color(t.muted).tooltip("Open in browser shows the whole saved page")
          .child(`Preview stops at ${media.height.toLocaleString()} px. Use Open in browser for the whole page.`)))))
      .when(Boolean(d.sourceLinks?.length), el => el.child(h_flex().id(`fe-source-links-${d.n}`).h(32).flex_none().min_w(0).gap(8).px(8)
        .items_center().overflow_x_scroll().border_b(1).border_color(t.border).text_size(11)
        .child(div().flex_none().text_color(t.muted).child("Source links"))
        .children(d.sourceLinks.map((url, i) => {
          const [act, press] = this.uses(cx => openWeb(d.kind === "html" ? url.replace(/&amp;/gi, "&") : url, cx));
          return C.link(t, `fe-source-link-${d.n}-${i}`, `${url.length > LINK_CHARS ? `${url.slice(0, LINK_CHARS - 1)}…` : url} ↗`, act, { tip: url, name: url, press });
        }))))
      .child(body);
  }

  statusBar(t, d, n = d.n) {
    const info = d.info, media = d.media, stats = d.stats;
    const items = [];
    if (info) items.push([previews.fileSize(info.size), `${info.size.toLocaleString()} bytes on disk`]);
    else if (d.infoError || d.error || d.mediaError || d.notice === "gone") items.push(["Size unavailable"]);
    if (stats) {
      items.push([`${stats.lines.toLocaleString()} ${stats.lines === 1 ? "line" : "lines"}`],
        [`${stats.chars.toLocaleString()} ${stats.chars === 1 ? "char" : "chars"}`]);
      if (stats.eol) items.push([stats.eol, "Line endings"]);
    }
    const dimensions = d.kind === "svg" ? stats?.dimensions : media;
    if (media?.pages) items.push([`${media.pages.toLocaleString()} ${media.pages === 1 ? "page" : "pages"}`]);
    if ((d.kind === "image" || d.kind === "svg") && dimensions?.width && dimensions.height) {
      items.push([`${dimensions.width} × ${dimensions.height}${dimensions.viewBox ? " viewBox" : " px"}`]);
    }
    if (d.kind === "image" && media && mediaZoom.dimensions(d.kind, media).downsampled)
      items.push([`Preview ${media.displayWidth} × ${media.displayHeight} px`, "Downsampled to 2400 px max"]);
    if (media?.pages && media.width && media.height)
      items.push([`Preview ${media.width} × ${media.height} px`, "Rendered PDF page (1800 px on its long edge)"]);
    if ((d.kind === "csv" || d.kind === "sheet") && d.csv) items.push([`${d.csv.rowCount.toLocaleString()} rows × ${d.csv.columns.toLocaleString()} cols`]);
    if (d.dirty || d.csvEdit?.changed) items.push(["Unsaved"]);
    else if (d.readonly || ["pdf", "document", "sheet"].includes(d.kind)) items.push(["Read-only"]);
    if (media?.clipped) items.push(["Partial preview", "Some content exceeded the preview limits"]);
    if (d.on) items.push(["SSH", "Remote file"]);
    return h_flex().id(`fe-status-${n}`).h(24).flex_none().min_w(0).px(10).gap(12).items_center().overflow_x_scroll()
      .border_t(1).border_color(t.border).bg(t.surface).text_color(t.muted).text_size(11)
      .children(items.map(([label, description], i) => div().id(`fe-stat-${n}-${i}`).flex_none().whitespace_nowrap()
        .when(Boolean(description), el => el.tooltip(description)).child(label)));
  }

  // A line that asks about a disk change or a pending close.
  notice(t, d, closing = false) {
    // Each action ends with focus(), here or in what it calls: its button goes with the question.
    const act = (id, label, action, primary) => {
      const [use, press] = this.uses(action);
      return C.button(t, id, label, use, { kind: primary ? "primary" : null, place: "panel", press });
    };
    const row = (text, ...actions) => h_flex().id(closing ? `fe-close-notice-${d.n}` : `fe-notice-${d.n}`).flex_none().min_h(32).px(12).py(3).gap(8).items_center().border_b(1).border_color(t.border).bg(t.surface)
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(text)).children(actions);
    if (closing) {
      const cancel = act(`fe-n-cancel-${d.n}`, "Cancel", () => this.cancelClose());
      if (d.saving) return row(`Saving “${d.name}”…`, cancel);
      if (!d.dirty) return row(`Close “${d.name}”?`, cancel, act(`fe-n-close-${d.n}`, "Close", () => this.advanceClose(), true));
      const discard = act(`fe-n-discard-${d.n}`, "Discard", () => this.advanceClose(d));
      if (!d.state || d.readonly || d.notice === "changed") return row(`“${d.name}” has unsaved changes.`, cancel, discard);
      return row(`“${d.name}” has unsaved changes.`, cancel, discard, act(`fe-n-save-${d.n}`, "Save", cx => { this.save(d, cx); this.focus(); }, true));
    }
    if (d.notice === "changed") return row("This file changed on disk while it was being edited here.",
      act(`fe-n-theirs-${d.n}`, "Load the file", cx => {
        this.take(d, d.disk, cx);
        if (!d.dirty && this.closing?.files.includes(d)) this.advanceClose();
        this.focus();
      }),
      // What is on disk now is what a save may replace.
      act(`fe-n-mine-${d.n}`, "Keep my text", () => { d.base = d.disk; d.disk = null; d.notice = null; d.dirty = d.text !== d.base; this.store(); this.focus(); }, true));
    if (d.notice === "gone") return row("This file is no longer on disk: it was moved or deleted. Saving writes it again.",
      act(`fe-n-ok-${d.n}`, "OK", () => { d.notice = null; this.focus(); }));
    return null;
  }

  // The pane became the focused one (its header was clicked, `pane.focus`): Herdr gives a mod
  // pane no keyboard by that, so it is taken here. A moment later, and not from a find field,
  // which a click may just have given it.
  arrived(cx) {
    const me = panes().find(p => p.mod === MOD && p.tab === this.tab);
    const focused = Boolean(me?.focused);
    // Not just after a file asked for with `keep` (load()): Files keeps the keyboard then.
    const kept = () => Date.now() - (this.keptAt ?? 0) < KEEP_FOR;
    if (focused && !this.wasFocused && !kept()) cx.timer.after(REFOCUS_SOON, () => { if (!this.cur.find.focused && !kept()) this.focus(); });
    this.wasFocused = focused;
  }

  // A key went down in the text of `d` and no binding took it: it is about to be typed. Over a
  // selection, a character that opens a pair wraps the selection instead (edit.js).
  typed(d, e, cx) {
    const m = e.modifiers ?? {}, ch = e.key_char;
    if (!ch || ch.length !== 1 || m.control || m.alt || m.platform || m.function) return;
    if (!d.state || d.readonly || d.preview || d.side.find.focused) return;
    if (!this.apply(d, edit.surround(d.text, d.state.selected_range(), ch, d.markdown))) return;
    cx.stop_propagation();
    cx.notify();
  }

  // Herdr does the native hit test and places the caret, including on wrapped
  // lines. Read it after the mouse dispatch instead of guessing from pixels.
  sourceLink(d, e, cx) {
    const press = this.linkPress;
    this.linkPress = null;
    if (press?.doc !== d || !linkModifier(e) || Math.hypot(e.position.x - press.x, e.position.y - press.y) > 5) return;
    cx.spawn(async cx => {
      await step(cx);
      if (!this.docs.includes(d) || !this.shown(d) || d.preview || !d.state) return;
      const selection = d.state.selected_range();
      if (selection.start !== selection.end) return; // a drag is not a link click
      const url = edit.urlAt(d.text, selection);
      if (url) openWeb(url, cx);
    });
  }

  // The pointer moved, anywhere in the window: the line between the sides follows it while it
  // is dragged, and so does a tab that was pressed. `e`'s positions are against the pane's box.
  // A drag whose release was not seen (outside the window) ends at the first move with no
  // button down.
  pointer(e, cx) {
    const held = e.pressed_button === "left", p = e.local_position, box = e.bounds;
    const drag = this.mediaDrag;
    if (drag) {
      if (!held || this.doc() !== drag.doc || !zoomable(drag.doc)) {
        this.mediaDrag = null; cx.notify(); return;
      }
      const zoom = settings().zoom || 1;
      if (this.panMedia(drag.doc, mediaLayout(drag.doc), drag.panX + (e.position.x - drag.x) / zoom,
        drag.panY + (e.position.y - drag.y) / zoom)) cx.notify();
      return;
    }
    if (this.sizing) {
      if (!held || !this.split) { this.sizing = false; this.store(); cx.notify(); return; }
      if (!p || !box?.width || !box.height) return;
      const ratio = share(this.split.dir === "down" ? p.y / box.height : p.x / box.width);
      if (Math.abs(ratio - this.split.ratio) < 0.002) return;
      this.split.ratio = ratio;
      cx.notify();
      return;
    }
    const g = this.drag;
    if (!g) return;
    if (!held || !this.docs.includes(g.doc)) { this.drag = null; if (g.moving) cx.notify(); return; }
    if (!g.moving && Math.hypot(e.position.x - g.x, e.position.y - g.y) < DRAG_FROM) return;
    if (!p || !box) return;
    const zoom = settings().zoom || 1, zone = this.zone(g.doc, p, box);
    const at = { x: p.x / zoom, y: p.y / zoom };
    // Drawn again when the tab would land somewhere else, or its name has some way to go.
    if (g.moving && zone?.key === g.zone?.key && g.at && Math.hypot(at.x - g.at.x, at.y - g.at.y) < 3) return;
    g.moving = true; g.zone = zone; g.at = at;
    cx.notify();
  }

  // Where the dragged tab `d` would land, with the pointer at `p` in the pane's box. Over a
  // strip, between two of its tabs (`at`, `gap`: edit.tabSlot(); `mark`: where the line that
  // shows it goes, in the pane's px at zoom 1): its own side's or the other's, where a page
  // beside never goes. Elsewhere, with two sides, on the other one; with one, on a new side at
  // the edge the pointer is near (not the only tab: send()). null: nowhere. The rest of its own
  // side, its own place in its strip and outside the pane take none.
  zone(d, p, box) {
    if (p.x < 0 || p.y < 0 || p.x > box.width || p.y > box.height) return null;
    const x = p.x / box.width, y = p.y / box.height;
    const over = this.overStrip(p, box);
    if (over !== undefined) {
      if (!over || (d.of && over.side !== d.side)) return null;
      const slot = edit.tabSlot(this.of(over.side), d, over.gap);
      if (!slot) return null;
      const edge = over.left + edit.tabEdge(slot.gap, over.widths, TAB_SPACE) - over.scrolled - TAB_SPACE;
      const mark = { x: Math.max(over.left - TAB_SPACE, Math.min(over.right, edge)), y: over.top };
      return { key: `tab-${over.side.k}-${slot.at}`, side: over.side, gap: over.gap, at: slot.at, mark };
    }
    if (d.of) return null;
    if (this.split) {
      const side = this.sides[(this.split.dir === "down" ? y : x) < this.split.ratio ? 0 : 1];
      return side === d.side ? null : { key: "across", side };
    }
    if (this.of(d.side).length < 2 || p.y < STRIP * (settings().zoom || 1)) return null;
    const [edge, far] = [["left", x], ["right", 1 - x], ["up", y], ["down", 1 - y]].sort((a, b) => a[1] - b[1])[0];
    return far < EDGE ? { key: edge, edge } : null;
  }

  // The strip the pointer is over, at `p` in the pane's box (`box`): its side, and the gap of its
  // tabs the pointer is at (edit.tabGap()), with what draws the line there: where its row of
  // tabs starts and ends (`left`, `right`) and its top (`top`), in the pane's px at zoom 1, how
  // far the row is scrolled and its tabs' widths. undefined: over no strip. null: over one whose
  // tabs are not all measured yet. A side's place in the pane is worked out as draw() lays the
  // sides out, its strip is its first row, and its tabs start STRIP_PAD in. Widths come from each
  // tab's on_size_change, the scroll from the row's handle (side.scroll).
  overStrip(p, box) {
    const zoom = settings().zoom || 1, down = this.split?.dir === "down", r = this.split?.ratio ?? 1;
    for (const [i, side] of this.sides.entries()) {
      const sx = i && !down ? r * box.width : 0, sy = i && down ? r * box.height : 0;
      const width = !this.split || down ? box.width : i ? box.width - sx : r * box.width;
      if (p.x < sx || p.x >= sx + width || p.y < sy || p.y >= sy + STRIP * zoom) continue;
      const widths = this.of(side).map(o => o.tabWidth);
      if (widths.some(w => !(w > 0))) return null;
      const scrolled = side.scroll?.offset?.().x || 0, view = side.scroll?.viewport_size?.().width || Infinity;
      const left = sx / zoom + STRIP_PAD, right = Math.min(left + view, (sx + width) / zoom);
      const x = Math.max(scrolled, Math.min(scrolled + view, p.x / zoom - left + scrolled));
      return { side, gap: edit.tabGap(x, widths, TAB_SPACE), widths, scrolled, left, right, top: sy / zoom };
    }
    return undefined;
  }

  // The tab `d` goes to the gap `gap` of `side`'s strip (edit.tabSlot()): another place in its
  // own, or the other side's, where send() takes it. Which tab its side shows stays the same.
  moveTab(d, side, gap, cx) {
    if (!this.docs.includes(d) || !this.sides.includes(side)) return;
    if (side !== d.side) return this.send(d, null, cx, false, gap);
    const strip = this.of(side), slot = edit.tabSlot(strip, d, gap);
    if (!slot) return;
    this.docs = edit.moveTab(this.docs, d, strip.filter(o => o !== d), slot.at);
    this.labels = null;
    this.store();
  }

  // The button went up, anywhere in the window: a dragged tab lands where it was aimed.
  released(cx) {
    if (this.mediaDrag) { this.mediaDrag = null; cx.notify(); return; }
    if (this.sizing) { this.sizing = false; this.store(); cx.notify(); return; }
    const g = this.drag;
    this.drag = null;
    if (!g?.moving) return;
    const z = g.zone;
    if (z?.mark) this.moveTab(g.doc, z.side, z.gap, cx);
    else if (z && this.docs.includes(g.doc)) {
      this.send(g.doc, z.edge === "up" || z.edge === "down" ? "down" : "right", cx, z.edge === "left" || z.edge === "up");
    }
    cx.notify();
  }

  // What shows a drag is under way, over the pane: the tab's name beside the pointer from its
  // first move on, and where it would land, lit, with what the drop does.
  dragged(t) {
    const g = this.drag;
    if (!g?.moving || !g.at) return [];
    const out = [], z = g.zone, r = this.split?.ratio ?? 0.5, pct = n => `${n * 100}%`;
    // Between two tabs of a strip: a line in the gap, as tall as a tab.
    if (z?.mark) out.push(div().absolute().left(z.mark.x).top(z.mark.y + (STRIP - 1 - TAB_HEIGHT) / 2).w(TAB_SPACE).h(TAB_HEIGHT).rounded(1).bg(t.accent));
    else if (z) {
      const first = z.side === this.sides[0], down = this.split?.dir === "down";
      // left, top, width, height: shares of the pane.
      const box = z.side ? (down ? [0, first ? 0 : r, 1, first ? r : 1 - r] : [first ? 0 : r, 0, first ? r : 1 - r, 1])
        : { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], up: [0, 0, 1, 0.5], down: [0, 0.5, 1, 0.5] }[z.edge];
      out.push(div().absolute().left(pct(box[0])).top(pct(box[1])).w(pct(box[2])).h(pct(box[3])).p(4)
        .child(h_flex().size_full().items_center().justify_center().rounded(8).border(2).border_color(t.accent).bg(tint(t.accent, "26"))
          .child(div().px(10).py(5).rounded(6).bg(t.popover).border(1).border_color(t.border).text_size(12).text_color(t.foreground)
            .child(z.side ? "Move here" : SPLIT_SAYS[z.edge]))));
    }
    out.push(h_flex().absolute().left(g.at.x + 12).top(g.at.y + 14).h(24).px(8).gap(6).items_center().rounded(6)
      .bg(t.popover).border(1).border_color(z ? t.accent : t.border).text_size(12).text_color(t.foreground)
      .when(Boolean(g.doc.of), el => el.child(div().text_color(t.dim).child("Preview")))
      .child(g.doc.name));
    return out;
  }

  // One side: its tabs, the rows over the file it shows, the file, and the status bar.
  // `narrow`: its buttons go under its tabs. `veil`: how much it fades while the keyboard is
  // on the other side, as the panes around do.
  sideView(t, side, narrow, veil, cx) {
    const d = this.doc(side), k = side.k;
    this.drawing = side; // whose controls are made from here on (uses())
    // Keep the last size for drawing, but a returning PDF must measure its frame again.
    if (side.measuredPdf !== d || d?.mediaError) side.measuredPdf = null;
    if (d?.needsLook) {
      d.needsLook = false;
      cx.spawn(async cx => { await step(cx); if (this.docs.includes(d)) { this.look(d, cx); this.head(d, cx); } });
    }
    const empty = (text, error) => v_flex().id(`fe-empty-${k}`).flex_1().min_h(0).items_center().justify_center()
      .on_mouse_down("left", () => this.handle.focus()).child(C.message(t, text, error));
    // Made in the order they are drawn in, which is the order Tab takes.
    const strip = this.strip(t, side), acts = this.acts(t, side, d);
    return v_flex().id(`fe-side-${k}`).relative().min_w(0).min_h(0)
      // A press anywhere on a side brings the keyboard's commands to it.
      .on_mouse_down("left", (_e, cx) => { if (this.cur !== side) { this.enter(side); cx.notify(); } })
      // A mouse's side buttons go through the strip's tabs.
      .on_mouse_down("back", (_e, cx) => { this.cycle(-1, cx, side); cx.notify(); })
      .on_mouse_down("forward", (_e, cx) => { this.cycle(1, cx, side); cx.notify(); })
      .child(narrow ? strip : strip.children(acts))
      .when(narrow && acts.length > 0, el => el.child(h_flex().id(`fe-acts-${k}`).h(32).flex_none().px(6).gap(2).items_center().justify_end()
        .border_b(1).border_color(t.border).overflow_hidden().children(acts)))
      .when(Boolean(d?.state && d.markdown && !d.preview && !d.readonly), el => el.child(this.tools(t, side)))
      .when(Boolean(d?.state && side.find.open), el => el.child(this.finder(t, side, d)))
      .when(Boolean(d?.state && d.notice), el => el.child(this.notice(t, d)))
      .when(Boolean(d && this.closing?.files[0] === d), el => el.child(this.notice(t, d, true)))
      .when(Boolean(d?.state && d.readonly), el => el.child(div().flex_none().px(12).py(5).border_b(1).border_color(t.border).text_size(11.5).text_color(t.dim).child(d.readonly)))
      .child(!d ? empty("Click a file in the Files panel to open it here")
        : d.of ? div().id(`fe-view-${d.n}`).flex_1().min_h(0).overflow_y_scrollbar().px(28).py(20)
            .on_mouse_down("left", () => this.handle.focus())
            .child(div().w_full().max_w(820).child(this.page(t, d.of, d)))
        : previews.binary(d.kind) || (d.preview && d.state && d.kind !== "markdown") ? this.previewContent(t, d, empty, cx)
        : !d.state ? empty(d.error ?? "Loading…", Boolean(d.error))
        : d.preview ? div().id(`fe-view-${d.n}`).flex_1().min_h(0).overflow_y_scrollbar().px(28).py(20)
            .on_mouse_down("left", () => this.handle.focus())
            .child(div().w_full().max_w(820).child(this.page(t, d)))
        : h_flex().flex_1().min_h(0).items_stretch()
            .child(v_flex().id(`fe-text-${d.n}`).relative().flex_1().min_w(0).min_h(0).on_key_down((e, cx) => this.typed(d, e, cx))
              .on_mouse_down("left", e => {
                this.linkPress = linkModifier(e) && e.click_count === 1 ? { doc: d, x: e.position.x, y: e.position.y } : null;
              })
              .on_mouse_up("left", (e, cx) => this.sourceLink(d, e, cx))
              .child(Editor.new(d.state).font_family(settings().font_family).text_size(textSize()).flex_1().min_h(0))
              .when(Boolean(side.find.source?.click && side.find.source.doc === d.n && !side.find.focused),
                el => el.child(this.findClick(d)))
              .when(Boolean(side.find.open && side.find.focused && side.find.source?.text === d.text && side.find.matches[side.find.at]),
                el => el.child(this.findSource(t, d, cx))))
            .when(d.head !== null, el => el.child(this.ruler(t, d))))
      .when(Boolean(d), el => el.child(this.statusBar(t, d.of ?? d, d.n)))
      // No id: presses go through it to the side.
      .when(veil > 0, el => el.child(div().absolute().inset_0().bg(tint(t.background, Math.round(veil * 255).toString(16).padStart(2, "0")))));
  }

  // Tab goes around through the controls of the side in use (controls.js), and after the last one
  // to where focus() puts the keyboard: the text, which has Tab for itself, or the pane.
  render(cx) {
    const home = { focus: () => this.focus(), is_focused: () => this.handle.is_focused() };
    return C.tabbed(this, cx, home, () => this.draw(cx));
  }

  draw(cx) {
    if (this.menu) return this.renderTabMenu();
    fieldKeys.watch(MOD, cx);
    this.requests(cx);
    this.arrived(cx);
    this.tell(cx);
    const t = theme(), g = this.csvDrag?.doc;
    if (g && !(this.docs.includes(g) && this.shown(g) && (g.kind === "sheet" || (g.kind === "csv" && g.preview)))) this.csvDrag = null;
    const panning = this.mediaDrag?.doc;
    if (panning && (this.doc() !== panning || !zoomable(panning) || !mediaLayout(panning).canPan)) this.mediaDrag = null;
    const two = this.sides.length > 1, down = this.split?.dir === "down", ratio = this.split?.ratio ?? 1;
    // A side fades like a pane that is not in use, while the keyboard is in this pane: Herdr
    // fades the whole pane when it is not.
    const veil = two && this.wasFocused ? Math.min(1, veilOf(layout())) : 0;
    const wide = i => (this.size?.width ?? Infinity) * (down || !two ? 1 : i ? 1 - ratio : ratio);
    const part = (side, i) => {
      const view = () => this.sideView(t, side, two && wide(i) < NARROW, side === this.cur ? 0 : veil, cx);
      const el = side === this.cur ? view() : C.untabbed(view);
      if (!two || i) return el.flex_1();
      const first = down ? el.h(`${ratio * 100}%`).border_b(1) : el.w(`${ratio * 100}%`).border_r(1);
      return first.flex_none().border_color(t.border);
    };
    return div().id("file-editor").relative().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.previewKey(e, cx))
      .on_size_change((size, cx) => {
        const zoom = settings().zoom || 1;
        this.size = { width: size.width / zoom, height: size.height / zoom };
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => this.pointer(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.released(cx))
      .child((down ? v_flex() : h_flex()).size_full().min_h(0).items_stretch().children(this.sides.map(part)))
      // The line between the sides, to drag: over them, a few px into the second. Twice
      // pressed, they share the pane evenly.
      .when(two, el => {
        const grip = div().id("fe-split-grip").absolute().hover(s => s.bg(tint(t.accent, "80")))
          .when(this.sizing, grip => grip.bg(tint(t.accent, "80")))
          .tooltip("Drag to resize · double-click to share evenly")
          .on_mouse_down("left", (e, cx) => {
            cx.stop_propagation();
            this.mediaDrag = null;
            if (e.click_count === 2) { this.sizing = false; this.split.ratio = 0.5; this.store(); } else this.sizing = true;
            cx.notify();
          });
        return el.child(down ? grip.left(0).right(0).top(`${ratio * 100}%`).h(5).cursor_row_resize()
          : grip.top(0).bottom(0).left(`${ratio * 100}%`).w(5).cursor_col_resize());
      })
      .children(this.dragged(t));
  }
}
