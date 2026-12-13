import { expect, test } from "vitest";
import { makeRig } from "./rig.js";

/** Failure comments are the ones whose run line ends in `comment:failure`. */
const FAILURE_LINE = "/comment:failure";

/**
 * Makes every `setMarker` call fail, as during a provider outage. Returns the restore function.
 * Comments still post, because only the marker writes are down.
 */
function outage(rig: Awaited<ReturnType<typeof makeRig>>): () => void {
  const source = rig.fx.source;
  const real = source.setMarker.bind(source);
  source.setMarker = async () => {
    throw new Error("gh call failed");
  };
  return () => {
    source.setMarker = real;
  };
}

async function failureComments(rig: Awaited<ReturnType<typeof makeRig>>): Promise<string[]> {
  return (await rig.comments()).filter((c) => c.includes(FAILURE_LINE));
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
  expect(comments[0]).toContain("could not update the issue's markers");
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
  expect(comments[1]).toContain(`Run ${second.runId} failed`);
});
