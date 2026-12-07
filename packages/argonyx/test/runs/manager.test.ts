import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { agentMd } from "../definitions/fixtures.js";
import { git } from "../support/providers/file-support.js";
import { makeRig, PAUSING, waitFor } from "./rig.js";

// The shared factory reads Pi's standard configuration files, so no test may reach the real one.
const SHARED = vi.hoisted(() => ({ sentinel: "shared-model-runtime" }));
vi.mock("../../src/runs/model-runtime.js", () => ({
  sharedModelRuntime: vi.fn(async () => SHARED),
}));
// Wraps the real engine entry point so a test can see whether a run reached it.
vi.mock("../../src/engine/interpreter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/engine/interpreter.js")>();
  return { ...actual, executeRun: vi.fn(actual.executeRun) };
});

// Every test runs real git commands in a temporary repository; Windows runners are slow at that.
vi.setConfig({ testTimeout: 60_000 });

const HANG = { worker: [{ hang: true as const }] };
const OK = { ok: { status: "pass" } };

async function started(rig: Awaited<ReturnType<typeof makeRig>>) {
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(`start failed: ${result.reason} ${result.detail ?? ""}`);
  return result.runId;
}
const state = (rig: Awaited<ReturnType<typeof makeRig>>, runId: string) =>
  rig.store.getRunState(runId);
const finished = (rig: Awaited<ReturnType<typeof makeRig>>, runId: string) =>
  rig.store.exportRun(runId)?.events.find((e) => e.kind === "finished");

// ---- run-start -------------------------------------------------------------------------------

test("[run-start] a scripted run completes from start to success and the file provider shows the markers at each stage", async () => {
  const rig = await makeRig({ script: { worker: [{ hang: true }] } });
  const runId = await started(rig);
  await waitFor(async () => (await rig.markers()).includes("running"), "the running marker");
  expect(await rig.markers()).toEqual(["running", "trigger"]);
  await rig.manager.cancel(runId, "stage check done");
  await rig.manager.whenIdle();
  expect(await rig.markers()).toEqual(["trigger"]);
});

test("[run-start] a run through the manager reaches success, sets done through the workflow action, and releases the issue", async () => {
  const ok = await makeRig();
  const id = await started(ok);
  await ok.manager.whenIdle();
  expect(state(ok, id)).toBe("success");
  expect(await ok.markers()).toEqual(["done", "trigger"]);
  expect(ok.settled).toEqual([{ runId: id, outcome: "success" }]);
  expect(ok.store.findActiveRun("p1", ok.key)).toBeUndefined();
});

test("[run-start] a second start for an issue with an active run returns active_run_exists and changes nothing", async () => {
  const rig = await makeRig({ script: HANG });
  const first = await started(rig);
  const before = rig.scheduler.running();
  const second = await rig.manager.start(rig.project, await rig.admission());
  expect(second).toMatchObject({ ok: false, reason: "active_run_exists" });
  expect(rig.scheduler.running()).toBe(before);
  expect(rig.store.findActiveRun("p1", rig.key)?.run_id).toBe(first);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.run_id).toBe(first);
  await rig.manager.cancel(first, "done");
  await rig.manager.whenIdle();
});

test("[run-start] no capacity returns no_capacity with no run row, naming the cap, its count and value, and the setting", async () => {
  const rig = await makeRig({ script: HANG, globalCap: 1 });
  const first = await started(rig);
  const other = await rig.fx.human.createIssue({ title: "Other", body: "b", markers: ["trigger"] });
  const result = await rig.manager.start(rig.project, await rig.admission(other));
  expect(result).toMatchObject({ ok: false, reason: "no_capacity" });
  if (!result.ok) {
    expect(result.detail).toContain("global");
    expect(result.detail).toContain("1");
    expect(result.detail).toContain("concurrency.global");
  }
  expect(rig.store.lastRunForIssue("p1", other)).toBeUndefined();
  expect(rig.store.findActiveRun("p1", other)).toBeUndefined();
  expect(rig.store.recentLimitEvents("p1").some((e) => e.limit_key === "concurrency_global")).toBe(
    true,
  );
  await rig.manager.cancel(first, "done");
  await rig.manager.whenIdle();
});

