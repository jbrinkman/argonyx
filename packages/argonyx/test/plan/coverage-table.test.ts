import { expect, test } from "vitest";
import { extractRequirements } from "../../src/plan/coverage.js";
import { renderCoverageTable, withCoverageTable } from "../../src/plan/coverage-table.js";
import { type PlanRuleContext, runPlanRules } from "../../src/plan/rules.js";
import { GOOD_ISSUE } from "../issues/fixtures.js";
import { CATALOG, COVERAGE, envelope, plan, SPEC } from "./fixtures.js";

const requirements = extractRequirements(GOOD_ISSUE);
const run = (env: unknown, extra: Partial<PlanRuleContext> = {}) =>
  runPlanRules({
    envelope: env,
    catalog: CATALOG,
    requirements,
    protectedPaths: [".github/**"],
    followUpLimit: 2,
    specFileName: "issue-arg-1-x.md",
    ...extra,
  });

/** The body rows of the Scope Coverage table in a spec, header and separator excluded. */
function scopeRows(spec: string): string[] {
  const lines = spec.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^## +Scope Coverage\s*$/i.test(l));
  if (start < 0) return [];
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line)) break;
    if (line.trim().startsWith("|")) body.push(line.trim());
  }
  return body.slice(2);
}

const variants: Record<string, string> = {
  "a missing table": SPEC.replace(/## Scope Coverage[\s\S]*?(?=## Deferred work)/, ""),
  "a table with a row missing": SPEC.replace("| CN1 | Use csv-writer | build |\n", ""),
  "a table with an extra row": SPEC.replace(
    "| CN1 | Use csv-writer | build |",
    "| CN1 | Use csv-writer | build |\n| AC9 | Extra | build |",
  ),
  "a table with a duplicate row": SPEC.replace(
    "| AC2 | One row per record | build |",
    "| AC1 | One row per record | build |",
  ),
  "a table citing a different task": SPEC.replace(
    "| AC1 | Export downloads report.csv | build |",
    "| AC1 | Export downloads report.csv | validate |",
  ),
};

test.each(Object.entries(variants))(
  "[coverage-table] AC2: a valid coverage is not rejected for %s in the Scope Coverage table",
  (_name, artifact) => {
    expect(run(envelope({ artifact }))).toEqual([]);
  },
);

test("[coverage-table] AC2: the table rendered from a valid coverage passes every rule", () => {
  const rendered = withCoverageTable(envelope({ artifact: variants["a table with an extra row"] }));
  expect(run(rendered)).toEqual([]);
});

test("[coverage-table] AC3: a missing, repeated, or unknown coverage id is still rejected, naming the id", () => {
  const withTable = (coverage: unknown[]) =>
    withCoverageTable(envelope({ plan: plan({ coverage }) }));
  const missing = run(withTable(COVERAGE.filter((c) => c.requirement_id !== "AC2")));
  expect(missing.join("\n")).toContain("AC2 is not covered");

  const repeated = run(withTable([...COVERAGE, COVERAGE[0]]));
  expect(repeated.join("\n")).toContain("AC1 appears in 2");

  const unknownId = run(withTable([...COVERAGE, { ...COVERAGE[0], requirement_id: "AC9" }]));
  expect(unknownId.join("\n")).toContain("AC9 is not a requirement id");

  const unknownTask = run(
    withTable(
      COVERAGE.map((c) => (c.requirement_id === "SC1" ? { ...c, tasks: ["build", "ghost"] } : c)),
    ),
  );
  expect(unknownTask.join("\n")).toContain("SC1 names unknown task(s): ghost");
});

test("[coverage-table] the rendered table has one row per coverage entry, in coverage order", () => {
  const out = withCoverageTable(envelope({ artifact: variants["a table with a row missing"] }));
  const rows = scopeRows(out.artifact as string);
  expect(rows).toEqual(COVERAGE.map((c) => `| ${c.requirement_id} | ${c.requirement} | build |`));
});

test("[coverage-table] a pipe in a requirement is escaped, a newline becomes a space, and tasks are joined", () => {
  const coverage = COVERAGE.map((c) =>
    c.requirement_id === "CN1"
      ? { ...c, requirement: "Use CSV | writer\nnow", tasks: ["build", "validate"] }
      : c,
  );
  const out = withCoverageTable(envelope({ plan: plan({ coverage }) }));
  expect(scopeRows(out.artifact as string)).toContain(
    "| CN1 | Use CSV \\| writer now | build, validate |",
  );
});

test("[coverage-table] other sections are left exactly as they were", () => {
  const out = withCoverageTable(envelope());
  const before = SPEC.split("## Scope Coverage")[0];
  const after = (out.artifact as string).split("## Scope Coverage")[0];
  expect(after).toBe(before);
  expect(out.artifact as string).toContain(
    "## Deferred work\n\nnone\n\n## Validation\n\n- Run `pnpm test`\n\n## Tasks\n\nbuild, then validate.\n",
  );
});

test("[coverage-table] a missing Scope Coverage section is inserted before Deferred work", () => {
  const noSection = SPEC.replace(/## Scope Coverage[\s\S]*?(?=## Deferred work)/, "");
  const out = withCoverageTable(envelope({ artifact: noSection }));
  expect(out.artifact as string).toMatch(
    /## Scope Coverage\n\n\| # \| Requirement \| Delivered by \|\n\|---\|---\|---\|\n[\s\S]*\n\n## Deferred work/,
  );
  expect(scopeRows(out.artifact as string)).toHaveLength(COVERAGE.length);
});

test("[coverage-table] rendering is idempotent", () => {
  const once = withCoverageTable(envelope({ artifact: variants["a table with an extra row"] }));
  const twice = withCoverageTable(once);
  expect(twice).toEqual(once);
});

test("[coverage-table] a blocked or malformed envelope is returned unchanged", () => {
  const blocked = { status: "blocked", risk: "low", summary: "s", questions: ["q"] };
  expect(withCoverageTable(blocked)).toEqual(blocked);
  const malformed = envelope({ plan: { coverage: "nope" } });
  expect(withCoverageTable(malformed)).toEqual(malformed);
});

const FENCE = "```";
const EXAMPLE = `${FENCE}markdown\n## Scope Coverage\n\n| # | Requirement | Delivered by |\n|---|---|---|\n| X1 | example only | nothing |\n${FENCE}`;

test("[coverage-table] a heading inside a fenced example is not the Scope Coverage section", () => {
  const spec = SPEC.replace("# Spec\n", `# Spec\n\n## Goal\n\nExample:\n\n${EXAMPLE}\n`);
  expect(spec).toContain(EXAMPLE);
  const out = renderCoverageTable(spec, COVERAGE);
  expect(out).toContain(EXAMPLE);
  expect(scopeRows(out.replace(EXAMPLE, ""))).toHaveLength(COVERAGE.length);
  expect(out.split(FENCE).length).toBe(spec.split(FENCE).length);
});

test("[coverage-table] a level-two heading inside a fence does not end the real section early", () => {
  const spec = SPEC.replace(
    "## Deferred work",
    `${FENCE}\n## not a heading\n${FENCE}\n\n## Deferred work`,
  );
  const out = renderCoverageTable(spec, COVERAGE);
  expect(out).not.toContain("not a heading");
  expect(out).toContain("## Deferred work");
});

test("[coverage-table] a heading indented up to three spaces still bounds the section", () => {
  const spec = SPEC.replace(
    "## Deferred work",
    "  ## Design\n\nKeep this design text.\n\n## Deferred work",
  );
  const out = renderCoverageTable(spec, COVERAGE);
  expect(out).toContain("  ## Design\n\nKeep this design text.");
  expect(out).toContain("## Deferred work");
});

test("[coverage-table] an indented Scope Coverage heading is the section", () => {
  const spec = SPEC.replace("## Scope Coverage", "   ## Scope Coverage");
  const out = renderCoverageTable(spec, COVERAGE);
  expect(out.match(/Scope Coverage/g)).toHaveLength(1);
  expect(out.match(/^\| (AC|SC|CN)\d/gm)).toHaveLength(COVERAGE.length);
});
