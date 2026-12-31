export function importGroups(legacy, spaceOrder) {
  const groups = Array.isArray(legacy?.groups) ? legacy.groups : [];
  const assignments = legacy?.assignments && typeof legacy.assignments === "object"
    ? legacy.assignments : {};
  const validGroups = groups.filter(g => g && typeof g.id === "string" && typeof g.name === "string");
  const groupIds = new Set(validGroups.map(g => g.id));
  const ordered = [...new Set([...spaceOrder, ...Object.keys(assignments)].filter(id => typeof id === "string" && id))];
  const machineOf = id => id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : null;
  const root = ordered.filter(id => !groupIds.has(assignments[id]));

  for (const group of validGroups) {
    const members = ordered.filter(id => assignments[id] === group.id);
    const machines = [...new Set(members.map(machineOf))];
    if (!machines.length) machines.push(null);
    for (const on of machines) {
      root.push({
        id: `legacy-${encodeURIComponent(group.id)}-${on === null ? "local" : `remote-${encodeURIComponent(on)}`}`,
        name: group.name,
        folded: Boolean(group.folded),
        on,
        spaces: members.filter(id => machineOf(id) === on),
      });
    }
  }
  return { root, projects: {} };
}
