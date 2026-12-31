// A Forgejo server's issues, in the shape and with the functions hub.js has for GitHub, read with
// `tea` (its own logins) on the repository's machine, or on this computer when that one has no login for
// the server. The only writes, all through write(), are an issue's labels, its title and body, and a label
// the repository lacks. What they mean is data.js's.
//
// Only a server `tea` has a login for is asked, and each request names that login: without it, `tea`
// sends the token in its environment, or of its default login.

import { exec } from "herdr";

const TIMEOUT = 30000;
const MARK = "forgejo:";   // starts a repository's name here, so that none is taken for one on GitHub
const PAGE = 50;           // the most a server gives at once, unless it is set up otherwise
const MOST = 500;          // issues read, as on GitHub
const MOVED = "Nothing was changed: the repository has another name now. Refresh, then try again.";

// Names are kept in the store. A version of this mod without Forgejo gives `gh` the third part from the end as
// the host: `gh` refuses one with MARK, but would ask a host named as the folder. So its slashes are `%2F`.
const SLASH = "%2F";
const PLAIN = "http://";   // starts the name of a server that is asked without encryption
const nameOf = (server, path) => `${MARK}${server.replaceAll("/", SLASH)}/${path}`;
export const is = repo => Boolean(repo?.startsWith(MARK));
const addressOf = repo => repo.slice(MARK.length).replaceAll(SLASH, "/");
const secure = server => server.replace(PLAIN, "");
export const repoName = repo => secure(addressOf(repo));

