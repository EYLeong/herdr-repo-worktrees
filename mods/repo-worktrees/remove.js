// Remove worktree dialog. Props: { action: "remove", main, slug, path, branch, missing, locked }.
// Says what would be lost first (uncommitted changes; with the branch, commits
// on no remote), then removes the checkout and closes the spaces in it. That takes a
// moment: the folder is moved aside and git forgets it, and its files (node_modules and
// all) are deleted afterwards in the background, by herdr-core.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, setShared, readTextFile, checking, exec, hc } from "herdr";
import { git, inside, tilde, base } from "./git.js";
import { ICON, BUMP, place } from "./common.js";
import { windows, ps, psq, psArgs } from "./win.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export class Remove {
  init(cx) {
    const p = props() ?? {};
    this.deleteBranch = false;
    this.ready = false;
    this.busy = false;
    this.error = "";
    this.dirty = 0; // changed or untracked files
    this.unpushed = 0; // commits on the branch that no remote has
    this.submodules = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        if (!p.missing) {
          const status = await git(p.path, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"]);
          if (!status.ok) throw new Error(status.err || "git status failed.");
          this.dirty = status.out.split("\n").filter(Boolean).length;
          this.submodules = (await readTextFile(`${p.path}/.gitmodules`)) !== null;
        }
        if (p.branch) {
          const ahead = await git(p.main, ["rev-list", "--count", `refs/heads/${p.branch}`, "--not", "--remotes"]);
          this.unpushed = ahead.ok ? Number(ahead.out) || 0 : 0;
        }
      } catch (error) { this.error = String(error?.message ?? error); }
      this.ready = true;
      cx.notify();
      this.handle.focus();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  // The spaces working in this checkout.
  spaces() {
    const path = props().path;
    return spaces().filter((s) => !s.machine && inside(place(s) ?? "", path));
  }

  go(cx) {
    const p = props();
    if (!this.ready || this.busy || p.locked) return;
    cx.spawn(async (cx) => {
      this.busy = true;
      this.error = "";
      cx.notify();
      try { this.error = await this.remove(cx); }
      catch (error) { this.error = String(error?.message ?? error); }
      this.busy = false;
      if (!this.error) this.close();
      cx.notify();
    });
  }

  async remove(cx) {
    const p = props();
    const inThere = this.spaces();
    // Deleting the files is the slow part, so the folder moves aside first (a rename, at once)
    // under a hidden name beside it, and is deleted in the background once git has let it go.
    const parent = p.path.replace(/\/+$/, "").replace(/\/[^/]+$/, "");
    const aside = p.missing ? null : `${parent}/.${base(p.path)}.removing-${Date.now()}`;
    if (windows()) return this.removeWindows(p, inThere, parent, aside, cx);
    if (aside) {
      const mv = await exec("mv", [p.path, aside]);
      if (mv.code !== 0) return (mv.stderr || "").trim() || `Couldn't move ${tilde(p.path)} aside.`;
    }
    // Just this checkout: prune would forget every other missing one too. The folder's gone
    // from where git looks (moved, or missing already), and this dialog has said what's lost.
    const r = await git(p.main, ["worktree", "remove", "--force", p.path], 60000);
    if (!r.ok) {
      if (aside) await exec("mv", [aside, p.path]);
      return r.err || "git worktree remove failed.";
    }
    for (const s of inThere) run("space.close", { id: s.id, confirmed: true });
    if (aside) this.sweep(aside, parent);
    setShared(BUMP, { at: Date.now(), main: p.main });
    if (this.deleteBranch && p.branch) {
      const r = await git(p.main, ["branch", "-D", p.branch]);
      if (!r.ok) {
        this.deleteBranch = false;
        return `The worktree is gone, but ${p.branch} stays: ${r.err}`;
      }
    }
    return "";
  }

  // Windows: a folder can't be renamed while a program has it as its current folder (a shell in
  // one of its spaces), so its spaces close first and the rename is tried again for a few seconds
  // while they end. If it still can't be moved aside (an editor watching it, say), git deletes it
  // in place, which is slower.
  async removeWindows(p, inThere, parent, aside, cx) {
    for (const s of inThere) run("space.close", { id: s.id, confirmed: true });
    let moved = false;
    for (let i = 0; aside && !moved && i < 10; i++) {
      if (i) await new Promise((resolve) => cx.timer.after(300, () => resolve()));
      moved = (await ps(`Rename-Item -LiteralPath ${psq(p.path)} -NewName ${psq(base(aside))}`).catch(() => null))?.code === 0;
    }
    const r = await git(p.main, ["worktree", "remove", "--force", p.path], 600000);
    if (!r.ok) {
      if (moved) await ps(`Rename-Item -LiteralPath ${psq(aside)} -NewName ${psq(base(p.path))}`).catch(() => null);
      return r.err || "git worktree remove failed.";
    }
    if (moved) this.sweepWindows(aside, parent);
    setShared(BUMP, { at: Date.now(), main: p.main });
    if (this.deleteBranch && p.branch) {
      const b = await git(p.main, ["branch", "-D", p.branch]);
      if (!b.ok) {
        this.deleteBranch = false;
        return `The worktree is gone, but ${p.branch} stays: ${b.err}`;
      }
    }
    return "";
  }

  // As sweep(), in PowerShell. rmdir is the quickest delete, but cmd would split a path at
  // & | < > ^ ( ) % !, so those go to Remove-Item.
  sweepWindows(aside, parent) {
    const script = [
      "$ErrorActionPreference = 'Continue'",
      "function Drop($p) {",
      "  if (-not (Test-Path -LiteralPath $p)) { return }",
      "  if ($p -notmatch '[&|<>^()%!]') { cmd /c rmdir /s /q $p }",
      "  if (Test-Path -LiteralPath $p) { Start-Sleep 3; Remove-Item -LiteralPath $p -Recurse -Force }",
      "}",
      `Drop ${psq(aside.replace(/\//g, "\\"))}`,
      `Get-ChildItem -LiteralPath ${psq(parent)} -Directory -Force -Filter '.*.removing-*' | ForEach-Object { Drop $_.FullName }`,
    ].join("\n");
    const here = () => ps(script, { timeout: 600000 }).catch(() => {});
    hc(["run", "--bg", "--rm", "--no-notify", "--", "powershell", ...psArgs(script)]).then((r) => { if (r.code !== 0) here(); }, here);
  }

  // Deletes the moved folder in herdr-core, so it goes on after this dialog (or the window)
  // closes; with it, any left behind by a removal that was cut short.
  sweep(aside, parent) {
    const script = 'rm -rf "$1" 2>/dev/null || { sleep 3; rm -rf "$1"; }; for d in "$2"/.*.removing-*; do [ -d "$d" ] && rm -rf "$d"; done; exit 0';
    hc(["run", "--bg", "--rm", "--no-notify", "--", "sh", "-c", script, "sh", aside, parent]).then((r) => {
      // Without the core, delete it from here (an exec keeps running after the dialog closes).
      if (r.code !== 0) exec("rm", ["-rf", aside], { timeout: 600000 }).catch(() => {});
    }, () => exec("rm", ["-rf", aside], { timeout: 600000 }).catch(() => {}));
  }

  toggle(cx) {
    if (this.busy || !props().branch) return;
    this.deleteBranch = !this.deleteBranch;
    cx.notify();
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (e.key === "enter") this.go(cx);
    else if (e.key === "space" || e.key === "b") this.toggle(cx);
    else return;
    cx.stop_propagation();
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const n = this.spaces().length;
    const warn = (text) => div().text_size(12).text_color(t.blocked).child(text);
    const box = h_flex().size(16).flex_none().rounded(4).border(1).items_center().justify_center()
      .border_color(this.deleteBranch ? t.accent : t.input).bg(this.deleteBranch ? t.accent : t.background)
      .when(this.deleteBranch, (el) => el.child(svg(ICON("check")).size(12).text_color(t.accent_foreground)));
    const button = (id, label, solid, action) => div()
      .id(id)
      .h(30)
      .px(14)
      .flex()
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .text_size(12.5)
      .when(solid, (el) => el.bg(t.blocked).text_color("#ffffff").hover((s) => s.opacity(0.9)))
      .when(!solid, (el) => el.border(1).border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => action(cx))
      .child(label);
    const blocked = Boolean(p.locked);
    return v_flex()
      .id("remove")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child(`Remove worktree ${p.branch ?? ""}?`))
      .child(v_flex().gap(2)
        .child(div().text_color(t.muted).child(p.slug ?? ""))
        .child(div().truncate().text_size(12).text_color(t.dim).child(tilde(p.path ?? ""))))
      .child(div().text_color(t.muted).child(
        blocked
          ? `It's locked${p.locked !== "locked" ? `: ${p.locked}` : ""}. Unlock it with git worktree unlock first.`
          : p.missing
            ? "Its folder is already gone; this forgets it."
            : `Deletes this folder${n ? ` and closes ${n === 1 ? "its space" : `its ${n} spaces`}` : ""}. Its files go in the background, so this takes a moment.`))
      .when(!this.ready && !blocked, (el) => el.child(div().text_size(12).text_color(t.dim).child("Checking for changes…")))
      .when(this.ready && this.dirty > 0, (el) => el.child(warn(`${plural(this.dirty, "changed or untracked file")} will be lost.`)))
      .when(Boolean(p.branch) && !blocked, (el) => el.child(v_flex().gap(4)
        .child(h_flex().id("delete-branch").gap(8).items_center().cursor_pointer()
          .on_click((_e, cx) => this.toggle(cx))
          .child(box)
          .child(div().text_color(t.foreground).child(`Also delete the local branch ${p.branch}`)))
        .when(this.deleteBranch && this.unpushed > 0, (el) => el.child(div().pl(24).child(warn(`${plural(this.unpushed, "commit")} on it aren't on any remote: they will be lost.`))))
        .when(!this.deleteBranch, (el) => el.child(div().pl(24).text_size(11.5).text_color(t.dim).child("Kept: you can check it out again later.")))))
      .when(Boolean(this.error), (el) => el.child(warn(this.error)))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim)
          .when(this.busy, (el) => el.child(h_flex().gap(6).child(div().frames(SPINNER, 90)).child("Removing…")))
          .when(!this.busy && !blocked && Boolean(p.branch), (el) => el.child("space: toggle branch")))
        .child(button("cancel", "Cancel", false, () => this.close()))
        .when(!blocked, (el) => el.child(button("confirm", p.missing ? "Forget" : "Remove", true, (cx) => this.go(cx)))));
  }
}
