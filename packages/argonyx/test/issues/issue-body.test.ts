import { expect, test } from "vitest";
import { validateIssueBody } from "../../src/issues/issue-body.js";
import { GOOD_ISSUE, REPLACE } from "./fixtures.js";

const codes = (body: string, mode: "final" | "followup" | "input" = "final") =>
  validateIssueBody(body, { mode }).findings.map((f) => f.code);

test("[issue-body] a fixture issue in the full structure passes", () => {
  expect(validateIssueBody(GOOD_ISSUE, { mode: "final" })).toEqual({ ok: true, findings: [] });
});

test("[issue-body] rule 1: a title over 70 characters fails", () => {
  const title = `# ${"x".repeat(71)}`;
  const r = validateIssueBody(REPLACE("# Add CSV export to the report page", title), {
    mode: "final",
  });
  expect(r.findings).toEqual([expect.objectContaining({ code: "title_length", line: 1 })]);
});

test("[issue-body] rule 1: a missing title and a second title fail", () => {
  expect(codes(GOOD_ISSUE.replace("# Add CSV export to the report page\n", ""))).toContain("title");
  expect(codes(`${GOOD_ISSUE}\n# Another\n`)).toContain("title");
});

test("[issue-body] rule 2: a missing Context, Problem Statement, Scope part, or criteria section fails", () => {
  expect(
    codes(GOOD_ISSUE.replace("## Context\n\nThe report page is `src/report/page.ts`.\n", "")),
  ).toContain("missing_section");
  expect(codes(GOOD_ISSUE.replace("Users cannot take report data out of the app.", ""))).toContain(
    "empty_section",
  );
  expect(codes(GOOD_ISSUE.replace("### Out of Scope", "### Elsewhere"))).toContain(
    "missing_section",
  );
});

test("[issue-body] rule 2: Out of Scope before In Scope fails", () => {
  const swapped = GOOD_ISSUE.replace("### In Scope", "### TMP")
    .replace("### Out of Scope", "### In Scope")
    .replace("### TMP", "### Out of Scope");
  expect(codes(swapped)).toContain("section_order");
});

test("[issue-body] rule 3: more than 6 In Scope entries and an empty Out of Scope each fail", () => {
  const many = Array.from({ length: 7 }, (_, i) => `- item ${i}`).join("\n");
  expect(
    codes(
      GOOD_ISSUE.replace(
        "- Export button on the report page\n- CSV writer in `src/report/csv.ts` (new)",
        many,
      ),
    ),
  ).toContain("in_scope_size");
  expect(codes(GOOD_ISSUE.replace("- XLSX export\n", ""))).toContain("out_of_scope_empty");
});

test("[issue-body] rule 4: more than 8 criteria and a criterion without Verify each fail", () => {
  const nine = Array.from({ length: 9 }, (_, i) => `${i + 1}. c${i}\n   Verify: v`).join("\n");
  const start = GOOD_ISSUE.indexOf("1. Clicking");
  const end = GOOD_ISSUE.indexOf("## Constraints");
  expect(codes(GOOD_ISSUE.slice(0, start) + nine + "\n\n" + GOOD_ISSUE.slice(end))).toContain(
    "criteria_count",
  );
  const r = validateIssueBody(GOOD_ISSUE.replace("   Verify: open the file and count rows\n", ""), {
    mode: "final",
  });
  expect(r.findings).toEqual([expect.objectContaining({ code: "verify_missing" })]);
});

test("[issue-body] rule 5: a constraint without Verify fails", () => {
  expect(codes(GOOD_ISSUE.replace("  Verify: grep package.json for csv-writer\n", ""))).toEqual([
    "verify_missing",
  ]);
});

test("[issue-body] rule 6: vague terms are flagged only in criteria and only without a digit", () => {
  const vagueAc = GOOD_ISSUE.replace(
    "The file has one row",
    "The export works properly and has one row",
  );
  expect(codes(vagueAc)).toEqual(["vague_term"]);
  const quantified = GOOD_ISSUE.replace(
    "The file has one row",
    "The export is fast, under 2 seconds, with one row",
  );
  expect(codes(quantified)).toEqual([]);
  // The same word in Context is not flagged.
  expect(
    codes(GOOD_ISSUE.replace("The report page is", "The report page is robust and is")),
  ).toEqual([]);
  // Whole words only: "breakfast" is not "fast".
  expect(
    codes(GOOD_ISSUE.replace("The file has one row", "The breakfast file has one row")),
  ).toEqual([]);
});

