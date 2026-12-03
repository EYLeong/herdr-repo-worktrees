// New worktree dialog: pick a repo (unless the sidebar gave one), name a branch or
// pick a pull request, choose what starts there. Props: { action: "new", repos, repo?, current? }.
// An existing local branch is checked out, one on the remote is tracked, any
// other name is a new branch from the base (the remote's default branch).
// A pull request (GitHub repos, through gh) is checked out as gh pr checkout does.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, ScrollHandle } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, knownAgents, shared, setShared, checking, spaces, panes, notify } from "herdr";
import { git, branches, defaultBase, worktreeRoot, slug, tilde, writeFile, inside, copyFiles } from "./git.js";
import { ICON, BUMP, START, setupOf, filesOf, place } from "./common.js";
import { openPRs, findPR, prRef, localBranch, prCheckout } from "./pr.js";
import { workflowList, workflowArgv, chainOf, stacked } from "./workflows.js";
import { windows, psq } from "./win.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
// Typed into Branch, these mean a pull request.
const PR_TYPED = /^#\d+$|github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/i;

// The setup tab's program. It runs the repo's setup script in the new worktree and,
// when an agent was chosen, then opens the agent's tab in this space: started only
// now, so its first message isn't lost to a long install. herdr-core gives an
// agent about a minute to become ready for it.
function runner({ repo, path, branch, script, agent, name }) {
  return [
    "#!/bin/sh",
    `# Herdr's worktree setup for ${repo.slug}, written when this worktree was made.`,
    '# Run it again: sh "$0"',
    `export HERDR_REPO=${q(repo.slug)}`,
    `export HERDR_REPO_ROOT=${q(repo.main)}`,
    `export HERDR_WORKTREE=${q(path)}`,
    `export HERDR_BRANCH=${q(branch)}`,
    `script=${q(script)}`,
    `agent=${q(agent ? JSON.stringify(agent) : "")}`,
    `name=${q(name ?? "")}`,
    "",
    'cd "$HERDR_WORKTREE" || exit 1',
    "printf '\\033[2m── setting up %s · %s ──\\033[0m\\n\\n' \"$HERDR_REPO\" \"$HERDR_BRANCH\"",
    'if head -c 2 "$script" | grep -q \'^#!\'; then chmod +x "$script" && "$script"; else "${SHELL:-/bin/sh}" "$script"; fi',
    "status=$?",
    'if [ "$status" -eq 0 ]; then',
    "  printf '\\n\\033[32m✓ Setup finished.\\033[0m\\n'",
    "else",
    "  printf '\\n\\033[31m✗ Setup failed (exit %s).\\033[0m Run it again: sh %s\\n' \"$status\" \"$0\"",
    "fi",
    '[ -n "$agent" ] || exit "$status"',
    'if [ "$status" -ne 0 ]; then',
    "  printf 'Start %s anyway? [y/N] ' \"$name\"",
    "  read answer",
    '  case "$answer" in y|Y|yes) ;; *) exit "$status" ;; esac',
    "fi",
    "app=$(command -v herdr-app || echo \"$HOME/.local/bin/herdr-app\")",
    "# This terminal's space; the agent's tab takes the view only if that space is still the one shown.",
    "space=$(hc get \"$HC_TERMINAL_ID\" --json 2>/dev/null | sed -n 's/.*\"herdr\\.space\":\"\\([^\"]*\\)\".*/\\1/p')",
    "shown=$(\"$app\" status 2>/dev/null | sed -n 's/^ *\"space\": *\"\\([^\"]*\\)\".*/\\1/p' | head -n 1)",
    'focus=true; [ -n "$space" ] && [ "$space" != "$shown" ] && focus=false',
    '[ -n "$space" ] && agent=$(printf \'%s\' "$agent" | sed "s/^{/{\\"space\\":\\"$space\\",\\"focus\\":$focus,/")',
    'if "$app" do tab.new "$agent" >/dev/null; then printf \'%s started in the next tab.\\n\' "$name"; else printf \'Could not start %s.\\n\' "$name"; fi',
    "",
  ].join("\n");
}

