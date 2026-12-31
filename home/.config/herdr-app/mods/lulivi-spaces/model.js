// Folders for the spaces sidebar, kept in shared "space.folders":
//
//   { root:     [ spaceId | { id, name, folded, on, spaces: [spaceId] } ],   every folder, in order
//     projects: { projectKey: folderId } }  where a project was filed, for the next space opened on it
//
// Folders nest: shared "space.folders.parents" is { folderId: parentFolderId }. A folder with no parent is
// at the top; a folder's subfolders are the root's folders with it as their parent, in root order, and
// are drawn before its spaces. The nesting is a key of its own, so a sidebar that knows only one level
// (an older copy of this one) still reads and writes "space.folders" as it is, and shows every folder.
//
// A folder belongs to one machine (`on`: its name, null for this computer) and holds only that
// machine's spaces, so each machine has folders of its own; a subfolder is on its parent's machine.
// The root list holds every machine's entries; the sidebar draws each machine's part under its header.
//
// The sidebar, its menu and its naming dialog all change it through these functions:
// load(), change the copy, save().

import { shared, setShared } from "herdr";
import { importGroups } from "./groups-import.js";

export const KEY = "lulivi.space.folders";
export const PARENTS = "lulivi.space.folders.parents";
export const CREATE = "spaces-sidebar.create";

export function importLegacy(spaceOrder) {
  if (shared(KEY) == null) setShared(KEY, importGroups(shared("space.groups.v1"), spaceOrder));
}

const isFolder = (e) => e !== null && typeof e === "object";
const ref = (e) => (isFolder(e) ? e.id : e);
// A space's id says its machine: "<machine>/<id>" away, bare here.
export const machineOf = (id) => (id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : null);
const machineName = (v) => (typeof v === "string" && v !== "" ? v : null);
// The machine a project key is for: its value is a JSON [machine, path] after "repo:" or "dir:".
function keyMachine(key) {
  try { return machineName(JSON.parse(key.slice(key.indexOf(":") + 1))[0]); } catch { return undefined; }
}

export function clean(name) {
  return String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
}

// A copy of the stored model, repaired: anything malformed is dropped, a space listed twice stays where
// it's first. A folder holding another machine's spaces gives them to a folder of the same name on that
// machine, right after it: that is also how folders from before `on` existed are split.
export function load() {
  const raw = shared(KEY);
  const spacesSeen = new Set();
  const ids = new Set();
  const own = (id) => typeof id === "string" && id !== "" && !spacesSeen.has(id) && Boolean(spacesSeen.add(id));
  const root = [];
  for (const e of Array.isArray(raw?.root) ? raw.root : []) {
    if (typeof e === "string") {
      if (own(e)) root.push(e);
    } else if (isFolder(e) && typeof e.id === "string" && e.id !== "" && !ids.has(e.id)) {
      const spaces = (Array.isArray(e.spaces) ? e.spaces : []).filter(own);
      const on = "on" in e ? machineName(e.on) : spaces.length ? machineOf(spaces[0]) : null;
      const name = clean(e.name) || "Folder";
      const split = new Map([[on, { id: e.id, name, folded: Boolean(e.folded), on, spaces: [] }]]);
      for (const s of spaces) {
        const at = machineOf(s);
        if (!split.has(at)) split.set(at, { id: `${e.id}~${at ?? "local"}`, name, folded: Boolean(e.folded), on: at, spaces: [] });
        split.get(at).spaces.push(s);
      }
      for (const f of split.values()) if (!ids.has(f.id)) {
        ids.add(f.id);
        root.push(f);
      }
    }
  }
  const projects = {};
  const byId = new Map(root.filter(isFolder).map((f) => [f.id, f]));
  if (isFolder(raw?.projects)) for (const [k, v] of Object.entries(raw.projects)) {
    const f = byId.get(v);
    const on = keyMachine(k);
    if (!f || on === undefined) continue;
    // A project of another machine than its folder's: the split folder of the same name there.
    const there = f.on === on ? f : byId.get(`${v}~${on ?? "local"}`);
    if (there) projects[k] = there.id;
  }
  return { root, projects, parents: tree(root, shared(PARENTS)) };
}

