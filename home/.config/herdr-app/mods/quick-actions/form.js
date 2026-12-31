// The form of an action: name, icon, script (inline or a file), where it runs, ask before run,
// filter, and a preview of the script with the values of the target terminal. `v` is the View of
// main.js: it holds the draft (`v.draft`), the text fields (`v.f`, `v.script`) and the actions.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ICONS, SHELLS, SHELL_LABEL, actionShortcuts, keybindsEnabled } from "./store.js";
import { VARIABLES } from "./vars.js";
import { howText } from "./run.js";
import { writerPath, shortPath, headlessOf } from "./writer.js";
import { jobOf, isRunning } from "./jobs.js";
import { jobState } from "./output.js";
import * as C from "./controls.js";
import * as U from "./ui.js";

/** The errors of a draft: { name?, script?, file? }. */
export function errors(d) {
  const e = {};
  if (!d.name.trim()) e.name = "Write a name.";
  if (d.source === "file" && !d.file.trim()) e.file = "Write the path of a script file, or click Write with an agent….";
  if (d.source === "inline" && !d.script.trim()) e.script = "Write the script.";
  return e;
}

/** What the form edits, as one text: two drafts with the same text hold the same action. */
export const draftText = ({ updatedAt, ...d }) => JSON.stringify(d);

function iconPicker(v, t, d) {
  return h_flex().flex_wrap().gap(4).children(ICONS.map((name, i) => {
    const on = d.icon === name;
    return U.control(t, `qa-icon-${i}`, (cx) => v.set(cx, (x) => { x.icon = name; }), { name: on ? `${name}, chosen` : name, tip: name, hover: (s) => s.bg(t.hover) })
      .size(28).rounded(7)
      // The chosen one has the accent border already: with the keyboard on it, its border is another one.
      .when(on, (el) => el.border_color(t.accent).bg(t.selected).focus((s) => s.border_color(t.foreground)))
      .child(svg(U.icon(name)).size(15).text_color(on ? t.accent : t.muted));
  }));
}

function preview(v, t) {
  const p = v.preview;
  let body;
  if (!p) body = C.message(t, "Reading the terminal…");
  else if (p.error) body = U.errorLine(t, p.error, p.filtered || p.info ? t.muted : t.ansi1);
  else body = v_flex().gap(6).w_full()
    .child(div().text_size(11.5).text_color(t.dim).child(howText(p)))
    .child(div().id("qa-preview").w_full().max_h(150).overflow_y_scrollbar().p(8).rounded(7).bg(t.background)
      .border_1().border_color(t.border).font_family(U.mono()).text_size(11).text_color(t.foreground).whitespace_normal()
      .child(p.expanded));
  return body;
}

/** The "with an agent" panel: what the script must do, the agent, Start. */
function writerPanel(v, t) {
  const w = v.writer;
  const installed = v.agentList.filter((a) => a.installed);
  const path = shortPath(writerPath(v.collect(), v.list));
  const agent = installed.find((a) => a.key === w.agent) ?? null;
  return v_flex().w_full().gap(8).p(12).rounded(8).border_1().border_color(t.input).bg(t.surface)
    .child(div().text_size(12).font_medium().text_color(t.foreground).child(w.mode === "edit" ? "What must change in the script?" : "What must the script do?"))
    .child(C.field(t, w.desc).h(99)) // four lines
    .child(installed.length
      ? U.segmented(t, "qa-agent", installed.map((a) => ({ value: a.key, label: a.name })), w.agent, (val, cx) => { w.agent = val; cx.notify(); })
      : C.message(t, "No agent is installed", true))
    .child(U.segmented(t, "qa-agent-where", [
      { value: "tab", label: "In a tab", tip: "You see the agent and can help it" },
      { value: "background", label: "In the background", tip: "No tab: a toast shows the end" },
    ], w.where, (val, cx) => { w.where = val; w.error = ""; cx.notify(); }))
    .child(div().text_size(11).text_color(t.dim).child(w.where === "background"
      ? (agent && !headlessOf(agent)
        ? `${agent.name} has no background mode. Choose In a tab, or another agent.`
        : `Start saves the action with this script file. Then the agent writes ${path} in the background. It cannot ask you anything, so it works with the permissions of its background mode (see the README: OpenCode gets all of them). A toast shows when it ends, and the preview shows the script.`)
      : `Start saves the action with this script file. Then the agent writes ${path} in a new tab of this space (a new space on this computer when this space is on another machine). Run the action when it is done.`))
    .when(Boolean(w.error), (e) => e.child(U.errorLine(t, w.error)))
    .child(h_flex().gap(8)
      .child(U.button(t, "qa-agent-go", w.busy ? "Starting…" : "Start", (cx) => v.runWriter(cx), { kind: "primary", iconName: "sparkles", disabled: !installed.length || Boolean(w.busy) }))
      .child(U.button(t, "qa-agent-cancel", "Cancel", () => { v.writer = null; v.handle.focus(); })));
}

