import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, test } from "vitest";
import { packageVersion } from "../src/cli/main.js";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = join(packageDir, "..", "..");

beforeAll(() => {
  // The real entry runs the built output, so build first (incremental, fast when up to date).
  const tsc = join(
    dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
    "bin",
    "tsc",
  );
  execFileSync(
    process.execPath,
    [
      tsc,
      "-b",
      join(repoRoot, "packages", "subagents", "tsconfig.build.json"),
      join(packageDir, "tsconfig.build.json"),
    ],
    { stdio: "inherit" },
  );
}, 120_000);

test("bin/argonyx.js version prints the package version from the built output", () => {
  const out = execFileSync(process.execPath, [join(packageDir, "bin", "argonyx.js"), "version"], {
    encoding: "utf8",
  });
  expect(out.trim()).toBe(packageVersion());
});
