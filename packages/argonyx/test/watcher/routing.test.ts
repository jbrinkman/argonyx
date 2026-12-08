import { expect, test } from "vitest";
import { chooseRoute } from "../../src/watcher/routing.js";
import { makeWatchRig } from "./rig.js";

const routing = {
  routes: [
    { match: { labels: ["docs"] }, workflow: "docs-flow" },
    { match: { labels: ["bug", "urgent"] }, workflow: "hotfix" },
    { match: { type: "bug" }, workflow: "bugfix" },
  ],
  default: "issue-to-pr",
};

test("the first matching route wins, and default applies when none match", () => {
  expect(chooseRoute({ labels: ["docs", "bug", "urgent"] }, routing)).toEqual({
    workflow: "docs-flow",
    rule: "routes[0]",
  });
  expect(chooseRoute({ labels: ["bug", "urgent"] }, routing)).toEqual({
    workflow: "hotfix",
    rule: "routes[1]",
  });
  expect(chooseRoute({ labels: ["bug"] }, routing).workflow).toBe("issue-to-pr");
  expect(chooseRoute({ labels: [], type: "bug" }, routing)).toEqual({
    workflow: "bugfix",
    rule: "routes[2]",
  });
  expect(chooseRoute({ labels: [] }, routing).rule).toBe("default");
});

test("a route naming a missing workflow fails the issue with a notice and does not fall back", async () => {
  const rig = await makeWatchRig({
    settingsYaml:
      "routing:\n  routes:\n    - match: { labels: [ghost] }\n      workflow: nowhere\n  default: flow\n",
  });
  const key = await rig.fx.human.createIssue({
    title: "g",
    body: "x",
    labels: ["ghost"],
    markers: ["trigger"],
  });
  await rig.poll();
  await rig.poll();
  expect(await rig.markers(key)).toContain("failed");
  const comments = await rig.comments(key);
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("nowhere");
  expect(rig.store.lastRunForIssue("p1", key)).toBeUndefined();
  expect(rig.store.providerEvents("p1", { issueRef: key, kind: "admission_failed" })).toHaveLength(
    1,
  );
});

test("the matched rule is passed to the manager and recorded on the run", async () => {
  const rig = await makeWatchRig({
    settingsYaml:
      "routing:\n  routes:\n    - match: { labels: [feat] }\n      workflow: flow\n  default: flow\n",
  });
  const key = await rig.fx.human.createIssue({
    title: "f",
    body: "x",
    labels: ["feat"],
    markers: ["trigger"],
  });
  await rig.poll();
  expect(rig.store.lastRunForIssue("p1", key)?.route_rule).toBe("routes[0]");
  expect(rig.store.lastRunForIssue("p1", rig.key)?.route_rule).toBe("default");
});

test("a definition layer that cannot be read is not a missing workflow: no notice, retried next poll", async () => {
  const rig = await makeWatchRig();
  rig.git.failOn("lsTree", "fatal: unable to read the tree", { throws: true });
  const key = await rig.fx.human.createIssue({ title: "u", body: "x", markers: ["trigger"] });
  await rig.poll();
  expect(await rig.markers(key)).not.toContain("failed");
  expect(await rig.comments(key)).toHaveLength(0);
  expect(rig.store.lastRunForIssue("p1", key)).toBeUndefined();
  expect(rig.lines.warn.some((l) => l.includes("could not be read"))).toBe(true);
  rig.git.clearFailures();
  rig.clock.advanceMinutes(1);
  await rig.poll();
  expect(rig.store.lastRunForIssue("p1", key)).toBeDefined();
});
