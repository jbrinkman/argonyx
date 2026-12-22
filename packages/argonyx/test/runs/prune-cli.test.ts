import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { appendProjectRecord } from "../../src/config/registry.js";
import { openStore } from "../../src/db/open.js";
import { createWorktree, planWorktree, worktreeRowPath } from "../../src/runs/worktrees.js";
import { type Sandbox, sandbox } from "../config/cli-helpers.js";
import { fakeMachine, silentLogger } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { removeDir } from "../support/providers/file-support.js";

const roots: string[] = [];

/** Runs the CLI against the fake git; no process is spawned. */
async function run(
  box: Sandbox & { git: FakeGit },
  args: string[],
): Promise<{ out: string; exitCode: number }> {
  const lines: string[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), {
    machine: fakeMachine(),
    logger: silentLogger(),
    pathEnv: box.env,
    git: box.git,
  });
  program.exitOverride();
  await program.parseAsync(["node", "argonyx", ...args]);
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: lines.join("\n"), exitCode };
}
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

async function setup(outcome: "success" | "failed") {
  const box = { ...(await sandbox()), git: new FakeGit() };
  roots.push(box.root);
  expect((await run(box, ["init"])).exitCode).toBe(0);
  const repo = join(box.root, "app");
  box.git.createRepo(repo, { files: { "README.md": "x" } });
  const projectId = "proj-1";
  await appendProjectRecord(box.configRepo, {
    project_id: projectId,
    name: "App",
    alias: "app",
    path: repo,
    issue_source: { kind: "file" },
    code_host: { kind: "local" },
  });
  const store = openStore(box.dbFile, { durable: false });
  store.registerProject({ projectId, alias: "app", name: "App" });
  const plan = await planWorktree({
    repoPath: repo,
    alias: "app",
    issueKey: "1",
    slug: "x",
    seq: 1,
    defaultBranch: "main",
    git: box.git,
  });
  await createWorktree(plan, { git: box.git });
  const created = store.createRun({
    projectId,
    issueProvider: "file",
    issueRef: "1",
    workflow: "w",
    branch: plan.branch,
    worktreePath: worktreeRowPath(repo, plan.path),
  });
  if (!created.ok) throw new Error("run");
  store.appendRunEvent({
    runId: created.runId,
    kind: "finished",
    outcome: outcome,
    ...(outcome === "failed" ? { reason: "x" } : {}),
  });
  store.close();
  return { box, plan, projectId };
}

test("[prune] prune --help is available", async () => {
  const box = await sandbox();
  roots.push(box.root);
  const lines: string[] = [];
  const program = buildProgram((l) => lines.push(l), {
    machine: fakeMachine(),
    logger: silentLogger(),
    pathEnv: box.env,
    git: new FakeGit(),
  });
  const help = program.commands.find((c) => c.name() === "prune")?.helpInformation() ?? "";
  expect(help).toContain("--dry-run");
  expect(help).toContain("--include-failed");
  expect(help).toContain("--project");
});

test("[prune] prune --dry-run lists without removing; a real prune removes a finished run's worktree", async () => {
  const { box, plan } = await setup("success");
  const dry = await run(box, ["prune", "--dry-run"]);
  expect(dry.exitCode).toBe(0);
  expect(dry.out).toContain(plan.path);
  expect(dry.out).toMatch(/would remove/);
  expect(existsSync(plan.path)).toBe(true);
  const real = await run(box, ["prune"]);
  expect(real.out).toMatch(/removed/);
  expect(existsSync(plan.path)).toBe(false);
});

test("[prune] a fresh failed worktree is kept without --include-failed and removed with it; --project limits the scope", async () => {
  const { box, plan, projectId } = await setup("failed");
  const kept = await run(box, ["prune"]);
  expect(kept.out).toMatch(/kept/);
  expect(existsSync(plan.path)).toBe(true);
  const other = await run(box, ["prune", "--project", "no-such-project", "--include-failed"]);
  expect(other.exitCode).toBe(1);
  expect(existsSync(plan.path)).toBe(true);
  const removed = await run(box, ["prune", "--project", projectId, "--include-failed"]);
  expect(removed.exitCode).toBe(0);
  expect(existsSync(plan.path)).toBe(false);
});
