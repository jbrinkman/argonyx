import { expect, test } from "vitest";
import { openStore } from "../../src/db/open.js";
import type { Store } from "../../src/db/store.js";
import { seeded } from "./helpers.js";

const FAILED_MARKER_KEY = "marker:set:failed";

/** Creates the next run on issue "1", chained to `previousRunId`. */
function nextRun(store: Store, previousRunId: string): string {
  const created = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: "1",
    workflow: "default",
    previousRunId,
  });
  if (!created.ok) throw new Error("no run");
  return created.runId;
}

/** Records the failed-marker intent for a run, in the given final state (`done` or `failed`). */
function setFailedMarkerIntent(store: Store, runId: string, state: "done" | "failed"): void {
  const intent = store.beginIntent({ runId, actionKey: FAILED_MARKER_KEY, kind: "marker" });
  store.appendIntentEvent(intent.intentId, state);
}

test("[store] consecutiveUnconfirmedFailedRuns counts a chain of 3 failed runs with no done failed-marker intent as 3", () => {
  const { store, runId: first } = seeded();
  store.appendRunEvent({ runId: first, kind: "finished", outcome: "failed", reason: "x" });
  const second = nextRun(store, first);
  store.appendRunEvent({ runId: second, kind: "finished", outcome: "failed", reason: "x" });
  const third = nextRun(store, second);
  store.appendRunEvent({ runId: third, kind: "finished", outcome: "failed", reason: "x" });
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(3);
});

test("[store] consecutiveUnconfirmedFailedRuns counts a failed-marker intent that is still pending or failed as unconfirmed", () => {
  const { store, runId: first } = seeded();
  store.appendRunEvent({ runId: first, kind: "finished", outcome: "failed", reason: "x" });
  setFailedMarkerIntent(store, first, "failed");
  const second = nextRun(store, first);
  store.appendRunEvent({ runId: second, kind: "finished", outcome: "failed", reason: "x" });
  const intent = store.beginIntent({
    runId: second,
    actionKey: FAILED_MARKER_KEY,
    kind: "marker",
  });
  expect(intent.created).toBe(true);
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(2);
});

test("[store] consecutiveUnconfirmedFailedRuns stops at a run whose failed-marker intent is done", () => {
  const { store, runId: first } = seeded();
  store.appendRunEvent({ runId: first, kind: "finished", outcome: "failed", reason: "x" });
  const second = nextRun(store, first);
  store.appendRunEvent({ runId: second, kind: "finished", outcome: "failed", reason: "x" });
  setFailedMarkerIntent(store, second, "done");
  const third = nextRun(store, second);
  store.appendRunEvent({ runId: third, kind: "finished", outcome: "failed", reason: "x" });
  const fourth = nextRun(store, third);
  store.appendRunEvent({ runId: fourth, kind: "finished", outcome: "failed", reason: "x" });
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(2);
});

test("[store] consecutiveUnconfirmedFailedRuns stops at a run that did not end failed", () => {
  const { store, runId: first } = seeded();
  store.appendRunEvent({ runId: first, kind: "finished", outcome: "failed", reason: "x" });
  const second = nextRun(store, first);
  store.appendRunEvent({ runId: second, kind: "finished", outcome: "success" });
  const third = nextRun(store, second);
  store.appendRunEvent({ runId: third, kind: "finished", outcome: "interrupted" });
  const fourth = nextRun(store, third);
  store.appendRunEvent({ runId: fourth, kind: "finished", outcome: "failed", reason: "x" });
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(1);
  store.appendRunEvent({ runId: fourth, kind: "verdict", outcome: "accepted" });
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(1);
});

test("[store] consecutiveUnconfirmedFailedRuns is 0 for an issue with no failed run, and for a running last run", () => {
  const { store, runId } = seeded();
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(0);
  store.appendRunEvent({ runId, kind: "finished", outcome: "failed", reason: "x" });
  const next = nextRun(store, runId);
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(0);
  expect(store.getRunState(next)).toBe("running");
});

test("[store] consecutiveUnconfirmedFailedRuns returns the same count from a new store over the same database", () => {
  const { store, path, runId: first } = seeded();
  store.appendRunEvent({ runId: first, kind: "finished", outcome: "failed", reason: "x" });
  const second = nextRun(store, first);
  store.appendRunEvent({ runId: second, kind: "finished", outcome: "failed", reason: "x" });
  expect(store.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(2);
  store.close();

  const reopened = openStore(path, { durable: false });
  try {
    expect(reopened.consecutiveUnconfirmedFailedRuns("p1", "1")).toBe(2);
  } finally {
    reopened.close();
  }
});

test("[store] runFinishedReason returns the reason and outcome of a finished run", () => {
  const { store, runId } = seeded();
  expect(store.runFinishedReason(runId)).toBeUndefined();
  store.appendRunEvent({
    runId,
    kind: "finished",
    outcome: "failed",
    reason: "provider_unavailable",
  });
  expect(store.runFinishedReason(runId)).toEqual({
    outcome: "failed",
    reason: "provider_unavailable",
  });
});

test("[store] intentForAction finds a run's intent by action key", () => {
  const { store, runId } = seeded();
  expect(store.intentForAction(runId, "comment:failure")).toBeUndefined();
  const begun = store.beginIntent({ runId, actionKey: "comment:failure", kind: "comment" });
  store.appendIntentEvent(begun.intentId, "done", "c-1");
  const found = store.intentForAction(runId, "comment:failure");
  expect(found?.intent_id).toBe(begun.intentId);
  expect(found?.state).toBe("done");
  expect(store.intentForAction(runId, "marker:set:failed")).toBeUndefined();
});
