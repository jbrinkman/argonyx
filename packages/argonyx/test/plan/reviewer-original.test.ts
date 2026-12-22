import { expect, test } from "vitest";
import { createActionRegistry } from "../../src/actions/registry.js";
import { executeRun } from "../../src/engine/interpreter.js";
import { createGuardRegistry } from "../../src/guards/registry.js";
import { planChecks, planGuards, planHandlers } from "../../src/plan/index.js";
import { BRANCH, StubCodeHost } from "../actions/rig.js";
import { GOOD_ISSUE } from "../issues/fixtures.js";
import { fakeMachine } from "../support/core-deps.js";
import { harness } from "../support/engine/harness.js";
import { FakeGit } from "../support/fake-git.js";
import { createFileIssueSourceFixture } from "../support/providers/file-fixture.js";
import { envelope, SPEC } from "./fixtures.js";

// The original text is distinctive, so a test can tell it apart from the standardized body.
const ORIGINAL = "Please add an export button that keeps the audit column.\n";

const WF = `name: t
steps:
  - id: intake
    agent: intake
  - id: standardize
    actions:
      - update_issue: { from: intake }
  - id: plan
    plan:
      planner: architect
      reviewers: [plan-reviewer]
      max_rounds: 2
      on_exhausted: fail
`;

const asOk = (e: unknown) => ({ ok: e as Record<string, unknown> });

test("[plan-reviewer] reviewer sees original: after update_issue the reviewer's prompt holds the original issue text and the architect's does not", async () => {
  const fx = await createFileIssueSourceFixture();
  try {
    const key = await fx.human.createIssue({
      title: "Add export",
      body: ORIGINAL,
      markers: ["trigger", "running"],
    });
    const h = harness({
      workflow: WF,
      input: { body: ORIGINAL },
      agents: {
        intake: {},
        architect: {},
        "plan-reviewer": {},
        builder: { plannable: true, tools: ["read", "write", "edit", "bash"] },
        validator: { plannable: true, tools: ["read"] },
      },
      script: {
        intake: [asOk({ status: "ok", summary: "standardized", artifact: GOOD_ISSUE })],
        architect: [asOk(envelope({ artifact: SPEC }))],
        "plan-reviewer": [asOk({ status: "pass" })],
      },
      deps: {
        guards: createGuardRegistry({
          git: new FakeGit(),
          machine: fakeMachine(),
          extra: planGuards,
        }),
        handlers: planHandlers(),
        checks: planChecks(),
        actions: createActionRegistry({
          source: fx.source,
          codeHost: new StubCodeHost(false),
          git: new FakeGit(),
          issueKey: key,
          branch: BRANCH,
        }),
      },
    });

    const out = await executeRun(h.deps, h.ctx);
    expect(out.state).toBe("success");

    const reviewer = h.scripted.callsFor("plan-reviewer")[0]?.task ?? "";
    expect(reviewer).toContain("## original_issue\n<<<UNTRUSTED_DATA\n");
    expect(reviewer).toContain("keeps the audit column");

    const architect = h.scripted.callsFor("architect")[0]?.task ?? "";
    expect(architect).not.toContain("original_issue");
    expect(architect).not.toContain("keeps the audit column");
  } finally {
    await fx.teardown();
  }
});
