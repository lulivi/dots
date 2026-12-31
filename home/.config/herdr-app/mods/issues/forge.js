// Which service a repository is on: hub.js reads and writes GitHub's issues and forgejo.js those of a
// Forgejo server, with the same functions. A repository's name says which: one that starts with
// `forgejo:` is Forgejo's.
import * as hub from "./hub.js";
import * as forgejo from "./forgejo.js";

const forgeOf = repo => forgejo.is(repo) ? forgejo : hub;
export const forgeName = repo => forgejo.is(repo) ? "Forgejo" : "GitHub";
// A repository's name as people write it.
export const repoName = repo => forgejo.is(repo) ? forgejo.repoName(repo) : repo;

// The repository of a git root: { repo, error, forge }, `repo` null with the reason in `error` when it
// isn't found, and `forge` the name of the service that was asked last. Forgejo is asked first, and takes
// only a repository whose main remote is there: `gh` would take one with any remote on GitHub, also when
// that is just a mirror. `go()` is asked before each program after the first: once it says no, nothing
// more is run and the answer is null.
export async function repoOf(root, on, go) {
  const there = await forgejo.repoOf(root, on, go);
  if (!there) return null;
  if (there.repo || there.error) return { ...there, forge: "Forgejo" };
  return go() ? { ...(await hub.repoOf(root, on)), forge: "GitHub" } : null;
}

// Change a Forgejo repository's issues with this login from now on: the one that read those the panel shows.
export const keepLogin = forgejo.keepLogin;
// The one that a change begun now goes out with, for each of its steps below. Undefined for GitHub: `gh` has its own.
export const loginOf = forgejo.loginOf;

// Forgejo can remove a label by number even when its name cannot go in an address.
export function checkLabelName(repo, name) {
  if (!forgejo.is(repo)) hub.checkLabelName(name);
}

export const readIssues = (repo, ...rest) => forgeOf(repo).readIssues(repo, ...rest);
export const readIssue = (repo, ...rest) => forgeOf(repo).readIssue(repo, ...rest);
export const writeIssue = (repo, ...rest) => forgeOf(repo).writeIssue(repo, ...rest);
export const listLabels = (repo, ...rest) => forgeOf(repo).listLabels(repo, ...rest);
export const labelsOf = (repo, ...rest) => forgeOf(repo).labelsOf(repo, ...rest);
export const createLabel = (repo, ...rest) => forgeOf(repo).createLabel(repo, ...rest);
export const addLabel = (repo, ...rest) => forgeOf(repo).addLabel(repo, ...rest);
export const addListed = (repo, ...rest) => forgeOf(repo).addListed(repo, ...rest);
export const removeLabel = (repo, ...rest) => forgeOf(repo).removeLabel(repo, ...rest);
