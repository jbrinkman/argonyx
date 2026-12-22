import { mkdir } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { gitFake, type Sandbox, sandbox } from "../config/cli-helpers.js";
import { fakeMachine, fakePathEnv, silentLogger } from "../support/core-deps.js";
import { removeDir } from "../support/providers/file-support.js";
import { agentMd, layerDir, libraryYaml, put } from "./fixtures.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  while (roots.length) await removeDir(roots.pop() as string);
});

async function run(args: string[], builtInDir?: string) {
  const lines: string[] = [];
  const program = buildProgram((line) => lines.push(line), {
    machine: fakeMachine(),
    logger: silentLogger(),
    git: gitFake,
    pathEnv: fakePathEnv("/argonyx-fake"),
    ...(builtInDir ? { builtInDir } : {}),
  });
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
  put(root, "agents/a/agent.md", agentMd("a"));
  put(root, "workflows/w/workflow.yaml", "name: w\nsteps:\n  - id: s\n    agent: a\n");
  return root;
}

/** A temporary config folder and its sandbox. Nothing here touches the real config folder. */
async function setup(): Promise<Sandbox> {
  const box = await sandbox();
  roots.push(box.root);
  return box;
}

/** `argonyx validate` with the config folder of the sandbox, and optional extra environment. */
async function validateWith(
  box: Sandbox,
  args: string[] = [],
  env: Record<string, string> = {},
): Promise<{ out: string; exitCode: number }> {
  const lines: string[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), {
    machine: fakeMachine(),
    logger: silentLogger(),
    git: gitFake,
    useConfigRepo: true,
    pathEnv: { ...box.env, env: { ...box.env.env, ...env } },
  });
  program.exitOverride();
  await program.parseAsync(["node", "argonyx", "validate", ...args]);
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: lines.join("\n"), exitCode };
}

/** The settings file that maps the two tiers the built-in library uses (`reasoning`, `build`). */
const FULL_PROFILE = [
  "active_profile: full",
  "profiles:",
  "  full:",
  "    tiers:",
  "      reasoning: example-reasoning-model",
  "      build: example-build-model",
  "",
].join("\n");

