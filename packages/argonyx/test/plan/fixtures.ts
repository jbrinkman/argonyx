import type { CatalogAgent } from "../../src/plan/rules.js";

export const CATALOG: CatalogAgent[] = [
  { name: "builder", description: "writes code", tools: ["read", "write", "edit", "bash"] },
  { name: "validator", description: "checks work", tools: ["read"] },
];

export const SPEC = `# Spec

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | Export downloads report.csv | build |
| AC2 | One row per record | build |
| SC1 | Export button | build |
| SC2 | CSV writer | build |
| CN1 | Use csv-writer | build |

## Deferred work

none

## Validation

- Run \`pnpm test\`

## Tasks

build, then validate.
`;

/** Coverage whose requirement text is the text the Scope Coverage table in SPEC shows. */
export const COVERAGE = [
  { requirement_id: "AC1", requirement: "Export downloads report.csv" },
  { requirement_id: "AC2", requirement: "One row per record" },
  { requirement_id: "SC1", requirement: "Export button" },
  { requirement_id: "SC2", requirement: "CSV writer" },
  { requirement_id: "CN1", requirement: "Use csv-writer" },
].map((c) => ({ ...c, tasks: ["build"] }));

export function plan(overrides: Record<string, unknown> = {}) {
  return {
    summary: "add export",
    tasks: [
      {
        id: "build",
        agent: "builder",
        description: "implement the export",
        dependencies: [],
        acceptance_criteria: ["export works"],
        scope: ["src/report/**"],
      },
      {
        id: "validate",
        agent: "validator",
        description: "verify",
        dependencies: ["build"],
        acceptance_criteria: ["all pass"],
        scope: ["src/**"],
      },
    ],
    coverage: COVERAGE,
    ...overrides,
  };
}

export function envelope(overrides: Record<string, unknown> = {}) {
  return {
    status: "ok",
    risk: "low",
    summary: "a plan",
    commit_message: "docs: add the export spec",
    plan: plan(),
    artifact: SPEC,
    ...overrides,
  };
}
