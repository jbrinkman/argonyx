import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = join(packageDir, "..", "..");
const ALLOWED = [/^@earendil-works\//];

/** Dependency names that are not Pi SDK packages. */
function foreignDependencies(dependencies: Record<string, string> | undefined): string[] {
  return Object.keys(dependencies ?? {}).filter((n) => !ALLOWED.some((re) => re.test(n)));
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => join(e.parentPath, e.name));
}

test("[boundary-and-docs] the dependency check flags anything outside the Pi SDK packages", () => {
  expect(foreignDependencies({ "@earendil-works/pi-ai": "1.7.0" })).toEqual([]);
  expect(foreignDependencies({ pino: "9.0.0" })).toEqual(["pino"]);
  expect(foreignDependencies({ typebox: "1.0.0" })).toEqual(["typebox"]);
  expect(foreignDependencies({ "@argonyx/argonyx": "workspace:*" })).toEqual(["@argonyx/argonyx"]);
});

test("[boundary-and-docs] package.json dependencies are only the Pi SDK packages", () => {
  const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  expect(foreignDependencies(pkg.dependencies)).toEqual([]);
});

test("[boundary-and-docs] Pi packages are pinned to an exact version", () => {
  const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
    expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
  }
});

test("[boundary-and-docs] Biome fails an import of pino or @argonyx/argonyx in this package", () => {
  // Biome's stdin mode reports no lint diagnostics, so lint real files, one run for all probes.
  // `.mts` keeps the probes out of the other tests' `.ts` scans, and the directory sits under
  // the package so its restricted-imports override applies.
  const RULE = "noRestrictedImports";
  const outside = ["..", "..", "argonyx", "src", "x.js"].join("/");
  const probes: Record<string, string> = {
    "pino.mts": 'import pino from "pino";\nexport default pino;\n',
    "argonyx.mts": 'import x from "@argonyx/argonyx";\nexport default x;\n',
    "outside.mts": `import x from "${outside}";\nexport default x;\n`,
    "clean.mts": 'import { join } from "node:path";\nexport default join;\n',
  };
  const dir = mkdtempSync(join(packageDir, ".biome-probe-"));
  try {
    for (const [name, code] of Object.entries(probes)) writeFileSync(join(dir, name), code);
    const run = spawnSync("pnpm", ["exec", "biome", "lint", "--max-diagnostics=50", dir], {
      cwd: repoRoot,
      encoding: "utf8",
      // On Windows `pnpm` is a .cmd shim that spawn can only run through a shell.
      shell: process.platform === "win32",
    });
    const report = `${run.stdout}${run.stderr}`;
    const flagged = (name: string) =>
      report.split(/\n(?=\S.*━━)/).some((block) => block.includes(name) && block.includes(RULE));
    expect(flagged("pino.mts")).toBe(true);
    expect(flagged("argonyx.mts")).toBe(true);
    expect(flagged("outside.mts")).toBe(true);
    expect(flagged("clean.mts")).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("[types] no source file imports pino or @argonyx/argonyx", () => {
  const offenders = sources(join(packageDir, "src")).filter((f) =>
    /from\s+["'](pino|@argonyx\/argonyx)(\/[^"']*)?["']/.test(readFileSync(f, "utf8")),
  );
  expect(offenders).toEqual([]);
});

test("[types] the public API declares no any", () => {
  for (const file of ["src/types.ts", "src/index.ts"]) {
    const code = readFileSync(join(packageDir, file), "utf8");
    expect(code, file).not.toMatch(/(:|<|\bas|\|)\s*any\b|\bany\[\]/);
  }
});
