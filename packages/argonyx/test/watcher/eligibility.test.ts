import { expect, test } from "vitest";
import type { RunOutcome } from "../../src/db/types.js";
import { ProviderError } from "../../src/providers/errors.js";
import { isNewerThan } from "../../src/watcher/eligibility.js";
import { makeWatchRig, type WatchRig } from "./rig.js";

/** Records a finished earlier run for the rig's issue, as the manager would have left it. */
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

test("an issue whose last run failed, with the failed marker and an older trigger, is not admitted; re-adding the trigger makes it eligible", async () => {
  const rig = await makeWatchRig();
  seedRun(rig, "failed");
  await rig.fx.advanceTime();
  await rig.fx.source.setMarker(rig.key, "failed");
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "trigger");
  await rig.fx.advanceTime();
  await rig.fx.human.addMarker(rig.key, "trigger");
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  // The manager cleared the stale failed marker when it started the new run.
  expect(await rig.markers()).not.toContain("failed");
});

test("an interrupted last run is re-admitted automatically until max_consecutive_interruptions, then needs-human is set once with a comment", async () => {
  const rig = await makeWatchRig({ script: { worker: [{ hang: true }] } });
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "interrupted", previous);
  await rig.fx.advanceTime();
  // Three interruptions in a row is the cap (default 3): the fourth is not started.
  await rig.poll();
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  expect(await rig.markers()).toContain("needs-human");
  const comments = await rig.comments();
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("argonyx-admission: crash_loop:");
  expect(rig.store.providerEvents("p1", { kind: "admission_failed" })).toHaveLength(1);
});

test("an interrupted run below the cap is re-admitted with the chain kept", async () => {
  const rig = await makeWatchRig();
  const last = seedRun(rig, "interrupted");
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.previous_run_id).toBe(last);
});

test("a human removing needs-human after the cap starts a new run with a fresh count", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "interrupted", previous);
  await rig.fx.advanceTime();
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(rig.store.lastRunForIssue("p1", rig.key)?.previous_run_id).toBeNull();
  expect(await rig.comments()).toHaveLength(1);
});

test("a new trigger application resets the interruption count", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "interrupted", previous);
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "trigger");
  await rig.fx.advanceTime();
  await rig.fx.human.addMarker(rig.key, "trigger");
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(await rig.comments()).toEqual([]);
});

test("trigger times compare as instants, not strings (second precision against milliseconds)", () => {
  // GitHub omits milliseconds; the store always has them. "Z" sorts after ".", so a string
  // comparison calls the earlier trigger newer.
  expect(isNewerThan("2026-12-01T00:03:00Z", "2026-12-01T00:03:00.500Z")).toBe(false);
  expect(isNewerThan("2026-12-01T00:03:01Z", "2026-12-01T00:03:00.500Z")).toBe(true);
  expect(isNewerThan("2026-12-01T00:03:00.501Z", "2026-12-01T00:03:00.500Z")).toBe(true);
  expect(isNewerThan("not a time", "2026-12-01T00:03:00.500Z")).toBe(false);
  expect(isNewerThan("2026-12-01T00:03:00Z", "")).toBe(false);
});

test("a crash-loop hold that was never applied is retried, not mistaken for a human release", async () => {
  const rig = await makeWatchRig();
  let previous: string | undefined;
  for (let i = 0; i < 3; i++) previous = seedRun(rig, "interrupted", previous);
  await rig.fx.advanceTime();
  // The notice comment is posted but setting needs-human fails.
  rig.override.setMarker = async () => {
    throw new ProviderError("transient", "network blip");
  };
  await rig.poll();
  delete rig.override.setMarker;
  expect(await rig.comments()).toHaveLength(1);
  expect(await rig.markers()).not.toContain("needs-human");
  // The comment exists and the marker is absent, but nobody released anything.
  rig.clock.advanceMinutes(5);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  expect(await rig.markers()).toContain("needs-human");
  expect(await rig.comments()).toHaveLength(1);
  // A human removing the confirmed hold still starts a new run with a fresh count.
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
});
