import { expect, test } from "vitest";
import { updateProjectCap } from "../../src/watcher/caps.js";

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
