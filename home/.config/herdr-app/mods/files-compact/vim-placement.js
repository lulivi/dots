export function rightmostPane(root, livePanes) {
  if (!root) throw new Error("Pane layout is not up to date");
  const leaves = [];
  function collect(node) {
    if (node?.type === "block") {
      leaves.push(node);
      return;
    }
    if (!["row", "column"].includes(node?.type) || !Array.isArray(node.children) || !node.children.length) {
      throw new Error("Unsupported pane layout");
    }
    for (const child of node.children) collect(child);
  }
  collect(root);
  if (leaves.length !== livePanes.length || leaves.some((node, i) =>
    node.id !== livePanes[i].pane || (node.content?.terminal ?? null) !== livePanes[i].terminal)) {
    throw new Error("Pane layout is not up to date");
  }
  let node = root;
  while (node.type !== "block") {
    if (node.type === "column" && node.children.length !== 1) {
      throw new Error("The right edge contains multiple panes");
    }
    node = node.children[node.children.length - 1];
  }
  return node.id;
}
