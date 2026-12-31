// Quick Actions: named scripts that run in the terminal of the active space, with 1 click or 1 key.
//
// Roles (props.part):
//   "status"  the status bar item. It is also the runner: a key or a bar button sends
//             `quick-actions.run-<id>`, and only a shown copy of the mod gets it. It keeps the last
//             terminal that had the focus in shared("quick-actions.target").
//   (none)    the dialog (mod.open:quick-actions, a click on the status item): the list and the form.
//             With props { confirm: <id>, target }: the question before a run (opened by the runner).
//             With props { ask }: the question before a delete, or before a changed draft is dropped (ask.js).
//
// See docs/quick-actions-plan.md in the herdr-mods repository.

import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, TextareaState, ScrollHandle } from "gpui-base";
import { theme, keys, props, shared, setShared, closeOverlay, openOverlay, nextCommand, run, notify, focused, checking, window, knownAgents, pickFiles, appHome, readTextFile } from "herdr";
import { startWriter, startWriterBackground, headlessOf, writerPath, shortPath } from "./writer.js";
import * as S from "./store.js";
import { currentTarget, context, asksOf } from "./vars.js";
import { runAction, prepare, fail, scriptText } from "./run.js";
import { listView, visible, allowed } from "./list.js";
import { editView, confirmView, errors, draftText } from "./form.js";
import { ask, tell, waiting, askView, deleteQuestion, discardQuestion } from "./ask.js";
import { DEMO, DEMO_CTX } from "./demo.js";
import { jobs as allJobs, jobKey, isRunning, anyRunning, holdLease, checkJobs, stopJob, jobOutput, pruneJobs } from "./jobs.js";
import { outputView } from "./output.js";
import * as C from "./controls.js";
import * as U from "./ui.js";
import { formatShortcut } from "./shortcut.js";

const { KEY, MOD } = S;

// Herdr 0.1.18 text fields consume the arrow keys. A context on the search field's
// wrapper scopes these deeper bindings to that field, away from the editing form.
// Tab stays in the form, in the output and in a question, except the runner's (QuickActionsTab, tabs()).
let boundKeys = null;
function bindSearchKeys(cx) {
  const version = JSON.stringify(keys());
  if (version === boundKeys) return;
  cx.bind_keys(["up", "down"].map((keystroke) => ({
    keystroke, action: "quick-actions." + keystroke, context: "QuickActionsSearch > Input",
  })).concat(["tab", "shift-tab"].map((keystroke) => ({
    keystroke, action: "quick-actions." + keystroke, context: "QuickActionsTab",
  }))));
  boundKeys = version;
}

const DIALOG_H = 640; // the dialog's height at the most (the form's and the output's)
const BEAT_MS = 500; // the runner looks at the focus this often
const ALIVE_MS = 20000; // the runner says that it is on the screen this often
const STALE_MS = 60000; // after this time without a sign, there is no runner

// The mods-hub can turn this mod off (shared "herdr-mods.disabled", a list of mod names). Then the mod draws
// nothing, closes its dialog and skips its timed work. The bars hide its blocks and buttons.
const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes(MOD); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };

const runnerAlive = () => Date.now() - (shared(KEY.runner)?.at ?? 0) < STALE_MS;
const isWin = () => window()?.platform === "windows";

/**
 * Runs the async work of a handler. The cx of a click, a key or a timer is not valid after an await: the
 * work gets the cx of cx.spawn. An error shows in a toast.
 */
const spawn = (cx, fn) => cx.spawn(async (cx) => {
  try { await fn(cx); } catch (e) { notify({ title: "Quick Actions", body: String(e?.message ?? e), level: "error", timeout: 8000 }); }
});

export default class QuickActions extends View {
  init(given, cx) {
    // Read props once: props() in a later callback can answer for another copy.
    this.props = (given && Object.keys(given).length ? given : props()) || {};
    this.part = this.props.part === "status" ? "status" : "dialog";
    this.handle = cx.focus_handle();
    this.ends = [cx.focus_handle(), cx.focus_handle()]; // tabs()
    this.marks = []; // tab()
    if (this.part === "status") return this.initStatus(cx);
    if (this.props.ask) {
      this.handle.focus();
      // After a reload of the mod nobody waits for the answer: the person can ask again.
      if (!waiting()) closeOverlay(this.props.overlay);
      return;
    }
    this.initDialog(cx);
  }

  /** The last call of a copy: a question tells its answer, a dialog takes its open question with it. */
  close() {
    if (this.props.ask) { tell(Boolean(this.yes)); return; }
    const question = this.asking;
    this.asking = null;
    if (question) closeOverlay(question);
  }

