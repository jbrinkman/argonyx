import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ExecFn } from "../providers/registry.js";

export interface WorktreeSnapshot {
  head: string;
  files: Record<string, string>;
}

async function git(exec: ExecFn, cwd: string, args: string[], input?: string): Promise<string> {
  const r = await exec("git", args, { cwd, ...(input !== undefined ? { input } : {}) });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

/** Paths from `git status --porcelain=v1 -z`: `XY path\0`; a rename or copy adds `origPath\0`. */
function parseStatus(out: string): string[] {
  const parts = out.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? "";
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") {
      const orig = parts[++i];
      if (orig) paths.push(orig);
    }
  }
  return paths;
}

async function onDisk(root: string, rel: string): Promise<boolean> {
  try {
    await stat(join(root, rel));
    return true;
  } catch {
    return false;
  }
}

/**
 * The head commit and a content hash for every path git reports as changed or untracked. Ignored
 * files are not listed, so build output does not count as a change.
 */
export async function snapshotWorktree(
  worktreePath: string,
  exec: ExecFn,
): Promise<WorktreeSnapshot> {
  const head = (await git(exec, worktreePath, ["rev-parse", "HEAD"])).trim();
  const status = await git(exec, worktreePath, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]);
  const files: Record<string, string> = {};
  const existing: string[] = [];
  for (const path of new Set(parseStatus(status))) {
    if (await onDisk(worktreePath, path)) existing.push(path);
    else files[path] = "deleted";
  }
  if (existing.length > 0) {
    const out = await git(
      exec,
      worktreePath,
      ["hash-object", "--stdin-paths"],
      `${existing.join("\n")}\n`,
    );
    const hashes = out.split("\n").filter((line) => line !== "");
    existing.forEach((path, i) => {
      files[path] = hashes[i] ?? "";
    });
  }
  return { head, files };
}

/**
 * The sorted paths whose entry differs between two snapshots or appears in only one, plus the
 * paths changed between the two heads. Spec 10 gives this as a synchronous function; the head
 * comparison needs git, so it is asynchronous here.
 */
export async function diffSnapshots(
  before: WorktreeSnapshot,
  after: WorktreeSnapshot,
  worktreePath: string,
  exec: ExecFn,
): Promise<string[]> {
  const changed = new Set<string>();
  for (const key of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
    if (before.files[key] !== after.files[key]) changed.add(key);
  }
  if (before.head !== after.head) {
    const out = await git(exec, worktreePath, [
      "diff",
      "--name-only",
      "-z",
      before.head,
      after.head,
    ]);
    for (const path of out.split("\0")) if (path !== "") changed.add(path);
  }
  return [...changed].sort();
}

/** Paths changed relative to the run's base commit, untracked files included. */
export async function changedSinceBase(
  worktreePath: string,
  baseSha: string,
  exec: ExecFn,
): Promise<string[]> {
  const tracked = await git(exec, worktreePath, ["diff", "--name-only", "-z", baseSha]);
  const untracked = await git(exec, worktreePath, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const all = [...tracked.split("\0"), ...untracked.split("\0")].filter((p) => p !== "");
  return [...new Set(all)].sort();
}
