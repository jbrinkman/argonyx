import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { agentMd, libraryYaml, put } from "../definitions/fixtures.js";
import { git, makeTempDir, realExec, removeDir } from "../support/providers/file-support.js";
import { makeRepo, type Sandbox, sandbox } from "./cli-helpers.js";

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
    exec: realExec,
    useConfigRepo: true,
  });
  program.exitOverride();
  // An empty project directory keeps the project layer out of the report.
  const projectDir = await makeTempDir("argonyx-vp-");
  roots.push(projectDir);
  await program.parseAsync(["node", "argonyx", "validate", "--project-dir", projectDir, ...args]);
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

describe("validate defaults --user-library to the config repo (spec 08 R8)", () => {
  it("picks up a committed definition in the config repo when --user-library is omitted", async () => {
    const { box, builtIn } = await setup();
    await makeRepo(box.root, "config/argonyx", { "agents/bad/agent.md": BAD_AGENT });
    const { out, exitCode } = await validate(box, builtIn);
    expect(exitCode).toBe(1);
    expect(out).toContain("unknown_tool");
  });

  it("ignores an uncommitted edit in the config repo", async () => {
    const { box, builtIn } = await setup();
    const repo = await makeRepo(box.root, "config/argonyx");
    await mkdir(join(repo, "agents", "bad"), { recursive: true });
    await writeFile(join(repo, "agents", "bad", "agent.md"), BAD_AGENT);
    const { exitCode } = await validate(box, builtIn);
    expect(exitCode).toBe(0);
  });

  it("an explicit --user-library wins over the config repo", async () => {
    const { box, builtIn } = await setup();
    await makeRepo(box.root, "config/argonyx", { "agents/bad/agent.md": BAD_AGENT });
    const clean = await makeRepo(box.root, "explicit", { "agents/ok/agent.md": agentMd("ok") });
    const { out, exitCode } = await validate(box, builtIn, ["--user-library", clean]);
    expect(exitCode).toBe(0);
    expect(out).not.toContain("unknown_tool");
  });

  it("a config repo with no commit yet validates against the built-ins only and exits 0", async () => {
    const { box, builtIn } = await setup();
    await mkdir(box.configRepo, { recursive: true });
    await git(box.configRepo, "init", "-b", "main");
    await writeFile(join(box.configRepo, "projects.yaml"), "projects: []\n");
    const { out, exitCode } = await validate(box, builtIn);
    expect(exitCode).toBe(0);
    expect(out).toMatch(/0 error\(s\)/);
  });

  it("does nothing when there is no config repo at all", async () => {
    const { box, builtIn } = await setup();
    expect((await validate(box, builtIn)).exitCode).toBe(0);
  });
});
