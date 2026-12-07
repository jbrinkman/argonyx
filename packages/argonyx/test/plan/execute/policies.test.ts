import { expect, test } from "vitest";
import type { Policy } from "../../../src/definitions/schemas.js";
import { resolvePolicy } from "../../../src/plan/policies.js";

const wf: Record<string, Policy> = {
  builder: { maxAttempts: 2, guards: { post: ["scope"] }, review: { agent: "rev" } },
};

test("[ordering-and-policies] defaults apply when neither level has a policy: post guards are [schema]", () => {
  expect(resolvePolicy("documenter", undefined, undefined)).toEqual({ guards: ["schema"] });
});

test("[ordering-and-policies] the workflow-level policy applies when the step has none", () => {
  expect(resolvePolicy("builder", wf, undefined)).toEqual({
    maxAttempts: 2,
    guards: ["scope"],
    review: { agent: "rev" },
  });
});

test("[ordering-and-policies] a step-level policy for an agent overrides the workflow-level one", () => {
  const step: Record<string, Policy> = { builder: { maxAttempts: 1, diagnostic: { agent: "dx" } } };
  expect(resolvePolicy("builder", wf, step)).toEqual({
    maxAttempts: 1,
    guards: ["schema"],
    diagnostic: { agent: "dx" },
  });
});

test("[ordering-and-policies] a step policy for another agent leaves this agent's workflow policy alone", () => {
  expect(resolvePolicy("builder", wf, { documenter: { maxAttempts: 1 } }).maxAttempts).toBe(2);
});
