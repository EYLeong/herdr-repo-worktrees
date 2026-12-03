# Worktrees

A sidebar that lists your git repos and their worktrees instead of a flat list of spaces: one
space per worktree. Each tracked repo shows its main checkout and every worktree, with the
agent status of the spaces working in them. From the sidebar you make a worktree (from a new
branch, an existing branch, or a GitHub pull request), open it with a shell, an agent or a
workflow, have it set up first (files like an `.env` copied in from the main checkout, then a
per-repo script), and remove it again without waiting for its files
to be deleted.

![Worktrees](preview.png)

## What you see

The mod fills one sidebar block, on the theme's `chrome` background at 13px.

- **Header** (31px): "Worktrees" in 11.5px `dim`, with a spinning ring while repos are read.
  On the right, 26px icon buttons: *Workflows…* (only when the `workflows` mod is
  installed), *Choose repos…* (folder-plus) and *New worktree…* (+).
- **Owner rows** (26px, 11px `dim`): the GitHub owner of the repos below; "Other repos" for
  repos with no GitHub remote. Owners are sorted by name, other repos last.
- **Repo rows** (28px, rounded 8): a chevron (11px), the repo name in medium weight. Folded,
  the row shows its spaces' most urgent agent status and its worktree count. Hovered, it
  shows three 20px icon buttons: *New worktree* (+), *Setup* (terminal) and *Stop
  tracking* (×, nothing is deleted).
