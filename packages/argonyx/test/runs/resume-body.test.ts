import { expect, test, vi } from "vitest";
import { resumeRun } from "../../src/engine/interpreter.js";
import { fakeCommands } from "../support/fake-commands.js";
import { makeRig } from "./rig.js";

// The shared factory reads Pi's standard configuration files, so no test may reach the real one.
vi.mock("../../src/runs/model-runtime.js", () => ({
  sharedModelRuntime: vi.fn(async () => ({ sentinel: "shared-model-runtime" })),
}));
// Wraps the real engine entry point so a test can see the context a resume runs with.
vi.mock("../../src/engine/interpreter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/engine/interpreter.js")>();
  return { ...actual, resumeRun: vi.fn(actual.resumeRun) };
});

const STANDARD = "## Standardized\nBuild the export.";
const EDITED = "## Edited during the pause\nBuild the export and keep the ask-questions step.";
const OK = { ok: { status: "pass" } };

const WORKFLOW = `name: flow
punch_outs:
  approve: { message: "Approve the work?" }
steps:
  - id: intake
    actions:
      - update_issue
  - id: gate
    punch_out: approve
  - id: after
    agent: worker
`;

test("[AC2] a run paused, edited, and approved gives the engine input and the first agent task after the resume the edited body", async () => {
  const rig = await makeRig({
    workflow: WORKFLOW,
    script: { worker: [OK] },
    exec: fakeCommands(),
    actions: {
      // Stands in for update-issue: the run rewrites the body and records the original.
      update_issue: async (ctx) => ({
        ok: true,
        inputPatch: { body: STANDARD, original: ctx.input.body },
      }),
    },
  });
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(`start failed: ${result.reason}`);
  await rig.manager.whenIdle();
  expect(rig.store.getRunState(result.runId)).toBe("paused");
  expect(rig.scripted.callsFor("worker")).toHaveLength(0);

  // A person edits the issue while the run is paused.
  await rig.fx.source.updateBody(rig.key, EDITED);

  const resumed = await rig.manager.resume(rig.project, result.runId, {
    kind: "approved",
    actor: "alice",
  });
  expect(resumed).toMatchObject({ ok: true });
  await rig.manager.whenIdle();
  expect(rig.store.getRunState(result.runId)).toBe("success");

  const ctx = vi.mocked(resumeRun).mock.calls.at(-1)?.[1];
  expect(ctx?.input.body).toBe(EDITED);
  const task = rig.scripted.callsFor("worker").at(-1)?.task ?? "";
  expect(task).toContain(EDITED);
  expect(task).not.toContain(STANDARD);
});
