// node --test packages/machine-stats/mods/machine-stats/row.test.mjs
// The row in stats-row.js, drawn with stand-ins for "gpui-kit" and "gpui-base" that keep each element's
// children, so a test can read the text a row shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Every element records what it's given: .child, .children, a Popover's .trigger and .content,
// and its colors and text size (.text_color, .bg, .text_size) in `inks`.
// .when(cond, fn) applies fn when cond holds; any other style call returns the element.
// An icon reads as its name in brackets: svg("mods/x/stat-cpu.svg") is "[cpu]".
const ELEMENT = `const el = () => {
  const kids = [], inks = {};
  const self = new Proxy(function () {}, { get: (_t, k) => {
    if (k === "then") return undefined;
    if (k === "kids") return kids;
    if (k === "inks") return inks;
    return (...a) => {
      if (k === "child" || k === "trigger" || k === "content") kids.push(a[0]);
      else if (k === "children") kids.push(...a[0]);
      else if (k === "when" && a[0]) a[1](self);
      else if (k === "text_color" || k === "bg" || k === "text_size") inks[k] = a[0];
      else if (k === "h" || k === "opacity" || k === "id") inks[k] = a[0];
      else if (k === "transition") (inks.transitions ??= {})[a[0]] = a[1];
      return self;
    };
  } });
  return self;
};
const pic = (path) => { const e = el(); e.kids.push("[" + String(path).split("/").pop().replace("stat-", "").replace(".svg", "") + "]"); return e; };`;
const STUBS = {
  "gpui-kit": `${ELEMENT} export const div = el, svg = pic; export class View {}`,
  "gpui-base": `${ELEMENT} export const v_flex = el, h_flex = el, Popover = { new: el };`,
};
const hooks = `const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  if (Object.hasOwn(STUBS, spec)) return { url: "data:text/javascript," + encodeURIComponent(STUBS[spec]), shortCircuit: true };
  return next(spec, ctx);
}`;
register("data:text/javascript," + encodeURIComponent(hooks));

const { statsRow, statsSide, currentStats, mountShown, labelShown, madeUp, STALE_MS } = await import("./stats-row.js");
const { parseSh, parseTypeperf, parseNvidia, windowsStats } = await import("./parse.js");
const TYPEPERF_DRIVES = [
  '"(PDH-CSV 4.0)","\\\\W\\LogicalDisk(C:)\\% Free Space","\\\\W\\LogicalDisk(D:)\\% Free Space","\\\\W\\LogicalDisk(C:)\\Free Megabytes","\\\\W\\LogicalDisk(D:)\\Free Megabytes"',
  '"12/11/2026 17:40:01.994","50","50","500000","500000"',
].join("\r\n");

const texts = (node) => (node == null || node === false ? [] : typeof node === "string" ? [node] : node.kids.flatMap(texts));
// The row itself: a Popover's trigger (its first child), not the card.
const rowTexts = (s) => texts(statsRow(s, {}).kids[0]);
// A theme whose colors are their own names, to read which one an element took.
const THEME = Object.fromEntries(["foreground", "muted", "dim", "border", "hover", "popover", "ansi1", "ansi4", "ansi5", "ansi13"].map((k) => [k, k]));
// A row's columns as drawn: each figure's color and its bar's fill ("" for an empty bar).
const columns = (s) => statsRow(s, THEME).kids[0].kids.map((col) => {
  const [top, bar] = col.kids;
  return { text: top.kids[1].kids[0], ink: top.kids[1].inks.text_color, fill: bar.kids[0]?.inks.bg ?? "" };
});

test("a cut read that kept the disk shows the disk, with dashes for CPU and RAM", () => {
  const s = parseSh('os=mac\nmacmon={"cpu_usage\ndisk=94\n');
  assert.equal(s.disk, 94);
  assert.deepEqual(rowTexts(s), ["[cpu]", "–", "[ram]", "–", "[disk]", "94%"]);
});

test("no figures at all: reading stats…", () => {
  assert.deepEqual(texts(statsRow(parseSh("os=mac\n"), {})), ["reading stats…"]);
  assert.deepEqual(texts(statsRow(null, {})), ["reading stats…"]);
});

