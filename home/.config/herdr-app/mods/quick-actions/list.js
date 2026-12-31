// The list of actions: a header with the target terminal, a search field, then 1 row per action.
// Up and Down select a row, Enter runs it. `v` is the View of main.js.

import { keys, openOverlay, window } from "herdr";
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { filterMatches, filterParts, asksOf } from "./vars.js";
import { MOD, SHELL_LABEL, actionShortcuts } from "./store.js";
import { jobOf, isRunning } from "./jobs.js";
import { jobState } from "./output.js";
import { formatShortcut } from "./shortcut.js";
import * as C from "./controls.js";
import * as U from "./ui.js";

/** The actions that the search shows. */
export function visible(v) {
  const q = (v.search?.value() ?? "").trim().toLowerCase();
  const all = v.shownList();
  return all.filter((a) => a.name.toLowerCase().includes(q)).sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

/** False when the filter of the action leaves out the target terminal. */
export const allowed = (v, a) => { const c = v.demo ? v.demoCtx : v.ctx; return !c || filterMatches(a.filter, c); };

/** The key that keys.json binds to a command of the list ("new" or "edit"), as a label in brackets. With none: nothing. */
function keyOf(command) {
  const bound = keys().find((k) => k.section === `mod:${MOD}` && k.action === `${MOD}.${command}`)?.keys;
  return bound ? ` (${formatShortcut(bound, window()?.platform === "macos")})` : "";
}

/** A small label with an icon. */
function meta(t, iconName, text, tip = null) {
  return h_flex().flex_none().gap(5).items_center().h(20).px(7).rounded(5).bg(t.background).border_1().border_color(t.border)
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .child(svg(U.icon(iconName)).size(11).flex_none().text_color(t.dim))
    .child(div().text_size(11).text_color(t.muted).child(text));
}

function sourceText(a) {
  const shell = a.shell && a.shell !== "auto" ? ` · ${SHELL_LABEL[a.shell]}` : "";
  if (a.source === "file") return (U.baseName(a.file) || "(no file)") + shell;
  const n = a.script.trim() ? a.script.trim().split(/\r?\n/).length : 0;
  return (n === 1 ? "1 line" : `${n} lines`) + shell;
}

const WHERE = { terminal: ["terminal", "terminal"], tab: ["plus", "new tab"], background: ["server", "background"] };

/** The state of the last background job of a kind ("run" or "write"): a click shows its output. */
function jobChip(v, t, a, kind) {
  const j = v.demo ? null : jobOf(kind, a.id);
  if (!j) return null;
  const st = jobState(t, j);
  const text = kind === "write" ? `Script: ${st.text}` : st.text;
  return U.control(t, `qa-job-${kind}-${a.id}`, (cx) => v.openOutput(cx, kind, a), {
    name: text, tip: j.reason ? `${j.reason} Click to see the output.` : "Click to see the output.", hover: (s) => s.bg(U.tint(st.color, "2a")),
  }).gap(5).h(20).px(7).rounded(5).bg(U.tint(st.color, "14")).border_color(U.tint(st.color, "55"))
    .child(st.spin ? svg(U.icon(st.icon)).size(11).flex_none().spin(900).text_color(st.color) : svg(U.icon(st.icon)).size(11).flex_none().text_color(st.color))
    .child(div().text_size(11).text_color(st.color).child(text));
}

function row(v, t, a, i, selected) {
  const ok = allowed(v, a);
  const running = v.running === a.id;
  const color = ok ? t.accent : t.dim;
  // All but the Run button: that one is dimmed by itself while it is disabled.
  const dim = (el) => (ok ? el : el.opacity(0.7));
  // Tab goes to the buttons of the selected row only: Up and Down keep that row in sight.
  const stop = (el) => (selected ? el : el.tab_stop(false));
  const tile = div().size(36).flex_none().rounded(10).flex().items_center().justify_center().bg(U.tint(color, "1f"))
    .child(svg(U.icon(a.icon)).size(17).text_color(color));
  const shortcuts = v.demo ? [] : actionShortcuts(a.id);
  const asks = a.confirm || (a.source === "inline" && asksOf(a.script).length > 0);
  const metas = h_flex().gap(6).flex_wrap()
    .child(meta(t, a.source === "file" ? "file" : "code", sourceText(a)))
    .child(meta(t, ...(WHERE[a.where] ?? WHERE.terminal)))
    .when(asks, (el) => el.child(meta(t, "check", "asks first")))
    .when(Boolean(a.filter.trim()), (el) => el.child(meta(t, "filter", filterParts(a.filter).join(", "), ok ? "Runs only here" : "Not for this terminal")))
    .children(shortcuts.map((s) => div().h(20).px(7).flex().items_center().rounded(5)
      .bg(t.raised).border_1().border_color(t.input).font_family(U.mono()).text_size(10.5).font_semibold().text_color(t.foreground)
      .child(s.label)))
    .children([jobChip(v, t, a, "run"), jobChip(v, t, a, "write")].filter(Boolean).map((el) => stop(el)));
  // While the action runs in the background, the button shows its output (Stop is there).
  const bg = !v.demo && isRunning(jobOf("run", a.id));
  // Enter runs the selected action, and the key of Edit opens it: only its buttons say so.
  const runButton = U.button(t, `qa-run-${a.id}`, bg ? "Output" : asks ? "Run…" : "Run", (cx) => (bg ? v.openOutput(cx, "run", a) : v.runNow(cx, a)), {
    kind: selected ? "primary" : null, iconName: "play", spin: running || bg, disabled: !bg && !ok,
    tip: bg ? "It runs in the background: click to see the output" : ok ? (selected ? "Run (Enter)" : "Run") : `Runs only in: ${filterParts(a.filter).join(", ")}`,
  });
  const actions = h_flex().gap(4).items_center().flex_none()
    .child(stop(runButton))
    .children([
      U.iconButton(t, `qa-pin-${a.id}`, "pin", a.pinned ? "Remove from favorites" : "Favorite", (cx) => v.pin(cx, a), { place: "row", on: a.pinned, name: "Favorite" }),
      U.iconButton(t, `qa-edit-${a.id}`, "pencil", `Edit…${selected ? keyOf("edit") : ""}`, (cx) => v.edit(cx, a), { place: "row" }),
      U.iconButton(t, `qa-del-${a.id}`, "trash", "Delete…", () => v.askDelete(a), { place: "row" }),
    ].map((el) => stop(dim(el))));
  // By the action, not by its place: the keyboard stays on a button when the list gets another order.
  return h_flex().id(`qa-row-${a.id}`).w_full().px(12).py(10).gap(12).items_center().rounded(10)
    .border_1().border_color(t.border).bg(selected ? t.selected : t.surface)
    .hover((s) => s.bg(t.hover))
    .cursor_pointer()
    .on_click((_e, cx) => { v.selected = i; v.listScroll.scroll_to_item(i); v.keepKeys(); cx.notify(); })
    .child(dim(tile))
    .child(dim(v_flex().flex_1().min_w(0).gap(5))
      .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(a.name || "(no name)"))
      .child(metas))
    .child(actions);
}

