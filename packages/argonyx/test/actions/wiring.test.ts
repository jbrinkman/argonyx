import { expect, test } from "vitest";
import { makeRig, waitFor } from "../runs/rig.js";

const DELIVERING = `name: flow
steps:
  - id: work
    agent: worker
  - id: finish
    actions:
      - post_comment: { kind: text, text: "all done" }
      - set_marker: { marker: done }
`;

test("[registry-and-wiring] the manager builds engine deps with the real action registry when none is injected", async () => {
  const rig = await makeRig({ workflow: DELIVERING, realActions: true });
  const started = await rig.manager.start(rig.project, await rig.admission());
  if (!started.ok) throw new Error(`start failed: ${started.reason}`);
  await waitFor(() => rig.settled.some((s) => s.runId === started.runId), "the run to settle");
  expect(rig.settled.at(-1)?.outcome).toBe("success");
  expect(await rig.markers()).toContain("done");
  const comments = await rig.comments();
  expect(comments.some((c) => c.startsWith("all done"))).toBe(true);
  // The workflow action and the manager share canonical keys: the issue was written once.
  expect(
    rig.store.exportRun(started.runId)?.intents.filter((i) => i.action_key === "marker:set:done"),
  ).toHaveLength(1);
});

test("[registry-and-wiring] a workflow naming an action outside the known set is rejected by the definition validator", async () => {
  const rig = await makeRig({
    workflow: DELIVERING.replace("set_marker: { marker: done }", "run_shell: { cmd: ls }"),
    realActions: true,
  });
  const started = await rig.manager.start(rig.project, await rig.admission());
  expect(started).toMatchObject({ ok: false, reason: "definitions_invalid" });
  expect(await rig.markers()).not.toContain("done");
});
