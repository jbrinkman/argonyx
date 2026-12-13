import { expect, test } from "vitest";
import { extractRequirements } from "../../src/plan/coverage.js";
import {
  completedTasksPreservedRule,
  type PlanRuleContext,
  replanNotNoopRule,
  runPlanRules,
  specFileRule,
  writtenSpecFindings,
} from "../../src/plan/rules.js";
import { composeSpec } from "../../src/plan/spec-file.js";
import { GOOD_ISSUE } from "../issues/fixtures.js";
import { CATALOG, COVERAGE, envelope, plan, SPEC } from "./fixtures.js";

const requirements = extractRequirements(GOOD_ISSUE);
const SPEC_FILE = "issue-arg-1-x.md";
const run = (env: unknown, extra: Partial<PlanRuleContext> = {}) =>
  runPlanRules({
    envelope: env,
    catalog: CATALOG,
    requirements,
    protectedPaths: [".github/**"],
    followUpLimit: 2,
    specFileName: SPEC_FILE,
    ...extra,
  });
const has = (findings: string[], rule: string) => findings.some((f) => f.startsWith(`${rule}:`));

test("[plan-rules] a valid plan passes every rule", () => {
  expect(run(envelope())).toEqual([]);
});

test("[plan-rules] schema: an invalid envelope fails", () => {
  expect(has(run({ status: "ok" }), "schema")).toBe(true);
});

test("[plan-rules] agents_exist: an agent outside the catalog fails", () => {
  const p = plan();
  p.tasks[0] = { ...p.tasks[0], agent: "ghost" } as never;
  expect(has(run(envelope({ plan: p })), "agents_exist")).toBe(true);
});

test("[plan-rules] dependencies: unknown dependency, duplicate id, and a cycle fail", () => {
  const unknown = plan();
  (unknown.tasks[1] as { dependencies: string[] }).dependencies = ["nope"];
  expect(has(run(envelope({ plan: unknown })), "dependencies")).toBe(true);

  const dup = plan();
  (dup.tasks[1] as { id: string }).id = "build";
  expect(run(envelope({ plan: dup })).join("\n")).toContain("used 2 times");

  const cycle = plan();
  (cycle.tasks[0] as { dependencies: string[] }).dependencies = ["validate"];
  expect(run(envelope({ plan: cycle })).join("\n")).toContain("cycle");
});

test("[plan-rules] task_fields: a protected path, an absolute path, a drive letter, and .. fail", () => {
  for (const scope of [
    ".github/workflows/ci.yml",
    "/etc/passwd",
    "C:\\x",
    "../outside",
    ".github/**",
  ]) {
    const p = plan();
    (p.tasks[0] as { scope: string[] }).scope = [scope];
    expect(has(run(envelope({ plan: p })), "task_fields"), scope).toBe(true);
  }
  const ok = plan();
  (ok.tasks[0] as { scope: string[] }).scope = ["src/**", "docs/a.md"];
  expect(has(run(envelope({ plan: ok })), "task_fields")).toBe(false);
});

test("[plan-rules] task_fields: a task without criteria or scope fails the schema", () => {
  const p = plan();
  (p.tasks[0] as { scope: string[] }).scope = [];
  expect(run(envelope({ plan: p })).length).toBeGreaterThan(0);
});

test("[plan-rules] scope_coverage: missing, duplicated, unknown ids, and empty or unknown tasks fail naming the id", () => {
  const missing = plan({ coverage: COVERAGE.filter((c) => c.requirement_id !== "AC2") });
  expect(run(envelope({ plan: missing })).join("\n")).toContain("AC2 is not covered");

  const dup = plan({ coverage: [...COVERAGE, COVERAGE[0]] });
  expect(run(envelope({ plan: dup })).join("\n")).toContain("AC1 appears in 2");

  const unknown = plan({ coverage: [...COVERAGE, { ...COVERAGE[0], requirement_id: "AC9" }] });
  expect(run(envelope({ plan: unknown })).join("\n")).toContain("AC9 is not a requirement id");

  const badTask = plan({
    coverage: COVERAGE.map((c) => (c.requirement_id === "SC1" ? { ...c, tasks: ["ghost"] } : c)),
  });
  expect(run(envelope({ plan: badTask })).join("\n")).toContain("SC1 names no task");

  const noTasks = plan({
    coverage: COVERAGE.map((c) => (c.requirement_id === "SC2" ? { ...c, tasks: [] } : c)),
  });
  expect(run(envelope({ plan: noTasks })).length).toBeGreaterThan(0);
});

