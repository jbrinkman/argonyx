import { expect, test } from "vitest";
import { ProviderError } from "../../src/providers/errors.js";
import { makeWatchRig } from "./rig.js";

const events = (rig: Awaited<ReturnType<typeof makeWatchRig>>, kind: string) =>
  rig.store.recentLimitEvents().length >= 0 &&
  rig.store.providerEvents("p1", { kind: kind as never });

function projectEvents(rig: Awaited<ReturnType<typeof makeWatchRig>>) {
  return rig.store.projectStatus("p1");
}

test("a failing preflight records one unavailable event and doubles the backoff up to the maximum", async () => {
  const rig = await makeWatchRig();
  rig.override.preflight = async () => ({ ok: false, reason: "gh is not signed in" });
  const backoffs: number[] = [];
  for (let i = 0; i < 6; i++) {
    await rig.poll();
    const row = rig.store.getPollSchedule("p1");
    backoffs.push(row?.backoff_minutes ?? -1);
    rig.clock.advanceMinutes(row?.backoff_minutes ?? 0);
  }
  expect(backoffs).toEqual([1, 2, 4, 8, 15, 15]);
  expect(projectEvents(rig)).toBe("unavailable");
  expect(rig.store.projectUnavailableReason("p1")).toContain("gh is not signed in");
  expect(rig.lines.warn.filter((l) => l.includes("is unavailable"))).toHaveLength(1);
});

test("a recovered project records available and resets the backoff to the base interval", async () => {
  const rig = await makeWatchRig();
  rig.override.preflight = async () => ({ ok: false, reason: "down" });
  await rig.poll();
  rig.clock.advanceMinutes(1);
  await rig.poll();
  expect(rig.store.getPollSchedule("p1")?.backoff_minutes).toBe(2);
  delete rig.override.preflight;
  rig.clock.advanceMinutes(2);
  await rig.poll();
  expect(projectEvents(rig)).toBe("available");
  expect(rig.store.getPollSchedule("p1")?.backoff_minutes).toBe(1);
  expect(rig.lines.info.some((l) => l.includes("available again"))).toBe(true);
});

test("rate_limited uses retryAfterMs as a floor", async () => {
  const rig = await makeWatchRig();
  rig.override.listAdmittable = async () => {
    throw new ProviderError("rate_limited", "slow down", { retryAfterMs: 10 * 60_000 });
  };
  await rig.poll();
  const row = rig.store.getPollSchedule("p1");
  expect(row?.backoff_minutes).toBe(1);
  expect(new Date(row?.next_poll_at ?? 0).getTime()).toBeGreaterThanOrEqual(
    rig.clock.now.getTime() + 10 * 60_000,
  );
  expect(events(rig, "poll_error")).toHaveLength(1);
});

test("unauthorized marks the project unavailable", async () => {
  const rig = await makeWatchRig();
  rig.override.listAdmittable = async () => {
    throw new ProviderError("unauthorized", "token rejected");
  };
  await rig.poll();
  expect(projectEvents(rig)).toBe("unavailable");
});

test("a project path that is not a repository is unavailable, and the other projects keep being polled", async () => {
  const rig = await makeWatchRig();
  rig.store.registerProject({ projectId: "p2", alias: "gone", name: "Gone" });
  const gone = {
    ...rig.watched,
    record: { ...rig.watched.record, project_id: "p2", alias: "gone" },
    repoPath: `${rig.root}/missing`,
  };
  const { Watcher } = await import("../../src/watcher/watch.js");
  const watcher = new Watcher(rig.deps, [gone, rig.watched]);
  expect(await watcher.tick()).toEqual(["gone", "arg"]);
  await rig.manager.whenIdle();
  expect(rig.store.projectStatus("p2")).toBe("unavailable");
  expect(rig.store.projectUnavailableReason("p2")).toContain("not a git repository");
  expect(rig.settled).toHaveLength(1); // the healthy project admitted its issue
});

test("a project that was unavailable at startup is swept when it first becomes ready, before admission", async () => {
  const rig = await makeWatchRig();
  // A run a crash left `running`, with nothing driving it.
  const lost = rig.store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: rig.key,
    workflow: "flow",
  });
  if (!lost.ok) throw new Error("seed failed");
  rig.override.preflight = async () => ({ ok: false, reason: "down at startup" });
  await rig.watcher.sweep();
  expect(rig.store.getRunState(lost.runId)).toBe("running");
  delete rig.override.preflight;
  await rig.poll();
  expect(rig.store.getRunState(lost.runId)).toBe("interrupted");
  // The sweep ran first, so the issue was re-admitted as a new run.
  expect(rig.store.lastRunForIssue("p1", rig.key)?.run_id).not.toBe(lost.runId);
});

test("project settings the user's settings do not allow make the project unavailable, so failures never poll faster than successes", async () => {
  // A 20-minute interval against the inherited 15-minute maximum backoff.
  const rig = await makeWatchRig({
    settingsYaml: "routing:\n  default: flow\npolling:\n  poll_interval_minutes: 20\n",
  });
  await rig.poll();
  expect(rig.store.projectStatus("p1")).toBe("unavailable");
  expect(rig.store.projectUnavailableReason("p1")).toContain("poll_max_backoff_minutes");
  expect(rig.settled).toHaveLength(0);
  expect(rig.store.lastRunForIssue("p1", rig.key)).toBeUndefined();
});

test("a failed fetch is logged without any secret the remote's error echoed", async () => {
  const rig = await makeWatchRig();
  // A made-up, obviously fake token in the shape the redaction filter knows.
  const fake = `ghp_${"A".repeat(30)}`;
  rig.git.failOn("fetch", `fatal: unable to access 'https://user:${fake}@example.invalid/r.git'`);
  await rig.poll();
  const line = rig.lines.warn.find((l) => l.includes("git fetch origin"));
  expect(line).toBeDefined();
  expect(line).not.toContain(fake);
});
