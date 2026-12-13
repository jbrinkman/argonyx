import YAML from "yaml";
import { validateCommitMessage } from "../gates/commit-message.js";
import { matchesAny } from "../gates/globs.js";
import { dependenciesValue } from "../issues/dependencies.js";
import { validateIssueBody } from "../issues/issue-body.js";
import { coverageFindings, type Requirement } from "./coverage.js";
import { orderTasks } from "./order.js";
import {
  type ArchitectEnvelope,
  ArchitectEnvelopeSchema,
  type Plan,
  PlanSchema,
  type PlanTask,
  schemaErrors,
} from "./schemas.js";
import { composeSpec } from "./spec-file.js";

export interface CatalogAgent {
  name: string;
  description: string;
  tools: readonly string[];
  tier?: string;
}

/** The header the engine writes above a spec: the issue, the project and its alias. */
export interface SpecHeader {
  issueKey: string;
  projectId: string;
  projectAlias: string;
}

export interface PlanRuleContext {
  envelope: unknown;
  catalog: readonly CatalogAgent[];
  requirements: readonly Requirement[];
  protectedPaths: readonly string[];
  followUpLimit: number;
  /** The engine's spec file name for this run; the only spec file a plan may name (spec file rule). */
  specFileName: string;
  /** Ids of tasks already done. Set by a replan: they will not run again (spec 12). */
  completed?: ReadonlySet<string>;
  /** When set, the rules also check the spec as the engine would write it (header and plan block). */
  specHeader?: SpecHeader;
}

export type Finding = string;

const WRITE_TOOLS = ["write", "edit", "bash"];

/** Marks which lines sit inside a fenced code block (the fence lines included). */
function fencedLines(lines: readonly string[]): boolean[] {
  let fence: { char: string; length: number } | undefined;
  return lines.map((line) => {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!fence) {
      if (!m) return false;
      const marks = m[1] as string;
      fence = { char: marks[0] as string, length: marks.length };
      return true;
    }
    // A closing fence uses the same character, at least as long, and nothing else on the line.
    if (m && (m[1] as string)[0] === fence.char && (m[1] as string).length >= fence.length) {
      if (line.trim() === m[1]) fence = undefined;
    }
    return true;
  });
}

/** The text of `## <heading>` up to the next `## ` heading. Headings inside fenced code are ignored. */
function sectionText(spec: string, heading: string): string | undefined {
  const lines = spec.replace(/\r\n/g, "\n").split("\n");
  const fenced = fencedLines(lines);
  const start = lines.findIndex(
    (l, i) => !fenced[i] && new RegExp(`^## +${heading}\\s*$`, "i").test(l),
  );
  if (start < 0) return undefined;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!fenced[i] && /^## /.test(line)) break;
    out.push(line);
  }
  return out.join("\n");
}

export function schemaRule(envelope: unknown): Finding[] {
  return schemaErrors(ArchitectEnvelopeSchema, envelope).map((e) => `schema: ${e}`);
}

export function agentsExistRule(plan: Plan, catalog: readonly CatalogAgent[]): Finding[] {
  const names = new Set(catalog.map((a) => a.name));
  return plan.tasks
    .filter((t) => !names.has(t.agent))
    .map(
      (t) =>
        `agents_exist: task ${t.id} names agent "${t.agent}", which is not in the agent catalog`,
    );
}

export function dependenciesRule(plan: Plan): Finding[] {
  const findings: Finding[] = [];
  const ids = new Map<string, number>();
  for (const t of plan.tasks) ids.set(t.id, (ids.get(t.id) ?? 0) + 1);
  for (const [id, n] of ids)
    if (n > 1) findings.push(`dependencies: task id ${id} is used ${n} times`);
  for (const t of plan.tasks) {
    for (const d of t.dependencies) {
      if (!ids.has(d)) findings.push(`dependencies: task ${t.id} depends on unknown task ${d}`);
    }
  }
  // Cycle detection over the known edges.
  const deps = new Map(plan.tasks.map((t) => [t.id, t.dependencies.filter((d) => ids.has(d))]));
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, stack: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      findings.push(`dependencies: cycle ${[...stack.slice(stack.indexOf(id)), id].join(" -> ")}`);
      return;
    }
    state.set(id, 1);
    for (const d of deps.get(id) ?? []) visit(d, [...stack, id]);
    state.set(id, 2);
  };
  for (const id of deps.keys()) visit(id, []);
  return findings;
}