export function editView(v, t) {
  const d = v.draft;
  const live = v.collect();
  const errs = v.showErrors ? errors(live) : {};
  const insert = (name) => (cx) => { v.script.replace(`{${name}}`); v.script.focus(); cx.notify(); };
  const firstError = Object.values(errs)[0] ?? "";

  // An agent can write the script in both modes: the action then uses the file that the agent writes.
  const fileThere = d.source === "file" && v.fileText != null;
  // An agent that writes the script in the background: its state, Output and Stop.
  const wj = v.demo ? null : jobOf("write", d.id);
  const writing = isRunning(wj);
  const st = writing ? jobState(t, wj) : null;
  const writingRow = writing ? h_flex().w_full().gap(8).items_center().p(10).rounded(8).border_1().border_color(U.tint(st.color, "55")).bg(U.tint(st.color, "12"))
    .child(svg(U.icon("refresh")).size(13).flex_none().spin(900).text_color(st.color))
    .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.foreground).child(`${wj.agentName ?? "The agent"} writes the script in the background · ${st.text}`))
    .child(U.button(t, "qa-agent-out", "Output", (cx) => v.openOutput(cx, "write", d)).track_focus(v.keep("output")))
    .child(U.button(t, "qa-agent-stop", "Stop", (cx) => v.stopJobOf(cx, "write", d), { iconName: "close" }).track_focus(v.keep("stop"))) : null;
  const panel = !writing && v.writer ? writerPanel(v, t) : null;
  const agentButtons = writing || panel ? null : h_flex().gap(8)
    .child(U.button(t, "qa-agent-new", fileThere ? "Write a new one with an agent…" : "Write with an agent…", (cx) => v.openWriter(cx, "new"),
      { iconName: "sparkles", tip: "An agent writes the script file from your description" }))
    .when(fileThere, (e) => e.child(U.button(t, "qa-agent-edit", "Change with an agent…", (cx) => v.openWriter(cx, "edit"), { iconName: "pencil" }).track_focus(v.keep("change"))));
  const scriptControl = v_flex().gap(8).w_full()
    .child(U.segmented(t, "qa-src", [{ value: "inline", label: "Inline" }, { value: "file", label: "Script file" }], d.source,
      (val, cx) => v.set(cx, (x) => { x.source = val; })))
    .when(d.source === "inline", (el) => el
      .child(C.field(t, v.script, { error: Boolean(errs.script) }).h(162).font_family(U.mono())) // seven lines
      .child(h_flex().flex_wrap().gap(5).children(VARIABLES.map(([name, tip], i) => U.token(t, `qa-var-${i}`, `{${name}}`, tip, insert(name))))
        .child(U.token(t, "qa-var-ask", "{ask:Name}", "Asks the person for a value before the run. {ask:Name=default} gives a default.", (cx) => { v.script.replace("{ask:Name}"); v.script.focus(); cx.notify(); }))))
    .when(d.source === "file", (el) => el.child(
      h_flex().gap(8).w_full()
        .child(div().flex_1().min_w(0).child(C.field(t, v.f.file, { error: Boolean(errs.file) })))
        .child(U.button(t, "qa-pick-file", "Choose…", (cx) => v.pickFile(cx), { iconName: "file" })),
    ))
    .children([writingRow ?? agentButtons].filter(Boolean));

  const rows = [
    U.formRow(t, "Name", "Shown in the list and on the button.", C.field(t, v.f.name, { error: Boolean(errs.name) }), { error: errs.name }),
    U.formRow(t, "Icon", null, iconPicker(v, t, d)),
    U.formRow(t, "Script",
      d.source === "inline"
        ? "A click on a variable inserts it. Its value comes in quotes (a string in Python and Node.js): write cd {repo}, not cd \"{repo}\"."
        : "A .ps1, .sh, .py or .js file (~ is your home folder). The variables in the file get their values too.",
      scriptControl, { error: errs.script ?? errs.file, last: Boolean(panel) }),
    // A part of its own: a row with the script and the panel would be taller than the form.
    panel && h_flex().w_full().pl(220).pb(14).border_b(1).border_color(t.border).child(panel),
    U.formRow(t, "Shell",
      d.source === "file"
        ? "Auto: the extension of the file. Python runs with python (python3 on macOS and Linux), Node.js with node, bash with Git Bash on Windows."
        : "Auto runs sh on Unix and PowerShell on Windows. Choose a language here when the script needs another interpreter.",
      U.segmented(t, "qa-shell", SHELLS.map((s) => ({ value: s, label: SHELL_LABEL[s] })), d.shell,
        (val, cx) => v.set(cx, (x) => { x.shell = val; }))),
    U.formRow(t, "Preview", "The script with values from the checkout where Quick Actions opened.", preview(v, t)),
    U.formRow(t, "Where it runs",
      "A new tab opens in this checkout. A background action runs without a visible terminal and keeps its output.",
      U.segmented(t, "qa-where", [{ value: "tab", label: "New tab" }, { value: "background", label: "Background" }], d.where,
        (val, cx) => v.set(cx, (x) => { x.where = val; }))),
    U.formRow(t, "Ask before run", "Shows the script and asks before it runs.",
      U.toggle(t, "qa-confirm", "Ask before run", d.confirm, (cx) => v.set(cx, (x) => { x.confirm = !x.confirm; }))),
    U.formRow(t, "Favorite", "Show this action first in the list.",
      U.toggle(t, "qa-pinned", "Favorite", d.pinned, (cx) => v.set(cx, (x) => { x.pinned = !x.pinned; }))),
    U.formRow(t, "Only in", "Folders (and the folders in them) or repository names, separated by commas. * works. Empty: everywhere.",
      C.field(t, v.f.filter)),
    keyRow(v, t, d),
  ].filter(Boolean);

  const back = U.iconButton(t, "qa-back", "back", "Back (Esc)", (cx) => v.back(cx));
  return v_flex().size_full().min_h(0)
    .child(h_flex().w_full().h(58).px(18).gap(12).items_center().flex_none().border_b(1).border_color(t.border)
      .child(back)
      .child(div().size(32).flex_none().rounded(9).flex().items_center().justify_center().bg(U.tint(t.accent, "1f"))
        .child(svg(U.icon(d.icon)).size(16).text_color(t.accent)))
      .child(div().flex_1().min_w(0).text_size(15).font_semibold().truncate().child(live.name || (v.isNew ? "New action" : "(no name)")))
      .when(Boolean(U.closeX(t)), (e) => e.child(U.closeX(t))))
    .child(v_flex().id("qa-form").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(v.formScroll).px(24).py(4)
      .children(rows.map((row, i) => v_flex().w_full().flex_none().child(v.end(v.marks[i])).child(row))))
    .child(h_flex().w_full().px(18).py(12).gap(8).items_center().flex_none().border_t(1).border_color(t.border).bg(t.surface)
      .child(v.end(v.marks.at(-1)))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .when(Boolean(firstError), (el) => el
          .child(svg(U.icon("alert")).size(14).flex_none().text_color(t.ansi1))
          .child(div().min_w(0).truncate().text_size(12).text_color(t.ansi1).child(firstError))))
      .child(U.button(t, "qa-cancel", "Cancel", (cx) => v.back(cx)))
      .child(U.button(t, "qa-save", v.isNew ? "Create" : "Save", (cx) => v.save(cx), { kind: "primary", iconName: "check" })));
}