test("[plan-rules] scope_coverage: a wrong or paraphrased requirement text does not fail it", () => {
  const p = plan({
    coverage: COVERAGE.map((c) => ({ ...c, requirement: "something entirely different" })),
  });
  expect(has(run(envelope({ plan: p })), "scope_coverage")).toBe(false);
});

test("[plan-rules] extractRequirements assigns AC, SC, and CN ids in document order", () => {
  expect(requirements).toEqual([
    { id: "AC1", text: "Clicking Export downloads a file named report.csv" },
    { id: "AC2", text: "The file has one row per record and a header row" },
    { id: "SC1", text: "Export button on the report page" },
    { id: "SC2", text: "CSV writer in `src/report/csv.ts` (new)" },
    { id: "CN1", text: "Use the existing `csv-writer` dependency" },
  ]);
});

test("[plan-rules] deferred_none: anything but none fails; a trailing period and case are allowed", () => {
  expect(
    has(run(envelope({ artifact: SPEC.replace("none\n", "later: caching\n") })), "deferred_none"),
  ).toBe(true);
  expect(has(run(envelope({ artifact: SPEC.replace("none\n", "None.\n") })), "deferred_none")).toBe(
    false,
  );
  expect(
    has(run(envelope({ artifact: SPEC.replace("## Deferred work", "## Other") })), "deferred_none"),
  ).toBe(true);
});

test("[plan-rules] validation_task: a write-capable last task fails, a read-only one passes", () => {
  const p = plan();
  (p.tasks[1] as { agent: string }).agent = "builder";
  expect(has(run(envelope({ plan: p })), "validation_task")).toBe(true);
  expect(has(run(envelope()), "validation_task")).toBe(false);
  // No write-capable task, no validation requirement.
  const readOnly = plan({ tasks: [plan().tasks[1]].map((t) => ({ ...t, dependencies: [] })) });
  expect(has(run(envelope({ plan: readOnly })), "validation_task")).toBe(false);
});

test("[plan-rules] validation_task checks the last task in the order execute_plan really runs", () => {
  // Execution picks the first ready task in plan order: validate, prepare, build. The last task is
  // write-capable, even though a depth-first walk would end on the read-only validate.
  const [build, validate] = plan().tasks as [
    ReturnType<typeof plan>["tasks"][number],
    ReturnType<typeof plan>["tasks"][number],
  ];
  const tasks = [
    { ...build, dependencies: ["prepare"] },
    { ...validate, dependencies: [] },
    { ...build, id: "prepare", dependencies: [] },
  ];
  expect(has(run(envelope({ plan: plan({ tasks }) })), "validation_task")).toBe(true);
});

test("[replan] validation_task checks the last task that will run, not a completed one", () => {
  const [build, validate] = plan().tasks as [
    ReturnType<typeof plan>["tasks"][number],
    ReturnType<typeof plan>["tasks"][number],
  ];
  const z = { ...build, id: "z", dependencies: [] as string[] };
  const v = { ...validate, id: "v", dependencies: ["z"] };
  const b = { ...build, id: "b", dependencies: [] as string[] };
  // z and v are done; the revision leaves only the code-changing b to run, and nothing after it.
  const done = new Set(["z", "v"]);
  const rejected = run(envelope({ plan: plan({ tasks: [v, b, z] }) }), { completed: done });
  expect(has(rejected, "validation_task")).toBe(true);
  // An unfinished validator that runs last is fine.
  const v2 = { ...validate, id: "v2", dependencies: ["b"] };
  const accepted = run(envelope({ plan: plan({ tasks: [z, b, v2] }) }), {
    completed: new Set(["z"]),
  });
  expect(has(accepted, "validation_task")).toBe(false);
  // Nothing left to run means nothing to validate.
  const none = run(envelope({ plan: plan({ tasks: [z, v] }) }), { completed: new Set(["z", "v"]) });
  expect(has(none, "validation_task")).toBe(false);
});

test("[plan-rules] commit_message: missing or non-conventional fails", () => {
  expect(has(run(envelope({ commit_message: undefined })), "commit_message")).toBe(true);
  expect(has(run(envelope({ commit_message: "Added a spec" })), "commit_message")).toBe(true);
});

const followUp = (key: string, deps = "none") => ({
  key,
  title: `Follow up ${key}`,
  epic: "mvp",
  body: GOOD_ISSUE.replace("Dependencies: none", `Dependencies: ${deps}`),
});