function scopeProblem(entry: string): string | undefined {
  if (entry.trim() === "") return "is empty";
  if (entry.startsWith("/") || entry.startsWith("\\")) return "must not start with a slash";
  if (/^[A-Za-z]:/.test(entry)) return "must not start with a drive letter";
  if (entry.split(/[\\/]/).includes("..")) return "must not contain `..`";
  return undefined;
}

/**
 * A character the bracket class `[cls]` matches: its first listed one, or a letter it excludes.
 * Only `^` negates, because that is how picomatch, the matcher the gates use, reads a class.
 */
function bracketSample(cls: string): string {
  if (cls.startsWith("^")) {
    const excluded = cls.slice(1);
    return excluded.includes("a") ? "b" : "a";
  }
  return cls[0] ?? "a";
}

/**
 * Concrete paths a glob matches, built by filling its wildcards. Two globs overlap when a sample
 * of one matches the other. This is a bounded approximation, not a full glob intersection, and it
 * errs toward reporting an overlap for patterns it cannot reason about.
 */
function samples(glob: string): string[] {
  const g = glob
    .replaceAll("\\", "/")
    .replace(/\{([^{}]*)\}/g, (_m, alts: string) => alts.split(",")[0] ?? "");
  const out = new Set<string>();
  for (const deep of ["a", "a/b", ""]) {
    out.add(
      g
        .replace(/\*\*\/?/g, deep === "" ? "" : `${deep}/`)
        .replace(/\*/g, "a")
        .replace(/\?/g, "a")
        .replace(/\[([^\]]*)\]/g, (_m, cls: string) => bracketSample(cls))
        .replace(/\/+$/, ""),
    );
  }
  return [...out].filter((x) => x !== "");
}

function touchesProtected(entry: string, protectedPaths: readonly string[]): boolean {
  for (const protectedGlob of protectedPaths) {
    if (matchesAny(entry, [protectedGlob])) return true;
    // A sample counts only when both globs match it, so a sample built for one glob's wildcards
    // cannot report an overlap the other glob does not have.
    const both = (path: string) => matchesAny(path, [entry]) && matchesAny(path, [protectedGlob]);
    if (samples(protectedGlob).some(both) || samples(entry).some(both)) return true;
  }
  return false;
}

export function taskFieldsRule(plan: Plan, protectedPaths: readonly string[]): Finding[] {
  const findings: Finding[] = [];
  for (const t of plan.tasks) {
    if (t.acceptance_criteria.length === 0)
      findings.push(`task_fields: task ${t.id} has no acceptance criteria`);
    if (t.scope.length === 0) findings.push(`task_fields: task ${t.id} has no scope entry`);
    for (const entry of t.scope) {
      const problem = scopeProblem(entry);
      if (problem) findings.push(`task_fields: task ${t.id} scope "${entry}" ${problem}`);
      else if (touchesProtected(entry, protectedPaths)) {
        findings.push(`task_fields: task ${t.id} scope "${entry}" matches a protected path`);
      }
    }
  }
  return findings;
}

export function deferredNoneRule(spec: string): Finding[] {
  const text = sectionText(spec, "Deferred work");
  if (text === undefined) return ["deferred_none: the spec has no `## Deferred work` section"];
  const value = text.trim().toLowerCase().replace(/\.$/, "");
  return value === "none"
    ? []
    : ["deferred_none: the `## Deferred work` section must be exactly `none`"];
}

/** Spec structure: the spec carries a non-empty `## Validation` section (AGENTS.md). */
export function validationSectionRule(spec: string): Finding[] {
  const text = sectionText(spec, "Validation");
  return text === undefined || text.trim() === ""
    ? [
        "spec_structure: the spec has no non-empty `## Validation` section; copy the issue's Verify commands into it",
      ]
    : [];
}

const BLOCK_OPEN = "```argonyx-plan\n";

/**
 * Spec structure: the engine writes the plan block, so the architect's artifact must not hold one.
 * A second block would put an unvalidated plan ahead of the engine's own.
 */
