import { expect, test } from "vitest";
import { ProviderError } from "../../src/providers/errors.js";
import type { Issue, IssueSource } from "../../src/providers/types.js";
import { checkDependencies, MAX_CYCLE_FETCHES } from "../../src/watcher/dependencies.js";
import { makeWatchRig, type WatchRig } from "./rig.js";

async function issue(rig: WatchRig, body: string, title = "child") {
  return rig.fx.human.createIssue({ title, body, markers: ["trigger"] });
}
/** An issue that is not triggered, so it is only a dependency target. */
const plain = (rig: WatchRig, title: string, body = "x") =>
  rig.fx.human.createIssue({ title, body });

async function startOnlyThis(rig: WatchRig) {
  // The rig's default issue is a plain admissible one; take its trigger away for these tests.
  await rig.fx.human.removeMarker(rig.key, "trigger");
}

test("an open dependency skips the issue silently and records one blocked event per change", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const dep = await plain(rig, "dep");
  const child = await issue(rig, `Dependencies: #${dep}`);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  expect(await rig.markers(child)).toEqual(["trigger"]);
  expect(await rig.comments(child)).toEqual([]);
  const blocked = rig.store.providerEvents("p1", { issueRef: child, kind: "blocked" });
  expect(blocked).toHaveLength(1);
  expect(JSON.parse(blocked[0]?.detail ?? "{}").open).toEqual([dep]);
  expect(rig.lines.info.filter((l) => l.includes(`#${child} is waiting for #${dep}`))).toHaveLength(
    1,
  );
  // Polled again later with the same open set: no new event.
  rig.clock.advanceMinutes(5);
  await rig.poll();
  expect(rig.store.providerEvents("p1", { issueRef: child, kind: "blocked" })).toHaveLength(1);
});

test("waiting issues are rechecked at 1, 2, 4, 8 minutes up to the maximum and reset when the issue changes", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const dep = await plain(rig, "dep");
  const child = await issue(rig, `Dependencies: #${dep}`);
  const seen: number[] = [];
  for (let i = 0; i < 6; i++) {
    await rig.poll();
    const row = rig.store.getWaitingIssue("p1", child);
    seen.push(row?.backoff_minutes ?? -1);
    rig.clock.advanceMinutes(row?.backoff_minutes ?? 0);
  }
  expect(seen).toEqual([1, 2, 4, 8, 15, 15]);
  await rig.fx.advanceTime();
  await rig.fx.human.comment(child, "edited");
  await rig.poll();
  expect(rig.store.getWaitingIssue("p1", child)?.backoff_minutes).toBe(1);
});

test("a closed dependency releases the issue", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const dep = await plain(rig, "dep");
  const child = await issue(rig, `Dependencies: #${dep}`);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  await rig.fx.human.close(dep);
  rig.clock.advanceMinutes(1);
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
  expect(rig.store.getWaitingIssue("p1", child)).toBeUndefined();
});

test("dependency states for all due issues are fetched in one getIssueStates call", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const dep = await plain(rig, "dep");
  await issue(rig, `Dependencies: #${dep}`, "a");
  await issue(rig, `Dependencies: #${dep}`, "b");
  await issue(rig, "Dependencies: none", "c");
  await rig.poll();
  expect(rig.calls.get("getIssueStates")).toBe(1);
});

test.each([
  ["two lines", "Dependencies: none\nDependencies: #1"],
  ["a bare number", "Dependencies: 12"],
  ["a missing dependency", "Dependencies: #9999"],
])("%s fails the issue at admission with a notice", async (_name, body) => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const child = await issue(rig, body);
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  expect(await rig.markers(child)).toContain("failed");
  const comments = await rig.comments(child);
  expect(comments).toHaveLength(1);
  expect(comments[0]?.trim().split("\n").at(-1)).toMatch(/^argonyx-admission: bad_dependency:/);
  expect(rig.lines.warn.some((l) => l.includes("bad_dependency"))).toBe(true);
});

test("a self reference fails the issue", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const next = Number(rig.key) + 1; // the next key the provider hands out
  const child = await issue(rig, `Dependencies: #${next}`);
  expect(child).toBe(String(next));
  await rig.poll();
  expect(await rig.markers(child)).toContain("failed");
});

test("a dependency cycle fails the issue", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const a = String(Number(rig.key) + 1);
  const b = String(Number(rig.key) + 2);
  expect(await issue(rig, `Dependencies: #${b}`, "a")).toBe(a);
  expect(await plain(rig, "b", `Dependencies: #${a}`)).toBe(b);
  await rig.poll();
  expect(await rig.markers(a)).toContain("failed");
  expect((await rig.comments(a))[0]).toContain("cycle");
});

