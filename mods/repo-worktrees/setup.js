// Setup dialog: what every new worktree of a repo gets before its agent starts. Files to copy
// from the main checkout (an .env, say: files git doesn't track), and a script run in a setup
// tab. Props: { action: "setup", main, slug }. Kept in shared state by the main checkout's
// path; nothing is written into the repo.

import { div } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared, settings, checking } from "herdr";
import { windows } from "./win.js";
import { matchFiles } from "./git.js";
import { SETUP, FILES, setupOf, filesOf } from "./common.js";

// "a, b" or one per line: the patterns typed.
const patterns = (text) => text.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);

export class Setup {
  init(cx) {
    const p = props() ?? {};
    const t = theme();
    this.saved = setupOf(shared, p.main);
    this.savedFiles = filesOf(shared, p.main);
    this.matches = null; // what the patterns match in the main checkout now: paths, or { error }
    this.asked = 0;
    this.focusedOn = null;
    this.editor = EditorState.new({
      language: "bash",
      value: this.saved,
      folding: false,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
    this.editor.on("change", (_e, cx) => cx.notify());
    this.files = InputState.new({ placeholder: ".env.development, config/local.json", value: this.savedFiles.join(", ") });
    this.files.on("change", (_e, cx) => { this.look(cx); cx.notify(); });
    this.files.on("focus", (_e, cx) => { this.focusedOn = "files"; cx.notify(); });
    this.files.on("blur", (_e, cx) => { if (this.focusedOn === "files") this.focusedOn = null; cx.notify(); });
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.editor.focus();
    cx.timer.after(120, () => this.editor.focus());
    this.look(cx, 0);
  }

  // What the patterns match, once typing stops.
  look(cx, wait = 300) {
    if (checking()) return;
    const ask = ++this.asked;
    cx.timer.after(wait, (cx) => {
      if (ask !== this.asked) return;
      cx.spawn(async (cx) => {
        let found;
        try { found = await matchFiles(props().main, patterns(this.files.value())); }
        catch (error) { found = { error: String(error?.message ?? error) }; }
        if (ask === this.asked) { this.matches = found; cx.notify(); }
      });
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  // An empty script, or no files, removes that part.
  save() {
    const main = props().main;
    const scripts = { ...(shared(SETUP) ?? {}) };
    const script = this.editor.value().replace(/\s+$/, "");
    if (script) scripts[main] = script + "\n";
    else delete scripts[main];
    setShared(SETUP, scripts);
    const lists = { ...(shared(FILES) ?? {}) };
    const files = patterns(this.files.value());
    if (files.length) lists[main] = files;
    else delete lists[main];
    setShared(FILES, lists);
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
    const files = patterns(this.files.value());
    const changed = text.replace(/\s+$/, "") !== this.saved.replace(/\s+$/, "") || files.join("\n") !== this.savedFiles.join("\n");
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
    const win = windows();
    // Its variables: $env:NAME in PowerShell (Windows), $NAME in sh.
    const code = (s) => div().px(4).rounded(3).bg(t.raised).text_color(t.foreground).child(win ? `$env:${s}` : `$${s}`);
    const label = (s) => div().text_size(11.5).text_color(t.dim).child(s);
    const m = this.matches;
    const found = !files.length ? "Matched as in .gitignore: a name without / in any folder, with / from the top. Only files git doesn't track; node_modules is skipped."
      : m === null ? "Looking…"
      : m.error ? m.error
      : m.length ? `Copies ${m.length === 1 ? m[0] : `${m.length} files: ${m.slice(0, 4).join(", ")}${m.length > 4 ? ", …" : ""}`}`
      : "Matches nothing in the main checkout now.";
    return v_flex()
      .id("setup")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child(`Setup for ${p.slug ?? ""}`))
      .child(div().text_color(t.muted).child(`Every new worktree of this repo gets these before its agent starts: the files are copied in from the main checkout, then the script runs in a setup tab, ${win ? "in PowerShell" : "in your shell"}, from the worktree's folder.`))
      .child(v_flex().gap(5)
        .child(label("Files to copy from the main checkout"))
        .child(Input.new(this.files).h(32).px(10).items_center().rounded(6).border(1)
          .border_color(this.focusedOn === "files" ? t.accent : t.input).bg(t.background).text_color(t.foreground))
        .child(div().text_size(11.5).truncate().text_color(m?.error ? t.blocked : t.dim).child(found)))
      .child(v_flex().gap(5).flex_1().min_h(0)
        .child(h_flex().flex_wrap().gap(4).items_center().text_size(11.5).text_color(t.dim)
          .child("Script ·")
          .child(code("HERDR_REPO_ROOT")).child("the main checkout ·")
          .child(code("HERDR_WORKTREE")).child("·").child(code("HERDR_BRANCH")).child("·").child(code("HERDR_REPO")))
        .child(div().flex_1().min_h(0).rounded(6).border(1).border_color(t.input).bg(t.background).overflow_hidden()
          .child(Editor.new(this.editor).font_family(settings().font_family ?? "JetBrains Mono").text_size(13).size_full())))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim).child(changed ? `${win ? "ctrl+S" : "⌘S"} save · esc discard` : "esc close"))
        .when(Boolean(this.saved) || this.savedFiles.length > 0, (el) => el.child(button("remove", "Remove", false, () => { this.editor.set_value(""); this.files.set_value(""); this.save(); })))
        .child(button("cancel", "Cancel", false, () => this.close()))
        .child(button("save", "Save", true, () => this.save())));
  }
}