test("[plan-rules] follow_ups: over the limit, duplicate keys, and a later-key placeholder fail", () => {
  const over = plan({ follow_ups: [followUp("a"), followUp("b"), followUp("c")] });
  expect(run(envelope({ plan: over })).join("\n")).toContain("over the limit of 2");

  const dup = plan({ follow_ups: [followUp("a"), followUp("a")] });
  expect(run(envelope({ plan: dup })).join("\n")).toContain("key a is used more than once");

  const later = plan({ follow_ups: [followUp("a", "#{b}"), followUp("b")] });
  expect(run(envelope({ plan: later })).join("\n")).toContain("not an earlier follow-up key");

  const good = plan({ follow_ups: [followUp("a"), followUp("b", "#{a}")] });
  expect(has(run(envelope({ plan: good })), "follow_ups")).toBe(false);
});

test("[plan-rules] follow_ups: an invalid body and an empty epic fail", () => {
  const bad = plan({ follow_ups: [{ ...followUp("a"), body: "# t\n" }] });
  expect(run(envelope({ plan: bad })).join("\n")).toContain("follow_ups: a:");
  const noEpic = plan({ follow_ups: [{ ...followUp("a"), epic: " " }] });
  expect(run(envelope({ plan: noEpic })).join("\n")).toContain("empty epic");
});

test("[plan-rules] all findings from one plan are reported together", () => {
  const p = plan({ coverage: [] });
  (p.tasks[0] as { agent: string }).agent = "ghost";
  const found = run(
    envelope({ plan: p, artifact: SPEC.replace("none\n", "x\n"), commit_message: "bad" }),
  );
  for (const rule of ["agents_exist", "scope_coverage", "deferred_none", "commit_message"]) {
    expect(has(found, rule), rule).toBe(true);
  }
});

test("[plan-rules] a blocked envelope skips the plan rules", () => {
  expect(run({ status: "blocked", risk: "low", summary: "s", questions: ["q"] })).toEqual([]);
});

test("[plan-rules] task_fields: a broad scope overlapping a protected tree fails, a disjoint glob passes", () => {
  const scoped = (scope: string, protectedPaths: string[]) => {
    const p = plan();
    (p.tasks[0] as { scope: string[] }).scope = [scope];
    // The second task must not overlap any protected tree used below.
    (p.tasks[1] as { scope: string[] }).scope = ["tests/validate/**"];
    return has(run(envelope({ plan: p }), { protectedPaths }), "task_fields");
  };
  expect(scoped("src/**", ["src/private/**"])).toBe(true);
  expect(scoped("**", [".github/**"])).toBe(true);
  expect(scoped("*.md", [".github/**"])).toBe(false);
  expect(scoped("docs/**", [".github/**"])).toBe(false);
  expect(scoped(".github/workflows/ci.yml", [".github/**"])).toBe(true);
  expect(scoped("src/report/**", ["src/private/**"])).toBe(false);
});

test("[plan-rules] follow_ups: dependencies are read outside fenced code", () => {
  const fenced = (fenceValue: string, realValue: string) =>
    GOOD_ISSUE.replace("\nDependencies: none\n", `\nDependencies: ${realValue}\n`).replace(
      "The report page is `src/report/page.ts`.",
      `The report page is \`src/report/page.ts\`.\n\n\`\`\`\nDependencies: ${fenceValue}\n\`\`\``,
    );
  const withBody = (body: string) =>
    plan({
      follow_ups: [
        { key: "a", title: "A", epic: "mvp", body },
        { key: "b", title: "B", epic: "mvp", body: GOOD_ISSUE },
      ],
    });
  // A fenced example must not hide the real reference to a later key.
  expect(run(envelope({ plan: withBody(fenced("none", "#{b}")) })).join("\n")).toContain(
    "not an earlier follow-up key",
  );
  // A fenced placeholder must not be mistaken for the real line.
  expect(has(run(envelope({ plan: withBody(fenced("#{zz}", "none")) })), "follow_ups")).toBe(false);
});

test("[plan-rules] task_fields: a bracket class is sampled with a character it contains", () => {
  const scoped = (scope: string, protectedPaths: string[]) => {
    const p = plan();
    (p.tasks[0] as { scope: string[] }).scope = [scope];
    (p.tasks[1] as { scope: string[] }).scope = ["tests/validate/**"];
    return has(run(envelope({ plan: p }), { protectedPaths }), "task_fields");
  };
  // Disjoint: the class holds digits only, the protected tree is the letter a.
  expect(scoped("src/[0-9]/**", ["src/a/**"])).toBe(false);
  // Overlapping: a digit directory is inside both.
  expect(scoped("src/**", ["src/[0-9]/**"])).toBe(true);
  expect(scoped("src/[0-9]/**", ["src/5/**"])).toBe(true);
  // A negated class never samples a character it excludes.
  expect(scoped("src/[^a]/**", ["src/a/**"])).toBe(false);
  expect(scoped("src/[^a]/**", ["src/b/**"])).toBe(true);
});

