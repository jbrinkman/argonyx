import { expect, test } from "vitest";
import { ProviderError } from "../../src/providers/errors.js";
import { waitFor } from "../runs/rig.js";
import { makeWatchRig, PAUSING } from "./rig.js";

async function paused(options: Parameters<typeof makeWatchRig>[0] = {}) {
  const rig = await makeWatchRig({ workflow: PAUSING, ...options });
  await rig.poll();
  await waitFor(
    () =>
      rig.store.getRunState(rig.store.lastRunForIssue("p1", rig.key)?.run_id ?? "") === "paused",
    "pause",
  );
  const runId = rig.store.lastRunForIssue("p1", rig.key)?.run_id as string;
  return { rig, runId };
}

test("paused, trigger present and needs-human present: nothing happens", async () => {
  const { rig, runId } = await paused();
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("paused");
});

test("paused, needs-human removed with the trigger present: approved, with the actor and time recorded", async () => {
  const { rig, runId } = await paused();
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("success");
  const resumed = rig.store.exportRun(runId)?.events.filter((e) => e.kind === "resumed");
  expect(resumed?.length).toBeGreaterThan(0);
  expect(resumed?.at(-1)?.at).toBeTruthy();
  const actions = rig.store.providerEvents("p1", { issueRef: rig.key, kind: "marker_changed" });
  expect(actions.map((a) => JSON.parse(a.detail ?? "{}").action)).toContain("approve");
});

test("paused, trigger removed: rejected", async () => {
  const { rig, runId } = await paused();
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "trigger");
  await rig.poll();
  expect(rig.store.getRunState(runId)).not.toBe("paused");
  expect(rig.store.getRunState(runId)).not.toBe("success");
  const actions = rig.store.providerEvents("p1", { issueRef: rig.key, kind: "marker_changed" });
  expect(actions.map((a) => JSON.parse(a.detail ?? "{}").action)).toContain("reject");
});

test("paused, a human removing both markers rejects the run even though the issue left the poll list", async () => {
  const { rig, runId } = await paused();
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "trigger");
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  expect((await rig.fx.source.listAdmittable()).map((i) => i.key)).not.toContain(rig.key);
  await rig.poll();
  expect(rig.store.getRunState(runId)).not.toBe("paused");
});

test("paused, issue closed: cancelled", async () => {
  const { rig, runId } = await paused();
  await rig.fx.human.close(rig.key);
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("cancelled");
});

test("running, trigger removed: cancelled", async () => {
  const rig = await makeWatchRig({ script: { worker: [{ hang: true }] } });
  const result = await rig.manager.start(rig.project, await rig.admission());
  expect(result.ok).toBe(true);
  const runId = rig.store.lastRunForIssue("p1", rig.key)?.run_id as string;
  await rig.fx.human.removeMarker(rig.key, "trigger");
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("cancelled");
  expect(
    rig.store.providerEvents("p1", { issueRef: rig.key, kind: "marker_changed" }),
  ).toHaveLength(1);
});

test("running, issue closed: cancelled", async () => {
  const rig = await makeWatchRig({ script: { worker: [{ hang: true }] } });
  await rig.manager.start(rig.project, await rig.admission());
  const runId = rig.store.lastRunForIssue("p1", rig.key)?.run_id as string;
  await rig.fx.human.close(rig.key);
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("cancelled");
});

test("a resume that finds no capacity changes nothing and is retried on the next poll", async () => {
  const { rig, runId } = await paused({
    globalCap: 1,
    script: { worker: [{ ok: { status: "pass" } }, { hang: true }] },
  });
  // Another run takes the only slot.
  const other = await rig.fx.human.createIssue({ title: "other", body: "x", markers: ["trigger"] });
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  const first = await rig.manager.start(rig.project, await rig.admission(other));
  expect(first.ok).toBe(true);
  await rig.pollNow();
  expect(rig.store.getRunState(runId)).toBe("paused");
  expect(rig.lines.warn.some((l) => l.includes("LIMIT HIT"))).toBe(true);
  await rig.manager.shutdown(1000);
});

