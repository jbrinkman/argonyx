import { existsSync } from "node:fs";
import { expect, test } from "vitest";
import { COMMENT_HEADERS } from "../../src/actions/comment-shape.js";
import { addSecretValue, resetSharedRedactor } from "../../src/db/redact.js";
import { GitError } from "../../src/git/types.js";
import { restoreRefName } from "../../src/plan/worktree.js";
import { ignoresAbort, makeRig, PAUSING, waitFor } from "./rig.js";

const HANG = { worker: [{ hang: true as const }] };

async function start(rig: Awaited<ReturnType<typeof makeRig>>) {
  const r = await rig.manager.start(rig.project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await waitFor(async () => (await rig.markers()).includes("running"), "running marker");
  return r.runId;
}

test("[cancel-shutdown] cancel finishes the run cancelled, leaves the trigger marker alone, clears running, and keeps the worktree", async () => {
  const rig = await makeRig({ script: HANG });
  const runId = await start(rig);
  await waitFor(() => rig.scripted.calls.length > 0, "the agent call");
  await rig.manager.cancel(runId, "operator asked");
  await rig.manager.whenIdle();
  expect(rig.store.getRunState(runId)).toBe("cancelled");
  expect(await rig.markers()).toEqual(["trigger"]);
  expect(existsSync(rig.store.getRun(runId)?.worktree_path ?? "")).toBe(true);
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.settled).toEqual([{ runId, outcome: "cancelled" }]);
});