test("[issue-body] rule 7: placeholders fail in final mode and pass in followup mode", () => {
  const withPlaceholder = GOOD_ISSUE.replace("Dependencies: none", "Dependencies: #{auth}");
  expect(codes(withPlaceholder, "final")).toEqual(["dependencies_unresolved_placeholder"]);
  expect(codes(withPlaceholder, "followup")).toEqual([]);
});

test("[issue-body] rule 7: a missing Dependencies line fails in final and followup but not input mode", () => {
  const without = GOOD_ISSUE.replace("\nDependencies: none\n", "");
  expect(codes(without, "final")).toEqual(["dependencies_missing"]);
  expect(codes(without, "followup")).toEqual(["dependencies_missing"]);
  expect(codes(without, "input")).toEqual([]);
});

test("[issue-body] rule 7: a bare number and two lines fail", () => {
  expect(codes(GOOD_ISSUE.replace("Dependencies: none", "Dependencies: 12"))).toEqual([
    "dependencies_bad_reference",
  ]);
  expect(codes(`${GOOD_ISSUE}Dependencies: #1\n`)).toEqual(["dependencies_multiple_lines"]);
});

test("[issue-body] rule 8: a provenance marker or hash line fails", () => {
  expect(codes(`${GOOD_ISSUE}\n<!-- hash: abc -->\n`)).toContain("provenance_marker");
  expect(codes(`${GOOD_ISSUE}\nsha256: abc\n`)).toContain("provenance_marker");
});

test("[issue-body] content inside fenced code is ignored by every rule", () => {
  const fenced = `${GOOD_ISSUE}\n\`\`\`\n# second title\nsha256: x\nDependencies: 5\n\`\`\`\n`;
  expect(codes(fenced)).toEqual([]);
});

test("[issue-body] findings from one body are all reported together", () => {
  const bad = "# t\n\n## Context\n\nx\n";
  const found = codes(bad);
  expect(found).toEqual(expect.arrayContaining(["missing_section", "dependencies_missing"]));
  expect(found.length).toBeGreaterThan(3);
});

test("[issue-body] a Verify line detached from its criterion by unrelated prose is not accepted", () => {
  const detached = GOOD_ISSUE.replace(
    "2. The file has one row per record and a header row\n   Verify: open the file and count rows",
    "2. The file has one row per record and a header row\n\nUnrelated paragraph\n\n   Verify: open the file and count rows",
  );
  expect(codes(detached)).toEqual(["verify_missing"]);
});

test("[issue-body] a Verify line indented after a blank line still belongs to its criterion", () => {
  const spaced = GOOD_ISSUE.replace(
    "2. The file has one row per record and a header row\n   Verify:",
    "2. The file has one row per record and a header row\n\n   Verify:",
  );
  expect(codes(spaced)).toEqual([]);
});

test("[issue-body] rule 2: Problem Statement after Context fails", () => {
  const swapped = GOOD_ISSUE.replace(
    "## Problem Statement\n\nUsers cannot take report data out of the app.\n\n## Context\n\nThe report page is `src/report/page.ts`.\n",
    "## Context\n\nThe report page is `src/report/page.ts`.\n\n## Problem Statement\n\nUsers cannot take report data out of the app.\n",
  );
  expect(codes(swapped)).toEqual(["section_order"]);
});

test("[issue-body] rule 2: In Scope and Out of Scope under Context instead of Scope fail", () => {
  const moved = GOOD_ISSUE.replace("## Scope\n\n", "## Scope\n\nSee below.\n\n## Context 2\n\n");
  expect(codes(moved)).toEqual(["section_order", "section_order"]);
});

test("[issue-body] rule 6: a digit in the Verify line is not a quantified bound for the criterion", () => {
  const vague = GOOD_ISSUE.replace(
    "The file has one row per record and a header row\n   Verify: open the file and count rows",
    "The export works properly\n   Verify: run test 2",
  );
  expect(codes(vague)).toEqual(["vague_term"]);
  const bounded = GOOD_ISSUE.replace(
    "The file has one row per record and a header row",
    "The export is fast, under 2 seconds",
  );
  expect(codes(bounded)).toEqual([]);
});

test("[issue-body] followup mode keeps the strict list grammar around placeholders", () => {
  const withDeps = (value: string) =>
    GOOD_ISSUE.replace("Dependencies: none", `Dependencies: ${value}`);
  expect(codes(withDeps("#{a},"), "followup")).toEqual(["dependencies_bad_reference"]);
  expect(codes(withDeps("#{a}, none"), "followup")).toEqual(["dependencies_bad_reference"]);
  expect(codes(withDeps("#{a}, #12"), "followup")).toEqual([]);
});
