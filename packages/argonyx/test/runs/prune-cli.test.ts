import { existsSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { nodeExec } from "../../src/config/exec.js";
import { appendProjectRecord, writeProjectPaths } from "../../src/config/registry.js";
import { openStore } from "../../src/db/open.js";
import { pathsFile } from "../../src/paths.js";
import { createWorktree, planWorktree } from "../../src/runs/worktrees.js";
import { makeRepo, run, type Sandbox, sandbox } from "../config/cli-helpers.js";
import { removeDir } from "../support/providers/file-support.js";

// Every test runs real git commands in a temporary repository; Windows runners are slow at that.
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

async function setup(outcome: "success" | "failed") {
  const box: Sandbox = await sandbox();
  roots.push(box.root);
  expect((await run(box, ["init"])).exitCode).toBe(0);
  const repo = await makeRepo(box.root, "app");
  const projectId = "proj-1";
  await appendProjectRecord(box.configRepo, {
    project_id: projectId,
    name: "App",
    alias: "app",
    issue_source: { kind: "file" },
    code_host: { kind: "local" },
  });
  await writeProjectPaths(pathsFile(box.env), projectId, { path: repo });
  const store = openStore(box.dbFile, { durable: false });
  store.registerProject({ projectId, alias: "app", name: "App" });
  const plan = await planWorktree({
    repoPath: repo,
    alias: "app",
    issueKey: "1",
    slug: "x",
    seq: 1,
    defaultBranch: "main",
    exec: nodeExec,
  });
  await createWorktree(plan, { exec: nodeExec });
  const created = store.createRun({
    projectId,
    issueProvider: "file",
    issueRef: "1",
    workflow: "w",
    branch: plan.branch,
    worktreePath: plan.path,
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
  const { buildProgram } = await import("../../src/cli/main.js");
  const program = buildProgram((l) => lines.push(l), { pathEnv: box.env });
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