test("a failed read says so in the error color, and a first read that is still to come does not", () => {
  const failed = statsRow({ error: "timed out" }, THEME);
  assert.deepEqual([texts(failed), failed.inks.text_color], [["stats unavailable"], "ansi1"]);
  assert.equal(statsRow(null, THEME).inks.text_color, "dim");
});

test("the row: an icon and a figure for CPU, RAM and the disk, and for the GPU when it is read", () => {
  const s = parseSh("os=linux\ncpu=10\nram=20\ndisk=30\n");
  assert.deepEqual(rowTexts(s), ["[cpu]", "10%", "[ram]", "20%", "[disk]", "30%"]);
  assert.deepEqual(rowTexts({ ...s, gpu: 5 }), ["[cpu]", "10%", "[gpu]", "5%", "[ram]", "20%", "[disk]", "30%"]);
});

test("with a GPU the row is two pairs, CPU with GPU and RAM with the disk; without, three columns in a line", () => {
  const s = parseSh("os=linux\ncpu=10\nram=20\ndisk=30\n");
  // Each pair is one child of the row, so a narrow sidebar wraps the second under the first.
  assert.deepEqual(statsRow({ ...s, gpu: 5 }, {}).kids[0].kids.map(texts), [["[cpu]", "10%", "[gpu]", "5%"], ["[ram]", "20%", "[disk]", "30%"]]);
  assert.deepEqual(statsRow(s, {}).kids[0].kids.map(texts), [["[cpu]", "10%"], ["[ram]", "20%"], ["[disk]", "30%"]]);
});

test("power and temperature are the header's, not the row's: nothing without a reading", () => {
  const s = parseSh("os=linux\ncpu=10\nram=20\ndisk=30\n");
  assert.equal(statsSide(s, {}), null);
  assert.equal(statsSide(null, {}), null);
  assert.deepEqual(texts(statsSide({ ...s, watts: 17.6, temp: 35.2 }, {})), ["[power]", "18W", "[temp]", "35°"]);
  assert.deepEqual(texts(statsSide({ ...s, temp: 47 }, {})), ["[temp]", "47°"]);
  assert.deepEqual(texts(statsSide({ ...s, watts: 104.6 }, {})), ["[power]", "105W"]);
  // The row itself has neither.
  assert.deepEqual(rowTexts({ ...s, watts: 17.6, temp: 35.2 }), ["[cpu]", "10%", "[ram]", "20%", "[disk]", "30%"]);
});

test("the figures over the bars are 12 px, power and temperature 11, and the compact form is 10", () => {
  const s = { ...parseSh("os=linux\ncpu=10\nram=20\ndisk=30\n"), watts: 17, temp: 35 };
  const sizes = (compact) => [statsRow(s, {}, { compact }).kids[0].inks.text_size, statsSide(s, {}, { compact }).inks.text_size];
  assert.deepEqual(sizes(false), [12, 11]);
  assert.deepEqual(sizes(true), [10, 10]);
});

test("folding animates the bars and gaps while keeping the icons, figures and detail card", () => {
  const sample = { cpu: 3, gpu: 15, ram: 70, disk: 90 };
  const draw = hideBars => statsRow(sample, THEME, { hideBars });
  const full = draw(false), folded = draw(true);
  assert.deepEqual(texts(folded), texts(full));
  const bars = row => row.kids[0].kids.flatMap(pair => pair.kids.map(col => col.kids[1].inks));
  const compact = bars(folded);
  assert.equal(new Set(compact.map(b => b.id)).size, 4);
  bars(full).forEach((b, i) => {
    assert.equal(b.id, compact[i].id);
    assert.deepEqual([b.h, b.opacity, compact[i].h, compact[i].opacity], [5, 1, 0, 0]);
    assert.deepEqual(b.transitions, compact[i].transitions);
    assert.ok(b.transitions.height.duration > 0);
    assert.deepEqual(b.transitions.height, b.transitions.opacity);
  });
});

