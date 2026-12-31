// The core's document uses IDs local to its machine. Herdr's commands use
// qualified IDs, including for the split containers.
export function equalizePlan(document, space, tab, panes) {
  const prefix = space.machine ? space.machine + "/" : "";
  const local = id => id.slice(prefix.length);
  const root = document?.spaces?.find(s => s.id === local(space.id))
    ?.tabs?.find(t => t.id === local(tab))?.root;
  const seen = new Set();
  const leaves = [];
  const plan = [];

  function count(node) {
    if (!node?.id || seen.has(node.id) || node.hidden) throw new Error("Unexpected split tree");
    seen.add(node.id);
    if (node.type === "block") {
      leaves.push(prefix + node.id);
      return 1;
    }
    if (!["row", "column"].includes(node.type) || !node.children?.length) throw new Error("Unexpected split tree");
    const weights = node.children.map(count);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const current = node.children.map(child => child.size?.weight ?? 1);
    const currentTotal = current.reduce((sum, weight) => sum + weight, 0);
    const alreadyEqual = node.children.every((child, i) => child.size?.px == null &&
      Math.abs(current[i] / currentTotal - weights[i] / total) < 0.000001);
    if (!alreadyEqual) {
      node.children.forEach((child, i) => {
        if (child.size?.weight !== weights[i]) plan.push({ id: prefix + child.id, weight: weights[i] });
      });
    }
    return total;
  }

  count(root);
  if (leaves.length !== panes.length || leaves.some((id, i) => id !== panes[i])) {
    throw new Error("Panes changed");
  }
  return plan;
}
