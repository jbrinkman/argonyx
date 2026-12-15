import { describe, expect, it } from "vitest";
import { parseCondition } from "../../src/definitions/conditions.js";
import { CHECK_STATUS_VALUES } from "../../src/definitions/index.js";
import type { AgentDef, WorkflowDef } from "../../src/definitions/resolve.js";
import type { Step } from "../../src/definitions/schemas.js";
import {
  ArchitectEnvelopeSchema,
  IntakeEnvelopeSchema,
  PlanSchema,
} from "../../src/plan/schemas.js";
import { loadLibrary, validateWithRealNames } from "./support.js";

type Json = Record<string, unknown>;

/**
 * Keys that are ignored when comparing structure. Spec 16 R4 names only `pattern` and
 * `description`. `additionalProperties` and `minLength` are also ignored on purpose: the engine's
 * plan schema has them, the library's result schema does not, and the engine enforces both at the
 * envelope whatever the agent's schema says. They constrain which values are accepted, not the
 * shape being compared. This is wider than R4; narrow it if the library schema gains them.
 */
const IGNORED = new Set(["pattern", "description", "additionalProperties", "minLength"]);

/** A schema reduced to property names, types, `required` lists, enums, `minItems`, and items. */
function normalize(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(normalize);
  if (typeof schema !== "object" || schema === null) return schema;
  const out: Json = {};
  for (const [key, value] of Object.entries(schema as Json)) {
    if (IGNORED.has(key)) continue;
    if (key === "required" && Array.isArray(value)) out[key] = [...(value as string[])].sort();
    else if (key === "properties") {
      out[key] = Object.fromEntries(
        Object.entries(value as Json)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, v]) => [k, normalize(v)]),
      );
    } else out[key] = normalize(value);
  }
  return out;
}

const props = (schema: unknown): Json => (schema as { properties: Json }).properties;

/**
 * Folds a `status`-discriminated union (`anyOf` of objects) into one object schema: every
 * property of any variant, `required` as the names every variant requires, and `status` enum as
 * the union of the variants' literals. This is the shape a flat result schema can state.
 */
function flatten(union: unknown): { properties: string[]; required: string[]; types: Json } {
  const variants = (union as { anyOf: Array<{ properties: Json; required?: string[] }> }).anyOf;
  const names = new Set<string>();
  for (const v of variants) for (const n of Object.keys(v.properties)) names.add(n);
  const required = [...names].filter((n) => variants.every((v) => v.required?.includes(n)));
  const types: Json = {};
  for (const n of names) {
    const first = variants.find((v) => n in v.properties)?.properties[n] as Json;
    types[n] = first.type ?? "enum";
  }
  const status = variants.map((v) => (v.properties.status as { const?: string }).const);
  types.status = { type: "string", enum: status };
  return { properties: [...names].sort(), required: required.sort(), types };
}

function agentOf(set: Map<string, AgentDef>, name: string): AgentDef {
  const agent = set.get(name);
  if (!agent) throw new Error(`no agent ${name}`);
  return agent;
}

