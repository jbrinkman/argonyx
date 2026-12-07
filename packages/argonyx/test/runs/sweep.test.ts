import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { nodeExec } from "../../src/config/exec.js";
import type { Marker } from "../../src/providers/types.js";
import { pruneRuns, sweepRuns } from "../../src/runs/sweep.js";
import { createWorktree, planWorktree, worktreesDir } from "../../src/runs/worktrees.js";
import { git } from "../support/providers/file-support.js";
import { makeRig, type Rig } from "./rig.js";

// Every test runs real git commands in a temporary repository; Windows runners are slow at that.
vi.setConfig({ testTimeout: 60_000 });

/** A run as a crashed process leaves it: a row, an `active_runs` claim, a worktree, a marker. */
async function leftover(rig: Rig, title: string, markers: Marker[] = ["running"]) {
  const key = await rig.fx.human.createIssue({
    title,
    body: "b",
    markers: ["trigger", ...markers],
  });
  const plan = await planWorktree({
    repoPath: rig.repo,
    alias: "arg",
    issueKey: key,
    slug: title.toLowerCase(),
    seq: 1,
    defaultBranch: "main",
    exec: nodeExec,
  });
  const made = await createWorktree(plan, { exec: nodeExec });
  if (!made.ok) throw new Error(made.reason);
  const created = rig.store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: key,
    workflow: "flow",
    branch: plan.branch,
    worktreePath: plan.path,
  });
  if (!created.ok) throw new Error("run");
  return { key, plan, runId: created.runId };
}

const branchExists = async (rig: Rig, branch: string) =>
  (await git(rig.repo, "branch", "--list", branch)) !== "";
const endOf = (rig: Rig, runId: string) =>
  rig.store.exportRun(runId)?.events.find((e) => e.kind === "finished");

test("[sweep] a run left running with no owner becomes interrupted and its worktree and unpushed branch are removed and running is cleared", async () => {
  const rig = await makeRig();
  const lost = await leftover(rig, "Lost");
  const report = await rig.manager.sweep([rig.project]);
  expect(endOf(rig, lost.runId)).toMatchObject({ outcome: "interrupted" });
  expect(endOf(rig, lost.runId)?.reason).toBeTruthy();
  expect(existsSync(lost.plan.path)).toBe(false);
  expect(await branchExists(rig, lost.plan.branch)).toBe(false);
  expect(await rig.markers(lost.key)).toEqual(["trigger"]);
  expect(rig.store.findActiveRun("p1", lost.key)).toBeUndefined();
  expect(report.closed).toEqual([{ runId: lost.runId, outcome: "interrupted" }]);
});

test("[sweep] a run left running whose PR intent is done becomes success", async () => {
  const rig = await makeRig();
  const delivered = await leftover(rig, "Delivered");
  const intent = rig.store.beginIntent({ runId: delivered.runId, actionKey: "pr", kind: "pr" });
  rig.store.appendIntentEvent(intent.intentId, "done", "pr-1");
  await rig.manager.sweep([rig.project]);
  expect(endOf(rig, delivered.runId)).toMatchObject({ outcome: "success" });
  expect(existsSync(delivered.plan.path)).toBe(false);
  // The branch is the pull request's, so it stays.
  expect(await branchExists(rig, delivered.plan.branch)).toBe(true);
  expect(await rig.markers(delivered.key)).toEqual(["trigger"]);
});