// The setup tab's program on Windows: runner() in PowerShell. The setup script is a .ps1 too.
// Windows PowerShell splits a native program's argument that holds both quotes and spaces (the
// agent's JSON, with its task), so herdr-app starts through .NET with its command line quoted as
// Windows programs parse it: backslashes before a quote doubled and the quote escaped.
function runnerPs({ repo, path, branch, script, agent, name }) {
  return String.raw`# Herdr's worktree setup for ${repo.slug}, written when this worktree was made.
# Run it again: powershell -ExecutionPolicy Bypass -File <this file>
$env:HERDR_REPO = ${psq(repo.slug)}
$env:HERDR_REPO_ROOT = ${psq(repo.main)}
$env:HERDR_WORKTREE = ${psq(path)}
$env:HERDR_BRANCH = ${psq(branch)}
$script = ${psq(script)}
$agent = ${psq(agent ? JSON.stringify(agent) : "")}
$name = ${psq(name ?? "")}

Set-Location -LiteralPath $env:HERDR_WORKTREE
Write-Host ("-- setting up {0} · {1} --" -f $env:HERDR_REPO, $env:HERDR_BRANCH) -ForegroundColor DarkGray
Write-Host ""
$global:LASTEXITCODE = 0
try { & $script; $status = $LASTEXITCODE } catch { Write-Host $_ -ForegroundColor Red; $status = 1 }
if ($null -eq $status) { $status = 0 }
Write-Host ""
if ($status -eq 0) { Write-Host "✓ Setup finished." -ForegroundColor Green } else { Write-Host ("✗ Setup failed (exit {0}). Run it again: powershell -ExecutionPolicy Bypass -File '{1}'" -f $status, $PSCommandPath) -ForegroundColor Red }
if (-not $agent) { exit $status }
if ($status -ne 0) {
  $answer = Read-Host "Start $name anyway? [y/N]"
  if ($answer -notmatch '^(y|yes)$') { exit $status }
}
# This terminal's space; the agent's tab takes the view only if that space is still the one shown.
$space = $null; $shown = $null
try { $space = (hc get $env:HC_TERMINAL_ID --json 2>$null | Out-String | ConvertFrom-Json).labels.'herdr.space' } catch {}
try { $shown = (herdr-app status 2>$null | Out-String | ConvertFrom-Json).space } catch {}
$json = $agent
if ($space) {
  $focus = if ($space -eq $shown) { 'true' } else { 'false' }
  $json = '{"space":' + (ConvertTo-Json ([string]$space)) + ',"focus":' + $focus + ',' + $agent.Substring(1)
}
$started = $false
try {
  $psi = New-Object Diagnostics.ProcessStartInfo (Get-Command herdr-app -ErrorAction Stop).Source
  $psi.Arguments = 'do tab.new "' + (($json -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $p = [Diagnostics.Process]::Start($psi)
  $null = $p.StandardOutput.ReadToEnd()
  $p.WaitForExit()
  $started = $p.ExitCode -eq 0
} catch {}
if ($started) { Write-Host "$name started in the next tab." } else { Write-Host "Could not start $name." }
`.replace(/\n/g, "\r\n");
}

export class Create {
  init(cx) {
    const p = props() ?? {};
    this.repos = p.repos ?? [];
    // The current space's repo first, then those with work going on, then the rest.
    const rank = (r) => (r.main === p.current ? 0 : r.live ? 1 : 2);
    this.ordered = [...this.repos].sort((a, b) => rank(a) - rank(b) || a.slug.localeCompare(b.slug));
    this.repo = this.repos.find((r) => r.main === p.repo) ?? null;
    this.at = 0;
    this.focusedOn = null;
    this.busy = false;
    this.step = "";
    this.error = "";
    this.agents = [];
    this.start = shared(START) ?? "shell";
    // "branch", or "pr": check out a pull request.
    this.mode = "branch";
    this.prs = null; // the repo's open PRs, once read
    this.prsFor = null; // the repo they're for
    this.prsError = "";
    this.found = null; // a PR typed by number or link that isn't in the list: { number, pr?, error? }
    this.prAt = 0;
    this.chosen = null; // the PR picked from the list, which then folds away
    this.prScroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();

    const input = (name, placeholder) => {
      const state = InputState.new({ placeholder });
      state.field = name;
      state.on("focus", (_e, cx) => { this.focusedOn = name; cx.notify(); });
      state.on("blur", (_e, cx) => { if (this.focusedOn === name) this.focusedOn = null; cx.notify(); });
      return state;
    };
    this.filter = input("filter", "filter repos");
    this.filter.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.filter.on("submit", (_e, cx) => this.pick(this.shown()[this.at], cx));
    this.branch = input("branch", "branch name, or #PR / PR link");
    this.branch.on("change", (_e, cx) => {
      this.error = "";
      const typed = this.branch.value().trim();
      if (this.github() && PR_TYPED.test(typed)) {
        this.branch.set_value("");
        this.setMode("pr", cx, typed);
      }
      cx.notify();
    });
    this.branch.on("submit", (_e, cx) => this.go(cx));
    this.base = input("base", "base branch");
    this.base.on("change", (_e, cx) => cx.notify());
    this.base.on("submit", (_e, cx) => this.go(cx));
    this.prFilter = input("pr", "filter open PRs, or #number / link");
    this.prFilter.on("change", (_e, cx) => {
      this.prAt = 0;
      this.prScroll.scroll_to_item(0);
      this.error = "";
      this.lookup(cx);
      cx.notify();
    });
    // Enter picks the highlighted PR, as a click does; Enter again creates.
    this.prFilter.on("submit", (_e, cx) => this.pickPR(this.shownPRs()[this.prAt], cx));
    this.task = input("task", "first message (optional)");
    this.task.on("submit", (_e, cx) => this.go(cx));
    this.wfTask = input("wftask", "what should the workflow do?");
    this.wfTask.on("submit", (_e, cx) => this.go(cx));
    // How many stacked PRs, for a workflow that makes them.
    this.stageCount = input("stages", "2");
    this.stageCount.set_value("2");
    this.stageCount.on("submit", (_e, cx) => this.go(cx));
    this.workflows = [];

    if (this.repo) this.load(cx);
    else this.focus(this.filter, cx);
    if (checking()) return;
    cx.spawn(async (cx) => {
      try { this.agents = (await knownAgents()).filter((a) => a.installed); } catch {}
      try { this.workflows = await workflowList(); } catch {}
      cx.notify();
    });
  }

