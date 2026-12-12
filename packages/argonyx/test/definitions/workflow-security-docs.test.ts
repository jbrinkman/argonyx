import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WORKFLOW_RULE_IDS } from "../../src/definitions/workflow-security.js";

const PAGE_URL = new URL("../../../../docs/workflow-security.md", import.meta.url);
const page = readFileSync(PAGE_URL, "utf8");

/** Rule ids that the page does not mention. Empty when every registered id is documented. */
function missingRuleIds(text: string, ids: readonly string[]): string[] {
  return ids.filter((id) => !text.includes(id));
}

/** Sections of the page that do not name a rule and lack a Rationale or a Fix. */
function ruleSectionsMissingParts(text: string, ids: readonly string[]): string[] {
  const sections = text.split("\n### ").slice(1);
  return ids.filter((id) => {
    const section = sections.find((s) => s.startsWith(`\`${id}\``));
    return section === undefined || !section.includes("Rationale") || !section.includes("Fix");
  });
}

const BANNED = new RegExp(["e", "val"].join(""), "i");

describe("workflow security docs page", () => {
  it("names every registered rule id", () => {
    expect(missingRuleIds(page, WORKFLOW_RULE_IDS)).toEqual([]);
  });

  it("fails the check when a registered rule id is missing from the page", () => {
    const withoutOne = page.replaceAll("run_input_as_named_input", "removed");
    expect(missingRuleIds(withoutOne, WORKFLOW_RULE_IDS)).toEqual(["run_input_as_named_input"]);
  });

  it("gives each rule a rationale and a fix", () => {
    expect(ruleSectionsMissingParts(page, WORKFLOW_RULE_IDS)).toEqual([]);
  });

  it("states that this is configuration validation", () => {
    expect(page).toMatch(/configuration validation/i);
  });

  it("does not use the banned word anywhere, case-insensitively", () => {
    expect(page).not.toMatch(BANNED);
  });
});
