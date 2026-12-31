// A bare repository has no checkout of its own. Its linked worktrees can be anywhere.
import { appHome, exec, home, readTextFile, shared } from "herdr";
import { sh } from "./sh.js";
import { probe } from "./git-guard.js";
import { repositoryPaths } from "./git-path.js";
import { nameError, READ, oid } from "./git.js";

export async function list(root, on) {
  const result = await exec("git", [...READ, "--git-dir", root, "worktree", "list", "--porcelain", "-z"], { cwd: root, on });
  if (result.code) throw new Error(result.stderr.trim() || "Couldn't list worktrees.");
  const places = [];
  for (const record of result.stdout.split("\0\0")) {
    const [first, ...fields] = record.split("\0");
    if (!first.startsWith("worktree ") || fields.some(f => f === "bare" || /^prunable( |$)/.test(f))) continue;
    const branch = fields.find(f => f.startsWith("branch refs/heads/"))?.slice(18);
    places.push({ path: first.slice(9), branch: branch ?? null });
  }
  return places;
}

export async function open(root, on, place) {
  const current = (await list(root, on)).find(p => p.path === place.path && p.branch === place.branch);
  const at = current && await probe(current.path, on);
  if (!at || at.common !== root || at.root !== current.path) throw new Error("The checkout changed. Refresh and choose it again.");
  return current.path;
}

export async function directory(root, on) {
  const raw = await readTextFile(`${appHome()}/settings.json`);
  let dir = (raw && JSON.parse(raw)?.worktrees?.directory) ?? "~/.herdr/worktrees";
  if (typeof dir !== "string") throw new Error("Check worktrees.directory in Settings.");
  dir = dir.replace(/\\/g, "/");
  if (/^~(\/|$)/.test(dir)) {
    const base = on ? (await sh(["-c", 'printf %s "$HOME"'], { on })).stdout : home();
    if (!base) throw new Error("Couldn't find the home folder.");
    dir = base.replace(/\\/g, "/") + dir.slice(1);
  }
  if (!/^(?:[a-z]:)?\//i.test(dir)) throw new Error("Check worktrees.directory in Settings.");
  const parts = root.split("/");
  const name = parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1);
  if (!name || name === "." || name === "..") throw new Error("Check the repository name.");
  return dir.replace(/\/+$/, "") + "/" + name;
}

export async function create(root, on, name, parent, start) {
  if (nameError(name) !== null || name === "HEAD") throw new Error("Enter a valid branch name.");
  if (!on && repositoryPaths(shared("git-panel.repositories")).some(item => item.gitDir === root))
    throw new Error("This repository uses an external worktree. Open its project folder.");
  if (parent !== await directory(root, on)) throw new Error("The worktree folder changed. Try again.");
  const path = parent + "/" + name.replaceAll("/", "-");
  const git = (...args) => exec("git", ["--git-dir", root, ...args], { cwd: root, on, timeout: 120000 });
  const bare = await git("rev-parse", "--is-bare-repository");
  if (bare.code || bare.stdout.trim() !== "true") throw new Error("The bare repository changed. Refresh and try again.");
  const tip = await git("rev-parse", "--verify", "refs/heads/" + name);
  if ((tip.code ? null : tip.stdout.trim()) !== start.tip) throw new Error("The branch changed. Refresh and try again.");
  if (!start.tip && !start.empty && !oid(start.sha)) throw new Error("Choose a commit first.");
  const args = start.tip ? [path, name] : start.empty ? ["--orphan", "-b", name, path] : ["-b", name, path, start.sha];
  const result = await git("worktree", "add", ...args);
  if (result.code) throw new Error(result.stderr.trim() || "Couldn't create the worktree.");
  return path;
}
