import type { StepEventKind, StepKind } from "../types.js";
import { type Ctx, newId, redactOpt, requireStep } from "./shared.js";

export interface StartStepInput {
  stepId?: string;
  runId: string;
  parentStepId?: string;
  path: string;
  stepKey: string;
  kind: StepKind;
  agent?: string;
  attempt?: number;
}

export interface StepEventInput {
  stepId: string;
  kind: StepEventKind;
  outcome?: string;
  /** Hash of a payload stored with `putPayload`. */
  resultHash?: string;
  reason?: string;
}

export function stepsRepo(ctx: Ctx) {
  const { db } = ctx;

  function appendStepEvent(input: StepEventInput): void {
    const step = requireStep(ctx, input.stepId);
    db.run(
      `INSERT INTO step_events (step_id, run_id, kind, outcome, result_hash, reason)
       VALUES (:stepId, :runId, :kind, :outcome, :resultHash, :reason)`,
      {
        stepId: input.stepId,
        runId: step.run_id,
        kind: input.kind,
        outcome: input.outcome,
        resultHash: input.resultHash,
        reason: redactOpt(ctx, input.reason),
      },
    );
  }

  return {
    appendStepEvent,

    /** Inserts the step and its `started` event. Returns the step id. */
    startStep(input: StartStepInput): string {
      const stepId = input.stepId ?? newId();
      db.transaction(() => {
        db.run(
          `INSERT INTO steps (step_id, run_id, parent_step_id, path, step_key, kind, agent, attempt)
           VALUES (:stepId, :runId, :parentStepId, :path, :stepKey, :kind, :agent, :attempt)`,
          {
            stepId,
            runId: input.runId,
            parentStepId: input.parentStepId,
            path: input.path,
            stepKey: input.stepKey,
            kind: input.kind,
            agent: input.agent,
            attempt: input.attempt ?? 1,
          },
        );
        appendStepEvent({ stepId, kind: "started" });
      });
      return stepId;
    },

    /** The latest result hash recorded for each step key of the run. */
    stepResults(runId: string): Map<string, string> {
      const rows = db.all<{ step_key: string; result_hash: string }>(
        `SELECT s.step_key, e.result_hash
         FROM step_events e JOIN steps s ON s.step_id = e.step_id
         WHERE e.run_id = :runId AND e.result_hash IS NOT NULL
         ORDER BY e.rowid`,
        { runId },
      );
      const out = new Map<string, string>();
      for (const row of rows) out.set(row.step_key, row.result_hash);
      return out;
    },
  };
}