test("cancelling a running run records who removed the trigger and why", async () => {
  const rig = await makeWatchRig({ script: { worker: [{ hang: true }] } });
  await rig.manager.start(rig.project, await rig.admission());
  const runId = rig.store.lastRunForIssue("p1", rig.key)?.run_id as string;
  await rig.fx.human.removeMarker(rig.key, "trigger");
  rig.override.markerEvents = async () => [
    { marker: "trigger", change: "removed", at: "2026-03-01T12:00:00.000Z", actor: "alice" },
  ];
  await rig.poll();
  const finished = rig.store.exportRun(runId)?.events.find((e) => e.kind === "finished");
  expect(finished?.outcome).toBe("cancelled");
  expect(finished?.reason).toBe("trigger_removed");
  expect(finished?.actor).toBe("alice");
  const action = rig.store.providerEvents("p1", { issueRef: rig.key, kind: "marker_changed" });
  expect(action.map((a) => a.actor)).toEqual(["alice"]);
  // The provider's own time for the removal is kept next to the time it was recorded.
  expect(JSON.parse(action[0]?.detail ?? "{}").marker_at).toBe("2026-03-01T12:00:00.000Z");
});

test("an approval records the actor who removed needs-human on the approved event", async () => {
  const { rig, runId } = await paused();
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  rig.override.markerEvents = async () => [
    { marker: "needs-human", change: "removed", at: "2026-03-01T12:00:00.000Z", actor: "bob" },
  ];
  await rig.poll();
  const approved = rig.store.exportRun(runId)?.events.filter((e) => e.kind === "approved");
  expect(approved?.at(-1)?.actor).toBe("bob");
});

test("a provider failure while reading a run's issue backs the project off and skips admission", async () => {
  const { rig } = await paused();
  const before = rig.calls.get("getIssue") ?? 0;
  rig.override.getIssue = async () => {
    throw new ProviderError("rate_limited", "slow down");
  };
  await rig.poll();
  expect(rig.store.getPollSchedule("p1")?.backoff_minutes).toBe(2);
  expect(rig.store.providerEvents("p1", { kind: "poll_error" })).toHaveLength(1);
  // Admission re-reads each candidate with getIssue; the only call is the failing reconcile read.
  expect((rig.calls.get("getIssue") ?? 0) - before).toBe(1);
});

test("paused, needs-human absent with no removal on record: not treated as approval", async () => {
  const { rig, runId } = await paused();
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(rig.key, "needs-human");
  // The provider reports no removal (lag, or the marker was never set): absence alone proves nothing.
  rig.override.markerEvents = async () => [];
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("paused");
  const actions = rig.store.providerEvents("p1", { issueRef: rig.key, kind: "marker_changed" });
  expect(actions.map((a) => JSON.parse(a.detail ?? "{}").action)).not.toContain("approve");
  delete rig.override.markerEvents;
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("success");
});

test("running, trigger removed, actor lookup fails: still cancelled with no actor, and the project backs off", async () => {
  const rig = await makeWatchRig({ script: { worker: [{ hang: true }] } });
  await rig.manager.start(rig.project, await rig.admission());
  const runId = rig.store.lastRunForIssue("p1", rig.key)?.run_id as string;
  await rig.fx.human.removeMarker(rig.key, "trigger");
  rig.override.markerEvents = async () => {
    throw new ProviderError("transient", "history unavailable");
  };
  await rig.poll();
  expect(rig.store.getRunState(runId)).toBe("cancelled");
  const finished = rig.store.exportRun(runId)?.events.find((e) => e.kind === "finished");
  expect(finished?.reason).toBe("trigger_removed");
  expect(finished?.actor ?? null).toBeNull();
  expect(rig.store.providerEvents("p1", { kind: "poll_error" })).toHaveLength(1);
});
