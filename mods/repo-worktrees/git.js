// Git for the worktree list: which repos there are, their checkouts, and the
// GitHub repo each one is. Everything here runs on this computer.

import { exec, readTextFile, appHome, home } from "herdr";

export async function git(cwd, args, timeout) {
  const r = await exec("git", args, { cwd, ...(timeout ? { timeout } : {}) });
  return { ok: r.code === 0, out: (r.stdout ?? "").replace(/\s+$/, ""), err: (r.stderr || r.stdout || "").trim() };
}

export const base = (path) => path.replace(/\/+$/, "").split("/").pop();
export const inside = (path, dir) => path === dir || path.startsWith(dir + "/");
export const expand = (path) => (path === "~" || path.startsWith("~/") ? home().replace(/\/$/, "") + path.slice(1) : path).replace(/\/+$/, "");
export const tilde = (path) => {
  const h = home().replace(/\/$/, "");
  return path && inside(path, h) ? `~${path.slice(h.length)}` : path;
};

// owner/repo from a GitHub remote: git@github.com:o/r.git, https://github.com/o/r, ssh://git@github.com/o/r.
export function github(url) {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url ?? "");
  return m ? { owner: m[1], repo: m[2] } : null;
}

// Folders directly in `root` that hold a checkout (a .git folder or file).
export async function scan(root) {
  try {
    const r = await exec("sh", ["-c", 'for d in "$1"/*/; do [ -e "$d.git" ] && printf "%s\\n" "${d%/}"; done; exit 0', "sh", root]);
    return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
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
  if (!path.startsWith("/")) throw new Error("worktrees.directory must be an absolute path or start with ~/.");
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
export async function writeFile(path, text) {
  const r = await exec("sh", ["-c", 'printf "%s" "$2" > "$1"', "sh", path, text]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't write ${path}.`);
}

// --- Conductor's setup script for a repo, to start from

// A TOML string value at `at`: "basic" (with escapes), 'literal', or their """multi-line""" forms.
function tomlString(text, at) {
  const unescape = (s) => s.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|\r?\n\s*|.)/g, (_, e) => {
    if (e[0] === "u" || e[0] === "U") return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (e[0] === "\n" || e[0] === "\r") return ""; // a line-ending backslash joins the lines
    return { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\" }[e] ?? e;
  });
  for (const [quote, basic] of [['"""', true], ["'''", false]]) {
    if (!text.startsWith(quote, at)) continue;
    const end = text.indexOf(quote, at + 3);
    if (end < 0) return null;
    const body = text.slice(at + 3, end).replace(/^\r?\n/, "");
    return basic ? unescape(body) : body;
  }
  if (text[at] === "'") {
    const end = text.indexOf("'", at + 1);
    return end < 0 ? null : text.slice(at + 1, end);
  }
  if (text[at] === '"') {
    let i = at + 1;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    return i >= text.length ? null : unescape(text.slice(at + 1, i));
  }
  return null;
}

// `key`'s value in TOML `section` (null: before any section): a string, or an array's strings.
function tomlValue(text, section, key) {
  let current = null, i = 0;
  while (i <= text.length) {
    const end = text.indexOf("\n", i);
    const line = text.slice(i, end < 0 ? text.length : end);
    const header = /^\s*\[\s*([^\]]+?)\s*\]\s*(#.*)?$/.exec(line);
    if (header) current = header[1].replace(/"/g, "");
    else if (current === section) {
      const m = new RegExp(`^\\s*"?${key}"?\\s*=\\s*`).exec(line);
      if (m) {
        const at = i + m[0].length;
        if (text[at] !== "[") return tomlString(text, at);
        const close = text.indexOf("]", at);
        const out = [];
        for (let j = at + 1; j < close; j++) {
          if (text[j] !== '"' && text[j] !== "'") continue;
          const s = tomlString(text, j);
          if (s === null) break;
          out.push(s);
          j = text.indexOf(text[j], j + 1);
        }
        return out;
      }
    }
    if (end < 0) break;
    i = end + 1;
  }
  return null;
}

// Conductor copies files matching file_include_globs from the main checkout; the same as lines of shell.
function copyLines(globs) {
  const lines = globs.map((g) => {
    const quoted = `'${g.replace(/'/g, "'\\''")}'`;
    if (!/[*?[]/.test(g)) return `[ -e "$HERDR_REPO_ROOT"/${quoted} ] && mkdir -p "$(dirname ${quoted})" && cp -R "$HERDR_REPO_ROOT"/${quoted} ${quoted}`;
    return `(cd "$HERDR_REPO_ROOT" && for f in ${g}; do [ -e "$f" ] && mkdir -p "$HERDR_WORKTREE/$(dirname "$f")" && cp -R "$f" "$HERDR_WORKTREE/$f"; done)`;
  });
  return lines.length ? `# Files Conductor copied from the main checkout (file_include_globs):\n${lines.join("\n")}\n\n` : "";
}

// The setup script Conductor keeps for this repo, if any: { file, script }.
export async function conductorSetup(main) {
  for (const file of [".conductor/settings.local.toml", ".conductor/settings.toml", "conductor.json"]) {
    const text = await readTextFile(`${main}/${file}`).catch(() => null);
    if (!text) continue;
    let script = null, globs = [];
    if (file.endsWith(".json")) {
      try {
        const d = JSON.parse(text);
        script = d?.scripts?.setup ?? null;
        globs = d?.file_include_globs ?? [];
      } catch { continue; }
    } else {
      script = tomlValue(text, "scripts", "setup");
      globs = tomlValue(text, null, "file_include_globs") ?? [];
    }
    if (typeof globs === "string") globs = globs.split(",");
    globs = (Array.isArray(globs) ? globs : []).map((g) => String(g).trim()).filter(Boolean);
    if (typeof script === "string" && script.trim()) return { file, script: copyLines(globs) + script.trim() + "\n" };
  }
  return null;
}