test("[cancel-shutdown] cancelling a paused run finishes it cancelled and clears needs-human", async () => {
  const paused = `name: flow
punch_outs:
  approve: { message: "ok?" }
steps:
  - id: gate
    punch_out: approve
`;
  const rig = await makeRig({ workflow: paused });
  const r = await rig.manager.start(rig.project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await rig.manager.whenIdle();
  expect(await rig.markers()).toEqual(["needs-human", "trigger"]);
  await rig.manager.cancel(r.runId, "no longer wanted");
  expect(rig.store.getRunState(r.runId)).toBe("cancelled");
  expect(await rig.markers()).toEqual(["trigger"]);
  expect(rig.store.findActiveRun("p1", rig.key)).toBeUndefined();
});

test("[cancel-shutdown] shutdown closes a run that settles in the grace period as interrupted with reason shutdown and removes its unpushed worktree", async () => {
  const rig = await makeRig({ script: HANG });
  const runId = await start(rig);
  await waitFor(() => rig.scripted.calls.length > 0, "the agent call");
  const run = rig.store.getRun(runId);
  await rig.manager.shutdown(5000);
  const end = rig.store.exportRun(runId)?.events.find((e) => e.kind === "finished");
  expect(end).toMatchObject({ outcome: "interrupted", reason: "shutdown" });
  expect(existsSync(run?.worktree_path ?? "")).toBe(false);
  expect(await rig.markers()).toEqual(["trigger"]);
  expect(rig.store.findActiveRun("p1", rig.key)).toBeUndefined();
});

test("[cancel-shutdown] a cancel that arrives while the pause is being projected closes the run cancelled and clears needs-human", async () => {
  const rig = await makeRig({
    workflow: PAUSING,
    script: { worker: [{ ok: { status: "pass" } }] },
  });
  let reached = false;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The pause comment write blocks until the test lets it go.
  const source = Object.create(rig.project.issueSource);
  source.postComment = async (key: string, body: string) => {
    if (body.startsWith(COMMENT_HEADERS.punch_out)) {
      reached = true;
      await gate;
    }
    return rig.project.issueSource.postComment(key, body);
  };
  const project = { ...rig.project, issueSource: source };
  const r = await rig.manager.start(project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await waitFor(() => reached, "the pause comment write");
  const cancelling = rig.manager.cancel(r.runId, "operator asked");
  release();
  await cancelling;
  await rig.manager.whenIdle();
  expect(rig.store.getRunState(r.runId)).toBe("cancelled");
  expect(await rig.markers()).toEqual(["trigger"]);
  expect(rig.scheduler.running()).toBe(0);
  expect(rig.settled).toEqual([{ runId: r.runId, outcome: "cancelled" }]);
});

test("[cancel-shutdown] cancelling a paused run removes its restore ref", async () => {
  const rig = await makeRig({
    workflow: PAUSING,
    script: { worker: [{ ok: { status: "pass" } }] },
  });
  const r = await rig.manager.start(rig.project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await rig.manager.whenIdle();
  expect(rig.store.getRunState(r.runId)).toBe("paused");
  // The engine pins the saved scope tree at a scope pause; the pause itself is not scope-driven here.
  const pins = rig.git.repoAt(rig.repo).pins;
  pins.set(restoreRefName(r.runId), "tree-saved-at-pause");
  await rig.manager.cancel(r.runId, "no longer wanted");
  expect(rig.store.getRunState(r.runId)).toBe("cancelled");
  expect(pins.has(restoreRefName(r.runId))).toBe(false);
});

test("[cancel-shutdown] a cancel that arrives while the pause is being projected removes the restore ref", async () => {
  const rig = await makeRig({
    workflow: PAUSING,
    script: { worker: [{ ok: { status: "pass" } }] },
  });
  let reached = false;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const source = Object.create(rig.project.issueSource);
  source.postComment = async (key: string, body: string) => {
    if (body.startsWith(COMMENT_HEADERS.punch_out)) {
      reached = true;
      await gate;
    }
    return rig.project.issueSource.postComment(key, body);
  };
  const project = { ...rig.project, issueSource: source };
  const r = await rig.manager.start(project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await waitFor(() => reached, "the pause comment write");
  const pins = rig.git.repoAt(rig.repo).pins;
  pins.set(restoreRefName(r.runId), "tree-saved-at-pause");
  const cancelling = rig.manager.cancel(r.runId, "operator asked");
  release();
  await cancelling;
  await rig.manager.whenIdle();
  expect(rig.store.getRunState(r.runId)).toBe("cancelled");
  expect(pins.has(restoreRefName(r.runId))).toBe(false);
});

test("[cancel-shutdown] cancelling a paused run still finishes when removing the restore ref throws", async () => {
  const rig = await makeRig({
    workflow: PAUSING,
    script: { worker: [{ ok: { status: "pass" } }] },
  });
  const r = await rig.manager.start(rig.project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await rig.manager.whenIdle();
  rig.git.unpinRef = async () => {
    throw new GitError("git timed out");
  };
  await rig.manager.cancel(r.runId, "no longer wanted");
  expect(rig.store.getRunState(r.runId)).toBe("cancelled");
  expect(await rig.markers()).toEqual(["trigger"]);
  expect(rig.settled.at(-1)).toEqual({ runId: r.runId, outcome: "cancelled" });
});

test("[cancel-shutdown] a secret in a refused restore-ref removal is redacted in the warning", async () => {
  const secret = "synthetic-secret-value-123";
  addSecretValue(secret);
  try {
    const rig = await makeRig({
      workflow: PAUSING,
      script: { worker: [{ ok: { status: "pass" } }] },
    });
    const r = await rig.manager.start(rig.project, await rig.admission());
    if (!r.ok) throw new Error(r.reason);
    await rig.manager.whenIdle();
    rig.git.unpinRef = async () => ({ ok: false, error: `fatal: ${secret}` });
    await rig.manager.cancel(r.runId, "no longer wanted");
    const logged = rig.warnings.filter((w) => w.includes("restore ref"));
    expect(logged).toHaveLength(1);
    expect(logged.join("\n")).not.toContain(secret);
  } finally {
    resetSharedRedactor();
  }
});

// Temporary Windows-only skip: the aborted setup command is not always stopped there, so this fails
// intermittently on the Windows jobs. Tracked in https://github.com/jbrinkman/argonyx/issues/46,
// which removes this skip. It still runs on macOS and Linux.
test.skipIf(process.platform === "win32")(
  "[cancel-shutdown] shutdown during setup closes the run interrupted with reason shutdown, not cancelled",
  async () => {
    const rig = await makeRig({
      settingsYaml: `setup:
  - name: slow
    run: node -e "setTimeout(() => {}, 30000)"
`,
    });
    const runId = await start(rig);
    await waitFor(
      () => (rig.store.exportRun(runId)?.steps ?? []).some((s) => s.kind === "setup"),
      "the setup step",
    );
    const run = rig.store.getRun(runId);
    await rig.manager.shutdown(5000);
    const end = rig.store.exportRun(runId)?.events.find((e) => e.kind === "finished");
    expect(end).toMatchObject({ outcome: "interrupted", reason: "shutdown" });
    expect(existsSync(run?.worktree_path ?? "")).toBe(false);
    expect(rig.scheduler.running()).toBe(0);
    expect(await rig.markers()).toEqual(["trigger"]);
  },
);

test("[cancel-shutdown] shutdown closes runs that do not settle within the grace period as interrupted with reason shutdown and removes their unpushed worktrees", async () => {
  const rig = await makeRig({ runAgent: ignoresAbort });
  const runId = await start(rig);
  const run = rig.store.getRun(runId);
  const started = Date.now();
  await rig.manager.shutdown(100);
  expect(Date.now() - started).toBeLessThan(5000);
  const end = rig.store.exportRun(runId)?.events.find((e) => e.kind === "finished");
  expect(end).toMatchObject({ outcome: "interrupted", reason: "shutdown" });
  expect(existsSync(run?.worktree_path ?? "")).toBe(false);
  expect(rig.scheduler.running()).toBe(0);
  expect(await rig.markers()).toEqual(["trigger"]);
});

const SECRET_REASON = "operator asked token=hunter2hunter2";

test("[cancel-shutdown] a cancel reason is redacted in the log and the audit trail (active run)", async () => {
  const rig = await makeRig({ script: HANG });
  const runId = await start(rig);
  await waitFor(() => rig.scripted.calls.length > 0, "the agent call");
  await rig.manager.cancel(runId, SECRET_REASON);
  await rig.manager.whenIdle();
  expect(rig.infos.some((m) => m.includes("operator asked"))).toBe(true);
  expect([...rig.infos, ...rig.logged].join("\n")).not.toContain("hunter2hunter2");
  expect(JSON.stringify(rig.store.exportRun(runId)?.events)).not.toContain("hunter2hunter2");
});

test("[cancel-shutdown] a cancel reason is redacted in the log and the audit trail (paused run)", async () => {
  const rig = await makeRig({
    workflow: PAUSING,
    script: { worker: [{ ok: { status: "pass" } }] },
  });
  const r = await rig.manager.start(rig.project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await rig.manager.whenIdle();
  await rig.manager.cancel(r.runId, SECRET_REASON);
  expect(rig.store.getRunState(r.runId)).toBe("cancelled");
  expect([...rig.infos, ...rig.logged].join("\n")).not.toContain("hunter2hunter2");
  const end = rig.store.exportRun(r.runId)?.events.find((e) => e.kind === "finished");
  expect(end?.reason).toContain("operator asked");
  expect(JSON.stringify(rig.store.exportRun(r.runId)?.events)).not.toContain("hunter2hunter2");
});

test("[cancel-shutdown] a run that already failed durably keeps its worktree when the grace period ends during its failure projection", async () => {
  const rig = await makeRig({ script: { worker: [{ error: "model exploded" }] } });
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const source = rig.fx.source;
  const post = source.postComment.bind(source);
  // The failure comment is slow: the run is `failed` in SQLite but its cleanup is still running.
  source.postComment = async (key, body) => {
    await gate;
    return post(key, body);
  };
  const r = await rig.manager.start(rig.project, await rig.admission());
  if (!r.ok) throw new Error(r.reason);
  await waitFor(
    () => rig.store.getRunState(r.runId) === "failed",
    "the run to be recorded as failed",
  );
  const worktree = rig.store.getRun(r.runId)?.worktree_path ?? "";
  await rig.manager.shutdown(100);
  expect(rig.store.getRunState(r.runId)).toBe("failed");
  expect(rig.store.exportRun(r.runId)?.events.filter((e) => e.kind === "finished")).toHaveLength(1);
  expect(existsSync(worktree)).toBe(true);
  open();
  await rig.manager.whenIdle();
  expect(existsSync(worktree)).toBe(true);
  expect(rig.settled).toEqual([{ runId: r.runId, outcome: "failed" }]);
});