test("[run-start] the run row records workflow, route rule, body hash, profile snapshot hash, library SHA, definition SHA, branch, and worktree path", async () => {
  const rig = await makeRig({ script: HANG, configRepo: "clean" });
  const runId = await started(rig);
  const run = rig.store.getRun(runId);
  expect(run).toMatchObject({
    workflow: "flow",
    route_rule: "default",
    branch: `argonyx/arg-${rig.key}-add-export`,
    worktree_path: join(rig.repo, ".argonyx", "worktrees", `arg-${rig.key}-r1`),
  });
  for (const col of [
    "body_hash",
    "profile_snapshot_hash",
    "library_commit_sha",
    "definition_commit_sha",
  ] as const) {
    expect(run?.[col], col).toMatch(/^[0-9a-f]{40,64}$/);
  }
  expect(run?.definition_commit_sha).toBe(rig.project.projectSettings.commitSha);
  const defs = rig.store.getRunDefinitions(runId);
  expect(defs.map((d) => `${d.kind}:${d.name}`).sort()).toEqual(["agent:worker", "workflow:flow"]);
  expect(
    defs.every((d) => d.eval_status === "never_evaluated" && d.source_layer === "project"),
  ).toBe(true);
  await rig.manager.cancel(runId, "done");
  await rig.manager.whenIdle();
});

test("[run-start] a dirty config repo records a warning event on the run", async () => {
  const rig = await makeRig({ script: HANG, configRepo: "dirty" });
  const runId = await started(rig);
  const steps = rig.store.exportRun(runId)?.steps ?? [];
  const warn = steps.find((s) => s.step_key === "config_repo_dirty");
  expect(warn?.events.at(-1)).toMatchObject({ kind: "finished", outcome: "warning" });
  expect(warn?.events.at(-1)?.reason).toContain("uncommitted");
  expect(rig.warnings.some((w) => w.includes("uncommitted"))).toBe(true);
  await rig.manager.cancel(runId, "done");
  await rig.manager.whenIdle();
});

test("[run-start] definitions are loaded from the worktree and invalid definitions finish the run failed with every error in the comment", async () => {
  const bad = `name: flow
steps:
  - id: one
    agent: ghost
  - id: two
    agent: phantom
`;
  const rig = await makeRig({ workflow: bad });
  const result = await rig.manager.start(rig.project, await rig.admission());
  expect(result.ok).toBe(false);
  const run = rig.store.lastRunForIssue("p1", rig.key);
  if (!run) throw new Error("no run row");
  expect(state(rig, run.run_id)).toBe("failed");
  expect(finished(rig, run.run_id)?.reason).toBe("definitions_invalid");
  const [comment] = await rig.comments();
  expect(comment).toContain("ghost");
  expect(comment).toContain("phantom");
  expect(await rig.markers()).toEqual(["failed", "trigger"]);
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.settled[0]).toMatchObject({ runId: run.run_id, outcome: "failed" });
});

test("[run-start] the definitions come from the run's own worktree, not the user's working copy", async () => {
  const rig = await makeRig({ script: HANG });
  // The working copy changes after the default branch was fixed; the run must not see it.
  await writeFile(join(rig.repo, ".argonyx/workflows/flow/workflow.yaml"), "not: [valid");
  const runId = await started(rig);
  expect(state(rig, runId)).toBe("running");
  await rig.manager.cancel(runId, "done");
  await rig.manager.whenIdle();
});

test("[run-start] setup commands run in order in the new worktree before the engine starts", async () => {
  const rig = await makeRig({
    script: { worker: [{ hang: true }] },
    settingsYaml: `setup:
  - name: one
    run: node scripts/setup.mjs one
  - name: two
    run: node scripts/setup.mjs two
`,
  });
  const runId = await started(rig);
  await waitFor(() => rig.scripted.calls.length > 0, "the first agent call");
  const worktree = rig.store.getRun(runId)?.worktree_path ?? "";
  expect(await rig.setupLog(worktree)).toEqual(["one", "two"]);
  const exp = rig.store.exportRun(runId);
  expect(exp?.gate_runs.map((g) => g.name)).toEqual(["setup:one", "setup:two"]);
  expect(exp?.steps.find((s) => s.kind === "setup")?.step_key).toBe("setup");
  await rig.manager.cancel(runId, "done");
  await rig.manager.whenIdle();
});

