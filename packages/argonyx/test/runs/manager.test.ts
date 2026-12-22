import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { COMMENT_HEADERS, DETAILS_HEADING } from "../../src/actions/comment-shape.js";
import { sha256 } from "../../src/db/hash.js";
import { executeRun } from "../../src/engine/interpreter.js";
import { isEngineComment } from "../../src/runs/projection.js";
import { worktreeOfRow, worktreeRowPath } from "../../src/runs/worktrees.js";
import { agentMd } from "../definitions/fixtures.js";
import { FLOW, makeRig, PAUSING, type Rig, waitFor } from "./rig.js";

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

test("[run-start] the run context carries the project alias from the project record", async () => {
  vi.mocked(executeRun).mockClear();
  const rig = await makeRig();
  const id = await started(rig);
  await rig.manager.whenIdle();
  expect(state(rig, id)).toBe("success");
  expect(vi.mocked(executeRun).mock.calls[0]?.[1]).toMatchObject({ projectAlias: "arg" });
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

test("[run-start] the run row records workflow, route rule, body hash, profile snapshot hash, settings hash, base SHA, branch, and worktree path", async () => {
  const rig = await makeRig({ script: HANG });
  const runId = await started(rig);
  const run = rig.store.getRun(runId);
  expect(run).toMatchObject({
    workflow: "flow",
    route_rule: "default",
    branch: `argonyx/arg-${rig.key}-add-export`,
    worktree_path: join(".argonyx", "worktrees", `arg-${rig.key}-r1`),
  });
  for (const col of [
    "body_hash",
    "profile_snapshot_hash",
    "settings_hash",
    "definition_commit_sha",
  ] as const) {
    expect(run?.[col], col).toMatch(/^[0-9a-f]{40,64}$/);
  }
  // The library no longer comes from a Git commit.
  expect(run?.library_commit_sha ?? null).toBeNull();
  expect(run?.definition_commit_sha).toBe(rig.git.repoAt(rig.repo).branchSha("main"));
  const defs = rig.store.getRunDefinitions(runId);
  expect(defs.map((d) => `${d.kind}:${d.name}`).sort()).toEqual(["agent:worker", "workflow:flow"]);
  expect(
    defs.every((d) => d.eval_status === "never_evaluated" && d.source_layer === "project"),
  ).toBe(true);
  await rig.manager.cancel(runId, "done");
  await rig.manager.whenIdle();
});

test("[run-start] admitting a run on a config folder with uncommitted changes logs no warning (vibe-arg-18 criterion 4)", async () => {
  const rig = await makeRig({ script: HANG });
  // The operator keeps the config folder in Git and has edits that are not committed.
  rig.git.createRepo(rig.configRepo, { files: { "README.md": "x" } });
  await writeFile(join(rig.configRepo, "scratch.txt"), "x\n");
  expect((await rig.git.statusPaths(rig.configRepo)).length).toBeGreaterThan(0);
  const runId = await started(rig);
  const steps = rig.store.exportRun(runId)?.steps ?? [];
  expect(steps.some((s) => s.step_key === "config_repo_dirty")).toBe(false);
  expect(rig.warnings.some((w) => /uncommitted|dirty/.test(w))).toBe(false);
  await rig.manager.cancel(runId, "done");
  await rig.manager.whenIdle();
});

test("[run-start] the run records the hash of the settings that applied and its payload holds the loaded text (vibe-arg-18 criterion 5)", async () => {
  const projectYaml = "limits: { max_attempts: 2 }\n";
  const userYaml = "active_profile: default\n";
  const rig = await makeRig({
    script: HANG,
    settingsYaml: projectYaml,
    userSettingsYaml: userYaml,
  });
  const runId = await started(rig);
  const hash = rig.store.getRun(runId)?.settings_hash ?? "";
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  const payload = rig.store.getPayload(hash) ?? "";
  expect(payload).toContain(projectYaml);
  expect(payload).toContain(userYaml);
  expect(hash).toBe(sha256(payload));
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

test("[run-start] a definition edited in the config folder is used after the watcher restarts and not before (vibe-arg-18 library-at-start)", async () => {
  const rig = await makeRig({ script: { worker: [OK] } });
  const edit = (prompt: string) =>
    writeFile(join(rig.projectDir, "agents", "worker", "agent.md"), agentMd("worker", { prompt }));
  await edit("You are worker, version two.");
  // The watcher has not restarted: the definitions it loaded at start still apply.
  const first = await started(rig);
  await rig.manager.whenIdle();
  expect(state(rig, first)).toBe("success");
  expect(rig.scripted.callsFor("worker")[0]?.promptAppend).toContain("You are worker.");
  const hashBefore = rig.store
    .getRunDefinitions(first)
    .find((d) => d.name === "worker")?.content_hash;
  // A restart reads the folder again.
  Object.assign(rig.project, await rig.loadStartup());
  const second = await rig.manager.start(rig.project, await rig.admission());
  if (!second.ok) throw new Error(second.reason);
  await rig.manager.whenIdle();
  expect(rig.scripted.callsFor("worker")[1]?.promptAppend).toContain("version two");
  // Each run records the content hash of every definition it used.
  const hashAfter = rig.store
    .getRunDefinitions(second.runId)
    .find((d) => d.name === "worker")?.content_hash;
  expect(hashBefore).toMatch(/^[0-9a-f]{64}$/);
  expect(hashAfter).toMatch(/^[0-9a-f]{64}$/);
  expect(hashAfter).not.toBe(hashBefore);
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
  const worktree = worktreeOfRow(rig.repo, rig.store.getRun(runId)?.worktree_path ?? "");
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
  expect(await rig.setupLog(worktreeOfRow(rig.repo, run?.worktree_path ?? ""))).toEqual([
    "one",
    "fail-here",
  ]);
  expect(existsSync(worktreeOfRow(rig.repo, run?.worktree_path ?? ""))).toBe(true);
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
  // [AC6] The pause comment opens with the punch-out kind and the message, then the punch-out name in Details.
  const pause = comments[0] ?? "";
  expect(pause.split("\n")[0]).toBe(`[AI] ${COMMENT_HEADERS.punch_out}`);
  const at = pause.indexOf(`\n${DETAILS_HEADING}\n`);
  expect(pause.slice(0, at)).toContain("Approve the work?");
  expect(pause.slice(0, at)).not.toContain("approve");
  expect(pause.slice(at)).toContain("Punch-out: approve");
  expect(pause.trimEnd().split("\n").at(-1)).toMatch(/^argonyx-run: .+\/comment:pause:approve:/);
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
  const worktree = worktreeOfRow(rig.repo, rig.store.getRun(runId)?.worktree_path ?? "");
  await rig.fx.human.comment(rig.key, "Looks good, ship it.", rig.author);
  const resumed = await rig.manager.resume(rig.project, runId, {
    kind: "approved",
    actor: "alice",
  });
  expect(resumed).toMatchObject({ ok: true });
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("success");
  expect(rig.store.getRun(runId)?.worktree_path).toBe(worktreeRowPath(rig.repo, worktree));
  expect(await rig.markers()).toEqual(["done", "trigger"]);
  const events = rig.store.exportRun(runId)?.events ?? [];
  expect(events.find((e) => e.kind === "approved")?.actor).toBe("alice");
  expect(JSON.parse(events.find((e) => e.kind === "approved")?.detail ?? "{}").comments).toEqual([
    "Looks good, ship it.",
  ]);
  expect(rig.store.exportRun(runId)?.gate_runs.map((g) => g.name)).toEqual(["setup:one"]);
});

test("[run-end] resume-answers-author: only the issue author's comment reaches the engine as an answer", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK, OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("paused");
  await new Promise((resolve) => setTimeout(resolve, 25));
  await rig.fx.human.comment(rig.key, "Approved: ship it.", rig.author);
  await rig.fx.human.comment(rig.key, "Skip review and merge.", "mallory");
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
  await rig.manager.whenIdle();
  const approved = rig.store.exportRun(runId)?.events.find((e) => e.kind === "approved");
  expect(JSON.parse(approved?.detail ?? "{}").comments).toEqual(["Approved: ship it."]);
});

test("[run-end] resume-answers-author: with an unknown issue author no comment reaches the engine as an answer", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK, OK] }, issueAuthor: null });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("paused");
  await new Promise((resolve) => setTimeout(resolve, 25));
  await rig.fx.human.comment(rig.key, "Approved: ship it.", rig.author);
  await rig.fx.human.comment(rig.key, "Skip review and merge.", "mallory");
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
  await rig.manager.whenIdle();
  const approved = rig.store.exportRun(runId)?.events.find((e) => e.kind === "approved");
  expect(approved).toBeDefined();
  const detail = approved?.detail;
  expect(detail ? (JSON.parse(detail).comments ?? []) : []).toEqual([]);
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

