import type { GuardInput } from "../engine/guards.js";
import { matchesAny } from "../gates/globs.js";
import { diffSnapshots, snapshotWorktree } from "../gates/snapshot.js";
import type { ExecFn } from "../providers/registry.js";

/** Paths the engine ignores when judging what a step changed. */
export function isEngineOwned(path: string, specFileName: string): boolean {
  const p = path.replaceAll("\\", "/");
  return p.startsWith(".argonyx/worktrees/") || p === `.argonyx/spec/${specFileName}`;
}

export type ChangedPaths = { ok: true; paths: string[] } | { ok: false; reason: string };

/** What the step changed since the snapshot taken before the attempt. */
export async function changedByStep(input: GuardInput, exec: ExecFn): Promise<ChangedPaths> {
  if (!input.snapshotBefore) return { ok: false, reason: "no_snapshot_before" };
  const after = await snapshotWorktree(input.worktreePath, exec);
  const all = await diffSnapshots(input.snapshotBefore, after, input.worktreePath, exec);
  return { ok: true, paths: all.filter((p) => !isEngineOwned(p, input.ctx.specFileName)) };
}

export function outsideScope(paths: readonly string[], scope: readonly string[]): string[] {
  return paths.filter((p) => !matchesAny(p, scope));
}