export function noOwnPlanBlockRule(spec: string): Finding[] {
  return /^ {0,3}(`{3,}|~{3,}) *argonyx-plan\b/m.test(spec.replace(/\r\n/g, "\n"))
    ? [
        "spec_structure: the artifact holds an argonyx-plan block; the engine writes that block, so remove yours",
      ]
    : [];
}

/** JSON with the keys that hold `undefined` removed, the form a YAML round trip gives back. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value) ?? "null");

/**
 * Checks the written spec: it starts with the header, and its last `argonyx-plan` block parses to
 * the validated plan. The engine writes both, so a finding means the composition itself broke.
 */
export function writtenSpecFindings(written: string, plan: Plan, header: SpecHeader): Finding[] {
  const findings: Finding[] = [];
  const head = `Issue: ${header.issueKey}\nproject_id: ${header.projectId}\nalias: ${header.projectAlias}\n`;
  if (!written.startsWith(head)) {
    findings.push(
      "spec_structure: the written spec does not start with the header (Issue, project_id and alias)",
    );
  }
  const trimmed = written.trimEnd();
  const open = trimmed.lastIndexOf(BLOCK_OPEN);
  if (open < 0 || !trimmed.endsWith("```")) {
    findings.push("spec_structure: the written spec has no argonyx-plan block at its end");
    return findings;
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(trimmed.slice(open + BLOCK_OPEN.length, -3));
  } catch {
    parsed = undefined;
  }
  if (stable(parsed) !== stable(plain(plan))) {
    findings.push("spec_structure: the plan block does not equal the validated plan");
  }
  return findings;
}

export function validationTaskRule(
  plan: Plan,
  catalog: readonly CatalogAgent[],
  completed: ReadonlySet<string> = new Set(),
): Finding[] {
  const tools = new Map(catalog.map((a) => [a.name, a.tools]));
  const writes = (agent: string) => (tools.get(agent) ?? []).some((t) => WRITE_TOOLS.includes(t));
  if (!plan.tasks.some((t) => writes(t.agent))) return [];
  // The order execute_plan runs the tasks in, completed ones skipped, so the rule checks what
  // actually runs last. With nothing left to run there is nothing to validate.
  const remaining = orderTasks(plan.tasks, completed);
  if (remaining.length === 0) return [];
  const last = remaining.at(-1);
  const lastId = last?.id;
  if (last && !writes(last.agent)) return [];
  return [
    `validation_task: the last task (${lastId ?? "none"}) must be assigned to an agent with none of the tools write, edit, or bash, because the plan changes code`,
  ];
}