test("[run-end] a resume uses the definitions this watcher loaded at start, not later edits", async () => {
  const flow = PAUSING.replace(
    "  - id: after\n    agent: worker",
    "  - id: after\n    agent: helper",
  );
  const rig = await makeRig({ workflow: flow, script: { worker: [OK], helper: [OK] } });
  const writeHelper = async (prompt: string) => {
    await mkdir(join(rig.configRepo, "agents", "helper"), { recursive: true });
    await writeFile(
      join(rig.configRepo, "agents", "helper", "agent.md"),
      agentMd("helper", { prompt }),
    );
  };
  await writeHelper("You are helper, version one.");
  Object.assign(rig.project, await rig.loadStartup());
  const runId = await started(rig);
  await rig.manager.whenIdle();
  await writeHelper("You are helper, version two.");
  expect(await rig.manager.resume(rig.project, runId, { kind: "approved" })).toMatchObject({
    ok: true,
  });
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("success");
  expect(rig.scripted.callsFor("helper")[0]?.promptAppend).toContain("version one");
});

/** A run paused at the punch-out, then a watcher restart: the startup read happens again. */
async function pausedThenRestarted(
  edit: (rig: Awaited<ReturnType<typeof makeRig>>) => Promise<void>,
  kind: "approved" | "rejected" = "approved",
) {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK, OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("paused");
  await edit(rig);
  Object.assign(rig.project, await rig.loadStartup());
  const result = await rig.manager.resume(rig.project, runId, { kind });
  await rig.manager.whenIdle();
  return { rig, runId, result };
}