- **Checkout rows** (28px, indented 23px): a folder icon for the main checkout, a branch
  icon for worktrees, then the space's name if it was named (with the branch after it in
  11.5px `dim`), else the branch. Tags: "missing" in `blocked` when the folder is gone,
  "locked", and a count when more than one space works there. On the right, the space's
  agent status: a spinning ring (working), a `blocked` "!" chip (needs you), a `done` dot
  (finished while you weren't looking) or an idle ring. A checkout with no space is drawn
  in `muted`. The shown space's row has the `selected` background. Further spaces in the same
  checkout get rows of their own, indented 44px.
- **Not found**: tracked repos that can't be read any more, each with *Stop tracking*.
- **Other spaces** (always shown once repos are read): its header has a 20px + for a new
  space in no worktree. Below it, the spaces outside every tracked repo, each with an 18px
  coloured avatar (the same colours the shipped Spaces list gives, kept in shared
  `space.colors`).
- Narrower than 160px, the sidebar becomes a rail: a + button and every space as a number,
  with a dot for blocked or done.
- With nothing tracked: "Choose the repos to list here…" and a *Choose repos…* button.

## How it behaves

- **Clicking a checkout** shows its space (`space.select`), or opens a space in it
  (`space.new` with its folder). Right-click opens the shipped space menu.
- **New space** (Other spaces' +): `space.new` in the home folder on this computer. By
  default a new space starts where the focused terminal is, which is usually a worktree, and
  would be listed there. It's called `~` until it's named or its terminal moves elsewhere.
- **Order:** Herdr's own space order follows the list (`space.move`), so ⌃1–9 and the picker
  match what you see. New spaces wait up to 1.5s for their repo before showing under Other.
- **Freshness:** tracked repos are read again every 15s while the window is in front, right
  after a dialog changes one, and when a command or an agent turn ends in a space (its
  branch may have changed). Places outside tracked repos are asked about once a minute.
- **First start:** it tracks the repos under its roots (`props.roots`, default `~/Projects`)
  that already have worktrees or a space in them.
- **Choose repos** (dialog, 520×540): every repo under the roots plus any tracked elsewhere,
  grouped like the sidebar, each with a checkbox. Filter as you type; ↑↓ and Enter tick;
  *Add a folder…* picks any other repo. Changes apply at once.
- **New worktree** (dialog, 540×500): pick a repo if the sidebar didn't, then:
  - **Branch:** an existing local branch is checked out; one on the remote is fetched and
    tracked; any other name starts a new branch from the base (the remote's default branch,
    editable), with no upstream. The line under the field says which, and where the checkout
    goes: `<worktrees.directory>/<repo>/<branch>` (settings.json; default `~/.herdr/worktrees`).
  - **Pull request** (repos on GitHub, through `gh`): the repo's open PRs (number, title,
    draft/merged/closed and fork badges, a folder mark when already checked out, author).
    Typing filters by number, title, branch or author; `#123` or a PR link finds any PR.
    Clicking a PR, or Enter on the highlighted one, picks it and folds the list into it
    (*Change* reopens it). It's checked out as `gh pr checkout` does: a branch in this repo
    tracks the remote's; your local branch is fast-forwarded if it's only behind, kept (with a
    warning) if it diverged; a fork's PR or a merged PR whose branch is gone comes from
    `refs/pull/<n>/head`, with its pull (and, when maintainers can push, push) config set. A PR
    already checked out: Enter goes to its space. Typing `#123` or a link into Branch switches
    to Pull request.
  - **Open with:** Shell, each installed agent (`knownAgents`), and each workflow when the
    `workflows` mod is installed, with an optional first message (a workflow's task). The
    last choice is remembered. A workflow that makes stacked PRs also asks how many
    (*Stages*, 1–20, default 2, passed to its runner as `--stages`): the new worktree is
    stage 1, and the workflow makes a worktree for each later stage.
  - Enter creates; Tab moves between fields; Esc cancels.
- **Setup** (dialog, 640×540, from a repo row's terminal button or New worktree's *Setup*
  line): what every new worktree of the repo gets before its agent starts.
  - *Files to copy from the main checkout*: patterns, comma-separated, as in `.gitignore`. A
    name without `/` matches in any folder (`.env.development` finds
    `backend/.env.development`), one with `/` is from the top, and a trailing `/` means a
    folder's contents. Only files git doesn't track are copied (tracked ones come with the
    branch), each to the same place, and `node_modules` is skipped. A line under the field
    says what they match now ("Copies backend/.env.development").
  - *Script*: a shell script, with `$HERDR_REPO_ROOT` (the main checkout), `$HERDR_WORKTREE`,
    `$HERDR_BRANCH` and `$HERDR_REPO`.
  - ⌘S saves; *Remove* clears both. A new worktree gets its files copied first, before its
    space opens (if a copy fails, a warning toast says so and it goes on). With a script, the
    space opens on a *setup* tab that runs it, and the agent's tab opens only once it succeeds
    (or when you say to start anyway).
- **Remove worktree** (dialog, 480×330, from a worktree row's bin): says what's lost first
  (changed or untracked files; with *Also delete the local branch*, commits no remote has).
  Locked worktrees are refused. Remove takes about a second: the folder is renamed aside
  (`.<name>.removing-<time>` beside it), git forgets the worktree, its spaces close, the
  branch is deleted if asked, and the files are deleted in the background by herdr-core.
  If git won't let go, the folder is moved back. A worktree whose folder is already gone is
  forgotten alone (not `git worktree prune`).
- **Keys:** none bound. It answers `repo-worktrees.new` (pick a repo),
  `repo-worktrees.new-here` (the shown space's repo), `repo-worktrees.repos` and
  `repo-worktrees.new-space`, for keys.json.

## Built from

- **Layout:** one block, in place of the shipped `spaces` block in the sidebar column:
  `{ "id": "spaces", "type": "block", "content": { "mod": "repo-worktrees", "props": { "roots": ["~/Projects"] } } }`.
  Shipped layouts are read-only: clone one first (`herdr-app do layout.clone '{"name":"main","as":"worktrees"}'`).
- **Files:** `main.js` picks the view from `props().action`: the sidebar (`sidebar.js`), or a
  dialog: `new` (`create.js`, `pr.js`), `remove` (`remove.js`), `repos` (`track.js`),
  `setup` (`setup.js`). `git.js` reads repos (`git worktree list --porcelain`, remotes) and
  finds and copies the files to copy (`git ls-files --others` with `:(glob)` pathspecs);
  `common.js` holds shared bits; `workflows.js` finds workflows. Icons are
  one-colour SVGs (Lucide) in `icons/`.
- **Shared state:** `repo-worktrees.repos` (tracked main checkouts), `repo-worktrees.setup`
  (main checkout → script), `repo-worktrees.files` (main checkout → patterns to copy), `repo-worktrees.start` (last Open with), `repo-worktrees.bump`
  (a dialog changed a repo: read it again), and `space.colors`.
- **herdr:** `spaces`, `panes`, `layout`, `window`, `props`, `shared`/`setShared`, `run`,
  `openOverlay`/`closeOverlay`, `nextCommand`, `knownAgents`, `exec`, `hc`, `readTextFile`,
  `pickFolder`, `notify`, `theme`, `appHome`, `checking`. Commands: `space.select`,
  `space.new`, `space.close`, `space.move`, `mod.open`; the setup tab runs
  `herdr-app do tab.new` itself.
- **Programs:** `git`, `gh` (pull requests only), `sh`, `mv`, `rm`, `hc`, `herdr-app`.

## Watch out

- **Work started from `render` doesn't resume after an `exec`** in this runtime: the sidebar
  reads from a 1s timer tick and from tasks started in `init` or event handlers, never from
  `render`.
- **`fs` reads only under the home folder.** Repos are found with a shell (`sh -c` over the
  roots), so checkouts elsewhere work.
- **New agents:** `tab.new` with `argv` and `task` passes the task as the program's last
  argument, and herdr-core waits only about a minute for a new agent to be ready. That's why
  the agent starts after a setup script finishes, not alongside it.
- **Mod commands reach shown copies only:** with the sidebar hidden (`layout.toggle:sidebar`),
  `repo-worktrees.*` keys do nothing.
- **Removing** relies on renaming the folder within its parent, so it's instant on the same
  filesystem. A removal cut short leaves a hidden `.<name>.removing-*` folder; the next
  removal in that folder sweeps it.
- **Pull requests** need `gh` logged in; the list shows up to 200 open PRs, and others are
  found by number or link. Repos with no GitHub remote don't show the Pull request mode.
- Spaces on other machines aren't matched to repos: they're listed under Other spaces.
- A class with two methods of the same name keeps only the last: the dialogs' `choose`
  (Open with) and `pickPR` (a PR) are kept apart for that reason.

## Done when

- `herdr-app check mods/repo-worktrees` passes.
- With a repo tracked, its owner, name and every worktree are listed; clicking a worktree with
  no space opens a space in its folder, and the row then shows that space's agent status.
- New worktree with a new branch name creates `<worktrees.directory>/<repo>/<branch>` from the
  remote's default branch and opens a space there; a branch that exists on the remote is
  checked out tracking it.
- In Pull request mode, the repo's open PRs are listed; clicking one folds the list into it,
  and Enter creates a worktree on the PR's branch (`git rev-parse --abbrev-ref @{u}` is
  `origin/<branch>` for a PR from the same repo).
- With `.env.local` in *Files to copy* and that file in a subfolder of the main checkout (and
  ignored by git), a new worktree has it in the same subfolder; the Setup dialog's line names
  it beforehand.
- With a setup script, a new worktree opens a *setup* tab that runs it, and the chosen agent
  starts in the next tab after it succeeds.
- Remove closes the worktree's space and the dialog within about a second; the worktree is
  gone from `git worktree list` and its folder is deleted shortly after.
- Other spaces' + opens a space at home, listed under Other spaces and shown at once.
- Narrowing the sidebar below 160px shows the numbered rail.
