import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = join(packageDir, "..", "..");
const srcDir = join(packageDir, "src");

/** Veneers over Node, exempt from the child_process restriction only. */
const VENEERS = ["git/node-git.ts", "config/exec.ts", "gates/process.ts"];
/** The logger is exempt from the pino restriction only. */
const LOGGER = "logger.ts";
/** The eleven files the boundary audit names (spec AC3). */
const AUDIT_FILES = [
  "paths.ts",
  "logger.ts",
  "db/open.ts",
  "gates/env.ts",
  "gates/shell.ts",
  "gates/process.ts",
  "config/exec.ts",
  "providers/github/exec.ts",
  "git/node-git.ts",
  "plan/checkpoint.ts",
  "engine/agent-step.ts",
];

/** Ambient machine state and printing that core must not touch. */
const AMBIENT_READS: { token: string; pattern: RegExp }[] = [
  { token: "process.env", pattern: /\bprocess\.env\b/ },
  { token: "process.platform", pattern: /\bprocess\.platform\b/ },
  { token: "process.cwd", pattern: /\bprocess\.cwd\b/ },
  { token: "process.argv", pattern: /\bprocess\.argv\b/ },
  { token: "process.stdout", pattern: /\bprocess\.stdout\b/ },
  { token: "process.stderr", pattern: /\bprocess\.stderr\b/ },
  { token: "process.exitCode", pattern: /\bprocess\.exitCode\b/ },
  { token: "process.exit", pattern: /\bprocess\.exit\b/ },
  { token: "process.on(", pattern: /\bprocess\.on\(/ },
  { token: "process.off(", pattern: /\bprocess\.off\(/ },
  { token: "homedir(", pattern: /\bhomedir\s*\(/ },
  { token: "tmpdir(", pattern: /\btmpdir\s*\(/ },
  { token: "console.log", pattern: /\bconsole\.(log|error|warn|info|debug)\b/ },
];

interface AmbientRead {
  line: number;
  token: string;
}

/** Finds ambient reads line by line. Comment-only lines are skipped. */
function ambientReads(code: string): AmbientRead[] {
  const reads: AmbientRead[] = [];
  code.split(/\r?\n/).forEach((text, index) => {
    const trimmed = text.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    for (const { token, pattern } of AMBIENT_READS) {
      if (pattern.test(text)) reads.push({ line: index + 1, token });
    }
  });
  return reads;
}

function relPosix(file: string): string {
  return relative(srcDir, file).split(sep).join("/");
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => join(e.parentPath, e.name));
}

/** Core sources: everything under src/ except the CLI. */
function coreSources(): string[] {
  return sourceFiles(srcDir).filter((f) => !relPosix(f).startsWith("cli/"));
}

function offendersIn(files: string[]): string[] {
  return files.flatMap((f) =>
    ambientReads(readFileSync(f, "utf8")).map((r) => `${relPosix(f)}:${r.line} ${r.token}`),
  );
}

/** Runs Biome lint on real paths and returns its text report. */
function lint(paths: string[]): string {
  const run = spawnSync("pnpm", ["exec", "biome", "lint", "--max-diagnostics=500", ...paths], {
    cwd: repoRoot,
    encoding: "utf8",
    // On Windows `pnpm` is a .cmd shim that spawn can only run through a shell.
    shell: process.platform === "win32",
  });
  return `${run.stdout}${run.stderr}`;
}

/** True when a Biome diagnostic block names both the file and the rule. */
function flagged(report: string, file: string, rule: string): boolean {
  return report.split(/\n(?=\S.*━━)/).some((block) => block.includes(file) && block.includes(rule));
}

describe("[boundary-rules] scanner", () => {
  test("[boundary-rules] flags each ambient read and names its line", () => {
    const code = [
      "const a = 1;",
      "const b = process.env.X;",
      "const c = process.platform;",
      "const d = process.cwd();",
      "const e = process.argv;",
      "process.stdout.write('x');",
      "process.stderr.write('x');",
      "const f = homedir();",
      "const g = tmpdir();",
      "process.exitCode = 1;",
      "process.exit(1);",
      "process.on('SIGINT', h);",
      "process.off('SIGINT', h);",
      "// process.env in a comment is not a read",
    ].join("\n");
    expect(ambientReads(code)).toEqual([
      { line: 2, token: "process.env" },
      { line: 3, token: "process.platform" },
      { line: 4, token: "process.cwd" },
      { line: 5, token: "process.argv" },
      { line: 6, token: "process.stdout" },
      { line: 7, token: "process.stderr" },
      { line: 8, token: "homedir(" },
      { line: 9, token: "tmpdir(" },
      { line: 10, token: "process.exitCode" },
      { line: 11, token: "process.exit" },
      { line: 12, token: "process.on(" },
      { line: 13, token: "process.off(" },
    ]);
  });

  test("[boundary-rules] reads CRLF sources and reports the right line", () => {
    expect(ambientReads("a\r\nb\r\nprocess.env.X\r\n")).toEqual([
      { line: 3, token: "process.env" },
    ]);
  });
});

describe("[boundary-rules] core sources", () => {
  test("[boundary-rules] core never reads ambient machine state or prints; failures name file and line", () => {
    expect(offendersIn(coreSources())).toEqual([]);
  });
});

describe("[ambient-audit] audited files", () => {
  test("[ambient-audit] the eleven audited files read no ambient state, including nodeGit, nodeExec and nodeProcessRunner", () => {
    const files = AUDIT_FILES.map((f) => join(srcDir, ...f.split("/")));
    expect(offendersIn(files)).toEqual([]);
  });
});

describe("[boundary-rules] Biome rules", () => {
  test("[boundary-rules] Biome fails core imports of the CLI, child_process, pino, node:os homedir/tmpdir, process.env and console", () => {
    const probes: Record<string, { code: string; rule: string }> = {
      "cli-import.mts": {
        code: 'import { main } from "../cli/main.js";\nexport default main;\n',
        rule: "noRestrictedImports",
      },
      "child-process.mts": {
        code: 'import { spawn } from "node:child_process";\nexport default spawn;\n',
        rule: "noRestrictedImports",
      },
      "pino.mts": {
        code: 'import pino from "pino";\nexport default pino;\n',
        rule: "noRestrictedImports",
      },
      "homedir.mts": {
        code: 'import { homedir } from "node:os";\nexport default homedir;\n',
        rule: "noRestrictedImports",
      },
      "process-env.mts": {
        code: "export const home = process.env.HOME;\n",
        rule: "noProcessEnv",
      },
      "console.mts": { code: 'console.log("x");\nexport {};\n', rule: "noConsole" },
      "clean.mts": {
        code: 'import { join } from "node:path";\nexport default join;\n',
        rule: "noRestrictedImports",
      },
    };
    // Probes live under src so the core override applies. `.mts` keeps them out of the
    // `.ts` source scans above.
    const dir = mkdtempSync(join(srcDir, ".biome-probe-"));
    try {
      for (const [name, probe] of Object.entries(probes)) {
        writeFileSync(join(dir, name), probe.code);
      }
      const report = lint([dir]);
      const flags = (name: string) => flagged(report, name, probes[name]?.rule ?? "");
      expect(flags("cli-import.mts")).toBe(true);
      expect(flags("child-process.mts")).toBe(true);
      expect(flags("pino.mts")).toBe(true);
      expect(flags("homedir.mts")).toBe(true);
      expect(flags("process-env.mts")).toBe(true);
      expect(flags("console.mts")).toBe(true);
      expect(flags("clean.mts")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("[boundary-rules] the veneers are exempt from the child_process restriction", () => {
    const report = lint(VENEERS.map((f) => join(srcDir, ...f.split("/"))));
    for (const f of VENEERS) {
      expect(flagged(report, basename(f), "noRestrictedImports"), f).toBe(false);
    }
  }, 60_000);

  test("[boundary-rules] the logger is exempt from the pino restriction", () => {
    const report = lint([join(srcDir, LOGGER)]);
    expect(flagged(report, basename(LOGGER), "noRestrictedImports")).toBe(false);
  }, 60_000);
});
