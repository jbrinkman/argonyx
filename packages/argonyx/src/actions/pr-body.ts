import { redact } from "../db/redact.js";
import type { Plan } from "../plan/schemas.js";
import { runLine } from "../runs/projection.js";
import { PR_KEY } from "./keys.js";

export interface GateLine {
  name: string;
  pass: boolean;
  durationMs: number;
}

export interface PrBodyInput {
  plan: Plan;
  /** Ids of the tasks the `execute_plan` step reports completed. */
  completed: ReadonlySet<string>;
  gates: readonly GateLine[];
  /** The code host's closing reference, e.g. `Closes #26`. */
  closing: string;
  runId: string;
  /** The architect's risk rating for the plan. Omit the key when no stored value exists. */
  risk?: "low" | "medium" | "high";
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/**
 * The pull request body, built only from stored artifacts: the accepted plan, the executed
 * tasks, and the recorded gate results. Agent chat never reaches it, so an agent cannot put text
 * into a PR beyond the plan and validation data it already produced. The whole text is redacted.
 */
export function buildPrBody(input: PrBodyInput): string {
  const { plan } = input;
  const lines = [
    "## Summary",
    "",
    plan.summary,
    "",
    ...(input.risk === undefined ? [] : [`Risk: ${input.risk}`, ""]),
    "## Tasks",
    "",
    ...plan.tasks.map(
      (t) =>
        `- ${t.id}: ${t.description} (${input.completed.has(t.id) ? "completed" : "not completed"})`,
    ),
    "",
    "## Acceptance",
    "",
    ...plan.coverage.map(
      (c) => `- ${c.requirement_id}: ${c.requirement} (tasks: ${c.tasks.join(", ")})`,
    ),
    "",
    "## Validation",
    "",
    ...(input.gates.length === 0
      ? ["No gate results were recorded for this run."]
      : input.gates.map(
          (g) => `- ${g.name}: ${g.pass ? "pass" : "fail"} (${seconds(g.durationMs)})`,
        )),
    "",
    input.closing,
    "",
    runLine(input.runId, PR_KEY),
  ];
  return redact(lines.join("\n"));
}
