import { expect, test } from "vitest";
import { openDb } from "../../src/db/sqlite.js";
import { seeded } from "./helpers.js";

test("[store] findRunByWorktreePath returns the run that owns a worktree path", () => {
  const { store } = seeded();
  const created = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: "2",
    workflow: "default",
    worktreePath: "/repo/.argonyx/worktrees/arg-2-r1",
  });
  if (!created.ok) throw new Error("no run");
  expect(store.findRunByWorktreePath("p1", "/repo/.argonyx/worktrees/arg-2-r1")?.run_id).toBe(
    created.runId,
  );
  expect(store.findRunByWorktreePath("p1", "/elsewhere")).toBeUndefined();
  expect(store.findRunByWorktreePath("other", "/repo/.argonyx/worktrees/arg-2-r1")).toBeUndefined();
});

test("[store] releaseStaleActiveRuns deletes only active_runs rows whose run is terminal", () => {
  const { store, path, runId } = seeded("1");
  const live = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: "2",
    workflow: "default",
  });
  if (!live.ok) throw new Error("no run");
  // A `finished` event deletes the row itself; put a stale row back by hand, as an old bug or a
  // crash between two statements of an earlier version might have.
  store.appendRunEvent({ runId, kind: "finished", outcome: "failed", reason: "x" });
  const raw = openDb(path);
  raw.run("INSERT INTO active_runs (project_id, issue_ref, run_id) VALUES ('p1', '1', :runId)", {
    runId,
  });
  raw.close();
  expect(store.findActiveRun("p1", "1")?.run_id).toBe(runId);
  expect(store.releaseStaleActiveRuns()).toBe(1);
  expect(store.findActiveRun("p1", "1")).toBeUndefined();
  expect(store.findActiveRun("p1", "2")?.run_id).toBe(live.runId);
  expect(store.releaseStaleActiveRuns()).toBe(0);
});

test("[store] countRunEvents counts only the requested kinds of one run", () => {
  const { store, runId } = seeded("1");
  const other = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: "2",
    workflow: "default",
  });
  if (!other.ok) throw new Error("no run");
  store.appendRunEvent({ runId, kind: "paused" });
  store.appendRunEvent({ runId, kind: "resumed" });
  store.appendRunEvent({ runId, kind: "paused" });
  store.appendRunEvent({ runId: other.runId, kind: "paused" });
  expect(store.countRunEvents(runId, ["paused", "resumed"])).toBe(3);
  expect(store.countRunEvents(runId, ["resumed"])).toBe(1);
  expect(store.countRunEvents(runId, [])).toBe(0);
  expect(store.countRunEvents("no-such-run", ["paused", "resumed"])).toBe(0);
});
