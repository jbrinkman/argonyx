import { expect, test } from "vitest";
import { COMMENT_HEADERS, DETAILS_HEADING } from "../../src/actions/comment-shape.js";
import { ProviderError } from "../../src/providers/errors.js";
import { makeWatchRig, type WatchRig } from "./rig.js";

async function badIssue(rig: WatchRig): Promise<string> {
  await rig.fx.human.removeMarker(rig.key, "trigger");
  return rig.fx.human.createIssue({ title: "bad", body: "Dependencies: 12", markers: ["trigger"] });
}

const intents = (rig: WatchRig, key: string) =>
  rig.store.admissionIntents("p1", key).map((i) => ({ kind: i.kind, state: i.state }));

test("every external write of an admission notice goes through an intent, recorded done", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  await rig.poll();
  expect(await rig.comments(key)).toHaveLength(1);
  expect(await rig.markers(key)).toContain("failed");
  expect(intents(rig, key).sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
    { kind: "post_comment", state: "done" },
    { kind: "set_marker", state: "done" },
  ]);
});

test("[AC2] [AC4] an admission notice opens with its kind, the explanation and next step come before Details, and the trailer is last", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  await rig.poll();
  const lines = (await rig.comments(key))[0]?.split("\n") ?? [];
  expect(lines[0]).toBe(`[AI] ${COMMENT_HEADERS.failure}`);
  const at = lines.indexOf(DETAILS_HEADING);
  expect(at).toBeGreaterThan(0);
  const prose = lines.slice(0, at).join("\n");
  expect(prose).toContain("its Dependencies line is not valid");
  expect(prose).toContain("re-apply the trigger");
  expect(prose).not.toContain("bad_dependency");
  expect(lines.slice(at + 1).join("\n")).not.toBe("");
  expect(lines.at(-1)).toMatch(/^argonyx-admission: bad_dependency:/);
});

test("[AC2] the first line of an admission notice is [AI] followed by its kind header, and the notice is still found by its trailer", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  await rig.poll();
  const [notice = ""] = await rig.comments(key);
  expect(notice.split("\n")[0]).toBe("[AI] Argonyx run failed.");
  expect(notice.trimEnd().split("\n").at(-1)).toMatch(/^argonyx-admission: bad_dependency:/);
  expect(await rig.comments(key)).toHaveLength(1);
});

test("repeated polls of the same failing issue add no second comment intent", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  await rig.poll();
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(key, "trigger");
  await rig.fx.advanceTime();
  await rig.fx.human.addMarker(key, "trigger");
  await rig.poll();
  expect(await rig.comments(key)).toHaveLength(1);
  expect(intents(rig, key).filter((i) => i.kind === "post_comment")).toHaveLength(1);
});

test("a human who cleared the failed marker gets it set again when the same notice recurs", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  await rig.poll();
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(key, "failed");
  await rig.fx.human.removeMarker(key, "trigger");
  await rig.fx.advanceTime();
  await rig.fx.human.addMarker(key, "trigger");
  await rig.poll();
  expect(await rig.markers(key)).toContain("failed");
  expect(intents(rig, key).filter((i) => i.kind === "set_marker")).toHaveLength(2);
});

test("a failed write is recorded failed and retried on the next poll", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  rig.override.postComment = async () => {
    throw new ProviderError("transient", "network blip");
  };
  await rig.poll().catch(() => {});
  expect(intents(rig, key)).toContainEqual({ kind: "post_comment", state: "failed" });
  expect(await rig.comments(key)).toEqual([]);
  delete rig.override.postComment;
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(key, "trigger");
  await rig.fx.advanceTime();
  await rig.fx.human.addMarker(key, "trigger");
  await rig.poll();
  expect(await rig.comments(key)).toHaveLength(1);
  expect(intents(rig, key)).toContainEqual({ kind: "post_comment", state: "done" });
});

test("a crash after the comment was posted but before the intent was marked done does not post it twice", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  await rig.poll();
  const comment = (await rig.comments(key))[0] as string;
  const marker = comment.trim().split("\n").at(-1) as string;
  // Simulate the crash: the intent is pending again, the comment is already on the issue.
  const row = rig.store.admissionIntents("p1", key).find((i) => i.kind === "post_comment");
  rig.store.appendAdmissionIntentEvent(row?.intent_id as string, "pending");
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(key, "trigger");
  await rig.fx.advanceTime();
  await rig.fx.human.addMarker(key, "trigger");
  await rig.poll();
  expect(await rig.comments(key)).toHaveLength(1);
  expect((await rig.comments(key))[0]).toContain(marker);
  expect(intents(rig, key)).toContainEqual({ kind: "post_comment", state: "done" });
});

test("an issue fixed while its notice was being written is checked again, not suppressed", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  // Between the validation and the notice's final read, a human fixes the body.
  const realSet = rig.fx.source.setMarker.bind(rig.fx.source);
  rig.override.setMarker = async (k: string, m: never) => {
    await realSet(k, m);
    await rig.fx.source.updateBody(k, "Dependencies: none");
  };
  await rig.poll();
  delete rig.override.setMarker;
  expect(rig.settled).toHaveLength(0);
  // The next poll evaluates the corrected revision instead of skipping it.
  rig.clock.advanceMinutes(1);
  await rig.poll();
  expect(rig.settled.map((s) => s.outcome)).toEqual(["success"]);
});

test("a notice with no change in between still suppresses the issue until it changes", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  await rig.poll();
  await rig.poll();
  expect(rig.store.providerEvents("p1", { issueRef: key, kind: "admission_failed" })).toHaveLength(
    1,
  );
});

test("a marker whose notice never completed is set again, not skipped as already done", async () => {
  const rig = await makeWatchRig();
  const key = await badIssue(rig);
  // The marker is written, then the notice's final read fails, so no admission_failed is recorded.
  const realSet = rig.fx.source.setMarker.bind(rig.fx.source);
  const realGet = rig.fx.source.getIssue.bind(rig.fx.source);
  let written = false;
  rig.override.setMarker = async (k: string, m: never) => {
    await realSet(k, m);
    written = true;
  };
  rig.override.getIssue = async (k: string) => {
    if (written) throw new ProviderError("transient", "try again");
    return realGet(k);
  };
  await rig.poll();
  expect(await rig.markers(key)).toContain("failed");
  delete rig.override.setMarker;
  delete rig.override.getIssue;
  // A human clears the marker; the next poll must set it again rather than trust the old intent.
  await rig.fx.advanceTime();
  await rig.fx.human.removeMarker(key, "failed");
  rig.clock.advanceMinutes(10);
  await rig.poll();
  expect(await rig.markers(key)).toContain("failed");
});
