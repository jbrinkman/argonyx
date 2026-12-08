import { expect, test } from "vitest";
import { ProviderError } from "../../src/providers/errors.js";
import { makeWatchRig } from "./rig.js";

test("candidates are admitted oldest trigger first, after a fresh getIssue each", async () => {
  const rig = await makeWatchRig({ perProjectCap: 1, script: { worker: [{ hang: true }] } });
  // The rig's own issue is the oldest trigger; a newer one is created after it.
  await rig.fx.advanceTime();
  const newer = await rig.fx.human.createIssue({ title: "newer", body: "x", markers: ["trigger"] });
  await rig.pollNow();
  expect(rig.store.lastRunForIssue("p1", rig.key)).toBeDefined();
  expect(rig.store.lastRunForIssue("p1", newer)).toBeUndefined();
  expect(rig.calls.get("getIssue")).toBeGreaterThanOrEqual(2);
  await rig.manager.shutdown(1000);
});

test("no_capacity stops admission for the project without error, logs one WARN and records one limit event, and no tracker comment is written", async () => {
  const rig = await makeWatchRig({ perProjectCap: 1, script: { worker: [{ hang: true }] } });
  await rig.fx.advanceTime();
  const waiting = await rig.fx.human.createIssue({
    title: "waits",
    body: "x",
    markers: ["trigger"],
  });
  rig.manager.onSettled(() => {});
  await rig.pollNow();
  rig.clock.advanceMinutes(1);
  await rig.pollNow();
  rig.clock.advanceMinutes(1);
  await rig.pollNow();
  const warns = rig.lines.warn.filter((l) => l.includes("LIMIT HIT"));
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain("concurrency.per_project");
  expect(warns[0]).toContain(`#${waiting}`);
  expect(warns[0]).toContain("1");
  expect(
    rig.store.recentLimitEvents("p1").filter((e) => e.limit_key === "concurrency_per_project"),
  ).toHaveLength(1);
  expect(await rig.comments(waiting)).toEqual([]);
  expect(await rig.markers(waiting)).toEqual(["trigger"]);
  await rig.manager.shutdown(1000);
});

test("capacity freeing logs one INFO line and the waiting issue starts", async () => {
  const rig = await makeWatchRig({
    perProjectCap: 1,
    script: { worker: [{ ok: { status: "pass" } }] },
  });
  // Hold the slot with a run started directly, then release it.
  const slot = rig.scheduler.tryAcquire("p1");
  expect(slot.ok).toBe(true);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  rig.scheduler.release("p1");
  rig.clock.advanceMinutes(1);
  await rig.poll();
  expect(rig.settled).toHaveLength(1);
  expect(rig.lines.info.filter((l) => l.includes("capacity is available again"))).toHaveLength(1);
});

test("active_run_exists is ignored", async () => {
  const rig = await makeWatchRig({ script: { worker: [{ hang: true }] } });
  await rig.manager.start(rig.project, await rig.admission());
  await rig.pollNow();
  expect(rig.lines.warn).toEqual([]);
  await rig.manager.shutdown(1000);
});

test("an issue that lost its trigger between the poll list and the fresh read is not started", async () => {
  const rig = await makeWatchRig();
  const real = rig.fx.source.getIssue.bind(rig.fx.source);
  rig.override.getIssue = async (key: string) => {
    const issue = await real(key);
    if (!issue) return issue;
    const markers = new Set(issue.markers);
    markers.delete("trigger");
    return { ...issue, markers };
  };
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  expect(rig.store.lastRunForIssue("p1", rig.key)).toBeUndefined();
});

test("a cap refusal lists only the issues waiting for capacity, and later issues still get their dependency handling", async () => {
  const rig = await makeWatchRig({ perProjectCap: 1, script: { worker: [{ hang: true }] } });
  const dep = await rig.fx.human.createIssue({ title: "dep", body: "x" });
  // Oldest first: the rig's own issue takes the only slot, then one that must wait for it, then
  // one held by an open dependency and one with a bad Dependencies line.
  await rig.fx.advanceTime();
  const waiting = await rig.fx.human.createIssue({ title: "w", body: "x", markers: ["trigger"] });
  await rig.fx.advanceTime();
  const blocked = await rig.fx.human.createIssue({
    title: "b",
    body: `Dependencies: #${dep}`,
    markers: ["trigger"],
  });
  await rig.fx.advanceTime();
  const bad = await rig.fx.human.createIssue({
    title: "x",
    body: "Dependencies: 12",
    markers: ["trigger"],
  });
  await rig.pollNow();
  const warns = rig.lines.warn.filter((l) => l.includes("LIMIT HIT"));
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain(`#${waiting}`);
  expect(warns[0]).not.toContain(`#${blocked}`);
  expect(warns[0]).not.toContain(`#${bad}`);
  // The issues after the refusal were still handled in the same poll.
  expect(rig.store.providerEvents("p1", { issueRef: blocked, kind: "blocked" })).toHaveLength(1);
  expect(await rig.markers(bad)).toContain("failed");
  await rig.manager.shutdown(1000);
});

test("the limit event records which settings supplied the cap that refused the run", async () => {
  const fromProject = await makeWatchRig({
    perProjectCap: 1,
    perProjectCapSource: "project_settings",
    script: { worker: [{ hang: true }] },
  });
  await fromProject.fx.advanceTime();
  await fromProject.fx.human.createIssue({ title: "w", body: "x", markers: ["trigger"] });
  await fromProject.pollNow();
  expect(fromProject.store.recentLimitEvents("p1").map((e) => e.source)).toEqual([
    "project_settings",
  ]);
  await fromProject.manager.shutdown(1000);

  const fromUser = await makeWatchRig({ perProjectCap: 1, script: { worker: [{ hang: true }] } });
  await fromUser.fx.advanceTime();
  await fromUser.fx.human.createIssue({ title: "w", body: "x", markers: ["trigger"] });
  await fromUser.pollNow();
  expect(fromUser.store.recentLimitEvents("p1").map((e) => e.source)).toEqual(["user_settings"]);
  await fromUser.manager.shutdown(1000);
});

test("a cap refusal is still reported when a later issue's handling throws", async () => {
  const rig = await makeWatchRig({ perProjectCap: 1, script: { worker: [{ hang: true }] } });
  await rig.fx.advanceTime();
  const waiting = await rig.fx.human.createIssue({ title: "w", body: "x", markers: ["trigger"] });
  await rig.fx.advanceTime();
  await rig.fx.human.createIssue({ title: "x", body: "Dependencies: 12", markers: ["trigger"] });
  // The bad issue's notice fails with a transient provider error, ending the loop early.
  rig.override.postComment = async () => {
    throw new ProviderError("transient", "try again");
  };
  await rig.pollNow();
  const warns = rig.lines.warn.filter((l) => l.includes("LIMIT HIT"));
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain(`#${waiting}`);
  expect(
    rig.store.recentLimitEvents("p1").filter((e) => e.limit_key === "concurrency_per_project"),
  ).toHaveLength(1);
  await rig.manager.shutdown(1000);
});
