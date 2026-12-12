import type { Guard } from "../engine/guards.js";

/**
 * Post guard, `pause_on_replan:<punch-out>`: a result with `status: replan` pauses the run at the
 * named punch-out, before any commit. For a step where no engine route acts on a builder's
 * request for a wider scope (only `execute_plan` does), so the request reaches a human instead
 * of being committed over and dropped.
 */
export function pauseOnReplanGuard(punchOut: string): Guard {
  return {
    name: `pause_on_replan:${punchOut}`,
    async evaluate(input) {
      const result = input.result;
      if (typeof result !== "object" || result === null) {
        return { outcome: "pass", reason: "no result to inspect" };
      }
      const r = result as Record<string, unknown>;
      if (r.status !== "replan") return { outcome: "pass", reason: "no replan requested" };
      const paths = Array.isArray(r.needed_paths)
        ? r.needed_paths.filter((p): p is string => typeof p === "string")
        : [];
      const why = typeof r.reason === "string" ? r.reason : "no reason given";
      return {
        outcome: "punch_out",
        punchOut,
        reason: `the agent asked for a replan: ${why}${paths.length > 0 ? ` (needs: ${paths.join(", ")})` : ""}`,
        evidence: { needed_paths: paths, reason: why },
      };
    },
  };
}