// A web address without its login and usual port, and without "https://". A login's is its server's name in
// this mod, with the folder it is in, if any: one host can have several servers.
function web(address) {
  const [, s, host, folder] = /^http(s?):\/\/(?:[^@/]*@)?([^/]+)(.*?)\/*$/i.exec(address) ?? [];
  if (!host) return null;
  return (s ? "" : PLAIN) + host.toLowerCase().replace(s ? /:443$/ : /:80$/, "") + folder;
}
const hostOf = server => server && secure(server).replace(/[:/].*$/, "").toLowerCase();

// Where a remote's address points: { server, host, path: "owner/name" }, or null for one that is not on a
// server. An address for SSH says only the host: `server` is null.
function place(address) {
  const at = web(address);
  if (at) {
    const [, server, path] = /^((?:http:\/\/)?[^/]+(?:\/.+)?)\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(at) ?? [];
    return path ? { server, host: hostOf(server), path } : null;
  }
  const ssh = /^(?:ssh|git):\/\/(?:[^@/]*@)?([\w.-]+)(?::\d+)?(\/.+)$/i.exec(address) ?? /^(?:[^@/:]+@)?([\w.-]{2,}):(?!\/\/)(.+)$/.exec(address);
  const path = /([^/:]+\/[^/]+?)(?:\.git)?\/*$/.exec(ssh?.[2] ?? "")?.[1];
  return path ? { server: null, host: ssh[1].toLowerCase(), path } : null;
}

// The login that `fits` a repository among those `tea` has on a machine, its default one first, and where
// that `tea` is: { login, error, broken, root, on }. `login` is { name, url, ssh_host, default: "true" or
// "false" }, or undefined. `error` is why the logins couldn't be listed: no `tea`, a machine out of reach, or,
// with `broken`, a `tea` that ran and failed.
async function loginAt(fits, root, on) {
  let ran = false;
  try {
    const r = await exec("tea", ["logins", "list", "--output", "json"], { cwd: root, on, timeout: TIMEOUT });
    ran = true;
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `tea exited ${r.code}`);
    const all = JSON.parse(r.stdout) ?? [];
    return { login: all.sort((a, b) => (b.default === "true") - (a.default === "true")).find(fits), error: null, broken: false, root, on };
  } catch (e) {
    const error = String(e?.message ?? e);
    // Herdr's text for a timeout. Without `tea` its text differs between machines and systems.
    return { login: undefined, error, broken: ran || /took longer than/.test(error), root, on };
  }
}

// The same for the repository's machine, then for this computer, where the repository's folder isn't.
// `go()` is asked in between: once it says no, the answer is null.
async function loginFor(fits, root, on, go = () => true) {
  const there = await loginAt(fits, root, on);
  if (there.login || !on) return there;
  if (!go()) return null;
  const here = await loginAt(fits, undefined, null), broken = [there, here].find(found => found.broken);
  return { ...here, error: broken?.error ?? there.error ?? here.error, broken: Boolean(broken) };
}

// The logins of a repository, by its machine and name: { name, on }. An issue is changed with the login that
// read it (`readers`), also when the machine stops answering or gets a login of its own in between: another
// account may see and write other things. `latest` is the one found last, which the next read of the issues
// takes. Only repoOf() looks for another.
const readers = new Map(), latest = new Map();
const keyOf = (repo, on) => `${on ?? ""} ${repo}`;
export function keepLogin(repo, on, login) { readers.set(keyOf(repo, on), login); }
// The login that a change goes out with, or undefined to look for one. A change of several requests asks for it
// once and gives it to each, since a read of the issues that ends in between can bring another login.
export const loginOf = (repo, on) => readers.get(keyOf(repo, on)) ?? latest.get(keyOf(repo, on));
function noteLogin(key, { login, on }) {
  const one = { name: login.name, on };
  latest.set(key, one);
  return one;
}

// Requests to the server of a login, as loginFor() found it: ask() reads, all() reads every page of a list,
// and write() changes.
function server({ login, root, on }) {
  async function ask(endpoint, change = []) {
    const r = await exec("tea", ["api", "--login", login.name, "--include", ...change, endpoint], { cwd: root, on, timeout: TIMEOUT });
    // `tea` ends with 0 whatever the server answers; the answer's status and headers are on stderr.
    const status = Number(/^HTTP\/\S+ (\d{3})/m.exec(r.stderr)?.[1]);
    if (r.code !== 0 || !status) throw new Error((r.stderr || r.stdout).trim() || `tea exited ${r.code}`);
    let body = null;
    try { body = JSON.parse(r.stdout || "null"); } catch (e) { if (status < 300) throw e; }
    if (status >= 300) {
      const why = status === 404 ? "Not found, or not accessible by this login" : body?.message || "The server refused the request";
      throw Object.assign(new Error(`${why} (HTTP ${status})`), { status });
    }
    return { status, body, total: Number(/^X-Total-Count: *(\d+)/im.exec(r.stderr)?.[1] ?? NaN) };
  }
  return {
    ask,
    // A server can give fewer a page than asked for, so a list ends at its total, or with an empty page.
    // `go()` is asked before each page after the first: once it says no, the answer is null.
    async all(endpoint, go) {
      const found = [];
      for (let page = 1; ; page++) {
        if (page > 1 && !go()) return null;
        const { body, total } = await ask(`${endpoint}?limit=${PAGE}&page=${page}`);
        found.push(...body);
        if (!body.length || found.length >= total) return found;
      }
    },
    // `done` is the status that says it was done. A repository renamed since is answered with a redirect,
    // which `tea` follows with a read: that succeeds too, and changes nothing.
    async write(method, endpoint, done, data = null) {
      const { status, body } = await ask(endpoint, ["-X", method, ...(data ? ["--data", JSON.stringify(data)] : [])]);
      if (status !== done) throw new Error(MOVED);
      return body;
    },
  };
}

// The Forgejo repository of a git root: { repo: "forgejo:git.example.com/owner/name", error: null }. When its
// server can't say, `repo` is null and `error` why; both are null when it is on another service. Its server is
// that of `origin`, or without one of the first remote, unless there is one on GitHub. `go()` is asked before
// each program after the first: once it says no, nothing more is run and the answer is null.
export async function repoOf(root, on, go) {
  const elsewhere = { repo: null, error: null };
  const r = await exec("git", ["remote", "-v"], { cwd: root, on, timeout: TIMEOUT });
  const all = r.stdout.split("\n").map(line => /^(\S+)\t(.+) \(fetch\)/.exec(line)).filter(Boolean).map(m => ({ name: m[1], ...place(m[2]) }));
  const main = all.find(m => m.name === "origin") ?? (all.some(m => m.host === "github.com") ? null : all[0]);
  if (!main?.path || main.host === "github.com") return elsewhere;
  if (!go()) return null;
  // A remote with "https://" isn't on the server of a login with "http://": its token would go unencrypted.
  const of = (login, at) => at.server ? [at.server, secure(at.server)].includes(web(login.url)) : [hostOf(login.ssh_host), hostOf(web(login.url))].includes(at.host);
  const found = await loginFor(l => of(l, main), root, on, go);
  if (!found) return null;
  const { login } = found;
  if (!login) return found.broken ? { repo: null, error: `Couldn't list the logins of tea: ${found.error}` } : elsewhere;
  if (!go()) return null;
  const { ask } = server(found);
  try {
    // Gitea has no such address. It answers much as Forgejo does, but nobody has tried this mod with it.
    const forgejo = await ask("/api/forgejo/v1/version").then(() => true, e => { if (e.status === 404) return false; throw e; });
    if (!forgejo) return elsewhere;
    if (!go()) return null;
    const { body: here } = await ask(`repos/${main.path}`);
    // A fork's issues are in the repository it came from, when that one is a remote too, as with `gh`.
    const parent = here.parent?.full_name;
    const from = parent && all.some(m => m.path?.toLowerCase() === parent.toLowerCase() && of(login, m)) ? parent : here.full_name;
    const repo = nameOf(web(login.url), from);
    noteLogin(keyOf(repo, on), found);
    return { repo, error: null };
  } catch (e) { return { repo: null, error: e.message }; }
}

// The server of a repository as repoOf() writes it, with what the repository's addresses start with and the
// login used: `last`, or the one found now without it. Null once `go()` says no, which only a read asks.
async function connect(repo, root, on, last, go = () => true) {
  const [, at, owner, name] = /^(.+)\/([^/]+)\/([^/]+)$/.exec(addressOf(repo));
  const fits = l => web(l.url) === at;
  const found = last ? await loginAt(l => fits(l) && l.name === last.name, on && !last.on ? undefined : root, last.on) : await loginFor(fits, root, on, go);
  if (!found || !go()) return null;
  // The second text says that there is no access, and the panel then drops the issues it has (isDenied()).
  if (!found.login) throw new Error(found.error ? `Couldn't list the logins of tea for ${at}: ${found.error}` : `tea has no login for ${at}. Add one with \`tea login add\`, then refresh.`);
  const used = last ?? noteLogin(keyOf(repo, on), found);
  return { ...server(found), owner, base: `repos/${owner}/${name}`, login: used };
}

// The open issues as GitHub would answer them (the last changed, at most 500), how many there are in all
// (`total`), the repository's name as the server has it now (`own`), the names of its labels, and the `login`
// that read them, for keepLogin() once they are shown. `go()` is asked before each round of requests: once it
// says no, nothing more is run and the answer is null.
export async function readIssues(repo, root, on, go) {
  const at = await connect(repo, root, on, latest.get(keyOf(repo, on)), go);
  if (!at) return null;
  const page = n => at.ask(`${at.base}/issues?type=issues&state=open&sort=recentupdate&limit=${PAGE}&page=${n}`);
  const [{ body: here }, first, labels, { body: people }] = await Promise.all([at.ask(at.base), page(1), labelsAt(at, go), at.ask(`${at.base}/assignees`)]);
  const size = first.body.length, total = first.total || size, pages = size ? Math.ceil(Math.min(total, MOST) / size) : 1;
  if (!labels || (pages > 1 && !go())) return null;
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, k) => page(k + 2)));
  // An issue changed between two pages moves to the first: it can come twice.
  const issues = new Map([first, ...rest].flatMap(p => p.body).map(i => [i.number, i]));
  const inside = new Set(people.map(p => p.login)), since = Date.parse(here.created_at);
  return { nodes: [...issues.values()].slice(0, MOST).map(i => asGitHub(i, inside, since)), total, own: here.full_name, labels: labels.map(l => l.name), login: at.login };
}

// An issue as hub.js reads one. What it waits on and the pull requests that close it are not read: a server
// gives the first one issue at a time, and doesn't give the second.
function asGitHub(i, inside, since) {
  // An issue older than its repository was imported. Forgejo 7 gives it whoever ran the import as its author.
  const author = Date.parse(i.created_at) < since ? null : i.user?.login ?? null;
  return {
    number: i.number, title: i.title, url: i.html_url, body: i.body, createdAt: i.created_at, updatedAt: i.updated_at,
    // Forgejo's list of possible assignees can include team members with read-only access to pull requests.
    author: author && { login: author }, authorAssociation: inside.has(author) ? "COLLABORATOR" : "NONE",
    comments: { totalCount: i.comments },
    assignees: { nodes: i.assignees ?? [] },
    labels: { nodes: i.labels ?? [] },
    blockedBy: { nodes: [] }, blocking: { nodes: [] }, parent: null,
  };
}

// The labels an issue of the repository can get, its own before its organization's: [{ id, name, color:
// "#rrggbb", description }]. Of two with one name the first counts, as the panel knows them by name.
// Null once `go()` says no; a change reads them all.
async function labelsAt(at, go = () => true) {
  const none = e => { if (e.status === 403 || e.status === 404) return []; throw e; };   // no organization, or not for this login
  const [own, org] = await Promise.all([at.all(`${at.base}/labels`, go), at.all(`orgs/${at.owner}/labels`, go).catch(none)]);
  if (!own || !org) return null;
  const found = new Map();
  for (const { id, name, color, description, is_archived } of [...own, ...org]) {
    if (!is_archived && !found.has(name)) found.set(name, { id, name, color: `#${color}`, description });
  }
  return [...found.values()];
}

export async function listLabels(repo, root, on, go, login = loginOf(repo, on)) {
  const at = await connect(repo, root, on, login, go);
  return at && labelsAt(at, go);
}

// `color` is `rrggbb`. Forgejo would make a second label of a name it has, so the list is read first.
export async function createLabel(repo, { name, color, description }, root, on, login = loginOf(repo, on)) {
  const at = await connect(repo, root, on, login);
  const there = (await labelsAt(at)).find(l => l.name === name);
  if (there) return there;
  await at.write("POST", `${at.base}/labels`, 201, { name, color: `#${color}`, description });
  return { name, color: `#${color}`, description };
}

// Labels are added by their number: older servers don't take a name. The answer is the issue's labels
// ([{ name, color }]), since an exclusive one replaces another.
export async function addLabel(repo, number, name, root, on, login = loginOf(repo, on)) {
  const at = await connect(repo, root, on, login), all = await labelsAt(at);
  const label = all.find(l => l.name === name) ?? all.find(l => l.name.toLowerCase() === name.toLowerCase());
  if (!label) throw new Error(`The label “${name}” is no longer in this repository.`);
  const now = await at.write("POST", `${at.base}/issues/${number}/labels`, 200, { labels: [label.id] });
  if (!now.some(l => l.id === label.id)) throw new Error(MOVED);   // a read of these labels answers 200 too
  return shownLabels(now);
}
export const addListed = addLabel;
const shownLabels = labels => labels.map(l => ({ name: l.name, color: `#${l.color}` }));

// One that is gone already stays gone: a server takes an exclusive label's place by itself. Forgejo 11 takes
// a label's number only, and since 17.0.5 the number of an organization's label isn't found, but its name is.
// Newer ones also take a number for a name first: the label of that name goes, or nothing does, and the answer
// is that it was done. So the name is sent first when the issue has such a label, and the labels are read after
// each removal. When the name is another label's number too, either one could take off the wrong label, and
// nothing is sent. The answer is addLabel()'s.
export async function removeLabel(repo, number, name, root, on, login = loginOf(repo, on)) {
  const at = await connect(repo, root, on, login), read = async () => (await at.ask(`${at.base}/issues/${number}/labels`)).body;
  const remove = by => at.write("DELETE", `${at.base}/issues/${number}/labels/${encodeURIComponent(by)}`, 204).catch(e => { if (e.status !== 422) throw e; });
  const before = await read(), ids = before.filter(l => l.name === name).map(l => l.id), others = before.filter(l => l.name !== name);
  const isName = id => others.some(l => l.name === String(id));
  // A proxy can resolve a `.` or `..` between slashes in an address, also when the slashes are encoded. It then
  // means all labels, the issue itself or another one.
  const dots = name.split(/[\\/]/).some(part => part === "." || part === "..");
  if (ids.some(isName) && others.some(l => String(l.id) === name)) {
    throw new Error(`Nothing was changed: labels of this issue have each other's numbers for names, so the server could take off another one than “${name}”. Take it off on Forgejo.`);
  }
  let now = before;
  for (const id of ids) {
    const there = () => now.some(l => l.id === id);
    for (const by of isName(id) ? [name, id] : [id, name]) {
      if (!there() || (dots && by === name)) break;
      await remove(by);
      now = await read();
    }
    if (there()) throw new Error(`The label “${name}” is still on the issue: the server didn't take it off.`);
  }
  return shownLabels(now);
}

// The names of an issue's labels.
export async function labelsOf(repo, number, root, on, login = loginOf(repo, on)) {
  const at = await connect(repo, root, on, login);
  return (await at.ask(`${at.base}/issues/${number}/labels`)).body.map(l => l.name);
}

// An issue's { title, body }.
export async function readIssue(repo, number, root, on, login = loginOf(repo, on)) {
  const at = await connect(repo, root, on, login), { body: { title, body } } = await at.ask(`${at.base}/issues/${number}`);
  return { title, body };
}

// Write the fields that `change` has: a title, a body or both.
export async function writeIssue(repo, number, change, root, on, login = loginOf(repo, on)) {
  const at = await connect(repo, root, on, login), fields = Object.fromEntries(["title", "body"].filter(k => k in change).map(k => [k, change[k]]));
  if (Object.keys(fields).length) await at.write("PATCH", `${at.base}/issues/${number}`, 201, fields);
}
