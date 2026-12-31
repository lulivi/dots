// remote-run.js against a real `sh` and `node`, in a scratch folder standing in for the other
// machine's home. Herdr's `exec` is a stand-in that runs the command there and counts the calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRemote, prepareRemote, utf8Length, REMOTE_DIR } from "./remote-run.js";

const hasSh = spawnSync("sh", ["-c", "true"]).status === 0;
const opts = { skip: hasSh ? false : "no sh here" };

const win = process.platform === "win32";

function machine({ envArgs = win } = {}) {
  const home = mkdtempSync(join(tmpdir(), "remote-run-"));
  const env = { ...process.env, HOME: home, ...(win && { USERPROFILE: home, MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*" }) };
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push(args[1].split("\n")[0]);
    let childEnv = env;
    if (envArgs) {
      // Git for Windows' sh reinterprets quotes and backslashes on a Windows command line.
      // Only the wrapper goes there. The inner sh receives the original arguments via exec.
      childEnv = { ...env };
      const setup = [], refs = [];
      for (let i = 1; i < args.length; i++) {
        const name = `_RR_ARG_${i}`;
        if (args[i] === "") delete childEnv[name];
        else childEnv[name] = args[i];
        setup.push(`_a${i}=$${name}; unset ${name}`);
        refs.push(`"$_a${i}"`);
      }
      args = ["-c", [...setup, `exec sh -c ${refs.join(" ")}`].join("; ")];
    }
    const r = spawnSync(cmd, args, { cwd: home, encoding: "utf8", env: childEnv });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return { home, calls, exec, done: () => rmSync(home, { recursive: true, force: true }) };
}

// A script that prints its arguments and TZ, with letters outside ASCII so bytes and characters differ.
const script = (tag = "") => prepareRemote(`// ${tag} é ü 😀 ${"x".repeat(300)}\nconsole.log(JSON.stringify({ args: process.argv.slice(2), tz: process.env.TZ ?? null }));\n`);
const files = (m) => (existsSync(join(m.home, REMOTE_DIR)) ? readdirSync(join(m.home, REMOTE_DIR)).sort() : []);

test("the real collector runs from the remote copy even beyond the inline argument limit", opts, async () => {
  const m = machine();
  try {
    const source = readFileSync(new URL("./collect.mjs", import.meta.url), "utf8");
    const samples = [source];
    if (source.length <= 128 * 1024) samples.push(source + "\n//" + " ".repeat(128 * 1024 - source.length));
    for (const sample of samples) {
      const collector = prepareRemote(sample);
      const r = await runRemote(m.exec, "box", collector, ["--help"]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stderr, "");
      assert.match(r.stdout, /^usage: node collect\.mjs /);
      assert.equal(readFileSync(join(m.home, collector.path), "utf8"), collector.text);
    }
  } finally { m.done(); }
});

test("the shell wrapper copies and executes a script with shell metacharacters byte for byte", opts, async () => {
  const m = machine({ envArgs: true });
  try {
    const payload = (String.raw`\\ \" " ' $VAR *` + "\n").repeat(900);
    const collector = prepareRemote("process.stdout.write(String.raw`" + payload + "`);\n");
    const r = await runRemote(m.exec, "box", collector, []);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(readFileSync(join(m.home, collector.path)), Buffer.from(collector.text));
    assert.deepEqual(Buffer.from(r.stdout), Buffer.from(payload));
  } finally { m.done(); }
});

test("the first run copies the script in pieces and runs it; the next one runs the copy", opts, async () => {
  const m = machine();
  try {
    const collector = script();
    const r = await runRemote(m.exec, "box", collector, ["--limits"], { tz: "Europe/Berlin", chunk: 100 });
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.args, ["--limits"]);
    // Git for Windows' sh keeps TZ from a Windows program it starts; a real machine passes it on.
    if (!win) assert.equal(out.tz, "Europe/Berlin");
    assert.equal(readFileSync(join(m.home, collector.path), "utf8"), collector.text);
    assert.deepEqual(files(m), [collector.path.split("/").pop()]); // no part left
    const copied = m.calls.length;
    assert.ok(copied > 5, `${copied} calls`);
    const again = await runRemote(m.exec, "box", collector, [], {});
    assert.deepEqual(JSON.parse(again.stdout), { args: [], tz: null });
    assert.equal(m.calls.length, copied + 1); // one call: the copy is used
  } finally { m.done(); }
});

test("a copy that went away, or isn't whole, is copied again", opts, async () => {
  const m = machine();
  try {
    const collector = script();
    await runRemote(m.exec, "box", collector, []);
    const file = join(m.home, collector.path);
    rmSync(file);
    assert.equal((await runRemote(m.exec, "box", collector, [])).code, 0);
    writeFileSync(file, collector.text + collector.text); // two copies written into one
    assert.equal((await runRemote(m.exec, "box", collector, [])).code, 0);
    assert.equal(readFileSync(file, "utf8"), collector.text);
    writeFileSync(file, collector.text.slice(0, 50));
    assert.equal((await runRemote(m.exec, "box", collector, [])).code, 0);
    assert.equal(readFileSync(file, "utf8"), collector.text);
  } finally { m.done(); }
});

test("two copies at once each write their own part, and the copy is whole", opts, async () => {
  const m = machine();
  try {
    const collector = script();
    // Turns taken strictly: every call of one copy, then the other's, interleaved.
    const [a, b] = await Promise.all([runRemote(m.exec, "a", collector, [], { chunk: 64 }), runRemote(m.exec, "b", collector, [], { chunk: 64 })]);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(b.code, 0, b.stderr);
    assert.equal(readFileSync(join(m.home, collector.path), "utf8"), collector.text);
    assert.deepEqual(files(m), [collector.path.split("/").pop()]);
  } finally { m.done(); }
});

test("a new copy deletes copies no host ran for two weeks and parts left for an hour, not a recent one", opts, async () => {
  const m = machine();
  try {
    const older = script("older"), recent = script("other host"), collector = script("new");
    await runRemote(m.exec, "box", older, []);
    await runRemote(m.exec, "box", recent, []);
    const dir = join(m.home, REMOTE_DIR);
    const old = new Date(Date.now() - 20 * 86_400_000);
    utimesSync(join(m.home, older.path), old, old);
    writeFileSync(join(dir, "collect-x.mjs.stale.part"), "x");
    utimesSync(join(dir, "collect-x.mjs.stale.part"), old, old);
    writeFileSync(join(dir, "collect-y.mjs.busy.part"), "y"); // another copy, still being written
    await runRemote(m.exec, "box", collector, []);
    assert.deepEqual(files(m), ["collect-y.mjs.busy.part", ...[recent, collector].map((t) => t.path.split("/").pop())].sort());
    // A run keeps a copy from being old: the older one, run again, is copied and stays.
    await runRemote(m.exec, "box", older, []);
    utimesSync(join(m.home, recent.path), old, old);
    await runRemote(m.exec, "box", recent, []); // run, so touched
    await runRemote(m.exec, "box", script("newer"), []);
    assert.ok(files(m).includes(recent.path.split("/").pop()));
  } finally { m.done(); }
});

test("a failed piece is an error, and what node says is passed on", opts, async () => {
  const m = machine();
  try {
    const failing = async (cmd, args, o) => (args[1].startsWith("printf") ? { code: 1, stdout: "", stderr: "No space left on device\n" } : m.exec(cmd, args, o));
    await assert.rejects(runRemote(failing, "box", script(), [], { chunk: 100 }), /No space left/);
    const r = await runRemote(m.exec, "box", prepareRemote("process.stderr.write('bad flag\\n'); process.exit(2);"), []);
    assert.equal(r.code, 2);
    assert.equal(r.stderr, "bad flag\n");
  } finally { m.done(); }
});

test("a machine without node says so, and gets no copy", opts, async () => {
  const m = machine();
  try {
    // `command -v node` finds nothing there.
    const noNode = (cmd, args, o) => m.exec(cmd, ["-c", "command() { return 1; }\n" + args[1], ...args.slice(2)], o);
    const r = await runRemote(noNode, "box", script(), []);
    assert.equal(r.code, 127);
    assert.match(r.stderr, /node: not found/);
    assert.deepEqual(files(m), []);
    assert.equal(m.calls.length, 1);
  } finally { m.done(); }
});

test("utf8Length counts what wc -c counts", () => {
  assert.equal(utf8Length("aé😀€"), 1 + 2 + 4 + 3);
});

test("revoking permission during a copy stops the remote launch", async () => {
  let allowed = true, runs = 0, pieces = 0;
  const exec = async (_cmd, args) => {
    if (args[1].includes("exec node")) { runs++; return { code: 97 }; }
    pieces++;
    allowed = false;
    return { code: 0 };
  };
  await assert.rejects(runRemote(exec, "box", prepareRemote("source"), ["--agy-quota-network"], { chunk: 2, current: () => allowed }), /settings changed/i);
  assert.equal(runs, 1);
  assert.equal(pieces, 1);
});
