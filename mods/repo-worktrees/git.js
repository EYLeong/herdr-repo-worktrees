// Git for the worktree list: which repos there are, their checkouts, and the
// GitHub repo each one is. Everything here runs on this computer.

import { exec, readTextFile, appHome, home } from "herdr";
import * as fs from "fs/promises";
import { windows, ps, psq, writeFileWin } from "./win.js";

// Windows: paths go as git writes them (C:/Users/...): home() has backslashes, and exec
// refuses a cwd with them.
export const norm = (p) => (typeof p === "string" ? p.replace(/\\/g, "/").replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`) : p);
const HOME = () => norm(home()).replace(/\/$/, "");
export const absolute = (p) => p.startsWith("/") || /^[A-Za-z]:\//.test(p);

export async function git(cwd, args, timeout) {
  const r = await exec("git", args, { cwd: norm(cwd), ...(timeout ? { timeout } : {}) });
  return { ok: r.code === 0, out: (r.stdout ?? "").replace(/\s+$/, ""), err: (r.stderr || r.stdout || "").trim() };
}

export const base = (path) => path.replace(/\/+$/, "").split("/").pop();
export const inside = (path, dir) => { path = norm(path); dir = norm(dir); return path === dir || path.startsWith(dir + "/"); };
export const expand = (path) => norm(path === "~" || path.startsWith("~/") ? HOME() + path.slice(1) : path).replace(/\/+$/, "");
export const tilde = (path) => {
  path = norm(path);
  const h = HOME();
  return path && inside(path, h) ? `~${path.slice(h.length)}` : path;
};

// owner/repo from a GitHub remote: git@github.com:o/r.git, https://github.com/o/r, ssh://git@github.com/o/r.
export function github(url) {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url ?? "");
  return m ? { owner: m[1], repo: m[2] } : null;
}

// Folders directly in `root` that hold a checkout (a .git folder or file).
export async function scan(root) {
  if (windows()) return scanWindows(root);
  try {
    const r = await exec("sh", ["-c", 'for d in "$1"/*/; do [ -e "$d.git" ] && printf "%s\\n" "${d%/}"; done; exit 0', "sh", root]);
    return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
  } catch { return []; }
}

// Windows: Herdr's fs lists folders under the home folder; PowerShell lists them anywhere else.
async function scanWindows(root) {
  try {
    if (!(await fs.exists(root))) return [];
    const out = [];
    for (const d of await fs.readdir(root, { withFileTypes: true })) {
      if (d.isDirectory() && !d.name.startsWith(".") && (await fs.exists(`${root}/${d.name}/.git`))) out.push(`${root}/${d.name}`);
    }
    return out;
  } catch {} // outside the home folder
  try {
    const r = await ps(`Get-ChildItem -LiteralPath ${psq(root)} -Directory | Where-Object { -not $_.Name.StartsWith('.') -and (Test-Path -LiteralPath (Join-Path $_.FullName '.git')) } | ForEach-Object { $_.FullName }`);
    return r.code === 0 ? r.stdout.split("\n").filter(Boolean).map(norm) : [];
  } catch { return []; }
}

// The repo `dir` is in (any checkout of it, or a folder inside one), or null:
// { main, name, owner, slug, remote, checkouts: [{ path, branch, main, locked, missing }] }.
// `main` is the main checkout (a bare repo's own folder); `name` is its folder's
// name, which is what the worktree folder is called after.
export async function readRepo(dir) {
  let list, urls;
  try {
    [list, urls] = await Promise.all([
      git(dir, ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"]),
      git(dir, ["config", "--get-regexp", "^remote\\..*\\.url$"]),
    ]);
  } catch { return null; } // the folder is gone
  if (!list.ok) return null;
  const checkouts = [];
  let main = null;
  for (const block of list.out.split(/\n\n+/)) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path) continue;
    const first = main === null;
    if (first) main = path;
    if (lines.includes("bare")) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    const lock = lines.find((l) => l === "locked" || l.startsWith("locked "));
    checkouts.push({
      path,
      branch,
      main: first,
      locked: lock ? lock.slice(7) || "locked" : null,
      missing: lines.some((l) => l.startsWith("prunable")),
    });
  }
  if (!main) return null;
  const remotes = urls.ok ? urls.out.split("\n").map((l) => { const [k, u] = l.split(/\s+/); return { name: k.slice(7, -4), url: u }; }) : [];
  const remote = remotes.find((r) => r.name === "origin" && github(r.url)) ?? remotes.find((r) => github(r.url)) ?? remotes.find((r) => r.name === "origin") ?? null;
  const gh = remote && github(remote.url);
  const own = base(main);
  const name = own === ".bare" ? base(main.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
  checkouts.sort((a, b) => b.main - a.main || (a.branch ?? a.path).localeCompare(b.branch ?? b.path));
  return { main, name, owner: gh?.owner ?? null, slug: gh ? `${gh.owner}/${gh.repo}` : name, remote: remote?.name ?? null, checkouts };
}

// Reads many folders' repos, a few at a time (a machine's core runs at most 16 execs at once):
// Map of the folder read -> its repo, or null when it isn't one.
export async function readAll(dirs, atOnce = 6) {
  const todo = [...new Set(dirs)];
  const out = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, todo.length) }, async () => {
    while (next < todo.length) {
      const dir = todo[next++];
      out.set(dir, await readRepo(dir).catch(() => null));
    }
  }));
  return out;
}

// What a new branch starts from: the remote's default branch, else the main checkout's.
export async function defaultBase(main, remote) {
  if (remote) {
    const head = await git(main, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]);
    if (head.ok && head.out) return head.out;
    for (const b of ["main", "master"]) {
      if ((await git(main, ["show-ref", "--verify", "--quiet", `refs/remotes/${remote}/${b}`])).ok) return `${remote}/${b}`;
    }
  }
  const head = await git(main, ["symbolic-ref", "--short", "HEAD"]);
  return head.ok ? head.out : "HEAD";
}

// Local branch names, and the remote's (without its "origin/" prefix).
export async function branches(main, remote) {
  const r = await git(main, ["for-each-ref", "--format=%(refname)", "refs/heads", ...(remote ? [`refs/remotes/${remote}`] : [])]);
  const local = new Set(), remoteSet = new Set();
  for (const ref of r.ok ? r.out.split("\n") : []) {
    if (ref.startsWith("refs/heads/")) local.add(ref.slice(11));
    else if (remote && ref.startsWith(`refs/remotes/${remote}/`)) remoteSet.add(ref.slice(14 + remote.length));
  }
  remoteSet.delete("HEAD");
  return { local, remote: remoteSet };
}

// Where checkouts go: settings.json's worktrees.directory (shared with Herdr's
// own New worktree dialog), else ~/.herdr/worktrees.
export async function worktreeRoot() {
  const raw = await readTextFile(`${appHome()}/settings.json`);
  const directory = (raw === null ? {} : JSON.parse(raw))?.worktrees?.directory ?? "~/.herdr/worktrees";
  if (typeof directory !== "string" || !directory.trim()) throw new Error("worktrees.directory must be a non-empty path.");
  const path = expand(directory.trim());
  if (!absolute(path)) throw new Error("worktrees.directory must be an absolute path or start with ~/.");
  return path;
}

// A branch's folder name, as Herdr's own dialog makes it.
export function slug(branch) {
  const normalized = branch.normalize("NFC");
  const name = normalized.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (name) return name;
  let hash = 2166136261;
  for (const char of normalized) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return `branch-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

// Writes a file anywhere this user can (writeTextFile is for the app's own folder).
// `bom` (Windows): with a byte order mark, which Windows PowerShell needs to read a .ps1 as UTF-8.
export async function writeFile(path, text, { bom = false } = {}) {
  if (windows()) return writeFileWin(path, text, { bom });
  const r = await exec("sh", ["-c", 'printf "%s" "$2" > "$1"', "sh", path, text]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't write ${path}.`);
}

// --- Files copied into each new worktree from the main checkout

// Patterns as in .gitignore, as git pathspecs: one without a slash matches in every folder
// (".env.development" finds backend/.env.development), one with a slash is from the top, and a
// trailing slash means everything under that folder.
export function fileSpecs(patterns) {
  return patterns.map((g) => {
    let p = g.trim().replace(/^\.\//, "");
    const anchored = p.startsWith("/") || p.replace(/\/$/, "").includes("/");
    p = p.replace(/^\//, "");
    if (p.endsWith("/")) p += "**";
    return `:(glob)${anchored ? "" : "**/"}${p}`;
  });
}

// The main checkout's files that match and that git doesn't track (tracked ones come with the
// branch): their paths from its top. node_modules is skipped.
export async function matchFiles(main, patterns) {
  const list = patterns.map((p) => p.trim()).filter(Boolean);
  if (!list.length) return [];
  const r = await git(main, ["-c", "core.quotePath=false", "ls-files", "--others", "--", ...fileSpecs(list), ":(exclude,glob)**/node_modules/**"], 30000);
  if (!r.ok) throw new Error(r.err || "git ls-files failed.");
  return r.out.split("\n").filter(Boolean);
}

// Copies them into a new worktree, each to the same place: the paths copied.
export async function copyFiles(main, dest, patterns) {
  const files = await matchFiles(main, patterns);
  if (windows()) {
    // One PowerShell run for them all; Copy-Item keeps the modified time, as cp -p does.
    if (!files.length) return files;
    const list = (root) => files.map((f) => psq(`${norm(root)}/${f}`)).join(", ");
    const r = await ps(`$from = @(${list(main)}); $to = @(${list(dest)})
for ($i = 0; $i -lt $from.Count; $i++) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to[$i]) | Out-Null
  Copy-Item -LiteralPath $from[$i] -Destination $to[$i] -Force
}`);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't copy the files.");
    return files;
  }
  for (const f of files) {
    const r = await exec("sh", ["-c", 'mkdir -p "$(dirname "$2")" && cp -p "$1" "$2"', "sh", `${main}/${f}`, `${dest}/${f}`]);
    if (r.code !== 0) throw new Error((r.stderr || "").trim() || `Couldn't copy ${f}.`);
  }
  return files;
}
