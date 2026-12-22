import { expect, test } from "vitest";
import { createGuardRegistry } from "../../src/guards/registry.js";
import { planGuards } from "../../src/plan/index.js";
import { issueBodyGuard, issueStandardCheck } from "../../src/plan/intake.js";
import { GOOD_ISSUE } from "../issues/fixtures.js";
import { fakeMachine } from "../support/core-deps.js";
import { harness } from "../support/engine/harness.js";
import { FakeGit } from "../support/fake-git.js";

const WF = "name: t\nsteps:\n  - id: a\n    agent: builder\n";

test("[intake] issue_standard returns conforming for a standard issue, with or without a Dependencies line", async () => {
  const h = harness({ workflow: WF, input: { body: GOOD_ISSUE } });
  expect(await issueStandardCheck(h.ctx, h.deps)).toEqual({ status: "conforming", findings: [] });
  h.ctx.input.body = GOOD_ISSUE.replace("\nDependencies: none\n", "");
  expect((await issueStandardCheck(h.ctx, h.deps)).status).toBe("conforming");
});

test("[intake] issue_standard returns nonconforming with a findings list for a free-form issue", async () => {
  const h = harness({ workflow: WF, input: { body: "Please add an export button." } });
  const out = await issueStandardCheck(h.ctx, h.deps);
  expect(out.status).toBe("nonconforming");
  expect(out.findings.length).toBeGreaterThan(0);
});

const input = (h: ReturnType<typeof harness>, result: unknown) => ({
  phase: "post" as const,
  stepId: "s",
  worktreePath: h.worktree,
  attempt: 1,
  result,
  ctx: h.ctx,
  deps: h.deps,
});

test("[intake] the issue_body guard returns retry with findings for an ok artifact failing final mode and passes a valid one", async () => {
  const h = harness({ workflow: WF });
  const bad = await issueBodyGuard.evaluate(input(h, { status: "ok", artifact: "# t\n" }));
  expect(bad.outcome).toBe("retry");
  expect(bad.reason).toContain("missing_section");
  const good = await issueBodyGuard.evaluate(input(h, { status: "ok", artifact: GOOD_ISSUE }));
  expect(good.outcome).toBe("pass");
  const blocked = await issueBodyGuard.evaluate(input(h, { status: "blocked", questions: ["q"] }));
  expect(blocked.outcome).toBe("pass");
});

test("[intake] the guard registry resolves issue_body through planGuards", () => {
  expect(
    createGuardRegistry({ git: new FakeGit(), machine: fakeMachine(), extra: planGuards }).resolve(
      "issue_body",
    )?.name,
  ).toBe("issue_body");
});