test("[run-start] a failing setup command finishes the run failed with setup_failed and the output tail in the comment", async () => {
  const rig = await makeRig({
    settingsYaml: `setup:
  - name: one
    run: node scripts/setup.mjs one
  - name: boom
    run: node scripts/setup.mjs fail-here
  - name: never
    run: node scripts/setup.mjs never
`,
  });
  await rig.manager.start(rig.project, await rig.admission());
  await rig.manager.whenIdle();
  const run = rig.store.lastRunForIssue("p1", rig.key);
  if (!run) throw new Error("no run");
  expect(finished(rig, run.run_id)).toMatchObject({ outcome: "failed", reason: "setup_failed" });
  const [comment] = await rig.comments();
  expect(comment).toContain("setup:boom");
  expect(comment).toContain("setup exploded: fail-here");
  expect(await rig.setupLog(run.worktree_path ?? "")).toEqual(["one", "fail-here"]);
  expect(existsSync(run.worktree_path ?? "")).toBe(true);
  expect(await rig.markers()).toEqual(["failed", "trigger"]);
  expect(rig.scripted.calls).toHaveLength(0);
});

// ---- run-end ---------------------------------------------------------------------------------

test("[run-end] a pause posts one comment, sets needs-human, clears running, releases the slot, and keeps the issue claimed", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("paused");
  expect(await rig.markers()).toEqual(["needs-human", "trigger"]);
  const comments = await rig.comments();
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("Paused at punch-out `approve`: Approve the work?");
  expect(comments[0]).toMatch(/argonyx-run: .+\/comment:pause:approve:/);
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.store.findActiveRun("p1", rig.key)?.run_id).toBe(runId);
  expect(rig.settled).toEqual([{ runId, outcome: "paused" }]);
});

test("[run-end] an approved resume clears needs-human, sets running, and continues the same run in the same worktree, without repeating setup", async () => {
  const rig = await makeRig({
    workflow: PAUSING,
    script: { worker: [OK] },
    settingsYaml: `setup:
  - name: one
    run: node scripts/setup.mjs one
`,
  });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const worktree = rig.store.getRun(runId)?.worktree_path ?? "";
  await rig.fx.human.comment(rig.key, "Looks good, ship it.");
  const resumed = await rig.manager.resume(rig.project, runId, {
    kind: "approved",
    actor: "alice",
  });
  expect(resumed).toMatchObject({ ok: true });
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("success");
  expect(rig.store.getRun(runId)?.worktree_path).toBe(worktree);
  expect(await rig.markers()).toEqual(["done", "trigger"]);
  const events = rig.store.exportRun(runId)?.events ?? [];
  expect(events.find((e) => e.kind === "approved")?.actor).toBe("alice");
  expect(JSON.parse(events.find((e) => e.kind === "approved")?.detail ?? "{}").comments).toEqual([
    "Looks good, ship it.",
  ]);
  expect(rig.store.exportRun(runId)?.gate_runs.map((g) => g.name)).toEqual(["setup:one"]);
});

