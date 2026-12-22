import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { agentMd, libraryYaml, put } from "../definitions/fixtures.js";
import { fakeMachine, silentLogger } from "../support/core-deps.js";
import { removeDir } from "../support/providers/file-support.js";
import { gitFake, type Sandbox, sandbox } from "./cli-helpers.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) await removeDir(roots.pop() as string);
});

const BAD_AGENT = agentMd("bad", { tools: "[teleport]" });

async function validate(box: Sandbox, builtIn: string, args: string[] = []) {
  const lines: string[] = [];
  process.exitCode = undefined;
  const program = buildProgram((l) => lines.push(l), {
    machine: fakeMachine(),
    logger: silentLogger(),
    builtInDir: builtIn,
    pathEnv: box.env,
    git: gitFake,
    useConfigRepo: true,
  });
  program.exitOverride();
  await program.parseAsync(["node", "argonyx", "validate", ...args]);
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: lines.join("\n"), exitCode };
}

/** A settings file whose active profile maps the two tiers the built-in library uses. */
const FULL_PROFILE = [
  "active_profile: full",
  "profiles:",
  "  full:",
  "    tiers:",
  "      reasoning: example-reasoning-model",
  "      build: example-build-model",
  "",
].join("\n");

async function setup() {
  const box = await sandbox();
  roots.push(box.root);
  const builtIn = join(box.root, "builtin");
  put(builtIn, "library.yaml", libraryYaml(1));
  return { box, builtIn };
}

describe("validate reads the config folder (vibe-arg-18 D1)", () => {
  it("picks up an uncommitted definition in the config folder when --user-library is omitted", async () => {
    const { box, builtIn } = await setup();
    put(box.configRepo, "agents/bad/agent.md", BAD_AGENT);
    const { out, exitCode } = await validate(box, builtIn);
    expect(exitCode).toBe(1);
    expect(out).toContain("unknown_tool");
  });

  it("reads a project's overrides from projects/<alias> with --project", async () => {
    const { box, builtIn } = await setup();
    put(box.configRepo, "projects/arg/agents/bad/agent.md", BAD_AGENT);
    put(box.configRepo, "settings.yaml", FULL_PROFILE);
    expect((await validate(box, builtIn)).exitCode).toBe(0);
    const { out, exitCode } = await validate(box, builtIn, ["--project", "arg"]);
    expect(exitCode).toBe(1);
    expect(out).toContain("unknown_tool");
  });

  it("an explicit --user-library wins over the config folder", async () => {
    const { box, builtIn } = await setup();
    put(box.configRepo, "agents/bad/agent.md", BAD_AGENT);
    put(box.configRepo, "settings.yaml", FULL_PROFILE);
    const clean = join(box.root, "explicit");
    put(clean, "agents/ok/agent.md", agentMd("ok", { tier: "build" }));
    const { out, exitCode } = await validate(box, builtIn, ["--user-library", clean]);
    expect(exitCode).toBe(0);
    expect(out).not.toContain("unknown_tool");
  });

  it("an explicit --user-library that does not exist is an error, not a pass on the built-ins alone", async () => {
    const { box, builtIn } = await setup();
    const missing = join(box.root, "no-such-library");
    const { out, exitCode } = await validate(box, builtIn, ["--user-library", missing]);
    expect(exitCode).toBe(1);
    expect(out).toContain(missing);
  });

  it("a --project with no folder in the config folder is an error naming the alias", async () => {
    const { box, builtIn } = await setup();
    await mkdir(join(box.configRepo, "projects"), { recursive: true });
    const { out, exitCode } = await validate(box, builtIn, ["--project", "typo"]);
    expect(exitCode).toBe(1);
    expect(out).toContain("typo");
  });

  it("validates against the built-ins only when there is no config folder yet", async () => {
    const { box, builtIn } = await setup();
    const { out, exitCode } = await validate(box, builtIn);
    expect(exitCode).toBe(0);
    expect(out).toMatch(/0 error\(s\)/);
  });

  it("an empty config folder validates cleanly", async () => {
    const { box, builtIn } = await setup();
    await mkdir(box.configRepo, { recursive: true });
    await writeFile(join(box.configRepo, "projects.yaml"), "projects: []\n");
    put(box.configRepo, "settings.yaml", FULL_PROFILE);
    expect((await validate(box, builtIn)).exitCode).toBe(0);
  });

  describe("validate checks settings too", () => {
    const REGISTERED = [
      "projects:",
      "  - project_id: p-1",
      "    name: Arg",
      "    alias: arg",
      "    path: /work/arg",
      "    issue_source: { kind: file }",
      "    code_host: { kind: local }",
      "",
    ].join("\n");

    it("a user settings.yaml with an invalid value is an error naming the file", async () => {
      const { box, builtIn } = await setup();
      await mkdir(box.configRepo, { recursive: true });
      await writeFile(join(box.configRepo, "settings.yaml"), "concurrency:\n  global: 0\n");
      const { out, exitCode } = await validate(box, builtIn);
      expect(exitCode).toBe(1);
      expect(out).toContain("settings.yaml");
      expect(out).toContain("concurrency");
    });

    it("an unknown settings key is a warning, not an error", async () => {
      const { box, builtIn } = await setup();
      await mkdir(box.configRepo, { recursive: true });
      await writeFile(join(box.configRepo, "settings.yaml"), `${FULL_PROFILE}not_a_setting: 1\n`);
      const { out, exitCode } = await validate(box, builtIn);
      expect(exitCode).toBe(0);
      expect(out).toContain("not_a_setting");
      expect(out).toMatch(/0 error\(s\), [1-9]\d* warning\(s\)/);
    });

    it("a registered project's settings.yaml is checked without --project", async () => {
      const { box, builtIn } = await setup();
      await mkdir(join(box.configRepo, "projects", "arg"), { recursive: true });
      await writeFile(join(box.configRepo, "projects.yaml"), REGISTERED);
      await writeFile(join(box.configRepo, "projects", "arg", "settings.yaml"), "setup: 5\n");
      const { out, exitCode } = await validate(box, builtIn);
      expect(exitCode).toBe(1);
      expect(out).toMatch(/projects[/\\]arg[/\\]settings\.yaml/);
    });

    it("--json carries settings errors in the same report", async () => {
      const { box, builtIn } = await setup();
      await mkdir(box.configRepo, { recursive: true });
      await writeFile(join(box.configRepo, "settings.yaml"), "concurrency:\n  global: 0\n");
      const { out, exitCode } = await validate(box, builtIn, ["--json"]);
      expect(exitCode).toBe(1);
      const report = JSON.parse(out) as { errors: { locator: string }[] };
      expect(report.errors.some((e) => e.locator.includes("settings.yaml"))).toBe(true);
    });

    it("valid settings and a registered project without a settings file validate cleanly", async () => {
      const { box, builtIn } = await setup();
      await mkdir(box.configRepo, { recursive: true });
      await writeFile(join(box.configRepo, "settings.yaml"), `# mine\n${FULL_PROFILE}`);
      await writeFile(join(box.configRepo, "projects.yaml"), REGISTERED);
      expect((await validate(box, builtIn)).exitCode).toBe(0);
    });
  });
});