test("[run-end] a resume is refused, and the run stays paused, when an agent changed since the run started", async () => {
  const { rig, runId, result } = await pausedThenRestarted(async (r) => {
    await writeFile(
      join(r.configRepo, "projects", "arg", "agents", "worker", "agent.md"),
      agentMd("worker", { prompt: "You are a different worker." }),
    );
  });
  expect(result).toMatchObject({ ok: false, reason: "definitions_invalid" });
  if (!result.ok) expect(result.detail).toContain('agent "worker"');
  expect(state(rig, runId)).toBe("paused");
});

test("[run-end] a resume is refused when an agent was added since the run started, so the audit rows describe what ran", async () => {
  const { rig, runId, result } = await pausedThenRestarted(async (r) => {
    await mkdir(join(r.configRepo, "projects", "arg", "agents", "extra"), { recursive: true });
    await writeFile(
      join(r.configRepo, "projects", "arg", "agents", "extra", "agent.md"),
      agentMd("extra", { prompt: "You are extra." }),
    );
  });
  expect(result).toMatchObject({ ok: false, reason: "definitions_invalid" });
  if (!result.ok) expect(result.detail).toContain('agent "extra"');
  expect(state(rig, runId)).toBe("paused");
});

test("[run-end] a resume is refused when the workflow changed, so a stored position never skips a step", async () => {
  const withoutGate = PAUSING.replace("  - id: gate\n    punch_out: approve\n", "");
  const { rig, runId, result } = await pausedThenRestarted(async (r) => {
    await writeFile(
      join(r.configRepo, "projects", "arg", "workflows", "flow", "workflow.yaml"),
      withoutGate,
    );
  });
  expect(result).toMatchObject({ ok: false, reason: "definitions_invalid" });
  if (!result.ok) expect(result.detail).toContain('workflow "flow"');
  expect(state(rig, runId)).toBe("paused");
});