/** The button that opens the empty form. Its tooltip is there for the key. */
function newButton(v, t, id) {
  const key = keyOf("new");
  return U.button(t, id, "New action…", (cx) => v.edit(cx, null), { kind: "primary", iconName: "plus", tip: key && `New action…${key}` });
}

function empty(v, t) {
  return v_flex().flex_1().items_center().justify_center().gap(14).p(30)
    .child(div().size(56).rounded(16).flex().items_center().justify_center().bg(U.tint(t.accent, "1f"))
      .child(svg(U.icon("actions")).size(26).text_color(t.accent)))
    .child(v_flex().items_center().gap(4)
      .child(div().text_size(15).font_semibold().child("No actions yet"))
      .child(div().text_size(12).text_color(t.dim).child("Save a project command and run it in its own tab.")))
    .child(h_flex().gap(8)
      .child(U.button(t, "qa-examples", "Add 2 examples", (cx) => v.addExamples(cx), {
        iconName: "file", tip: "Save the built-in Git status and DDEV project details commands",
      }))
      .child(newButton(v, t, "qa-new-empty")));
}

/** The line under the title: the target terminal. */
function targetText(v) {
  const c = v.demo ? v.demoCtx : v.ctx;
  if (!c) return v.targetError || (v.target ? "Reading the terminal…" : "Open a project terminal to run an action.");
  const home = String(c.values.home || "").replace(/\\/g, "/").replace(/\/$/, "");
  const folder = c.windows ? c.folder.replace(/\\/g, "/") : c.folder;
  const shown = home && folder === home ? "~" : home && folder.startsWith(home + "/") ? "~" + folder.slice(home.length) : c.folder;
  return `Run on ${c.machine || "this computer"} · ${shown}`;
}

export function listView(v, t, notice) {
  const list = visible(v);
  if (v.selected >= list.length) v.selected = Math.max(0, list.length - 1);
  const all = v.shownList();
  const header = h_flex().w_full().h(58).px(18).gap(12).items_center().flex_none().border_b(1).border_color(t.border)
    .child(div().size(32).flex_none().rounded(9).flex().items_center().justify_center().bg(U.tint(t.accent, "1f"))
      .child(svg(U.icon("actions")).size(16).text_color(t.accent)))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(div().text_size(15).font_semibold().child("Quick Actions"))
      .child(div().text_size(11.5).text_color(v.targetError && !v.demo ? t.ansi1 : t.dim).truncate().child(targetText(v))))
    .when(v.hasSettings, el => el.child(U.iconButton(t, "qa-settings", "gear", "Quick Actions settings…", () =>
      openOverlay({ mod: "powertools-settings", kind: "dialog", width: 880, props: { section: "quick" } }))))
    .child(newButton(v, t, "qa-new"))
    .when(Boolean(U.closeX(t)), (e) => e.child(U.closeX(t)));

  // Under the header, the frame of a picker: 18 px around it and 10 px between its parts.
  const search = h_flex().w_full().px(18).pt(notice ? 10 : 18).flex_none()
    .child(div().w_full().key_context("QuickActionsSearch").child(C.picker(t, v.search)));
  const alarm = v.listError ? t.ansi1 : t.blocked;

  return v_flex().size_full().min_h(0)
    .child(header)
    .when(Boolean(notice), (e) => e.child(h_flex().mx(18).mt(18).gap(8).items_center().p(10).rounded(8).bg(U.tint(alarm, "1c"))
      .child(svg(U.icon("alert")).size(14).flex_none().text_color(alarm))
      .child(div().flex_1().min_w(0).text_size(12).text_color(v.listError ? t.ansi1 : t.foreground).child(notice))))
    .when(all.length > 0, (e) => e
      .child(search)
      .child(list.length
        ? v_flex().id("qa-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(v.listScroll).mt(10).px(18).gap(6)
          .children(list.map((a, i) => row(v, t, a, i, i === v.selected)))
        : C.message(t, "No action has this name").mx(18).mt(10))
      .child(div().flex_none().px(18).pt(10).pb(18).text_size(11).text_color(t.dim).child("↑ ↓ Navigate · Enter Run · Esc Close")))
    .when(all.length === 0, (e) => e.child(empty(v, t)));
}
