import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { agentMd, libraryYaml, put } from "../definitions/fixtures.js";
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
    expect((await validate(box, builtIn)).exitCode).toBe(0);
    const { out, exitCode } = await validate(box, builtIn, ["--project", "arg"]);
    expect(exitCode).toBe(1);
    expect(out).toContain("unknown_tool");
  });

  it("an explicit --user-library wins over the config folder", async () => {
    const { box, builtIn } = await setup();
    put(box.configRepo, "agents/bad/agent.md", BAD_AGENT);
    const clean = join(box.root, "explicit");
    put(clean, "agents/ok/agent.md", agentMd("ok"));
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
    expect((await validate(box, builtIn)).exitCode).toBe(0);
  });
});
