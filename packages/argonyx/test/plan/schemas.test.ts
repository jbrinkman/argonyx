import Value from "typebox/value";
import { expect, test } from "vitest";
import {
  ArchitectEnvelopeSchema,
  IntakeEnvelopeSchema,
  PlanSchema,
} from "../../src/plan/schemas.js";
import { envelope } from "./fixtures.js";

const valid = (v: unknown) => Value.Check(ArchitectEnvelopeSchema, v);

test("[schemas] a valid ok envelope and a valid blocked envelope parse", () => {
  expect(valid(envelope())).toBe(true);
  expect(
    valid({ status: "blocked", risk: "low", summary: "s", questions: ["Which format?"] }),
  ).toBe(true);
});

test("[schemas] an ok envelope without a plan or without the spec is rejected", () => {
  const { plan: _plan, ...noPlan } = envelope();
  expect(valid(noPlan)).toBe(false);
  const { artifact: _artifact, ...noSpec } = envelope();
  expect(valid(noSpec)).toBe(false);
});

test("[schemas] a blocked envelope without questions, or with an empty list, is rejected", () => {
  expect(valid({ status: "blocked", risk: "low", summary: "s" })).toBe(false);
  expect(valid({ status: "blocked", risk: "low", summary: "s", questions: [] })).toBe(false);
});

test("[schemas] no schema has a commands or validation_commands field", () => {
  const text = JSON.stringify([ArchitectEnvelopeSchema, PlanSchema, IntakeEnvelopeSchema]);
  expect(text).not.toContain("commands");
  expect(text).not.toContain("validation_commands");
  // And a plan that carries one is rejected.
  expect(Value.Check(PlanSchema, { ...envelope().plan, commands: ["rm -rf /"] })).toBe(false);
});

test("[schemas] an ok intake envelope without an artifact, and a blocked one without questions, are rejected", () => {
  const ok = (v: unknown) => Value.Check(IntakeEnvelopeSchema, v);
  expect(ok({ status: "ok", summary: "s", artifact: "# body" })).toBe(true);
  expect(ok({ status: "ok", summary: "s" })).toBe(false);
  expect(ok({ status: "blocked", summary: "s", questions: ["Which API?"] })).toBe(true);
  expect(ok({ status: "blocked", summary: "s" })).toBe(false);
  expect(ok({ status: "blocked", summary: "s", questions: [] })).toBe(false);
});
