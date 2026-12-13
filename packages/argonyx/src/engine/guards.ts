import type { GuardRef } from "../definitions/schemas.js";
import type { WorktreeSnapshot } from "../gates/snapshot.js";
import type { EngineDeps, RunContext } from "./types.js";

export type { WorktreeSnapshot };

export type GuardOutcome = "pass" | "retry" | "fail" | "punch_out";

export interface GuardVerdict {
  outcome: GuardOutcome;
  reason: string;
  evidence?: unknown;
  punchOut?: string;
  /** Pre guards only. */
  addInputs?: Record<string, string>;
}

export interface GuardInput {
  phase: "pre" | "post";
  stepId: string;
  agent?: string;
  worktreePath: string;
  result?: unknown;
  attempt: number;
  snapshotBefore?: WorktreeSnapshot;
  taskScope?: string[];
  ctx: RunContext;
  deps: EngineDeps;
}

export interface Guard {
  name: string;
  evaluate(input: GuardInput): Promise<GuardVerdict>;
}

export interface GuardRegistry {
  resolve(entry: GuardEntry): Guard | undefined;
}

/** A guard as a workflow names it: a built-in name or a project command. */
export type GuardEntry = GuardRef;

export function guardEntryName(entry: GuardEntry): string {
  return typeof entry === "string" ? entry : `command:${entry.command.name}`;
}

export type GuardsOutcome =
  | { k: "pass"; addInputs: Record<string, string> }
  /** `guard` names the guard that asked for the retry or punch-out. */
  | { k: "retry"; reason: string; guard: string }
  | { k: "fail"; reason: string }
  | { k: "punch_out"; punchOut: string; reason: string; guard: string };

/**
 * Runs the guards of one phase in order and records every verdict with its evidence. The first
 * verdict that is not `pass` decides. A guard the registry cannot resolve fails the run, and a
 * `punch_out` verdict must name a punch-out the workflow declares.
 */
export async function applyGuards(
  deps: EngineDeps,
  ctx: RunContext,
  entries: readonly GuardEntry[],
  input: Omit<GuardInput, "deps" | "ctx">,
): Promise<GuardsOutcome> {
  const addInputs: Record<string, string> = {};
  for (const entry of entries) {
    const name = guardEntryName(entry);
    const guard = deps.guards.resolve(entry);
    if (!guard) return { k: "fail", reason: `unknown_guard:${name}` };
    const verdict = await guard.evaluate({ ...input, ctx, deps });
    deps.store.recordGuardResult({
      stepId: input.stepId,
      guard: guard.name,
      phase: input.phase,
      outcome: verdict.outcome,
      reason: verdict.reason,
      ...(verdict.evidence !== undefined ? { evidence: verdict.evidence } : {}),
    });
    switch (verdict.outcome) {
      case "pass":
        if (input.phase === "pre") Object.assign(addInputs, verdict.addInputs ?? {});
        break;
      case "retry":
        return { k: "retry", reason: verdict.reason, guard: guard.name };
      case "fail":
        return { k: "fail", reason: `guard_failed:${guard.name}: ${verdict.reason}` };
      case "punch_out": {
        const target = verdict.punchOut;
        if (target === undefined || !Object.hasOwn(ctx.workflow.punchOuts, target)) {
          return { k: "fail", reason: `undeclared_punch_out:${target ?? "(none)"}` };
        }
        return { k: "punch_out", punchOut: target, reason: verdict.reason, guard: guard.name };
      }
    }
  }
  return { k: "pass", addInputs };
}