/** A `.argonyx/spec/` path, up to whitespace, a quote, a bracket or a Markdown link or emphasis mark. */
const SPEC_DIR_REF = /\.argonyx\/spec\/([^\s`"'()[\]<>|,#?*]+)/g;
/** Sentence punctuation that follows a path in prose and is not part of the file name. */
const TRAILING_PUNCTUATION = /[.:;!]+$/;

/**
 * Rejects a plan whose task scope or artifact names a `.argonyx/spec/` file other than the
 * engine's own spec file. Returns findings; never throws.
 */
export function specFileRule(plan: Plan, artifact: string, specFileName: string): Finding[] {
  const where = new Map<string, string[]>();
  const note = (token: string, place: string) => {
    const list = where.get(token) ?? [];
    if (!list.includes(place)) list.push(place);
    where.set(token, list);
  };
  const scan = (text: string, place: string) => {
    for (const m of text.replaceAll("\\", "/").matchAll(SPEC_DIR_REF)) {
      const token = (m[1] ?? "").replace(TRAILING_PUNCTUATION, "");
      if (token !== "" && token !== specFileName) note(token, place);
    }
  };
  for (const t of plan.tasks) {
    for (const entry of t.scope) scan(entry, `task ${t.id} scope`);
  }
  scan(artifact, "the artifact");
  return [...where].map(
    ([token, places]) =>
      `spec_file: ${places.join(" and ")} names .argonyx/spec/${token}, but the only spec file for this run is .argonyx/spec/${specFileName}`,
  );
}
export function commitMessageRule(envelope: ArchitectEnvelope): Finding[] {
  if (envelope.status !== "ok") return [];
  if (envelope.commit_message === undefined || envelope.commit_message.trim() === "") {
    return [
      "commit_message: set commit_message to a Conventional Commit message for adding the spec file",
    ];
  }
  return validateCommitMessage(envelope.commit_message).findings.map((f) => `commit_message: ${f}`);
}

export function followUpsRule(plan: Plan, limit: number): Finding[] {
  const list = plan.follow_ups ?? [];
  const findings: Finding[] = [];
  if (list.length > limit) {
    findings.push(`follow_ups: ${list.length} follow-ups is over the limit of ${limit}`);
  }
  const seen = new Set<string>();
  list.forEach((f, i) => {
    if (seen.has(f.key)) findings.push(`follow_ups: key ${f.key} is used more than once`);
    if (f.epic.trim() === "") findings.push(`follow_ups: ${f.key} has an empty epic`);
    const checked = validateIssueBody(f.body, { mode: "followup" });
    for (const finding of checked.findings) {
      findings.push(`follow_ups: ${f.key}: ${finding.code}: ${finding.message}`);
    }
    const value = dependenciesValue(f.body) ?? "";
    const earlier = new Set(list.slice(0, i).map((x) => x.key));
    for (const m of value.matchAll(/#\{([^}]*)\}/g)) {
      const key = m[1] as string;
      if (!earlier.has(key)) {
        findings.push(
          `follow_ups: ${f.key} depends on #{${key}}, which is not an earlier follow-up key`,
        );
      }
    }
    seen.add(f.key);
  });
  return findings;
}

/** JSON with object keys sorted, so two equal values compare equal however they were written. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const TASK_FIELDS = [
  "id",
  "agent",
  "description",
  "dependencies",
  "acceptance_criteria",
  "scope",
] as const;

/** Replan rule: every completed task appears in the revision, unchanged in every field. */
export function completedTasksPreservedRule(plan: Plan, completed: readonly PlanTask[]): Finding[] {
  const findings: Finding[] = [];
  for (const done of completed) {
    const now = plan.tasks.find((t) => t.id === done.id);
    if (!now) {
      findings.push(
        `completed_tasks_preserved: completed task ${done.id} is missing from the revision`,
      );
      continue;
    }
    for (const field of TASK_FIELDS) {
      if (stable(now[field]) !== stable(done[field])) {
        findings.push(
          `completed_tasks_preserved: completed task ${done.id} changed its ${field}; a completed task must stay exactly as it was`,
        );
      }
    }
  }
  return findings;
}

/** Replan rule: the revision's tasks must differ from the previous plan's. */
export function replanNotNoopRule(plan: Plan, previous: Plan): Finding[] {
  return stable(plan.tasks) === stable(previous.tasks)
    ? ["replan_not_noop: the revision has the same tasks as the previous plan; change what failed"]
    : [];
}

/** Runs every plan rule and returns all findings together. */
export function runPlanRules(context: PlanRuleContext): Finding[] {
  const findings = schemaRule(context.envelope);
  const envelope = context.envelope as ArchitectEnvelope;
  if (findings.length > 0 || envelope.status !== "ok") return findings;
  const plan = envelope.plan;
  const planErrors = schemaErrors(PlanSchema, plan);
  if (planErrors.length > 0) return planErrors.map((e) => `schema: ${e}`);
  const spec = envelope.artifact;
  const header = context.specHeader;
  return [
    ...agentsExistRule(plan, context.catalog),
    ...dependenciesRule(plan),
    ...taskFieldsRule(plan, context.protectedPaths),
    ...coverageFindings(context.requirements, plan.coverage, plan.tasks),
    ...deferredNoneRule(spec),
    ...validationSectionRule(spec),
    ...noOwnPlanBlockRule(spec),
    ...(header
      ? writtenSpecFindings(composeSpec({ artifact: spec, ...header, plan }), plan, header)
      : []),
    ...validationTaskRule(plan, context.catalog, context.completed),
    ...commitMessageRule(envelope),
    ...followUpsRule(plan, context.followUpLimit),
    ...specFileRule(plan, spec, context.specFileName),
  ];
}