// The parent links that hold: both folders there, on one machine, and no folder its own ancestor (a
// loop loses the link that closes it).
function tree(root, raw) {
  const byId = new Map(root.filter(isFolder).map((f) => [f.id, f]));
  const out = {};
  if (isFolder(raw)) for (const [id, p] of Object.entries(raw)) {
    const f = byId.get(id), up = byId.get(p);
    if (f && up && f !== up && f.on === up.on) out[id] = p;
  }
  for (const id of Object.keys(out)) {
    const seen = new Set([id]);
    for (let at = out[id]; at !== undefined; at = out[at]) {
      if (at === id) { delete out[id]; break; }
      if (seen.has(at)) break;
      seen.add(at);
    }
  }
  return out;
}

const canonParents = (parents) => JSON.stringify(Object.entries(parents ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// The same text for the same model, however the store orders an object's keys.
export function canon(m) {
  return JSON.stringify([
    m.root.map((e) => (isFolder(e) ? [e.id, e.name, e.folded, e.on, e.spaces] : e)),
    Object.entries(m.projects).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ]);
}

// Writes only a real change: every write redraws every mod. A store from before `on` is written once,
// so the machines worked out for its folders stay theirs.
export function save(m) {
  const old = (shared(KEY)?.root ?? []).some((e) => isFolder(e) && !("on" in e));
  const { parents = {}, ...rest } = m;
  const was = load();
  const folding = old || canon(rest) !== canon(was);
  const nesting = canonParents(tree(rest.root, parents)) !== canonParents(was.parents);
  if (!folding && !nesting) return false;
  if (folding) setShared(KEY, rest);
  if (nesting) setShared(PARENTS, tree(rest.root, parents));
  return true;
}

export const folders = (m) => m.root.filter(isFolder);
// The folders of one machine (null: this computer).
export const foldersOn = (m, on) => folders(m).filter((f) => f.on === (on ?? null));
export const folder = (m, id) => m.root.find((e) => isFolder(e) && e.id === id) ?? null;
export const folderOf = (m, space) => m.root.find((e) => isFolder(e) && e.spaces.includes(space)) ?? null;
export const has = (m, space) => m.root.includes(space) || Boolean(folderOf(m, space));
// The folder holding a folder (null: at the top), and the folders right inside one (null: the top's).
export const parentOf = (m, id) => m.parents?.[id] ?? null;
export const subfolders = (m, id) => folders(m).filter((f) => parentOf(m, f.id) === (id ?? null));
// Whether folder `id` is `ancestor` or inside it, however deep.
export function within(m, id, ancestor) {
  for (let at = id, n = 0; at && n <= m.root.length; at = parentOf(m, at), n++) if (at === ancestor) return true;
  return false;
}
// "Outer / Inner": a folder's name with its ancestors'. `label` names one folder.
export function path(m, id, label = (f) => f.name) {
  const names = [];
  for (let f = folder(m, id), n = 0; f && n <= m.root.length; f = folder(m, parentOf(m, f.id)), n++) names.unshift(label(f));
  return names.join(" / ");
}

function take(m, space) {
  for (const list of [m.root, ...folders(m).map((f) => f.spaces)]) {
    const i = list.indexOf(space);
    if (i !== -1) list.splice(i, 1);
  }
}

// Where in `list` a destination { start } | { before: ref } | { after: ref } points; the end otherwise.
// A ref is a space id or, at the root, a folder id.
function slot(list, { start, before, after }) {
  const at = (r) => list.findIndex((e) => ref(e) === r);
  if (start) return 0;
  if (before !== undefined && at(before) !== -1) return at(before);
  if (after !== undefined && at(after) !== -1) return at(after) + 1;
  return list.length;
}

// Puts a space at dest: { folder: id | null (the root), start | before | after }. A folder of another
// machine than the space's is refused.
export function moveSpace(m, space, dest = {}) {
  const f = dest.folder ? folder(m, dest.folder) : null;
  if (dest.folder && (!f || f.on !== machineOf(space))) return false;
  take(m, space);
  const list = f ? f.spaces : m.root;
  list.splice(slot(list, dest), 0, space);
  return true;
}

// Remembers where a space's project is filed now. `keys`: space id -> project key (null: nothing to
// remember it by). Out of every folder, the project is forgotten unless another of its spaces is still filed there.
export function remember(m, space, keys = {}) {
  const key = keys[space];
  if (!key) return;
  const f = folderOf(m, space);
  if (f) {
    m.projects[key] = f.id;
    return;
  }
  const was = folder(m, m.projects[key]);
  if (!was || !was.spaces.some((s) => keys[s] === key)) delete m.projects[key];
}

// A person's move: the space, the worktree spaces drawn under it (`kids`) right after it, and the memory.
export function file(m, space, dest, { kids = [], keys = {} } = {}) {
  if (!moveSpace(m, space, dest)) return false;
  const into = folderOf(m, space)?.id ?? null;
  let last = space;
  for (const kid of kids) {
    moveSpace(m, kid, { folder: into, after: last });
    last = kid;
  }
  remember(m, space, keys);
  return true;
}

// A newly discovered space follows its project's folder on the same machine.
export function admit(m, space, key) {
  if (has(m, space)) return false;
  const f = key ? folder(m, m.projects[key]) : null;
  (f && f.on === machineOf(space) ? f.spaces : m.root).push(space);
  return true;
}

// Drops the spaces `gone(id)` says are closed. Folders stay, empty or not.
export function prune(m, gone) {
  m.root = m.root.filter((e) => isFolder(e) || !gone(e));
  for (const f of folders(m)) f.spaces = f.spaces.filter((s) => !gone(s));
}

// A new folder on machine `on` (null: this computer), inside folder `parent` when given (on its machine).
export function addFolder(m, name, dest = { start: true }, on = null, parent = null) {
  const up = parent ? folder(m, parent) : null;
  const f = { id: `fd${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, name: clean(name) || "Folder", folded: false, on: up ? up.on : machineName(on), spaces: [] };
  m.root.splice(slot(m.root, dest), 0, f);
  if (up) (m.parents ??= {})[f.id] = up.id;
  return f.id;
}

export function renameFolder(m, id, name) {
  const f = folder(m, id);
  if (!f || !clean(name)) return false;
  f.name = clean(name);
  return true;
}

// Moves a folder: { into: folderId } makes it that folder's last subfolder; { start | before | after }
// puts it beside an entry, in the folder that entry is in; otherwise last at the top. A folder of another
// machine, the folder itself or one inside it is refused.
export function moveFolder(m, id, dest = {}) {
  const i = m.root.findIndex((e) => isFolder(e) && e.id === id);
  if (i === -1 || dest.before === id || dest.after === id) return false;
  const near = dest.before ?? dest.after;
  let parent = null;
  if (dest.into !== undefined) parent = dest.into;
  else if (near !== undefined) parent = folder(m, near) ? parentOf(m, near) : folderOf(m, near)?.id ?? null;
  if (parent !== null) {
    const up = folder(m, parent);
    if (!up || up.on !== m.root[i].on || within(m, parent, id)) return false;
  }
  const [f] = m.root.splice(i, 1);
  m.root.splice(dest.into !== undefined ? m.root.length : slot(m.root, dest), 0, f);
  m.parents ??= {};
  if (parent === null) delete m.parents[id];
  else m.parents[id] = parent;
  return true;
}

// Removes a folder; what it held takes its place: its spaces and subfolders go to its parent (in the
// root, where it was). Nothing is closed.
export function removeFolder(m, id) {
  const i = m.root.findIndex((e) => isFolder(e) && e.id === id);
  if (i === -1) return false;
  m.parents ??= {};
  const gone = m.root[i];
  const up = folder(m, parentOf(m, id));
  const kids = subfolders(m, id);
  for (const k of kids) {
    if (up) m.parents[k.id] = up.id;
    else delete m.parents[k.id];
  }
  delete m.parents[id];
  if (up) {
    m.root.splice(i, 1);
    up.spaces.push(...gone.spaces);
  } else {
    m.root = m.root.filter((e) => !kids.includes(e));
    m.root.splice(m.root.indexOf(gone), 1, ...kids, ...gone.spaces);
  }
  for (const [k, v] of Object.entries(m.projects)) if (v === id) {
    if (up) m.projects[k] = up.id;
    else delete m.projects[k];
  }
  return true;
}

export function setFolded(m, id, folded) {
  const f = folder(m, id);
  if (f) f.folded = Boolean(folded);
}
