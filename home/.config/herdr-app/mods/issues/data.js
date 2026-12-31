// What the open issues of a repository say, and the ways to group them. forge.js reads and writes
// them; here is when a write is right: one priority label an issue, none made without a yes
// (setPriority), and no title or body saved over someone else's (editIssue).
// Nothing touches the app but `exec`, so it runs under `node`.
//
// Any repository works without settings: GitHub's own issue types, "blocked by" relations and
// sub-issues come first, and labels are read by the spellings repositories commonly use
// (priorityOf, typeOf, areaOf, isBlockedLabel below).

import { readIssues, readIssue, writeIssue, labelsOf, listLabels, checkLabelName, addLabel, removeLabel, createLabel as makeLabel, forgeName, repoName, loginOf } from "./forge.js";

// Does the error of `gh` or `tea` say that its login can't see the repository (any more), or that it has
// none? Not when the server is out of reach or the rate limit is used up: that passes, and says nothing
// about access.
export function isDenied(error) {
  return !/rate limit/i.test(error) && /could not resolve to a repository|bad credentials|http 40[13]\b|gh auth login|tea login add|saml enforcement|not accessible by/i.test(error);
}

// The open issues (the last changed, at most 500), how many there are in all (`total`), and whether
// the repository has priority labels (`ranked`): among its first 100, also the ones no open issue
// carries, or on an open issue. With Forgejo also the `login` that read them, for keepLogin(). `go()` is
// asked before each page after the first: once it says no, nothing more is run and the answer is null.
export async function fetchIssues(repo, root, on, go = () => true) {
  const read = await readIssues(repo, root, on, go);
  if (!read) return null;
  const issues = read.nodes.map(n => normalize(n, read.own));
  return { issues, total: read.total, ranked: read.labels.some(isPriority) || issues.some(i => i.priority !== null), login: read.login };
}

// ---- What labels say, by common conventions ----

// Words that name a priority level, after a `priority` prefix or before a `priority` suffix.
// Kubernetes' names (`priority/critical-urgent`...) are among them.
const PRIORITY_WORDS = [
  ["critical", "urgent", "blocker", "highest", "showstopper", "critical-urgent"],
  ["high", "important", "major", "important-soon"],
  ["medium", "normal", "moderate", "mid", "important-longterm"],
  ["low", "lowest", "minor", "trivial", "backlog", "someday", "awaiting-more-evidence"],
];

function priorityWord(word) {
  const w = word.trim().replace(/\s+/g, "-");
  const n = /^p?([0-9])$/.exec(w);
  if (n) return Math.min(3, Number(n[1]));
  const k = PRIORITY_WORDS.findIndex(words => words.includes(w));
  return k < 0 ? null : k;
}

// The priority a label names, 0 (most urgent) to 3, or null: `priority:P1`, `P1`, `P1: High`,
// `priority-2`, `priority: high`, `priority/critical-urgent`, `high priority`, `prio:low`...
// Levels past 3 (`P4`) count as 3. A word joined to it must name a level too (`p1-high`): `p5.js` and
// `p4-spec` are names, and setting a priority would take such a label off the issue.
export function priorityOf(name) {
  const s = name.trim().toLowerCase();
  const bare = /^p([0-9])(?![a-z0-9.])(?:[-_](\S.*))?/.exec(s);
  if (bare) return bare[2] && priorityWord(bare[2]) === null ? null : Math.min(3, Number(bare[1]));
  const before = /^(?:priority|prio|pri)\s*[:/\-_ ]\s*(.+)$/.exec(s);
  if (before) return priorityWord(before[1]);
  const after = /^(.+?)[\s\-_]+priority$/.exec(s);
  if (after) return priorityWord(after[1]);
  return null;
}

// A type label's name without its prefix (`type:bug`, `kind/feature`, or one of the common
// bare type names), or null.
export const TYPE_ORDER = ["bug", "security", "performance", "feature", "enhancement", "task", "refactor", "tech-debt", "chore", "documentation", "question"];

export function typeOf(name) {
  const m = /^(?:type|kind)\s*[:/]\s*(.+)$/i.exec(name.trim());
  if (m) return m[1].trim();
  return TYPE_ORDER.includes(name.trim().toLowerCase()) ? name.trim() : null;
}

