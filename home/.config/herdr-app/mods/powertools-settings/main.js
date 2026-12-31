import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, TextareaState } from "gpui-base";
import { layoutOptions, appHome, checking, closeOverlay, pickFolder, props, readTextFile, settings, shared, setShared, theme, window, writeTextFile } from "herdr";
import * as alias from "./alias.js";
import * as repositories from "./repositories.js";
import * as apps from "./apps.js";
import { readBirthday, showBirthday } from "./birthday.js";
import * as C from "./controls.js";
import { segmented } from "./settings-ui.js";
import UsageSettings from "./settings.js";
import { onlineSupport } from "./usage-agents.js";
import { button, caption, card, heading, icon, input, row, stepper, toggle } from "./ui.js";

const FILE = "external-apps.json";
const EXTERNAL_EXTENSIONS = "file-explorer.externalExtensions";
const savedExtensions = () => {
  const extensions = shared(EXTERNAL_EXTENSIONS);
  return Array.isArray(extensions) ? extensions.join(", ") : "";
};
// The apps spotify-mini can control, by the values its players.js reads.
const MUSIC_PLAYERS = [["spotify", "Spotify"], ["apple_music", "Apple Music"]];
const DIR = "quick-actions.scriptDir", TIMEOUT = "quick-actions.timeoutMin";
// Whether tabs-names labels its Editor, Files, Search and Git buttons: off unless true.
const TOOLBAR_LABELS = "tabs-names.toolbarLabels";
// "MM-DD", for the cake of holiday-goodies.
const BIRTHDAY = "holiday-goodies.birthday";
const DEFAULT_DIR = "~/.config/herdr-app/data/quick-actions/scripts";
const FEATURES = "powertools.features";
const featurePrefs = () => shared(FEATURES) ?? layoutOptions();
// The keys of the Features page. A layout's options can hold others, which are its own.
const FEATURE_KEYS = ["spotify_mini", "music_player", "machine_stats", "stats_interval", "agent_usage", "database_explorer",
  "container_discovery", "space_git", "agent_tasks", "issues", "holiday_goodies"];
const MUSIC_GENERATION = "spotify-mini.generation";
const musicPlayer = prefs => prefs?.music_player === "apple_music" ? "apple_music" : "spotify";
const intervals = [["10", "10s"], ["30", "30s"], ["60", "60s"]];
const sections = { apps: ["External apps", "layers"], features: ["Features", "settings"], repositories: ["Bare repositories", "git-branch"], quick: ["Quick Actions", "terminal"], usage: ["Agent Usage", "usage"] };
const osNames = { macos: "macOS", linux: "Linux", windows: "Windows" };
const message = err => String(err?.message ?? err);
const effectiveTimeout = () => Number(shared(TIMEOUT)) > 0 ? Number(shared(TIMEOUT)) : 30;
// The timeout one step down and one step up: 5 minutes, and 1 below 5. A value between two steps, such
// as 4.5, goes to the next one. 1 minute is the shortest.
const shorter = n => n <= 1 ? n : n <= 5 ? Math.max(1, Math.ceil(n) - 1) : (Math.ceil(n / 5) - 1) * 5;
const longer = n => n < 5 ? Math.floor(n) + 1 : (Math.floor(n / 5) + 1) * 5;

export default class PowerToolsSettings extends View {
  init(_p, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay;
    this.section = Object.hasOwn(sections, p.section) ? p.section : "apps";
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.platform = window()?.platform ?? "macos";
    this.extensionsBase = savedExtensions();
    this.extensions = InputState.new({ value: this.extensionsBase, placeholder: ".pdf, .png, .jpg" });
    this.extensions.on("submit", (_e, cx) => this.saveExtensions(cx));
    this.birthdayBase = showBirthday(shared(BIRTHDAY));
    this.birthday = InputState.new({ value: this.birthdayBase, placeholder: "17 May" });
    this.birthday.on("submit", (_e, cx) => this.saveBirthday(cx));
    this.usage = new UsageSettings();
    this.usage.init(this.section === "usage" ? p : { overlay: this.overlay }, cx, this.handle);
    this.usage.helpers = { claude: false, pi: false, simple: false, forecast: false, mistral: false, names: false };
    this.doc = apps.readApps(null);
    if (!checking()) {
      this.load(cx);
      this.findUsage(cx);
    }
  }