  // The keyboard goes to an input once it's drawn: now, and again after the next frame mounts it.
  // Focusing from code may not report a focus event, so the ring follows this too.
  focus(state, cx) {
    this.focusedOn = state.field;
    state.focus();
    cx.timer.after(120, () => state.focus());
  }

  close() {
    closeOverlay(props().overlay);
  }

  shown() {
    const f = this.filter.value().trim().toLowerCase();
    return this.ordered.filter((r) => !f || `${r.slug} ${r.name}`.toLowerCase().includes(f));
  }

  pick(r, cx) {
    if (!r) return;
    this.repo = r;
    this.error = "";
    this.load(cx);
    cx.notify();
  }

  // Pull requests come from GitHub: a repo whose remote is there (its slug is owner/repo).
  github() {
    return Boolean(this.repo?.remote && this.repo.slug.includes("/"));
  }

  // The chosen repo's branches, default base and where its checkouts go.
  load(cx) {
    const repo = this.repo;
    this.refs = null;
    this.prsFor = null;
    this.found = null;
    this.chosen = null;
    if (this.mode === "pr" && !this.github()) this.mode = "branch";
    if (this.mode === "pr") this.loadPRs(cx);
    this.focus(this.mode === "pr" ? this.prFilter : this.branch, cx);
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const [from, refs, root] = await Promise.all([defaultBase(repo.main, repo.remote), branches(repo.main, repo.remote), worktreeRoot()]);
        if (this.repo !== repo) return;
        this.defaultBase = from;
        this.base.set_value(from);
        this.refs = refs;
        this.root = root;
      } catch (error) { this.error = String(error?.message ?? error); }
      cx.notify();
      // A focus asked for while the dialog was still mounting can land on nothing.
      const field = { branch: this.branch, pr: this.prFilter }[this.focusedOn];
      if (this.repo === repo && field) this.focus(field, cx);
    });
  }

  setMode(mode, cx, query) {
    if (this.busy || (mode === "pr" && !this.github())) return;
    this.mode = mode;
    this.error = "";
    if (mode === "pr") {
      if (query !== undefined) { this.prFilter.set_value(query); this.chosen = null; }
      this.loadPRs(cx);
      this.lookup(cx);
      if (this.chosen) { this.focusedOn = null; this.handle.focus(); }
      else this.focus(this.prFilter, cx);
    } else this.focus(this.branch, cx);
    cx.notify();
  }

  // The repo's open PRs, read once per repo the dialog shows.
  loadPRs(cx) {
    const repo = this.repo;
    if (this.prsFor === repo.main) return;
    this.prsFor = repo.main;
    this.prs = null;
    this.prsError = "";
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const prs = await openPRs(repo.slug);
        if (this.prsFor === repo.main) this.prs = prs;
      } catch (error) { if (this.prsFor === repo.main) this.prsError = String(error?.message ?? error); }
      cx.notify();
    });
  }

  // A PR typed by number or link that isn't open: ask GitHub for it (merged and closed ones too).
  lookup(cx) {
    const repo = this.repo;
    const ref = prRef(this.prFilter.value());
    if (!ref || !this.github()) { this.found = null; return; }
    if (ref.slug && ref.slug.toLowerCase() !== repo.slug.toLowerCase()) {
      this.found = { number: ref.number, error: `That PR is in ${ref.slug}, not ${repo.slug}.` };
      return;
    }
    if (this.prs?.some((p) => p.number === ref.number) || this.found?.number === ref.number) return;
    const found = (this.found = { number: ref.number });
    if (checking()) return;
    // Wait for the typing to stop.
    cx.timer.after(300, (cx) => {
      if (this.found !== found) return;
      cx.spawn(async (cx) => {
        try { found.pr = await findPR(repo.slug, ref.number); }
        catch (error) { found.error = String(error?.message ?? error); }
        cx.notify();
      });
    });
  }

  // The PRs listed for what's typed: a number or link is that PR (bare digits also
  // match titles), anything else filters by number, title, branch and author.
  shownPRs() {
    const text = this.prFilter.value().trim();
    const list = this.prs ?? [];
    const ref = prRef(text);
    const hit = ref && (list.find((p) => p.number === ref.number) ?? (this.found?.number === ref.number ? this.found.pr : null));
    if (ref?.exact) return hit ? [hit] : [];
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = list.filter((p) => p !== hit && words.every((w) =>
      `#${p.number} ${p.title} ${p.headRefName} ${p.author?.login ?? ""} ${p.author?.name ?? ""}`.toLowerCase().includes(w)));
    return hit ? [hit, ...matches] : matches;
  }

  defaultBranch() {
    const d = this.defaultBase ?? "";
    const remote = this.repo?.remote;
    return remote && d.startsWith(`${remote}/`) ? d.slice(remote.length + 1) : d;
  }

  // What Enter would do with the PR picked: { kind: "pr" | "taken", pr, branch, path?, text }.
  prPlan() {
    const pr = this.chosen ?? this.shownPRs()[this.prAt];
    if (!pr || !this.refs) return null;
    const branch = localBranch(pr, this.defaultBranch());
    const taken = (this.repo.checkouts ?? []).find((c) => c.branch === branch);
    if (taken) return { kind: "taken", pr, branch, path: taken.path, text: `Already checked out in ${tilde(taken.path)}: ↵ goes there.` };
    const text = pr.isCrossRepository
      ? `Checks out ${pr.headRepositoryOwner?.login}:${pr.headRefName} as ${branch}.`
      : this.refs.local.has(branch) ? `Checks out your ${branch}, updated if behind.` : `Checks out ${branch} from ${this.repo.remote}.`;
    return { kind: "pr", pr, branch, text };
  }

  // Picks a PR: the list folds into it, and the keyboard goes on to the first message (if
  // there is one to give) or the dialog, where Enter creates.
  pickPR(pr, cx) {
    if (!pr) return;
    this.chosen = pr;
    this.error = "";
    if (this.start !== "shell") this.focus(this.workflow() ? this.wfTask : this.task, cx);
    else { this.focusedOn = null; this.handle.focus(); }
    cx.notify();
  }

  unpickPR(cx) {
    this.chosen = null;
    this.focus(this.prFilter, cx);
    cx.notify();
  }

  // What Enter would do with the branch typed: { kind, text }.
  plan() {
    const b = this.branch.value().trim();
    if (!b || !this.refs) return null;
    const taken = (this.repo.checkouts ?? []).find((c) => c.branch === b);
    if (taken) return { kind: "taken", text: `Already checked out in ${tilde(taken.path)}.` };
    if (this.refs.local.has(b)) return { kind: "local", text: `Checks out your branch ${b}.` };
    if (this.refs.remote.has(b)) return { kind: "remote", text: `Checks out ${this.repo.remote}/${b}, tracking it.` };
    return { kind: "new", text: `New branch from ${this.base.value().trim() || this.defaultBase || "HEAD"}.` };
  }

  go(cx) {
    // Until the branches are read there's no base yet: HEAD would be the main checkout's branch.
    if (this.busy || !this.repo || !this.refs) return;
    if (this.workflow() && !this.workTask()) { this.error = "Say what the workflow should do."; cx.notify(); return; }
    if (stacked(this.workflow()?.wf) && !this.stages()) { this.error = "Stages: a whole number from 1 to 20."; cx.notify(); return; }
    cx.spawn(async (cx) => {
      this.busy = true;
      this.error = "";
      cx.notify();
      try { this.error = await (this.mode === "pr" ? this.createPR(cx) : this.create(cx)); }
      catch (error) { this.error = String(error?.message ?? error); }
      this.busy = false;
      this.step = "";
      if (!this.error) this.close();
      cx.notify();
    });
  }

  say(step, cx) {
    this.step = step;
    cx.notify();
  }

  // The workflow chosen to open with, if any.
  workflow() {
    return this.start.startsWith("wf:") ? this.workflows.find((w) => `wf:${w.id}` === this.start) ?? null : null;
  }

  // A workflow's task: what was typed, else the PR picked.
  // The stages asked for (stacked PRs), or null if that isn't a number from 1 to 20.
  stages() {
    const n = Number(this.stageCount.value().trim() || "2");
    return Number.isInteger(n) && n >= 1 && n <= 20 ? n : null;
  }

  workTask() {
    const typed = this.wfTask.value().trim();
    if (typed || this.mode !== "pr") return typed;
    const pr = this.prPlan()?.pr;
    return pr ? `PR #${pr.number}: ${pr.title}` : "";
  }

  async create(cx) {
    const repo = this.repo;
    const branch = this.branch.value().trim();
    if (!branch) return "Type a branch name.";
    if (!(await git(repo.main, ["check-ref-format", "--branch", branch])).ok) return `"${branch}" isn't a valid branch name.`;
    const taken = (repo.checkouts ?? []).find((c) => c.branch === branch);
    if (taken) return `${branch} is already checked out in ${tilde(taken.path)}.`;
    const path = `${this.root ?? (await worktreeRoot())}/${repo.name}/${slug(branch)}`;
    const refs = await branches(repo.main, repo.remote);
    let add, base = this.defaultBase;
    if (refs.local.has(branch)) add = ["worktree", "add", path, branch];
    else {
      // Someone may have pushed it since the last fetch: ask the remote, then fetch only that branch.
      let pushed = refs.remote.has(branch);
      if (repo.remote) {
        this.say(`Looking for ${branch} on ${repo.remote}…`, cx);
        const ls = await git(repo.main, ["ls-remote", "--heads", repo.remote, `refs/heads/${branch}`], 30000).catch(() => null);
        if (ls?.ok) pushed = ls.out !== "";
        if (pushed) {
          this.say(`Fetching ${repo.remote}/${branch}…`, cx);
          await git(repo.main, ["fetch", repo.remote, `+refs/heads/${branch}:refs/remotes/${repo.remote}/${branch}`], 300000).catch(() => null);
        }
      }
      const tracked = pushed && (await git(repo.main, ["show-ref", "--verify", "--quiet", `refs/remotes/${repo.remote}/${branch}`])).ok;
      if (tracked) add = ["worktree", "add", "--track", "-b", branch, path, `${repo.remote}/${branch}`];
      else {
        const from = this.base.value().trim() || this.defaultBase || "HEAD";
        if (repo.remote && from.startsWith(`${repo.remote}/`)) {
          this.say(`Fetching ${from}…`, cx);
          // Offline: start from what's here.
          await git(repo.main, ["fetch", repo.remote, from.slice(repo.remote.length + 1)], 300000).catch(() => null);
        }
        if (!(await git(repo.main, ["rev-parse", "--verify", "--quiet", `${from}^{commit}`])).ok) return `There's no ${from} to start from.`;
        base = from;
        // --no-track: the new branch shouldn't push to, or count itself against, its base.
        add = ["worktree", "add", "--no-track", "-b", branch, path, from];
      }
    }
    return this.finish(repo, add, path, branch, cx, base);
  }

  async createPR(cx) {
    const repo = this.repo;
    const plan = this.prPlan();
    if (!plan) return this.prs === null && !this.prsError ? "Still reading pull requests…" : "Pick a pull request.";
    if (plan.kind === "taken") { this.open(plan.path); return ""; }
    const { pr, branch } = plan;
    if (!(await git(repo.main, ["check-ref-format", "--branch", branch])).ok) return `"${branch}" isn't a valid branch name.`;
    const path = `${this.root ?? (await worktreeRoot())}/${repo.name}/${slug(branch)}`;
    const out = await prCheckout(repo, pr, branch, path, (step) => this.say(step, cx));
    if (out.error) return out.error;
    // A workflow on a PR compares against the branch the PR goes into.
    const base = pr.baseRefName ? `${repo.remote}/${pr.baseRefName}` : this.defaultBase;
    const error = await this.finish(repo, out.add, path, branch, cx, base);
    if (!error && out.note) notify({ title: `PR #${pr.number}`, body: out.note, level: "warning" });
    return error;
  }

  // Makes the checkout and opens its space, with its agent or workflow: after a setup tab when the repo has a setup script.
  async finish(repo, add, path, branch, cx, base) {
    this.say("Creating the checkout…", cx);
    const r = await git(repo.main, add, 600000);
    if (!r.ok) return r.err || "git worktree add failed.";
    setShared(BUMP, { at: Date.now(), main: repo.main });
    // The repo's files to copy (an .env, say), before anything starts in the worktree.
    const files = filesOf(shared, repo.main);
    if (files.length) {
      this.say("Copying files from the main checkout…", cx);
      try { await copyFiles(repo.main, path, files); }
      catch (error) { notify({ title: "Some files weren't copied", body: String(error?.message ?? error), level: "warning" }); }
    }
    const flow = this.workflow();
    const agent = flow ? null : this.agents.find((a) => a.key === this.start);
    const task = flow ? this.workTask() : this.task.value().trim();
    // A workflow runs in a tab named after it, which opens each step's agent in a tab of its own.
    const launch = flow ? { folder: path, name: flow.wf.name, argv: workflowArgv(flow, task, { base, agents: this.agents, stages: this.stages() }) }
      : agent ? { folder: path, argv: agent.run, ...(task ? { task } : {}) } : null;
    const script = setupOf(shared, repo.main);
    // Unnamed, so the space follows its checkout's folder.
    if (!script) {
      run("space.new", { folder: path, ...(flow ? { tab: flow.wf.name, argv: launch.argv } : launch ? { argv: launch.argv, ...(task ? { task } : {}) } : {}) });
      return "";
    }
    // The setup files go in the worktree's own git folder: never in git status, gone with the worktree.
    this.say("Preparing setup…", cx);
    const gitDir = await git(path, ["rev-parse", "--absolute-git-dir"]);
    if (!gitDir.ok) return gitDir.err || "Couldn't find the worktree's git folder.";
    const win = windows();
    const file = `${gitDir.out}/herdr-setup-script${win ? ".ps1" : ""}`, program = `${gitDir.out}/herdr-setup.${win ? "ps1" : "sh"}`;
    const setup = { repo, path, branch, script: file, agent: launch, name: flow ? `${flow.wf.name} (workflow)` : agent?.name };
    await writeFile(file, script, { bom: win });
    await writeFile(program, win ? runnerPs(setup) : runner(setup), { bom: win });
    // Windows: PowerShell runs it, inside the tab's shell, which has already set up PATH (fnm's node too).
    const argv = win ? ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", program] : ["sh", program];
    run("space.new", { folder: path, ...(launch ? { tab: "setup" } : {}), argv });
    return "";
  }

  // A checkout already made: the space working in it, else a new one there.
  open(path) {
    const ps = panes();
    const deepest = (p) => (this.repo.checkouts ?? []).filter((c) => inside(p, c.path)).sort((a, b) => b.path.length - a.path.length)[0];
    const s = spaces().find((s) => { const p = !s.machine && place(s, ps); return p && deepest(p)?.path === path; });
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder: path });
  }

  // The repo's setup, in a line: the files it copies, its script's first command, and a way to edit it.
  setupLine(r, t) {
    const script = setupOf(shared, r.main);
    const files = filesOf(shared, r.main);
    const first = script.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";
    const parts = [files.length ? `copies ${files.join(", ")}` : "", script ? `${first} (in a setup tab)` : ""].filter(Boolean);
    return h_flex().gap(8).items_center().text_size(11.5)
      .child(div().flex_none().text_color(t.dim).child("Setup"))
      .child(div().flex_1().min_w(0).truncate().text_color(parts.length ? t.muted : t.dim)
        .child(parts.length ? parts.join("  ·  ") : "None for this repo"))
      .child(div().id("edit-setup").flex_none().text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click(() => openOverlay({ mod: "repo-worktrees", kind: "dialog", width: 640, height: 540, props: { action: "setup", main: r.main, slug: r.slug } }))
        .child(parts.length ? "Edit" : "Add"));
  }

  choose(key, cx) {
    this.start = key;
    setShared(START, key);
    if (key !== "shell") this.focus(key.startsWith("wf:") ? this.wfTask : this.task, cx);
    cx.notify();
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (!this.repo) {
      const n = this.shown().length;
      if ((e.key === "down" || e.key === "up") && n) {
        this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
        cx.stop_propagation();
        cx.notify();
      }
      return;
    }
    if (e.key === "enter" && this.mode === "pr" && this.chosen && !this.focusedOn) {
      cx.stop_propagation();
      return this.go(cx);
    }
    if (this.mode === "pr" && !this.chosen && (e.key === "down" || e.key === "up")) {
      const n = this.shownPRs().length;
      if (n) {
        this.prAt = (this.prAt + (e.key === "down" ? 1 : n - 1)) % n;
        this.prScroll.scroll_to_item(this.prAt);
        this.error = "";
      }
      cx.stop_propagation();
      cx.notify();
      return;
    }
    // Tab walks the fields shown.
    if (e.key === "tab") {
      const first = this.mode === "pr" ? (this.chosen ? [] : [["pr", this.prFilter]]) : [["branch", this.branch], ...(this.plan()?.kind === "new" || !this.plan() ? [["base", this.base]] : [])];
      const fields = [...first, ...(this.start !== "shell" ? [this.workflow() ? ["wftask", this.wfTask] : ["task", this.task]] : []), ...(stacked(this.workflow()?.wf) ? [["stages", this.stageCount]] : [])];
      cx.stop_propagation();
      if (!fields.length) return;
      const i = fields.findIndex(([name]) => name === this.focusedOn);
      const next = fields[(i + (e.modifiers?.shift ? fields.length - 1 : 1)) % fields.length] ?? fields[0];
      this.focus(next[1], cx);
      cx.notify();
      cx.stop_propagation();
    }
  }

  field(state, name, t) {
    return Input.new(state).h(32).px(10).items_center().rounded(6).border(1)
      .border_color(this.focusedOn === name ? t.accent : t.input).bg(t.background).text_color(t.foreground);
  }

  label(text, t) {
    return div().text_size(11.5).text_color(t.dim).child(text);
  }

  renderPick(t) {
    const rows = this.shown();
    if (this.at >= rows.length) this.at = Math.max(0, rows.length - 1);
    const row = (r, i) => {
      const on = i === this.at;
      const [owner, name] = r.slug.includes("/") ? r.slug.split("/") : ["", r.slug];
      return h_flex()
        .id(`pick-${i}`)
        .flex_none()
        .h(34)
        .px(10)
        .gap(8)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.pick(r, cx))
        .child(div().flex_none().text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(owner))
        .when(r.main === props()?.current, (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("current space")));
    };
    return v_flex()
      .id("create")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().child(div().flex_1().font_semibold().text_color(t.foreground).child("New worktree in…")).child(div().text_size(11).text_color(t.dim).child(`${rows.length} repos`)))
      .child(this.field(this.filter, "filter", t))
      .child(
        div().relative().flex_1().min_h(0)
          .child(v_flex().id("pick-list").size_full().overflow_y_scroll().children(rows.map(row))
            .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child(this.repos.length ? "No matching repos." : "No repos found yet."))))
          .child(Scrollbar.vertical("pick-list").absolute().inset_0()),
      )
      .child(h_flex().justify_end().text_size(11).text_color(t.dim).child("↑↓ choose · ↵ pick · esc close"));
  }

  chip(key, label, icon, t) {
    const on = this.start === key;
    return h_flex()
      .id(`start-${key}`)
      .flex_none()
      .h(28)
      .px(9)
      .gap(6)
      .items_center()
      .rounded(6)
      .border(1)
      .border_color(on ? t.accent : t.border)
      .bg(on ? t.selected : t.background)
      .text_size(12)
      .text_color(on ? t.foreground : t.muted)
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => this.choose(key, cx))
      .when(Boolean(icon), (el) => el.child(icon))
      .child(label);
  }

  // Branch or Pull request.
  modes(t) {
    const seg = (key, label, icon) => {
      const on = this.mode === key;
      return h_flex()
        .id(`mode-${key}`)
        .flex_1()
        .h(26)
        .gap(6)
        .items_center()
        .justify_center()
        .rounded(5)
        .text_size(12)
        .text_color(on ? t.foreground : t.muted)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => this.setMode(key, cx))
        .child(svg(ICON(icon)).size(13).flex_none())
        .child(label);
    };
    return h_flex().flex_none().p(2).gap(2).rounded(7).border(1).border_color(t.border).bg(t.background)
      .child(seg("branch", "Branch", "git-branch"))
      .child(seg("pr", "Pull request", "git-pull-request"));
  }

  renderBranch(r, t) {
    const plan = this.plan();
    const b = this.branch.value().trim();
    const where = this.root && b ? `${tilde(this.root)}/${r.name}/${slug(b)}` : "";
    return [
      v_flex().gap(5)
        .child(this.label("Branch", t))
        .child(this.field(this.branch, "branch", t))
        .child(div().text_size(11.5).text_color(plan?.kind === "taken" ? t.blocked : t.muted).truncate()
          .child(!this.refs ? "Reading branches…" : plan ? `${plan.text}${where && plan.kind !== "taken" ? `  →  ${where}` : ""}` : "A branch that exists is checked out; a new name starts a branch.")),
      ...(!plan || plan.kind === "new" ? [v_flex().gap(5).child(this.label("Start from", t)).child(this.field(this.base, "base", t))] : []),
    ];
  }

  renderPRs(r, t) {
    const rows = this.shownPRs();
    if (this.prAt >= rows.length) this.prAt = Math.max(0, rows.length - 1);
    const plan = this.prPlan();
    const typed = this.prFilter.value().trim();
    const failed = Boolean(this.prsError || (this.found?.error && !rows.length));
    const empty = this.prsError || (this.prs === null ? "Reading pull requests…"
      : this.found && !this.found.pr && !this.found.error ? `Looking for #${this.found.number}…`
      : this.found?.error ?? (typed ? "No open PRs match. Type #number or paste a link for any PR." : "No open pull requests."));
    const checkedOut = new Set((r.checkouts ?? []).map((c) => c.branch));
    const badge = (text, color) => div().flex_none().px(5).rounded(4).border(1).border_color(t.border).text_size(10.5).text_color(color).child(text);
    // Its number and title, then its state, whether it's a fork's, whether it's checked out here, its author.
    const bits = (el, pr) => {
      const state = pr.state && pr.state !== "OPEN" ? pr.state.toLowerCase() : pr.isDraft ? "draft" : null;
      return el
        .child(div().flex_none().w(46).text_size(11.5).text_color(t.dim).child(`#${pr.number}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(pr.title))
        .when(Boolean(state), (el) => el.child(badge(state, state === "merged" ? t.accent : t.dim)))
        .when(pr.isCrossRepository, (el) => el.child(badge("fork", t.dim)))
        .when(checkedOut.has(localBranch(pr, this.defaultBranch())), (el) => el.child(div().id(`pr-here-${pr.number}`).flex_none().tooltip("Already checked out")
          .child(svg(ICON("folder")).size(12).text_color(t.accent))))
        .child(div().flex_none().max_w(110).truncate().text_size(11.5).text_color(t.dim).child((pr.author?.login ?? "").replace(/^app\//, "")));
    };
    const row = (pr, i) => {
      const on = i === this.prAt;
      return bits(h_flex()
        .id(`pr-${pr.number}`)
        .flex_none()
        .h(32)
        .px(8)
        .gap(8)
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { this.prAt = i; this.pickPR(pr, cx); }), pr);
    };
    const where = plan?.kind === "pr" && this.root ? `  →  ${tilde(this.root)}/${r.name}/${slug(plan.branch)}` : "";
    const line = div().text_size(11.5).text_color(t.muted).truncate()
      .child(!this.refs ? "Reading branches…" : plan ? `${plan.text}${where}` : "Pick the PR to check out.");
    if (this.chosen) {
      return [v_flex().gap(5)
        .child(this.label("Pull request", t))
        .child(bits(h_flex().id("pr-chosen").flex_none().h(36).px(8).gap(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background), this.chosen)
          .child(div().id("pr-change").flex_none().pl(4).text_size(11.5).text_color(t.dim).cursor_pointer()
            .hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => this.unpickPR(cx))
            .child("Change")))
        .child(line)];
    }
    return [
      v_flex().flex_1().min_h(0).gap(5)
        .child(h_flex().child(this.label("Pull request", t)).child(div().flex_1())
          .when(this.prs !== null, (el) => el.child(div().text_size(11).text_color(t.dim).child(`${this.prs.length} open`))))
        .child(this.field(this.prFilter, "pr", t))
        .child(
          div().relative().flex_1().min_h(0)
            .child(v_flex().id("pr-list").size_full().overflow_y_scroll().track_scroll(this.prScroll).children(rows.map(row))
              .when(rows.length === 0, (el) => el.child(div().p(8).text_size(12).text_color(failed ? t.blocked : t.dim).child(empty))))
            .child(Scrollbar.vertical("pr-list").absolute().inset_0()),
        )
        .child(line),
    ];
  }

  render() {
    const t = theme();
    if (!this.repo) return this.renderPick(t);
    const r = this.repo;
    const pr = this.mode === "pr";
    const agent = this.agents.find((a) => a.key === this.start);
    const flow = this.workflow();
    const start = agent || flow ? this.start : "shell";
    // A one-color glyph takes the chip's text color; a picture is drawn as it is.
    const icon = (a) => (!a.icon ? null : a.tint ? svg(a.icon).size(14).flex_none() : image(a.icon).size(14).flex_none().rounded(3));
    const hint = pr && !this.chosen ? "↑↓ choose · ↵ pick · esc cancel"
      : pr ? `↵ ${this.prPlan()?.kind === "taken" ? "go there" : "create"}${start !== "shell" ? " · tab next field" : ""} · esc cancel`
      : "↵ create · tab next field · esc cancel";
    return v_flex()
      .id("create")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(`New worktree in ${r.slug}`))
        .when(this.repos.length > 1 && !this.busy, (el) => el.child(div().id("change-repo").flex_none().text_size(11.5).text_color(t.dim).cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.repo = null; this.focus(this.filter, cx); cx.notify(); })
          .child("Change repo"))))
      .when(this.github(), (el) => el.child(this.modes(t)))
      .children(pr ? this.renderPRs(r, t) : this.renderBranch(r, t))
      .child(v_flex().gap(6)
        .child(this.label("Open with", t))
        .child(h_flex().gap(6).flex_wrap()
          .child(this.chip("shell", "Shell", svg(ICON("folder")).size(13).flex_none(), t))
          .children(this.agents.map((a) => this.chip(a.key, a.name, icon(a), t)))
          .children(this.workflows.map((w) => this.chip(`wf:${w.id}`, w.wf.name, svg(ICON("workflow")).size(13).flex_none(), t)))))
      .when(Boolean(flow), (el) => el.child(div().text_size(11.5).text_color(t.muted).truncate()
        .child(`Workflow: ${chainOf(flow.wf)}${pr && !this.wfTask.value().trim() ? "  ·  task: the PR" : ""}`)))
      .when(start !== "shell", (el) => el.child(flow ? this.field(this.wfTask, "wftask", t) : this.field(this.task, "task", t)))
      .when(stacked(flow?.wf), (el) => el.child(h_flex().gap(10).items_center()
        .child(this.label("Stages", t))
        .child(div().w(64).flex_none().child(this.field(this.stageCount, "stages", t)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child("stacked PRs: stage 1 is this worktree, each later one a worktree of its own"))))
      .child(this.setupLine(r, t))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .when(!pr || Boolean(this.chosen), (el) => el.child(div().flex_1()))
      .child(h_flex().justify_end().gap(6).text_size(11).text_color(t.dim)
        .when(this.busy, (el) => el.child(div().frames(SPINNER, 90)))
        .child(this.busy ? this.step || "Working…" : hint));
  }
}
