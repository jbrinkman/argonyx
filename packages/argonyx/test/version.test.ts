import { expect, test } from "vitest";
import { buildProgram, packageVersion } from "../src/cli/main.js";

test("version command prints the package version", async () => {
  const lines: string[] = [];
  await buildProgram((line) => lines.push(line)).parseAsync(["node", "argonyx", "version"]);
  expect(lines).toEqual([packageVersion()]);
  expect(packageVersion()).toMatch(/^\d+\.\d+\.\d+/);
});
