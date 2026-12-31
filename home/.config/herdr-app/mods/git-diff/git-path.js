// Settings, Git Panel and Git Diff must agree on the same local folder.
export function directoryPath(value) {
  if (typeof value !== "string") return "";
  const path = value.replace(/\\/g, "/");
  // Keep the leading pair on network paths and the slash on filesystem roots.
  const network = /^\/\/[^/]/.test(path);
  const clean = path.replace(/\/{2,}/g, "/");
  if (/^(?:[A-Za-z]:)?\/$/.test(clean)) return clean;
  return (network ? "/" : "") + clean.replace(/\/$/, "");
}

export function directoryPrefix(path) {
  return path.endsWith("/") ? path : path + "/";
}

// Older entries can have repeated separators. Reading them never writes settings.
export function repositoryPaths(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.map(entry => ({
    ...entry,
    project: directoryPath(entry?.project),
    gitDir: directoryPath(entry?.gitDir),
    root: directoryPath(entry?.root),
  }));
}