// An area label's name without its prefix (`area:ui`, `area/ui`, `component:api`, `scope:docs`), or null.
export function areaOf(name) {
  const m = /^(?:area|component|scope)\s*[:/]\s*(.+)$/i.exec(name.trim());
  return m ? m[1].trim() : null;
}

// Does a label say that an issue can't go on: `blocked`, `blocked: upstream`, `blocked by design`,
// `status: blocked`, `S-blocked`? Not `unblocked`, `blocker` or `blocked users`, which say something else.
export function isBlockedLabel(name) {
  const s = name.trim().toLowerCase().replace(/^(?:status|state|s)\s*[:/\-]\s*/, "");
  return /^blocked(?:$|\s*[:/(]|[\s\-_]+(?:by|on|upstream|external|externally)(?![a-z0-9]))/.test(s);
}

// What an issue's labels (and GitHub issue type, which wins over type labels) say.
export function classify(names, issueType = null) {
  const levels = names.map(priorityOf).filter(p => p !== null);
  return {
    priority: levels.length ? Math.min(...levels) : null,
    areas: [...new Set(names.map(areaOf).filter(Boolean))],
    types: issueType ? [issueType] : [...new Set(names.map(typeOf).filter(Boolean))],
  };
}

// The look a priority label gets when a repository has none at all.
export const PRIORITY_LABELS = [
  { name: "priority:P0", color: "b60205", description: "Urgent: breaks things or blocks other work" },
  { name: "priority:P1", color: "d93f0b", description: "High: next in the current line of work" },
  { name: "priority:P2", color: "fbca04", description: "Medium: when its turn comes" },
  { name: "priority:P3", color: "c2e0c6", description: "Low: when there is time, or still an idea" },
];

export const isPriority = name => priorityOf(name) !== null;

// The repository's label for a priority level, or null. With several (`P2` and `P4` are both
// level 2 and 3 alike), the one whose number is the level wins.
export function priorityLabel(level, labels) {
  const at = labels.filter(l => priorityOf(l.name) === level);
  return at.find(l => new RegExp(`(^|[^0-9])${level}([^0-9]|$)`).test(l.name)) ?? at[0] ?? null;
}

// The levels a repository has labels for; all four when it has no priority labels at all.
export function priorityLevels(labels) {
  const have = [0, 1, 2, 3].filter(k => priorityLabel(k, labels));
  return have.length ? have : [0, 1, 2, 3];
}

// Colors a new label gets, picked by its name so the same name always gets the same one.
const NEW_COLORS = ["0e8a16", "1d76db", "5319e7", "b60205", "d93f0b", "fbca04", "006b75", "c5def5", "bfd4f2", "e99695"];

export async function createLabel(repo, { name, color, description = "" }, root, on, login) {
  color ??= NEW_COLORS[[...name].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7) % NEW_COLORS.length];
  return makeLabel(repo, { name, color, description }, root, on, login);
}

// Check all the old priorities before creating or adding a replacement.
export async function priorityNames(repo, number, root, on, login) {
  const names = (await labelsOf(repo, number, root, on, login)).filter(isPriority);
  for (const name of names) checkLabelName(repo, name);
  return names;
}

// Leave an issue that has the priorities `now` with one priority label, `name`, or with none (null).
// GitHub takes names that differ only in case for the same label. The answer is the issue's labels
// after the last change where forge.js says them, as for Forgejo, else undefined.
async function onlyPriority(repo, number, name, now, root, on, login) {
  const same = x => x.toLowerCase() === name?.toLowerCase();
  let labels = name !== null && !now.some(same) ? await addLabel(repo, number, name, root, on, login) : undefined;
  for (const other of now) if (!same(other)) labels = await removeLabel(repo, number, other, root, on, login);
  return labels;
}

// Give an issue a priority label the repository has, as its only one. It answers as onlyPriority() does.
export async function addPriority(repo, number, name, root, on, login = loginOf(repo, on)) {
  return onlyPriority(repo, number, name, await priorityNames(repo, number, root, on, login), root, on, login);
}

