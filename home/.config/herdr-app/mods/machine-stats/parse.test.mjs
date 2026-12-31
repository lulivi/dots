// node --test packages/machine-stats/mods/machine-stats/parse.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SH, NVIDIA_ARGS, WIN_ONCE, WIN_EXTRA, EXTRA_PARTS, TYPEPERF_TAIL, WIN_COUNTERS, winCounters, osFromUname, parseSh, parseWinOnce, parseTypeperf, parseNvidia, windowsStats, parts, shownKey,
} from "./parse.js";

test("osFromUname", () => {
  assert.equal(osFromUname("Darwin\n"), "mac");
  assert.equal(osFromUname("Linux"), "linux");
  assert.equal(osFromUname("MINGW64_NT-10.0-26100"), "windows");
  assert.equal(osFromUname("MSYS_NT-10.0"), "windows");
  assert.equal(osFromUname(""), null);
  assert.equal(osFromUname(undefined), null);
});

test("parts sums what there is and says what it counts", () => {
  assert.deepEqual(parts(60, 25), [85, "CPU+GPU"]);
  assert.deepEqual(parts(null, 25), [25, "GPU"]);
  assert.deepEqual(parts(18, null), [18, "CPU"]);
  assert.deepEqual(parts(null, null), [null, null]);
});

test("macOS with macmon", () => {
  const macmon = JSON.stringify({
    cpu_usage_pct: 0.54, gpu_usage: [444, 0.03], memory: { ram_total: 16e9, ram_usage: 12e9 },
    temp: { cpu_temp_avg: 48.8, gpu_temp_avg: 45 }, sys_power: 24.05, all_power: 3.56, cpu_power: 2.57, gpu_power: 0.03,
  });
  const s = parseSh(`os=mac\nmacmon=${macmon}\ndisk=94\n`);
  assert.equal(s.os, "mac");
  assert.equal(Math.round(s.cpu), 54);
  assert.equal(Math.round(s.gpu), 3);
  assert.equal(s.ram, 75);
  assert.equal(s.disk, 94);
  assert.deepEqual([s.temp, s.tempFrom], [48.8, "CPU"]);
  assert.deepEqual([s.watts, s.wattsFrom], [24.05, "system"]);
  assert.deepEqual([s.cpuW, s.gpuW], [2.57, 0.03]);
});

test("macOS without macmon: no temperature or power", () => {
  const s = parseSh("os=mac\ncpu=27\ngpu=4\nram=80.1\ndisk=94\n");
  assert.deepEqual([s.cpu, s.gpu, s.ram, s.disk], [27, 4, 80.1, 94]);
  assert.equal(s.temp, null);
  assert.equal(s.watts, null);
});

test("macOS with a cut macmon line keeps the rest", () => {
  const s = parseSh('os=mac\nmacmon={"cpu_usage\ndisk=94\n');
  assert.equal(s.disk, 94);
  assert.equal(s.cpu, null);
});

test("Linux with RAPL and an NVIDIA GPU", () => {
  const s = parseSh("os=linux\ncpu=12.5\ncpu_power=14.2\nram=40\ncpu_temp=51.0\nzone_temp=45.0\ndisk=60\ngpu=9\ngpu_temp=42\ngpu_power=26.9\n");
  assert.deepEqual([s.cpu, s.gpu, s.ram, s.disk], [12.5, 9, 40, 60]);
  assert.deepEqual([s.temp, s.tempFrom], [51, "CPU"]);
  assert.equal(s.wattsFrom, "CPU+GPU");
  assert.equal(Math.round(s.watts * 10) / 10, 41.1);
});

test("the script reads Linux CPU power only when the counter is readable as is: no sudo", () => {
  assert.doesNotMatch(SH, /sudo/);
  assert.match(SH, /\[ -r "\$rapl" \] && cat "\$rapl"/);
  assert.equal("raplLocked" in parseSh("os=linux\nrapl_locked=1\n"), false);
});

test("Linux with nothing but /proc and df", () => {
  const s = parseSh("os=linux\ncpu=3\nram=20\ndisk=50\n");
  assert.deepEqual([s.gpu, s.temp, s.watts], [null, null, null]);
});

test("the sh script never uses shell arithmetic (it ends the script on an empty read)", () => {
  assert.ok(!SH.includes("$(("), "use awk for numbers read from files");
});

