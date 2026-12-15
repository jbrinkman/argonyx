import { expect, test } from "vitest";
import type { Store } from "../../src/db/store.js";
import type { Issue } from "../../src/providers/types.js";
import { buildRunInput } from "../../src/runs/run-input.js";
import { seeded } from "../db/helpers.js";

const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

const AUTHOR = "alice";

function issue(
  comments: Array<{ id: string; body: string; createdAt: string; author?: string }>,
  author: string | undefined = AUTHOR,
): Issue {
  return {
    key: "7",
    title: "Add export",
    updatedAt: at(0),
    markers: new Set(["trigger"]),
    attributes: { labels: [] },
    body: "Please add an export button.",
    state: "open",
    createdAt: at(0),
    ...(author === undefined ? {} : { author }),
    comments,
  };
}

const project = { record: { alias: "arg" } } as Parameters<typeof buildRunInput>[1];

test("[run-input] the key is <alias>-<n> and the body and title come from the issue", () => {
  const { store } = seeded();
  const input = buildRunInput(store, project, issue([]));
  expect(input).toMatchObject({
    issueKey: "arg-7",
    title: "Add export",
    body: "Please add an export button.",
    comments: [],
  });
  expect(input.previous).toBeUndefined();
  expect(input.original).toBeUndefined();
});

test.each([
  [{ labels: ["bug"] }, "fix"],
  [{ labels: ["Enhancement"] }, "feat"],
  [{ labels: ["documentation"] }, "docs"],
  [{ labels: ["feature", "bug"] }, "fix"],
  [{ labels: ["bug", "feature"] }, "fix"],
  [{ type: " Feature ", labels: ["bug"] }, "feat"],
  [{ labels: ["epic:mvp"] }, "chore"],
  [{ labels: [] }, "chore"],
])("[AC3] snapshots the PR type from issue attributes %j", (attributes, expected) => {
  const { store } = seeded();
  const input = buildRunInput(store, project, { ...issue([]), attributes });
  expect(input).toHaveProperty("issuePrType", expected);
});

test("[run-input] comments authored by the engine (ending in an argonyx-run line) are excluded", () => {
  const { store } = seeded();
  const input = buildRunInput(
    store,
    project,
    issue([
      { id: "1", body: "human note", createdAt: at(1), author: AUTHOR },
      {
        id: "2",
        body: "Paused at punch-out x\n\nargonyx-run: r1/comment:pause:x:s1",
        createdAt: at(2),
        author: AUTHOR,
      },
      {
        id: "3",
        body: "mentions argonyx-run: r1/x in the middle\nand goes on",
        createdAt: at(3),
        author: AUTHOR,
      },
    ]),
  );
  expect(input.comments).toEqual([
    "human note",
    "mentions argonyx-run: r1/x in the middle\nand goes on",
  ]);
});

test("[run-input] a comment with no author is excluded", () => {
  const { store } = seeded();
  const input = buildRunInput(
    store,
    project,
    issue([
      { id: "1", body: "anonymous note", createdAt: at(1) },
      { id: "2", body: "authored note", createdAt: at(2), author: AUTHOR },
    ]),
  );
  expect(input.comments).toEqual(["authored note"]);
});

function finishedRun(
  store: Store,
  runId: string,
  outcome: "failed" | "interrupted",
  reason: string,
) {
  const stepId = `step-${runId}`;
  store.startStep({
    stepId,
    runId,
    path: "2",
    stepKey: "build",
    kind: "agent",
    agent: "builder",
  });
  store.appendStepEvent({ stepId, kind: "finished", outcome: "failed", reason });
  store.appendRunEvent({ runId, kind: "finished", outcome, reason });
}

test("[run-input] with a previous run, earlier comments are excluded and the previous run's outcome, reason, and origin step are read from the store", () => {
  const { store, runId } = seeded("7");
  finishedRun(store, runId, "failed", "rejected");
  const finishedAt = store.exportRun(runId)?.events.find((e) => e.kind === "finished")?.at ?? "";
  const before = new Date(Date.parse(finishedAt) - 60_000).toISOString();
  const after = new Date(Date.parse(finishedAt) + 60_000).toISOString();
  const input = buildRunInput(
    store,
    project,
    issue([
      { id: "1", body: "old", createdAt: before, author: AUTHOR },
      { id: "2", body: "new", createdAt: after, author: AUTHOR },
    ]),
    runId,
  );
  expect(input.comments).toEqual(["new"]);
  expect(input.previous).toMatchObject({
    runId,
    outcome: "failed",
    reason: "rejected",
    originStep: "build",
  });
});

test("[run-input] prior artifacts are not placed in the input", () => {
  const { store, runId } = seeded("7");
  store.putPayload("a big spec", "artifact");
  finishedRun(store, runId, "interrupted", "process_lost");
  const input = buildRunInput(store, project, issue([]), runId);
  expect(JSON.stringify(input)).not.toContain("a big spec");
});

test("[run-input] a previous run's original issue is read from its stored issue_body_updated record, not from a tracker comment", () => {
  const { store, runId } = seeded("7");
  const ORIGINAL = "Please add an export button that keeps the audit column.";
  store.appendRunEvent({
    runId,
    kind: "issue_body_updated",
    detail: {
      action: "update_issue",
      before_hash: "x",
      after_hash: "y",
      body_hash: store.putPayload("standardized body", "issue_body"),
      original_hash: store.putPayload(ORIGINAL, "original_issue"),
    },
  });
  // No comment on the issue carries the original text: the record is the only source.
  const input = buildRunInput(store, project, issue([]), runId);
  expect(input.original).toBe(ORIGINAL);
  expect(input.comments).toEqual([]);
});

test("[run-input] a previous run with no body update has no original", () => {
  const { store, runId } = seeded("7");
  finishedRun(store, runId, "failed", "rejected");
  const input = buildRunInput(store, project, issue([]), runId);
  expect(input.original).toBeUndefined();
});

test("[run-input] the original survives a run that did not rewrite the body, so a third run still has it", () => {
  const { store, runId: a } = seeded("7");
  const ORIGINAL = "Please add an export button that keeps the audit column.";
  store.appendRunEvent({
    runId: a,
    kind: "issue_body_updated",
    detail: { original_hash: store.putPayload(ORIGINAL, "original_issue") },
  });
  finishedRun(store, a, "failed", "rejected");
  // Run B inherits the original but records no rewrite of its own.
  const b = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: "7",
    workflow: "default",
    previousRunId: a,
  });
  if (!b.ok) throw new Error("run B was not admitted");
  expect(buildRunInput(store, project, issue([]), a).original).toBe(ORIGINAL);
  finishedRun(store, b.runId, "failed", "rejected");
  const c = buildRunInput(store, project, issue([]), b.runId);
  expect(c.original).toBe(ORIGINAL);
});
