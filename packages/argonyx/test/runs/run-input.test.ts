import { expect, test } from "vitest";
import type { Store } from "../../src/db/store.js";
import type { Issue } from "../../src/providers/types.js";
import { buildRunInput } from "../../src/runs/run-input.js";
import { seeded } from "../db/helpers.js";

const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

function issue(comments: Array<{ id: string; body: string; createdAt: string }>): Issue {
  return {
    key: "7",
    title: "Add export",
    updatedAt: at(0),
    markers: new Set(["trigger"]),
    attributes: { labels: [] },
    body: "Please add an export button.",
    state: "open",
    createdAt: at(0),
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
});

test("[run-input] comments authored by the engine (ending in an argonyx-run line) are excluded", () => {
  const { store } = seeded();
  const input = buildRunInput(
    store,
    project,
    issue([
      { id: "1", body: "human note", createdAt: at(1) },
      {
        id: "2",
        body: "Paused at punch-out x\n\nargonyx-run: r1/comment:pause:x:s1",
        createdAt: at(2),
      },
      { id: "3", body: "mentions argonyx-run: r1/x in the middle\nand goes on", createdAt: at(3) },
    ]),
  );
  expect(input.comments).toEqual([
    "human note",
    "mentions argonyx-run: r1/x in the middle\nand goes on",
  ]);
});

function finishedRun(
  store: Store,
  runId: string,
  outcome: "failed" | "interrupted",
  reason: string,
) {
  const stepId = "step-1";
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
      { id: "1", body: "old", createdAt: before },
      { id: "2", body: "new", createdAt: after },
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
