// The sidebar list: the repos you track, by GitHub owner, each repo's checkouts
// (its main one and its worktrees) and the spaces working in them. Click a
// checkout to go to its space (or open one there), + to make a new worktree,
// the bin to remove one. "Choose repos…" picks what's listed; spaces outside
// every tracked repo are under "Other spaces", whose + makes one in no worktree.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, shared, setShared, layout, window, props, checking, nextCommand, appHome, home } from "herdr";
import * as fs from "fs/promises";
import { readRepo, readAll, scan, inside, expand, tilde, base } from "./git.js";
import { ICON, BUMP, TRACKED, tracked, setupOf, filesOf, place, urgent, mark, iconButton } from "./common.js";

const EVERY = 15000; // tracked repos are read again (a branch switched, a worktree made elsewhere), while the window is in front
const RECHECK = 60000; // a folder outside every tracked repo is asked about again after this
const NEWBORN = 1500; // a new space waits this long for its repo before showing under Other

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, as the other sidebar mods do.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
const RAIL_CELL = 32;

// Space avatars, the same as the shipped Spaces list (the picker reads these too).
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const PALETTE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];

const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });
const repoLabel = (r) => r.slug.split("/").pop();

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; } catch { return fallback; }
}

export class Sidebar {
  init(cx) {
    this.known = new Map(); // main checkout -> repo (readRepo): tracked ones, and ones found under a space
    this.missing = new Set(); // tracked main checkouts that can't be read (moved, deleted)
    this.asked = new Map(); // a place outside every known repo -> when it was asked about
    this.loaded = false; // the tracked repos were read once
    this.looking = 0;
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.bump = JSON.stringify(shared(BUMP) ?? null);
    this.seen = JSON.stringify(tracked(shared(TRACKED)));
    this.lastRead = Date.now();
    this.hovered = null;
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.fold = load("fold", {}); // repo main -> true when folded
    this.scroll = ScrollHandle.new();
    this.activeAt = -1;
    this.workflows = false; // the workflows mod is installed: the header offers it
    if (checking()) return;
    cx.spawn(async (cx) => {
      this.workflows = await fs.exists(`${appHome()}/mods/workflows/main.js`).catch(() => false);
      if (this.workflows) cx.notify();
    });
    if (shared(TRACKED) === undefined || shared(TRACKED) === null) this.seed(cx);
    else this.readTracked(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
    // Keys: "repo-worktrees.new" (pick a repo), "repo-worktrees.new-here" (the current space's
    // repo), "repo-worktrees.repos" (choose the repos listed) and "repo-worktrees.new-space"
    // (a space in no worktree).
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c === "new") this.create(null);
        else if (c === "new-here") this.create(this.model().repoOf.get(spaces().find((s) => s.active)?.id)?.main ?? null);
        else if (c === "repos") this.choose();
        else if (c === "new-space") this.newSpace();
      }
    });
  }

  roots() {
    const r = props()?.roots;
    return (Array.isArray(r) && r.length ? r : ["~/Projects"]).map(expand);
  }

  tracked() {
    return tracked(shared(TRACKED));
  }

  // The first start tracks the repos already in use: those with worktrees or a space in them.
  seed(cx) {
    cx.spawn(async (cx) => {
      const dirs = (await Promise.all(this.roots().map(scan))).flat();
      const repos = [...(await readAll(dirs)).values()].filter(Boolean);
      const places = spaces().filter((s) => !s.machine).map((s) => place(s)).filter(Boolean);
      const used = repos.filter((r) => r.checkouts.some((c) => !c.main || places.some((p) => inside(p, c.path))));
      for (const r of used) this.known.set(r.main, r);
      if (shared(TRACKED) === undefined || shared(TRACKED) === null) setShared(TRACKED, [...new Set(used.map((r) => r.main))]);
      this.seen = JSON.stringify(this.tracked());
      this.loaded = true;
      cx.notify();
    });
  }

  // Reads these tracked repos again (all of them by default).
  readTracked(cx, mains = this.tracked()) {
    cx.spawn(async (cx) => {
      const read = await readAll(mains);
      let changed = !this.loaded;
      for (const [main, repo] of read) {
        if (!repo) {
          changed ||= !this.missing.has(main);
          this.missing.add(main);
          continue;
        }
        changed ||= this.missing.delete(main) || JSON.stringify(this.known.get(repo.main)) !== JSON.stringify(repo);
        this.known.set(repo.main, repo);
      }
      this.loaded = true;
      // Every redraw is the whole window's: only when something changed.
      if (changed) cx.notify();
    });
  }

  // Places outside every tracked checkout: a worktree made elsewhere, or a repo you don't track.
  lookup(places, cx) {
    this.looking++;
    cx.spawn(async (cx) => {
      for (const repo of (await readAll(places)).values()) if (repo) this.known.set(repo.main, repo);
      this.looking--;
      cx.notify();
    });
  }

  tick(cx) {
    const now = Date.now();
    const bump = JSON.stringify(shared(BUMP) ?? null);
    if (bump !== this.bump) {
      this.bump = bump;
      const main = shared(BUMP)?.main;
      this.readTracked(cx, main ? [main] : undefined);
    }
    // Repos tracked since the last look: read them.
    const list = this.tracked();
    if (JSON.stringify(list) !== this.seen) {
      const before = new Set(JSON.parse(this.seen));
      this.seen = JSON.stringify(list);
      const added = list.filter((main) => !before.has(main));
      if (added.length) this.readTracked(cx, added);
    }
    const sp = spaces(), ps = panes();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const m = this.model(sp, ps);
    if (this.loaded) {
      const ask = [];
      for (const { p } of m.unknown) if (now - (this.asked.get(p) ?? 0) > RECHECK) { this.asked.set(p, now); ask.push(p); }
      if (ask.length) this.lookup(ask, cx);
    }
    // A command or an agent's turn just ended in a space: its checkout may be on another branch.
    const changed = new Set();
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      const r = m.repoOf.get(spaceOf[p.tab].id);
      if (this.busy[p.pane] && !busy[p.pane] && r) changed.add(r.main);
    }
    this.busy = busy;
    if (window().active && now - this.lastRead > EVERY) {
      this.lastRead = now;
      this.readTracked(cx);
    } else if (changed.size) this.readTracked(cx, [...changed]);
    this.colors(sp);
    if (this.loaded && !this.looking) this.order(sp, m);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  // Which tracked checkout each space works in (the deepest one holding its place),
  // the tracked repos by owner, and the order the spaces are drawn in.
  model(sp = spaces(), ps = panes()) {
    const mains = this.tracked();
    const repos = mains.map((main) => this.known.get(main)).filter(Boolean);
    const missing = mains.filter((main) => !this.known.has(main) && this.missing.has(main));
    const at = new Map(); // checkout path -> its spaces
    const repoOf = new Map(); // space id -> its tracked repo
    const untracked = new Map(); // space id -> the repo it's in, which isn't tracked
    const other = [], unknown = [];
    const deepest = (p, list) => {
      let best = null;
      for (const r of list) for (const c of r.checkouts) if (inside(p, c.path) && (!best || c.path.length > best.c.path.length)) best = { r, c };
      return best;
    };
    const rest = [...this.known.values()].filter((r) => !mains.includes(r.main));
    for (const s of sp) {
      const p = s.machine ? null : place(s, ps);
      const best = p && deepest(p, repos);
      if (best) {
        if (!at.has(best.c.path)) at.set(best.c.path, []);
        at.get(best.c.path).push(s);
        repoOf.set(s.id, best.r);
        continue;
      }
      other.push(s);
      if (!p) continue;
      unknown.push({ s, p });
      const elsewhere = deepest(p, rest);
      if (elsewhere) untracked.set(s.id, elsewhere.r);
    }
    const owners = new Map();
    for (const r of repos) {
      const k = r.owner ?? "";
      if (!owners.has(k)) owners.set(k, []);
      owners.get(k).push(r);
    }
    const groups = [...owners.entries()]
      .sort(([a], [b]) => (a === "") - (b === "") || byName(a, b))
      .map(([owner, list]) => ({ owner, repos: list.sort((a, b) => byName(repoLabel(a), repoLabel(b))) }));
    const order = [];
    for (const g of groups) for (const r of g.repos) for (const c of r.checkouts) order.push(...(at.get(c.path) ?? []));
    order.push(...other);
    return { groups, missing, at, repoOf, untracked, other, unknown, order };
  }

  // Spaces in the order they're drawn, so ctrl-1..9 and the picker follow the list.
  order(sp, m) {
    if (sp.some((s) => !this.shown.has(s.id))) return;
    const now = sp.filter((s) => !s.machine).map((s) => s.id);
    const target = m.order.filter((s) => !s.machine).map((s) => s.id);
    if (now.length !== target.length) return;
    if (now.every((id, i) => id === target[i])) { this.ordering = null; return; }
    // A move can lose to a sync from elsewhere: let the echo settle before trying again.
    const key = JSON.stringify([now, target]);
    if (this.ordering?.key === key && Date.now() - this.ordering.at < 1500) return;
    this.ordering = { key, at: Date.now() };
    for (let i = 0; i < target.length; i++) {
      const from = now.indexOf(target[i]);
      if (from === i) continue;
      run("space.move", { id: target[i], index: i + 1 });
      now.splice(i, 0, now.splice(from, 1)[0]);
    }
  }

  // Each space keeps a color, as the shipped Spaces list gives them.
  colors(sp) {
    const stored = shared("space.colors") ?? {};
    const ids = new Set(sp.map((s) => s.id));
    const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(stored).length;
    for (const s of sp) {
      if (kept[s.id] || s.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[s.id] = PALETTE.reduce((best, c) => (uses(c) < uses(best) ? c : best));
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
  }

  // New spaces wait a moment for their repo, so they appear in place instead of jumping there.
  settle(m) {
    const now = Date.now();
    for (const s of spaces()) {
      if (this.shown.has(s.id)) continue;
      if (m.repoOf.has(s.id) || now - (this.born[s.id] ??= now) > NEWBORN) this.shown.add(s.id);
    }
  }

  toggle(r, cx) {
    if (this.fold[r.main]) delete this.fold[r.main];
    else this.fold[r.main] = true;
    localStorage.setItem("fold", JSON.stringify(this.fold));
    cx.notify();
  }

  hover(id) {
    return (on, cx) => {
      if (on) this.hovered = id;
      else if (this.hovered === id) this.hovered = null;
      cx.notify();
    };
  }

  // --- actions

  go(c, s) {
    if (s) run("space.select", { id: s.id });
    else if (!c.missing) run("space.new", { folder: c.path });
  }

  menu(s) {
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: s.id } } });
  }

  track(main, on) {
    const list = this.tracked().filter((m) => m !== main);
    setShared(TRACKED, on ? [...list, main] : list);
    this.hovered = null; // the row goes from under the pointer, and no hover-out comes
  }

  // A space in no worktree, under Other spaces: it starts at home, since by default a new space
  // starts where the focused terminal is, which is usually a worktree. Called "~" until named
  // or until its terminal moves elsewhere.
  newSpace() {
    run("space.new", { folder: home(), machine: "" });
  }

  choose() {
    openOverlay({ mod: "repo-worktrees", kind: "dialog", width: 520, height: 540, props: { action: "repos", roots: this.roots() } });
  }

  setup(r) {
    openOverlay({ mod: "repo-worktrees", kind: "dialog", width: 640, height: 540, props: { action: "setup", main: r.main, slug: r.slug } });
  }

  create(main) {
    const m = this.model();
    const current = m.repoOf.get(spaces().find((s) => s.active)?.id)?.main ?? null;
    const repos = m.groups.flatMap((g) => g.repos)
      .map((r) => ({
        main: r.main,
        name: r.name,
        slug: r.slug,
        remote: r.remote,
        live: r.checkouts.some((c) => !c.main || m.at.has(c.path)),
        checkouts: r.checkouts.map((c) => ({ path: c.path, branch: c.branch })),
      }));
    if (!repos.length) return this.choose();
    openOverlay({ mod: "repo-worktrees", kind: "dialog", width: 540, height: main ? 500 : 520, props: { action: "new", repos, repo: main ?? null, current } });
  }

  remove(r, c) {
    openOverlay({
      mod: "repo-worktrees",
      kind: "dialog",
      width: 480,
      height: 330,
      props: { action: "remove", main: r.main, slug: r.slug, path: c.path, branch: c.branch, missing: c.missing, locked: c.locked },
    });
  }

  // --- rows

  ownerRow(owner, t) {
    return h_flex().id(`owner-${owner}`).h(26).mt(6).flex_none().px(8).items_center().text_size(11).text_color(t.dim)
      .child(div().truncate().child(owner || "Other repos"));
  }

  repoRow(r, m, t) {
    const id = `repo-${r.main}`;
    const open = !this.fold[r.main];
    const inThere = r.checkouts.flatMap((c) => m.at.get(c.path) ?? []);
    const status = urgent(inThere);
    const worktrees = r.checkouts.filter((c) => !c.main).length;
    const hovered = this.hovered === id;
    return h_flex()
      .id(id)
      .h(28)
      .flex_none()
      .pl(8)
      .pr(4)
      .gap(6)
      .items_center()
      .rounded(8)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_hover(this.hover(id))
      .tooltip(`${r.slug} · ${tilde(r.main)}`)
      .on_click((_e, cx) => this.toggle(r, cx))
      .child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(11).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(repoLabel(r)))
      .when(!open && !hovered && Boolean(status) && status !== "idle", (el) => el.child(mark(t, status)))
      .when(!open && !hovered && worktrees > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(String(worktrees))))
      .when(hovered, (el) => el
        .child(iconButton(`new-${r.main}`, "plus", `New worktree of ${r.slug}`, t, () => this.create(r.main)))
        .child(iconButton(`setup-${r.main}`, "terminal", setupOf(shared, r.main) || filesOf(shared, r.main).length ? "Edit setup…" : "Add setup (files to copy, a script)…", t, () => this.setup(r)))
        .child(iconButton(`untrack-${r.main}`, "x", "Stop tracking (nothing is deleted)", t, () => this.track(r.main, false))));
  }

  // A tracked repo that can't be read: moved or deleted.
  missingRow(main, t) {
    const id = `gone-${main}`;
    return h_flex()
      .id(id)
      .h(28)
      .flex_none()
      .pl(25)
      .pr(4)
      .gap(6)
      .items_center()
      .rounded(8)
      .hover((s) => s.bg(t.hover))
      .on_hover(this.hover(id))
      .tooltip(`${tilde(main)} isn't a git repo any more`)
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(base(main)))
      .child(div().flex_none().text_size(11).text_color(t.blocked).child("not found"))
      .child(iconButton(`untrack-${main}`, "x", "Stop tracking", t, () => this.track(main, false)));
  }

  // A checkout's row, and a row for each further space in it: [{ row, active }].
  checkoutRows(r, c, m, t) {
    const list = (m.at.get(c.path) ?? []).filter((x) => this.shown.has(x.id));
    const s = list[0];
    const id = `co-${c.path}`;
    const hovered = this.hovered === id;
    const on = Boolean(s?.active);
    const branch = c.branch ?? `${base(c.path)} (detached)`;
    const named = s?.named ? s.name : null;
    const tag = (text, color = t.dim) => div().flex_none().text_size(11).text_color(color).child(text);
    const row = h_flex()
      .id(id)
      .h(28)
      .flex_none()
      .pl(23)
      .pr(4)
      .gap(8)
      .items_center()
      .rounded(8)
      .cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((st) => st.bg(t.hover)))
      .on_hover(this.hover(id))
      .tooltip(`${tilde(c.path)}${c.main ? " (main checkout)" : ""}${s ? "" : c.missing ? " · its folder is gone" : " · click to open a space"}`)
      .on_click(() => this.go(c, s))
      .when(Boolean(s), (el) => el.on_mouse_down("right", () => this.menu(s)))
      .child(svg(ICON(c.main ? "folder" : "git-branch")).size(13).flex_none().text_color(s ? t.muted : t.dim))
      .child(div().flex_initial().min_w(40).truncate().text_color(s ? t.foreground : t.muted).child(named ?? branch))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(named ? branch : ""))
      .when(c.missing, (el) => el.child(tag("missing", t.blocked)))
      .when(Boolean(c.locked), (el) => el.child(tag("locked")))
      .when(list.length > 1 && !hovered, (el) => el.child(tag(String(list.length))))
      .when(hovered && !c.main, (el) => el.child(iconButton(`rm-${c.path}`, "trash", "Remove worktree…", t, () => this.remove(r, c), true)))
      .when(!(hovered && !c.main) && Boolean(s), (el) => el.child(h_flex().w(20).flex_none().justify_center().child(mark(t, s.status) ?? div())));
    // A second space in the same checkout gets a row of its own.
    return [{ row, active: Boolean(s?.active) }, ...list.slice(1).map((x) => ({ row: this.spaceRow(x, t, 44, false), active: x.active }))];
  }

  spaceRow(s, t, indent = 8, avatar = true, repo = null) {
    const id = `space-${s.id}`;
    const hovered = this.hovered === id;
    return h_flex()
      .id(id)
      .h(28)
      .flex_none()
      .pl(indent)
      .pr(4)
      .gap(9)
      .items_center()
      .rounded(8)
      .cursor_pointer()
      .when(s.active, (el) => el.bg(t.selected))
      .when(!s.active, (el) => el.hover((st) => st.bg(t.hover)))
      .on_hover(this.hover(id))
      .on_click(() => run("space.select", { id: s.id }))
      .on_mouse_down("right", () => this.menu(s))
      .when(avatar, (el) => el.child(h_flex().size(18).flex_none().rounded(5).bg(this.fill(s, t)).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child([...s.name][0]?.toUpperCase() ?? "?")))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(s.name))
      .when(Boolean(s.machine), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(s.machine)))
      // A space in a repo you don't track offers to track it.
      .when(hovered && Boolean(repo), (el) => el.child(iconButton(`track-${s.id}`, "folder-plus", `Track ${repo.slug}`, t, () => this.track(repo.main, true))))
      .when(!(hovered && repo), (el) => el.child(h_flex().w(20).flex_none().justify_center().child(mark(t, s.status) ?? div())));
  }

  fill(s, t) {
    const color = (shared("space.colors") ?? {})[s.id] ?? "ansi6";
    return color.startsWith("#") ? color : (MARK[color] ?? t[color]);
  }

  // The rail: every space as a number, in list order.
  rail(t, m) {
    const list = m.order.filter((s) => this.shown.has(s.id));
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).flex_none().justify_center().items_center()
        .child(iconButton("rail-new", "plus", "New worktree…", t, () => this.create(null))))
      .child(v_flex().flex_1().min_h(0).gap(2).items_center().overflow_y_scrollbar()
        .children(list.map((s, i) => h_flex()
          .id(`rail-${s.id}`)
          .relative()
          .w(RAIL_CELL)
          .h(26)
          .flex_none()
          .rounded(6)
          .justify_center()
          .items_center()
          .when(s.active, (el) => el.bg(t.selected))
          .when(!s.active, (el) => el.hover((st) => st.bg(t.hover)))
          .tooltip(s.name)
          .on_click(() => run("space.select", { id: s.id }))
          .child(div().text_color(s.active ? t.foreground : t.muted).child(String(i + 1)))
          .child(div().absolute().right(5).text_color(t[s.status] ?? t.dim).child(s.status === "blocked" || s.status === "done" ? "●" : "")))));
  }

  render() {
    const t = theme();
    const m = this.model();
    this.settle(m);
    if (narrow()) return this.rail(t, m);
    const rows = [];
    let activeAt = -1;
    const push = (row, active = false) => {
      if (active) activeAt = rows.length;
      rows.push(row);
    };
    const note = (id, text) => h_flex().id(id).h(28).flex_none().px(8).items_center().text_size(12).text_color(t.dim).child(text);
    if (!this.loaded) push(note("loading", "Reading repos…"));
    else if (!this.tracked().length) {
      push(v_flex().id("empty").flex_none().px(8).py(6).gap(8)
        .child(div().text_size(12).text_color(t.dim).child("Choose the repos to list here, and their worktrees show up under them."))
        .child(div().id("empty-choose").flex_none().self_start().h(26).px(10).flex().items_center().rounded(6).border(1).border_color(t.border)
          .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => this.choose())
          .child("Choose repos…")));
    }
    for (const g of m.groups) {
      push(this.ownerRow(g.owner, t));
      for (const r of g.repos) {
        push(this.repoRow(r, m, t));
        if (this.fold[r.main]) continue;
        for (const c of r.checkouts) for (const { row, active } of this.checkoutRows(r, c, m, t)) push(row, active);
      }
    }
    if (m.missing.length) {
      push(this.ownerRow("Not found", t));
      for (const main of m.missing) push(this.missingRow(main, t));
    }
    // Shown even with none, for its +.
    const other = m.other.filter((s) => this.shown.has(s.id));
    if (this.loaded) {
      push(h_flex().id("other").h(26).mt(6).flex_none().pl(8).pr(4).items_center().justify_between().text_size(11).text_color(t.dim)
        .child("Other spaces")
        .child(iconButton("other-new", "plus", "New space (in no worktree)", t, () => this.newSpace())));
      for (const s of other) push(this.spaceRow(s, t, 8, true, m.untracked.get(s.id) ?? null), s.active);
    }
    // Bring the active space into view when it, or its place in the list, changes.
    const active = spaces().find((s) => s.active)?.id;
    if (active !== this.revealed || activeAt !== this.activeAt) {
      this.revealed = active;
      this.activeAt = activeAt;
      if (activeAt >= 0) this.scroll.scroll_to_item(activeAt);
    }
    const headButton = (id, icon, tip, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click(action)
      .child(svg(ICON(icon)).size(14));
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).flex_none().pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .child(h_flex().gap(6).items_center()
          .child("Worktrees")
          .when(!this.loaded || this.looking > 0, (el) => el.child(svg(ICON("spinner")).size(10).text_color(t.dim).spin(900))))
        .child(h_flex().gap(2).items_center()
          .when(this.workflows, (el) => el.child(headButton("wt-workflows", "workflow", "Workflows…", () => run("mod.open", { name: "workflows" }))))
          .child(headButton("wt-repos", "folder-plus", "Choose repos…", () => this.choose()))
          .child(headButton("wt-new", "plus", "New worktree…", () => this.create(null)))))
      .child(v_flex().flex_1().min_h(0).px(8).pb(14).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(rows));
  }
}