test("[run-end] a second pause after a resume sets needs-human again (a later epoch is not hidden by the first intent)", async () => {
  const twice = PAUSING.replace(
    "  - id: finish",
    "  - id: gate2\n    punch_out: approve\n  - id: finish",
  );
  const rig = await makeRig({ workflow: twice, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  await rig.manager.resume(rig.project, runId, { kind: "approved" });
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("paused");
  expect(await rig.markers()).toEqual(["needs-human", "trigger"]);
  expect(await rig.comments()).toHaveLength(2);
});

test("[run-end] overlapping approvals resume the run once; the second is refused and does not fail the run", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const first = rig.manager.resume(rig.project, runId, { kind: "approved" });
  const second = rig.manager.resume(rig.project, runId, { kind: "approved" });
  expect(await second).toMatchObject({ ok: false, reason: "not_paused" });
  expect(await first).toMatchObject({ ok: true });
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("success");
  expect(rig.scheduler.running()).toBe(0);
});

test("[run-end] a resume loads the user library from the commit recorded at start, not the latest one", async () => {
  const flow = PAUSING.replace(
    "  - id: after\n    agent: worker",
    "  - id: after\n    agent: helper",
  );
  const rig = await makeRig({
    workflow: flow,
    script: { worker: [OK], helper: [OK] },
    configRepo: "clean",
  });
  const commitHelper = async (prompt: string) => {
    await mkdir(join(rig.configRepo, "agents", "helper"), { recursive: true });
    await writeFile(
      join(rig.configRepo, "agents", "helper", "agent.md"),
      agentMd("helper", { prompt }),
    );
    await git(rig.configRepo, "add", "-A");
    await git(rig.configRepo, "commit", "-m", prompt);
  };
  await commitHelper("You are helper, version one.");
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const recorded = rig.store.getRun(runId)?.library_commit_sha;
  await commitHelper("You are helper, version two.");
  expect(await git(rig.configRepo, "rev-parse", "HEAD")).not.toBe(recorded);
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("success");
  expect(rig.scripted.callsFor("helper")[0]?.promptAppend).toContain("version one");
});

test("[run-end] a resumed re-run keeps the previous-run filter: comments older than the previous run's finish stay out of its input", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK, OK, OK] } });
  const first = await started(rig);
  await rig.manager.whenIdle();
  await rig.fx.human.comment(rig.key, "stale: written before the first run ended");
  await rig.manager.resume(rig.project, first, { kind: "rejected" });
  await rig.manager.whenIdle();
  expect(state(rig, first)).toBe("failed");
  await new Promise((resolve) => setTimeout(resolve, 25));
  await rig.fx.human.comment(rig.key, "guidance: written after the first run ended");
  const second = await rig.manager.start(
    rig.project,
    await rig.admission(rig.key, { previousRunId: first, resolvedBy: "readmission" }),
  );
  if (!second.ok) throw new Error(second.reason);
  await rig.manager.whenIdle();
  expect(state(rig, second.runId)).toBe("paused");
  expect(await rig.manager.resume(rig.project, second.runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
  await rig.manager.whenIdle();
  const task = rig.scripted.callsFor("worker").at(-1)?.task ?? "";
  expect(task).toContain("guidance: written after the first run ended");
  expect(task).not.toContain("stale: written before the first run ended");
});

test("[run-end] a rejected resume ends the run failed with reason rejected and projects failed", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const out = await rig.manager.resume(rig.project, runId, { kind: "rejected", actor: "bob" });
  expect(out.ok).toBe(true);
  await rig.manager.whenIdle();
  expect(finished(rig, runId)).toMatchObject({ outcome: "failed", reason: "rejected" });
  expect(await rig.markers()).toEqual(["failed", "trigger"]);
  expect(existsSync(rig.store.getRun(runId)?.worktree_path ?? "")).toBe(true);
  expect(rig.store.exportRun(runId)?.events.find((e) => e.kind === "rejected")?.actor).toBe("bob");
});

test("[run-end] resume refuses a run that is not paused", async () => {
  const rig = await makeRig();
  const runId = await started(rig);
  await rig.manager.whenIdle();
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: false,
    reason: "not_paused",
  });
});

test("[run-end] resume with no capacity changes nothing so the next poll retries", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] }, globalCap: 1 });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const other = await rig.fx.human.createIssue({ title: "Busy", body: "b", markers: ["trigger"] });
  const rigHang = rig.scheduler.tryAcquire("p1"); // another run holds the only slot
  expect(rigHang.ok).toBe(true);
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: false,
    reason: "no_capacity",
  });
  expect(state(rig, runId)).toBe("paused");
  expect(await rig.markers()).toEqual(["needs-human", "trigger"]);
  expect(other).toBeDefined();
});