test("a figure is plain ink until it is high; the bar has the color, and both turn together", () => {
  const s = (cpu, ram, disk) => ({ os: "linux", cpu, ram, disk });
  // A load: blue bar, then both magenta from 70% and bright magenta from 85%, by the figure as drawn.
  assert.deepEqual(columns(s(10, 69.4, 30)).slice(0, 2), [
    { text: "10%", ink: "foreground", fill: "ansi4" }, { text: "69%", ink: "foreground", fill: "ansi4" }]);
  assert.deepEqual(columns(s(69.5, 84.6, 30)).slice(0, 2), [
    { text: "70%", ink: "ansi5", fill: "ansi5" }, { text: "85%", ink: "ansi13", fill: "ansi13" }]);
  // A disk: a neutral bar, and no color before 85% (and the second one from 95%).
  assert.deepEqual(columns(s(1, 1, 84))[2], { text: "84%", ink: "foreground", fill: "muted" });
  assert.deepEqual(columns(s(1, 1, 85))[2], { text: "85%", ink: "ansi5", fill: "ansi5" });
  assert.deepEqual(columns(s(1, 1, 95))[2], { text: "95%", ink: "ansi13", fill: "ansi13" });
  // No figure: a dash and an empty bar. Nothing at all: no fill to draw.
  assert.deepEqual(columns(s(null, 0, 50)).slice(0, 2), [
    { text: "–", ink: "foreground", fill: "" }, { text: "0%", ink: "foreground", fill: "" }]);
  // A failed read's last figures are dim, high or not.
  assert.deepEqual(columns({ ...s(90, 10, 99), error: "timed out" }).map((c) => [c.ink, c.fill]), [["dim", "dim"], ["dim", "dim"], ["dim", "dim"]]);
});

test("currentStats: a sample with no stamp or an old one isn't current", () => {
  const now = 10_000_000;
  const value = { machines: { "": { cpu: 1, at: now - 1000 }, old: { cpu: 2, at: now - STALE_MS }, saved: { cpu: 3 } } };
  assert.equal(currentStats(value, null, now).cpu, 1);
  assert.equal(currentStats(value, "old", now), null);
  assert.equal(currentStats(value, "saved", now), null);
  assert.equal(currentStats(value, "gone", now), null);
  assert.equal(currentStats(undefined, null, now), null);
});

// A made-up name is one of alias.js's folder names ("Clients", "Lab"), with a number when they run out.
const MADE = "[A-Z][A-Za-z]*(?: \\d+)?";
// The parts of a path as drawn, to compare whole names with: "~/Lab/Tools" -> ["~", "Lab", "Tools"].
const drawn = (shown) => shown.split("/").filter(Boolean);

test("while names are hidden, the card titles a remote machine \"Remote\" and draws no name of a mount", () => {
  const s = parseSh([
    "os=linux", "cpu=10", "ram=20", "disk=30",
    "vol=104857600|52428800|SSD|/",
    "vol=1920000000|1590000000|HDD|/home/alice/Storage/blue",
    "vol=1920000000|1590000000|HDD|/mnt/client-name",
  ].join("\n"));
  // The texts the card draws, one each.
  const card = (namesHidden) => texts(statsRow(s, {}, { machine: "qz-machine", namesHidden }).kids[1]);
  assert.ok(card(false).includes("qz-machine"));
  assert.ok(card(false).includes("/home/alice/Storage/blue"));
  assert.ok(card(false).includes("/mnt/client-name"));
  const hidden = card(true);
  assert.ok(hidden.includes("Remote") && !hidden.includes("qz-machine"));
  assert.ok(hidden.some((x) => new RegExp(`^~/${MADE}/${MADE}$`).test(x)), "the home mount");
  assert.ok(hidden.some((x) => new RegExp(`^/mnt/${MADE}$`).test(x)), "the /mnt mount");
  for (const name of ["alice", "Storage", "blue", "client-name"]) assert.ok(!hidden.some((x) => drawn(x).includes(name)), name);
});

