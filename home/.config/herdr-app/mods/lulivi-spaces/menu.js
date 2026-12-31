// The sidebar's right-click menus, opened as a popup with props { menu, target, keys }:
//   "space":  Herdr's space actions, opening the project in an editor, starting and stopping its
//             containers, and moving it between folders. target { id, git, nested, kids,
//             open: { path, dir, on } | null, stacks: [stack + { acting }], on, local }
//   "folder": new space here, new subfolder, rename, move into another folder or out, remove. target { id }
//   "root":   new folder, new space, on target { machine? } (else the shown space's machine).
// Folders are per machine: a space moves only among its own machine's folders.
// ↑/↓ move, Enter runs, Esc closes. Drawn like Herdr's own menu.
// In a space's menu the folders are under "Move to", which a click, Enter or → opens in place. ← closes it.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, spaces, shared, setShared, window } from "herdr";
import * as C from "./controls.js";
import { formatShortcut } from "./shortcut.js";
import { applyStyle, quickChoices, removeImport, styleFor } from "./appearance.js";
import { customMark, ink, spaceTile } from "./marks.js";
import { PALETTE, lettersOn, markFill } from "./colors.js";
import * as model from "./model.js";
import * as opening from "./open.js";
import * as external from "./external-apps.js";
import * as stacks from "./stacks.js";
import * as names from "./names.js";

const MOD = "lulivi-spaces";
// Herdr's icons, and this mod's one own.
const OWN = new Set(["open", "play", "stop", "globe"]);
const icon = (name) => (OWN.has(name) ? `mods/${MOD}/${name}.svg` : `mods/workspace-chrome/${name}.svg`);
const ROW = 31;
// The key of the row "Move to". No folder's id is this.
const MOVE = "move-to";
const MAX_HEIGHT = 560;
// More folders than this to move to, and their list scrolls.
const MANY = 7;
// How far the rows under "Move to" are set in: as far as the sidebar sets in a folder's rows (INDENT in main.js).
const INDENT = 14;

// Module memory is shared by the sidebar and its popups. The sidebar starts the lookup, and
// the popup captures that promise in init. A later right-click gets its own lookup.
let lastMenu = 0;
let adminerLookup;
export function openMenu(kind, target, keys) {
  const menuId = ++lastMenu;
  const projects = stacks.enabled() && target.local ? (target.stacks ?? []).filter(s => s.kind === "ddev" && s.state === "running") : [];
  adminerLookup = projects.length ? Promise.all(projects.map(async s => [s.id, await stacks.adminerUrl(s)])) : null;
  openOverlay({ mod: MOD, kind: "popup", width: 236, height: MAX_HEIGHT, props: { menu: kind, menuId, target, keys } });
}

export function naming(p) {
  openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 208, props: { naming: p } });
}

// The key bound to a command (or to it for this space, `name:id`), for the hint on the right,
// written as Herdr's menus write it.
function shortcut(name, id) {
  const bound = keys().find((b) => b.section === "global" && (b.action === name || (id && b.action === `${name}:${id}`)))?.keys;
  return formatShortcut(bound, window()?.platform === "macos");
}

function change(fn) {
  const m = model.load();
  fn(m);
  model.save(m);
}