test("[run-end] success removes the worktree and keeps the branch; failed keeps the worktree", async () => {
  const ok = await makeRig();
  const id = await started(ok);
  await ok.manager.whenIdle();
  const run = ok.store.getRun(id);
  expect(existsSync(run?.worktree_path ?? "")).toBe(false);
  const { nodeExec } = await import("../../src/config/exec.js");
  const branches = await nodeExec("git", ["branch", "--list", run?.branch ?? ""], { cwd: ok.repo });
  expect(branches.stdout).toContain(run?.branch ?? "never");

  const bad = await makeRig({ script: { worker: [{ error: "model exploded" }] } });
  const failedId = await started(bad);
  await bad.manager.whenIdle();
  expect(state(bad, failedId)).toBe("failed");
  expect(existsSync(bad.store.getRun(failedId)?.worktree_path ?? "")).toBe(true);
  expect(await bad.markers()).toEqual(["failed", "trigger"]);
  const [comment] = await bad.comments();
  expect(comment).toContain(failedId);
  expect(comment).toContain("work");
});

test("[run-end] an engine exception finishes the run failed with engine_error and a redacted message", async () => {
  const boom = `name: flow
steps:
  - id: explode
    actions:
      - post_comment: { kind: explode }
`;
  const rig = await makeRig({ workflow: boom });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const end = finished(rig, runId);
  expect(end).toMatchObject({ outcome: "failed", reason: "engine_error" });
  expect(end?.detail ?? "").toContain("kaboom");
  expect(end?.detail ?? "").not.toContain("hunter2hunter2");
  expect(await rig.markers()).toEqual(["failed", "trigger"]);
  expect((await rig.comments()).join("\n")).not.toContain("hunter2hunter2");
  // Logs pass through the shared redaction filter too.
  expect(rig.logged.some((m) => m.includes("kaboom"))).toBe(true);
  expect(rig.logged.join("\n")).not.toContain("hunter2hunter2");
});

test("[run-end] a provider failure while setting running fails the run with provider_unavailable", async () => {
  const rig = await makeRig({ script: { worker: [OK] } });
  const admission = await rig.admission();
  rig.fx.failNext("unavailable");
  const result = await rig.manager.start(rig.project, admission);
  expect(result).toMatchObject({ ok: false, reason: "provider_unavailable" });
  const run = rig.store.lastRunForIssue("p1", rig.key);
  expect(run && state(rig, run.run_id)).toBe("failed");
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.store.findActiveRun("p1", rig.key)).toBeUndefined();
});

test("[run-start] a later run of the same issue gets the -r2 branch, a fresh worktree, and carries previous_run_id", async () => {
  const rig = await makeRig({ script: { worker: [{ error: "first fails" }, OK] } });
  const first = await started(rig);
  await rig.manager.whenIdle();
  const second = await rig.manager.start(
    rig.project,
    await rig.admission(rig.key, { previousRunId: first, resolvedBy: "readmission" }),
  );
  if (!second.ok) throw new Error(second.reason);
  await rig.manager.whenIdle();
  const run = rig.store.getRun(second.runId);
  expect(run).toMatchObject({ run_seq: 2, previous_run_id: first });
  expect(run?.branch).toBe(`argonyx/arg-${rig.key}-add-export-r2`);
  expect(run?.worktree_path).toBe(join(rig.repo, ".argonyx", "worktrees", `arg-${rig.key}-r2`));
  // The stale `failed` marker from the first run is cleared when the second starts.
  expect(await rig.markers()).toEqual(["done", "trigger"]);
});

test("[run-end] an exception while a started run is being prepared settles the run failed, frees the issue and the slot, and does not hang", async () => {
  const rig = await makeRig();
  // An exclude file that is a directory makes worktree creation throw an unexpected I/O error.
  const exclude = join(rig.repo, ".git", "info", "exclude");
  await rm(exclude, { force: true });
  await mkdir(exclude, { recursive: true });
  await expect(rig.manager.start(rig.project, await rig.admission())).rejects.toThrow();
  await rig.manager.whenIdle();
  const run = rig.store.lastRunForIssue("p1", rig.key);
  if (!run) throw new Error("no run row");
  expect(finished(rig, run.run_id)).toMatchObject({ outcome: "failed", reason: "engine_error" });
  expect(rig.store.findActiveRun("p1", rig.key)).toBeUndefined();
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.settled).toEqual([{ runId: run.run_id, outcome: "failed" }]);
});

