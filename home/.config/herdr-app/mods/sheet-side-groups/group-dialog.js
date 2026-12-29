import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { closeOverlay, props, spaces } from "herdr";
import { groupsState, saveGroups } from "./groups.js";

export class GroupDialog {
  constructor(options, cx) {
    this.options = options;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (options.groupAction === "new" || options.groupAction === "rename") {
      const current = groupsState().groups.find(g => g.id === options.group);
      this.input = InputState.new({ value: current?.name ?? "", placeholder: "Group name" });
      this.input.on("submit", (_e, cx) => this.submit(cx));
      this.input.focus();
    }
  }

  close() { closeOverlay(props().overlay); }

  submit(cx) {
    const name = this.input.value().trim(), state = groupsState();
    if (!name) this.error = "Enter a group name.";
    else if (state.groups.some(g => g.id !== this.options.group && g.name.toLowerCase() === name.toLowerCase()))
      this.error = "A group with that name already exists.";
    else if (this.options.groupAction === "rename") {
      if (!state.groups.some(g => g.id === this.options.group)) { this.close(); return; }
      saveGroups({ ...state, groups: state.groups.map(g => g.id === this.options.group ? { ...g, name } : g) });
      this.close();
      return;
    } else {
      const id = `group-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      saveGroups({ ...state, groups: [...state.groups, { id, name, folded: false }] });
      this.close();
      return;
    }
    cx.notify();
  }

  render(t) {
    const { groupAction: action, group: id, space } = this.options;
    const state = groupsState(), group = state.groups.find(g => g.id === id);
    const row = (key, label, onClick) => div().id(key).h(32).px(9).flex_none().flex().items_center().rounded(6)
      .text_color(t.foreground).hover(s => s.bg(t.hover)).cursor_pointer().on_click(onClick).child(label);
    const button = (key, label, onClick) => div().id(key).h(32).px(12).flex().items_center().rounded(7)
      .bg(t.raised).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover)).on_click(onClick).child(label);
    const base = v_flex().id("space-group-dialog").track_focus(this.handle).w_full().min_h(0)
      .p(action === "move" ? 5 : 18).gap(6).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } });
    if (action === "move") {
      const move = target => {
        const latest = groupsState();
        if (!spaces().some(s => s.id === space) || (target && !latest.groups.some(g => g.id === target))) { this.close(); return; }
        const assignments = { ...latest.assignments };
        if (target) assignments[space] = target; else delete assignments[space];
        saveGroups({ ...latest, assignments });
        this.close();
      };
      return base.max_h(320).overflow_y_scrollbar()
        .child(row("group-move-none", state.assignments[space] ? "No group" : "✓ No group", () => move(null)))
        .children(state.groups.map(g => row(`group-move-${g.id}`, `${state.assignments[space] === g.id ? "✓ " : ""}${g.name}`, () => move(g.id))));
    }
    if (action === "delete") return base
      .child(div().text_size(15).font_semibold().child("Delete group?"))
      .child(div().text_color(t.muted).child(`Spaces in ${group?.name ?? "this group"} will remain open and ungrouped.`))
      .child(h_flex().pt(12).gap(8).justify_end()
        .child(button("group-cancel", "Cancel", () => this.close()))
        .child(button("group-confirm-delete", "Delete", () => {
          const latest = groupsState(), assignments = { ...latest.assignments };
          for (const spaceId of Object.keys(assignments)) if (assignments[spaceId] === id) delete assignments[spaceId];
          saveGroups({ groups: latest.groups.filter(g => g.id !== id), assignments });
          this.close();
        })));
    return base.child(div().text_size(15).font_semibold().child(action === "new" ? "New group" : "Rename group"))
      .child(Input.new(this.input).h(36).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_color(t.foreground))
      .when(Boolean(this.error), el => el.child(div().text_size(11).text_color(t.blocked).child(this.error)))
      .child(h_flex().pt(12).gap(8).justify_end()
        .child(button("group-cancel", "Cancel", () => this.close()))
        .child(button("group-save", "Save", (_e, cx) => this.submit(cx))));
  }
}