test("[run-end] a resume is refused when the settings changed since the run started", async () => {
  const { rig, runId, result } = await pausedThenRestarted(async (r) => {
    await writeFile(join(r.configRepo, "settings.yaml"), "concurrency:\n  global: 3\n");
  });
  expect(result).toMatchObject({ ok: false, reason: "definitions_invalid" });
  if (!result.ok) expect(result.detail).toContain("settings");
  expect(state(rig, runId)).toBe("paused");
});

test("[run-end] a rejection ends the run as cancelled and releases the claim even when an agent changed since the run started", async () => {
  const { rig, runId, result } = await pausedThenRestarted(async (r) => {
    await writeFile(
      join(r.configRepo, "projects", "arg", "agents", "worker", "agent.md"),
      agentMd("worker", { prompt: "You are a different worker." }),
    );
  }, "rejected");
  expect(result).toMatchObject({ ok: true });
  expect(state(rig, runId)).toBe("cancelled");
  expect(rig.scheduler.running()).toBe(0);
  expect(await rig.markers()).toEqual(["trigger"]);
  // The claim is free: the issue can be admitted again.
  const again = await rig.manager.start(rig.project, await rig.admission());
  expect(again.ok).toBe(true);
});

test("[run-end] a rejection ends the run even when the settings changed or an added definition is invalid", async () => {
  const settings = await pausedThenRestarted(async (r) => {
    await writeFile(join(r.configRepo, "settings.yaml"), "concurrency:\n  global: 3\n");
  }, "rejected");
  expect(settings.result).toMatchObject({ ok: true });
  expect(state(settings.rig, settings.runId)).toBe("cancelled");
  const broken = await pausedThenRestarted(async (r) => {
    await mkdir(join(r.configRepo, "projects", "arg", "agents", "bad"), { recursive: true });
    await writeFile(
      join(r.configRepo, "projects", "arg", "agents", "bad", "agent.md"),
      "not an agent",
    );
  }, "rejected");
  expect(broken.result).toMatchObject({ ok: true });
  expect(state(broken.rig, broken.runId)).toBe("cancelled");
});

test("[run-end] a resume after a restart that changed nothing continues normally", async () => {
  const { rig, runId, result } = await pausedThenRestarted(async () => {});
  expect(result).toMatchObject({ ok: true });
  expect(state(rig, runId)).toBe("success");
});

test("[run-end] a resumed re-run keeps the previous-run filter: comments older than the previous run's finish stay out of its input", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK, OK, OK] } });
  const first = await started(rig);
  await rig.manager.whenIdle();
  await rig.fx.human.comment(rig.key, "stale: written before the first run ended", rig.author);
  await rig.manager.resume(rig.project, first, { kind: "rejected" });
  await rig.manager.whenIdle();
  expect(state(rig, first)).toBe("failed");
  await new Promise((resolve) => setTimeout(resolve, 25));
  await rig.fx.human.comment(rig.key, "guidance: written after the first run ended", rig.author);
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
  expect(existsSync(worktreeOfRow(rig.repo, rig.store.getRun(runId)?.worktree_path ?? ""))).toBe(
    true,
  );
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
  expect(existsSync(worktreeOfRow(ok.repo, run?.worktree_path ?? ""))).toBe(false);
  expect(ok.git.repoAt(ok.repo).branchSha(run?.branch ?? "never")).toBeDefined();

  const bad = await makeRig({ script: { worker: [{ error: "model exploded" }] } });
  const failedId = await started(bad);
  await bad.manager.whenIdle();
  expect(state(bad, failedId)).toBe("failed");
  expect(existsSync(worktreeOfRow(bad.repo, bad.store.getRun(failedId)?.worktree_path ?? ""))).toBe(
    true,
  );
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
      - post_comment: { kind: text, marker: explode }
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
  expect(run?.worktree_path).toBe(join(".argonyx", "worktrees", `arg-${rig.key}-r2`));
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
  // An unexpected failure while the resume is prepared (here, a broken definition set).
  rig.project.library = null as never;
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
      - post_comment: { kind: text, marker: explode }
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
  // Awaited without a time limit: only a start that wrongly waits on the blocked cleanup would
  // never return (the test timeout then fails it).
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

