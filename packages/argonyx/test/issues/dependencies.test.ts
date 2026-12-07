import { expect, test } from "vitest";
import { legacyDependencyHint, parseDependenciesLine } from "../../src/issues/dependencies.js";

const ok = (refs: number[], none = false) => ({ ok: true, none, refs });

test("[dependencies] none, one reference, several references, duplicates collapse", () => {
  expect(parseDependenciesLine("Dependencies: none")).toEqual(ok([], true));
  expect(parseDependenciesLine("Dependencies: #12")).toEqual(ok([12]));
  expect(parseDependenciesLine("Dependencies: #12, #15")).toEqual(ok([12, 15]));
  expect(parseDependenciesLine("Dependencies: #12, #15, #12")).toEqual(ok([12, 15]));
});

test("[dependencies] label is case-insensitive, may be indented, and may sit anywhere", () => {
  expect(parseDependenciesLine("text\n\n  DEPENDENCIES: #3\n\nmore")).toEqual(ok([3]));
  expect(parseDependenciesLine("Dependencies: NONE")).toEqual(ok([], true));
});

test("[dependencies] an absent line means no dependencies", () => {
  expect(parseDependenciesLine("# Title\n\nbody")).toEqual(ok([], true));
});

test("[dependencies] two lines, a bare number, a bullet, a placeholder, and text are rejected", () => {
  expect(parseDependenciesLine("Dependencies: #1\nDependencies: #2")).toMatchObject({
    ok: false,
    reason: "multiple_lines",
  });
  expect(parseDependenciesLine("Dependencies: 88")).toMatchObject({
    ok: false,
    reason: "bad_reference",
  });
  expect(parseDependenciesLine("Dependencies: - #88")).toMatchObject({
    ok: false,
    reason: "bad_reference",
  });
  expect(parseDependenciesLine("Dependencies: #{auth}")).toMatchObject({
    ok: false,
    reason: "unresolved_placeholder",
  });
  expect(parseDependenciesLine("Dependencies: the login work")).toMatchObject({
    ok: false,
    reason: "bad_reference",
  });
});

test("[dependencies] a Dependencies line inside a fenced block is ignored", () => {
  expect(parseDependenciesLine("```\nDependencies: #9\n```")).toEqual(ok([], true));
  expect(parseDependenciesLine("~~~\nDependencies: #9\n~~~")).toEqual(ok([], true));
  // The closing fence is longer than the opener, so it closes.
  expect(parseDependenciesLine("```\nDependencies: #9\n`````\nDependencies: #4")).toEqual(ok([4]));
  // A shorter inner fence does not close.
  expect(parseDependenciesLine("````\n```\nDependencies: #9\n````")).toEqual(ok([], true));
  // An indented fence still opens one.
  expect(parseDependenciesLine("  ```\nDependencies: #9\n  ```")).toEqual(ok([], true));
});

test("[dependencies] the word dependencies in prose never triggers the parser", () => {
  expect(parseDependenciesLine("Dependencies are listed below.")).toEqual(ok([], true));
  expect(parseDependenciesLine("See the dependencies: it is long")).toEqual(ok([], true));
});

test("[dependencies] a legacy phrase with no Dependencies line returns a hint, with one returns nothing", () => {
  expect(legacyDependencyHint("Depends on Issue #7")).toBe("Depends on Issue #7");
  expect(legacyDependencyHint("depends on [issue #7]")).toBe("depends on [issue #7]");
  expect(legacyDependencyHint("Blocked by: #7")).toBe("Blocked by: #7");
  expect(legacyDependencyHint("Blocked by: #7\nDependencies: none")).toBeUndefined();
  expect(legacyDependencyHint("```\nBlocked by: #7\n```")).toBeUndefined();
  expect(legacyDependencyHint("nothing here")).toBeUndefined();
  // Legacy prose is not parsed: it blocks nothing.
  expect(parseDependenciesLine("Depends on Issue #7")).toEqual(ok([], true));
});
