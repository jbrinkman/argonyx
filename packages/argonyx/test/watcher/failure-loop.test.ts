import { expect, test } from "vitest";
import { COMMENT_HEADERS, DETAILS_HEADING } from "../../src/actions/comment-shape.js";
import { openStore } from "../../src/db/open.js";
import type { RunOutcome } from "../../src/db/types.js";
import { pollProject } from "../../src/watcher/poll.js";
import { makeWatchRig, type WatchRig } from "./rig.js";

const MINUTE = 60_000;

/**
 * Records a finished earlier run for the rig's issue, with no `failed` marker intent (so the
 * failure is unconfirmed), as the manager would have left it when the marker write failed.
 */
function seedRun(rig: WatchRig, outcome: RunOutcome, previousRunId?: string): string {
  const created = rig.store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: rig.key,
    workflow: "flow",
    ...(previousRunId ? { previousRunId } : {}),
  });
  if (!created.ok) throw new Error("seed failed");
  rig.store.appendRunEvent({ runId: created.runId, kind: "finished", outcome });
  return created.runId;
}

/** Sets the watcher's clock to `ms` after the run finished, using the time the store recorded. */
function clockAfterFinish(rig: WatchRig, runId: string, ms: number): void {
  const finished = rig.store.runStateAt(runId);
  if (!finished) throw new Error("run has no finish time");
  rig.clock.now = new Date(Date.parse(finished) + ms);
}

test("AC1: an unconfirmed failure is not re-admitted before the 5 minute back-off, and is at 5 minutes", async () => {
  const rig = await makeWatchRig();
  const failed = seedRun(rig, "failed");
  clockAfterFinish(rig, failed, 4 * MINUTE + 59_000);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.run_id).toBe(failed);
  clockAfterFinish(rig, failed, 5 * MINUTE);
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.previous_run_id).toBe(failed);
});

test("AC1: the back-off doubles with each consecutive unconfirmed failure (10 minutes after the second)", async () => {
  const rig = await makeWatchRig();
  const first = seedRun(rig, "failed");
  const second = seedRun(rig, "failed", first);
  clockAfterFinish(rig, second, 9 * MINUTE + 59_000);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  clockAfterFinish(rig, second, 10 * MINUTE);
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
});

test("AC2: after 3 consecutive unconfirmed failures the issue is held with one notice across three polls and never re-admitted", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "failed", previous);
  if (!previous) throw new Error("seed failed");
  clockAfterFinish(rig, previous, 60 * MINUTE);
  for (let i = 0; i < 3; i++) {
    await rig.poll();
    rig.clock.now = new Date(rig.clock.now.getTime() + 60 * MINUTE);
  }
  expect(rig.settled).toHaveLength(0);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.run_id).toBe(previous);
  expect(await rig.markers()).toContain("needs-human");
  const comments = await rig.comments();
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain(`argonyx-admission: failure_loop:${previous}`);
  expect(comments[0]).toContain("max_consecutive_unconfirmed_failures");
  expect(rig.store.providerEvents("p1", { kind: "admission_failed" })).toHaveLength(1);
});

test("[AC2] [AC7] the held-issue notice is a punch-out: its first line says so, the next step comes before Details, and the trailer is last", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "failed", previous);
  if (!previous) throw new Error("seed failed");
  clockAfterFinish(rig, previous, 60 * MINUTE);
  await rig.poll();
  const lines = (await rig.comments())[0]?.split("\n") ?? [];
  expect(lines[0]).toBe(`[AI] ${COMMENT_HEADERS.punch_out}`);
  const at = lines.indexOf(DETAILS_HEADING);
  expect(at).toBeGreaterThan(0);
  const prose = lines.slice(0, at).join("\n");
  expect(prose).toContain("Remove needs-human, or re-apply the trigger, when the cause is fixed");
  expect(prose).not.toContain("failure_loop");
  expect(lines.at(-1)).toBe(`argonyx-admission: failure_loop:${previous}`);
});

test("AC4: removing needs-human after a confirmed hold starts a run with a fresh count", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "failed", previous);
  if (!previous) throw new Error("seed failed");
  clockAfterFinish(rig, previous, 60 * MINUTE);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  rig.clock.now = new Date(rig.clock.now.getTime() + 60 * MINUTE);
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.previous_run_id).toBeNull();
  expect(await rig.comments()).toHaveLength(1);
});

test("AC4: re-applying the trigger after a hold starts a run with a fresh count", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "failed", previous);
  if (!previous) throw new Error("seed failed");
  clockAfterFinish(rig, previous, 60 * MINUTE);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "trigger");
  await rig.fx.advanceTime();
  await rig.fx.human.addMarker(rig.key, "trigger");
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.previous_run_id).toBeNull();
});

test("CN1: a new store and watcher over the same database still hold the issue without a second notice", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "failed", previous);
  if (!previous) throw new Error("seed failed");
  clockAfterFinish(rig, previous, 60 * MINUTE);
  await rig.poll();
  expect(await rig.comments()).toHaveLength(1);

  const reopened = openStore(rig.dbPath, { durable: false });
  try {
    rig.clock.now = new Date(rig.clock.now.getTime() + 120 * MINUTE);
    await pollProject({ ...rig.deps, store: reopened }, rig.watched);
    await rig.manager.whenIdle();
    expect(rig.settled).toHaveLength(0);
    expect(await rig.markers()).toContain("needs-human");
    expect(await rig.comments()).toHaveLength(1);
    expect(reopened.lastRunForIssue("p1", rig.key)?.run_id).toBe(previous);
  } finally {
    reopened.close();
  }
});
