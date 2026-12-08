import type { ProjectSettings } from "../config/project-settings.js";
import type { EngineDeps } from "../engine/types.js";
import { commitAccepted } from "../gates/commit.js";
import { snapshotWorktree } from "../gates/snapshot.js";
import { gitWorktree } from "../plan/worktree.js";
import { createGuardRegistry, type GuardRegistryOptions } from "./registry.js";
import { makeToolPolicy } from "./tool-policy.js";

export type GuardEngineDeps = Pick<
  EngineDeps,
  "guards" | "snapshot" | "toolPolicy" | "commitAccepted" | "worktree"
>;

/**
 * The engine hooks this spec supplies: the guard registry, the snapshot taken before each agent
 * attempt, the scope-aware tool policy, and the hook-running commit.
 */
export function guardEngineDeps(
  projectSettings: ProjectSettings,
  options: GuardRegistryOptions,
): GuardEngineDeps {
  const { git } = options;
  const snapshot = (worktreePath: string) => snapshotWorktree(worktreePath, git);
  return {
    guards: createGuardRegistry(options),
    snapshot,
    worktree: gitWorktree(snapshot, git),
    toolPolicy: (call, ctx) =>
      makeToolPolicy({
        worktreePath: ctx.worktreePath,
        protectedPaths: projectSettings.protected_paths,
      })(call),
    commitAccepted: (worktreePath, message) => commitAccepted(git, worktreePath, message),
  };
}