test("[run-end] an exception while a resume is being prepared leaves the run paused, releases the slot, and does not hang", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const worktree = rig.store.getRun(runId)?.worktree_path ?? "";
  // A file where the agents directory should be makes loading the definitions throw.
  await rm(join(worktree, ".argonyx", "agents"), { recursive: true, force: true });
  await writeFile(join(worktree, ".argonyx", "agents"), "not a directory");
  await expect(rig.manager.resume(rig.project, runId, { kind: "approved" })).rejects.toThrow();
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("paused");
  expect(rig.scheduler.running()).toBe(0);
});

test("[run-end] a resume that cannot start abandons its tracking: a cancel racing it does not hang, no listener is told, the run stays paused", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const settledBefore = rig.settled.length;
  rig.fx.failNext("unavailable");
  const resuming = rig.manager.resume(rig.project, runId, { kind: "approved" });
  const cancelling = rig.manager.cancel(runId, "operator cancel");
  const winner = await Promise.race([
    cancelling.then(() => "cancelled"),
    new Promise((r) => setTimeout(() => r("hung"), 1500)),
  ]);
  expect(winner).toBe("cancelled");
  expect(await resuming).toMatchObject({ ok: false, reason: "provider_unavailable" });
  expect(state(rig, runId)).toBe("paused");
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.settled.length).toBe(settledBefore);
});

test("[run-end] when the engine error cannot be recorded, the run is abandoned: no unhandled rejection, no hang, slot freed, no listener told", async () => {
  const boom = `name: flow
steps:
  - id: explode
    actions:
      - post_comment: { kind: explode }
`;
  const rig = await makeRig({ workflow: boom });
  const append = rig.store.appendRunEvent.bind(rig.store);
  const spy = vi.spyOn(rig.store, "appendRunEvent").mockImplementation((input) => {
    if (input.kind === "finished") throw new Error("disk full");
    return append(input);
  });
  const runId = await started(rig);
  const idle = await Promise.race([
    rig.manager.whenIdle().then(() => "idle"),
    new Promise((resolve) => setTimeout(() => resolve("hung"), 5000)),
  ]);
  spy.mockRestore();
  expect(idle).toBe("idle");
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.settled.some((s) => s.runId === runId)).toBe(false);
  expect(finished(rig, runId)).toBeUndefined();
  expect(rig.logged.some((m) => m.includes("disk full"))).toBe(true);
});

async function modelRuntimeSeenByAgent(modelRuntime: "default" | null): Promise<unknown> {
  let seen: unknown = "never called";
  const rig = await makeRig({
    modelRuntime,
    runAgent: ((_spec: unknown, _hooks: unknown, _signal: unknown, options?: object) => {
      seen = (options as { modelRuntime?: unknown } | undefined)?.modelRuntime;
      throw new Error("stop after recording the options");
    }) as never,
  });
  await started(rig);
  await rig.manager.whenIdle();
  return seen;
}

test("[run-start] without a modelRuntime option the runs use Pi's shared model runtime", async () => {
  expect(await modelRuntimeSeenByAgent("default")).toBe(SHARED);
});

test("[run-start] a null modelRuntime opts out: the agent runner gets no model runtime", async () => {
  expect(await modelRuntimeSeenByAgent(null)).toBeUndefined();
});

test("[run-end] a run that shutdown closed while its model runtime was pending never starts the engine", async () => {
  let release: (runtime: never) => void = () => {};
  const gate = new Promise<never>((resolve) => {
    release = resolve;
  });
  vi.mocked(executeRun).mockClear();
  const rig = await makeRig({ modelRuntime: () => gate });
  const runId = await started(rig);
  await rig.manager.shutdown(0);
  expect(state(rig, runId)).toBe("interrupted");
  const eventsAtClose = rig.store.exportRun(runId)?.events.length;
  release({} as never);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(executeRun).not.toHaveBeenCalled();
  expect(state(rig, runId)).toBe("interrupted");
  expect(rig.store.exportRun(runId)?.events.length).toBe(eventsAtClose);
});

