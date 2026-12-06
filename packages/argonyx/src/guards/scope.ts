import type { Guard } from "../engine/guards.js";
import { matchesAny } from "../gates/globs.js";
import type { ExecFn } from "../providers/registry.js";
import { changedByStep, outsideScope } from "./changes.js";

/** Post guard: protected paths are a boundary (fail); paths outside the task scope are retried. */
export function scopeGuard(exec: ExecFn): Guard {
  return {
    name: "scope",
    async evaluate(input) {
      const changed = await changedByStep(input, exec);
      if (!changed.ok) return { outcome: "fail", reason: changed.reason };
      if (changed.paths.length === 0) return { outcome: "pass", reason: "no files changed" };
      const protectedGlobs = input.deps.projectSettings.protected_paths;
      const protectedHits = changed.paths.filter((p) => matchesAny(p, protectedGlobs));
      if (protectedHits.length > 0) {
        return {
          outcome: "fail",
          reason: `protected paths changed: ${protectedHits.join(", ")}`,
          evidence: { protected: protectedHits },
        };
      }
      if (input.taskScope !== undefined) {
        const outside = outsideScope(changed.paths, input.taskScope);
        if (outside.length > 0) {
          return {
            outcome: "retry",
            reason: `these files are outside the task scope; revert them: ${outside.join(", ")}`,
            evidence: { outside, scope: input.taskScope },
          };
        }
      }
      return { outcome: "pass", reason: `${changed.paths.length} files changed, all in scope` };
    },
  };
}
