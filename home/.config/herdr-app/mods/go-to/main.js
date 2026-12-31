import { View, div, svg, image } from "gpui-kit";
import { InputState, ScrollHandle, h_flex, v_flex } from "gpui-base";
import { agents, checking, closeOverlay, hc, nextCommand, panes, props, run, shared, spaces, terminals, theme, window } from "herdr";
import * as C from "./controls.js";
import * as fieldKeys from "./fieldkeys.js";
import { age, rows, selectedIndex } from "./rows.js";
import { Preview } from "./preview.js";

const MOD = "go-to";
const height = row => row.header ? 27 : 45;

async function screen(address) {
  const result = await hc(["read", address, "--lines", "0"]);
  return result.code === 0 ? result.stdout : "";
}

function icon(program, t) {
  return program.tint ? svg(program.icon).size(17).text_color(t.foreground) : image(program.icon).w(17).h(17);
}

export default class GoTo extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay;
    this.list = [];
    this.expanded = false;
    this.preview = new Preview();
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Go to an agent, space, tab or terminal…" });
    this.input.on("change", (_e, cx) => {
      this.selected = null;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.pick(this.current, cx));
    fieldKeys.bind(MOD, cx);
    if (p.query) this.input.set_value(p.query);
    this.input.focus();
    if (checking()) return;
    cx.timer.after(600, () => this.input.focus());
    cx.timer.every(30000, cx => { if (window()?.visible) cx.notify(); });
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "up" || c === "down") this.move(c === "up" ? -1 : 1, cx);
      }
    });
  }

  move(step, cx) {
    const index = selectedIndex(this.list, this.selected, step);
    if (index < 0) return;
    this.current = this.list[index];
    this.selected = this.current.id;
    cx.notify();
  }

  pick(row, cx) {
    if (!row || this.gone) return;
    if (row.fold) {
      this.expanded = !this.expanded;
      this.selected = row.id;
      this.input.focus();
      cx.notify();
      return;
    }
    this.gone = true;
    closeOverlay(this.overlay);
    run(...row.action);
  }

  header(t, r, selected) {
    const tint = t[r.status] ?? t.muted;
    return h_flex().id(r.id).h(height(r)).flex_none().items_center().px(10).gap(7).rounded(6)
      .when(r.fold, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.pick(r, cx)))
      .when(selected, el => el.bg(t.selected))
      .when(r.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(tint)))
      .when(r.status === "blocked" || r.status === "done", el => el.child(div().size(7).rounded(4).bg(tint)))
      .when(r.fold, el => el.child(C.chevron(t, this.expanded)))
      .child(div().text_size(11.5).font_semibold().text_color(r.status === "idle" ? t.muted : tint).child(r.title))
      .child(div().text_size(11.5).text_color(t.dim).child(String(r.count)));
  }

  row(t, r, selected, now) {
    if (r.header) return this.header(t, r, selected);
    return h_flex().id(r.id).h(height(r)).flex_none().rounded(7).items_center().gap(10).px(10)
      .cursor_pointer().when(selected, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.pick(r, cx))
      .child(h_flex().w(20).flex_none().justify_center().when(Boolean(r.program?.icon), el => el.child(icon(r.program, t))))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().font_semibold().text_size(13).text_color(t.foreground).child(r.title))
        .child(div().truncate().text_size(11.5).text_color(t.muted).child(r.detail)))
      .when(Boolean(r.tag), el => el.child(div().flex_none().text_size(11.5).text_color(t[r.status]).child(r.tag)))
      .child(div().flex_none().text_size(11.5).text_color(t.muted).child(age(r.since, now)));
  }

  render(cx) {
    fieldKeys.watch(MOD, cx);
    const t = theme(), now = Date.now(), hidden = Boolean(shared("names.hidden"));
    const list = this.list = rows({
      spaces: spaces(), panes: panes(), agents: agents(), terminals: terminals(),
      marks: shared("agents.unread"), hidden, query: this.input.value(), expanded: this.expanded,
    });
    const index = selectedIndex(list, this.selected);
    const current = this.current = list[index];
    if (this.selected && index !== this.index) this.scroll.scroll_to_item(index <= 1 ? 0 : index);
    this.index = index;
    this.selected = current?.id;
    const agent = current?.agent;
    const show = agent && !hidden && !checking() && window()?.active && window()?.visible;
    this.preview.update(show ? agent : null, cx, screen);
    const total = list.reduce((sum, row) => sum + height(row), 0);
    const verb = !current?.fold ? "Go to" : this.expanded ? "Collapse" : "Expand";
    return v_flex().id(MOD).track_focus(this.handle).w_full().min_h(0).bg(t.popover).p(18).gap(10)
      .on_key_down((e, cx) => {
        if (!this.handle.is_focused()) return;
        if (e.key === "up" || e.key === "down") this.move(e.key === "up" ? -1 : 1, cx);
        else if (e.key === "enter") this.pick(current, cx);
        else return;
        cx.stop_propagation();
      })
      .child(C.picker(t, this.input).child(C.esc(t, () => closeOverlay(this.overlay))))
      .when(!list.length, el => el.child(C.message(t, this.input.value().trim() ? "No matches" : "No open tabs")))
      .when(list.length > 0, el => el.child(v_flex().id("destinations").min_h(0).h(Math.min(total, 450))
        .overflow_y_scrollbar().track_scroll(this.scroll)
        .children(list.map((r, i) => this.row(t, r, i === index, now)))))
      // The box is there for every row, so the popup keeps its height from row to row.
      .when(!hidden, el => el.child(v_flex().h(71).flex_none().px(11).py(7).rounded(7).bg(t.background).gap(3)
        .when(!show, box => box.child(div().text_size(12).text_color(t.dim).child("No preview")))
        .when(Boolean(show), box => box.child(div().text_size(11).font_semibold().text_color(t.muted).child("Preview · " + (agent.program?.name || "Agent")))
          .child(div().h(36).overflow_hidden().text_size(this.preview.text ? 12.5 : 12).line_height("17px").text_color(this.preview.text ? t.foreground : t.dim)
            .child(this.preview.text || (this.preview.loading ? "Reading…" : "No message available"))))))
      .child(div().flex_none().px(5).text_size(11).text_color(t.dim).child(`↑ ↓ Navigate · Enter ${verb} · Esc Close`));
  }
}
