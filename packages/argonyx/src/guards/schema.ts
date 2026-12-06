import type { TSchema } from "typebox";
import Value from "typebox/value";
import type { Guard } from "../engine/guards.js";

/** Post guard: the stored result must satisfy the agent's result schema and carry a string `status`. */
export const schemaGuard: Guard = {
  name: "schema",
  async evaluate(input) {
    const agent =
      input.agent === undefined ? undefined : input.deps.definitions.agents.get(input.agent);
    if (!agent) return { outcome: "fail", reason: `unknown_agent:${input.agent ?? "(none)"}` };
    const errors = [...Value.Errors(agent.result as TSchema, input.result)].map(
      (e) => `${e.instancePath === "" ? "(result)" : e.instancePath}: ${e.message}`,
    );
    const status = (input.result as Record<string, unknown> | undefined)?.status;
    if (typeof status !== "string") errors.push("status: must be a string");
    if (errors.length > 0) {
      return {
        outcome: "retry",
        reason: `the result is invalid: ${errors.join("; ")}`,
        evidence: { errors },
      };
    }
    return { outcome: "pass", reason: "the result matches the schema" };
  },
};
