import {
  type Ctx,
  putOptionalPayload,
  putPayload,
  redactOpt,
  requireStep,
  toText,
} from "./shared.js";

export interface GuardResultInput {
  stepId: string;
  guard: string;
  phase: "pre" | "post";
  outcome: "pass" | "retry" | "fail" | "punch_out";
  reason?: string;
  evidence?: unknown;
}

export interface GateRunInput {
  stepId: string;
  name: string;
  command: string;
  shell: string;
  exitCode?: number | null;
  durationMs: number;
  timedOut: boolean;
  output?: string;
  worktreeUnchanged: boolean;
}

export interface PlanRevisionInput {
  stepId: string;
  revision: number;
  specText: string;
  planText: string;
  /** The open questions the revision carried; an empty list is recorded as such. */
  questions?: string[];
  reason?: string;
}

export function checksRepo(ctx: Ctx) {
  const { db } = ctx;
  return {
    recordGuardResult(input: GuardResultInput): void {
      const step = requireStep(ctx, input.stepId);
      db.run(
        `INSERT INTO guard_results (run_id, step_id, guard, phase, outcome, reason, evidence_hash)
         VALUES (:runId, :stepId, :guard, :phase, :outcome, :reason, :evidenceHash)`,
        {
          runId: step.run_id,
          stepId: input.stepId,
          guard: input.guard,
          phase: input.phase,
          outcome: input.outcome,
          reason: redactOpt(ctx, input.reason),
          evidenceHash: putOptionalPayload(
            ctx,
            input.evidence === undefined ? undefined : toText(input.evidence),
            "guard_evidence",
          ),
        },
      );
    },

    recordGateRun(input: GateRunInput): void {
      const step = requireStep(ctx, input.stepId);
      db.run(
        `INSERT INTO gate_runs (run_id, step_id, name, command_hash, shell, exit_code, duration_ms,
           timed_out, output_hash, worktree_unchanged)
         VALUES (:runId, :stepId, :name, :commandHash, :shell, :exitCode, :durationMs,
           :timedOut, :outputHash, :worktreeUnchanged)`,
        {
          runId: step.run_id,
          stepId: input.stepId,
          name: input.name,
          commandHash: putPayload(ctx, input.command, "gate_command"),
          shell: input.shell,
          exitCode: input.exitCode,
          durationMs: input.durationMs,
          timedOut: input.timedOut ? 1 : 0,
          outputHash: putOptionalPayload(ctx, input.output, "gate_output"),
          worktreeUnchanged: input.worktreeUnchanged ? 1 : 0,
        },
      );
    },

    recordPlanRevision(input: PlanRevisionInput): void {
      const step = requireStep(ctx, input.stepId);
      db.run(
        `INSERT INTO plan_revisions
           (run_id, step_id, revision, spec_hash, plan_hash, questions_hash, reason)
         VALUES (:runId, :stepId, :revision, :specHash, :planHash, :questionsHash, :reason)`,
        {
          runId: step.run_id,
          stepId: input.stepId,
          revision: input.revision,
          specHash: putPayload(ctx, input.specText, "spec"),
          planHash: putPayload(ctx, input.planText, "plan"),
          questionsHash: putPayload(ctx, JSON.stringify(input.questions ?? []), "plan_questions"),
          reason: redactOpt(ctx, input.reason),
        },
      );
    },
  };
}
