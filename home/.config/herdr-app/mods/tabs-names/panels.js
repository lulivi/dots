// In toolbar order. Width includes the icon, padding and label at 12.5 px.
// Files and Changes follow Herdr's preferences. Other panels opt in by layout id and mod.
// `toggle` is the command of this mod that does what the button does: its key is in the tooltip.
const definitions = [
  { id: "files", label: "Files", icon: "mods/files/file.svg", width: 64, workspace: true },
  { id: "search", mod: "project-search", label: "Search", icon: "mods/workspace-chrome/search.svg", width: 78, open: "project-search.open" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg", width: 86, workspace: true,
    variant: { mod: "git-panel", label: "Git", width: 54, toggle: "toggle-git" } },
  { id: "issues", mod: "issues", label: "Issues", icon: "mods/issues/issues.svg", width: 74 },
  { id: "database", mod: "database-explorer", label: "Databases", icon: "mods/database-explorer/database.svg", width: 102, toggle: "toggle-database" },
];

export function panelTools(body, workspace) {
  // Keep other panels a personal layout lists for restoration, without inventing buttons for them.
  const enabled = new Set(workspace ?? ["files", "changes"]);
  const buttons = [];
  for (const button of definitions) {
    const child = body?.children?.find(node => node.id === button.id);
    const mod = child?.content?.mod;
    const available = button.workspace ? enabled.has(button.id) : mod === button.mod;
    if (!child || child.hidden || !available) {
      enabled.delete(button.id);
      continue;
    }
    enabled.add(button.id);
    buttons.push(button.variant && button.variant.mod === mod ? { ...button, ...button.variant } : button);
  }
  return { buttons, enabled };
}