test("a transient provider error leaves the issue waiting with backoff and does not fail it", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const dep = await plain(rig, "dep");
  await rig.fx.human.close(dep);
  const child = await issue(rig, `Dependencies: #${dep}`);
  rig.override.getIssueStates = async () => {
    throw new ProviderError("transient", "network blip");
  };
  await rig.poll();
  expect(rig.settled).toHaveLength(0);
  expect(await rig.markers(child)).toEqual(["trigger"]);
  expect(rig.store.getWaitingIssue("p1", child)?.backoff_minutes).toBe(1);
  delete rig.override.getIssueStates;
  rig.clock.advanceMinutes(1);
  await rig.poll();
  expect(rig.settled).toHaveLength(1);
});

test("a legacy phrase without a Dependencies line records one dependency_hint per body hash and blocks nothing", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const child = await issue(rig, "This depends on issue #3 being done.");
  await rig.poll();
  expect(rig.settled).toHaveLength(1);
  expect(rig.store.providerEvents("p1", { issueRef: child, kind: "dependency_hint" })).toHaveLength(
    1,
  );
});

test("the cycle search fetches at most MAX_CYCLE_FETCHES issues and a wide graph simply waits", async () => {
  const rig = await makeWatchRig();
  const refs = Array.from({ length: 60 }, (_, i) => 100 + i);
  const base = {
    title: "t",
    updatedAt: "2026-03-01T12:00:00.000Z",
    createdAt: "2026-03-01T12:00:00.000Z",
    markers: new Set(["trigger"]),
    attributes: { labels: [] },
    state: "open",
    comments: [],
  } as const;
  let fetches = 0;
  const source = {
    getIssueStates: async (keys: readonly string[]) => new Map(keys.map((k) => [k, "open"])),
    getIssue: async (key: string): Promise<Issue> => {
      fetches += 1;
      return { ...base, key, body: "Dependencies: none" } as unknown as Issue;
    },
  } as unknown as IssueSource;
  const child = { ...base, key: "1", body: `Dependencies: ${refs.map((r) => `#${r}`).join(", ")}` };
  const verdicts = await checkDependencies({
    store: rig.store,
    source,
    logger: rig.deps.logger,
    projectId: "p1",
    issues: [child as unknown as Issue],
  });
  expect(fetches).toBeLessThanOrEqual(MAX_CYCLE_FETCHES);
  expect(verdicts.get("1")?.kind).toBe("waiting");
});

test("a closed issue on the path is a satisfied edge, not part of a cycle", async () => {
  const rig = await makeWatchRig();
  await startOnlyThis(rig);
  const a = String(Number(rig.key) + 1);
  const b = String(Number(rig.key) + 2);
  const c = String(Number(rig.key) + 3);
  // A depends on open B; B depends on C; C is closed and (stale) depends back on A.
  expect(await issue(rig, `Dependencies: #${b}`, "a")).toBe(a);
  expect(await plain(rig, "b", `Dependencies: #${c}`)).toBe(b);
  expect(await plain(rig, "c", `Dependencies: #${a}`)).toBe(c);
  await rig.fx.human.close(c);
  await rig.poll();
  expect(await rig.markers(a)).not.toContain("failed");
  expect(await rig.comments(a)).toEqual([]);
  const blocked = rig.store.providerEvents("p1", { issueRef: a, kind: "blocked" });
  expect(JSON.parse(blocked[0]?.detail ?? "{}").open).toEqual([b]);
});

test("the next project poll is no later than the earliest waiting deadline", async () => {
  // Interval 3, maximum 5: the waiting issue's checks fall between the project's 3-minute polls.
  const rig = await makeWatchRig({
    settingsYaml:
      "polling:\n  poll_interval_minutes: 3\n  poll_max_backoff_minutes: 5\nrouting:\n  default: flow\n",
  });
  await startOnlyThis(rig);
  const dep = await plain(rig, "dep");
  const child = await issue(rig, `Dependencies: #${dep}`);
  await rig.poll(); // t0: waiting, next check t0+3
  rig.clock.advanceMinutes(3);
  await rig.poll(); // t0+3: waiting, backoff 5, next check t0+8; the project's next poll is t0+6
  rig.clock.advanceMinutes(3);
  await rig.poll(); // t0+6: not due; a poll at t0+9 would be a minute late
  const deadline = rig.store.getWaitingIssue("p1", child)?.next_check_at ?? "";
  expect(rig.store.getPollSchedule("p1")?.next_poll_at).toBe(deadline);
  await rig.fx.human.close(dep);
  rig.clock.advanceMinutes(2);
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
});