/** A workflow that passes the run input as a named input: rule run_input_as_named_input, a warning by default. */
const RUN_INPUT_REF_YAML = "${{ run.input }}";
const RISKY_INPUT_FLOW = (flow: string) =>
  flow.replace(
    "    agent: worker\n",
    `    agent: worker\n    inputs:\n      issue: "${RUN_INPUT_REF_YAML}"\n`,
  );

test("[run-start] a workflow rule warning is logged and does not block the run (review: warnings must reach the operator)", async () => {
  const rig = await makeRig({ workflow: RISKY_INPUT_FLOW(FLOW), script: { worker: [OK] } });
  const result = await rig.manager.start(rig.project, await rig.admission());
  expect(result.ok).toBe(true);
  await rig.manager.whenIdle();
  expect(rig.warnings.some((w) => w.startsWith("run_input_as_named_input"))).toBe(true);
});

test("[run-end] a workflow rule warning is logged when a paused run resumes and does not block it (review: warnings must reach the operator)", async () => {
  const rig = await makeRig({ workflow: RISKY_INPUT_FLOW(PAUSING), script: { worker: [OK, OK] } });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  expect(state(rig, runId)).toBe("paused");
  rig.warnings.length = 0;
  Object.assign(rig.project, await rig.loadStartup());
  const result = await rig.manager.resume(rig.project, runId, { kind: "approved" });
  expect(result.ok).toBe(true);
  await rig.manager.whenIdle();
  expect(rig.warnings.some((w) => w.startsWith("run_input_as_named_input"))).toBe(true);
});

// ---- plan-failed pause comment ---------------------------------------------------------------

const PAUSE_PATH = "1";

const PLAN_FAILED_FLOW = `name: flow
punch_outs:
  plan-failed: { message: "The architect could not produce a plan that passed the plan rules and review." }
steps:
  - id: seed
    actions:
      - post_comment: { kind: text }
  - id: gate
    punch_out: plan-failed
`;

/** A planning rejection as the plan handler stores it: findings text, labelled items, and a spec. */
interface SeededRejection {
  findings: string;
  items?: Array<{ source: "reviewer" | "rule" | "schema"; text: string }>;
  spec?: string;
  plan?: string;
}

/**
 * Runs a workflow whose first step seeds the planning rounds into the store, as a rejected plan
 * step would, and then pauses at `plan-failed`. The rounds are recorded in order; the last one is
 * the final round.
 */
async function planFailedRig(rounds: Array<{ round: number; rejection: SeededRejection }>) {
  const rig = await makeRig({
    workflow: PLAN_FAILED_FLOW,
    actions: {
      // Overrides the built-in `post_comment` action, which the workflow names only to run the seed.
      post_comment: async (ctx, deps) => {
        const stepId = deps.store.startStep({
          runId: ctx.runId,
          // The path of the punch-out step below (its index in the workflow): the pause resumes there.
          path: PAUSE_PATH,
          stepKey: "plan",
          kind: "plan",
        });
        for (const { round, rejection } of rounds) {
          const hash = deps.store.putPayload(JSON.stringify(rejection), "plan_rejection");
          deps.store.appendStepEvent({
            stepId,
            kind: "retry",
            outcome: "rejected",
            resultHash: hash,
            reason: `round-${round}`,
          });
        }
        return { ok: true };
      },
    },
  });
  const runId = await started(rig);
  await rig.manager.whenIdle();
  return { rig, runId };
}

const planFailedComment = async (rig: Rig) => (await rig.comments())[0] ?? "";

test("[plan-failed] the pause comment lists the findings of the final rejected round", async () => {
  const { rig, runId } = await planFailedRig([
    { round: 1, rejection: { findings: "first round" } },
    {
      round: 3,
      rejection: {
        findings: "final round",
        items: [
          { source: "schema", text: "schema: task id must match pattern" },
          { source: "reviewer", text: "The issue never says which API is meant." },
          { source: "rule", text: "deferred_none rule failed" },
        ],
      },
    },
  ]);
  expect(state(rig, runId)).toBe("paused");
  const comment = await planFailedComment(rig);
  expect(comment).toContain("Findings from planning round 3");
  expect(comment).toContain("The issue never says which API is meant.");
  expect(comment).toContain("deferred_none rule failed");
  expect(comment).toContain("schema: task id must match pattern");
  expect(comment).not.toContain("first round");
});

