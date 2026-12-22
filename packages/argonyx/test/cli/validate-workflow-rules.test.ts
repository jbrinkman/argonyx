import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { gitFake, type Sandbox, sandbox } from "../config/cli-helpers.js";
import { agentMd, layerDir, libraryYaml, put } from "../definitions/fixtures.js";
import { fakeMachine, silentLogger } from "../support/core-deps.js";
import { removeDir } from "../support/providers/file-support.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) await removeDir(roots.pop() as string);
});

/** Each tier the agent uses is mapped, so the only findings are the workflow rules. */
const PROFILE = [
  "active_profile: full",
  "profiles:",
  "  full:",
  "    tiers:",
  "      mid: example-model",
  "",
].join("\n");

const RISKY_WORKFLOW = [
  "name: risky",
  "steps:",
  "  - id: work",
  "    agent: builder",
  "    inputs:",
  '      issue: "\u0024{{ run.input }}"',
  "",
].join("\n");

async function setup(): Promise<{ box: Sandbox; builtIn: string }> {
  const box = await sandbox();
  roots.push(box.root);
  const builtIn = layerDir();
  put(builtIn, "library.yaml", libraryYaml(1));
  put(builtIn, "agents/builder/agent.md", agentMd("builder", { tools: "[read, edit]" }));
  put(builtIn, "workflows/risky/workflow.yaml", RISKY_WORKFLOW);
  put(box.configRepo, "settings.yaml", PROFILE);
  return { box, builtIn };
}

async function validate(box: Sandbox, builtIn: string, args: string[] = []) {
  const lines: string[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), {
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

describe("argonyx validate reports workflow rule findings (SC4, AC3)", () => {
  it("reports the finding as a warning by default, and exits 0", async () => {
    const { box, builtIn } = await setup();
    const { out, exitCode } = await validate(box, builtIn);
    expect(exitCode).toBe(0);
    const line = out.split("\n").find((l) => l.includes("run_input_as_named_input"));
    expect(line).toBeDefined();
    expect(line?.startsWith("warning ")).toBe(true);
    expect(line).toContain("steps[0]");
  });

  it("reports the finding as an error and exits 1 when the project raises the rule", async () => {
    const { box, builtIn } = await setup();
    put(
      box.configRepo,
      join("projects", "arg", "settings.yaml"),
      "workflow_rules:\n  run_input_as_named_input: error\n",
    );
    const { out, exitCode } = await validate(box, builtIn, ["--project", "arg"]);
    expect(exitCode).toBe(1);
    const line = out.split("\n").find((l) => l.includes("run_input_as_named_input"));
    expect(line?.startsWith("error ")).toBe(true);
    expect(line).toContain("steps[0]");
  });

  it("keeps the report to configuration-validation wording", async () => {
    const { box, builtIn } = await setup();
    const { out } = await validate(box, builtIn);
    expect(out.toLowerCase()).not.toContain(["ev", "al"].join(""));
  });
});
