import Type, { type Static, type TSchema } from "typebox";
import Value from "typebox/value";

const Kebab = Type.String({ pattern: "^[a-z][a-z0-9]*(-[a-z0-9]+)*$" });

export const PlanTaskSchema = Type.Object(
  {
    id: Kebab,
    agent: Type.String({ minLength: 1 }),
    description: Type.String({ minLength: 1 }),
    dependencies: Type.Array(Type.String()),
    acceptance_criteria: Type.Array(Type.String(), { minItems: 1 }),
    scope: Type.Array(Type.String(), { minItems: 1 }),
  },
  { additionalProperties: false },
);

export const CoverageSchema = Type.Object(
  {
    requirement_id: Type.String({ minLength: 1 }),
    requirement: Type.String(),
    tasks: Type.Array(Type.String(), { minItems: 1 }),
  },
  { additionalProperties: false },
);

export const FollowUpSchema = Type.Object(
  {
    key: Kebab,
    title: Type.String({ minLength: 1 }),
    body: Type.String({ minLength: 1 }),
    epic: Type.String(),
  },
  { additionalProperties: false },
);

export const PlanSchema = Type.Object(
  {
    summary: Type.String(),
    tasks: Type.Array(PlanTaskSchema, { minItems: 1 }),
    coverage: Type.Array(CoverageSchema),
    follow_ups: Type.Optional(Type.Array(FollowUpSchema)),
  },
  { additionalProperties: false },
);

const COMMIT_TYPES = ["feat", "fix", "refactor", "docs", "test", "perf", "build", "ci", "chore"];

const EnvelopeBase = {
  risk: Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")]),
  summary: Type.String(),
  commit_message: Type.Optional(Type.String()),
  commit_type: Type.Optional(Type.Union(COMMIT_TYPES.map((t) => Type.Literal(t)))),
};

/** The architect's result. `ok` requires a plan and the spec; `blocked` requires questions. */
export const ArchitectEnvelopeSchema = Type.Union([
  Type.Object(
    {
      status: Type.Literal("ok"),
      ...EnvelopeBase,
      plan: PlanSchema,
      artifact: Type.String({ minLength: 1 }),
      questions: Type.Optional(Type.Array(Type.String())),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("blocked"),
      ...EnvelopeBase,
      questions: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
      artifact: Type.Optional(Type.String()),
    },
    { additionalProperties: false },
  ),
]);

/** The intake agent's result: `ok` carries the standardized issue body, `blocked` the questions. */
export const IntakeEnvelopeSchema = Type.Union([
  Type.Object(
    {
      status: Type.Literal("ok"),
      summary: Type.String(),
      artifact: Type.String({ minLength: 1 }),
      questions: Type.Optional(Type.Array(Type.String())),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("blocked"),
      summary: Type.String(),
      questions: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    },
    { additionalProperties: false },
  ),
]);

export type PlanTask = Static<typeof PlanTaskSchema>;
export type Coverage = Static<typeof CoverageSchema>;
export type FollowUp = Static<typeof FollowUpSchema>;
export type Plan = Static<typeof PlanSchema>;
export type ArchitectEnvelope = Static<typeof ArchitectEnvelopeSchema>;
export type IntakeEnvelope = Static<typeof IntakeEnvelopeSchema>;

export function schemaErrors(schema: TSchema, value: unknown): string[] {
  return [...Value.Errors(schema, value)].map(
    (e) => `${e.instancePath === "" ? "(value)" : e.instancePath}: ${e.message}`,
  );
}