const base = plan();
const task = (id: string) => base.tasks.find((x) => x.id === id) as (typeof base.tasks)[number];

test("[replan] completed_tasks_preserved passes when every completed task is identical in the revision", () => {
  const revised = plan({ tasks: [task("build"), { ...task("validate"), description: "new" }] });
  expect(completedTasksPreservedRule(revised, [task("build")])).toEqual([]);
});

test("[replan] completed_tasks_preserved rejects a revision that drops a completed task", () => {
  const revised = plan({ tasks: [task("validate")] });
  expect(completedTasksPreservedRule(revised, [task("build")])).toEqual([
    expect.stringContaining("completed_tasks_preserved: completed task build"),
  ]);
});

test.each([
  ["agent", { agent: "validator" }],
  ["description", { description: "something else" }],
  ["dependencies", { dependencies: ["validate"] }],
  ["acceptance_criteria", { acceptance_criteria: ["other"] }],
  ["scope", { scope: ["docs/**"] }],
])("[replan] completed_tasks_preserved rejects a changed %s", (field, change) => {
  const revised = plan({ tasks: [{ ...task("build"), ...change }, task("validate")] });
  const findings = completedTasksPreservedRule(revised, [task("build")]);
  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain(field);
});

test("[replan] replan_not_noop rejects a revision whose tasks equal the previous plan's, however keys are ordered", () => {
  const reordered = {
    ...base,
    tasks: base.tasks.map((x) => Object.fromEntries(Object.entries(x).reverse())),
  } as typeof base;
  expect(replanNotNoopRule(reordered, base)).toEqual([expect.stringContaining("replan_not_noop")]);
});

test("[replan] replan_not_noop accepts a revision that differs", () => {
  const revised = plan({ tasks: [task("build"), { ...task("validate"), description: "new" }] });
  expect(replanNotNoopRule(revised, base)).toEqual([]);
});

// ---- spec structure ----

const HEADER = { issueKey: "arg-1", projectId: "proj-1", projectAlias: "arg" };
const structure = (findings: string[]) => findings.filter((f) => f.startsWith("spec_structure:"));

test("[spec-structure] a spec without a ## Validation section fails with a finding naming it", () => {
  const found = run(envelope({ artifact: SPEC.replace("## Validation", "## Checks") }), {
    specHeader: HEADER,
  });
  expect(structure(found)).toHaveLength(1);
  expect(structure(found)[0]).toContain("## Validation");
});

test("[spec-structure] an empty ## Validation section fails", () => {
  const found = run(envelope({ artifact: SPEC.replace("- Run `pnpm test`", "") }), {
    specHeader: HEADER,
  });
  expect(structure(found)[0]).toContain("## Validation");
});

test("[spec-structure] a ## Validation heading inside a fenced example does not count as the section", () => {
  const fenced = SPEC.replace(
    "## Validation\n\n- Run `pnpm test`\n",
    "## Checks\n\n- Run `pnpm test`\n",
  ).replace("## Tasks", "## Design\n\n```md\n## Validation\n\n- example\n```\n\n## Tasks");
  const found = run(envelope({ artifact: fenced }), { specHeader: HEADER });
  expect(structure(found)).toHaveLength(1);
  expect(structure(found)[0]).toContain("## Validation");
});

test("[spec-structure] a fenced block with ## lines inside the real ## Validation section still counts", () => {
  const spec = SPEC.replace("- Run `pnpm test`", "```sh\n## not a heading\npnpm test\n```");
  expect(structure(run(envelope({ artifact: spec }), { specHeader: HEADER }))).toEqual([]);
});

test("[spec-structure] an artifact that already holds an argonyx-plan block fails", () => {
  const own = `${SPEC}\n\`\`\`argonyx-plan\nsummary: unvalidated\n\`\`\`\n`;
  const found = run(envelope({ artifact: own }), { specHeader: HEADER });
  expect(structure(found)).toEqual([expect.stringContaining("argonyx-plan")]);
  // The same rule applies without the engine's header, so a bare artifact check also catches it.
  expect(structure(run(envelope({ artifact: own })))).toEqual([
    expect.stringContaining("argonyx-plan"),
  ]);
});

test("[spec-structure] a spec with Validation, header and plan block passes", () => {
  expect(structure(run(envelope(), { specHeader: HEADER }))).toEqual([]);
  expect(structure(run(envelope()))).toEqual([]);
});

