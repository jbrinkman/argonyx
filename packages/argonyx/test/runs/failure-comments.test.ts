import { expect, test } from "vitest";
import { COMMENT_HEADERS, DETAILS_HEADING } from "../../src/actions/comment-shape.js";
import { makeRig } from "./rig.js";

/** Failure comments are the ones whose run line ends in `comment:failure`. */
const FAILURE_LINE = "/comment:failure";
const RETRY = "re-add the trigger label";
const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

type Rig = Awaited<ReturnType<typeof makeRig>>;

/**
 * Makes every `setMarker` call fail, as during a provider outage. Returns the restore function.
 * Comments still post, because only the marker writes are down.
 */
function outage(rig: Rig): () => void {
  const source = rig.fx.source;
  const real = source.setMarker.bind(source);
  source.setMarker = async () => {
    throw new Error("gh call failed");
  };
  return () => {
    source.setMarker = real;
  };
}

async function failureComments(rig: Rig): Promise<string[]> {
  return (await rig.comments()).filter((c) => c.includes(FAILURE_LINE));
}

function lastRunId(rig: Rig): string {
  const run = rig.store.lastRunForIssue("p1", rig.key);
  if (!run) throw new Error("no run row");
  return run.run_id;
}

/** The text a reader sees before the Details heading. */
function prose(comment: string): string {
  const at = comment.indexOf(`\n${DETAILS_HEADING}\n`);
  expect(at).toBeGreaterThan(0);
  return comment.slice(0, at);
}

function details(comment: string): string {
  return comment.slice(comment.indexOf(`\n${DETAILS_HEADING}\n`));
}

/**
 * [AC1] A failure comment opens with its kind, then plain prose with no reason code, step path or
 * run id and the retry step. Those identifiers appear only in Details. The trailer stays last.
 */
function expectPlainFailure(comment: string, runId: string, reason: string, origin?: string): void {
  expect(comment.split("\n")[0]).toBe(`[AI] ${COMMENT_HEADERS.failure}`);
  const text = prose(comment);
  expect(text).not.toContain(runId);
  expect(text).not.toMatch(new RegExp(`\\b${reason}\\b`));
  if (origin !== undefined) expect(text).not.toContain(origin);
  expect(text).toContain(RETRY);
  expect(details(comment)).toContain(runId);
  expect(details(comment)).toContain(reason);
  expect(comment.trimEnd().split("\n").at(-1)).toBe(`argonyx-run: ${runId}/comment:failure`);
}

test("[single-comment] three consecutive provider_unavailable runs on one issue post exactly one failure comment", async () => {
  const rig = await makeRig();
  const restore = outage(rig);
  const ids: string[] = [];
  let previousRunId: string | undefined;
  for (let i = 0; i < 3; i++) {
    const admission = await rig.admission(
      rig.key,
      previousRunId === undefined ? {} : { previousRunId, resolvedBy: "readmission" },
    );
    const result = await rig.manager.start(rig.project, admission);
    expect(result).toMatchObject({ ok: false, reason: "provider_unavailable" });
    const last = rig.store.lastRunForIssue("p1", rig.key);
    if (!last) throw new Error("no run row");
    ids.push(last.run_id);
    previousRunId = last.run_id;
  }
  restore();
  expect(new Set(ids).size).toBe(3);
  expect(await failureComments(rig)).toHaveLength(1);
});

test("[single-comment] a first provider_unavailable failure still posts its failure comment", async () => {
  const rig = await makeRig();
  const restore = outage(rig);
  const result = await rig.manager.start(rig.project, await rig.admission());
  restore();
  expect(result).toMatchObject({ ok: false, reason: "provider_unavailable" });
  const comments = await failureComments(rig);
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("could not reach the issue tracker or the code host");
});

test("[single-comment] a failure with another reason after an outage still posts its failure comment", async () => {
  const rig = await makeRig({ script: { worker: [{ error: "agent exploded" }] } });
  const restore = outage(rig);
  const first = await rig.manager.start(rig.project, await rig.admission());
  expect(first).toMatchObject({ ok: false, reason: "provider_unavailable" });
  const firstRun = rig.store.lastRunForIssue("p1", rig.key);
  restore();
  const second = await rig.manager.start(
    rig.project,
    await rig.admission(rig.key, {
      ...(firstRun ? { previousRunId: firstRun.run_id } : {}),
      resolvedBy: "readmission",
    }),
  );
  if (!second.ok) throw new Error(second.reason);
  await rig.manager.whenIdle();
  const comments = await failureComments(rig);
  expect(comments).toHaveLength(2);
  expect(details(comments[1] ?? "")).toContain(second.runId);
});

// ---- AC1 / AC4 / AC5 / AC7: plain prose, retry step, trailer, for each failure path ------------

test("[AC1] a worktree failure opens with plain prose, keeps the git error and secrets out of it, and ends with the run line", async () => {
  const rig = await makeRig();
  rig.git.failOn("worktreeAdd", `fatal: token=${SECRET}`);
  const result = await rig.manager.start(rig.project, await rig.admission());
  expect(result).toMatchObject({ ok: false, reason: "worktree_failed" });
  const comments = await failureComments(rig);
  expect(comments).toHaveLength(1);
  expectPlainFailure(comments[0] ?? "", lastRunId(rig), "worktree_failed");
  expect(comments[0]).not.toContain(SECRET);
});

test("[AC1] a marker outage opens with plain prose and says the tracker or code host could not be reached", async () => {
  const rig = await makeRig();
  const restore = outage(rig);
  const result = await rig.manager.start(rig.project, await rig.admission());
  restore();
  expect(result).toMatchObject({ ok: false, reason: "provider_unavailable" });
  const comments = await failureComments(rig);
  expect(comments).toHaveLength(1);
  expectPlainFailure(comments[0] ?? "", lastRunId(rig), "provider_unavailable");
  expect(details(comments[0] ?? "")).toContain("gh call failed");
});

const ACTION_WORKFLOW = `name: flow
steps:
  - id: deliver
    actions:
      - open_pull_request: { plan: plan }
`;

test("[AC1] an engine error opens with plain prose, and the error text is in Details only", async () => {
  // An action that throws escapes the engine, so the run fails with engine_error.
  const rig = await makeRig({
    workflow: ACTION_WORKFLOW,
    actions: {
      async open_pull_request() {
        throw new Error(`action exploded token=${SECRET}`);
      },
    },
  });
  const started = await rig.manager.start(rig.project, await rig.admission());
  if (!started.ok) throw new Error(started.reason);
  await rig.manager.whenIdle();
  const comments = await failureComments(rig);
  expect(comments).toHaveLength(1);
  expectPlainFailure(comments[0] ?? "", started.runId, "engine_error");
  expect(details(comments[0] ?? "")).toContain("action exploded");
  expect(comments[0]).not.toContain(SECRET);
});
