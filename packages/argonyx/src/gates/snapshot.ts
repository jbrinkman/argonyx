import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Git } from "../git/types.js";

export interface WorktreeSnapshot {
  head: string;
  files: Record<string, string>;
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
export async function snapshotWorktree(worktreePath: string, git: Git): Promise<WorktreeSnapshot> {
  const head = await git.resolveCommit(worktreePath, "HEAD");
  if (head === undefined) throw new Error(`git rev-parse HEAD failed in ${worktreePath}`);
  const status = await git.statusPaths(worktreePath);
  const files: Record<string, string> = {};
  const existing: string[] = [];
  for (const path of new Set(status)) {
    if (await onDisk(worktreePath, path)) existing.push(path);
    else files[path] = "deleted";
  }
  if (existing.length > 0) {
    const hashes = await git.hashFiles(worktreePath, existing);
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
  git: Git,
): Promise<string[]> {
  const changed = new Set<string>();
  for (const key of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
    if (before.files[key] !== after.files[key]) changed.add(key);
  }
  if (before.head !== after.head) {
    for (const path of await git.diffNames(worktreePath, before.head, after.head))
      changed.add(path);
  }
  return [...changed].sort();
}

/** Paths changed relative to the run's base commit, untracked files included. */
export async function changedSinceBase(
  worktreePath: string,
  baseSha: string,
  git: Git,
): Promise<string[]> {
  const tracked = await git.diffNames(worktreePath, baseSha);
  const untracked = await git.untrackedFiles(worktreePath);
  return [...new Set([...tracked, ...untracked])].sort();
}
