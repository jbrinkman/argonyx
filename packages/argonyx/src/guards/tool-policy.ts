import { isAbsolute, relative, resolve } from "node:path";
import type { ToolCallInfo, ToolDecision } from "@argonyx/subagents";
import { matchesAny } from "../gates/globs.js";

export interface ToolPolicyOptions {
  worktreePath: string;
  protectedPaths: readonly string[];
  taskScope?: readonly string[];
}

const WRITE_TOOLS: ReadonlySet<string> = new Set(["write", "edit"]);

/**
 * An early, best-effort check on `write` and `edit` calls for `beforeToolCall`. The post `scope`
 * guard is the authority, because a shell tool can change files without a write tool.
 */
export function makeToolPolicy(options: ToolPolicyOptions): (call: ToolCallInfo) => ToolDecision {
  const root = resolve(options.worktreePath);
  return (call) => {
    if (!WRITE_TOOLS.has(call.toolName)) return { allow: true };
    const raw = call.input.path;
    if (typeof raw !== "string" || raw === "") {
      return { allow: false, reason: `${call.toolName} needs a path` };
    }
    const rel = relative(root, resolve(root, raw));
    const outside =
      rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel);
    if (outside) return { allow: false, reason: `${raw} is outside the worktree` };
    const path = rel.replaceAll("\\", "/");
    if (matchesAny(path, options.protectedPaths)) {
      return { allow: false, reason: `${path} is a protected path` };
    }
    if (options.taskScope !== undefined && !matchesAny(path, options.taskScope)) {
      return { allow: false, reason: `${path} is outside the task scope` };
    }
    return { allow: true };
  };
}

/**
 * The `beforeToolCall` policy of an agent step: the project's protected paths, and the task scope
 * when there is one. Every place that builds a policy goes through here, so the protected-path
 * wiring cannot differ between them.
 */
export function scopedToolPolicy(
  protectedPaths: readonly string[],
  taskScope?: readonly string[],
): (call: ToolCallInfo, ctx: { worktreePath: string }) => ToolDecision {
  return (call, ctx) =>
    makeToolPolicy({
      worktreePath: ctx.worktreePath,
      protectedPaths,
      ...(taskScope !== undefined ? { taskScope } : {}),
    })(call);
}
