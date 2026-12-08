import { expect, test, vi } from "vitest";
import { addMinutes, effectivePolling, isDue, nextBackoff } from "../../src/watcher/schedule.js";
import { Watcher } from "../../src/watcher/watch.js";
import { makeWatchRig, type WatchRig } from "./rig.js";

/** Extra projects that are not repositories, so a poll of them is cheap and ends `unavailable`. */
function extraProjects(rig: WatchRig, aliases: string[]) {
  return aliases.map((alias) => {
    rig.store.registerProject({ projectId: `id-${alias}`, alias, name: alias });
    return {
      ...rig.watched,
      record: { ...rig.watched.record, project_id: `id-${alias}`, alias },
      repoPath: `${rig.root}/none-${alias}`,
    };
  });
}

test("projects are served round-robin from the one after the last served, and a project that is not due is skipped", async () => {
  const rig = await makeWatchRig();
  const [a, b, c] = extraProjects(rig, ["aa", "bb", "cc"]) as [
    WatchRig["watched"],
    WatchRig["watched"],
    WatchRig["watched"],
  ];
  const watcher = new Watcher(rig.deps, [a, b, c]);
  // Only bb is due.
  const later = addMinutes(rig.clock.now, 30).toISOString();
  rig.store.setPollSchedule({ project_id: "id-aa", next_poll_at: later, backoff_minutes: 1 });
  rig.store.setPollSchedule({ project_id: "id-cc", next_poll_at: later, backoff_minutes: 1 });
  expect(await watcher.tick()).toEqual(["bb"]);
  // Everything is due now: the order starts after bb.
  rig.clock.advanceMinutes(60);
  expect(await watcher.tick()).toEqual(["cc", "aa", "bb"]);
});

test("the first project served rotates across ticks when every project is due, so none is always last", async () => {
  const rig = await makeWatchRig();
  const [a, b, c] = extraProjects(rig, ["aa", "bb", "cc"]) as [
    WatchRig["watched"],
    WatchRig["watched"],
    WatchRig["watched"],
  ];
  const watcher = new Watcher(rig.deps, [a, b, c]);
  const firsts: string[] = [];
  for (let i = 0; i < 4; i++) {
    rig.clock.advanceMinutes(60);
    const polled = await watcher.tick();
    expect(polled).toHaveLength(3);
    firsts.push(polled[0] as string);
  }
  expect(firsts).toEqual(["aa", "bb", "cc", "aa"]);
});

test("run() ticks until the signal aborts, then shuts the manager down", async () => {
  const rig = await makeWatchRig();
  const shutdown = vi.spyOn(rig.manager, "shutdown");
  const controller = new AbortController();
  let sleeps = 0;
  const watcher = new Watcher(rig.deps, [rig.watched], {
    sleep: async (ms) => {
      expect(ms).toBe(5000);
      sleeps += 1;
      rig.clock.advanceMinutes(1);
      if (sleeps === 3) controller.abort();
    },
  });
  await watcher.run(controller.signal);
  expect(sleeps).toBe(3);
  expect(shutdown).toHaveBeenCalledWith(30_000);
});

test("run --once polls every project once ignoring the schedule, waits for started runs, and exits", async () => {
  const rig = await makeWatchRig();
  rig.store.setPollSchedule({
    project_id: "p1",
    next_poll_at: addMinutes(rig.clock.now, 600).toISOString(),
    backoff_minutes: 1,
  });
  const shutdown = vi.spyOn(rig.manager, "shutdown");
  await rig.watcher.runOnce();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(shutdown).toHaveBeenCalled();
});

test("an unexpected exception in one poll is logged and backs the project off without stopping the loop", async () => {
  const rig = await makeWatchRig();
  rig.override.listAdmittable = async () => {
    throw new Error("boom");
  };
  const [other] = extraProjects(rig, ["zz"]) as [WatchRig["watched"]];
  const watcher = new Watcher(rig.deps, [rig.watched, other]);
  expect(await watcher.tick()).toEqual(["arg", "zz"]);
  expect(rig.lines.warn.some((l) => l.includes("failed unexpectedly: boom"))).toBe(true);
  // The first failure waits one interval (spec 14: 1, 2, 4, 8 minutes, then the maximum).
  expect(rig.store.getPollSchedule("p1")?.backoff_minutes).toBe(1);
});