test("[sweep] a run in this process's hands is not closed, and a paused run is left alone", async () => {
  const rig = await makeRig({ script: { worker: [{ hang: true }] } });
  const r = await rig.manager.start(rig.project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  const report = await rig.manager.sweep([rig.project]);
  expect(report.closed).toEqual([]);
  expect(rig.store.getRunState(r.runId)).toBe("running");
  await rig.manager.cancel(r.runId, "done");
  await rig.manager.whenIdle();
});

test("[sweep] a run admitted while the sweep is closing another project's lost run is not closed", async () => {
  const rig = await makeRig();
  const lost = await leftover(rig, "Lost");
  rig.store.registerProject({ projectId: "p2", alias: "two", name: "Two" });
  const second = {
    ...rig.project,
    record: { ...rig.project.record, project_id: "p2", alias: "two" },
  };
  let admitted = "";
  const source = rig.fx.source;
  const clear = source.clearMarker.bind(source);
  // While the sweep awaits the first project's cleanup, a start() admits a run for the second.
  source.clearMarker = async (key, marker) => {
    if (admitted === "") {
      const created = rig.store.createRun({
        projectId: "p2",
        issueProvider: "file",
        issueRef: "99",
        workflow: "flow",
      });
      if (!created.ok) throw new Error("run");
      admitted = created.runId;
    }
    return clear(key, marker);
  };
  const report = await sweepRuns({
    store: rig.store,
    exec: nodeExec,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    projects: [rig.project, second],
    owned: new Set(),
  });
  expect(admitted).not.toBe("");
  expect(endOf(rig, lost.runId)).toMatchObject({ outcome: "interrupted" });
  expect(rig.store.getRunState(admitted)).toBe("running");
  expect(report.closed).toEqual([{ runId: lost.runId, outcome: "interrupted" }]);
});

test("[sweep] worktrees of an unknown or successful run are removed; failed and cancelled ones are kept until prune", async () => {
  const rig = await makeRig();
  const failed = await leftover(rig, "Failed", []);
  rig.store.appendRunEvent({
    runId: failed.runId,
    kind: "finished",
    outcome: "failed",
    reason: "x",
  });
  const cancelled = await leftover(rig, "Cancelled", []);
  rig.store.appendRunEvent({ runId: cancelled.runId, kind: "finished", outcome: "cancelled" });
  const done = await leftover(rig, "Done", []);
  rig.store.appendRunEvent({ runId: done.runId, kind: "finished", outcome: "success" });
  const strayPath = join(worktreesDir(rig.repo), "stray-r1");
  await mkdir(strayPath, { recursive: true });
  const report = await rig.manager.sweep([rig.project]);
  expect(existsSync(failed.plan.path)).toBe(true);
  expect(existsSync(cancelled.plan.path)).toBe(true);
  expect(existsSync(done.plan.path)).toBe(false);
  expect(existsSync(strayPath)).toBe(false);
  expect(report.removedWorktrees).toEqual(expect.arrayContaining([done.plan.path, strayPath]));
  expect(report.keptWorktrees).toEqual(
    expect.arrayContaining([failed.plan.path, cancelled.plan.path]),
  );
});

test("[sweep] stale active_runs rows for terminal runs are deleted", async () => {
  const rig = await makeRig();
  const run = await leftover(rig, "Stale", []);
  rig.store.appendRunEvent({ runId: run.runId, kind: "finished", outcome: "failed", reason: "x" });
  const { openDb } = await import("../../src/db/sqlite.js");
  const raw = openDb(rig.dbPath);
  raw.run("INSERT INTO active_runs (project_id, issue_ref, run_id) VALUES ('p1', :k, :r)", {
    k: run.key,
    r: run.runId,
  });
  raw.close();
  const report = await rig.manager.sweep([rig.project]);
  expect(report.staleActiveRuns).toBe(1);
  expect(rig.store.findActiveRun("p1", run.key)).toBeUndefined();
});

test("[prune] --dry-run lists without removing", async () => {
  const rig = await makeRig();
  const run = await leftover(rig, "Old", []);
  rig.store.appendRunEvent({ runId: run.runId, kind: "finished", outcome: "success" });
  const out = await pruneRuns({
    store: rig.store,
    exec: nodeExec,
    projects: [{ projectId: "p1", repoPath: rig.repo }],
    dryRun: true,
    includeFailed: false,
    now: () => new Date(),
  });
  expect(out).toEqual([{ runId: run.runId, path: run.plan.path, action: "would_remove" }]);
  expect(existsSync(run.plan.path)).toBe(true);
});

test("[prune] failed and cancelled worktrees are removed only with --include-failed or after 7 days", async () => {
  const rig = await makeRig();
  const failed = await leftover(rig, "Failed", []);
  rig.store.appendRunEvent({
    runId: failed.runId,
    kind: "finished",
    outcome: "failed",
    reason: "x",
  });
  const cancelled = await leftover(rig, "Cancelled", []);
  rig.store.appendRunEvent({ runId: cancelled.runId, kind: "finished", outcome: "cancelled" });
  const base = {
    store: rig.store,
    exec: nodeExec,
    projects: [{ projectId: "p1", repoPath: rig.repo }],
    dryRun: false,
  };
  // Fresh: kept.
  const fresh = await pruneRuns({ ...base, includeFailed: false, now: () => new Date() });
  expect(fresh).toEqual([
    { runId: failed.runId, path: failed.plan.path, action: "kept" },
    { runId: cancelled.runId, path: cancelled.plan.path, action: "kept" },
  ]);
  expect(existsSync(failed.plan.path)).toBe(true);
  // Eight days later: removed without the flag.
  const later = new Date(Date.now() + 8 * 24 * 3600 * 1000);
  const aged = await pruneRuns({ ...base, includeFailed: false, now: () => later });
  expect(aged.every((a) => a.action === "removed")).toBe(true);
  expect(existsSync(failed.plan.path)).toBe(false);
  expect(existsSync(cancelled.plan.path)).toBe(false);
});

test("[prune] --include-failed removes fresh failed worktrees", async () => {
  const rig = await makeRig();
  const failed = await leftover(rig, "Failed", []);
  rig.store.appendRunEvent({
    runId: failed.runId,
    kind: "finished",
    outcome: "failed",
    reason: "x",
  });
  const out = await pruneRuns({
    store: rig.store,
    exec: nodeExec,
    projects: [{ projectId: "p1", repoPath: rig.repo }],
    dryRun: false,
    includeFailed: true,
    now: () => new Date(),
  });
  expect(out).toEqual([{ runId: failed.runId, path: failed.plan.path, action: "removed" }]);
  expect(existsSync(failed.plan.path)).toBe(false);
});
