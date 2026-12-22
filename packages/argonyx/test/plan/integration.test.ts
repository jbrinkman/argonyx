import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { commitAccepted } from "../../src/gates/commit.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { createGuardRegistry } from "../../src/guards/registry.js";
import { loadPlan, planChecks, planGuards, planHandlers } from "../../src/plan/index.js";
import { gitWorktree } from "../../src/plan/worktree.js";
import { GOOD_ISSUE } from "../issues/fixtures.js";
import { fakeMachine } from "../support/core-deps.js";
import { harness, startedKeys } from "../support/engine/harness.js";
import { FakeGit } from "../support/fake-git.js";
import { logSubjects, tempRepo } from "../support/fake-repo-fixture.js";
import { envelope } from "./fixtures.js";

const WF = `name: t
punch_outs:
  needs-answers: { message: "The architect has questions" }
steps:
  - id: check-issue
    check: issue_standard
  - id: plan
    plan:
      planner: architect
      reviewers: [plan-reviewer]
      max_rounds: 2
      on_exhausted: fail
    if: \${{ steps.check-issue.result.status == 'conforming' }}
  - id: ask
    punch_out: needs-answers
    if: \${{ steps.plan.result.status == 'blocked' }}
`;

function rig(architect: unknown[]) {
  const repo = tempRepo();
  const h = harness({
    workflow: WF,
    input: { body: GOOD_ISSUE },
    agents: {
      architect: {},
      "plan-reviewer": {},
      builder: { plannable: true, tools: ["read", "write", "edit", "bash"] },
      validator: { plannable: true, tools: ["read"] },
    },
    script: {
      architect: architect as never,
      "plan-reviewer": [{ ok: { status: "pass" } }],
    },
    deps: {
      guards: createGuardRegistry({
        git: new FakeGit(),
        machine: fakeMachine(),
        extra: planGuards,
      }),
      handlers: planHandlers(),
      checks: planChecks(),
      commitAccepted: (wt, msg) => commitAccepted(repo.git, wt, msg),
      worktree: gitWorktree((dir) => snapshotWorktree(dir, repo.git), repo.git, tmpdir()),
    },
  });
  h.ctx.worktreePath = repo.dir;
  return { h, repo };
}

test("[integration] a scripted run goes from an issue body to an accepted plan and a committed spec file", async () => {
  const { h, repo } = rig([{ ok: envelope() }]);
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  expect(startedKeys(h.store, h.runId)).toEqual(
    expect.arrayContaining(["check-issue", "plan", "plan-architect", "plan-review-plan-reviewer"]),
  );
  expect(existsSync(join(repo.dir, ".argonyx", "spec", h.ctx.specFileName))).toBe(true);
  expect(logSubjects(repo.repo)[0]).toBe("docs: add the export spec");
  expect(loadPlan(h.store, h.runId, "plan")?.plan.tasks).toHaveLength(2);
});

test("[integration] a blocked architect routes the workflow to its punch-out", async () => {
  const { h } = rig([
    { ok: { status: "blocked", risk: "low", summary: "s", questions: ["Which columns?"] } },
  ]);
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "paused", punchOut: "needs-answers" });
});

test("[integration] a free-form issue is nonconforming, so the plan step is skipped", async () => {
  const { h } = rig([{ ok: envelope() }]);
  h.ctx.input.body = "Please add an export button.";
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  expect(h.scripted.callsFor("architect")).toHaveLength(0);
});
