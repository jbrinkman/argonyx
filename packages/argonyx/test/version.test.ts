import { expect, test } from "vitest";
import { buildProgram, packageVersion } from "../src/cli/main.js";
import { fakePathEnv } from "./support/core-deps.js";
import { FakeGit } from "./support/fake-git.js";

test("version command prints the package version", async () => {
  const lines: string[] = [];
  await buildProgram((line) => lines.push(line), {
    git: new FakeGit(),
    pathEnv: fakePathEnv("/argonyx-fake"),
  }).parseAsync(["node", "argonyx", "version"]);
  expect(lines).toEqual([packageVersion()]);
  expect(packageVersion()).toMatch(/^\d+\.\d+\.\d+/);
});
