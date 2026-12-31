// Names a new branch, worktree or tag. Opened as a dialog with props { naming: { root, on, what:
// "branch" | "tag", at, go } }: `at` is the commit it starts at, and `go` switches to the new
// branch once it is made.
// Enter makes it, Esc cancels. Drawn like Herdr's own prompt. The change itself is the panel's
// (ops.js or worktrees.js). This dialog only asks for it.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";
import * as C from "./controls.js";
import * as ops from "./ops.js";
import { nameError } from "./git.js";

export default class Naming {
  init(cx) {
    this.text = props()?.naming?.name ?? "";
    this.input = InputState.new({ value: this.text, placeholder: "Name" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); cx.notify(); });
    this.input.on("submit", () => this.submit());
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.handle = cx.focus_handle();
  }

  worktree(n, name) {
    const tip = n.heads.find(([branch]) => branch === name)?.[1] ?? null;
    const error = name === "HEAD" ? "Enter a branch name other than HEAD"
      : !tip && !n.sha && !n.empty ? "Choose an existing branch" : null;
    const label = n.empty ? "First branch name" : tip || !n.sha ? "Existing branch" : "Branch name · new branches start at " + n.sha.slice(0, 7);
    return { tip, error, label };
  }

  submit() {
    const p = props(), n = p.naming ?? {};
    const name = this.text.trim();
    if (nameError(name) !== null) return;
    const target = { root: n.root, on: n.on, ...(n.repo && { repo: n.repo }) };
    if (n.what === "worktree") {
      const { tip, error } = this.worktree(n, name);
      if (error) return;
      ops.request({ ...target, op: "create-worktree", name, parent: n.parent, start: { sha: n.sha, tip, empty: n.empty } });
    } else if (n.what === "tag") ops.request({ ...target, op: "tag", name, at: n.at });
    // Switching to it is only right while HEAD is still the commit it starts at.
    else ops.request({ ...target, op: "branch", name, at: n.at, go: Boolean(n.go), ...(n.go ? { expect: { refs: [["HEAD", n.at]] } } : {}) });
    closeOverlay(p.overlay);
  }

  render() {
    const t = theme();
    const p = props() ?? {}, n = p.naming ?? {};
    const at = String(n.at ?? "").slice(0, 7);
    const title = n.what === "worktree" ? "New worktree" : n.what === "tag" ? `New tag at ${at}` : n.go ? "New branch" : `New branch at ${at}`;
    const name = this.text.trim(), worktree = n.what === "worktree";
    const details = worktree ? this.worktree(n, name) : null;
    const error = nameError(name) ?? details?.error ?? null;
    const hint = worktree ? `${n.parent}/${name.replaceAll("/", "-")}` : "";
    const ok = error === null;
    const close = () => closeOverlay(p.overlay);
    return v_flex().id("naming").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().gap(8).child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(title))
        .child(C.esc(t, close)))
      .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim).child(details?.label ?? (n.what === "branch" && n.go ? "Name (it is switched to)" : "Name")))
      .child(C.field(t, this.input, { place: "dialog", error: Boolean(error) }))
      .child(div().h(18).pt(5).text_size(11).truncate().text_color(error ? t.ansi1 : t.dim).child(error || hint))
      .child(h_flex().pt(14).gap(8).justify_end()
        .child(C.button(t, "nm-cancel", "Cancel", close))
        .child(C.button(t, "nm-save", "Create", () => this.submit(), { kind: "primary", off: !ok })));
  }
}
