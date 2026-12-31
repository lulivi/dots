// The pinned header is a sibling of the list. Its controls are the real ones,
// and a row scrolling past it can never take a click through it.
import { v_flex } from "gpui-base";
import { settings } from "herdr";

// Leave room for a whole space. A short Spaces panel still scrolls as one list.
// Wait until the scroll exceeds the most the bars can shrink (two lines of 5 px).
const SPACE = 30, FOLD_AFTER = 12;

export function pinAt(groups, y, height, last) {
  if (!groups.length || groups.some(g => g.head + SPACE > height)) return null;
  let start = 0;
  for (const [i, group] of groups.entries()) {
    const end = start + group.head + group.body;
    const final = i === groups.length - 1;
    // The scroll offset is rounded to hundredths of a pixel.
    if (!group.head || y < end - 0.01 || final) {
      // The next machine pushes the whole header up. Folding and unfolding at
      // different points keeps small trackpad reversals from flashing the bars.
      const push = final || !group.head ? 0 : Math.max(0, y - start - group.body);
      const folded = last?.machine === group.machine && last.hide;
      const hide = folded ? y > start + 1 : y - start >= FOLD_AFTER;
      return { machine: group.machine, index: i, push, hide };
    }
    start = end;
  }
}

export class StatsScroll {
  constructor(scroll) {
    this.scroll = scroll;
    this.groups = [];
    this.height = Infinity;
    this.pin = null;
  }

  position() {
    if (!this.groups.length) return null;
    // A wheel turn can temporarily move even a list that fits, until layout
    // puts it back. Never fold the bars for that movement.
    const end = Math.max(0, this.scroll.content_size().height - this.scroll.viewport_size().height);
    return pinAt(this.groups, Math.min(end, this.scroll.offset().y), this.height, this.pin);
  }

  update(cx) {
    const next = this.position(), old = this.pin;
    if (next?.index !== old?.index || next?.push !== old?.push || next?.hide !== old?.hide) cx.notify();
  }

  // Wheel events can precede the native scroll. Read the resulting offset.
  measure(cx) {
    this.followSelection = false;
    if (this.pending) return;
    this.pending = cx.timer.after(0, cx => {
      this.pending = null;
      this.update(cx);
    });
  }

  resize({ height }, at, cx) {
    this.height = height / settings().zoom;
    this.update(cx);
    if (at >= 0) {
      this.reveal(at, cx);
      cx.notify();
    }
  }

  reveal(at, cx) {
    this.scroll.scroll_to_item(at);
    // Herdr applies a reveal on the next frame. If it crosses a machine
    // boundary, check the row once more with the new header out of the list.
    this.followSelection = this.groups.length > 0;
    if (this.followSelection) cx.timer.after(30, cx => this.update(cx));
  }

  // Only a few heights per machine, even with many spaces and task lists.
  // Keep the active row a direct child so scroll_to_item can still reveal it.
  layout(sections, drawStats) {
    const previous = new Map(this.groups.map(g => [g.machine, g]));
    this.groups = sections.some(s => s.stats) ? sections.map(({ machine }) =>
      previous.get(machine) ?? { machine, head: 0, body: 0, sizes: [0, 0, 0] }) : [];
    const old = this.pin;
    this.pin = this.position();
    const list = [];
    let fixed = null, at = -1, position = -1, before = 0;
    for (const [i, { machine, header, stats, rows }] of sections.entries()) {
      const group = this.groups[i], pinned = this.pin?.index === i;
      const hidden = this.pin && (i < this.pin.index || (pinned && this.pin.hide));
      const top = [...header];
      if (stats) top.push(drawStats(stats, machine, Boolean(hidden)));
      const active = rows.findIndex(row => row.reveal);
      if (active >= 0) position = before + top.length + active;
      before += top.length + rows.length;
      if (!group) {
        list.push(...top);
        if (active >= 0) at = list.length + active;
        list.push(...rows.map(row => row.el));
        continue;
      }
      const head = v_flex().id(`stats-head-${machine ?? ""}`).flex_none()
        .on_size_change(({ height }, cx) => {
          group.head = height / settings().zoom;
          this.update(cx);
        }).children(top);
      if (pinned) fixed = head.mx(8).mt(-this.pin.push);
      else list.push(head);
      // Keep all three boxes, even at zero height. Folding a whole machine
      // must report a new height too. No estimates for wrapped or task rows.
      const parts = active < 0 ? [rows, [], []] : [rows.slice(0, active), [rows[active]], rows.slice(active + 1)];
      parts.forEach((part, j) => {
        if (j === 1 && active >= 0) at = list.length;
        list.push(v_flex().id(`stats-spaces-${machine ?? ""}-${j}`).flex_none()
          .on_size_change(({ height }, cx) => {
            group.sizes[j] = height / settings().zoom;
            group.body = group.sizes.reduce((a, b) => a + b, 0);
            this.update(cx);
          }).children(part.map(row => row.el)));
      });
    }
    // The logical position stays the same as the header moves. A change to
    // the direct child index alone must never undo a manual scroll.
    const moved = old?.index !== this.pin?.index || old?.push !== this.pin?.push;
    const follow = this.followSelection && moved;
    return { list, fixed, at, position, follow };
  }
}
