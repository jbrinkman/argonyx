import { expect, test } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { fakePathEnv } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";

test("watch is registered with a --once option", () => {
  const program = buildProgram(() => {}, {
    git: new FakeGit(),
    pathEnv: fakePathEnv("/argonyx-fake"),
  });
  const watch = program.commands.find((c) => c.name() === "watch");
  expect(watch).toBeDefined();
  expect(watch?.options.map((o) => o.long)).toContain("--once");
});
