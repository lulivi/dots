import { config, presets } from "./app-config.js";

export const presetIds = Object.keys(presets);
export const appId = entry => typeof entry === "string" ? entry : entry.id;
export const appLabel = entry => typeof entry === "string" ? presets[entry].label : entry.label;

export function readApps(text) {
  const doc = text == null ? { apps: [...presetIds] } : JSON.parse(text);
  // Keep the authored entries. The launcher expands them into platform-specific plans for execution.
  if (!Array.isArray(doc?.apps) || (doc.disabledApps !== undefined && !Array.isArray(doc.disabledApps))) {
    throw new Error("Expected an apps list and an optional disabledApps list.");
  }
  config(JSON.stringify({ apps: [...doc.apps, ...(doc.disabledApps ?? [])] }));
  return doc;
}

export function inactive(doc) {
  const disabled = doc.disabledApps ?? [];
  const ids = new Set([...doc.apps, ...disabled].map(appId));
  return [...disabled, ...presetIds.filter(id => !ids.has(id))];
}

export function toggle(doc, entry, on) {
  const without = list => list.filter(item => appId(item) !== appId(entry));
  return { ...doc, apps: on ? [...doc.apps, entry] : without(doc.apps),
    disabledApps: on ? without(doc.disabledApps ?? []) : [...(doc.disabledApps ?? []), entry] };
}

export function move(doc, index, step) {
  const apps = [...doc.apps];
  if (index < 0 || index >= apps.length || index + step < 0 || index + step >= apps.length) return doc;
  apps.splice(index + step, 0, apps.splice(index, 1)[0]);
  return { ...doc, apps };
}

export function saveLauncher(doc, original, entry) {
  if (!original) return { ...doc, apps: [...doc.apps, entry] };
  const replace = list => list.map(item => appId(item) === appId(original) ? entry : item);
  return { ...doc, apps: replace(doc.apps), disabledApps: replace(doc.disabledApps ?? []) };
}

export function launcher(original, platform, fields) {
  const entry = { ...original, id: fields.id.trim(), label: fields.label.trim(),
    targets: ["file", "folder"].filter(t => fields[t]), launch: { ...original?.launch } };
  const extensions = fields.extensions.split(",").map(s => s.trim()).filter(Boolean);
  if (extensions.length) entry.extensions = extensions;
  else delete entry.extensions;
  const lines = value => value.split(/\r?\n/).filter(s => s.length);
  const program = fields.program.trim();
  if (fields.bundle) entry.launch[platform] = { bundle: program };
  else {
    const at = lines(fields.at);
    entry.launch[platform] = { command: program, args: lines(fields.args), ...(at.length ? { at } : {}) };
  }
  return entry;
}