function keyRow(v, t, d) {
  if (!v.hasKeybinds || !keybindsEnabled()) {
    return U.formRow(t, "Key", "Add this action to keys.json, for example:",
      div().text_size(11.5).font_family(U.mono()).text_color(t.muted).child(`"ctrl-shift-1": "quick-actions.run-${d.id}"`), { last: true });
  }
  if (v.isNew) {
    return U.formRow(t, "Key", "Shortcuts run quick-actions.run-<id> in keys.json.",
      div().text_size(12).text_color(t.dim).child("Save the action first to assign a shortcut in Keybinds."), { last: true });
  }
  const bound = actionShortcuts(d.id);
  const control = h_flex().gap(8).items_center().flex_wrap()
    .children(bound.map((s) => div().h(24).px(8).flex().items_center().rounded(6)
      .bg(t.raised).border_1().border_color(t.input).font_family(U.mono()).text_size(11.5).font_semibold().text_color(t.foreground)
      .child(s.label)))
    .when(!bound.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No shortcut")))
    .child(U.button(t, "qa-edit-key", bound.length ? "Edit in Keybinds…" : "Set shortcut…",
      () => v.openKeybinds(d.id, !bound.length), { iconName: "gear" }));
  return U.formRow(t, "Key", "Managed in Keybinds (keys.json).", control, { last: true });
}

/** The question before a run (an action with "Ask before run"), drawn as a small dialog. */
export function confirmView(v, t) {
  const a = v.confirmAction;
  const p = v.preview;
  const how = howText(p);
  const shut = (cx) => (v.props.confirm ? v.close_() : v.back(cx));
  return v_flex().size_full().min_h(0).p(18).gap(12)
    .child(h_flex().flex_none().items_center().gap(8)
      .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(a ? `Run “${a.name || "(no name)"}”?` : v.loaded ? "The action is gone." : "Reading…"))
      .child(C.esc(t, shut)))
    .child(v_flex().id("qa-confirm-body").flex_1().min_h(0).overflow_y_scrollbar()
      .when(Boolean(how), (el) => el.child(div().flex_none().text_size(13).text_color(t.muted).child(how)))
      .children((v.askFields ?? []).map((f) => v_flex().w_full().flex_none()
        .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim).child(f.label))
        .child(C.field(t, f.state))))
      .child(!p ? C.message(t, "Reading the terminal…")
        : p.error ? U.errorLine(t, p.error).when(Boolean(v.askFields?.length), (el) => el.mt(12))
        : div().w_full().flex_none().mt(12).p(10).rounded(7).bg(t.background).border_1().border_color(t.border)
          .font_family(U.mono()).text_size(11.5).text_color(t.foreground).whitespace_normal().child(p.expanded)))
    .child(h_flex().flex_none().justify_end().gap(8)
      .child(U.button(t, "qa-no", "Cancel", shut, { place: "dialog" }))
      .child(U.button(t, "qa-yes", "Run", (cx) => v.confirmRun(cx), { place: "dialog", kind: "primary", disabled: !p || Boolean(p.error) || Boolean(v.running) })));
}