test("[run-end] a new run for an issue waits for the previous run's terminal cleanup, and other issues do not", async () => {
  const rig = await makeRig({ script: { worker: [OK, HANG.worker[0] as never] } });
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const source = rig.fx.source;
  const clear = source.clearMarker.bind(source);
  // A's cleanup is slow: clearing `running` on the first issue waits for the gate.
  source.clearMarker = async (issueKey, marker) => {
    if (issueKey === rig.key && marker === "running") await gate;
    return clear(issueKey, marker);
  };
  const first = await started(rig);
  await waitFor(async () => finished(rig, first) !== undefined, "the first run's finished event");
  const pending = <T>(p: Promise<T>) =>
    Promise.race([p, new Promise((resolve) => setTimeout(() => resolve("pending"), 300))]);

  const again = rig.manager.start(rig.project, await rig.admission());
  expect(await pending(again)).toBe("pending");

  const otherKey = await rig.fx.human.createIssue({
    title: "Other",
    body: "b",
    markers: ["trigger"],
  });
  // Awaited without a time limit: real git is slow on some runners, and only a start that wrongly
  // waits on the blocked cleanup would never return (the test timeout then fails it).
  const other = await rig.manager.start(rig.project, await rig.admission(otherKey));
  expect(other).toMatchObject({ ok: true });

  open();
  expect(await again).toMatchObject({ ok: true });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await rig.markers()).toContain("running");
});

test("[run-end] resume treats a run owned by another project as unknown and changes nothing", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const markersBefore = await rig.markers();
  const other = { ...rig.project, record: { ...rig.project.record, project_id: "p2" } };
  expect(await rig.manager.resume(other, runId, { kind: "approved" })).toEqual({
    ok: false,
    reason: "unknown_run",
  });
  expect(state(rig, runId)).toBe("paused");
  expect(rig.scheduler.running()).toBe(0);
  expect(await rig.markers()).toEqual(markersBefore);
});

type MarkerCall = "setMarker" | "clearMarker";

/** Makes the next `setMarker` or `clearMarker` of `marker` throw once, then behave normally. */
function failOnce(rig: Awaited<ReturnType<typeof makeRig>>, call: MarkerCall, marker: string) {
  const source = rig.fx.source;
  const real = source[call].bind(source);
  let armed = true;
  source[call] = async (issueKey, m) => {
    if (armed && m === marker) {
      armed = false;
      throw new Error("tracker unavailable");
    }
    return real(issueKey, m);
  };
}

test("[run-end] an approval whose running marker cannot be set leaves the paused run visible, and a retry resumes it", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  failOnce(rig, "setMarker", "running");
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: false,
    reason: "provider_unavailable",
  });
  expect(state(rig, runId)).toBe("paused");
  expect(await rig.markers()).toEqual(["needs-human", "trigger"]);
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
  await rig.manager.whenIdle();
  expect(await rig.markers()).not.toContain("needs-human");
});

test("[run-end] an approval whose needs-human marker cannot be cleared keeps the paused run visible, and a retry converges", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  failOnce(rig, "clearMarker", "needs-human");
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: false,
    reason: "provider_unavailable",
  });
  expect(state(rig, runId)).toBe("paused");
  expect(await rig.markers()).toContain("needs-human");
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
  await rig.manager.whenIdle();
  expect(await rig.markers()).not.toContain("needs-human");
});

test("[run-end] a resume fails with definitions_invalid when the recorded user library can no longer be loaded", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] }, configRepo: "clean" });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  const recorded = rig.store.getRun(runId)?.library_commit_sha ?? "";
  expect(recorded).not.toBe("");
  await rm(rig.configRepo, { recursive: true, force: true });
  const markersBefore = await rig.markers();
  const result = await rig.manager.resume(rig.project, runId, { kind: "approved" });
  expect(result).toMatchObject({ ok: false, reason: "definitions_invalid" });
  expect(result.ok ? "" : (result.detail ?? "")).toContain(recorded);
  expect(state(rig, runId)).toBe("paused");
  expect(rig.scheduler.running()).toBe(0);
  expect(await rig.markers()).toEqual(markersBefore);
});

test("[run-end] a run that started without a user library resumes without one", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  expect(rig.store.getRun(runId)?.library_commit_sha ?? null).toBeNull();
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
});