test("mountShown: what names no one stays, and every other part of the path is made up", () => {
  const shown = (mount) => mountShown(mount, true);
  // Nothing to hide: the root, a drive's letter, a folder every Unix has, a home folder as "~".
  for (const [mount, as] of [["/", "/"], ["C:", "C:"], ["d:", "d:"], ["/home", "/home"], ["/mnt", "/mnt"], ["/media", "/media"],
    ["/home/alice", "~"], ["/Users/alice", "~"], ["/Users/alice/", "~"]]) assert.equal(shown(mount), as, mount);
  // Each real path, and what it is drawn as: what stays of it, then one made-up name for each name it holds.
  const real = [
    ["/home/alice/Storage/blue", "~", ["alice", "Storage", "blue"], 2],
    ["/Users/alice/data", "~", ["alice", "data"], 1],
    ["/mnt/client-name", "/mnt", ["client-name"], 1],
    ["/srv/users/alice/Storage", "/srv", ["users", "alice", "Storage"], 3],
    ["/var/lib/client-db", "/var", ["lib", "client-db"], 2],
    ["/opt/alice tools/inner", "/opt", ["alice tools", "inner"], 2],
    ["/Volumes/Alice Backup", "/Volumes", ["Alice Backup"], 1],
    ["/Volumes/Alice Backup/sub", "/Volumes", ["Alice Backup", "sub"], 2],
    // A first folder that isn't standard can be anyone's name.
    ["/acme", "", ["acme"], 1],
    ["/homework/inner", "", ["homework", "inner"], 2],
    ["/mediaplayer", "", ["mediaplayer"], 1],
    // A removable disk: "/media/<account>/<label>" loses the account, and the label is made up.
    ["/media/alice/AliceUSB", "/media", ["alice", "AliceUSB"], 1],
    ["/media/alice/AliceUSB/deep", "/media", ["alice", "AliceUSB", "deep"], 2],
    ["/media/usb-stick", "/media", ["usb-stick"], 1],
    ["/run/media/alice/AliceUSB", "/run/media", ["alice", "AliceUSB"], 1],
    ["/run/media/alice/AliceUSB/deep", "/run/media", ["alice", "AliceUSB", "deep"], 2],
    ["/run/media/usb-stick", "/run/media", ["usb-stick"], 1],
  ];
  for (const [mount, stays, names, made] of real) {
    const as = shown(mount);
    assert.match(as, new RegExp(`^${stays}${`/${MADE}`.repeat(made)}$`), `${mount} drawn as ${as}`);
    for (const name of names) assert.ok(!drawn(as).includes(name), `${mount}: "${name}" in ${as}`);
    assert.equal(shown(mount), as, "the same each time");
    assert.equal(mountShown(mount, false), mount, "and itself with names shown");
  }
  // Whatever it is, what isn't a path or a drive letter isn't drawn as it is.
  assert.match(shown("HarddiskVolume5"), new RegExp(`^${MADE}$`));
  assert.equal(labelShown("Alice's data", false), "Alice's data");
  assert.match(labelShown("Alice's data", true), new RegExp(`^${MADE}$`));
  assert.equal(labelShown(null, true), null);
});

test("one card's made-up names: a name is the same wherever it comes, and two names are never the same", () => {
  const fake = madeUp();
  // More names than alias.js has folders: none repeats.
  const names = Array.from({ length: 60 }, (_, i) => `disk-${i}`);
  const made = names.map(fake);
  assert.equal(new Set(made).size, names.length);
  assert.deepEqual(names.map(fake), made, "asked again, the same ones");
  // Two folders can differ by a capital only.
  assert.notEqual(fake("Data"), fake("data"));
  // Two disks under one folder read as two disks, and share that folder's made-up name.
  const disks = ["/mnt/storage/blue", "/mnt/storage/red"].map((m) => mountShown(m, true, fake));
  assert.notEqual(disks[0], disks[1]);
  assert.equal(disks[0].split("/")[2], disks[1].split("/")[2]);
  // A label that is a path's name gets that name's made-up one.
  assert.equal(labelShown("blue", true, fake), disks[0].split("/")[3]);
  // What is dropped tells nothing apart: two accounts' home folders are both "~".
  assert.equal(mountShown("/home/alice", true, fake), mountShown("/home/bob", true, fake));
});

