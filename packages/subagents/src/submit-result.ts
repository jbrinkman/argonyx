import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";

export const SUBMIT_RESULT = "submit_result";

export interface ResultSlot {
  /** Set by a valid call; Pi validates the arguments against the schema before `execute` runs. */
  submitted: boolean;
  envelope: unknown;
}

/**
 * The only way for an agent to finish. `parameters` is the agent's plain JSON Schema: Pi validates
 * arguments against any JSON Schema and rejects an invalid call before `execute`, so no wrapper
 * is needed (spike 2). A valid call ends the run without another model call (`terminate`).
 */
export function createSubmitResultTool(resultSchema: object): {
  tool: ToolDefinition;
  slot: ResultSlot;
} {
  const slot: ResultSlot = { submitted: false, envelope: undefined };
  const tool = defineTool({
    name: SUBMIT_RESULT,
    label: "Submit result",
    description:
      "Submit your final result. This is the only way to finish: call it exactly once, as your last action, with the result fields. The run ends when a valid result is recorded.",
    promptSnippet: "Submit the final result; the only way to finish",
    promptGuidelines: [
      `Finish by calling ${SUBMIT_RESULT} with your result. Plain text alone does not finish the task.`,
    ],
    parameters: resultSchema as ToolDefinition["parameters"],
    async execute(_toolCallId, params) {
      slot.submitted = true;
      slot.envelope = params;
      return {
        content: [{ type: "text", text: "Result recorded." }],
        details: undefined,
        terminate: true,
      };
    },
  });
  return { tool: tool as ToolDefinition, slot };
}
