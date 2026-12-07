import type { GuardInput } from "../engine/guards.js";
import { matchesAny } from "../gates/globs.js";

/** Paths the engine ignores when judging what a step changed. */
export function isEngineOwned(path: string, specFileName: string): boolean {
  const p = path.replaceAll("\\", "/");
  return p.startsWith(".argonyx/worktrees/") || p === `.argonyx/spec/${specFileName}`;
}

export type ChangedPaths = { ok: true; paths: string[] } | { ok: false; reason: string };

/** What the step changed since the snapshot taken before the attempt. */
export async function changedByStep(input: GuardInput): Promise<ChangedPaths> {
  if (!input.snapshotBefore) return { ok: false, reason: "no_snapshot_before" };
  const all = await input.deps.worktree.changedSince(input.snapshotBefore, input.worktreePath);
  return { ok: true, paths: all.filter((p) => !isEngineOwned(p, input.ctx.specFileName)) };
}

export function outsideScope(paths: readonly string[], scope: readonly string[]): string[] {
  return paths.filter((p) => !matchesAny(p, scope));
}
