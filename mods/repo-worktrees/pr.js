// Pull requests for the New worktree dialog: a repo's open ones, any one by number
// or link, and how to check one out as `gh pr checkout` does. Asks GitHub through gh.

import { exec } from "herdr";
import { git } from "./git.js";

const FIELDS = "number,title,state,isDraft,author,headRefName,headRepository,headRepositoryOwner,isCrossRepository,maintainerCanModify,baseRefName";

async function gh(args) {
  let r;
  try { r = await exec("gh", args, { timeout: 30000 }); }
  catch (error) {
    throw new Error(/time/i.test(String(error?.message ?? error)) ? "GitHub didn't answer in time." : "Couldn't run gh, the GitHub CLI (brew install gh, then gh auth login).");
  }
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "gh failed.").trim().split("\n")[0]);
  return JSON.parse(r.stdout);
}

export const openPRs = (slug) => gh(["pr", "list", "-R", slug, "--state", "open", "--limit", "200", "--json", FIELDS]);

export async function findPR(slug, number) {
  try { return await gh(["pr", "view", String(number), "-R", slug, "--json", FIELDS]); }
  catch (error) {
    if (/could not resolve to a pullrequest/i.test(error.message)) throw new Error(`There's no PR #${number} in ${slug}.`);
    throw error;
  }
}

// A PR typed as #123, 123 or its link: { number, slug?, exact }. Bare digits might be
// part of a title too, so they aren't exact.
export function prRef(text) {
  const t = text.trim();
  let m = /^(#)?(\d+)$/.exec(t);
  if (m) return { number: Number(m[2]), exact: Boolean(m[1]) };
  m = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(t);
  return m ? { number: Number(m[3]), slug: `${m[1]}/${m[2]}`, exact: true } : null;
}

// The local branch a PR checks out to, named as gh names it: its head branch, with the
// fork's owner in front when it would be the default branch's name.
export function localBranch(pr, defaultBranch) {
  const head = pr.headRefName;
  return pr.isCrossRepository && head === defaultBranch ? `${pr.headRepositoryOwner?.login ?? "fork"}/${head}` : head;
}

// Fetches the PR into `branch`, as gh pr checkout does, and gives the `git worktree add`
// that checks it out at `path`: { add, note? } or { error }.
// A branch on this repo's remote is tracked; a fork's (or one deleted since, as merged PRs'
// often are) comes from GitHub's refs/pull/<n>/head.
export async function prCheckout(repo, pr, branch, path, say) {
  const remote = repo.remote;
  const sha = async (ref) => { const r = await git(repo.main, ["rev-parse", "--verify", "--quiet", ref]); return r.ok ? r.out : null; };
  const mine = await sha(`refs/heads/${branch}`);
  if (!pr.isCrossRepository) {
    const theirs = `refs/remotes/${remote}/${pr.headRefName}`;
    say(`Fetching ${remote}/${pr.headRefName}…`);
    const f = await git(repo.main, ["fetch", remote, `+refs/heads/${pr.headRefName}:${theirs}`], 300000);
    if (f.ok) {
      if (!mine) return { add: ["worktree", "add", "--track", "-b", branch, path, `${remote}/${pr.headRefName}`] };
      const add = ["worktree", "add", path, branch];
      const head = await sha(theirs);
      if (head === mine || (await git(repo.main, ["merge-base", "--is-ancestor", head, mine])).ok) return { add }; // yours is the PR, or ahead of it
      if ((await git(repo.main, ["merge-base", "--is-ancestor", mine, head])).ok) {
        // Only behind: bring it up to date (a fast-forward; git checks it hasn't moved meanwhile).
        const up = await git(repo.main, ["update-ref", "-m", `herdr: fast-forward to PR #${pr.number}`, `refs/heads/${branch}`, head, mine]);
        return up.ok ? { add } : { error: up.err || `Couldn't bring ${branch} up to date.` };
      }
      return { add, note: `Your local ${branch} has diverged from PR #${pr.number}, so it was opened as it is, not updated.` };
    }
  }
  say(`Fetching PR #${pr.number}…`);
  // Into the local branch, which git only fast-forwards.
  const f = await git(repo.main, ["fetch", remote, `refs/pull/${pr.number}/head:refs/heads/${branch}`], 300000);
  if (!f.ok) {
    if (/non-fast-forward|rejected/i.test(f.err)) return { error: `Your branch ${branch} has commits that aren't in PR #${pr.number}.` };
    return { error: f.err || `Couldn't fetch PR #${pr.number}.` };
  }
  // Where git pull (and push) go, as gh sets it: the fork, when its owner lets maintainers push; else the PR's ref here.
  if (!(await git(repo.main, ["config", "--get", `branch.${branch}.merge`])).ok) {
    let where = remote, merge = `refs/pull/${pr.number}/head`;
    if (pr.isCrossRepository && pr.maintainerCanModify && pr.headRepository && pr.headRepositoryOwner) {
      const url = await git(repo.main, ["remote", "get-url", remote]);
      const fork = `${pr.headRepositoryOwner.login}/${pr.headRepository.name}`;
      where = url.ok && /^https?:/i.test(url.out) ? `https://github.com/${fork}.git` : `git@github.com:${fork}.git`;
      merge = `refs/heads/${pr.headRefName}`;
    }
    for (const [key, value] of [["remote", where], ["pushRemote", where], ["merge", merge]]) await git(repo.main, ["config", `branch.${branch}.${key}`, value]);
  }
  return { add: ["worktree", "add", path, branch] };
}