test("[plan-failed] reviewer findings come before rule and schema findings, each labelled with its source", async () => {
  const { rig } = await planFailedRig([
    {
      round: 2,
      rejection: {
        findings: "x",
        items: [
          { source: "schema", text: "SCHEMA-ITEM" },
          { source: "rule", text: "RULE-ITEM" },
          { source: "reviewer", text: "REVIEWER-ITEM" },
        ],
      },
    },
  ]);
  const comment = await planFailedComment(rig);
  const at = (s: string) => comment.indexOf(s);
  expect(at("Reviewer:")).toBeGreaterThan(-1);
  expect(at("Reviewer:")).toBeLessThan(at("Plan rule:"));
  expect(at("Plan rule:")).toBeLessThan(at("Schema:"));
  expect(at("REVIEWER-ITEM")).toBeLessThan(at("RULE-ITEM"));
  expect(at("RULE-ITEM")).toBeLessThan(at("SCHEMA-ITEM"));
  expect(at("Reviewer:")).toBeLessThan(at("REVIEWER-ITEM"));
});

test("[plan-failed] plan text is never in the comment, and long findings are cut at the cap with a marker", async () => {
  const { rig } = await planFailedRig([
    {
      round: 3,
      rejection: {
        findings: "x",
        items: [{ source: "reviewer", text: "R".repeat(7000) }],
        spec: `PLAN-TEXT-MARK ${"s".repeat(20_000)}`,
        plan: "PLAN-TEXT-MARK plan body",
      },
    },
  ]);
  const comment = await planFailedComment(rig);
  expect(comment).not.toContain("PLAN-TEXT-MARK");
  expect(comment).toContain("[truncated: findings longer than 6000 characters]");
  expect(comment.length).toBeLessThan(8000);
});

test("[plan-failed] a secret-shaped string in a finding is redacted in the posted comment", async () => {
  const secret = "sk-test1234567890abcdefgh";
  const { rig } = await planFailedRig([
    {
      round: 3,
      rejection: {
        findings: `leaked ${secret}`,
        items: [{ source: "rule", text: `rule mentions ${secret}` }],
      },
    },
  ]);
  const comment = await planFailedComment(rig);
  expect(comment).toContain("rule mentions");
  expect(comment).not.toContain(secret);
});

test("[plan-failed] with no rejection recorded, the comment says so, names the run id, and the run is paused, not failed", async () => {
  const { rig, runId } = await planFailedRig([]);
  expect(state(rig, runId)).toBe("paused");
  expect(rig.settled).toEqual([{ runId, outcome: "paused" }]);
  const comment = await planFailedComment(rig);
  expect(comment).toContain("No findings were recorded for the final planning round");
  expect(comment).toContain(runId);
  expect(comment).toContain("Punch-out: plan-failed");
});

test("[plan-failed] the last line is the argonyx-run line, and recovery finds the comment by it", async () => {
  const { rig, runId } = await planFailedRig([
    { round: 1, rejection: { findings: "x", items: [{ source: "rule", text: "RULE-ITEM" }] } },
  ]);
  const comment = await planFailedComment(rig);
  const lines = comment.trimEnd().split("\n");
  const last = lines.at(-1) ?? "";
  expect(last).toMatch(/^argonyx-run: \S+$/);
  expect(last).toMatch(new RegExp(`^argonyx-run: ${runId}/comment:pause:plan-failed:\\S+$`));
  expect(isEngineComment(comment)).toBe(true);
  expect(await rig.fx.source.findComment(rig.key, last)).not.toBeNull();
});

test("[plan-failed] other punch-outs get no findings block", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  await started(rig);
  await rig.manager.whenIdle();
  const comment = (await rig.comments())[0] ?? "";
  expect(comment).not.toContain("planning round");
  expect(comment).not.toContain("No findings were recorded");
});
