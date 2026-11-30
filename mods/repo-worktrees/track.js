// Choose repos dialog: every repo in the roots (and any already tracked
// elsewhere), each with a checkbox for whether the sidebar lists it.
// Props: { action: "repos", roots }. Changes apply as they're made.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared, pickFolder, checking } from "herdr";
import { readRepo, readAll, scan, tilde, norm } from "./git.js";
import { ICON, TRACKED, tracked } from "./common.js";

// As the sidebar groups them: by GitHub owner, repos not on GitHub last, then by name.
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });
const bySidebar = (a, b) => (!a.owner - !b.owner) || byName(a.owner ?? "", b.owner ?? "") || byName(a.slug, b.slug);

export class Track {
  init(cx) {
    this.list = []; // repos found, by slug
    this.loading = true;
    this.error = "";
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.filter = InputState.new({ placeholder: "filter repos" });
    this.filter.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.filter.on("submit", (_e, cx) => { const r = this.shown()[this.at]; if (r) this.toggle(r); cx.notify(); });
    this.filter.focus();
    cx.timer.after(120, () => this.filter.focus());
    if (checking()) return;
    cx.spawn(async (cx) => {
      const roots = Array.isArray(props()?.roots) ? props().roots : [];
      const dirs = (await Promise.all(roots.map(scan))).flat();
      // Tracked repos outside the roots are listed too, so they can be unticked here.
      const read = await readAll([...dirs, ...this.tracked()]);
      const byMain = new Map();
      for (const r of read.values()) if (r) byMain.set(r.main, r);
      this.list = [...byMain.values()].sort(bySidebar);
      this.loading = false;
      cx.notify();
    });
  }

  tracked() {
    return tracked(shared(TRACKED));
  }

  shown() {
    const f = this.filter.value().trim().toLowerCase();
    return this.list.filter((r) => !f || `${r.slug} ${r.main}`.toLowerCase().includes(f));
  }

  toggle(r) {
    const list = this.tracked();
    setShared(TRACKED, list.includes(r.main) ? list.filter((m) => m !== r.main) : [...list, r.main]);
  }

  // A repo outside the roots, from the system's folder picker.
  add(cx) {
    cx.spawn(async (cx) => {
      const folder = norm(await pickFolder({ prompt: "Track" }));
      if (!folder) return;
      const repo = await readRepo(folder).catch(() => null);
      if (!repo) {
        this.error = `${tilde(folder)} isn't in a git repo.`;
        return cx.notify();
      }
      this.error = "";
      if (!this.list.some((r) => r.main === repo.main)) this.list = [...this.list, repo].sort(bySidebar);
      if (!this.tracked().includes(repo.main)) this.toggle(repo);
      this.filter.set_value("");
      this.at = this.shown().findIndex((r) => r.main === repo.main);
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    const n = this.shown().length;
    if ((e.key === "down" || e.key === "up") && n) {
      this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
      cx.stop_propagation();
      cx.notify();
    }
  }

  render() {
    const t = theme();
    const rows = this.shown();
    if (this.at >= rows.length) this.at = Math.max(0, rows.length - 1);
    const on = new Set(this.tracked());
    const row = (r, i) => {
      const ticked = on.has(r.main);
      const [owner, name] = r.owner ? [r.owner, r.slug.split("/").pop()] : ["", r.slug];
      const worktrees = r.checkouts.filter((c) => !c.main).length;
      return h_flex()
        .id(`repo-${i}`)
        .flex_none()
        .h(40)
        .px(10)
        .gap(10)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .when(i === this.at, (el) => el.bg(t.selected))
        .when(i !== this.at, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { this.at = i; this.toggle(r); cx.notify(); })
        .child(h_flex().size(16).flex_none().rounded(4).border(1).items_center().justify_center()
          .border_color(ticked ? t.accent : t.input).bg(ticked ? t.accent : t.background)
          .when(ticked, (el) => el.child(svg(ICON("check")).size(12).text_color(t.accent_foreground))))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_none().text_color(t.foreground).child(name))
            .child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(owner || "not on GitHub")))
          .child(div().truncate().text_size(11).text_color(t.dim).child(tilde(r.main))))
        .when(worktrees > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${worktrees} worktree${worktrees === 1 ? "" : "s"}`)));
    };
    return v_flex()
      .id("track")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center()
        .child(div().flex_1().font_semibold().text_color(t.foreground).child("Repos in the sidebar"))
        .child(div().text_size(11).text_color(t.dim).child(this.loading ? "" : `${on.size} of ${this.list.length} tracked`)))
      .child(Input.new(this.filter).h(32).px(10).items_center().rounded(6).border(1).border_color(t.accent).bg(t.background).text_color(t.foreground))
      .child(
        div().relative().flex_1().min_h(0)
          .child(v_flex().id("track-list").size_full().overflow_y_scroll().children(rows.map(row))
            .when(this.loading, (el) => el.child(div().p(10).text_color(t.dim).child("Looking for repos…")))
            .when(!this.loading && rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child("No matching repos."))))
          .child(Scrollbar.vertical("track-list").absolute().inset_0()),
      )
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8).items_center()
        .child(div().id("add-folder").flex_none().h(28).px(10).flex().items_center().gap(6).rounded(6).border(1).border_color(t.border)
          .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.add(cx))
          .child(svg(ICON("folder-plus")).size(13))
          .child("Add a folder…"))
        .child(div().flex_1().text_right().text_size(11).text_color(t.dim).child("↑↓ choose · ↵ tick · esc done")));
  }
}
