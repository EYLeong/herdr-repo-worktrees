// What the sidebar and its dialogs share.

import { div, svg } from "gpui-kit";
import { panes } from "herdr";
import { norm } from "./git.js";

export const ICON = (name) => `mods/repo-worktrees/icons/${name}.svg`;
// Set by the dialogs after they change a repo ({ at, main }): the sidebar reads that repo again.
export const BUMP = "repo-worktrees.bump";
// What the last new worktree started: "shell" or an agent's program key.
export const START = "repo-worktrees.start";
// The repos the sidebar lists: their main checkouts' paths. Unset until the first start picks some.
export const TRACKED = "repo-worktrees.repos";

// Each repo's setup script, by its main checkout's path: run in every new worktree of it.
export const SETUP = "repo-worktrees.setup";

export function setupOf(shared, main) {
  const all = shared(SETUP);
  return all && typeof all === "object" && typeof all[main] === "string" ? all[main] : "";
}

// Each repo's files to copy into every new worktree from its main checkout, by its main
// checkout's path: patterns as in .gitignore (see fileSpecs in git.js).
export const FILES = "repo-worktrees.files";

export function filesOf(shared, main) {
  const all = shared(FILES);
  const list = all && typeof all === "object" ? all[main] : null;
  return Array.isArray(list) ? list.filter((p) => typeof p === "string" && p.trim()) : [];
}

export function tracked(value) {
  return Array.isArray(value) ? value.filter((x) => typeof x === "string") : [];
}

// Where a space is now: its first terminal's live folder, else where it was made.
export function place(s, ps = panes()) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return norm(ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null);
}

export const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
export const urgent = (list) => list.reduce((m, s) => ((RANK[s.status] ?? 0) > (RANK[m] ?? 0) ? s.status : m), null);

// A session's state, as the agents list draws it: a spinner while working,
// "!" when it needs you, a dot when done, a ring when idle.
export function mark(t, status) {
  if (status === "working") return svg(ICON("spinner")).size(12).mx(1).flex_none().text_color(t.working).spin(900);
  if (status === "blocked") return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
  if (status === "done") return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
  if (status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  return null;
}

// A small square button with an icon, for rows.
export function iconButton(id, icon, tip, t, action, danger = false) {
  return div()
    .id(id)
    .size(20)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(5)
    .text_color(t.dim)
    .cursor_pointer()
    .hover((s) => s.bg(t.raised).text_color(danger ? t.blocked : t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((e, cx) => { cx.stop_propagation(); action(e, cx); })
    .child(svg(ICON(icon)).size(13));
}