test("an empty or missing sensor file prints nothing and the script goes on", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ms-"));
  try {
    writeFileSync(join(dir, "empty"), "");
    writeFileSync(join(dir, "temp"), "47000\n");
    const milli = SH.match(/^milli\(\) \{.*\}$/m)[0];
    const out = execFileSync("sh", ["-c", `${milli}\nmilli a "$1"; milli b "$2"; milli c "$3"; echo done=1`, "sh",
      join(dir, "empty"), join(dir, "missing"), join(dir, "temp")]).toString();
    assert.equal(out, "c=47.0\ndone=1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a suspended NVIDIA GPU is left asleep: nvidia-smi isn't run", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ms-"));
  try {
    // Not every sh takes a function name with a hyphen (dash doesn't).
    const nv = SH.match(/^nv\(\) \{\n[\s\S]*?\n\}$/m)[0].replaceAll("nvidia-smi", "mockgpu")
      .replace("/sys/bus/pci/drivers/nvidia", '"$1"');
    assert.ok(nv.includes('"$1"/*/power/runtime_status'), "the test reads its own folder, not /sys");
    const read = (...states) => {
      const gpus = mkdtempSync(join(dir, "gpus-"));
      states.forEach((state, i) => {
        mkdirSync(join(gpus, `gpu${i}`, "power"), { recursive: true });
        writeFileSync(join(gpus, `gpu${i}`, "power", "runtime_status"), `${state}\n`);
      });
      const smi = "mockgpu() { echo '12, 45, 20.5, Some GPU, 300, 100, 8192, 0'; }";
      return execFileSync("sh", ["-c", `${smi}\n${nv}\nnv "$1"; echo done=1`, "sh", gpus]).toString();
    };
    assert.equal(read("suspended"), "done=1\n");
    assert.match(read("active"), /^nvcard=12, .*\ndone=1\n$/);
    assert.match(read(), /^nvcard=12, /, "no runtime_status to read: asked as before");
    assert.equal(read("active", "suspended"), "done=1\n", "one of several asleep: none is read");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Linux CPU sums print as whole numbers past 2^31 (mawk would print 1.23457e+10)", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ms-"));
  try {
    const stat = join(dir, "stat");
    writeFileSync(stat, "cpu  9000000000 0 3000000000 345678912 100 0 5 0 0 0\ncpu0 1 2 3 4\n");
    const cpus = SH.match(/^ *cpus\(\) \{.*\}$/m)[0].replaceAll("/proc/stat", '"$1"');
    const out = execFileSync("sh", ["-c", `${cpus}\ncpus "$1"`, "sh", stat]).toString();
    assert.equal(out, "cpu 12345679017 345679012\ncpu0 10 4\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WIN_ONCE stops on a failed CIM query, so the call exits nonzero and is asked again", () => {
  assert.match(WIN_ONCE, /Get-CimInstance Win32_ComputerSystem -ErrorAction Stop/);
});

test("the Storage module and the card's other extras are in WIN_EXTRA, not WIN_ONCE", () => {
  for (const c of ["Get-PhysicalDisk", "Get-Partition", "Get-Volume", "Win32_Processor", "Win32_PageFileUsage"]) {
    assert.ok(!WIN_ONCE.includes(c), c);
    assert.ok(WIN_EXTRA.includes(c), c);
  }
});

test("parseWinOnce", () => {
  assert.deepEqual(
    parseWinOnce("drive=c:\r\nram_total=68634124288\r\ncpu_name=Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz\r\ndisk_kind=SSD\r\nswap_total_mb=9728\r\n"),
    { drive: "C:", ramTotal: 68634124288, cpuName: "Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz", diskKind: "SSD", swapTotal: 9728 * 2 ** 20, kinds: {}, labels: {}, sizes: {}, got: [], counters: null, seen: null });
  // A disk Windows can't classify, and no page file: no kind, no swap.
  assert.deepEqual(parseWinOnce("drive=C:\r\nram_total=1\r\ndisk_kind=Unspecified\r\nswap_total_mb=\r\n"),
    { drive: "C:", ramTotal: 1, cpuName: null, diskKind: null, swapTotal: null, kinds: {}, labels: {}, sizes: {}, got: [], counters: null, seen: null });
  assert.deepEqual(parseWinOnce(""), { drive: null, ramTotal: null, cpuName: null, diskKind: null, swapTotal: null, kinds: {}, labels: {}, sizes: {}, got: [], counters: null, seen: null });
  // Each lettered drive's kind and label; an unnamed volume and an unknown kind are left out.
  const o = parseWinOnce("drive=C:\r\nram_total=1\r\nkind_C=SSD\r\nkind_d=HDD\r\nkind_E=Unspecified\r\nlabel_C=\r\nlabel_D=Backup\r\n");
  assert.deepEqual([o.kinds, o.labels], [{ "C:": "SSD", "D:": "HDD" }, { "D:": "Backup" }]);
});

const TYPEPERF = [
  "",
  '"(PDH-CSV 4.0)","\\\\HOST\\Processor Information(_Total)\\% Processor Utility","\\\\HOST\\Memory\\Available Bytes","\\\\HOST\\LogicalDisk(C:)\\% Free Space","\\\\HOST\\Energy Meter(RAPL_Package0_PKG)\\Power"',
  '"12/07/2026 09:12:01.157","19.381611","32186875904.000000","2.912814","17959.197988"',
  "Exiting, please wait...",
  "The command completed successfully.",
].join("\r\n");

test("parseTypeperf reads columns by counter name", () => {
  const p = parseTypeperf(TYPEPERF);
  assert.equal(Math.round(p.cpu), 19);
  assert.equal(p.availBytes, 32186875904);
  assert.equal(Math.round(p.diskFree * 10) / 10, 2.9);
  assert.equal(Math.round(p.cpuW * 10) / 10, 18);
});

test("parseTypeperf without the Energy Meter counter (AMD, or a non-English Windows)", () => {
  const text = [
    '"(PDH-CSV 4.0)","\\\\HOST\\Processor Information(_Total)\\% Processor Utility","\\\\HOST\\Memory\\Available Bytes"',
    '"12/07/2026 09:13:02.490","24.539371","32199712768.000000"',
  ].join("\n");
  const p = parseTypeperf(text);
  assert.equal(Math.round(p.cpu), 25);
  assert.equal(p.cpuW, null);
  assert.equal(p.diskFree, null);
});

test("parseTypeperf on garbage", () => {
  assert.deepEqual(parseTypeperf("Error: No valid counters."), {
    cpu: null, availBytes: null, diskFree: null, cpuW: null, cores: null, cpuMHz: null, diskFreeMB: null, pagingPct: null, uptime: null, drives: null,
  });
});

test("parseNvidia", () => {
  assert.deepEqual(parseNvidia("9, 42, 26.89, NVIDIA GeForce RTX 3090, 210, 1140, 24576\r\n"),
    { gpu: 9, gpuTemp: 42, gpuW: 26.89, gpuName: "NVIDIA GeForce RTX 3090", gpuMHz: 210, vramUsed: 1140 * 2 ** 20, vramTotal: 24576 * 2 ** 20 });
  // A card that can't tell its power says "[N/A]".
  assert.equal(parseNvidia("9, 42, [N/A], Quadro, 300, 10, 100").gpuW, null);
  assert.deepEqual(parseNvidia(""), { gpu: null, gpuTemp: null, gpuW: null, gpuName: null, gpuMHz: null, vramUsed: null, vramTotal: null });
});

test("parseTypeperf: a counter with no valid data is no figure, and the rest of the sample is read", () => {
  // A Windows VM (GitHub's runner), as typeperf wrote it: "System Up Time" has no valid data, so it
  // is -1 and typeperf ends with an error. Every other figure is good.
  const text = [
    "",
    '"(PDH-CSV 4.0)","\\\\VM\\Processor Information(0,0)\\% Processor Utility","\\\\VM\\Processor Information(0,1)\\% Processor Utility","\\\\VM\\Processor Information(0,_Total)\\% Processor Utility","\\\\VM\\Processor Information(_Total)\\% Processor Utility","\\\\VM\\Processor Information(_Total)\\Processor Frequency","\\\\VM\\Processor Information(_Total)\\% Processor Performance","\\\\VM\\Memory\\Available Bytes","\\\\VM\\LogicalDisk(HarddiskVolume2)\\% Free Space","\\\\VM\\LogicalDisk(C:)\\% Free Space","\\\\VM\\LogicalDisk(D:)\\% Free Space","\\\\VM\\LogicalDisk(_Total)\\% Free Space","\\\\VM\\LogicalDisk(HarddiskVolume2)\\Free Megabytes","\\\\VM\\LogicalDisk(C:)\\Free Megabytes","\\\\VM\\LogicalDisk(D:)\\Free Megabytes","\\\\VM\\LogicalDisk(_Total)\\Free Megabytes","\\\\VM\\Paging File(_Total)\\% Usage","\\\\VM\\System\\System Up Time"',
    '"12/13/2026 00:04:45.498","89.829244","102.194971","87.605336","87.618104","2445.000000","132.534228","14216536064.000000","63.157895","19.729872","97.907511","58.834541","60.000000","30282.000000","150383.000000","180725.000000","0.000000","-1"',
    "Exiting, please wait...                         ",
    "",
    "Error:",
    "The data is not valid.",
    "",
  ].join("\r\n");
  const p = parseTypeperf(text, "C:");
  assert.equal(p.uptime, null, "not an uptime of -1");
  assert.deepEqual([Math.round(p.cpu), p.availBytes, Math.round(p.diskFree), p.diskFreeMB, p.pagingPct], [88, 14216536064, 20, 30282, 0]);
  assert.deepEqual(p.cores.map(Math.round), [90, 100]);
  assert.deepEqual(p.drives.map((d) => d.letter), ["C:", "D:"]);
  // The card then has no uptime, and the row its figures.
  const s = windowsStats(p, parseNvidia(""), { drive: "C:", ramTotal: 17179869184 });
  assert.deepEqual([Math.round(s.cpu), Math.round(s.ram), Math.round(s.disk), s.more.uptime], [88, 17, 80, null]);
  // Any counter can be the one: a load of -1 is no load, not 0%.
  assert.equal(parseTypeperf(text.replace('"87.618104"', '"-1"'), "C:").cpu, null);
});

test("windowsStats puts the parts together", () => {
  const s = windowsStats(parseTypeperf(TYPEPERF), parseNvidia("2, 33, 13.56"), { drive: "C:", ramTotal: 68634124288 });
  assert.equal(s.os, "windows");
  assert.equal(Math.round(s.ram), 53);
  assert.equal(Math.round(s.disk), 97);
  assert.equal(s.gpu, 2);
  assert.deepEqual([s.temp, s.tempFrom], [33, "GPU"]);
  assert.equal(s.wattsFrom, "CPU+GPU");
  assert.equal(Math.round(s.watts), 32);
});

test("windowsStats without a GPU", () => {
  const s = windowsStats(parseTypeperf(TYPEPERF), parseNvidia(""), { drive: "C:", ramTotal: 68634124288 });
  assert.equal(s.gpu, null);
  assert.equal(s.temp, null);
  assert.equal(s.wattsFrom, "CPU");
});

test("shownKey changes only when a drawn number does", () => {
  const a = { os: "mac", cpu: 10.2, gpu: 3.1, ram: 80.4, disk: 94, temp: 40.2, tempFrom: "CPU", watts: 15.1, wattsFrom: "system" };
  assert.equal(shownKey(a), shownKey({ ...a, cpu: 9.6, watts: 14.9 }));
  assert.notEqual(shownKey(a), shownKey({ ...a, cpu: 11 }));
  assert.notEqual(shownKey(a), shownKey({ ...a, error: "away" }));
  assert.equal(shownKey(null), "");
});

// The hover card's figures.

test("Linux details: cores, clock, sizes, SSD or HDD, uptime", () => {
  const s = parseSh([
    "os=linux", "cpu=19.3", "cores=12,26", "cpu_mhz=1519", "uptime=12129",
    "cpu_name=Intel(R) Pentium(R) CPU G3220 @ 3.00GHz", "disk_kind=HDD",
    "ram=13.8", "ram_used_kb=1053932", "ram_total_kb=7636984", "swap_used_kb=239872", "swap_total_kb=7883772",
    "disk=70", "disk_total_kb=106910156", "disk_free_kb=31278784",
    "gpu=9", "gpu_name=NVIDIA GeForce RTX 3090", "gpu_mhz=210", "vram_used_mb=1140", "vram_total_mb=24576", "",
  ].join("\n"));
  const m = s.more;
  assert.deepEqual(m.cores, [12, 26]);
  assert.equal(m.cpuMHz, 1519);
  assert.equal(m.cpuName, "Intel(R) Pentium(R) CPU G3220 @ 3.00GHz");
  assert.equal(m.diskKind, "HDD");
  assert.equal(m.ramTotal, 7636984 * 1024);
  assert.equal(m.swapUsed, 239872 * 1024);
  assert.equal(m.diskFree, 31278784 * 1024);
  assert.equal(m.vramTotal, 24576 * 2 ** 20);
  assert.equal(m.gpuName, "NVIDIA GeForce RTX 3090");
  assert.equal(m.uptime, 12129);
  assert.equal(m.clusters, null);
});

test("macOS with macmon: clusters P first, GPU clock and unified memory, swap", () => {
  const core = (r, f) => ({ scaled_ratio: r, active_ratio: 1, freq_mhz: f });
  const j = {
    cpu_usage_pct: 0.3, gpu_usage: [444, 0.09], gpu_freq_mhz: 444, gpu_mem_in_use: 293453824, uptime: 1663936,
    memory: { ram_total: 17179869184, ram_usage: 13653049344, swap_total: 11811160064, swap_usage: 10889330688 },
    cpu_tiers: [
      { label: "E", freq_mhz: 1372, cores: [core(0.2, 1409), core(0.18, 1363)] },
      { label: "P", freq_mhz: 3285, cores: [core(0.33, 3315), core(0.57, 3188)] },
    ],
  };
  const m = parseSh(`os=mac\nmacmon=${JSON.stringify(j)}\ndisk=96\n`).more;
  assert.deepEqual(m.clusters.map((c) => [c.label, c.mhz, c.cores.map(Math.round)]), [["P", 3285, [33, 57]], ["E", 1372, [20, 18]]]);
  assert.equal(m.gpuMHz, 444);
  assert.equal(m.gpuMem, 293453824);
  assert.deepEqual([m.ramUsed, m.ramTotal, m.swapUsed, m.swapTotal], [13653049344, 17179869184, 10889330688, 11811160064]);
  assert.equal(m.uptime, 1663936);
});

test("an older macmon without cpu_tiers still gives the two clusters", () => {
  const j = { cpu_usage_pct: 0.3, pcpu_freq_mhz: 3285, pcpu_cores: [{ scaled_ratio: 0.5 }], ecpu_usage: [1372, 0.2], ecpu_cores: [{ scaled_ratio: 0.25 }] };
  const m = parseSh(`os=mac\nmacmon=${JSON.stringify(j)}\n`).more;
  assert.deepEqual(m.clusters, [{ label: "P", mhz: 3285, cores: [50] }, { label: "E", mhz: 1372, cores: [25] }]);
});

test("the Linux script gives each core's load from two samples", { skip: process.platform === "win32" }, () => {
  const awk = SH.match(/printf '%s\\n%s\\n' "\$s1" "\$s2" \| awk '[\s\S]*?\}'\n/)[0];
  const s1 = "cpu 1000 800\ncpu0 500 400\ncpu1 500 400";
  const s2 = "cpu 1200 900\ncpu0 600 410\ncpu1 600 490";
  const out = execFileSync("sh", ["-c", `s1='${s1}'; s2='${s2}'\n${awk}`]).toString();
  assert.equal(out, "cpu=50.0\ncores=90,10\n");
});

const TYPEPERF_CORES = [
  '"(PDH-CSV 4.0)","\\\\W\\Processor Information(0,0)\\% Processor Utility","\\\\W\\Processor Information(0,10)\\% Processor Utility","\\\\W\\Processor Information(0,2)\\% Processor Utility","\\\\W\\Processor Information(0,_Total)\\% Processor Utility","\\\\W\\Processor Information(_Total)\\% Processor Utility","\\\\W\\Processor Information(_Total)\\Processor Frequency","\\\\W\\Processor Information(_Total)\\% Processor Performance","\\\\W\\Memory\\Available Bytes","\\\\W\\LogicalDisk(C:)\\% Free Space","\\\\W\\LogicalDisk(C:)\\Free Megabytes","\\\\W\\Paging File(_Total)\\% Usage","\\\\W\\System\\System Up Time"',
  '"12/09/2026 15:32:30.731","10","100","20","43","43","2904","97.848825","34359738368","25","100000","10","56489"',
].join("\r\n");

test("parseTypeperf: each core in core order, the clock now, free space, swap, uptime", () => {
  const p = parseTypeperf(TYPEPERF_CORES);
  assert.deepEqual(p.cores, [10, 20, 100]);
  assert.equal(p.cpu, 43);
  assert.equal(Math.round(p.cpuMHz), 2842);
  assert.deepEqual([p.diskFreeMB, p.pagingPct, p.uptime], [100000, 10, 56489]);
});

test("windowsStats fills the card from typeperf, nvidia-smi and the once call", () => {
  const once = { drive: "C:", ramTotal: 68719476736, cpuName: "i7", diskKind: "SSD", swapTotal: 10 * 2 ** 30 };
  const m = windowsStats(parseTypeperf(TYPEPERF_CORES), parseNvidia("0, 45, 27.89, NVIDIA GeForce RTX 3090, 210, 1140, 24576"), once).more;
  assert.equal(m.ramUsed, 68719476736 - 34359738368);
  assert.equal(m.swapUsed, 2 ** 30);
  assert.equal(m.diskFree, 100000 * 2 ** 20);
  assert.equal(m.diskTotal, 400000 * 2 ** 20);
  assert.deepEqual([m.cpuName, m.diskKind, m.gpuName, m.gpuMHz], ["i7", "SSD", "NVIDIA GeForce RTX 3090", 210]);
});

test("shownKey follows the card's figures as coarsely as it draws them", () => {
  const base = { os: "linux", cpu: 10, more: { cores: [10, 20], ramUsed: 2 ** 30, uptime: 3600 } };
  // A core's bar is 14 px: 10% and 8% are both 1 px, 20% and 19% both 3 px.
  const same = { ...base, more: { cores: [8, 19], ramUsed: 2 ** 30 + 1000, uptime: 3700 } };
  const core = { ...base, more: { ...base.more, cores: [10, 90] } };
  const ram = { ...base, more: { ...base.more, ramUsed: 2 * 2 ** 30 } };
  assert.equal(shownKey(base), shownKey(same));
  assert.notEqual(shownKey(base), shownKey(core));
  assert.notEqual(shownKey(base), shownKey(ram));
  // Clocks as drawn: "2.00 GHz" and "2.05 GHz" differ, 2001 and 2004 MHz both read "2.00 GHz".
  const at = (mhz) => shownKey({ ...base, more: { ...base.more, cpuMHz: mhz } });
  assert.notEqual(at(2001), at(2049));
  assert.equal(at(2001), at(2004));
  assert.notEqual(at(998), at(999));
  // The uptime in whole hours, as "up 1h": 1 h 59 min is still 1 h.
  assert.equal(shownKey(base), shownKey({ ...base, more: { ...base.more, uptime: 7199 } }));
});

test("Windows: a full drive stays in the list, its size from Get-Volume", () => {
  const text = [
    '"(PDH-CSV 4.0)","\\\\W\\LogicalDisk(C:)\\% Free Space","\\\\W\\LogicalDisk(D:)\\% Free Space","\\\\W\\LogicalDisk(C:)\\Free Megabytes","\\\\W\\LogicalDisk(D:)\\Free Megabytes"',
    '"12/11/2026 17:40:01.994","0","50","0","500000"',
  ].join("\r\n");
  const once = parseWinOnce(`drive=C:\r\nram_total=1\r\nsize_C=${1000 * 2 ** 30}\r\nsize_d=${1000000 * 2 ** 20}\r\n`);
  assert.deepEqual(once.sizes, { "C:": 1000 * 2 ** 30, "D:": 1000000 * 2 ** 20 });
  const disks = windowsStats(parseTypeperf(text, "C:"), parseNvidia(""), once).more.disks;
  assert.deepEqual(disks.map((d) => [d.mount, d.system, d.total / 2 ** 30, d.free]), [["C:", true, 1000, 0], ["D:", false, 976.5625, 500000 * 2 ** 20]]);
  // Without a size (Get-Volume failed), a full drive can't be drawn and is left out.
  assert.deepEqual(windowsStats(parseTypeperf(text, "C:"), parseNvidia(""), { drive: "C:", ramTotal: 1 }).more.disks.map((d) => d.mount), ["D:"]);
});

test("a mount is kept as the script wrote it: a carriage return or a space at its end stays", () => {
  const s = parseSh("os=linux\r\ncpu=10\r\nvol=1000|500|SSD|/mnt/drive\r\nvol=2000|500|HDD|/mnt/drive \nvol=3000|500||/\n");
  // A key's value is trimmed, as before; a mount isn't.
  assert.deepEqual([s.os, s.cpu], ["linux", 10]);
  assert.deepEqual(s.more.disks.map((d) => d.mount), ["/", "/mnt/drive\r", "/mnt/drive "]);
});

test("shownKey has every figure the card draws: a disk's percentage, what is free, a failed read's message", () => {
  const GiB = 2 ** 30;
  const disk = (free) => ({ mount: "/data", system: false, label: null, kind: "SSD", total: GiB, free });
  const key = (more, extra = {}) => shownKey({ os: "linux", cpu: 10, more, ...extra });
  // A 1 GiB disk at 49% and at 51%: the same tenths of a GB free, another percentage on the card.
  assert.notEqual(key({ disks: [disk(534774 * 1024)] }), key({ disks: [disk(513802 * 1024)] }));
  assert.equal(key({ disks: [disk(534774 * 1024)] }), key({ disks: [disk(534775 * 1024)] }));
  // Used and total hold their tenth while their difference, drawn as "free", crosses one.
  const ram = (used) => ({ ramUsed: used * GiB, ramTotal: 7.65 * GiB });
  assert.equal(Math.round(1.26 * 10), Math.round(1.34 * 10));
  assert.notEqual(key(ram(1.26)), key(ram(1.34)));
  assert.equal(key(ram(1.26)), key(ram(1.27)));
  // The card draws the message of a failed read.
  assert.notEqual(key({}, { error: "typeperf exited 1" }), key({}, { error: "timed out" }));
  assert.equal(key({}, { error: "timed out" }), key({}, { error: "timed out" }));
});

test("the system disk is marked, and none is when the list doesn't have it", () => {
  const disks = (lines) => parseSh(["os=linux", "disk=90", ...lines].join("\n")).more.disks.map((d) => [d.mount, d.system]);
  assert.deepEqual(disks(["vol=200|100|SSD|/data", "vol=100|50|SSD|/"]), [["/", true], ["/data", false]]);
  // A container's overlay root isn't a /dev disk: the data volume isn't the system one.
  assert.deepEqual(disks(["vol=200|100|SSD|/data"]), [["/data", false]]);
});

test("every local disk, the system one first, each with its kind", () => {
  const s = parseSh([
    "os=linux", "disk=70",
    "vol=1922659820|625652956|HDD|/home/me/Storage/blue",
    "vol=106910156|31269308|SSD|/",
    "vol=1922659820|1748120324||/mnt/my disk|odd",
    "vol=0|0|SSD|/empty", "",
  ].join("\n"));
  assert.deepEqual(s.more.disks.map((d) => [d.mount, d.kind, Math.round(d.total / 1024)]), [
    ["/", "SSD", 106910156], ["/home/me/Storage/blue", "HDD", 1922659820], ["/mnt/my disk|odd", null, 1922659820],
  ]);
});

// The scripts' disk lists run under sh with stand-ins for mount, df and diskutil. A fixture's
// folder has a space in its name, and the script gets its paths as arguments ("$1"...), never
// written into its text: a TMPDIR with a space in it must not change what runs.
const fixtureDir = () => mkdtempSync(join(tmpdir(), "ms disks "));
const lines = (text) => String(text).replace(/\n$/, "").split("\n");
// A path as /proc/mounts writes it.
const escaped = (path) => path.replace(/\\/g, "\\134").replace(/ /g, "\\040").replace(/\t/g, "\\011");

test("the Linux script takes from /proc/mounts the /dev mounts that aren't snaps or under /boot", { skip: process.platform === "win32" }, () => {
  const awk = SH.match(/\$\((awk -v n=0 '[\s\S]*?) \/proc\/mounts 2>\/dev\/null\)/)[1];
  const dir = fixtureDir();
  try {
    writeFileSync(join(dir, "mounts"), [
      "udev /dev devtmpfs rw 0 0",
      "/dev/sda2 / ext4 rw 0 0",
      "/dev/loop10 /snap/gtk/1535 squashfs ro 0 0",
      "/dev/sda1 /boot/efi vfat rw 0 0",
      "/dev/sda3 /boot ext4 rw 0 0",
      "nas:/export /mnt/nas nfs4 rw 0 0",
      "//nas/share /mnt/share cifs rw 0 0",
      // Not under /boot: a folder whose name starts with it. A space is \040, a tab \011, a backslash \134.
      "/dev/sdg1 /boot\\040camp ext4 rw 0 0",
      "/dev/sde1 /mnt/two\\040\\040spaces ext4 rw 0 0",
      "/dev/sdf1 /mnt/a\\011tab ext4 rw 0 0",
      "/dev/sdh1 /mnt/new\\134name ext4 rw 0 0",
      "/dev/sdd1 /mnt/end| ext4 rw 0 0",
      // What is mounted last on a path is what is seen there: a share over a disk hides it, a disk over a share doesn't.
      "/dev/sdk1 /mnt/covered ext4 rw 0 0",
      "nas:/export /mnt/covered nfs4 rw 0 0",
      "nas:/export /mnt/uncovered nfs4 rw 0 0",
      "/dev/sdl1 /mnt/uncovered ext4 rw 0 0",
    ].join("\n"));
    const out = execFileSync("sh", ["-c", `${awk} "$1"`, "sh", join(dir, "mounts")]).toString();
    assert.deepEqual(lines(out), ["/", "/boot camp", "/mnt/two  spaces", "/mnt/a\ttab", "/mnt/new\\name", "/mnt/end|", "/mnt/uncovered"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Linux script lists each /dev disk once, by its name as it is, and asks df about no other mount", { skip: process.platform === "win32" }, () => {
  const part = SH.match(/ {2}seen=" "\n {2}while IFS= read -r m; do\n[\s\S]*?\nMOUNTS\n/)[0];
  const dir = fixtureDir();
  try {
    // The mounts are real folders under the fixture, each with the row df gives for it (the stand-in
    // for df prints that file, and notes every path it is asked about). Names that hold what a
    // line could be split on, what echo would rewrite, and what df itself would print otherwise.
    const at = (mount) => join(dir, "root", mount);
    const disks = [
      ["/dev/sda2", "/", "106910156 70183904 31269308 70%"],
      ["/dev/sdc1", "/home/me/Storage/my blue", "1922659820 1199314808 625652956 66%"],
      ["/dev/sda2", "/var/bind", "106910156 70183904 31269308 70%"],          // the first disk again
      ["/dev/sdd1", "/mnt/slot|one", "1000 400 600 40%"],
      ["/dev/sde1", "/mnt/two  spaces", "2000 400 1600 20%"],
      ["/dev/sdf1", "/mnt/a\ttab", "3000 400 2600 14%"],
      ["/dev/sdg1", "/mnt/end|", "4000 400 3600 10%"],
      ["/dev/sdh1", "/mnt/new\\name", "5000 400 4600 8%"],
      ["/dev/sdi1", "/mnt/c\\c", "6000 400 5600 7%"],
      ["/dev/sdj1", "/mnt/ space at its end ", "7000 400 6600 6%"],
      ["/dev/loop3", "/mnt/loop", "8000 400 7600 5%"],
    ];
    for (const [dev, mount, row] of disks) {
      mkdirSync(at(mount), { recursive: true });
      writeFileSync(join(at(mount), ".df"), `${dev} ${row} /somewhere\n`);
    }
    mkdirSync(at("/mnt/covered"), { recursive: true });
    writeFileSync(join(at("/mnt/covered"), ".df"), "/dev/sdk1 9000 400 8600 4% /somewhere\n");
    // In a container the host's disk is mounted on single files: not a disk's folder.
    mkdirSync(at("/etc"), { recursive: true });
    writeFileSync(at("/etc/hosts"), "");
    writeFileSync(join(dir, "mounts"), [
      "udev /dev devtmpfs rw 0 0",
      `/dev/vda1 ${escaped(at("/etc/hosts"))} ext4 rw 0 0`,
      ...disks.map(([dev, mount]) => `${dev} ${escaped(at(mount))} ext4 rw 0 0`),
      `nas:/export ${escaped(at("/mnt/nas"))} nfs4 rw 0 0`,
      `/dev/sdz1 ${escaped(at("/mnt/gone"))} ext4 rw 0 0`,                    // no such folder
      `/dev/sdk1 ${escaped(at("/mnt/covered"))} ext4 rw 0 0`,                 // a disk...
      `nas:/export ${escaped(at("/mnt/covered"))} nfs4 rw 0 0`,               // ...with a share mounted over it
    ].join("\n"));
    const df = `df() { printf '%s\\n' "$2" >> "$asked"; echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; [ -f "$2/.df" ] && cat "$2/.df"; }`;
    const out = execFileSync("sh", ["-c", `mounts=$1; asked=$2\n${df}\n${part.replace("/proc/mounts", '"$mounts"')}`, "sh", join(dir, "mounts"), join(dir, "asked")]).toString();
    const kept = disks.filter(([dev, mount]) => !/loop/.test(dev) && mount !== "/var/bind");
    assert.deepEqual(lines(out).map((l) => l.replace(/\|(SSD|HDD)?\|/, "|k|")),
      kept.map(([, mount, row]) => `vol=${row.split(" ")[0]}|${row.split(" ")[2]}|k|${at(mount)}`));
    // What the parser makes of them is each mount as it is.
    assert.deepEqual(parseSh(`os=linux\n${out}`).more.disks.map((d) => d.mount).sort(), kept.map(([, mount]) => at(mount)).sort());
    // df was asked about the /dev mounts that are folders, and nothing else: no network mount, no snap,
    // and not the path a share is mounted over.
    assert.deepEqual(lines(readFileSync(join(dir, "asked"), "utf8")), disks.filter(([dev]) => !/loop/.test(dev)).map(([, mount]) => at(mount)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// macOS: what `mount` lists. A volume's name can hold "|", two spaces, brackets and a backslash.
const MAC_MOUNTS = [
  "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
  "/dev/disk3s6 on /System/Volumes/VM (apfs, local, noexec, journaled, noatime, nobrowse)",
  // In the data volume's container, and listed before it: left out all the same.
  "/dev/disk3s7 on /Volumes/Second System (apfs, local, journaled)",
  "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
  "/dev/disk5s1 on /Volumes/My Disk (apfs, local, nodev, nosuid, journaled, noowners)",
  // In that disk's container: one volume stands for it.
  "/dev/disk5s2 on /Volumes/My Disk 2 (apfs, local, nodev, nosuid, journaled, noowners)",
  "//me@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by me)",
  "nas:/export on /Volumes/nfs (nfs, nodev, nosuid, mounted by me)",
  // Two partitions of one disk that aren't APFS: two disks, even with the same size and free space.
  "/dev/disk6s1 on /Volumes/USB (msdos, local, nodev, nosuid, noowners)",
  "/dev/disk6s2 on /Volumes/USB 2 (msdos, local, nodev, nosuid, noowners)",
  "/dev/disk7s1 on /Volumes/slot|one (apfs, local, nodev, nosuid, journaled, noowners)",
  "/dev/disk8s1 on /Volumes/two  spaces (apfs, local, nodev, nosuid, journaled, noowners)",
  "/dev/disk9s1 on /Volumes/Backup (old) (hfs, local, nodev, nosuid, journaled, noowners)",
  "/dev/disk11s1 on /Volumes/end| (hfs, local, nodev, nosuid, journaled, noowners)",
  "/dev/disk12s1 on /Volumes/new\\name (hfs, local, nodev, nosuid, journaled, noowners)",
  // Not local, whatever its name and its mounter are called.
  "//local@nas/local on /Volumes/local (smbfs, nodev, nosuid, mounted by local)",
  // A disk image's volume is on a /dev device and local.
  "/dev/disk10s1 on /Volumes/Installer (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by me)",
  // What is mounted last on a path is what is seen there: a share over a volume hides it, a volume over a share doesn't.
  "/dev/disk13s1 on /Volumes/Covered (hfs, local, nodev, nosuid, journaled, noowners)",
  "//me@nas/covered on /Volumes/Covered (smbfs, nodev, nosuid, mounted by me)",
  "//me@nas/uncovered on /Volumes/Uncovered (smbfs, nodev, nosuid, mounted by me)",
  "/dev/disk14s1 on /Volumes/Uncovered (hfs, local, nodev, nosuid, journaled, noowners)",
].join("\n");
// What df gives each, by its path: total, used, free, capacity.
const MAC_DF = {
  "/System/Volumes/Data": "482797652 419135356 52609176 89%",
  "/Volumes/Second System": "482797652 419135356 52609000 89%",   // the same container, read a moment later
  "/Volumes/My Disk": "1000 400 600 40%",
  "/Volumes/My Disk 2": "1000 400 600 40%",
  "/Volumes/USB": "2000 400 1600 20%",
  "/Volumes/USB 2": "2000 400 1600 20%",
  "/Volumes/slot|one": "3000 400 2600 14%",
  "/Volumes/two  spaces": "4000 400 3600 10%",
  "/Volumes/Backup (old)": "5000 400 4600 8%",
  "/Volumes/end|": "6000 400 5600 7%",
  "/Volumes/new\\name": "7000 400 6600 6%",
  "/Volumes/Installer": "8000 400 7600 5%",
  "/Volumes/Covered": "9000 400 8600 4%",
  "/Volumes/Uncovered": "9500 400 9100 4%",
};
const MAC_LISTED = ["/System/Volumes/Data", "/Volumes/My Disk", "/Volumes/USB", "/Volumes/USB 2", "/Volumes/slot|one", "/Volumes/two  spaces",
  "/Volumes/Backup (old)", "/Volumes/end|", "/Volumes/new\\name", "/Volumes/Installer", "/Volumes/Uncovered"];

test("the macOS script lists each local volume once, by its name as it is, with its kind on a full read", { skip: process.platform === "win32" }, () => {
  const part = SH.match(/ {2}seen=" "\n {2}while IFS= read -r key[\s\S]*?\nVOLS\n/)[0];
  const dir = fixtureDir();
  try {
    const mount = `mount() { cat <<'EOF'\n${MAC_MOUNTS}\nEOF\n}`;
    // df notes each path it is asked about, and answers for the ones it knows.
    const df = `df() { printf '%s\\n' "$2" >> "$asked"; echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; case "$2" in ${Object.entries(MAC_DF).map(([k, v]) => `"${k}") echo "/dev/diskX ${v} /somewhere";;`).join(" ")} esac; }`;
    // diskutil notes the path too, and says a disk spins when its name has "Backup".
    const diskutil = `diskutil() { printf '%s\\n' "$2" >> "$kinds"; case "$2" in *Backup*) echo "   Solid State:   No";; *) echo "   Solid State:   Yes";; esac; }`;
    const run = (full, vol = "/System/Volumes/Data") => lines(execFileSync("sh", ["-c", `asked=$1; kinds=$2; full=$3; vol=$4\n${mount}\n${df}\n${diskutil}\n${part}`,
      "sh", join(dir, "asked"), join(dir, "kinds"), full, vol]).toString());
    const expected = (kind) => MAC_LISTED.map((m) => `vol=${MAC_DF[m].split(" ")[0]}|${MAC_DF[m].split(" ")[2]}|${kind(m)}|${m === "/System/Volumes/Data" ? "/" : m}`);
    assert.deepEqual(run("full"), expected((m) => (/Backup/.test(m) ? "HDD" : "SSD")));
    // Each kind was asked of the volume itself (the data volume by its own path, not "/").
    assert.deepEqual(lines(readFileSync(join(dir, "kinds"), "utf8")), MAC_LISTED);
    // df was asked about local volumes only, one a container: no share, and no second volume of a container.
    assert.deepEqual(lines(readFileSync(join(dir, "asked"), "utf8")), MAC_LISTED);
    // Not a full read: the same list, and diskutil isn't run.
    rmSync(join(dir, "kinds"));
    assert.deepEqual(run(""), expected(() => ""));
    assert.throws(() => readFileSync(join(dir, "kinds")));
    assert.deepEqual(parseSh(`os=mac\n${run("").join("\n")}`).more.disks.map((d) => d.mount).sort(), MAC_LISTED.map((m) => (m === "/System/Volumes/Data" ? "/" : m)).sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the macOS script on a Mac without a data volume: the system disk is \"/\", and still listed", { skip: process.platform === "win32" }, () => {
  const part = SH.match(/ {2}seen=" "\n {2}while IFS= read -r key[\s\S]*?\nVOLS\n/)[0];
  const mount = `mount() { cat <<'EOF'\n/dev/disk1s1 on / (apfs, local, journaled)\n/dev/disk2s2 on /Volumes/Photos (hfs, local, nodev, nosuid, journaled)\nEOF\n}`;
  const df = `df() { echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; case "$2" in /) echo "/dev/disk1s1 1000 400 600 40% /";; /Volumes/Photos) echo "/dev/disk2s2 2000 400 1600 20% /Volumes/Photos";; esac; }`;
  const out = lines(execFileSync("sh", ["-c", `full=; vol=/\n${mount}\n${df}\n${part}`]).toString());
  assert.deepEqual(out, ["vol=1000|600||/", "vol=2000|1600||/Volumes/Photos"]);
  // And when mount's list doesn't have it at all, df is still asked about it.
  const none = lines(execFileSync("sh", ["-c", `full=; vol=/\nmount() { :; }\n${df}\n${part}`]).toString());
  assert.deepEqual(none, ["vol=1000|600||/"]);
});

test("WIN_EXTRA: each part is in a try of its own and says last that it got through", () => {
  const parts = WIN_EXTRA.split("; try { ").slice(1);
  assert.deepEqual(parts.map((x) => /Write-Output "got_(\w+)=1" \} catch \{\}$/.exec(x)?.[1]), Object.keys(EXTRA_PARTS));
  // The parts that got through, by their marks; a part that failed prints none.
  const answer = parseWinOnce("cpu_name=Intel i7\r\ngot_cpu=1\r\nkind_C=SSD\r\ngot_kinds=1\r\ngot_swap=1\r\ngot_other=1\r\ngot_volumes=0\r\n");
  assert.deepEqual(answer.got, ["cpu", "kinds", "swap"]);
  assert.deepEqual(parseWinOnce("drive=C:\r\n").got, []);
});

test("WIN_EXTRA sets PowerShell's output to UTF-8 before anything it prints, and a label past ASCII is kept as it is", () => {
  assert.match(WIN_EXTRA, /^\[Console\]::OutputEncoding = New-Object Text\.UTF8Encoding \$false; /);
  assert.deepEqual(parseWinOnce("label_D=백업\r\nlabel_E=Données\r\n").labels, { "D:": "백업", "E:": "Données" });
});

test("Windows: every lettered drive, its size from free MB and % free, its kind and label", () => {
  const text = [
    '"(PDH-CSV 4.0)","\\\\W\\LogicalDisk(HarddiskVolume1)\\% Free Space","\\\\W\\LogicalDisk(D:)\\% Free Space","\\\\W\\LogicalDisk(C:)\\% Free Space","\\\\W\\LogicalDisk(_Total)\\% Free Space","\\\\W\\LogicalDisk(HarddiskVolume1)\\Free Megabytes","\\\\W\\LogicalDisk(D:)\\Free Megabytes","\\\\W\\LogicalDisk(C:)\\Free Megabytes","\\\\W\\LogicalDisk(_Total)\\Free Megabytes"',
    '"12/09/2026 17:40:01.994","100","50","25","40","196","500000","100000","600196"',
  ].join("\r\n");
  const p = parseTypeperf(text, "C:");
  assert.deepEqual([p.diskFree, p.diskFreeMB], [25, 100000]);
  const once = { drive: "C:", ramTotal: 1, kinds: { "C:": "SSD", "D:": "HDD" }, labels: { "D:": "Backup" } };
  const disks = windowsStats(p, parseNvidia(""), once).more.disks;
  assert.deepEqual(disks.map((d) => [d.mount, d.label, d.kind, d.total / 2 ** 20, d.free / 2 ** 20]), [
    ["C:", null, "SSD", 400000, 100000], ["D:", "Backup", "HDD", 1000000, 500000],
  ]);
});

// Windows in four languages. The German names are the ones the reporter of issue #74 gave, and
// the rest are made up to look the part: what matters is how each is written, not what it says.
const LOCAL = {
  de: [
    "\\Prozessorinformationen(*)\\Prozessorauslastung", "\\Prozessorinformationen(_Total)\\Prozessorfrequenz", "\\Prozessorinformationen(_Total)\\Prozessorleistung (%)",
    "\\Arbeitsspeicher\\Verfügbare Bytes", "\\Logischer Datenträger(*)\\Freier Speicherplatz (%)", "\\Logischer Datenträger(*)\\MB frei",
    "\\Auslagerungsdatei(_Total)\\Belegung (%)", "\\System\\Systembetriebszeit", "\\Energiemessung(RAPL_Package0_PKG)\\Leistung",
  ],
  ja: [
    "\\プロセッサ情報(*)\\プロセッサ使用率", "\\プロセッサ情報(_Total)\\プロセッサ周波数", "\\プロセッサ情報(_Total)\\プロセッサ性能の割合",
    "\\メモリ\\利用可能なバイト数", "\\論理ディスク(*)\\空き領域の割合", "\\論理ディスク(*)\\空きメガバイト数",
    "\\ページング ファイル(_Total)\\使用率", "\\システム\\システムの稼働時間", "\\エネルギー メーター(RAPL_Package0_PKG)\\電力",
  ],
  zh: [
    "\\处理器信息(*)\\处理器利用率", "\\处理器信息(_Total)\\处理器频率", "\\处理器信息(_Total)\\处理器性能百分比",
    "\\内存\\可用字节数", "\\逻辑磁盘(*)\\可用空间百分比", "\\逻辑磁盘(*)\\可用兆字节数",
    "\\分页文件(_Total)\\使用率", "\\系统\\系统运行时间", "\\能量计(RAPL_Package0_PKG)\\功率",
  ],
  ru: [
    "\\Сведения о процессоре(*)\\% загруженности процессора", "\\Сведения о процессоре(_Total)\\Частота процессора", "\\Сведения о процессоре(_Total)\\% производительности процессора",
    "\\Память\\Доступно байт", "\\Логический диск(*)\\% свободного места", "\\Логический диск(*)\\Свободно мегабайт",
    "\\Файл подкачки(_Total)\\% использования", "\\Система\\Время работы системы", "\\Счетчик энергии(RAPL_Package0_PKG)\\Мощность",
  ],
};
// Each language's OEM code page, as far as these names go: a letter, then its bytes in hex. 850
// and 866 give a letter one byte; 932 and 936 two, the second often an ASCII one ("能" ends in
// 0x5C, a backslash).
const OEM = {
  de: "ä84ü81",
  ja: "き82abな82c8の82ccァ8340ィ8342イ8343エ8347ガ834bギ834dク834eグ834fサ8354シ8356ジ8357ス8358セ835aタ835eッ8362テ8365デ8366ト8367ネ836cバ836fフ8374プ8376ペ8379ム8380メ8381モ8382リ838aル838bロ838dン8393ー815b使8e67働93ad利9798割8a84力97cd可89c2合8d87周8efc域88e6報95f1性90ab情8fee数9094時8e9e波9467率97a6理979d用9770稼89d2空8bf3能945c論985f間8ad4電9364領97cc",
  zh: "件bcfe使cab9信d0c5兆d5d7内c4da分b7d6利c0fb功b9a6可bfc9器c6f7处b4a6字d7d6存b4e6性d0d4息cfa2数cafd文cec4时cab1比b1c8率c2ca理c0ed用d3c3百b0d9盘c5cc磁b4c5空bfd5系cfb5统cdb3能c4dc节bdda行d0d0计bcc6辑bcad运d4cb逻c2df量c1bf间bce4页d2b3频c6b5",
  ru: "В82Д84Л8bМ8cП8fС91Ф94Ч97аa0бa1вa2гa3дa4еa5жa6зa7иa8йa9кaaлabмacнadоaeпafрe0сe1тe2уe3цe6чe7щe9ыebьecэedяef",
  // A Windows whose OEM code page has none of its display language's letters (English, say, with a Japanese display).
  none: "",
};
const codePage = (map) => new Map([...map.matchAll(/([^\x00-\x7f])([0-9a-f]+)/g)].map((m) => [m[1], Buffer.from(m[2], "hex")]));
// A name as typeperf writes it to a pipe: each letter's bytes in the OEM code page, "_" for one it doesn't have.
const oem = (text, page) => Buffer.concat([...text].map((ch) => (ch.charCodeAt(0) < 0x80 ? Buffer.from(ch, "latin1") : page.get(ch) ?? Buffer.from("_".repeat(ch.length)))));
// What Herdr makes of a program's output: its bytes read as UTF-8.
const asRead = (...parts) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "utf8") : p))).toString("utf8");
const cut = (path) => { const m = /^\\([^\\]+?)(\([^()]*\))?\\([^\\]+)$/.exec(path); return { object: m[1], instance: m[2] ?? "", counter: m[3] }; };

// WIN_ONCE's answer on such a Windows: each local name in UTF-8 (counter_), and its object and
// counter names as typeperf will write them, in the OEM code page (seen_). `have`: the counters
// this machine has (all of them unless told).
function onceOn(lang, page, have = WIN_COUNTERS.map((_, i) => i)) {
  const out = [Buffer.from("drive=C:\r\nram_total=68634124288\r\n")];
  WIN_COUNTERS.forEach((_, i) => {
    const local = have.includes(i) ? LOCAL[lang][i] : "";
    out.push(Buffer.from(`counter_${i}=${local}\r\n`, "utf8"));
    if (local) out.push(Buffer.from(`seen_${i}=`), oem(cut(local).object, page), Buffer.from("\t"), oem(cut(local).counter, page), Buffer.from("\r\n"));
  });
  return parseWinOnce(asRead(...out));
}
// typeperf's answer there: a column for each instance of each counter it was asked, in the order
// asked, named in the OEM code page; a decimal comma in every figure.
const SAMPLE = [
  [["0,0", "10,5"], ["0,1", "30,5"], ["0,_Total", "20,5"], ["_Total", "20,5"]], [["_Total", "2904"]], [["_Total", "97,848825"]],
  [["", "32186875904,000000"]], [["C:", "25,000000"], ["D:", "50"], ["HarddiskVolume1", "100"], ["_Total", "40"]],
  [["C:", "100000"], ["D:", "500000"], ["HarddiskVolume1", "196"], ["_Total", "600196"]],
  [["_Total", "10"]], [["", "56489"]], [["RAPL_Package0_PKG", "17959,197988"]],
];
function typeperfOn(names, page, have = WIN_COUNTERS.map((_, i) => i), host = "PC") {
  const head = [Buffer.from('"(PDH-CSV 4.0) (W. Europe Standard Time)(-60)"')], row = ['"12.11.2026 09:12:01.157"'];
  for (const i of have) {
    const { object, counter } = cut(names[i]);
    for (const [instance, value] of SAMPLE[i]) {
      head.push(Buffer.from(',"\\\\'), oem(host, page), Buffer.from("\\"), oem(object, page), Buffer.from(instance ? `(${instance})\\` : "\\"), oem(counter, page), Buffer.from('"'));
      row.push(`"${value}"`);
    }
  }
  return asRead(...head, `\r\n${row.join(",")}\r\nExiting, please wait...\r\n`);
}
// What the sample reads as, whatever the language.
const READ = {
  cpu: 20.5, availBytes: 32186875904, diskFree: 25, cpuW: 17.959197988, cores: [10.5, 30.5], cpuMHz: (2904 * 97.848825) / 100, diskFreeMB: 100000,
  drives: [{ letter: "C:", pct: 25, mb: 100000 }, { letter: "D:", pct: 50, mb: 500000 }], pagingPct: 10, uptime: 56489,
};

test("the fixtures' code pages are the real ones", (t) => {
  // Node has decoders for three of them (not for 850): each name's bytes read back as the name.
  for (const [lang, label] of [["ja", "shift_jis"], ["zh", "gbk"], ["ru", "ibm866"]]) {
    let decoder;
    try { decoder = new TextDecoder(label); } catch { t.diagnostic(`this Node has no ${label} decoder: ${lang} not checked`); continue; }
    for (const path of LOCAL[lang]) assert.equal(decoder.decode(oem(path, codePage(OEM[lang]))), path);
  }
  assert.deepEqual([...oem("Verfügbare Datenträger", codePage(OEM.de))].filter((b) => b > 127), [0x81, 0x84]);
});

test("WIN_ONCE asks Windows for each counter's local name, and how typeperf will write it, in a try", () => {
  assert.match(WIN_ONCE, /try \{ Add-Type -TypeDefinition '[^']*PdhAddEnglishCounterW[^']*' -ErrorAction Stop;/);
  for (const c of WIN_COUNTERS) assert.ok(WIN_ONCE.includes(`'${c}'`), c);
  assert.doesNotMatch(WIN_ONCE.slice(WIN_ONCE.indexOf("Add-Type")), /\n/, "one line");
  // typeperf's own call: the OEM code page (1), best fit (no flags), "_" (95) for a letter it lacks.
  assert.match(WIN_ONCE, /WideCharToMultiByte\(1, 0, s, s\.Length, b, b\.Length, new byte\[\] \{ 95, 0 \}, IntPtr\.Zero\)/);
  // Written as bytes, past PowerShell's own encoding of what it prints.
  assert.match(WIN_ONCE, /Console\.OpenStandardOutput\(\)/);
  // Each name is printed before its seen_ line is tried, and that try is its own: the names matter more.
  assert.match(WIN_ONCE, /\$l = \[HerdrPdh\]::Local\(\$p\); Write-Output \("counter_" \+ \$i \+ "=" \+ \$l\); try \{ \[HerdrPdh\]::Seen\(\$i, \$p, \$l\) \} catch \{\}; \$i\+\+/);
});

test("WIN_ONCE leaves the console encoding alone when looking up counters", () => {
  assert.doesNotMatch(WIN_ONCE, /\[Console\]::OutputEncoding\s*=/i);
});

test("parseWinOnce keeps each counter's names as typeperf will write them", () => {
  const once = onceOn("de", codePage(OEM.de));
  assert.deepEqual(once.counters, LOCAL.de);
  assert.deepEqual(once.seen[3], { object: "Arbeitsspeicher", counter: "Verf\uFFFDgbare Bytes" });
  assert.deepEqual(once.seen[4], { object: "Logischer Datentr\uFFFDger", counter: "Freier Speicherplatz (%)" });
  // Not trimmed, and none without its counter's local name or with a part missing.
  const odd = parseWinOnce(["drive=C:", ...WIN_COUNTERS.map((_, i) => `counter_${i}=${i === 3 ? "\\Mem\\Avail " : i === 7 ? "\\Sys\\Up" : ""}`),
    "seen_3=Mem\tAvail ", "seen_7=Sys", "seen_8=Energy\tPower", ""].join("\r\n"));
  assert.deepEqual(odd.seen, [null, null, null, { object: "Mem", counter: "Avail " }, null, null, null, null, null]);
  assert.equal(parseWinOnce("drive=C:\r\nram_total=1\r\n").seen, null);
});

test("a non-English Windows: typeperf gets the local names, less the ones it doesn't have", () => {
  const once = onceOn("de", codePage(OEM.de), [0, 3, 4, 8]);
  assert.equal(once.counters.length, WIN_COUNTERS.length);
  assert.deepEqual(winCounters(once), [LOCAL.de[0], LOCAL.de[3], LOCAL.de[4], LOCAL.de[8]]);
  // No local names (PDH failed, or an English machine's older answer): the English ones.
  assert.deepEqual(winCounters(parseWinOnce("drive=C:\r\nram_total=1\r\n")), WIN_COUNTERS);
  assert.deepEqual(winCounters(undefined), WIN_COUNTERS);
});

test("a non-English Windows: typeperf's local columns and decimal commas read as English ones", () => {
  // A header that arrives intact, should one ever: the local names themselves.
  const once = onceOn("de", codePage(OEM.de));
  const text = typeperfOn(LOCAL.de, { get: (ch) => Buffer.from(ch, "utf8") });
  assert.match(text, /\\\\PC\\Arbeitsspeicher\\Verfügbare Bytes/);
  assert.deepEqual(parseTypeperf(text, "C:", once.counters, once.seen), READ);
  assert.deepEqual(parseTypeperf(text, "C:", once.counters), READ, "and without the seen_ lines");
  const s = windowsStats(parseTypeperf(text, "C:", once.counters, once.seen), parseNvidia(""), once);
  assert.equal(Math.round(s.ram), 53);
  assert.equal(s.disk, 75);
});

// The header as typeperf writes it to a pipe, in each language's OEM code page, read as UTF-8.
for (const [lang, where] of [["de", "German, code page 850"], ["ja", "Japanese, code page 932"], ["zh", "Chinese, code page 936"], ["ru", "Russian, code page 866"]]) {
  test(`a non-English Windows: every counter is read from a header in the OEM code page (${where})`, () => {
    const page = codePage(OEM[lang]);
    const once = onceOn(lang, page);
    const text = typeperfOn(LOCAL[lang], page);
    // The memory counter's name isn't there to read: what came through is what its bytes make as UTF-8.
    assert.ok(!text.includes(cut(LOCAL[lang][3]).counter));
    assert.deepEqual(parseTypeperf(text, "C:", once.counters, once.seen), READ);
    // A machine without some counters (no Energy Meter, no "% Processor Performance"): the rest still.
    const have = [0, 1, 3, 4, 5, 6, 7];
    const less = onceOn(lang, page, have);
    assert.deepEqual(parseTypeperf(typeperfOn(LOCAL[lang], page, have), "C:", less.counters, less.seen), { ...READ, cpuW: null, cpuMHz: 2904 });
    // A computer's name in that language too (in 932 its bytes can hold a "\").
    const named = typeperfOn(LOCAL[lang], page, undefined, cut(LOCAL[lang][3]).counter);
    assert.deepEqual(parseTypeperf(named, "C:", once.counters, once.seen), READ);
  });
}

test("a mangled name can hold a backslash that isn't one, and the memory counter is still read", () => {
  // "利用可能なバイト数": "能" is 0x94 0x5C in code page 932.
  const page = codePage(OEM.ja), once = onceOn("ja", page);
  assert.match(once.seen[3].counter, /\\/);
  assert.equal(parseTypeperf(typeperfOn(LOCAL.ja, page), "C:", once.counters, once.seen).availBytes, 32186875904);
});

test("names that read the same once mangled go by the order typeperf was asked in", () => {
  // No letter of these names is in the OEM code page: each is written "_", so the two clock
  // counters read alike, and so do the two disk ones.
  const page = codePage(OEM.none), once = onceOn("ja", page);
  assert.deepEqual(once.seen[1], { object: "_______", counter: "________" });
  assert.deepEqual(once.seen[2].object, once.seen[1].object);
  const local = [...LOCAL.ja];
  local[2] = "\\プロセッサ情報(_Total)\\プロセッサ性能比";      // as long as "プロセッサ周波数"
  local[5] = "\\論理ディスク(*)\\空きメガの割合";                // as long as "空き領域の割合"
  const names = { ...LOCAL, x: local };
  const seen = WIN_COUNTERS.map((_, i) => ({ object: asRead(oem(cut(local[i]).object, page)), counter: asRead(oem(cut(local[i]).counter, page)) }));
  assert.deepEqual(seen[1], seen[2]);
  assert.deepEqual(seen[4], seen[5]);
  assert.deepEqual(parseTypeperf(typeperfOn(names.x, page), "C:", local, seen), READ);
});

test("names that read the same once mangled, and a column missing: no figure, never another counter's", () => {
  // As above, every letter "_". Counters 0, 1 and 2 read alike for "_Total", and 4 and 5 for every drive.
  const page = codePage(OEM.none);
  const local = [...LOCAL.ja];
  local[2] = "\\プロセッサ情報(_Total)\\プロセッサ性能比";
  local[5] = "\\論理ディスク(*)\\空きメガの割合";
  const seen = WIN_COUNTERS.map((_, i) => ({ object: asRead(oem(cut(local[i]).object, page)), counter: asRead(oem(cut(local[i]).counter, page)) }));
  const without = (...gone) => parseTypeperf(typeperfOn(local, page, WIN_COUNTERS.map((_, i) => i).filter((i) => !gone.includes(i))), "C:", local, seen);
  // typeperf was asked for all nine and left one out. The cores have instances of their own, so they are still read.
  assert.deepEqual(without(1), { ...READ, cpu: null, cpuMHz: null }, "the clock's column gone: not the % read as MHz");
  assert.deepEqual(without(2), { ...READ, cpu: null, cpuMHz: null });
  assert.deepEqual(without(0), { ...READ, cpu: null, cores: null, cpuMHz: null }, "the load's columns gone: not the clock read as the load");
  assert.deepEqual(without(4), { ...READ, diskFree: null, diskFreeMB: null, drives: null }, "% free gone: not the megabytes read as %");
  assert.deepEqual(without(5), { ...READ, diskFree: null, diskFreeMB: null, drives: null });
  // What reads like nothing else is still read.
  assert.deepEqual(without(8), { ...READ, cpuW: null });
});

test("mangled names are compared exactly: two letters can differ by the case of a byte", () => {
  // "ア" is 0x83 0x41 and "ヂ" 0x83 0x61 in code page 932: read as UTF-8, U+FFFD then "A" or "a".
  const page = new Map([["ア", Buffer.from("8341", "hex")], ["ヂ", Buffer.from("8361", "hex")]]);
  const local = WIN_COUNTERS.map(() => null);
  local[3] = "\\ア\\ア";       // the memory counter
  local[7] = "\\ア\\ヂ";       // the uptime
  const seen = local.map((l) => l && { object: asRead(oem(cut(l).object, page)), counter: asRead(oem(cut(l).counter, page)) });
  assert.deepEqual([seen[3].counter, seen[7].counter], ["\uFFFDA", "\uFFFDa"]);
  // typeperf left the memory column out: the uptime's isn't taken for it.
  const text = asRead('"(PDH-CSV 4.0)","\\\\PC\\', oem("ア", page), "\\", oem("ヂ", page), '"\r\n"x","7200"\r\n');
  const p = parseTypeperf(text, "C:", local, seen);
  assert.deepEqual([p.uptime, p.availBytes], [7200, null]);
});

test("a local name that comes with the computer's name before it is read the same", () => {
  // PDH gives "\\HOST\Object(instance)\Counter" on some machines.
  const page = codePage(OEM.ja);
  const hosted = LOCAL.ja.map((l) => `\\\\PC${l}`);
  const once = parseWinOnce(asRead("drive=C:\r\n", ...hosted.flatMap((l, i) => [`counter_${i}=${l}\r\n`, `seen_${i}=`, oem(cut(LOCAL.ja[i]).object, page), "\t", oem(cut(LOCAL.ja[i]).counter, page), "\r\n"])));
  assert.deepEqual(once.counters, hosted);
  assert.deepEqual(parseTypeperf(typeperfOn(LOCAL.ja, page), "C:", once.counters, once.seen), READ);
  assert.deepEqual(parseTypeperf(typeperfOn(LOCAL.ja, { get: (ch) => Buffer.from(ch, "utf8") }), "C:", once.counters), READ, "and an intact header by the names alone");
});

test("a column out of the order asked is still read by its name", () => {
  const page = codePage(OEM.de), once = onceOn("de", page);
  const { object, counter } = cut(LOCAL.de[3]);
  // The memory column last, after the Energy Meter's.
  const text = asRead('"(PDH-CSV 4.0)","\\\\PC\\', oem(cut(LOCAL.de[8]).object, page), "(RAPL_Package0_PKG)\\", oem(cut(LOCAL.de[8]).counter, page),
    '","\\\\PC\\', oem(object, page), "\\", oem(counter, page), '"\r\n"x","18000","32186875904"\r\n');
  const p = parseTypeperf(text, "C:", once.counters, once.seen);
  assert.deepEqual([p.cpuW, p.availBytes], [18, 32186875904]);
});

test("a header in the OEM code page isn't read without the names as typeperf writes them", () => {
  // What the seen_ lines are for: the local names alone don't say how a mangled header reads.
  const page = codePage(OEM.ja), once = onceOn("ja", page);
  assert.equal(parseTypeperf(typeperfOn(LOCAL.ja, page), "C:", once.counters).availBytes, null);
});

// On a Windows machine (the CI's, or a contributor's in any language): the real thing. A program's
// output is read as Herdr reads it: its bytes as UTF-8. What a machine can't do is a skip that
// says so, never a pass.
const onWindows = process.platform === "win32";
const run = (program, args) => spawnSync(program, args, { timeout: 60_000, windowsHide: true });
const ps = (command) => run("powershell", ["-NoProfile", "-NonInteractive", "-Command", command]);
const text = (r) => r.stdout?.toString("utf8") ?? "";
const said = (r) => `exit ${r.status}: ${(r.stderr?.toString("utf8") || r.error?.message || "").trim()}`;
const cantLoad = (r) => (r.error ? `no PowerShell to run here: ${r.error.message}` : /language mode/i.test(said(r)) ? "this PowerShell can't load a type (Constrained Language Mode)" : null);
// WIN_ONCE's own answer here, asked once for the two tests that need it.
let asked;
const realOnce = () => (asked ??= ps(WIN_ONCE));

test("on Windows: the C# compiles and writes a name's bytes straight to the pipe", { skip: !onWindows }, (t) => {
  // By itself, outside WIN_ONCE's try, which would swallow a compile error.
  const addType = WIN_ONCE.match(/Add-Type -TypeDefinition '[^']*' -ErrorAction Stop/)[0];
  const compiled = ps(`${addType}; [HerdrPdh]::Seen(7, '\\System\\X', '\\System\\System Up Time'); [HerdrPdh]::Seen(4, '\\LogicalDisk(*)\\X', '\\\\PC\\Disk (old)(*)\\Free (%)'); Write-Output compiled`);
  if (cantLoad(compiled)) return t.skip(cantLoad(compiled));
  assert.equal(compiled.status, 0, said(compiled));
  // Whole lines, in place among PowerShell's own: an object without an instance, and one with.
  assert.deepEqual(text(compiled).split(/\r?\n/).filter(Boolean), ["seen_7=System\tSystem Up Time", "seen_4=Disk (old)\tFree (%)", "compiled"]);
});

test("on Windows: WIN_ONCE writes UTF-8 without changing the console code page", { skip: !onWindows }, (t) => {
  const check = ps([
    "$before = [Console]::OutputEncoding.CodePage",
    WIN_ONCE,
    'Write-Output "probe=Память ü"',
    'Write-Output ("unchanged=" + ($before -eq [Console]::OutputEncoding.CodePage))',
  ].join("; "));
  if (cantLoad(check)) return t.skip(cantLoad(check));
  assert.equal(check.status, 0, said(check));
  assert.match(text(check), /^drive=/, "no BOM before the first key");
  assert.match(text(check), /^probe=Память ü$/m);
  assert.match(text(check), /^unchanged=True$/m);
});

test("on Windows: WIN_ONCE tells each counter's name here, and how typeperf will write it", { skip: !onWindows }, (t) => {
  const once = realOnce();
  if (cantLoad(once)) return t.skip(cantLoad(once));
  assert.equal(once.status, 0, said(once));
  const answer = parseWinOnce(text(once));
  assert.match(answer.drive, /^[A-Z]:$/);
  assert.ok(answer.ramTotal > 0);
  // PDH answers on GitHub's runners: there, no names is a failure. Elsewhere it can be the machine.
  if (!answer.counters && !process.env.GITHUB_ACTIONS) return t.skip("PDH gave no counter names on this machine");
  assert.ok(answer.counters, `the counters' names, from: ${JSON.stringify(text(once))}`);
  // Each counter this machine has, with its names as typeperf will write them.
  answer.counters.forEach((local, i) => assert.equal(Boolean(answer.seen?.[i]), Boolean(local), `counter ${i}: ${local}`));
  // Where a name is all ASCII, typeperf writes it as it is.
  answer.counters.forEach((local, i) => {
    if (local && /^[\x20-\x7e]*$/.test(local)) assert.ok(local.endsWith(`\\${answer.seen[i].counter}`) && local.includes(`\\${answer.seen[i].object}`), local);
  });
});

test("on Windows: typeperf's own header is read by the names WIN_ONCE told", { skip: !onWindows }, (t) => {
  const once = realOnce();
  const answer = once.status === 0 ? parseWinOnce(text(once)) : null;
  if (!answer?.counters) return t.skip("no counter names from WIN_ONCE on this machine to ask typeperf by");
  const perf = run("typeperf", [...winCounters(answer), ...TYPEPERF_TAIL]);
  const p = parseTypeperf(text(perf), answer.drive, answer.counters, answer.seen);
  // Its exit code isn't asked: typeperf ends with an error over one counter without valid data
  // (on GitHub's runners "System Up Time", 0xC0000BC6) with its sample there, and the read takes
  // that. No sample at all is a failure on those runners, where typeperf gives one, and elsewhere
  // a skip that says what it wrote.
  const wrote = `typeperf gave no sample (${said(perf)}); it wrote ${JSON.stringify(text(perf).slice(0, 2000))}`;
  const sampled = !perf.error && Object.values(p).some((v) => v != null);
  if (!sampled && !process.env.GITHUB_ACTIONS) return t.skip(wrote);
  assert.ok(sampled, wrote);
  // The counter a mangled header loses first: its name is past ASCII in most languages.
  assert.ok(p.availBytes > 0, `available memory, from: ${text(perf).slice(0, 2000)}`);
  // On a Windows whose names are all ASCII (English), the names change nothing.
  if (answer.counters.every((c) => !c || /^[\x20-\x7e]*$/.test(c))) assert.deepEqual(p, parseTypeperf(text(perf), answer.drive));
});

test("Linux and Windows count each NVIDIA index once, including a busy GPU after an idle one", () => {
  const rows = [
    '100, 74, 230.5, "Model A, OEM", 1410, 4096, 8192, 7',
    "0, 42, 20.5, Model B, 210, 0, 24576, 2",
  ];
  const lines = ["warning,bad,data,device,foo,bar,0,7", ...rows, rows[0]];
  const linux = parseSh("os=linux\n" + lines.map((line) => "nvcard=" + line).join("\n"));
  const windows = windowsStats({}, parseNvidia(lines.join("\r\n")), {});
  for (const s of [linux, windows]) {
    assert.deepEqual(s.more.gpus.map((g) => [g.index, g.gpuName]), [[2, "Model B"], [7, "Model A, OEM"]]);
    assert.equal(s.gpu, 50);
    assert.equal(s.temp, 74);
    assert.equal(s.gpuW, 251);
    assert.equal(s.more.vramUsed, 4 * 2 ** 30);
    assert.equal(s.more.vramTotal, 32 * 2 ** 30);
  }
});

test("with several GPUs the temperature stays the CPU's when it can be read, else the hottest GPU's", () => {
  const cards = "nvcard=10, 60, 50, X, 300, 10, 8192, 0\nnvcard=90, 74, 200, X, 900, 20, 8192, 1\n";
  const read = (sensor) => { const s = parseSh("os=linux\n" + sensor + cards); return [s.temp, s.tempFrom]; };
  assert.deepEqual(read("cpu_temp=51.0\nzone_temp=45.0\n"), [51, "CPU"]);
  assert.deepEqual(read("zone_temp=45.0\n"), [45, "CPU"]);
  assert.deepEqual(read(""), [74, "GPU max"]);
  assert.deepEqual(parseSh("os=linux\ncpu_temp=51.0\n" + cards).more.gpus.map((g) => g.gpuTemp), [60, 74]);
});

test("the shell script uses no character class that an old mawk doesn't know", () => {
  assert.doesNotMatch(SH, /\[\[:/);
});

test("missing GPU readings do not lower the mean or give partial totals", () => {
  const g = parseNvidia("N/A, 41, [N/A], X, 210, N/A, 8192, 0\n80, N/A, 100, X, 900, 2048, 8192, 1");
  assert.equal(g.gpu, 80);
  assert.equal(g.gpuTemp, 41);
  assert.equal(g.gpuW, null);
  assert.equal(g.vramUsed, null);
  assert.equal(g.vramTotal, 16 * 2 ** 30);
  assert.equal(g.gpuName, "X");
});

test("a change can move between GPUs while the average stays the same", () => {
  const key = (a, b, power) => shownKey(parseSh(
    `os=linux\nnvcard=${a},40,${power},X,300,0,8192,0\nnvcard=${b},40,20,X,300,0,8192,1`));
  assert.notEqual(key(100, 0, 24), key(0, 100, 24));
  assert.equal(key(100, 0, 24.01), key(100, 0, 24.02));
});

test("the Linux probe keeps all GPU rows in one call", { skip: process.platform === "win32" }, () => {
  // No real GPU's state: a suspended one on this computer would end the probe early.
  const probe = SH.slice(SH.indexOf("nv() {"), SH.indexOf('case "$(uname')).replaceAll("nvidia-smi", "mockgpu")
    .replace("/sys/bus/pci/drivers/nvidia", "/nonexistent");
  const script = 'exec 3>&2\nmockgpu() { echo "$@" >&3; cat; }\n' + probe + "\nnv";
  const input = "0, 40, 10, X, 300, 10, 2048, 0\n100, 75, 90, X, 900, 200, 2048, 1\n";
  const result = spawnSync("sh", ["-c", script], { input, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stderr.trim(), NVIDIA_ARGS.join(" "));
  assert.equal(parseSh(result.stdout).gpu, 50);
});

test("multi-GPU refreshes follow visible VRAM text and bar changes", () => {
  const key = (used, total = 8192, other = 0) => shownKey(parseSh(
    `os=linux\nnvcard=0,40,20,X,300,${used},${total},0\nnvcard=0,40,20,X,300,${other},8192,1`));
  assert.equal(key(1024), key(1025), "same text and rounded bar");
  assert.equal(key(1100, 8192), key(1100, 8193), "same capacity text and rounded bar");
  assert.notEqual(key(1023), key(1024), "12% to 13% with unchanged text");
  assert.notEqual(key(0), key(1), "zero to a tiny allocation");
  assert.notEqual(key(1024, 8192, 52), key(1025, 8192, 51), "per-card text changes at fixed total");
  assert.notEqual(key(26, 8192, 25), key(26, 8192, 26), "only combined text changes");
  assert.equal(key(110600, 163840), key(110700, 163840), "whole GiB above 100");
  assert.notEqual(key("N/A"), key(0), "missing to known");
});
