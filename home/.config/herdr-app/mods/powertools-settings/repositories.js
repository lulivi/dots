// The project is where the terminal starts. Only Git uses the other two paths.
import { exec, home, shared, setShared } from "herdr";
import { directoryPath, directoryPrefix, repositoryPaths } from "./git-path.js";

const KEY = "git-panel.repositories";
export function saved() {
  return repositoryPaths(shared(KEY));
}

export function display(value) {
  const base = directoryPath(home()), prefix = directoryPrefix(base);
  return value === base ? "~" : value.startsWith(prefix) ? "~/" + value.slice(prefix.length) : value;
}

function path(value) {
  const text = value.trim().replace(/\\/g, "/").replace(/^~(\/+|$)/, (_, slash) => {
    const base = directoryPath(home());
    return slash ? directoryPrefix(base) : base;
  });
  if (!/^(?:[A-Za-z]:)?\//.test(text) || /[\x00-\x1f]|(?:^|\/)\.{1,2}(?:\/|$)/.test(text)) return null;
  return directoryPath(text);
}

export async function save(values, original, unchanged = () => true) {
  const entry = {};
  for (const key of ["project", "gitDir", "root"]) {
    entry[key] = path(values[key]);
    if (!entry[key]) return { key, error: "Enter an absolute path or a path starting with ~." };
  }
  const { project, gitDir, root } = entry;
  if (project === gitDir || root === gitDir) return { key: "gitDir", error: "Keep the Git directory separate from the project and worktree." };
  let key = "project";
  try {
    const git = async (cwd, ...args) => {
      const result = await exec("git", args, { cwd });
      if (result.code) throw new Error(result.stderr.trim() || "Check the folder and try again.");
      return result.stdout.trim();
    };
    await git(project, "--version");
    key = "gitDir";
    if (await git(gitDir, "--git-dir", gitDir, "rev-parse", "--is-bare-repository") !== "true")
      return { key, error: "Choose a bare Git repository." };
    key = "root";
    await git(root, "--git-dir", gitDir, "--work-tree", root, "rev-parse", "--show-toplevel");
  } catch (e) { return { key, error: String(e.message ?? e) }; }

  // The fields stay editable while Git checks the folders.
  if (!unchanged()) return { error: "The paths changed during the check. Review them and save again." };
  const entries = saved();
  const index = original ? entries.findIndex(item => same(item, original)) : -1;
  if (original && index < 0) return { error: "This entry changed. Cancel and open it again." };
  for (const key of ["project", "gitDir"]) {
    if (entries.some((item, i) => i !== index && item[key] === entry[key]))
      return { key, error: "This folder already has an entry. Edit that entry instead." };
  }
  if (index < 0) entries.push(entry);
  else entries[index] = entry;
  setShared(KEY, entries);
  return null;
}

const same = (a, b) => a.project === b.project && a.gitDir === b.gitDir && a.root === b.root;
export function forget(entry) {
  setShared(KEY, saved().filter(item => !same(item, entry)));
}