// Rows: { label, icon, act, hint?, rule? (a line above), many? (one of a list that may be long),
// quick? (a row of recent colors or icons), fold? (it opens the rows under it, `open` says whether they
// show), inside? (one of those rows) }
// and { section } (a heading, not a choice). `moving`: "Move to" is open.
function rows(p, apps, adminer, moving) {
  const tg = p.target ?? {};
  const m = model.load();
  const worktree = (action, size) => () => openOverlay({ mod: "worktree", kind: "dialog", ...size, props: { space: tg.id, action } });
  const target = { id: tg.id, folder: p.menu === "folder", nested: Boolean(tg.nested) };
  const appearance = () => [
    { label: "Color & icon…", icon: "layers",
      act: () => openOverlay({ mod: MOD, kind: "dialog", width: 400, height: 546, props: { appearance: target } }) },
    ...["color", "icon"].map(field => ({
      key: "quick-" + field, quick: field, items: quickChoices(field), target,
      act: value => applyStyle(target, { [field]: value }),
    })),
  ];
  const small = { width: 440, height: 260 };
  // Hide names: what the rows say; their acts use the real ones.
  const fake = names.hidden() ? names.folderNames(model.folders(m)) : null;
  // A folder as the lists name it: with the folders it is in ("Work / Clients").
  const shown = (id) => model.path(m, id, (g) => fake?.get(g.id) ?? g.name);
  if (p.menu === "space") {
    const at = model.folderOf(m, tg.id);
    const opts = { kids: tg.kids ?? [], keys: p.keys ?? {} };
    const move = (dest) => () => change((m) => model.file(m, tg.id, dest, opts));
    const actions = tg.open ? external.choices(apps, tg.open, { reveal: false }) : [];
    return [
      { label: "Rename…", icon: "square-pen", hint: shortcut("space.rename", tg.id), act: () => run("space.rename", { id: tg.id }) },
      ...(tg.git ? [
        { label: "New worktree…", icon: "git-branch", act: worktree("new", small) },
        { label: "Open worktree…", icon: "git-branch", act: worktree("open", { width: 560, height: 480 }) },
      ] : []),
      ...(tg.git === "linked" ? [{ label: "Remove worktree…", icon: "git-branch", act: worktree("remove", small) }] : []),
      ...appearance(),
      ...actions.map(({ id, label }, i) => ({
        label, icon: "open", rule: i === 0, act: () => opening.request({ app: id, ...tg.open }),
      })),
      // Keep browser links beside the particular project whose URLs they open.
      ...(stacks.enabled() ? tg.stacks ?? [] : []).flatMap((s, i) => {
        const up = s.state !== "stopped";
        const name = names.stack(s);
        const act = (op) => () => stacks.request({ op, on: tg.on ?? null, stacks: [s] });
        const links = [];
        if (tg.local && s.kind === "ddev" && up) {
          links.push(["Open site", s.url]);
          if (s.state === "running") links.push(["Open Mailpit", s.mailpit], ["Open Adminer", adminer?.get(s.id)]);
        }
        return [
          { key: s.id, label: `${up ? "Stop" : "Start"} ${name}`, icon: up ? "stop" : "play", rule: i === 0, hint: s.acting ?? "", act: s.acting ? () => {} : act(up ? "stop" : "start") },
          ...links.filter(([, url]) => stacks.webUrl(url)).map(([label, url]) => ({
            key: `${s.id}/${label}`, label, icon: "globe", hint: label === "Open site" && !names.hidden() ? url.replace(/^https?:\/\//i, "") : "",
            act: () => stacks.request({ op: "site", on: tg.on ?? null, url }),
          })),
        ];
      }),
      // A worktree space drawn under its repo's goes where that one goes.
      ...(tg.nested ? [] : [
        { key: MOVE, label: "Move to", icon: "folder", rule: true, fold: true, open: Boolean(moving) },
        ...(moving ? [
          ...model.foldersOn(m, model.machineOf(tg.id)).filter((f) => f.id !== at?.id).map((f) => ({ key: f.id, label: shown(f.id), icon: "folder", many: true, act: move({ folder: f.id }) })),
          // Out of a subfolder: into the folder holding it.
          ...(at ? [{ label: "Out of folder", icon: "minus", act: move(model.parentOf(m, at.id) ? { folder: model.parentOf(m, at.id) } : { folder: null, after: at.id }) }] : []),
          { label: "New folder…", icon: "folder-plus", act: () => naming({ title: "New folder", around: tg.id, ...opts }) },
        ].map((r) => ({ ...r, inside: true })) : []),
      ]),
      { label: "Close…", icon: "x", rule: true, hint: shortcut("space.close", tg.id), act: () => run("space.close", { id: tg.id }) },
      ...(apps?.settingsInstalled ? [{ label: "Configure external apps…", icon: "settings", rule: true,
        act: () => run("mod.open", { name: "powertools-settings" }) }] : []),
    ];
  }
  if (p.menu === "folder") {
    const f = model.folder(m, tg.id);
    if (!f) return [];
    const up = model.parentOf(m, f.id);
    let outer = f.id; // the top-level folder it is in, for Top level: right after that one
    while (model.parentOf(m, outer)) outer = model.parentOf(m, outer);
    const moveTo = (dest) => () => change((m) => model.moveFolder(m, f.id, dest));
    // Any folder of its machine but itself, one inside it, and the one it is in now.
    const targets = model.foldersOn(m, f.on).filter((g) => g.id !== up && !model.within(m, g.id, f.id));
    const holds = f.spaces.length > 0 || model.subfolders(m, f.id).length > 0;
    return [
      { label: "New space here", icon: "plus", act: () => setShared(model.CREATE, { folder: f.id, at: Date.now() }) },
      { label: "New subfolder…", icon: "folder-plus", act: () => naming({ title: "New subfolder", parent: f.id, on: f.on }) },
      { label: "Rename…", icon: "square-pen", act: () => naming({ title: "Rename folder", folder: f.id, value: f.name }) },
      ...appearance(),
      ...(targets.length || up ? [{ section: "Move to", rule: true }] : []),
      ...targets.map((g) => ({ key: g.id, label: shown(g.id), icon: "folder", many: true, act: moveTo({ into: g.id }) })),
      ...(up ? [{ label: "Top level", icon: "minus", act: moveTo({ after: outer }) }] : []),
      { label: "Remove folder", icon: "x", rule: true, hint: holds ? "contents stay" : "", remove: true, target, act: () => {
        change((m) => model.removeFolder(m, f.id));
        const styles = { ...shared("space.folders.styles") };
        if (styles[f.id]) {
          delete styles[f.id];
          setShared("space.folders.styles", styles);
        }
      } },
    ];
  }
  const on = tg.machine !== undefined ? tg.machine : spaces().find((s) => s.active)?.machine ?? null;
  return [
    { label: "New folder…", icon: "folder-plus", hint: names.machine(on) ?? "", act: () => naming({ title: on ? `New folder on ${names.machine(on)}` : "New folder", on }) },
    { label: "New space", icon: "plus", hint: shortcut("space.new"), act: () => run("space.new", { machine: on ?? "" }) },
  ];
}

// Whether the rows are too tall for the menu, also with a long folder list at MANY rows.
function tooTall(list) {
  const tall = list.reduce((h, r) => h + (r.rule ? 9 : 0) + (r.section ? 24 : ROW), 10);
  return tall - Math.max(0, list.filter((r) => r.many).length - MANY) * ROW > MAX_HEIGHT;
}

export default class Menu {
  init(cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.scroll = ScrollHandle.new();
    const p = props();
    const lookup = p?.menuId === lastMenu && adminerLookup;
    if (lookup) cx.spawn(async cx => {
      const urls = await lookup;
      if (!stacks.enabled()) return;
      this.adminer = new Map(urls);
      cx.notify();
    });
    if (p?.menu === "space" && p.target?.open && !p.target.on) cx.spawn(async (cx) => {
      this.apps = await external.load(p.target.on);
      cx.notify();
    });
  }

  close() {
    return removeImport(this.replaced);
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const list = rows(p, this.apps, this.adminer, this.moving);
    const choices = list.filter((r) => r.act || r.fold);
    const at = Math.max(0, choices.findIndex(r => (r.key ?? r.label) === this.selected));
    const active = choices[at];
    const column = this.column ?? 0;
    // Opens or closes "Move to". The menu stays, with the keyboard on that row.
    const fold = (open) => {
      this.moving = open;
      this.selected = MOVE;
      this.column = 0;
      if (!open) return;
      // From the top again: the old handle still has the place an earlier opening was scrolled to.
      this.scroll = ScrollHandle.new();
      const next = rows(p, this.apps, this.adminer, true);
      if (!tooTall(next)) return;
      // All rows scroll together then: bring those that opened into view, as many as fit under "Move to".
      const fit = Math.floor((MAX_HEIGHT - 10) / ROW) - 1;
      this.scroll.scroll_to_item(next.findIndex((r) => r.fold) + Math.min(fit, next.filter((r) => r.inside).length));
    };
    const choose = (row, index = column) => {
      if (row.fold) fold(!row.open);
      else if (row.quick || row.remove) {
        const old = styleFor(row.target).icon;
        if (row.remove || row.quick === "icon") this.replaced = old;
        row.act(row.items?.[index]);
        closeOverlay(p.overlay);
      } else {
        closeOverlay(p.overlay);
        row.act();
      }
    };
    const quickRow = row => {
      const { color, icon: symbol } = styleFor(row.target);
      const folder = row.target.folder;
      const fill = folder && !color ? t.muted : markFill(t, color, !folder && lettersOn());
      const colors = row.quick === "color";
      return h_flex().h(ROW).flex_none().items_center().justify_between().px(5)
        .children(row.items.map((item, j) => {
          const selected = (colors ? color : symbol) === item;
          const bg = colors ? markFill(t, item, !folder && lettersOn()) : fill;
          // The tiles of "Color & icon" (appearance.js): a chosen icon has the accent border and a background,
          // and with the keyboard on it another border. A chosen color has a check.
          const chosen = selected && !colors, keyboard = active === row && column === j;
          return h_flex().id(row.key + j).size(28).rounded(7).items_center().justify_center()
            .border_1().border_color(keyboard ? (chosen ? t.foreground : t.accent) : chosen ? t.accent : "#00000000")
            .when(chosen, el => el.bg(t.selected))
            .cursor_pointer().hover(s => s.bg(t.hover)).tooltip(colors ? PALETTE.find(([key]) => key === item)?.[1] ?? item : item)
            .on_click(() => choose(row, j))
            .child(colors ? h_flex().size(17).rounded(5).bg(bg).items_center().justify_center()
              .when(selected, el => el.child(svg(icon("check")).size(12).text_color(ink(bg))))
              : folder ? customMark(item, fill, 16) : spaceTile(item, fill));
        }));
    };
    const draw = (r, i) => r.quick ? quickRow(r) :
      v_flex()
        .flex_none()
        .when(Boolean(r.rule), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(r.section
          ? div().px(8).pt(3).pb(4).text_size(11).text_color(t.dim).child(r.section)
          : h_flex()
            .id(`mi-${i}`)
            .h(ROW)
            .pl(r.inside ? 8 + INDENT : 8)
            .pr(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(choices[at] === r, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { choose(r); cx.notify(); })
            .child(svg(icon(r.icon)).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child(r.label))
            .child(r.fold ? C.chevron(t, r.open) : div().max_w(112).truncate().text_size(11).text_color(t.dim).child(r.hint ?? "")));
    // Keep the root content-sized. Usually only the folder list needs to scroll. Several
    // projects with services can fill the menu on their own, so scroll all rows together then.
    const first = list.findIndex((r) => r.many);
    const many = list.filter((r) => r.many);
    const long = tooTall(list);
    let parts;
    if (long) {
      parts = [v_flex().id("mi-list").h(MAX_HEIGHT - 10).track_scroll(this.scroll).overflow_y_scrollbar().children(list.map(draw))];
    } else if (many.length > MANY) {
      parts = [
        ...list.slice(0, first).map(draw),
        v_flex().id("mi-folders").flex_none().h(MANY * ROW).track_scroll(this.scroll).overflow_y_scrollbar().children(many.map((r, j) => draw(r, first + j))),
        ...list.slice(first + many.length).map((r, j) => draw(r, first + many.length + j)),
      ];
    } else {
      parts = list.map(draw);
    }
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down" || e.key === "up") {
          const next = choices[(at + (e.key === "down" ? 1 : -1) + choices.length) % choices.length];
          this.selected = next?.key ?? next?.label;
          if (!next?.quick) this.column = 0;
          if (long) this.scroll.scroll_to_item(list.indexOf(next));
          else if (next?.many && many.length > MANY) this.scroll.scroll_to_item(many.indexOf(next));
        } else if (active?.quick && (e.key === "left" || e.key === "right")) {
          const n = active.items.length;
          this.column = (column + (e.key === "right" ? 1 : n - 1)) % n;
        } else if (e.key === "right" && active?.fold) {
          if (!active.open) fold(true);
        } else if (e.key === "left" && (active?.open || active?.inside)) {
          fold(false);
        } else if (e.key === "enter") {
          // Held down, it would open and close "Move to" over and over.
          if (active && !(active.fold && e.is_held)) choose(active);
        } else if (e.key === "escape") {
          closeOverlay(p.overlay);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(parts);
  }
}