  // ---- the runner (status copy) -------------------------------------------------------------

  initStatus(cx) {
    this.busy = false;
    this.aliveAt = 0;
    this.list = []; // the actions, for the filter of the bar buttons
    this.listRev = undefined;
    this.runnerId = Math.random().toString(36).slice(2); // for the lease of the background jobs
    this.tracking = false;
    if (checking()) return;
    cx.timer.every(BEAT_MS, () => { if (!kitOff()) this.beat(); });
    cx.timer.every(1000, (cx) => { if (!kitOff()) this.track(cx); });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (kitOff()) continue;
        if (c === "open") run("mod.open", { name: MOD });
        else if (c.startsWith("run-")) this.runById(cx, c.slice(4));
      }
    });
  }

  /**
   * Checks the background jobs (jobs.js): only while one runs, and only in the copy that holds the lease
   * (a hidden layout can keep a second runner copy).
   */
  track(cx) {
    // Renew the lease even when the previous check is still waiting for a reply.
    if (!anyRunning() || !holdLease(this.runnerId) || this.tracking) return;
    this.tracking = true;
    try {
      cx.spawn(async (cx) => {
        try {
          await checkJobs();
        } catch (e) {
          console.log(`quick-actions: ${e?.message ?? e}`);
        } finally {
          this.tracking = false;
          cx.notify();
        }
      });
    } catch (e) {
      this.tracking = false;
      console.log(`quick-actions: ${e?.message ?? e}`);
    }
  }

  /** Keeps the last terminal that had the focus, and says that the runner is on the screen. */
  beat() {
    const f = focused();
    if (f?.terminal) {
      const k = shared(KEY.target);
      if (!k || k.terminal !== f.terminal || k.space !== f.space || k.tab !== f.tab) setShared(KEY.target, { terminal: f.terminal, space: f.space, tab: f.tab });
    }
    const now = Date.now();
    if (now - this.aliveAt >= ALIVE_MS) { this.aliveAt = now; setShared(KEY.runner, { at: now }); }
    const rev = shared(KEY.rev) ?? null;
    if (rev !== this.listRev) {
      this.listRev = rev;
      S.loadList().then((d) => { if (d.list) { this.list = d.list; pruneJobs(d.list.map((a) => a.id)).catch(() => {}); } });
    }
  }

  async runById(cx, id) {
    if (this.busy) {
      notify({ title: "Quick Actions", body: "An action is still starting. Try again in a moment.", level: "info", timeout: 3000 });
      return;
    }
    this.busy = true;
    cx.notify();
    // A fault here must show: the key or the bar button that sent the command shows nothing.
    try {
      const target = currentTarget();
      const { list, error } = await S.loadList();
      const a = (list ?? []).find((x) => x.id === id);
      if (!a) { fail(id, error ?? `No action has the id ${id}.`); return; }
      // The question shows the script, and a field for each {ask:…}.
      const src = await scriptText(a);
      const asks = src.text ? asksOf(src.text) : [];
      if (a.confirm || asks.length) {
        openOverlay({ mod: MOD, kind: "dialog", width: 640, height: 346 + asks.length * 72, props: { confirm: a.id, target } });
        return;
      }
      await runAction(cx, a, target);
    } catch (e) {
      fail(id, String(e?.message ?? e));
    } finally {
      this.busy = false;
      cx.notify();
    }
  }

  statusView(t) {
    const name = "Quick Actions: click to open the list…";
    const bound = keys().find((k) => k.section === "global" && k.action === `mod.open:${MOD}`)?.keys;
    const tip = bound ? `${name} (${formatShortcut(bound, window()?.platform === "macos")})` : name;
    return h_flex().id("qa-status").size_full().items_center().justify_center()
      .bg(t.chrome)
      .child(C.icon(t, "qa-open", U.icon("actions"), tip, () => run("mod.open", { name: MOD }), { place: "status", name })
        .text_color(this.busy || anyRunning() ? t.working : t.muted));
  }

  // ---- the dialog: data -------------------------------------------------------------------

  initDialog(cx) {
    this.list = [];
    this.listError = null;
    this.loadedRev = undefined;
    this.demo = false;
    this.selected = 0;
    this.listScroll = ScrollHandle.new();
    this.formScroll = ScrollHandle.new();
    this.marks = Array.from({ length: 12 }, () => cx.focus_handle()); // one before each row of the form, one after them
    this.running = null; // the id of the action that runs from this dialog
    this.asking = null; // the overlay of the open question (ask.js)
    this.agreed = null; // what the last yes does (answered())
    this.draft = null;
    this.preview = null; // the result of prepare() for the form or the question
    this.previewKey = null;
    // The target terminal now: this dialog runs the actions there.
    this.target = this.props.confirm ? this.props.target : currentTarget();
    this.targetError = "";
    this.ctx = null;
    this.demoCtx = DEMO_CTX;
    this.loaded = false;
    this.runnerId = Math.random().toString(36).slice(2); // for the lease of the background jobs
    this.tracking = false;
    this.outputKey = null; // the job of the output view
    this.outputText = null;
    this.goes = { output: cx.focus_handle(), stop: cx.focus_handle(), change: cx.focus_handle() }; // keep()
    this.agentList = []; // knownAgents(), for "with an agent" in the form
    this.hasKeybinds = false;
    this.search = InputState.new({ placeholder: "Search the actions" });
    this.search.on("change", (_e, cx) => { this.selected = 0; this.listScroll.scroll_to_item(0); cx.notify(); });
    this.search.on("submit", (_e, cx) => { if (this.view === "list") this.runSelected(cx); });
    this.view = this.props.confirm ? "confirm" : "list";
    // Background work: not in a check, which would leave the host calls, timers and loop stranded.
    if (checking()) return;
    bindSearchKeys(cx);
    // The cx of a callback (init, a click, a key, a timer) is not valid after an await: async work goes
    // through cx.spawn, whose cx stays valid.
    cx.spawn(async (cx) => { try { this.agentList = (await knownAgents()) ?? []; cx.notify(); } catch { /* no agents */ } });
    this.refresh(cx);
    if (this.target) {
      const target = this.target;
      cx.spawn(async (cx) => {
        try { this.ctx = await context(target, new Set(["repo_name"])); }
        catch (e) { this.targetError = String(e?.message || e); }
        cx.notify();
      });
    }
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${appHome().replace(/\\/g, "/").replace(/\/+$/, "")}/mods/keybinds/mod.json`).catch(() => null);
      this.hasKeybinds = text != null;
      this.hasSettings = await readTextFile(`${appHome()}/mods/powertools-settings/mod.json`).then(text => text != null, () => false);
      cx.notify();
    });
    cx.timer.every(1000, (cx) => {
      if (kitOff()) return;
      this.track(cx); // the background jobs, when no runner copy checks them
      if (window()?.visible === false) { this.resumeDue = true; return; }
      bindSearchKeys(cx);
      this.refresh(cx);
      if (this.view === "output") this.updateOutput(cx);
      else if (anyRunning()) cx.notify(); // the time of a running job in the list
    });
    cx.timer.every(400, (cx) => {
      if (kitOff()) return;
      if (window()?.visible === false) { this.previewDue = true; return; }
      this.updatePreview(cx);
    });
    // `herdr-app do quick-actions.<command>` drives an open dialog (tests): new, edit, edit-<id>, list, save, demo, pin-<id>, up, down, enter.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const a = (id) => this.shownList().find((x) => x.id === id);
        if (c === "answered") this.answered(cx);
        else if (c === "new" || c === "edit") this.fromList(cx, c);
        else if (c.startsWith("edit-") && a(c.slice(5))) this.edit(cx, a(c.slice(5)));
        else if (c === "list") this.back(cx);
        else if (c === "save" && this.view === "edit") this.save(cx);
        else if (c === "demo") { this.demo = !this.demo; this.selected = 0; this.listScroll.scroll_to_item(0); cx.notify(); }
        else if (c.startsWith("pin-") && a(c.slice(4))) this.pin(cx, a(c.slice(4)));
        else if (this.view === "list" && (c === "down" || c === "up")) this.move(cx, c === "down" ? 1 : -1);
        else if (c === "enter") { if (this.view === "list") this.runSelected(cx); else if (this.view === "confirm") this.confirmRun(cx); }
      }
    });
    cx.timer.after(40, () => (this.view === "confirm" ? this.handle.focus() : this.keepKeys()));
  }

  shownList() { return this.demo ? DEMO : this.list; }

  refresh(cx) {
    const rev = shared(KEY.rev) ?? null;
    if (rev === this.loadedRev) return;
    this.loadedRev = rev;
    cx.spawn(async (cx) => {
      const d = await S.loadList();
      this.listError = d.list == null ? d.error : null;
      if (d.list) this.list = d.list;
      this.loaded = true;
      // The dialog has the keyboard while the list is empty: with the first action the search field comes and takes it.
      if (this.view === "list" && this.handle.is_focused()) this.keepKeys();
      if (this.view === "confirm" && !this.confirmAction) this.confirmAction = this.list.find((x) => x.id === this.props.confirm) ?? null;
      cx.notify();
    });
  }

  /** Saves a change of the list: true when it is saved. Call it only with the cx of cx.spawn: it awaits. */
  async change(cx, fn) {
    if (this.demo) return;
    try {
      this.list = await S.updateList(fn);
      this.loadedRev = shared(KEY.rev);
    } catch (e) {
      notify({ title: "Quick Actions", body: `Cannot save: ${e?.message ?? e}`, level: "error", timeout: 8000 });
      cx.notify();
      return;
    }
    cx.notify();
    return true;
  }

  /** Keeps a favorite at the top of the action list. The selected action stays selected in its new place. */
  pin(cx, a) {
    const list = this.list;
    spawn(cx, async (cx) => {
      await this.change(cx, (l) => l.map((x) => (x.id === a.id ? { ...x, pinned: !x.pinned, updatedAt: Date.now() } : x)));
      // `selected` is a place in the list as it was shown until now, also when it moved meanwhile.
      const id = visible(Object.assign(Object.create(this), { list }))[this.selected]?.id;
      this.selected = Math.max(0, visible(this).findIndex((x) => x.id === id));
      if (id === a.id) this.listScroll.scroll_to_item(this.selected);
      cx.notify();
    });
  }

  /** Asks in a dialog over this one. `yes(cx)` runs after a yes. Anything else leaves this dialog as it was. */
  question(q, yes) {
    if (this.asking) return;
    this.asking = ask(q, (said) => {
      if (!this.asking) return; // this dialog closed first
      this.asking = null;
      if (said) this.agreed = yes;
      // At once: with the keyboard on Herdr's frame, the next Escape would close this dialog.
      this.handle.focus();
      // This runs as the question's copy, and a task started here ends with that copy. The command
      // wakes the task of this dialog (initDialog), which goes on in answered().
      run(`${MOD}.answered`);
    });
  }

  /** The question closed: what a yes does, and the keyboard to the search field of the list. */
  answered(cx) {
    const yes = this.agreed;
    this.agreed = null;
    yes?.(cx);
    if (this.view === "list") this.keepKeys();
    cx.notify();
  }

  askDelete(a) { this.question(deleteQuestion(a), (cx) => this.remove(cx, a)); }

  /** Deletes an action. The last one takes the search field with it. */
  remove(cx, a) {
    spawn(cx, async (cx) => {
      await this.change(cx, (l) => l.filter((x) => x.id !== a.id));
      if (this.view === "list" && !this.shownList().length) this.keepKeys();
    });
  }

  /** The preview of the form or of the question: prepare() again when the draft changes. */
  updatePreview(cx) {
    const a = this.view === "edit" && this.draft ? this.collect() : this.view === "confirm" ? this.confirmAction : null;
    if (!a) return;
    // A script file can change on disk (an agent writes it): its text is read again every 2 s.
    if (a.source === "file" && Date.now() - (this.fileReadAt ?? 0) > 2000) {
      this.fileReadAt = Date.now();
      const path = a.file;
      cx.spawn(async (cx) => {
        const text = (await scriptText(a)).text ?? null;
        if (path === a.file && text !== this.fileText) { this.fileText = text; cx.notify(); }
      });
    }
    const answers = this.view === "confirm" ? this.answers() : null;
    const key = JSON.stringify([a.source, a.script, a.file, a.filter, a.where, answers, a.source === "file" ? this.fileText : null]);
    if (key === this.previewKey) return;
    this.previewKey = key;
    cx.spawn(async (cx) => {
      // Called from render(): a sleep, not a plain await, so what follows (the host calls, the
      // question's InputStates) runs as this view. A plain await's continuation can run in another
      // mod's drain, and what it makes is released when that mod reloads.
      await cx.sleep(0);
      let p;
      try { p = await prepare(a, this.target, answers); } catch (e) { p = { error: String(e?.message || e) }; }
      if (this.previewKey !== key) return;
      this.preview = p;
      if (this.view === "confirm" && !this.askFields && p.asks) this.buildAsks(cx, p.asks);
      cx.notify();
    });
  }

  close_() {
    const id = this.props.overlay ?? shared("kanban.panelDialog")?.id ?? null;
    if (id) closeOverlay(id);
  }

  /** Opens Keybinds focused on this action (when installed and enabled). */
  openKeybinds(actionId, autoRecord = false) {
    openOverlay({
      mod: "keybinds",
      kind: "dialog",
      width: 880,
      height: 600,
      props: { focusAction: `quick-actions.run-${actionId}`, autoRecord },
    });
  }

  // ---- the dialog: runs -------------------------------------------------------------------

  runSelected(cx) {
    const a = visible(this)[this.selected];
    if (a) this.runNow(cx, a);
  }

  runNow(cx, a) {
    if (this.demo || this.asking || !allowed(this, a)) return;
    if (this.running) {
      const busy = this.list.find((x) => x.id === this.running)?.name ?? "An action";
      notify({ title: "Quick Actions", body: `${busy} is still starting. Try again when its line is in the terminal.`, level: "info", timeout: 5000 });
      return;
    }
    spawn(cx, async (cx) => {
      const src = await scriptText(a);
      if (a.confirm || (src.text && asksOf(src.text).length)) {
        this.confirmAction = a;
        this.askFields = null;
        this.preview = null;
        this.previewKey = null;
        this.view = "confirm";
        this.handle.focus();
        cx.notify();
        return;
      }
      await this.exec(cx, a);
    });
  }

  /** The fields of the {ask:…} questions of the question view, with their defaults. */
  buildAsks(cx, asks) {
    this.askFields = asks.map((q) => {
      const state = InputState.new({ value: q.def, placeholder: q.label });
      state.on("change", (_e, cx) => cx.notify());
      state.on("submit", (_e, cx) => this.confirmRun(cx));
      return { ...q, state };
    });
    if (this.askFields.length) cx.timer.after(40, () => this.askFields?.[0]?.state.focus());
    cx.notify();
  }

  /** The answers of the question view: { label: value }, or null without questions. */
  answers() {
    return this.askFields?.length ? Object.fromEntries(this.askFields.map((f) => [f.label, f.state.value()])) : null;
  }

  confirmRun(cx) {
    if (!this.confirmAction || !this.preview || this.preview.error || this.running) return;
    const a = this.confirmAction;
    const answers = this.answers();
    spawn(cx, (cx) => this.exec(cx, a, answers));
  }

  /** Runs an action. Call it only with the cx of cx.spawn: it awaits. */
  async exec(cx, a, answers = null) {
    this.running = a.id;
    cx.notify();
    let r = null;
    try { r = await runAction(cx, a, this.target, answers); } finally { this.running = null; }
    // A background run has no terminal on the screen: the list shows it (and the toast at its end).
    // A form opened while the action started stays.
    if (r?.background) { if (this.props.confirm) this.close_(); else if (this.view !== "edit") this.leave(cx); }
    else if (r) {
      this.close_();
    }
    cx.notify();
  }

  // ---- the dialog: background jobs ---------------------------------------------------------

  /** Shows the output of a background job (kind "run" or "write") of an action. */
  openOutput(cx, kind, a) {
    this.outputFrom = this.view === "edit" && this.draft ? "edit" : "list";
    this.outputKey = jobKey(kind, a.id);
    this.outputText = null;
    this.outputReadAt = 0;
    this.view = "output";
    this.handle.focus();
    this.updateOutput(cx);
    cx.notify();
  }

  /** Reads the output again: every second while the job runs, once after its end. */
  updateOutput(cx) {
    const key = this.outputKey;
    const j = key ? allJobs()[key] ?? null : null;
    if (!key || this.outputReading) return;
    if (!isRunning(j) && this.outputText != null && this.outputReadAt > (j?.ended ?? 0)) return;
    this.outputReading = true;
    cx.spawn(async (cx) => {
      try { this.outputText = await jobOutput(key); } catch { /* keep the old text */ }
      this.outputReadAt = Date.now();
      this.outputReading = false;
      cx.notify();
    });
  }

  /** Leaves the output view: back to the form that opened it, else to the list. */
  closeOutput(cx) {
    this.outputKey = null;
    this.outputText = null;
    // The Back button is gone in the form: the dialog keeps the keyboard.
    if (this.outputFrom === "edit" && this.draft) { this.view = "edit"; this.handle.focus(); cx.notify(); return; }
    this.back(cx);
  }

  /** Stops the background job of a kind ("run" or "write") of an action. */
  stopJobOf(cx, kind, a) {
    spawn(cx, () => stopJob(jobKey(kind, a.id)));
  }

  /** Stops the job of the output view. */
  stopOutput(cx) {
    const key = this.outputKey;
    if (key) spawn(cx, () => stopJob(key));
  }

  move(cx, by) {
    const n = visible(this).length;
    if (!n) return;
    this.selected = (this.selected + by + n) % n;
    this.listScroll.scroll_to_item(this.selected);
    cx.notify();
  }

  /**
   * A click on a row takes the keyboard from the search field: give it back. An open question keeps it. The
   * empty list has no search field: there the dialog takes the keyboard. On a field that is not drawn it would
   * go to Herdr's frame around the dialog, where the key of New is Herdr's own.
   */
  keepKeys() { if (!this.asking) (this.shownList().length ? this.search : this.handle).focus(); }

  key(e, cx) {
    if (this.view === "confirm" && !this.askFields?.length && e.key === "enter") { this.confirmRun(cx); cx.stop_propagation(); return; }
    if (e.key === "escape") {
      if (this.view === "output") this.closeOutput(cx);
      else if (this.view === "edit") this.back(cx);
      else if (this.view === "confirm" && !this.props.confirm) this.back(cx);
      else this.close_();
      cx.stop_propagation();
    }
  }

  addExamples(cx) {
    const git = { ...S.blank(), name: "Show Git status", icon: "git-branch", script: "git status --short --branch" };
    const ddev = { ...S.blank(), name: "DDEV project details", icon: "server", script: "ddev describe" };
    // The button is gone with the empty list: the keyboard goes to the search field.
    spawn(cx, async (cx) => { if (await this.change(cx, (l) => [...l, git, ddev])) this.keepKeys(); });
  }

  // ---- the dialog: editing ----------------------------------------------------------------

  /** The keys of New and Edit: the empty form, or the selected action's. Only in the list: elsewhere a draft would be lost. */
  fromList(cx, command) {
    if (this.view !== "list" || this.asking) return;
    const a = command === "edit" ? visible(this)[this.selected] : null;
    if (a || command === "new") this.edit(cx, a);
  }

  edit(cx, a) {
    const d = S.normalize(a ? JSON.parse(JSON.stringify(a)) : S.blank());
    this.draft = d;
    this.isNew = !a;
    this.showErrors = false; // errors show after the first Save
    const inp = (value, placeholder) => {
      const s = InputState.new({ value: String(value ?? ""), placeholder });
      s.on("change", (_e, cx) => cx.notify());
      return s;
    };
    this.f = {
      name: inp(d.name, "Example: Sync the repository"),
      file: inp(d.file, isWin() ? "Example: ~/scripts/sync.ps1, or empty: Write with an agent… picks it" : "Example: ~/scripts/sync.sh, or empty: Write with an agent… picks it"),
      filter: inp(d.filter, "Example: D:/MyProjects, herdr-mods"),
    };
    this.script = TextareaState.new({
      value: d.script,
      placeholder: isWin() ? "Example:\ngit pull --ff-only\nif ($?) { npm install }" : "Example:\ngit pull --ff-only && npm install",
      rows: 7,
    });
    this.script.on("change", (_e, cx) => cx.notify());
    this.preview = null;
    this.previewKey = null;
    this.fileText = undefined;
    this.fileReadAt = 0;
    this.writer = null; // the "with an agent" panel of the form
    this.opened = draftText(this.collect()); // what the form opened with, or saved last
    this.view = "edit";
    this.formScroll.scroll_to_item(0);
    cx.timer.after(40, () => this.f.name.focus());
    cx.notify();
  }

  /**
   * Keeps Tab in a view: around its fields and controls. Herdr's own Tab goes on past the last one, to a stop
   * outside this view, where Escape closes the dialog, and from a question to the dialog behind it. So an
   * empty stop stands at each end of the view, and tab() goes on from the other one.
   */
  tabs(el, parts) {
    return el.key_context("QuickActionsTab")
      .on_action("quick-actions.tab", (_e, cx) => this.tab(cx, 1)).on_action("quick-actions.shift-tab", (_e, cx) => this.tab(cx, -1))
      .child(this.end(this.ends[0])).children(parts).child(this.end(this.ends[1]));
  }

  /** An empty stop. */
  end(handle) { return div().absolute().track_focus(handle).tab_index(0); }

  /** Tab (by 1) or Shift+Tab (by -1). In the form, the row it comes to is scrolled into sight. */
  tab(cx, by) {
    const w = globalThis.window; // the shell's: `window` in this file is Herdr's
    const move = (by) => (by > 0 ? w.focus_next() : w.focus_prev());
    const mark = () => this.marks.findIndex((h) => h.is_focused());
    const step = () => { do move(by); while (mark() >= 0); };
    const [from, to] = by > 0 ? this.ends : [this.ends[1], this.ends[0]];
    if (this.handle.is_focused()) from.focus();
    step();
    if (to.is_focused()) { from.focus(); step(); }
    if (this.view !== "edit") return;
    // Which row it is in: back to the mark before it, and forward again.
    let n = 0;
    do { move(-1); n++; } while (mark() < 0 && !this.ends[0].is_focused());
    const row = mark();
    while (n--) move(1);
    if (row >= 0 && row < this.marks.length - 1) { this.formScroll.scroll_to_item(row); cx.notify(); }
  }

  /** The focus handle of a button that goes away by itself: Output and Stop with their job, "Change with an agent…" with the script file. */
  keep(name) { this.drawn.add(name); return this.goes[name]; }

  /**
   * With the keyboard on a button that went away, Herdr would give it to its own frame around this dialog,
   * where Escape closes the dialog with the draft. So this view holds it for one draw, and then the dialog
   * takes it.
   */
  orphan(cx) {
    const lost = Object.keys(this.goes).filter((name) => !this.drawn.has(name)).map((name) => this.goes[name]).find((h) => h.is_focused());
    if (!lost) return null;
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      if (lost.is_focused()) this.handle.focus();
    });
    return div().absolute().track_focus(lost);
  }

  /** The draft with the values of the fields. */
  collect() {
    const d = { ...this.draft };
    d.name = this.f.name.value().trim();
    d.file = this.f.file.value().trim();
    d.filter = this.f.filter.value().trim();
    d.script = this.script.value().replace(/\s+$/, "");
    return d;
  }

  /** True when leaving the form loses something: a changed field, or a description typed for the agent. */
  changed() {
    return draftText(this.collect()) !== this.opened || Boolean(this.writer?.desc.value().trim());
  }

  /** A change by a control of the form. */
  set(cx, fn) {
    fn(this.draft);
    cx.notify();
  }



  save(cx) {
    if (this.demo) { this.leave(cx); return; }
    const d = this.collect();
    if (Object.keys(errors(d)).length) { this.showErrors = true; cx.notify(); return; }
    d.updatedAt = Date.now();
    spawn(cx, async (cx) => {
      const saved = await this.change(cx, (list) => (list.some((x) => x.id === d.id) ? list.map((x) => (x.id === d.id ? d : x)) : [...list, d]));
      if (saved) this.leave(cx); else this.back(cx);
    });
  }

  /** Opens the "with an agent" panel of the form. mode: "new" | "edit". */
  openWriter(cx, mode) {
    const desc = TextareaState.new({
      value: "",
      placeholder: mode === "edit" ? "Example: also run the tests after the install" : "Example: pull the branch, then install the npm packages and the plugins",
      rows: 4,
    });
    desc.on("change", (_e, cx) => cx.notify());
    const installed = this.agentList.filter((x) => x.installed);
    const last = shared(KEY.agent);
    const where = shared(KEY.writerWhere) === "background" ? "background" : "tab";
    this.writer = { mode, desc, where, agent: installed.some((x) => x.key === last) ? last : installed[0]?.key ?? null, error: "" };
    this.handle.focus(); // the button that opened the panel is gone
    cx.timer.after(40, () => desc.focus());
    cx.notify();
  }

  /** Saves the action with its script file, starts the agent that writes the file, and closes the dialog. */
  runWriter(cx) {
    const w = this.writer;
    if (!w || w.busy || this.demo) return;
    const d = this.collect();
    const what = w.desc.value().trim();
    const agent = this.agentList.find((x) => x.key === w.agent && x.installed);
    w.error = !d.name ? "Write a name for the action first." : !what ? "Write what the script must do." : !agent ? "Choose an agent."
      : w.where === "background" && !headlessOf(agent) ? `${agent.name} has no background mode. Choose In a tab, or another agent.` : "";
    if (w.error) { cx.notify(); return; }
    const path = writerPath(d, this.list);
    d.source = "file";
    d.file = shortPath(path);
    d.updatedAt = Date.now();
    w.busy = true;
    this.handle.focus(); // Start is disabled now, and gone when the agent has started
    cx.notify();
    spawn(cx, (cx) => this.writeWithAgent(cx, w, d, path, what, agent));
  }

  /** The work of Start (runWriter), with the cx of cx.spawn. */
  async writeWithAgent(cx, w, d, path, what, agent) {
    try {
      const saved = await this.change(cx, (list) => (list.some((x) => x.id === d.id) ? list.map((x) => (x.id === d.id ? d : x)) : [...list, d]));
      if (saved) this.opened = draftText(d);
      // The form shows the saved file from now on (Save after a fault keeps it).
      this.draft = { ...this.draft, source: "file", file: d.file };
      this.f.file.set_value(d.file);
      this.isNew = false; // the action is saved: the form shows Save, not Create
      setShared(KEY.writerWhere, w.where);
      if (w.where === "background") {
        await startWriterBackground({ mode: w.mode, path, what, agent, name: d.name, actionId: d.id });
        // The form stays: its preview shows the file when the agent writes it, and a toast shows the end.
        this.writer = null;
        cx.notify();
        return;
      }
      await startWriter(cx, { mode: w.mode, path, what, agent, space: this.target?.space ?? null, name: d.name });
    } catch (e) {
      w.busy = false;
      w.error = `The agent did not start: ${e?.message ?? e}`;
      notify({ title: "Quick Actions", body: "The agent did not start. The form shows why.", level: "error", timeout: 8000 });
      cx.notify();
      return;
    }
    this.close_();
  }

  /** Back to the list, without saving: a changed draft only after a yes. */
  back(cx) {
    if (this.view === "edit" && this.changed()) this.question(discardQuestion(this.isNew), (cx) => this.leave(cx));
    else this.leave(cx);
  }

  /** Shows the list. The draft is gone. */
  leave(cx) {
    this.view = "list";
    this.outputKey = null;
    this.outputText = null;
    this.draft = null;
    this.confirmAction = null;
    this.askFields = null;
    this.fileText = undefined;
    this.preview = null;
    this.previewKey = null;
    cx.timer.after(40, () => this.keepKeys());
    cx.notify();
  }

  pickFile(cx) {
    spawn(cx, async (cx) => {
      const picked = await pickFiles({ prompt: "Choose script" });
      const file = picked?.[0];
      if (!file || !this.f?.file) return;
      this.f.file.set_value(shortPath(file.replace(/\\/g, "/")));
      cx.notify();
    });
  }

  // ---- views -------------------------------------------------------------------------------

  render(cx) {
    if (kitOff()) return offView();
    if (this.part !== "status" && window()?.visible !== false) {
      if (this.resumeDue) {
        this.resumeDue = false;
        this.refresh(cx);
        if (this.view === "output") this.updateOutput(cx);
      }
      if (this.previewDue) { this.previewDue = false; this.updatePreview(cx); }
    }
    const t = theme();
    if (this.part === "status") return this.statusView(t);
    if (this.props.ask) return askView(this, t);
    // The views that go back to another one. The runner's question has none behind it.
    const step = this.view === "output" || this.view === "edit" || (this.view === "confirm" && !this.props.confirm);
    U.onPress(step ? () => this.handle.focus() : null);
    this.drawn = new Set(); // keep()
    let body;
    if (this.view === "edit" && this.draft) body = editView(this, t);
    else if (this.view === "output") body = outputView(this, t);
    else if (this.view === "confirm") body = confirmView(this, t);
    else {
      const notice = this.listError ?? (!this.demo && !runnerAlive()
        ? "The Quick Actions item is not in the status bar of this layout. Keys and bar buttons run actions only with it." : null);
      body = listView(this, t, notice);
    }
    // mod.json gives the dialog no height, so Herdr fits it to this root (and to most of the
    // window at the most): the list is as tall as its rows, up to DIALOG_H, and the form and the
    // output keep DIALOG_H. The question the runner opens has a height of its own and fills it.
    const fitted = !this.props.confirm;
    const tall = this.view === "output" || (this.view === "edit" && this.draft);
    const lost = this.orphan(cx);
    return v_flex().id("quick-actions").min_h(0).bg(t.popover).text_color(t.foreground)
      .when(!fitted, (el) => el.size_full())
      .when(fitted, (el) => el.w_full().max_h(DIALOG_H).when(Boolean(tall), (el) => el.h(DIALOG_H)))
      .track_focus(this.handle)
      .on_mouse_down("back", (_e, cx) => {
        if (this.view === "output") { this.closeOutput(cx); cx.stop_propagation(); return; }
        if (this.view === "edit" || (this.view === "confirm" && !this.props.confirm)) { this.back(cx); cx.stop_propagation(); }
      })
      // Herdr binds Escape to overlay.close in every dialog, and a binding runs before on_key_down.
      // These views take that command, so Escape goes back as their buttons do. Under a question it closes
      // the question, by its id: a question just asked for is not open yet, and Herdr would close this dialog.
      .when(step, (el) => el.on_action("overlay.close", (_e, cx) => {
        cx.stop_propagation();
        if (this.asking) closeOverlay(this.asking);
        else if (this.view === "output") this.closeOutput(cx);
        else this.back(cx);
      }))
      // The keys that `mod:quick-actions` of keys.json binds. The dialog with the keyboard takes them, so
      // they do nothing to a list under the question that the runner opened.
      .on_action(`${MOD}.new`, (_e, cx) => this.fromList(cx, "new"))
      .on_action(`${MOD}.edit`, (_e, cx) => this.fromList(cx, "edit"))
      .on_key_down((e, cx) => this.key(e, cx))
      .when(Boolean(lost), (el) => el.child(lost))
      .when(step, (el) => this.tabs(el, [body]))
      .when(!step, (el) => el.child(body));
  }
}
