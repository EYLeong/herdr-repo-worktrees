// Workflows (the workflows mod's files, ~/.config/herdr-app/workflows/*.json) a new
// worktree can open with, and the command line of its runner (mods/workflows/runner.mjs).

import { appHome } from "herdr";
import * as fs from "fs/promises";

// [{ id, file, wf }]: the ones that can run, by name. None without the workflows mod.
export async function workflowList() {
  const dir = `${appHome()}/workflows`;
  if (!(await fs.exists(`${appHome()}/mods/workflows/runner.mjs`).catch(() => false))) return [];
  if (!(await fs.exists(dir).catch(() => false))) return [];
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json") && !n.startsWith("."));
  const out = await Promise.all(names.map(async (n) => {
    try {
      const wf = JSON.parse(await fs.readFile(`${dir}/${n}`, "utf8"));
      return wf?.name && Array.isArray(wf.steps) && (wf.steps.length || stacked(wf)) ? { id: n.slice(0, -5), file: `${dir}/${n}`, wf } : null;
    } catch { return null; }
  }));
  return out.filter(Boolean).sort((a, b) => a.wf.name.localeCompare(b.wf.name));
}

// A workflow that makes stacked PRs: its steps for each stage, in a worktree of its own.
export const stacked = (wf) => Boolean(wf?.stages?.each?.length);
const stepsOf = (wf) => [...(wf.steps ?? []), ...(wf.stages?.each ?? []), ...(wf.stages?.after ?? [])];

// As the workflows mod's runArgv: `agents` (knownAgents()) so programs.json's `run` starts each
// agent; `stages`, how many stacked PRs.
export function workflowArgv(item, task, { base, agents, stages } = {}) {
  const used = new Set(stepsOf(item.wf).map((s) => s.agent));
  const runs = Object.fromEntries((agents ?? []).filter((a) => used.has(a.key) && a.run?.length).map((a) => [a.key, a.run]));
  return ["node", `${appHome()}/mods/workflows/runner.mjs`, item.file, "--task", task ?? "", ...(base ? ["--base", base] : []),
    ...(stacked(item.wf) ? ["--stages", String(stages ?? 2)] : []),
    ...(Object.keys(runs).length ? ["--agents", JSON.stringify(runs)] : [])];
}

const named = (list) => (list ?? []).map((s) => `${s.name} · ${s.model || s.agent}`);
export const chainOf = (wf) => (!stacked(wf) ? named(wf.steps).join(" → ")
  : [...named(wf.steps), `each stage: ${named(wf.stages.each).join(" → ")}`, ...named(wf.stages.after)].join(" → "));
