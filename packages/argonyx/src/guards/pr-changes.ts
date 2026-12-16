import type { Guard } from "../engine/guards.js";
import { changedSinceBase } from "../gates/snapshot.js";
import type { Git } from "../git/types.js";

/**
 * Pre guard `pr_changes`: adds `changed_files` to the step's inputs, the paths changed since the
 * run's base commit (tracked and untracked), sorted, one per line. It never fails.
 */
export function prChangesGuard(git: Git): Guard {
  return {
    name: "pr_changes",
    async evaluate(input) {
      const paths = await changedSinceBase(input.worktreePath, input.ctx.baseSha, git);
      return {
        outcome: "pass",
        reason: `${paths.length} changed file(s) since the base`,
        addInputs: { changed_files: paths.join("\n") },
      };
    },
  };
}
