import { expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { commitAccepted } from "../../src/gates/commit.js";
import { validateCommitMessage } from "../../src/gates/commit-message.js";
import { harness, stepRows } from "../support/engine/harness.js";
import { tempRepo, write } from "../support/fake-repo-fixture.js";

const COMMIT = `name: t
steps:
  - id: build
    agent: builder
    commit: true
`;
const COMMIT_WITH_GUARD = `${COMMIT}    guards:\n      post: [verify]\n`;
const ONE_ATTEMPT = {
  max_attempts: { value: 1, source: "user_settings" as const, locator: "settings.yaml" },
};
const MISSING = "set commit_message in your result";
const READ_ONLY = ["read", "grep", "find", "ls"];

/** A repository whose changed file the real commit helper commits through FakeGit. */
function changedRepo() {
  const repo = tempRepo();
  write(repo.dir, "n.txt", "n\n");
  return repo;
}

test("[commit-correction] AC1: a result with changes and no message makes exactly one read-only correction call and commits without spending an attempt", async () => {
  const repo = changedRepo();
  let guardCalls = 0;
  const h = harness({
    workflow: COMMIT_WITH_GUARD,
    limits: ONE_ATTEMPT,
    guards: {
      verify: [
        () => {
          guardCalls += 1;
          return { outcome: "pass", reason: "ok" };
        },
      ],
    },
    script: {
      builder: [{ ok: { summary: "added n" } }, { ok: { commit_message: "feat: add n" } }],
    },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;

  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });

  const builderCalls = h.scripted.callsFor("builder");
  expect(builderCalls).toHaveLength(2);
  const correction = builderCalls[1];
  expect(correction?.tools).toEqual(READ_ONLY);
  expect(correction?.resultSchema).toMatchObject({ required: ["commit_message"] });
  expect(correction?.resultSchema?.properties).toHaveProperty("commit_message");

  // Only the message came back from the agent; the engine made the commit with it.
  expect(repo.git.callsTo("commit")).toHaveLength(1);
  expect(repo.git.callsTo("commit")[0]?.args[1]).toMatchObject({ message: "feat: add n" });

  // One attempt: the correction did not count, so max_attempts 1 still succeeded.
  const rows = stepRows(h.store, h.runId, "build");
  expect(rows.map((s) => s.attempt)).toEqual([1]);
  expect(rows[0]?.events.at(-1)).toMatchObject({ kind: "finished", outcome: "completed" });

  // The guards ran once, for the attempt, not again for the correction.
  expect(guardCalls).toBe(1);
});

test("[commit-correction] AC2: a correction that returns no message retries the attempt with the exact feedback", async () => {
  const repo = changedRepo();
  const h = harness({
    workflow: COMMIT,
    script: {
      builder: [{ ok: {} }, { ok: {} }, { ok: { commit_message: "feat: add n" } }],
    },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;

  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(3);
  expect(h.scripted.calls[2]?.task).toContain(`## feedback\n${MISSING}`);
  expect(repo.git.callsTo("commit")[0]?.args[1]).toMatchObject({ message: "feat: add n" });
});

test("[commit-correction] AC2: a correction with a non-completed status retries the attempt with the exact feedback", async () => {
  const repo = changedRepo();
  const h = harness({
    workflow: COMMIT,
    script: {
      builder: [
        { ok: {} },
        { invalid: ["no message field"] },
        { ok: { commit_message: "feat: add n" } },
      ],
    },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;

  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(3);
  expect(h.scripted.calls[2]?.task).toContain(`## feedback\n${MISSING}`);
});

test("[commit-correction] AC2: when the message is still missing after the correction, the attempt fails with the same feedback as before", async () => {
  const repo = changedRepo();
  const h = harness({
    workflow: COMMIT,
    limits: ONE_ATTEMPT,
    script: { builder: [{ ok: {} }, { ok: {} }] },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;

  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(out.state === "failed" ? out.reason : "").toContain(MISSING);
  // The first call and exactly one correction; no second correction.
  expect(h.scripted.calls).toHaveLength(2);
  expect(repo.git.callsTo("commit")).toHaveLength(0);
});

test("[commit-correction] AC3: an invalid first message retries with the validator findings and makes no correction call", async () => {
  const repo = changedRepo();
  const bad = "Added stuff";
  const findings = validateCommitMessage(bad).findings.join("; ");
  const h = harness({
    workflow: COMMIT,
    script: {
      builder: [{ ok: { commit_message: bad } }, { ok: { commit_message: "feat: add n" } }],
    },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;

  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(2);
  expect(h.scripted.calls.some((c) => c.tools.join() === READ_ONLY.join())).toBe(false);
  expect(h.scripted.calls[1]?.task).toContain(`## feedback\n${findings}`);
});

test("[commit-correction] AC3: an invalid message given in the correction retries with the validator findings", async () => {
  const repo = changedRepo();
  const bad = "Added stuff";
  const findings = validateCommitMessage(bad).findings.join("; ");
  const h = harness({
    workflow: COMMIT,
    script: {
      builder: [
        { ok: {} },
        { ok: { commit_message: bad } },
        { ok: { commit_message: "feat: add n" } },
      ],
    },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;

  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(3);
  expect(h.scripted.calls[2]?.task).toContain(`## feedback\n${findings}`);
});

test("[commit-correction] CN1: no commit is made unless the agent supplied a message", async () => {
  const repo = changedRepo();
  const h = harness({
    workflow: COMMIT,
    limits: ONE_ATTEMPT,
    script: { builder: [{ ok: {} }, { ok: {} }] },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;

  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "failed" });
  expect(repo.git.callsTo("commit")).toHaveLength(0);
  expect(repo.git.callsTo("addAll")).toHaveLength(0);
  expect(await repo.git.statusPaths(repo.dir)).toEqual(["n.txt"]);
});

test("[commit-correction] CN2: the correction tests run on FakeGit and never spawn git", async () => {
  const repo = changedRepo();
  const h = harness({
    workflow: COMMIT,
    script: { builder: [{ ok: {} }, { ok: { commit_message: "feat: add n" } }] },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;
  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  expect(repo.git.callsTo("commit")).toHaveLength(1);
});

test("[commit-correction] a step's first attempt commits without a correction when the message is present", async () => {
  const repo = changedRepo();
  const h = harness({
    workflow: COMMIT,
    script: { builder: [{ ok: { commit_message: "feat: add n" } }] },
    deps: { commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg) },
  });
  h.ctx.worktreePath = repo.dir;
  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(1);
});
