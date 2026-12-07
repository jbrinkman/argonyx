import { expect, test } from "vitest";
import { slugify } from "../../src/runs/slug.js";

test("[slug] lowercase ASCII kebab-case with non-alphanumerics collapsed", () => {
  expect(slugify("Add the Export Button!")).toBe("add-the-export-button");
  expect(slugify("  --Fix: a__b   c--  ")).toBe("fix-a-b-c");
});

test("[slug] at most 40 characters and trimmed of a trailing dash", () => {
  const slug = slugify(`${"a".repeat(39)} bbbbbb`);
  expect(slug.length).toBeLessThanOrEqual(40);
  expect(slug.endsWith("-")).toBe(false);
  expect(slugify("x".repeat(100))).toHaveLength(40);
});

test("[slug] never empty: falls back to issue", () => {
  expect(slugify("")).toBe("issue");
  expect(slugify("!!! ???")).toBe("issue");
  expect(slugify("日本語")).toBe("issue");
});
