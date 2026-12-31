// The status row stays mounted when the sidebar or an optional feature is hidden.
// Keep the layout file's hidden defaults so Herdr can load it without these packages.
import { platform } from "os";
import { appHome, layout, readTextFile, run, shared, setShared, watchFolder } from "herdr";

const KEY = "powertools.features";
const blocks = [
  ["database_explorer", "database", "database-explorer"],
  ["spotify_mini", "spotify-status", "spotify-mini"],
  ["machine_stats", "machine-stats", "machine-stats"],
  ["agent_usage", "usage-side", "agent-usage"],
  ["issues", "issues", "issues"],
];

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const match = find(child, id);
    if (match) return match;
  }
}

// The stack that shows the block now, when another of its children could be shown instead.
function stackShowing(node, id) {
  if (node?.type === "stack" && node.active === id && node.children[0].id !== id) return node;
  for (const child of node?.children ?? []) {
    const match = stackShowing(child, id);
    if (match) return match;
  }
}

// Only import the former options once, from the layout the person actually uses.
// Never write settings.json or overwrite a choice made during the read.
export async function importFeatures() {
  if (shared(KEY) != null) return;
  const name = shared("layout");
  const text = await readTextFile(appHome() + "/settings.json");
  const old = JSON.parse(text ?? "{}")?.layouts?.[name] ?? {};
  const prefs = {};
  for (const key of ["spotify_mini", "machine_stats", "agent_usage", "container_discovery"]) {
    if (typeof old[key] === "boolean") prefs[key] = old[key];
  }
  if (["10", "30", "60"].includes(old.stats_interval)) prefs.stats_interval = old.stats_interval;
  if (shared(KEY) == null && shared("layout") === name) setShared(KEY, prefs);
}

// Only check a manifest for a block whose visibility needs to change. Missing
// blocks reject both show and hide, even when a saved Show click exists.
export async function syncBlocks() {
  const mac = ["darwin", "macos"].includes(platform());
  const name = shared("layout");
  const prefs = shared(KEY);
  if (!prefs) return false;
  const tree = layout();
  const missing = await Promise.all(blocks.map(async ([key, id, mod]) => {
    const block = find(tree, id);
    const supported = key !== "spotify_mini" || mac;
    const on = supported && prefs[key] !== false;
    if (block?.content?.mod !== mod || Boolean(block.hidden) !== on) return;
    const manifest = await readTextFile(appHome() + "/mods/" + mod + "/mod.json").catch(() => null);
    if (shared("layout") !== name || (supported && shared(KEY)?.[key] !== false) !== on) return;
    if (manifest == null) return on;
    // A panel turned off while it is the one shown gives its place to the stack's first.
    const stack = on ? null : stackShowing(layout(), id);
    if (stack) run("layout.select", { stack: stack.id, child: stack.children[0].id });
    run(on ? "layout.show" : "layout.hide", { id });
  }));
  return missing.some(Boolean);
}

// A first installation has no saved Show click for Herdr to restore. Wait for
// a filesystem event only while a requested package is absent. No polling.
export function followBlocks(owner, cx) {
  const prefs = shared(KEY);
  if (!prefs) return;
  // A live update can load this mod before the layout adds its new blocks.
  // Track membership separately from visibility, which syncBlocks changes itself.
  const tree = layout();
  const signature = JSON.stringify(blocks.map(([key, id, mod]) =>
    [prefs[key] !== false, find(tree, id)?.content?.mod === mod]));
  if (signature === owner.featureSignature) return;
  owner.featureSignature = signature;
  const request = owner.featureRequest = {};
  cx.spawn(async cx => {
    await cx.sleep(0);
    if (request !== owner.featureRequest) return;
    owner.installWatch?.cancel();
    while (await syncBlocks()) {
      if (request !== owner.featureRequest) return;
      try {
        const watch = owner.installWatch = watchFolder(appHome() + "/mods");
        await watch;
        if (request !== owner.featureRequest) return;
        owner.installWatch = null;
        await cx.sleep(500); // Let Herdr finish discovering the new mod.
        if (request !== owner.featureRequest) return;
      } catch { return; } // A new layout activation also checks the manifests.
    }
  });
}
