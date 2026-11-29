// Worktrees by GitHub repo: a sidebar list (in place of Spaces) of the repos you
// track, and its dialogs (New worktree, Remove worktree, Choose repos, Setup script), which open
// this mod again with props { action }.
// Props for the list: { roots?: ["~/Projects"] }, the folders Choose repos looks in.

import { View } from "gpui-kit";
import { props } from "herdr";
import { Sidebar } from "./sidebar.js";
import { Create } from "./create.js";
import { Remove } from "./remove.js";
import { Track } from "./track.js";
import { Setup } from "./setup.js";

export default class RepoWorktrees extends View {
  init(_props, cx) {
    const action = props()?.action;
    this.part = action === "new" ? new Create() : action === "remove" ? new Remove() : action === "repos" ? new Track() : action === "setup" ? new Setup() : new Sidebar();
    this.part.init(cx);
  }

  render(cx) {
    return this.part.render(cx);
  }
}
