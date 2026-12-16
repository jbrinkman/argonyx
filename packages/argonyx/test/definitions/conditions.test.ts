import { describe, expect, it } from "vitest";
import { evaluateCondition, parseCondition } from "../../src/definitions/conditions.js";

function ast(text: string) {
  const parsed = parseCondition(text);
  if (!parsed.ok) throw new Error(`expected parse: ${parsed.error}`);
  return parsed.value;
}

describe("conditions (spec 04 D8)", () => {
  it("parses the single supported form", () => {
    expect(ast("${{ steps.qa.result.status == 'pass' }}")).toEqual({
      step: "qa",
      field: "status",
      op: "==",
      literal: "pass",
    });
  });

  it("evaluates equality and inequality over string, boolean, and number literals", () => {
    const results = { qa: { status: "pass", clean: true, count: 3 } };
    expect(evaluateCondition(ast("${{ steps.qa.result.status == 'pass' }}"), results)).toBe(true);
    expect(evaluateCondition(ast("${{ steps.qa.result.status != 'pass' }}"), results)).toBe(false);
    expect(evaluateCondition(ast("${{ steps.qa.result.clean == true }}"), results)).toBe(true);
    expect(evaluateCondition(ast("${{ steps.qa.result.clean != false }}"), results)).toBe(true);
    expect(evaluateCondition(ast("${{ steps.qa.result.count == 3 }}"), results)).toBe(true);
    expect(evaluateCondition(ast("${{ steps.qa.result.count != 4 }}"), results)).toBe(true);
    expect(
      evaluateCondition(ast("${{ steps.qa.result.count == -1.5 }}"), { qa: { count: -1.5 } }),
    ).toBe(true);
  });

  it("yields false for both operators when the step has no result, such as a skipped step (review)", () => {
    expect(evaluateCondition(ast("${{ steps.qa.result.status == 'pass' }}"), {})).toBe(false);
    expect(evaluateCondition(ast("${{ steps.qa.result.status != 'pass' }}"), {})).toBe(false);
    expect(
      evaluateCondition(ast("${{ steps.qa.result.status != 'pass' }}"), { qa: undefined }),
    ).toBe(false);
  });

  it("does not coerce types: the string '3' is not the number 3", () => {
    expect(
      evaluateCondition(ast("${{ steps.qa.result.count == 3 }}"), { qa: { count: "3" } }),
    ).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["no wrapper", "steps.qa.result.status == 'pass'"],
    ["unsupported operator", "${{ steps.qa.result.status >= 3 }}"],
    ["and expression", "${{ steps.a.result.x == true && steps.b.result.y == true }}"],
    ["not the result path", "${{ steps.qa.artifact == 'x' }}"],
    ["nested field", "${{ steps.qa.result.a.b == 'x' }}"],
    ["double-quoted string", '${{ steps.qa.result.status == "pass" }}'],
    ["bare word literal", "${{ steps.qa.result.status == pass }}"],
    ["missing literal", "${{ steps.qa.result.status == }}"],
    ["function call", "${{ contains(steps.qa.result.status, 'p') }}"],
  ])("returns an error value, not an exception, for %s", (_name, text) => {
    const parsed = parseCondition(text);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.length).toBeGreaterThan(0);
  });
});

describe("condition lists (engine-conditions)", () => {
  // [engine-conditions] an `if` is one condition or a list of conditions; both forms reach the evaluator as a list.
  it("conditionList turns a single condition, a list, or no condition into a list", async () => {
    const { conditionList } = await import("../../src/definitions/conditions.js");
    expect(conditionList("${{ steps.a.result.x == true }}")).toEqual([
      "${{ steps.a.result.x == true }}",
    ]);
    expect(
      conditionList(["${{ steps.a.result.x == true }}", "${{ steps.b.result.y == 'z' }}"]),
    ).toEqual(["${{ steps.a.result.x == true }}", "${{ steps.b.result.y == 'z' }}"]);
    expect(conditionList(undefined)).toEqual([]);
  });
});