test("schedule helpers: project values override user values; backoff doubles to the maximum; due on time or change", () => {
  const user = { polling: { poll_interval_minutes: 1, poll_max_backoff_minutes: 15 } };
  expect(effectivePolling(user, { polling: { poll_interval_minutes: 3 } })).toEqual({
    interval: 3,
    maxBackoff: 15,
  });
  expect(effectivePolling(user, undefined)).toEqual({ interval: 1, maxBackoff: 15 });
  expect(nextBackoff(undefined, 1, 15)).toBe(1);
  expect(nextBackoff(8, 1, 15)).toBe(15);
  const row = {
    project_id: "p",
    issue_ref: "1",
    next_check_at: "2026-01-01T00:10:00.000Z",
    backoff_minutes: 1,
    last_updated_at: "u1",
  };
  expect(isDue(row, "u1", new Date("2026-01-01T00:09:00.000Z"))).toBe(false);
  expect(isDue(row, "u1", new Date("2026-01-01T00:10:00.000Z"))).toBe(true);
  expect(isDue(row, "u2", new Date("2026-01-01T00:00:00.000Z"))).toBe(true);
  expect(isDue(undefined, "u", new Date())).toBe(true);
});

test("after an unexpected exception the backoff stops at the project's own maximum, not the user's", async () => {
  const rig = await makeWatchRig({
    settingsYaml:
      "routing:\n  default: flow\npolling:\n  poll_interval_minutes: 1\n  poll_max_backoff_minutes: 3\n",
  });
  await rig.fx.human.removeMarker(rig.key, "trigger");
  const watcher = new Watcher(rig.deps, [rig.watched]);
  await watcher.tick(); // a successful poll: the project's values are now known
  rig.override.listAdmittable = async () => {
    throw new Error("boom");
  };
  const seen: number[] = [];
  for (let i = 0; i < 4; i++) {
    rig.clock.advanceMinutes(60);
    await watcher.tick();
    seen.push(rig.store.getPollSchedule("p1")?.backoff_minutes ?? -1);
  }
  expect(seen).toEqual([2, 3, 3, 3]);
});

test("an unexpected exception is logged without any secret its message carried", async () => {
  const rig = await makeWatchRig();
  const fake = `ghp_${"B".repeat(30)}`;
  rig.override.listAdmittable = async () => {
    throw new Error(`request to https://user:${fake}@example.invalid failed`);
  };
  const watcher = new Watcher(rig.deps, [rig.watched]);
  await watcher.tick();
  const line = rig.lines.warn.find((l) => l.includes("failed unexpectedly"));
  expect(line).toBeDefined();
  expect(line).not.toContain(fake);
});

test("runOnce stops waiting for runs and shuts the manager down when the signal aborts", async () => {
  const rig = await makeWatchRig();
  const shutdown = vi.spyOn(rig.manager, "shutdown");
  // A run that never finishes by itself: the wait is entered, then the signal aborts.
  let waiting: () => void = () => {};
  const entered = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  vi.spyOn(rig.manager, "whenIdle").mockImplementation(() => {
    waiting();
    return new Promise<void>(() => {});
  });
  const controller = new AbortController();
  const done = rig.watcher.runOnce(controller.signal);
  await entered;
  controller.abort();
  await done;
  expect(shutdown).toHaveBeenCalled();
});

test("runOnce admits nothing once the signal has aborted", async () => {
  const rig = await makeWatchRig();
  const shutdown = vi.spyOn(rig.manager, "shutdown");
  const controller = new AbortController();
  controller.abort();
  await rig.watcher.runOnce(controller.signal);
  expect(rig.calls.get("listAdmittable") ?? 0).toBe(0);
  expect(shutdown).toHaveBeenCalled();
});

test("an unexpected exception backs off from the project's interval, never below it", async () => {
  const rig = await makeWatchRig({
    settingsYaml:
      "polling:\n  poll_interval_minutes: 30\n  poll_max_backoff_minutes: 60\nrouting:\n  default: flow\n",
  });
  rig.override.listAdmittable = async () => {
    throw new Error("boom");
  };
  const watcher = new Watcher(rig.deps, [rig.watched]);
  await watcher.tick();
  expect(rig.store.getPollSchedule("p1")?.backoff_minutes).toBe(30);
  rig.clock.advanceMinutes(30);
  await watcher.tick();
  expect(rig.store.getPollSchedule("p1")?.backoff_minutes).toBe(60);
  // A stored value below a raised interval is lifted to it.
  rig.store.setPollSchedule({
    project_id: "p1",
    next_poll_at: rig.clock.now.toISOString(),
    backoff_minutes: 1,
  });
  await watcher.tick();
  expect(rig.store.getPollSchedule("p1")?.backoff_minutes).toBe(30);
});