  load(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${appHome()}/${FILE}`);
        this.doc = apps.readApps(text);
        this.expected = text;
        this.form = null;
        this.error = "";
        this.reset = false;
      } catch (e) { this.doc = null; this.error = message(e); }
      this.busy = false;
      cx.notify();
    });
  }

  save(cx, next) {
    if (this.busy || !this.doc) return;
    const doc = { ...next };
    if (!doc.disabledApps?.length) delete doc.disabledApps;
    const text = JSON.stringify(doc, null, 2) + "\n";
    try { apps.readApps(text); }
    catch (e) { this.error = message(e); cx.notify(); return; }
    this.busy = true;
    // The form and the question leave the screen after a save, and the button that started it with
    // them. Herdr would give its keyboard to the dialog's frame, outside this view, where Escape
    // closes the dialog.
    if (this.asking()) this.handle.focus();
    cx.spawn(async cx => {
      try {
        await writeTextFile(`${appHome()}/${FILE}`, text, this.expected);
        this.doc = doc;
        this.expected = text;
        this.form = null;
        this.reset = false;
        this.error = "";
      } catch (e) {
        this.error = `Couldn't save ${FILE}. ${message(e)}. Reload to read the current file.`;
      }
      this.busy = false;
      cx.notify();
    });
    cx.notify();
  }

  edit(entry, cx) {
    const spec = entry?.launch?.[this.platform];
    const field = (value, placeholder) => InputState.new({ value: value ?? "", placeholder });
    this.form = {
      original: entry, file: !entry || entry.targets.includes("file"), folder: !entry || entry.targets.includes("folder"),
      bundle: Boolean(spec?.bundle),
      id: field(entry?.id, "zed"), label: field(entry?.label, "Zed"),
      program: field(spec?.bundle ?? spec?.command, "Executable or bundle identifier"),
      extensions: field(entry?.extensions?.join(", "), ".md, .txt"),
      args: TextareaState.new({ value: (spec?.args ?? ["{path}"]).join("\n") }),
      at: TextareaState.new({ value: (spec?.at ?? []).join("\n") }),
    };
    this.reset = false;
    this.error = "";
    this.form.label.focus();
    cx.notify();
  }

  finish(cx) {
    const f = this.form;
    const values = {};
    for (const k of ["label", "id", "program", "args", "at", "extensions"]) values[k] = f[k].value();
    const entry = apps.launcher(f.original, this.platform, { ...values, bundle: f.bundle, file: f.file, folder: f.folder });
    this.save(cx, apps.saveLauncher(this.doc, f.original, entry));
  }

  editRepository(original, cx) {
    const fields = {};
    for (const [key, label, placeholder] of [
      ["project", "Project folder", "~/.config/dotfiles"],
      ["gitDir", "Git directory", "~/.dotfiles"],
      ["root", "Worktree", "~"],
    ]) {
      const state = InputState.new({ value: original ? repositories.display(original[key]) : "", placeholder });
      state.on("submit", (_e, cx) => this.saveRepository(cx));
      fields[key] = { label, state };
    }
    this.repository = { original, fields };
    fields.project.state.focus();
    cx.notify();
  }

  saveRepository(cx) {
    const form = this.repository;
    if (!form || form.saving) return;
    const values = Object.fromEntries(Object.entries(form.fields).map(([key, f]) => [key, f.state.value()]));
    const unchanged = () => this.repository === form && Object.keys(values).every(key => form.fields[key].state.value() === values[key]);
    form.saving = true;
    cx.spawn(async cx => {
      form.problem = await repositories.save(values, form.original, unchanged);
      form.saving = false;
      if (!form.problem) {
        this.repository = null;
        if (this.section === "repositories") this.handle.focus();
      }
      cx.notify();
    });
  }

  repositoryView(t) {
    const form = this.repository;
    if (form) {
      const box = v_flex().gap(10).text_size(13)
        .child(heading(t, form.original ? "Edit repository" : "Add repository"))
        .child(caption(t, "Start agents in the project folder. Git can change files anywhere in the worktree, including outside the project folder."));
      for (const [key, { label, state }] of Object.entries(form.fields)) {
        box.child(v_flex().gap(4).child(div().text_size(12).text_color(t.muted).child(label))
          .child(C.field(t, state, { error: form.problem?.key === key })));
      }
      if (form.problem) box.child(caption(t, form.problem.error, t.ansi1));
      return box.child(h_flex().gap(8).justify_end()
        .child(button(t, "repo-cancel", "Cancel", form.saving ? null : cx => this.back(cx)))
        .child(button(t, "repo-save", form.saving ? "Checking…" : "Save repository", form.saving ? null : cx => this.saveRepository(cx), null, true)));
    }
    const hidden = shared("names.hidden");
    const show = path => hidden ? alias.path(repositories.display(path), "~") : repositories.display(path);
    const rows = repositories.saved().map((entry, i) => row(t, show(entry.project),
      v_flex().child("Git directory · " + show(entry.gitDir)).child("Worktree · " + show(entry.root)),
      h_flex().gap(4)
        .child(button(t, "repo-edit-" + i, "Edit repository…", cx => this.editRepository(entry, cx), "square-pen"))
        .child(button(t, "repo-forget-" + i, "Forget repository", cx => { repositories.forget(entry); cx.notify(); }, "x"))));
    rows.push(row(t, "Add a local repository", "Use a separate worktree for files such as dotfiles.",
      button(t, "repo-add", "Add repository…", cx => this.editRepository(null, cx))));
    return v_flex().child(heading(t, "External worktrees")).child(card(t, rows))
      .child(caption(t, "Open the project folder in Herdr. Git shows only tracked files. Forgetting an entry keeps all files."))
      .child(caption(t, "For linked worktrees, open the bare repository itself in Git. No entry is needed."));
  }

  // A form or the Restore question on the current page.
  asking() {
    return this.section === "repositories" ? Boolean(this.repository) : this.section === "apps" && Boolean(this.form || (this.doc && this.reset));
  }

  // Escape does what the Cancel button of the form or the question does, so nothing during a
  // save. The field with the keyboard leaves with the form: the dialog takes the keyboard.
  back(cx) {
    if (!this.asking()) return false;
    if (this.section === "repositories" ? this.repository.saving : this.busy) return true;
    if (this.section === "repositories") this.repository = null;
    else if (this.form) {
      this.form = null;
      this.error = "";
    } else this.reset = false;
    this.handle.focus();
    cx.notify();
    return true;
  }

  formView(t) {
    const f = this.form;
    const field = (label, key, multi = false) => v_flex().gap(4).child(div().text_size(12).text_color(t.muted).child(label)).child(input(t, f[key], multi));
    const flag = (id, label) => h_flex().items_center().gap(6)
      .child(toggle(t, id, label, f[id], cx => { f[id] = !f[id]; cx.notify(); })).child(label);
    return v_flex().gap(10).text_size(13)
      .child(div().font_semibold().text_size(16).child(f.original ? "Edit launcher" : "Add launcher"))
      .child(h_flex().gap(10).child(div().flex_1().min_w(0).child(field("Menu name", "label")))
        .child(div().flex_1().min_w(0).child(field("Unique ID", "id"))))
      .child(h_flex().gap(16).child(flag("file", "Files")).child(flag("folder", "Folders")))
      .child(field("File extensions (optional)", "extensions"))
      .when(this.platform === "macos", el => el.child(flag("bundle", "Use a macOS app bundle")))
      .child(field(f.bundle ? "Bundle identifier" : `Command on ${osNames[this.platform]}`, "program"))
      .when(!f.bundle, el => el.child(field("Arguments · one per line", "args", true))
        .child(field("Search match arguments · optional, one per line", "at", true))
        .child(div().text_size(12).text_color(t.dim).child("Use {path} and {repo} for paths, and {line} and {column} for search matches.")))
      .child(h_flex().gap(8).justify_end()
        .child(button(t, "cancel-launcher", "Cancel", this.busy ? null : cx => { this.form = null; this.error = ""; cx.notify(); }))
        .child(button(t, "save-launcher", "Save launcher", this.busy ? null : cx => this.finish(cx), null, true)));
  }

  appRow(t, entry, i, on) {
    const id = apps.appId(entry), label = apps.appLabel(entry);
    const action = fn => this.busy ? null : fn;
    const controls = h_flex().gap(3).items_center();
    if (on) {
      controls.child(button(t, id + "-up", "Move up", action(i > 0 && (cx => this.save(cx, apps.move(this.doc, i, -1)))), "up"))
        .child(button(t, id + "-down", "Move down", action(i < this.doc.apps.length - 1 && (cx => this.save(cx, apps.move(this.doc, i, 1)))), "down"));
    }
    if (typeof entry !== "string") controls.child(button(t, id + "-edit", "Edit launcher…", action(cx => this.edit(entry, cx)), "square-pen"));
    controls.child(toggle(t, id + "-toggle", label, on, cx => this.save(cx, apps.toggle(this.doc, entry, !on))));
    return row(t, label, typeof entry === "string" ? "Built-in preset" : entry.launch[this.platform]?.command ?? entry.launch[this.platform]?.bundle ?? "Configured for another platform", controls);
  }

  external(t) {
    if (this.form) return this.formView(t);
    if (!this.doc) return C.message(t, `Check ${FILE} and reload it to edit the menu.`, true);
    const act = fn => this.busy ? null : fn;
    const disabled = apps.inactive(this.doc);
    const enabled = this.doc.apps.map((entry, i) => this.appRow(t, entry, i, true));
    return v_flex().w_full().gap(26)
      .child(v_flex().w_full().child(heading(t, "Open in menus"))
        .child(card(t, enabled.length ? enabled : [row(t, "No apps", "The Open in menus show no apps.", div())]))
        .child(caption(t, "Choose which apps appear in the Open in menus in Files, Search and Spaces.")))
      .when(disabled.length > 0, el => el.child(v_flex().w_full().child(heading(t, "Available to enable"))
        .child(card(t, disabled.map((entry, i) => this.appRow(t, entry, i, false))))))
      .child(v_flex().w_full().gap(12)
        .child(h_flex().gap(8).flex_wrap()
          .child(button(t, "add-launcher", "Add launcher…", act(cx => this.edit(null, cx))))
          .child(button(t, "restore-defaults", "Restore defaults…", act(cx => { this.reset = true; cx.notify(); }))))
        .when(this.reset, el => el.child(card(t, [row(t, "Restore the three built-in apps?", "This removes custom launchers from this configuration.",
          h_flex().gap(5).child(button(t, "reset-confirm", "Restore", act(cx => this.save(cx, { ...this.doc, apps: [...apps.presetIds], disabledApps: [] }))))
            .child(button(t, "reset-cancel", "Cancel", act(cx => { this.reset = false; cx.notify(); }))))]))));
  }

  saveExtensions(cx) {
    const tokens = this.extensions.value().trim().split(/[,\s]+/).filter(Boolean);
    const current = savedExtensions();
    const validPart = part => /^[\p{L}\p{N}_+-][\p{L}\p{N}\p{M}_+-]*$/u.test(part);
    if (tokens.some(ext => !ext.replace(/^\./, "").split(".").every(validPart))) {
      this.extensionsError = "Enter file extensions such as .pdf or .png, separated by commas.";
    } else if (current !== this.extensionsBase) {
      this.extensionsBase = current;
      this.extensions.set_value(current);
      this.extensionsError = "The extensions changed elsewhere. The current list is shown.";
    } else {
      const extensions = [...new Set(tokens.map(ext => "." + ext.replace(/^\./, "").toLowerCase()))];
      setShared(EXTERNAL_EXTENSIONS, extensions);
      this.extensionsBase = extensions.join(", ");
      this.extensions.set_value(this.extensionsBase);
      this.extensionsError = "";
    }
    cx.notify();
  }

  fileDoubleClick(t) {
    return v_flex().w_full().child(heading(t, "File Explorer"))
      .child(card(t, [row(t, "Open in default app on double-click",
        "Enter the local file extensions to open externally. Single-click still previews them in File Editor.",
        h_flex().gap(6).items_center().child(div().w(155).child(input(t, this.extensions)))
          .child(button(t, "save-extensions", "Apply", cx => this.saveExtensions(cx))))]))
      .when(Boolean(this.extensionsError), el => el.child(caption(t, this.extensionsError, t.ansi1)));
  }

  quick(t) {
    const dir = shared(DIR), timeout = effectiveTimeout(), least = shorter(timeout) === timeout;
    // A press reads the value again: another dialog can have changed it since this one was drawn.
    const step = next => () => setShared(TIMEOUT, next(effectiveTimeout()));
    return v_flex().w_full().child(card(t, [row(t, "Agent-written scripts", dir || DEFAULT_DIR,
      h_flex().gap(5).child(button(t, "pick-dir", "Choose folder…", cx => {
        cx.spawn(async cx => {
          try {
            const path = await pickFolder({ prompt: "Folder for agent-written scripts" });
            if (path) setShared(DIR, path);
            this.quickError = "";
          } catch (e) { this.quickError = message(e); }
          cx.notify();
        });
      })).when(Boolean(dir), el => el.child(button(t, "default-dir", "Reset", () => setShared(DIR, null))))),
      row(t, "Background job timeout", "Minutes before Quick Actions stops a new background job. Default is 30.",
        stepper(t, "timeout", "Background job timeout", `${timeout} min`,
          least ? ["1 min is the shortest", null] : [`Decrease to ${shorter(timeout)} min`, step(shorter)],
          [`Increase to ${longer(timeout)} min`, step(longer)]))]))
      .when(Boolean(this.quickError), el => el.child(caption(t, this.quickError, t.ansi1)));
  }

  // The old package can still configure collection and prices while it is
  // being upgraded. Only offer setup commands for helpers actually installed.
  findUsage(cx) {
    const present = (file, mod = "agent-usage") => readTextFile(`${appHome()}/mods/${mod}/${file}`).then(text => text != null, () => false);
    cx.spawn(async cx => {
      const [installed, claude, pi, spotify, stats, spaces, simple, forecast, database, list, issues, goodies, players, support] = await Promise.all([
        present("mod.json"), present("claude-statusline.mjs"), present("pi-quotas.js"),
        present("mod.json", "spotify-mini"), present("mod.json", "machine-stats"), present("mod.json", "spaces-sidebar"), present("compact.js"),
        present("forecast-schedule.js"), present("mod.json", "database-explorer"), present("mod.json", "mark-agents-unread"),
        present("mod.json", "issues"), present("mod.json", "holiday-goodies"), present("players.js", "spotify-mini"), onlineSupport(readTextFile, `${appHome()}/mods/agent-usage`),
      ]);
      // Agent tasks are drawn by the agents list, or by the spaces sidebar under its spaces.
      this.available = {
        agent_usage: installed,
        spotify_mini: spotify,
        music_player: spotify && players, // older versions only support Spotify
        machine_stats: stats,
        container_discovery: spaces,
        space_git: spaces,
        database_explorer: database,
        agent_tasks: list || spaces,
        issues,
        holiday_goodies: goodies,
      };
      this.hasUsage = installed;
      this.usage.helpers = { claude, pi, simple, forecast, ...support };
      if (!installed && this.section === "usage") this.section = "apps";
      cx.notify();
    });
  }

  setFeature(key, value) {
    // Merge with the current choices in case two settings dialogs are open. The first choice also keeps
    // those that show here from the layout's options: once there is a shared object, nothing reads them.
    const prefs = shared(FEATURES) ?? Object.fromEntries(Object.entries(layoutOptions() ?? {}).filter(([name]) => FEATURE_KEYS.includes(name)));
    setShared(FEATURES, { ...prefs, [key]: value });
  }

  // The player's commands wait in a queue, which this number ends. Without it, a choice that goes to
  // another app and back before the player looks would leave them waiting.
  setMusicPlayer(value) {
    if (value === musicPlayer(featurePrefs())) return;
    setShared(MUSIC_GENERATION, (Number(shared(MUSIC_GENERATION)) || 0) + 1);
    this.setFeature("music_player", value);
  }

  saveBirthday(cx) {
    const value = readBirthday(this.birthday.value()), current = showBirthday(shared(BIRTHDAY));
    if (value === null) this.birthdayError = "Enter a day and a month, such as 17 May.";
    else if (current !== this.birthdayBase) {
      this.birthdayBase = current;
      this.birthday.set_value(current);
      this.birthdayError = "The birthday changed elsewhere. The current one is shown.";
    } else {
      setShared(BIRTHDAY, value || null);
      this.birthdayBase = showBirthday(value);
      this.birthday.set_value(this.birthdayBase);
      this.birthdayError = "";
    }
    cx.notify();
  }

  features(t) {
    const prefs = featurePrefs();
    const feature = (key, title, detail) => {
      const supported = key !== "spotify_mini" || this.platform === "macos";
      const available = this.available?.[key];
      if (!supported || !available) {
        const why = !supported ? "Requires macOS" : available == null ? "Checking…" : "Not installed";
        return row(t, title, detail, div().text_size(12).text_color(t.dim).child(why));
      }
      const on = prefs[key] !== false;
      return row(t, title, detail, toggle(t, "feature-" + key, title, on, () => this.setFeature(key, !on)));
    };
    const seconds = intervals.some(([value]) => value === prefs.stats_interval) ? prefs.stats_interval : "10";
    const stats = [feature("machine_stats", "Machine Stats", "Show resource use for each connected machine in the sidebar.")];
    if (this.available?.machine_stats && prefs.machine_stats !== false) {
      stats.push(row(t, "Stats refresh", "How often to read stats while Herdr is active.",
        segmented(t, "stats-refresh", intervals, seconds, value => this.setFeature("stats_interval", value))));
    }
    // The names beside the tab row's buttons, or icons only. It is no feature of its own: tabs-names
    // reads the key on its next draw.
    const labels = shared(TOOLBAR_LABELS) === true;
    const tabs = [row(t, "Toolbar labels",
      "Names beside the Editor, Files, Search and Git buttons. Off, they are icons, each named in its tooltip. A window too narrow for the names shows the icons, and one too narrow for the icons hides the buttons.",
      toggle(t, "toolbar-labels", "Toolbar labels", labels, () => setShared(TOOLBAR_LABELS, !labels))),
      feature("holiday_goodies", "Holiday Goodies", "Small surprises on the agents' icons, on certain days and now and then.")];
    const festive = Boolean(this.available?.holiday_goodies) && prefs.holiday_goodies !== false;
    if (festive) {
      tabs.push(row(t, "Your birthday", "A day and a month, for a cake on that day. Leave it empty for no cake.",
        h_flex().gap(6).items_center().child(div().w(130).child(input(t, this.birthday)))
          .child(button(t, "save-birthday", "Apply", cx => this.saveBirthday(cx)))));
    }
    const music = [];
    if (this.platform === "macos" && this.available?.spotify_mini && this.available.music_player && prefs.spotify_mini !== false) {
      music.push(row(t, "Music app", "The app the status bar and the player control on this Mac.",
        segmented(t, "music-player", MUSIC_PLAYERS, musicPlayer(prefs),
          value => this.setMusicPlayer(value))));
    }
    return v_flex().w_full().gap(22)
      .child(v_flex().w_full().child(heading(t, "Sidebar")).child(card(t, [
        feature("agent_usage", "Agent Usage", "Show the widget and check usage limits."),
        ...stats,
        feature("container_discovery", "Docker and DDEV in Spaces", "Find and control containers. Agent Usage has its own devcontainer setting."),
        feature("space_git", "Git state in Spaces", "Show each space's branch and ahead/behind, and keep spaces of one repo together. Runs Git as agents finish."),
        feature("agent_tasks", "Agent tasks", "Show each agent's task list under it, in the agents list or under its space, read from its session log."),
      ])))
      .child(v_flex().w_full().child(heading(t, "Right panel")).child(card(t, [
        feature("issues", "Issues", "Show the open issues of the focused repository. Needs gh for GitHub, or tea for Forgejo."),
        feature("database_explorer", "Database Explorer", "Browse local databases and run SQL in the current space."),
      ])))
      .child(v_flex().w_full().child(heading(t, "Tabs and pane headers")).child(card(t, tabs))
        .when(festive && Boolean(this.birthdayError), el => el.child(caption(t, this.birthdayError, t.ansi1))))
      .child(v_flex().w_full().child(heading(t, "Status bar")).child(card(t, [
        feature("spotify_mini", "Mini Music", "Show playback controls and enable the player and its shortcuts."),
        ...music,
      ])).child(caption(t, "Turning a feature off stops its background work across layouts. Commands already running can finish.")));
  }

  render(cx) {
    const t = theme();
    // Herdr 0.1.19's Settings: as tall as 620 px or 85% of the window, and a
    // narrower navigation when the window is under 700 px.
    const viewport = globalThis.window?.viewport_size?.() ?? { width: 880 / 0.85, height: 620 / 0.85 };
    const zoom = settings()?.zoom || 1;
    const compact = viewport.width / zoom < 700;
    const nav = v_flex().min_h_full().p(10).gap(2)
      .child(div().px(compact ? 2 : 10).pt(6).pb(12).whitespace_nowrap().text_size(compact ? 14 : 16).font_semibold().text_color(t.foreground).child("Power Tools Settings"));
    for (const [id, [label, glyph]] of Object.entries(sections)) {
      if (id === "usage" && !this.hasUsage) continue;
      const on = id === this.section;
      nav.child(h_flex().id("section-" + id).gap(10).px(10).py(7).items_center().rounded(7).cursor_pointer()
        .tab_index(0).role("button").focus(s => s.border_1().border_color(t.accent)).accessibility_label(label)
        .bg(on ? t.raised : "#00000000").hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          this.section = id; this.handle.focus(); cx.notify();
        })
        .child(icon(glyph, 15).text_color(on ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).text_size(13.5).text_color(on ? t.foreground : t.muted).child(label)));
    }
    const usage = this.section === "usage";
    const header = h_flex().items_center().gap(8).flex_wrap()
      .child(div().flex_1().min_w(145).text_size(16).font_semibold().child(sections[this.section][0]))
      .when(usage && !compact, el => el.child(this.usage.tabs(t)))
      .child(C.icon(t, "close-settings", C.chrome("x"), "Close", () => closeOverlay(this.overlay), { place: "close" }));
    const edge = compact ? 16 : 22;
    const body = v_flex().px(compact ? 14 : 28).pt(usage ? edge : 18).pb(edge).gap(18);
    if (this.section === "features") body.child(this.features(t));
    else if (this.section === "repositories") body.child(this.repositoryView(t));
    else if (this.section === "quick") body.child(this.quick(t));
    else if (usage) body.child(this.usage.content(t, cx));
    else {
      if (this.error) body.child(card(t, [row(t, div().text_color(t.ansi1).child("External apps could not be saved or loaded"), div().text_color(t.ansi1).child(this.error),
        button(t, "reload-apps", "Reload", cx => this.load(cx)))]));
      body.child(this.external(t));
      if (!this.form) body.child(this.fileDoubleClick(t));
    }
    return h_flex().id("powertools-settings").w_full().h(Math.max(1, Math.min(620, viewport.height * 0.85 / zoom - 2))).min_h(0)
      .bg(t.popover).text_color(t.foreground).track_focus(this.handle).tab_index(0).tab_stop(false)
      // Herdr binds Escape to overlay.close in every dialog, and a binding runs before
      // on_key_down: taking that command is what keeps the dialog open.
      .when(this.asking() || (usage && this.usage.hasStep()), el => el.on_action("overlay.close", (_e, cx) => {
        cx.stop_propagation();
        if (usage) this.usage.back(cx);
        else this.back(cx);
      }))
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (!this.back(cx) && (!usage || !this.usage.back(cx))) closeOverlay(this.overlay);
      })
      .child(div().id("nav").flex_none().w(compact ? 174 : 212).h_full().min_h(0).border_r(1).border_color(t.border)
        .overflow_y_scrollbar().child(nav))
      .child(v_flex().flex_1().min_w(0).h_full().min_h(0)
        .child(v_flex().flex_none().px(compact ? 14 : 28).pt(edge).gap(12)
          .child(header).when(usage && compact, head => head.child(this.usage.tabs(t))))
        // The bar shows as long as there is more than fits, so people see that the page scrolls.
        .child(div().id("body-" + this.section + (usage ? "-" + this.usage.pageId() : (this.section === "repositories" ? this.repository : this.form) ? "-form" : ""))
          .flex_1().min_w(0).min_h(0).overflow_y_scrollbar().mode("always").child(body)));
  }
}
