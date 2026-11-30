import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { agentMd, layerDir, libraryYaml, put } from "./fixtures.js";

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

async function run(args: string[], builtInDir?: string) {
  const lines: string[] = [];
  const program = buildProgram((line) => lines.push(line), builtInDir ? { builtInDir } : {});
  program.exitOverride();
  await program.parseAsync(["node", "argonyx", ...args]);
  return lines.join("\n");
}

function builtIn(): string {
  const root = layerDir();
  put(root, "library.yaml", libraryYaml(1));
  return root;
}

function validProject(): string {
  const root = layerDir();
  put(root, ".argonyx/agents/a/agent.md", agentMd("a"));
  put(root, ".argonyx/workflows/w/workflow.yaml", "name: w\nsteps:\n  - id: s\n    agent: a\n");
  return root;
}

describe("argonyx validate (spec 04 R7)", () => {
  it("exits 0 for a valid project and prints nothing as an error", async () => {
    const out = await run(["validate", "--project-dir", validProject()], builtIn());
    expect(process.exitCode ?? 0).toBe(0);
    expect(out).not.toMatch(/^error /m);
  });

  it("exits 1 and prints every error, with a locator, for a broken project", async () => {
    const root = layerDir();
    put(
      root,
      ".argonyx/agents/a/agent.md",
      agentMd("a", { tools: "[teleport]", skills: ["ghost"] }),
    );
    put(
      root,
      ".argonyx/workflows/w/workflow.yaml",
      "name: w\nsteps:\n  - id: c\n    check: nope\n  - id: s\n    agent: ghost\n",
    );
    const out = await run(["validate", "--project-dir", root], builtIn());
    expect(process.exitCode).toBe(1);
    for (const code of ["unknown_tool", "unknown_skill", "unknown_check", "unknown_agent"]) {
      expect(out).toContain(code);
    }
    expect(out).toMatch(/agents[\\/]a/);
    expect(out).toMatch(/workflows[\\/]w/);
  });

  it("prints warnings without failing", async () => {
    const root = layerDir();
    put(root, ".argonyx/agents/a/agent.md", agentMd("a", { extra: "flavor: x" }));
    const out = await run(["validate", "--project-dir", root], builtIn());
    expect(process.exitCode ?? 0).toBe(0);
    expect(out).toContain("flavor");
  });

  it("prints the report as JSON with --json", async () => {
    const root = layerDir();
    put(root, ".argonyx/agents/a/agent.md", agentMd("a", { tools: "[teleport]" }));
    const out = await run(["validate", "--project-dir", root, "--json"], builtIn());
    const report = JSON.parse(out) as { errors: Array<{ code: string }>; warnings: unknown[] };
    expect(report.errors.map((e) => e.code)).toContain("unknown_tool");
    expect(Array.isArray(report.warnings)).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it("fails with the restart message when the built-in library version disagrees", async () => {
    const lib = layerDir();
    put(lib, "library.yaml", libraryYaml(99));
    const out = await run(["validate", "--project-dir", validProject()], lib);
    expect(process.exitCode).toBe(1);
    expect(out).toMatch(/restart Argonyx/i);
  });

  it("reads the user library from a git repository's committed content", async () => {
    const repo = layerDir();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    put(repo, "agents/u/agent.md", agentMd("u", { tools: "[teleport]" }));
    git("add", "-A");
    git("commit", "-q", "-m", "init");
    put(repo, "agents/u/agent.md", agentMd("u")); // uncommitted fix is ignored
    const out = await run(
      ["validate", "--project-dir", validProject(), "--user-library", repo],
      builtIn(),
    );
    expect(process.exitCode).toBe(1);
    expect(out).toContain("unknown_tool");
  });

  it("reports an unreadable --user-library as a one-line error and exits 1 (review: no raw stack trace)", async () => {
    const notARepo = layerDir();
    const out = await run(
      ["validate", "--project-dir", validProject(), "--user-library", notARepo],
      builtIn(),
    );
    expect(process.exitCode).toBe(1);
    expect(out).toContain("error: cannot read user library");
    expect(out).toContain(notARepo);
    expect(out.split("\n")).toHaveLength(1);
  });

  it("validates against the shipped built-in library by default", async () => {
    const out = await run(["validate", "--project-dir", validProject()]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(out).not.toMatch(/^error /m);
  });
});
