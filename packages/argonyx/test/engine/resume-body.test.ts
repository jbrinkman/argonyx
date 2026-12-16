import { expect, test } from "vitest";
import { executeRun, resumeRun } from "../../src/engine/interpreter.js";
import { harness } from "../support/engine/harness.js";

const ok = { ok: {} };
const STANDARD = "## Standardized\nBuild the export.";
const NEWER = "## Edited during the pause\nBuild the export and keep the ask-questions step.";

const WORKFLOW = `name: t
punch_outs:
  approve-plan: { message: "Approve the plan?" }
steps:
  - id: intake
    actions:
      - update_issue
  - id: gate
    punch_out: approve-plan
  - id: build
    agent: builder
`;

test("[AC2] a resumed run gives its first agent task after the resume the body fetched at resume, not the stored standardized body", async () => {
  const h = harness({
    workflow: WORKFLOW,
    script: { builder: [ok] },
    actions: {
      // Stands in for update-issue: rewrites the body and records the original.
      update_issue: (ctx) => ({
        ok: true,
        inputPatch: { body: STANDARD, original: ctx.input.body },
      }),
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused" });
  // The manager fetches the issue again on resume; a person edited it during the pause.
  h.ctx.input.body = NEWER;
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  const task = h.scripted.callsFor("builder")[0]?.task ?? "";
  expect(task).toContain(NEWER);
  expect(task).not.toContain(STANDARD);
});
