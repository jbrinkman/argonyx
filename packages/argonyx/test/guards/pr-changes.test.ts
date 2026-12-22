import { expect, test } from "vitest";
import { KNOWN_GUARDS } from "../../src/definitions/known-names.js";
import { prChangesGuard } from "../../src/guards/pr-changes.js";
import { createGuardRegistry } from "../../src/guards/registry.js";
import { fakeMachine } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { commitAll, write } from "../support/fake-repo-fixture.js";
import { guardRig } from "./support.js";

test("[pr-changes] addInputs holds exactly changed_files: the sorted tracked and untracked paths, one per line", async () => {
  const rig = guardRig({}, { "a.txt": "a\n", "b.txt": "b\n" });
  write(rig.repo.dir, "b.txt", "b2\n");
  await commitAll(rig.repo.git, rig.repo.dir, "fix: b");
  write(rig.repo.dir, "a.txt", "a2\n");
  write(rig.repo.dir, "u.txt", "u\n");
  write(rig.repo.dir, "ignored/x", "x");
  const input = await rig.input({ phase: "pre" });
  const v = await prChangesGuard(rig.repo.git).evaluate(input);
  expect(v.outcome).toBe("pass");
  expect(v.addInputs).toEqual({ changed_files: "a.txt\nb.txt\nu.txt" });
  expect(Object.keys(v.addInputs ?? {})).toEqual(["changed_files"]);
});

test("[pr-changes] with no changes the guard passes with an empty changed_files", async () => {
  const rig = guardRig({}, { "a.txt": "a\n" });
  const input = await rig.input({ phase: "pre" });
  const v = await prChangesGuard(rig.repo.git).evaluate(input);
  expect(v.outcome).toBe("pass");
  expect(v.addInputs).toEqual({ changed_files: "" });
});

test("[pr-changes] the registry resolves pr_changes and KNOWN_GUARDS contains it", () => {
  const registry = createGuardRegistry({ git: new FakeGit(), machine: fakeMachine() });
  expect(registry.resolve("pr_changes")?.name).toBe("pr_changes");
  expect(KNOWN_GUARDS.has("pr_changes")).toBe(true);
});