// Make `priority` (0-3, or null for none) the issue's only priority label, and return that
// label ({ name, color }) or null. Where onlyPriority() answers with the issue's labels, they are
// in the answer too (`labels`, alone for none). It is the repository's own label for the level; only a
// repository with no priority labels at all gets `priority:P<n>` made, and that only with `create`:
// without it nothing is written and the answer is { missing: the label's name }. The issue's labels
// are read again first, so a label someone added since the panel last read it is kept.
export async function setPriority(repo, number, priority, create, root, on) {
  const login = loginOf(repo, on), now = await priorityNames(repo, number, root, on, login);
  let want = null;
  if (priority !== null) {
    const all = await listLabels(repo, root, on, () => true, login);
    want = priorityLabel(priority, all);
    if (!want && all.some(l => isPriority(l.name))) {
      throw new Error(`This repository has no label for P${priority}. Make one (for example “priority:P${priority}”) with Edit labels, then set it again.`);
    }
    if (!want && !create) return { missing: PRIORITY_LABELS[priority].name };
    want ??= await createLabel(repo, PRIORITY_LABELS[priority], root, on, login);
  }
  const labels = await onlyPriority(repo, number, want?.name ?? null, now, root, on, login);
  const label = want && { name: want.name, color: want.color };
  return labels ? { ...label, labels } : label;
}

