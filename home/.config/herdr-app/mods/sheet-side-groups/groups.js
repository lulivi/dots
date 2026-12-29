import { checking, setShared, shared } from "herdr";

const KEY = "space.groups.v1";

export function groupsState() {
  const value = shared(KEY);
  return {
    groups: Array.isArray(value?.groups) ? value.groups.filter(g => g && typeof g.id === "string" && typeof g.name === "string") : [],
    assignments: value?.assignments && typeof value.assignments === "object" && !Array.isArray(value.assignments) ? value.assignments : {},
  };
}

export function saveGroups(state) {
  if (!checking()) setShared(KEY, state);
}

export function moveGroup(id, direction) {
  const state = groupsState(), groups = [...state.groups];
  const index = groups.findIndex(g => g.id === id), target = index + direction;
  if (index < 0 || target < 0 || target >= groups.length) return;
  [groups[index], groups[target]] = [groups[target], groups[index]];
  saveGroups({ ...state, groups });
}

export function groupOverlay(action, extra = {}) {
  return { mod: "sheet-side-groups", kind: action === "move" ? "popup" : "dialog",
    width: action === "move" ? 240 : 380,
    props: { groupAction: action, ...extra } };
}