describe("argonyx validate (spec 04 R7)", () => {
  it("exits 0 for a valid project and prints nothing as an error", async () => {
    const out = await run(["validate", "--user-library", validProject()], builtIn());
    expect(process.exitCode ?? 0).toBe(0);
    expect(out).not.toMatch(/^error /m);
  });

  it("exits 1 and prints every error, with a locator, for a broken project", async () => {
    const root = layerDir();
    put(root, "agents/a/agent.md", agentMd("a", { tools: "[teleport]", skills: ["ghost"] }));
    put(
      root,
      "workflows/w/workflow.yaml",
      "name: w\nsteps:\n  - id: c\n    check: nope\n  - id: s\n    agent: ghost\n",
    );
    const out = await run(["validate", "--user-library", root], builtIn());
    expect(process.exitCode).toBe(1);
    for (const code of ["unknown_tool", "unknown_skill", "unknown_check", "unknown_agent"]) {
      expect(out).toContain(code);
    }
    expect(out).toMatch(/agents[\\/]a/);
    expect(out).toMatch(/workflows[\\/]w/);
  });

  it("prints warnings without failing", async () => {
    const root = layerDir();
    put(root, "agents/a/agent.md", agentMd("a", { extra: "flavor: x" }));
    const out = await run(["validate", "--user-library", root], builtIn());
    expect(process.exitCode ?? 0).toBe(0);
    expect(out).toContain("flavor");
  });

  it("prints the report as JSON with --json", async () => {
    const root = layerDir();
    put(root, "agents/a/agent.md", agentMd("a", { tools: "[teleport]" }));
    const out = await run(["validate", "--user-library", root, "--json"], builtIn());
    const report = JSON.parse(out) as { errors: Array<{ code: string }>; warnings: unknown[] };
    expect(report.errors.map((e) => e.code)).toContain("unknown_tool");
    expect(Array.isArray(report.warnings)).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it("fails with the restart message when the built-in library version disagrees", async () => {
    const lib = layerDir();
    put(lib, "library.yaml", libraryYaml(99));
    const out = await run(["validate", "--user-library", validProject()], lib);
    expect(process.exitCode).toBe(1);
    expect(out).toMatch(/restart Argonyx/i);
  });

  it("reads the user library from a folder on disk, uncommitted edits included", async () => {
    const dir = layerDir();
    put(dir, "agents/u/agent.md", agentMd("u", { tools: "[teleport]" }));
    const out = await run(["validate", "--user-library", dir], builtIn());
    expect(process.exitCode).toBe(1);
    expect(out).toContain("unknown_tool");
  });

  it("validates against the shipped built-in library by default", async () => {
    const out = await run(["validate", "--user-library", validProject()]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(out).not.toMatch(/^error /m);
  });
});

describe("argonyx validate checks agent tiers against the active profile (AC1-AC5)", () => {
  it("AC1: a profile mapping reasoning and build gives no tiers_unchecked warning and no tier error on the built-in library", async () => {
    const box = await setup();
    put(box.configRepo, "settings.yaml", FULL_PROFILE);
    const { out, exitCode } = await validateWith(box);
    expect(out).not.toContain("tiers_unchecked");
    expect(out).not.toContain("unknown_tier");
    expect(exitCode).toBe(0);
  });

  it("AC2: a profile that omits a tier an agent uses exits 1 with an unknown_tier error naming the agent, the tier and the profile", async () => {
    const box = await setup();
    put(
      box.configRepo,
      "settings.yaml",
      [
        "active_profile: lean",
        "profiles:",
        "  lean:",
        "    tiers:",
        "      reasoning: example-reasoning-model",
        "",
      ].join("\n"),
    );
    const { out, exitCode } = await validateWith(box);
    expect(exitCode).toBe(1);
    const line = out.split("\n").find((l) => l.includes("unknown_tier") && l.includes("builder"));
    expect(line).toBeDefined();
    expect(line).toContain('"build"');
    expect(line).toContain("lean");
  });

  it("AC2 (empty profile): a profile that maps no tiers exits 1 with unknown_tier errors naming the agent and the profile, and no tiers_unchecked warning", async () => {
    const box = await setup();
    put(
      box.configRepo,
      "settings.yaml",
      ["active_profile: bare", "profiles:", "  bare:", "    tiers: {}", ""].join("\n"),
    );
    const { out, exitCode } = await validateWith(box);
    expect(exitCode).toBe(1);
    const line = out.split("\n").find((l) => l.includes("unknown_tier") && l.includes("builder"));
    expect(line).toBeDefined();
    expect(line).toContain("bare");
    expect(out).not.toContain("tiers_unchecked");
  });

  it('AC3: with no profile defined, validate exits 1 and the error names the active profile "default" and says no profiles are defined', async () => {
    const box = await setup();
    await mkdir(box.configRepo, { recursive: true });
    const { out, exitCode } = await validateWith(box);
    expect(exitCode).toBe(1);
    expect(out).toContain("default");
    expect(out).toMatch(/no profiles/i);
  });

  it("AC4: ARGONYX_PROFILE selects the profile that is checked, as it does for a run", async () => {
    const box = await setup();
    put(
      box.configRepo,
      "settings.yaml",
      [
        "active_profile: full",
        "profiles:",
        "  full:",
        "    tiers:",
        "      reasoning: example-reasoning-model",
        "      build: example-build-model",
        "  partial:",
        "    tiers:",
        "      reasoning: example-reasoning-model",
        "",
      ].join("\n"),
    );
    const { out, exitCode } = await validateWith(box, [], { ARGONYX_PROFILE: "partial" });
    expect(exitCode).toBe(1);
    expect(out).toContain("unknown_tier");
    expect(out).toContain("partial");
  });

  it("AC5: with no config repo, validate reports one notice that tiers were not checked and does not fail on it", async () => {
    const box = await setup();
    // The config folder named by the sandbox does not exist: there is no config repo.
    const { out, exitCode } = await validateWith(box);
    const notices = out.split("\n").filter((l) => /tiers/i.test(l) && /not checked/i.test(l));
    expect(notices).toHaveLength(1);
    expect(out).not.toContain("tiers_unchecked");
    expect(exitCode).toBe(0);
  });
});