// An issue's description as the panel keeps it: blank lines around it go, but not the indent of
// its first line, which in Markdown may make it code.
export const tidyBody = body => (body ?? "").replace(/\r\n/g, "\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();

// Change an issue's title, body or both: only the fields in `change` are written. `base` is what
// they were when editing started: if the server has something else now, someone changed it meanwhile
// and nothing is written. There is no conditional write for issues, so a save made elsewhere
// between this read and the write is still overwritten: the check narrows that moment, it can't close it.
export async function editIssue(repo, number, change, base, root, on) {
  const login = loginOf(repo, on), now = await readIssue(repo, number, root, on, login);
  if (now.title.trim() !== base.title.trim() || tidyBody(now.body) !== tidyBody(base.body)) {
    throw new Error(`This issue was changed on ${forgeName(repo)} after you started editing. Copy your text, cancel, refresh, and edit again.`);
  }
  await writeIssue(repo, number, change, root, on, login);
}

// Who GitHub says belongs to a repository (an issue's `authorAssociation`). Anyone else is an
// outsider, also someone who once had a commit merged: what they write is read before an agent gets it.
const INSIDE = ["OWNER", "MEMBER", "COLLABORATOR"];

// `own` is the repository the issues are in, as GitHub names it now (it may have been renamed).
function normalize(n, own) {
  const open = list => list.nodes.filter(d => d.state === "OPEN").map(d => related(d, own));
  const labels = n.labels.nodes.map(l => ({ name: l.name, color: `#${l.color}` }));
  const names = labels.map(l => l.name);
  const issueType = n.issueType?.name ?? null;
  return {
    number: n.number,
    title: n.title,
    url: n.url,
    body: tidyBody(n.body),
    created: Date.parse(n.createdAt),
    updated: Date.parse(n.updatedAt),
    author: n.author?.login ?? null,
    outsider: !INSIDE.includes(n.authorAssociation),
    comments: n.comments.totalCount,
    assignees: n.assignees.nodes.map(a => a.login),
    labels,
    names,
    issueType,
    ...classify(names, issueType),
    blockedBy: open(n.blockedBy),
    blockedByDone: n.blockedBy.nodes.filter(d => d.state !== "OPEN").length,
    blocking: open(n.blocking),
    parent: n.parent && related(n.parent, own),
    sub: n.subIssuesSummary?.total ? n.subIssuesSummary : null,
    // The open pull requests that say they close it, each with what it needs most (`pullState`).
    pulls: (n.closedByPullRequestsReferences?.nodes ?? []).filter(p => p?.state === "OPEN").map(p => ({ ...related(p, own), state: pullState(p) })),
  };
}

// What an open pull request needs most, as one of PULL_WORDS' keys: a draft is a draft whatever
// its checks say, then what stops it (failed checks, changes asked for), then what it waits for.
export function pullState(p) {
  const checks = p.statusCheckRollup?.state;
  if (p.isDraft) return "draft";
  if (checks === "FAILURE" || checks === "ERROR") return "failing";
  if (p.reviewDecision === "CHANGES_REQUESTED") return "changes";
  if (checks === "PENDING" || checks === "EXPECTED") return "running";
  if (p.reviewDecision === "APPROVED") return "approved";
  if (p.reviewDecision === "REVIEW_REQUIRED") return "review";
  return checks === "SUCCESS" ? "passing" : "open";
}

export const PULL_WORDS = { draft: "draft", failing: "checks fail", changes: "changes requested", running: "checks running",
  approved: "approved", review: "needs review", passing: "checks pass", open: "open" };

// An issue another one names: { number, title, url, elsewhere }, `elsewhere` its repository when that is
// not this one, where the number would be some other issue's.
function related({ number, title, url, repository }, own) {
  return { number, title, url, elsewhere: repository.nameWithOwner === own ? null : repository.nameWithOwner };
}

// What can start goes before what is blocked. Then release work and things that are broken go
// first, then what holds up the most other work.
function weight(i) {
  return (isBlocked(i) ? 1000 : 0)
    + (i.priority ?? 4) * 100
    - (i.names.includes("release") ? 20 : 0)
    - (i.types.some(x => x.toLowerCase() === "bug") ? 10 : 0)
    - Math.min(9, i.blocking.length * 3);
}

export function sorted(list) {
  return [...list].sort((a, b) => weight(a) - weight(b) || b.updated - a.updated);
}

// The issues that match every word typed: in the title, a label, the issue type or an assignee, or
// at the start of the number. `#12` is that issue, or while there is none the numbers that start
// so; `@name` looks at assignees only.
export function search(issues, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return issues;
  const exact = new Set(words.filter(w => issues.some(i => w === `#${i.number}`)));
  return issues.filter(i => {
    const number = String(i.number), people = i.assignees.map(a => a.toLowerCase());
    const texts = [i.title, ...i.names, i.issueType ?? ""].map(x => x.toLowerCase()).concat(people);
    return words.every(w => /^#\d+$/.test(w) ? (exact.has(w) ? w === `#${number}` : number.startsWith(w.slice(1)))
      : /^@./.test(w) ? people.some(a => a.includes(w.slice(1)))
      : number.startsWith(w) || texts.some(x => x.includes(w)));
  });
}

export const VIEWS = [
  { id: "priority", label: "Priority" },
  { id: "flow", label: "Flow" },
  { id: "area", label: "Area" },
  { id: "type", label: "Type" },
];

// The group of what has no priority, area or type. Labels make lowercase ids, so none can make this one.
export const NONE = "NONE";

// Groups for a view: [{ id, title, hint?, issues }], empty groups left out.
export function grouped(view, issues) {
  const by = (keys, pick, title, rest) => {
    const groups = keys.map(k => ({ id: k, title: title(k), issues: [] }));
    const other = { id: NONE, title: rest, issues: [] };
    for (const i of issues) {
      const ks = pick(i);
      if (!ks.length) other.issues.push(i);
      for (const k of ks) {
        let g = groups.find(x => x.id === k);
        if (!g) groups.push(g = { id: k, title: title(k), issues: [] });
        g.issues.push(i);
      }
    }
    return [...groups, other].filter(g => g.issues.length).map(g => ({ ...g, issues: sorted(g.issues) }));
  };
  if (view === "priority") {
    return by(["P0", "P1", "P2", "P3"], i => i.priority === null ? [] : [`P${i.priority}`],
      k => ({ P0: "P0 · Urgent", P1: "P1 · High", P2: "P2 · Medium", P3: "P3 · Low" })[k], "No priority");
  }
  if (view === "area" || view === "type") {
    // Grouped case-blind (an issue type "Bug" and a label "bug" are one group), titled as first seen.
    const field = view === "area" ? "areas" : "types";
    const titles = new Map();
    for (const i of issues) for (const x of i[field]) if (!titles.has(x.toLowerCase())) titles.set(x.toLowerCase(), x);
    const rank = k => view === "type" && TYPE_ORDER.includes(k) ? TYPE_ORDER.indexOf(k) : TYPE_ORDER.length;
    const keys = [...titles.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return by(keys, i => [...new Set(i[field].map(x => x.toLowerCase()))], k => titles.get(k), view === "area" ? "No area" : "No type");
  }
  // flow, from GitHub's own relations: what someone is on (an open pull request closes it), what
  // can start now, what waits on its open sub-issues, and what waits on the issues blocking it;
  // then what only a label says is blocked. A blocked issue is blocked, also with a pull request.
  const blocked = issues.filter(i => i.blockedBy.length);
  const marked = issues.filter(i => !i.blockedBy.length && isBlocked(i));
  const moving = issues.filter(i => !isBlocked(i) && inProgress(i));
  const split = issues.filter(i => !isBlocked(i) && !inProgress(i) && hasOpenSubIssues(i));
  const ready = issues.filter(i => !isBlocked(i) && !inProgress(i) && !hasOpenSubIssues(i));
  return [
    { id: "progress", title: "In progress", issues: sorted(moving) },
    { id: "ready", title: "Ready to start", issues: sorted(ready) },
    { id: "sub", title: "Waiting on sub-issues", issues: sorted(split) },
    { id: "blocked", title: "Waiting on other issues", issues: sorted(blocked) },
    { id: "marked", title: "Marked as blocked", issues: sorted(marked) },
  ].filter(g => g.issues.length);
}

// By an open issue, or by a label.
export const isBlocked = i => i.blockedBy.length > 0 || i.names.some(isBlockedLabel);

const hasOpenSubIssues = i => Boolean(i.sub && i.sub.completed < i.sub.total);

// Someone is on it: an open pull request says it closes the issue. Issues kept from before the
// panel read pull requests have no `pulls`.
export const inProgress = i => (i.pulls?.length ?? 0) > 0;

// Not for starting now: blocked, with open sub-issues, or with a pull request already. With one
// such issue the Flow view has more than one group to show.
export const isWaiting = i => isBlocked(i) || hasOpenSubIssues(i) || inProgress(i);

// An issue as text for an agent's prompt. Anyone can write an issue on a public repository, and this
// is pasted into a terminal: control characters go, since an escape sequence could end the paste
// early and have the rest taken as typed.
// With `most`, a longer description is cut there and says so: an agent is started with this text as
// one argument of its command, and a system takes a command only so long.
//
// `trusted`: someone of the repository wrote the issue, and the agent may be sent to the address
// for the rest (CUT). Not for an outsider's issue (CUT_UNREAD): the person read only the part
// shown, and at the address the rest, and the comments under it, would reach the agent unread.
//
// The agent must get what the person can read, and no more. So what a Markdown view hides or
// can't draw goes too, as far as `uncomment` and UNSEEN know it.
export function forAgent(repo, i, most = Infinity, trusted = true) {
  const clean = s => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").replace(UNSEEN, "");
  const body = uncomment(clean(i.body)).trim();
  const text = body.length > most ? `${body.slice(0, most).trimEnd()}\n\n${trusted ? CUT : CUT_UNREAD}` : body;
  return [`${forgeName(repo)} issue ${repoName(repo)}#${i.number}: ${clean(i.title)}\n${i.url}`, text || "(No description.)"].join("\n\n");
}

export const CUT = "(The description is cut here. Read the rest at the address above.)";
export const CUT_UNREAD = "(The description is cut here. The rest was left out.)";

// Characters that draw nothing, and so can carry text that a person doesn't see and an agent
// reads: the soft hyphen, the zero-width space, the direction marks and controls, the word joiner
// and the invisible operators, the byte order mark, the annotation marks, the variation selectors
// but the emoji one, and the tag characters, which spell ASCII. The zero-width joiner and
// non-joiner stay: emoji and some scripts are written with them.
const UNSEEN = /[\u00ad\u034f\u061c\u180b-\u180f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0e\ufeff\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu;

// `[label]: address "title"`, a link reference definition, also in a quote or a list item: the mark
// and label, the address (one word, or anything in `<>`, or none), and what follows it. Not a
// footnote (`[^1]:`), whose text shows.
const DEFINITION = /^((?:[ \t]*(?:>|[-*+]|\d{1,9}[.)]))*[ \t]*\[(?!\^)(?:[^\]\\]|\\.){1,400}\]):[ \t]*(<[^<>]*>|[^\s<>]*)(.*)$/;
// A definition's title, on a line of its own.
const TITLE = /^[ \t>]*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\))[ \t]*$/;
// A line a new block starts after: a blank one, a heading, a rule.
const BREAK = /^[ \t>]*(?:#{1,6}(?:[ \t].*)?|(?:[-*_][ \t]*){3,})?$/;

// The mark of a code fence that `line` opens, or null. CommonMark's rule: an opening fence of
// backticks has no backtick after it (that is inline code).
function opening(line) {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  return m && !(m[1][0] === "`" && m[2].includes("`")) ? m[1] : null;
}

// A line with its code spans blanked, as long as before: marks inside `a <!-- b` are code that shows.
const unspanned = line => line.replace(/(`+)(?!`)(.*?[^`])\1(?!`)/g, span => " ".repeat(span.length));

// Where `mark` is in `s`, not counting one after a backslash; -1 when it isn't.
function markAt(s, mark) {
  for (let k = 0; k < s.length; k++) {
    if (s[k] === "\\") k++;
    else if (s[k] === mark) return k;
  }
  return -1;
}

// The closing mark of a title that begins in `s` and doesn't end in it, or null: no title begins
// there, or it ends there (TITLE), or text follows its end, which makes it no title.
function titleBegun(s) {
  const m = /^[ \t>]*(["'(])(.*)$/.exec(s);
  const mark = m && (m[1] === "(" ? ")" : m[1]);
  return m && markAt(m[2], mark) < 0 ? mark : null;
}

// A text without some of what a Markdown view doesn't show:
// - HTML comments. One that begins a line is a block of its own, hidden to its `-->`, or to the end
//   of the text when there is none. One that begins inside a line ends with `-->` too, but only in
//   its paragraph: without one, `<!--` is text that shows, and so is what follows it.
// - What a link reference definition holds beside its label and a one-word address: the line draws
//   nothing, and its title (also over several lines), or an address in `<>`, can hold a sentence.
//   A definition starts a block (after a blank line, a heading, a code block or another
//   definition), and nothing but a title follows its address: any other line is text, and stays.
// Code is text that shows, and stays as it is, blank lines too: a fenced block, and a span in
// backticks within a line. The fences are CommonMark's: a closing one has only spaces after it.
// Read loosely, a line that is no fence kept a comment after it, which the view hid.
// Outside code, several blank lines become one.
//
// This narrows what is hidden. It is not what keeps a stranger's hidden text from an agent:
// Markdown has more ways to hide text than a list can name. That text is shown to the person as
// it is, before it is copied or sent (`wary` in main.js).
function uncomment(text) {
  const out = [];
  // `fence`: an open fence's mark. `block`: in a comment that began a line. `lacks`: a definition
  // before this line still lacks its address (2) or its title (1). `fresh`: a block may start
  // here. `blank`: the last line kept is a blank one.
  let fence = null, block = false, lacks = 0, fresh = true, blank = true;
  // Lines left out for now: of a comment that began inside a line, or of a title that began on an
  // earlier line. `end` is what ends it. `at` is the kept line whose `tail` was left out, and
  // `more` the whole lines after it. When the paragraph ends first, they were text: `unhold`.
  let held = null;
  const push = line => {
    const empty = !line.trim();
    if (empty && blank) return;
    out.push(empty ? "" : line); blank = empty;
  };
  const unhold = () => {
    if (held.at !== null) out[held.at] += held.tail;
    out.push(...held.more);
    blank = false; held = null;
  };
  for (const line of text.split("\n")) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) { fence = null; fresh = true; }
      out.push(line); blank = false;
      continue;
    }
    let rest = line, whole = true;
    if (block) {
      const end = line.indexOf("-->");
      if (end < 0) continue;
      rest = line.slice(end + 3); block = false; whole = false;
    } else if (held) {
      if (!line.trim() || opening(line)) unhold();
      else if (held.end === "-->") {
        const end = line.indexOf("-->");
        if (end < 0) { held.more.push(line); continue; }
        rest = line.slice(end + 3); held = null; whole = false;
      } else {
        const end = markAt(line, held.end);
        if (end < 0) { held.more.push(line); continue; }
        if (!line.slice(end + 1).trim()) { held = null; continue; }
        unhold();
      }
    }
    if (whole) {
      const mark = opening(line);
      if (mark) { fence = mark; lacks = 0; out.push(line); blank = false; continue; }
      if (lacks === 2 && /^[ \t>]*\S+[ \t]*$/.test(line)) { lacks = 1; push(line); continue; }
      if (lacks === 1) {
        lacks = 0;
        if (TITLE.test(line)) continue;
        const end = titleBegun(line);
        if (end) { held = { end, at: null, tail: "", more: [line] }; continue; }
      }
      lacks = 0;
      const def = fresh ? DEFINITION.exec(line) : null, after = def?.[3].trim();
      // An address in `<>` may have spaces, and so hold a sentence: it goes.
      const address = def && (/\s/.test(def[2]) ? "" : def[2]);
      if (def && (!after || (def[2] && (TITLE.test(after) || titleBegun(after))))) {
        out.push(`${def[1]}: ${address}`.trimEnd()); blank = false;
        if (!after) lacks = def[2] ? 1 : 2;
        else if (!TITLE.test(after)) held = { end: titleBegun(after), at: out.length - 1, tail: `${address ? "" : ` ${def[2]}`} ${after}`, more: [] };
        continue;
      }
    }
    let kept = "", first = whole;
    for (;;) {
      const start = unspanned(rest).indexOf("<!--");
      if (start < 0) { kept += rest; break; }
      const end = rest.indexOf("-->", start + 4);
      kept += rest.slice(0, start);
      if (end >= 0) { rest = rest.slice(end + 3); first = false; continue; }
      if (first && /^ {0,3}$/.test(rest.slice(0, start))) block = true;
      else held = { end: "-->", at: -1, tail: rest.slice(start), more: [] };
      break;
    }
    if (held?.at === -1) { out.push(kept); blank = !kept.trim(); held.at = out.length - 1; } else push(kept);
    fresh = !block && !held && BREAK.test(kept);
  }
  if (held) unhold();
  return out.join("\n");
}

// Most characters of a description an agent is started with (`forAgent`), and of an outsider's
// that is copied: the person is shown all of it first, line by line.
export const START_TEXT = 6000, COPY_TEXT = 20000;

// What `uname -s` says on a system where Herdr hands a program its arguments as they are. Git for
// Windows says MINGW64_NT…, which is not one of them.
export const UNIX = /^(Linux|Darwin|FreeBSD|OpenBSD|NetBSD|DragonFly|SunOS)$/;

// The branch of a worktree made for an issue: `issue-12-fix-the-clock`, the title's words cut at
// a word after 40 characters. A title without Latin letters or digits gives `issue-12`.
export function branchFor(i) {
  // An accent goes and its letter stays (NFKD parts them): `déjà` is `deja`.
  const words = i.title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const cut = words.length > 40 ? words.slice(0, 41).replace(/-[^-]*$/, "") : words;
  return `issue-${i.number}${cut ? `-${cut}` : ""}`;
}

// Some agents don't read a prompt from a bare argument: Antigravity (agy) reads it only after -i.
// The same table is in quick-actions' core.js.
const PROMPT_FLAG = { agy: "-i" };

// The command that starts an agent (`run`, from knownAgents()) with `text` as its first message:
// the text is its last argument, as Herdr itself passes a `task`. It stays one argument, as it is:
// nothing here makes a shell's command line of it. Only for a system where Herdr hands a program
// its arguments as they are (UNIX): on Windows an agent may be a batch file, and cmd.exe reads its
// arguments again as a command line, where a quote, `&` or a line break of an issue could run a
// command. The panel puts no issue text on a command line there (`launch` in main.js).
export function startArgs(run, text) {
  const program = String(run?.[0] ?? "").split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
  return [...run, ...(PROMPT_FLAG[program] ? [PROMPT_FLAG[program]] : []), text];
}

export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return `${Math.floor(s / (86400 * 30))}mo ago`;
}

// The same, as short as a column of the list allows: "now", "5m", "8h", "4d", "3mo", "2y".
export function age(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 365) return `${Math.floor(s / (86400 * 30))}mo`;
  return `${Math.floor(s / (86400 * 365))}y`;
}