test("[spec-structure] the written form lacking the header fails", () => {
  const written = composeSpec({ artifact: SPEC, ...HEADER, plan: plan() });
  expect(writtenSpecFindings(written, plan(), HEADER)).toEqual([]);
  const noHeader = written.replace(/^Issue: .*\n/, "");
  expect(writtenSpecFindings(noHeader, plan(), HEADER)).toEqual([
    expect.stringContaining("spec_structure: the written spec does not start with the header"),
  ]);
});

test("[spec-structure] the written form lacking a plan block fails", () => {
  const written = composeSpec({ artifact: SPEC, ...HEADER, plan: plan() });
  const noBlock = written.slice(0, written.indexOf("```argonyx-plan"));
  expect(writtenSpecFindings(noBlock, plan(), HEADER)).toEqual([
    expect.stringContaining("spec_structure: the written spec has no argonyx-plan block"),
  ]);
});

test("[spec-structure] a plan block that differs from the validated plan fails", () => {
  const written = composeSpec({
    artifact: SPEC,
    ...HEADER,
    plan: plan({ summary: "another plan" }),
  });
  expect(writtenSpecFindings(written, plan(), HEADER)).toEqual([
    expect.stringContaining("spec_structure: the plan block does not equal the validated plan"),
  ]);
});

test("[plan-rules] spec_file: a task scope naming another spec file fails", () => {
  const p = plan();
  p.tasks[0] = { ...p.tasks[0], scope: [`.argonyx/spec/issue-arg-1-other.md`] } as never;
  const findings = specFileRule(p, SPEC, SPEC_FILE);
  expect(Array.isArray(findings)).toBe(true);
  expect(
    findings.some((f) => f.startsWith("spec_file:") && f.includes("issue-arg-1-other.md")),
  ).toBe(true);
  expect(has(run(envelope({ plan: p })), "spec_file")).toBe(true);
});

test("[plan-rules] spec_file: an artifact naming another spec file fails", () => {
  const artifact = `${SPEC}\nWrite the spec to .argonyx/spec/issue-arg-1-other.md\n`;
  const findings = specFileRule(plan(), artifact, SPEC_FILE);
  expect(
    findings.some((f) => f.startsWith("spec_file:") && f.includes("issue-arg-1-other.md")),
  ).toBe(true);
  expect(has(run(envelope({ artifact })), "spec_file")).toBe(true);
});

test("[plan-rules] spec_file: the engine's own spec path in scope and artifact gives no finding", () => {
  const p = plan();
  p.tasks[0] = { ...p.tasks[0], scope: [`.argonyx/spec/${SPEC_FILE}`] } as never;
  const artifact = `${SPEC}\nSpec file: .argonyx/spec/${SPEC_FILE}\n`;
  const findings = specFileRule(p, artifact, SPEC_FILE);
  expect(findings.filter((f) => f.startsWith("spec_file:"))).toEqual([]);
  expect(has(run(envelope({ plan: p, artifact })), "spec_file")).toBe(false);
});

test("[plan-rules] spec_file: the engine's own spec file followed by Markdown punctuation gives no finding", () => {
  const forms = [
    `Write .argonyx/spec/${SPEC_FILE}.`,
    `Write .argonyx/spec/${SPEC_FILE}: done`,
    `See [the spec](.argonyx/spec/${SPEC_FILE}#design) for details`,
    `See [the spec](.argonyx/spec/${SPEC_FILE}?plain=1)`,
    `Write **.argonyx/spec/${SPEC_FILE}** first`,
    `Write <.argonyx/spec/${SPEC_FILE}>`,
    `Files: .argonyx/spec/${SPEC_FILE}; others`,
  ];
  for (const form of forms) {
    const findings = specFileRule(plan(), `${SPEC}\n${form}\n`, SPEC_FILE);
    expect(findings, form).toEqual([]);
  }
});

test("[plan-rules] spec_file: another spec file followed by a period is named without the period", () => {
  const findings = specFileRule(
    plan(),
    `${SPEC}\nWrite .argonyx/spec/issue-arg-1-other.md.\n`,
    SPEC_FILE,
  );
  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain("names .argonyx/spec/issue-arg-1-other.md,");
});

test("[plan-rules] spec_file: the rule returns findings and does not throw on odd input", () => {
  const p = plan();
  p.tasks[0] = { ...p.tasks[0], scope: ["`.argonyx\\\\spec\\\\issue-arg-1-other.md`"] } as never;
  expect(() => specFileRule(p, "", SPEC_FILE)).not.toThrow();
  expect(Array.isArray(specFileRule(p, "", SPEC_FILE))).toBe(true);
});
