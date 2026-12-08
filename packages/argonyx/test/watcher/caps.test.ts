import { expect, test } from "vitest";
import { effectiveProjectCap, updateProjectCap } from "../../src/watcher/caps.js";

test("a project's cap follows its settings: set, changed, and removed", () => {
  const caps = new Map<string, number>();
  updateProjectCap(caps, "p1", 1);
  expect(caps.get("p1")).toBe(1);
  updateProjectCap(caps, "p1", 3);
  expect(caps.get("p1")).toBe(3);
  // A later commit removes the override: the old value must not linger until a restart.
  updateProjectCap(caps, "p1", undefined);
  expect(caps.has("p1")).toBe(false);
});

test("one project's cap never touches another's", () => {
  const caps = new Map<string, number>();
  updateProjectCap(caps, "p1", 1);
  updateProjectCap(caps, "p2", undefined);
  expect(caps.get("p1")).toBe(1);
});

test("a project may lower its cap but never raise it above the user's per-project cap", () => {
  const caps = new Map<string, number>();
  // User per-project 1, project asks for 5: the user's value wins.
  updateProjectCap(caps, "p1", 5);
  expect(effectiveProjectCap(caps, "p1", 1)).toBe(1);
  // User 4, project lowers to 1.
  updateProjectCap(caps, "p2", 1);
  expect(effectiveProjectCap(caps, "p2", 4)).toBe(1);
  // No override: the user's value.
  expect(effectiveProjectCap(caps, "p3", 4)).toBe(4);
});
