// Shared with git-diff. Check the checkout and any refs a write was based on.
import { exec, shared } from "herdr";
import { sh } from "./sh.js";
import { directoryPath, directoryPrefix, repositoryPaths } from "./git-path.js";

// Only local project folders opt in. Never infer a worktree from a bare directory.
export function mapping(cwd, on) {
  if (on || !cwd) return null;
  const entries = repositoryPaths(shared("git-panel.repositories"));
  if (!entries.length) return null;
  const path = directoryPath(cwd);
  let match = null;
  for (const entry of entries) {
    if (!entry.project || !entry.gitDir || !entry.root) continue;
    // Opening the Git directory itself always shows its linked worktrees.
    if (path === entry.gitDir) return null;
    if (path !== entry.project && !path.startsWith(directoryPrefix(entry.project))) continue;
    if (!match || entry.project.length > match.project.length) match = entry;
  }
  return match;
}

// A saved diff or a dialog can outlive a change in Settings.
export function gitArgs(repo, root, on) {
  if (!repo.root) {
    if (repo.gitDir !== root) throw new Error("Open the bare repository again.");
    return ["--git-dir", root];
  }
  const current = mapping(repo.project, on);
  if (!current || current.project !== repo.project || current.gitDir !== repo.gitDir || current.root !== root || repo.root !== root)
    throw new Error("The Git settings changed. Open the project again.");
  return ["--git-dir", repo.gitDir, "--work-tree", root];
}

// Pass the same paths to all Git commands in a script, including both sides of a pipe.
export function gitScript(req, script, name, ...args) {
  gitArgs(req.repo, req.root, req.on);
  const setup = req.repo.root ? 'export GIT_DIR="$1" GIT_WORK_TREE="$2"; shift 2; ' : 'export GIT_DIR="$1"; shift; ';
  return ["-c", setup + script, name, req.repo.gitDir, ...(req.repo.root ? [req.root] : []), ...args];
}

// Start the shell on the target machine even when the checkout has disappeared.
// Git's C-locale discovery error distinguishes a missing folder from a denied chdir.
const PROBE = `
export LC_ALL=C
unset CDPATH
if [ -n "$2" ]; then
  [ "$(git --git-dir "$2" rev-parse --is-bare-repository)" = true ] || { echo "Check the bare Git directory in Power Tools Settings." >&2; exit 1; }
  export GIT_DIR="$2" GIT_WORK_TREE="$1"
  top=$1
elif ! top=$(git -C "$1" rev-parse --show-toplevel); then
  if [ "$3" = discover ] && [ "$(git -C "$1" rev-parse --is-bare-repository 2>/dev/null)" = true ]; then
    git -C "$1" rev-parse --absolute-git-dir || exit 1
    exit 4
  fi
  exit 3
fi
cd -P "$1" || exit 1
dir=$(git rev-parse --absolute-git-dir) || exit 1
common=$(git rev-parse --git-common-dir) || exit 1
common=$(cd -P "$common" && pwd -P) || exit 1
# Git for Windows' shell names it /c/Users/..., which a Windows program can't open: as Git does.
if command -v cygpath >/dev/null 2>&1; then common=$(cygpath -m "$common") || exit 1; fi
printf '%s\\n' "$top" "$dir" "$common"
for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
  if [ -e "$dir/$f" ]; then echo "$f"; fi
done`;
const UNDER_WAY = { "rebase-merge": "Rebase", "rebase-apply": "Rebase", MERGE_HEAD: "Merge", CHERRY_PICK_HEAD: "Cherry-pick", REVERT_HEAD: "Revert", BISECT_LOG: "Bisect" };

export async function probe(cwd, on, repo = null, discover = false) {
  if (!cwd) return null;
  if (repo) gitArgs(repo, cwd, on);
  const r = await sh(["-c", PROBE, "git-probe", cwd, repo?.gitDir ?? "", discover ? "discover" : ""], { on });
  if (r.code === 4) {
    const root = r.stdout.trimEnd();
    return { root, dir: root, common: root, repo: { gitDir: root } };
  }
  if (r.code !== 0) {
    const message = r.stderr.trim();
    if (r.code === 3 && (
      message === `fatal: cannot change to '${cwd}': No such file or directory` ||
      message === `fatal: cannot change to '${cwd}': Not a directory` ||
      /^fatal: not a git repository(?: \(|:|$)/.test(message) ||
      message === "fatal: this operation must be run in a work tree"
    )) return null;
    throw new Error(message || "Couldn't read the Git checkout");
  }
  const [root, dir, common, ...rest] = r.stdout.split("\n");
  if (!root) return null;
  return { root, dir, common, ...(repo && { repo }), state: UNDER_WAY[rest.find((line) => UNDER_WAY[line])] ?? null };
}

export async function guard(root, on, git, expect, checkOperation = true, repo = null) {
  if (checkOperation || repo) {
    const at = await probe(root, on, repo);
    if (!at || at.root !== root) return "This is no longer the same Git checkout";
    if (checkOperation && at.state) return `${at.state} in progress: finish or abort it in a terminal first`;
  }
  if (!expect) return null;
  if ("branch" in expect) {
    // --short can say "heads/main" when a tag is called main too.
    const head = await git(["symbolic-ref", "-q", "HEAD"]);
    const branch = head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, "") : null;
    if (branch !== (expect.branch ?? null)) return `The branch changed (now ${branch ?? "no branch"}): nothing was done`;
  }
  for (const [name, sha] of expect.refs ?? []) {
    const now = await git(["rev-parse", "-q", "--verify", name]);
    const found = now.code === 0 ? now.stdout.trim() : null;
    if (found !== sha) return `${name} is not what it was a moment ago: nothing was done`;
  }
  return null;
}