test("a made-up name is never the name itself, nor no name at all", () => {
  // alias.js has forty folder names and gives each real name one of them: for some names, itself.
  // "Hardware" is one (a folder of alias.js that alias.js gives "Hardware").
  const itself = ["Hardware", "hardware", " HARDWARE "];
  for (const name of itself) {
    const shown = mountShown(`/mnt/${name}`, true);
    assert.match(shown, new RegExp(`^/mnt/${MADE}$`));
    assert.notEqual(shown.slice(5).toLowerCase(), "hardware", `${JSON.stringify(name)} drawn as ${shown}`);
  }
  assert.notEqual(labelShown("Hardware", true).toLowerCase(), "hardware");
  // A name of spaces gets a name too, and two of them two names.
  const fake = madeUp();
  const spaces = [mountShown("/mnt/ ", true, fake), mountShown("/mnt/  ", true, fake)];
  for (const shown of spaces) assert.match(shown, new RegExp(`^/mnt/${MADE}$`));
  assert.notEqual(spaces[0], spaces[1]);
});

test("while names are hidden, disks under different names read differently on a card", () => {
  // Thirty disks under /mnt: without one set of names for the card, some would share a made-up one.
  const vols = Array.from({ length: 30 }, (_, i) => `vol=1000|500|SSD|/mnt/client-${i}`);
  const s = parseSh(["os=linux", "cpu=10", "ram=20", "disk=30", "vol=1000|500|SSD|/", ...vols].join("\n"));
  const mounts = texts(statsRow(s, {}, { machine: "qz-machine", namesHidden: true }).kids[1]).filter((x) => x.startsWith("/mnt/"));
  assert.equal(mounts.length, 30);
  assert.equal(new Set(mounts).size, 30);
  assert.ok(mounts.every((x) => new RegExp(`^/mnt/${MADE}$`).test(x)));
});

test("while names are hidden, a Windows drive's label is a made-up one", () => {
  const s = windowsStats(parseTypeperf(TYPEPERF_DRIVES, "C:"), parseNvidia(""), { drive: "C:", ramTotal: 1, kinds: {}, labels: { "D:": "Alice" } });
  const card = (namesHidden) => texts(statsRow(s, {}, { machine: "pc", namesHidden }).kids[1]).join(" ");
  assert.match(card(false), /Alice/);
  assert.doesNotMatch(card(true), /Alice/);
  assert.match(card(true), /D:/);
});

test("the card gives the row's disk figure to the system disk only", () => {
  const s = parseSh(["os=linux", "cpu=10", "ram=20", "disk=90", "vol=1000|500|SSD|/data"].join("\n"));
  const card = texts(statsRow(s, {}, { machine: "box" }).kids[1]).join(" ");
  assert.match(card, /\/data/);
  assert.match(card, /50%/);
  assert.doesNotMatch(card, /90%/);
});

test("the row stays compact and only the card lists the devices", () => {
  for (const count of [1, 2, 8, 16]) {
    const rows = Array.from({ length: count }, (_, i) =>
      `nvcard=${i ? 50 : "N/A"},40,20,${i ? "Model A" : "Model B"},300,15,8192,${i}`);
    const s = parseSh("os=linux\ncpu=3\n" + rows.join("\n"));
    const [row, card] = statsRow(s, THEME).kids.map(texts);
    assert.ok(!row.some((v) => v.includes("GiB") || v.includes("GPU ×")));
    assert.equal(card.filter((v) => /^#\d+$/.test(v)).length, count > 1 ? count : 0);
    if (count > 1) {
      assert.ok(row.includes("50%"));
      assert.ok(card.includes("Model A") && card.includes("Model B"));
      assert.ok(card.includes(`Avg ${count - 1}/${count} 50%`));
      assert.ok(card.includes("<0.1 / 8.0"));
    }
  }
});

test("a failed read dims per-GPU temperature and power without dimming their headings", () => {
  const sample = parseSh("os=linux\ncpu=3\nnvcard=0,41,21,X,300,10,8192,0\nnvcard=80,72,204,Y,900,4096,8192,1");
  for (const error of [null, "timed out"]) {
    const colors = new Map();
    function visit(node) {
      for (const child of node?.kids ?? []) {
        if (typeof child === "string") colors.set(child, node.inks.text_color);
        else visit(child);
      }
    }
    visit(statsRow({ ...sample, error }, THEME).kids[1]);
    for (const text of ["41°", "21 W", "72°", "204 W"]) assert.equal(colors.get(text), error ? "dim" : "muted", text);
    assert.equal(colors.get("°C"), "muted");
  }
});