describe("library consistency with the engine's schemas (spec 16 R4)", () => {
  it("[consistency-tests] the architect's plan property is structurally equivalent to spec 11's plan schema", async () => {
    const { set } = await loadLibrary();
    const plan = props(agentOf(set.agents, "architect").result).plan;
    expect(normalize(plan)).toEqual(normalize(JSON.parse(JSON.stringify(PlanSchema))));
  });

  it("[consistency-tests] a change to the plan schema without the library fails the comparison", async () => {
    const { set } = await loadLibrary();
    const plan = props(agentOf(set.agents, "architect").result).plan;
    const changed = JSON.parse(JSON.stringify(PlanSchema));
    changed.properties.tasks.items.required.push("owner");
    expect(normalize(plan)).not.toEqual(normalize(changed));
    const retyped = JSON.parse(JSON.stringify(PlanSchema));
    retyped.properties.tasks.minItems = 2;
    expect(normalize(plan)).not.toEqual(normalize(retyped));
  });

  it("[consistency-tests] the architect result schema matches the architect envelope (names, types, required, status enum, risk enum, commit_type enum)", async () => {
    const { set } = await loadLibrary();
    const result = agentOf(set.agents, "architect").result;
    const envelope = flatten(JSON.parse(JSON.stringify(ArchitectEnvelopeSchema)));
    expect(Object.keys(props(result)).sort()).toEqual(envelope.properties);
    expect([...(result.required as string[])].sort()).toEqual(envelope.required);
    const p = props(result) as Record<string, Json>;
    expect(p.status?.enum).toEqual(["ok", "blocked"]);
    const envelopeProps = (
      ArchitectEnvelopeSchema as unknown as { anyOf: Array<{ properties: Json }> }
    ).anyOf[0]?.properties as Record<string, { anyOf?: Array<{ const: string }> }>;
    expect(p.risk?.enum).toEqual(envelopeProps.risk?.anyOf?.map((o) => o.const));
    expect(p.commit_type?.enum).toEqual(envelopeProps.commit_type?.anyOf?.map((o) => o.const));
  });

  it("[AC5] keeps legacy commit_type optional and tells the architect not to set it", async () => {
    const { set } = await loadLibrary();
    const architect = agentOf(set.agents, "architect");
    expect(architect.result.required).not.toContain("commit_type");
    expect(architect.prompt).toMatch(/omit.*commit_type/i);
    expect(architect.prompt).not.toMatch(/commit_type.*best describes the change/i);
  });

  it("[consistency-tests] the intake result schema equals the IntakeEnvelope schema", async () => {
    const { set } = await loadLibrary();
    const result = agentOf(set.agents, "intake").result;
    const envelope = flatten(JSON.parse(JSON.stringify(IntakeEnvelopeSchema)));
    expect(Object.keys(props(result)).sort()).toEqual(envelope.properties);
    expect([...(result.required as string[])].sort()).toEqual(envelope.required);
    const p = props(result) as Record<string, Json>;
    for (const [name, type] of Object.entries(envelope.types)) {
      if (name === "status") expect(p.status).toEqual({ type: "string", enum: ["ok", "blocked"] });
      else expect(p[name]?.type).toBe(type);
    }
  });

  it("[AC4] standardize sets on_exhausted to a punch-out declared in the workflow, and the built-in workflow passes definition validation", async () => {
    const loaded = await loadLibrary();
    expect(validateWithRealNames(loaded).errors).toEqual([]);
    const workflow = workflowOf(loaded.set.workflows);
    const standardize = flat(workflow.steps).find((s) => s.id === "standardize");
    expect(standardize).toMatchObject({ kind: "agent" });
    const onExhausted = (standardize as { onExhausted?: string }).onExhausted;
    expect(onExhausted).toBe("intake-failed");
    expect(Object.keys(workflow.punchOuts)).toContain(onExhausted);
  });

  it("[AC4] the intake-failed message names both causes: rounds of questions and exhausted standardize attempts", async () => {
    const loaded = await loadLibrary();
    const message = workflowOf(loaded.set.workflows).punchOuts["intake-failed"]?.message ?? "";
    expect(message).toMatch(/three rounds of questions/);
    expect(message).toMatch(/ran out of attempts/);
  });

  it("[consistency-tests] the workflow's check, intake loop and update-issue step validate with knownChecks containing issue_standard", async () => {
    const loaded = await loadLibrary();
    expect(validateWithRealNames(loaded).errors).toEqual([]);
    const workflow = workflowOf(loaded.set.workflows);
    const check = flat(workflow.steps).find((s) => s.kind === "check");
    expect(check).toMatchObject({ id: "check-issue", check: "issue_standard" });
    expect(Object.keys(CHECK_STATUS_VALUES)).toContain("issue_standard");
  });

  it("[consistency-tests] steps.plan.result.status, steps.plan.result.risk and steps.validate.result.status resolve to enum fields", async () => {
    const loaded = await loadLibrary();
    const workflow = workflowOf(loaded.set.workflows);
    const conditions = flat(workflow.steps).flatMap((s) => [
      ...(s.if ? [s.if] : []),
      ...(s.kind === "loop" ? [s.until] : []),
    ]);
    const used = new Set<string>();
    for (const text of conditions) {
      const parsed = parseCondition(text);
      if (!parsed.ok) throw new Error(parsed.error);
      used.add(`${parsed.value.step}.${parsed.value.field}`);
    }
    for (const ref of ["plan.status", "validate.status", "standardize.status"]) {
      expect(used.has(ref)).toBe(true);
    }
    const architect = props(agentOf(loaded.set.agents, "architect").result) as Record<string, Json>;
    const validator = props(agentOf(loaded.set.agents, "validator").result) as Record<string, Json>;
    const intake = props(agentOf(loaded.set.agents, "intake").result) as Record<string, Json>;
    expect(Array.isArray(architect.status?.enum)).toBe(true);
    expect(Array.isArray(architect.risk?.enum)).toBe(true);
    expect(Array.isArray(validator.status?.enum)).toBe(true);
    expect(Array.isArray(intake.status?.enum)).toBe(true);
    // And a literal outside the enum is rejected by the validator, so these are real checks.
    expect(architect.risk?.enum).toContain("high");
    expect(validator.status?.enum).toContain("pass");
  });

  it("[AC3] the built-in library has no announce-plan step, no approve-plan step and no plan-approval punch-out", async () => {
    const loaded = await loadLibrary();
    const workflow = workflowOf(loaded.set.workflows);
    const ids = flat(workflow.steps).map((s) => s.id);
    for (const removed of ["announce-plan", "approve-plan", "plan-approval"]) {
      expect(ids).not.toContain(removed);
      expect(Object.keys(workflow.punchOuts)).not.toContain(removed);
    }
  });

  it("[consistency-tests] no agent result schema contains a command field", async () => {
    const { set } = await loadLibrary();
    const find = (schema: unknown): boolean => {
      if (Array.isArray(schema)) return schema.some(find);
      if (typeof schema !== "object" || schema === null) return false;
      return Object.entries(schema as Json).some(
        ([key, value]) =>
          (key === "properties" &&
            Object.keys(value as Json).some((n) => /^(command|commands|run|shell|cmd)$/.test(n))) ||
          find(value),
      );
    };
    for (const agent of set.agents.values()) expect(find(agent.result)).toBe(false);
  });

  it("[consistency-tests] every agent with write or edit tools, and the architect, declares commit_message; the fix step sets commit true", async () => {
    const loaded = await loadLibrary();
    for (const agent of loaded.set.agents.values()) {
      const writes = agent.tools.includes("write") || agent.tools.includes("edit");
      if (writes || agent.name === "architect") {
        expect(Object.keys(props(agent.result)), agent.name).toContain("commit_message");
      }
    }
    const fix = flat(workflowOf(loaded.set.workflows).steps).find((s) => s.id === "fix");
    expect(fix).toMatchObject({
      kind: "agent",
      agent: "builder",
      commit: true,
      scopeFrom: "plan",
    });
  });
});

function workflowOf(workflows: Map<string, WorkflowDef>): WorkflowDef {
  const workflow = workflows.get("issue-to-pr");
  if (!workflow) throw new Error("no issue-to-pr workflow");
  return workflow;
}

function flat(steps: Step[], into: Step[] = []): Step[] {
  for (const step of steps) {
    into.push(step);
    if (step.kind === "loop") flat(step.steps, into);
  }
  return into;
}
