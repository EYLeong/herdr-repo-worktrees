// Setup script dialog: the script a repo's new worktrees run first.
// Props: { action: "setup", main, slug }. Kept in shared state by the main
// checkout's path; nothing is written into the repo.

import { div } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared, settings, checking } from "herdr";
import { conductorSetup } from "./git.js";
import { SETUP, setupOf } from "./common.js";

export class Setup {
  init(cx) {
    const p = props() ?? {};
    const t = theme();
    this.saved = setupOf(shared, p.main);
    this.conductor = null;
    this.editor = EditorState.new({
      language: "bash",
      value: this.saved,
      folding: false,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
    this.editor.on("change", (_e, cx) => cx.notify());
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.editor.focus();
    cx.timer.after(120, () => this.editor.focus());
    if (checking()) return;
    cx.spawn(async (cx) => {
      this.conductor = await conductorSetup(p.main).catch(() => null);
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  // An empty script removes it.
  save() {
    const main = props().main;
    const all = { ...(shared(SETUP) ?? {}) };
    const script = this.editor.value().replace(/\s+$/, "");
    if (script) all[main] = script + "\n";
    else delete all[main];
    setShared(SETUP, all);
    this.close();
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (e.key === "s" && (e.modifiers?.platform || e.modifiers?.control)) {
      cx.stop_propagation();
      this.save();
    }
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const text = this.editor.value();
    const changed = text.replace(/\s+$/, "") !== this.saved.replace(/\s+$/, "");
    const button = (id, label, solid, action) => div()
      .id(id)
      .h(30)
      .px(14)
      .flex()
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .text_size(12.5)
      .when(solid, (el) => el.bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.9)))
      .when(!solid, (el) => el.border(1).border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click(() => action())
      .child(label);
    const code = (s) => div().px(4).rounded(3).bg(t.raised).text_color(t.foreground).child(s);
    // Conductor's script, offered while it isn't what's here already.
    const offer = this.conductor && text.trim() !== this.conductor.script.trim();
    return v_flex()
      .id("setup")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child(`Setup script for ${p.slug ?? ""}`))
      .child(div().text_color(t.muted).child("Runs in a setup tab of each new worktree of this repo, in your shell, from the worktree's folder. The agent starts once it succeeds."))
      .child(h_flex().flex_wrap().gap(4).items_center().text_size(11.5).text_color(t.dim)
        .child(code("$HERDR_REPO_ROOT")).child("the main checkout ·")
        .child(code("$HERDR_WORKTREE")).child("·").child(code("$HERDR_BRANCH")).child("·").child(code("$HERDR_REPO")))
      .when(Boolean(offer), (el) => el.child(h_flex().gap(8).items_center().px(10).py(7).rounded(6).bg(t.raised)
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(`Conductor has a setup script for this repo (${this.conductor.file}).`))
        .child(div().id("use-conductor").flex_none().text_size(12).text_color(t.accent).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.editor.set_value(this.conductor.script); this.editor.focus(); cx.notify(); })
          .child(text.trim() ? "Replace with it" : "Use it"))))
      .child(div().flex_1().min_h(0).rounded(6).border(1).border_color(t.input).bg(t.background).overflow_hidden()
        .child(Editor.new(this.editor).font_family(settings().font_family ?? "JetBrains Mono").text_size(13).size_full()))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim).child(changed ? "⌘S save · esc discard" : "esc close"))
        .when(Boolean(this.saved), (el) => el.child(button("remove", "Remove", false, () => { this.editor.set_value(""); this.save(); })))
        .child(button("cancel", "Cancel", false, () => this.close()))
        .child(button("save", "Save", true, () => this.save())));
  }
}
