import { expect, test } from "vitest";
import { withIntent } from "../../src/runs/intents.js";
import {
  clearMarkerIntent,
  commentKey,
  markerKey,
  postCommentIntent,
  setMarkerIntent,
} from "../../src/runs/projection.js";
import { seeded } from "../db/helpers.js";
import { createFileIssueSourceFixture } from "../support/providers/file-fixture.js";

async function rig() {
  const { store, runId } = seeded();
  const fx = await createFileIssueSourceFixture();
  const key = await fx.human.createIssue({ title: "T", body: "B", markers: ["trigger"] });
  return { store, runId, fx, key };
}

const intentOf = (store: ReturnType<typeof seeded>["store"], runId: string, key: string) =>
  store.exportRun(runId)?.intents.find((i) => i.action_key === key);

test("[intents] a second call with the same run and action key performs nothing when the first is done", async () => {
  const { store, runId } = seeded();
  let performed = 0;
  const opts = {
    probe: async () => ({ done: false }),
    perform: async () => {
      performed++;
      return { effectRef: "x", value: 5 };
    },
  };
  const first = await withIntent(store, runId, "k", "test", opts);
  const second = await withIntent(store, runId, "k", "test", opts);
  expect(first).toMatchObject({ status: "performed", value: 5, effectRef: "x" });
  expect(second.status).toBe("skipped");
  expect(performed).toBe(1);
  expect(intentOf(store, runId, "k")?.state).toBe("done");
});

test("[intents] a pending intent whose effect already exists at the provider becomes done without a second write", async () => {
  const { store, runId } = seeded();
  // The crash happened between the provider write and the `done` event.
  store.beginIntent({ runId, actionKey: "k", kind: "test" });
  let performed = 0;
  const out = await withIntent(store, runId, "k", "test", {
    probe: async () => ({ done: true, effectRef: "found" }),
    perform: async () => {
      performed++;
      return {};
    },
  });
  expect(out).toMatchObject({ status: "skipped", effectRef: "found" });
  expect(performed).toBe(0);
  const row = intentOf(store, runId, "k");
  expect(row).toMatchObject({ state: "done", effect_ref: "found" });
});

test("[intents] a throwing perform records failed and rethrows; a later call tries again", async () => {
  const { store, runId } = seeded();
  await expect(
    withIntent(store, runId, "k", "test", {
      probe: async () => ({ done: false }),
      perform: async () => {
        throw new Error("boom");
      },
    }),
  ).rejects.toThrow("boom");
  expect(intentOf(store, runId, "k")?.state).toBe("failed");
  const retry = await withIntent(store, runId, "k", "test", {
    probe: async () => ({ done: false }),
    perform: async () => ({ effectRef: "ok" }),
  });
  expect(retry.status).toBe("performed");
  expect(intentOf(store, runId, "k")?.state).toBe("done");
});

test("[intents] a new run never reuses an old run's intents", async () => {
  const { store, runId } = seeded();
  await withIntent(store, runId, "k", "test", {
    probe: async () => ({ done: false }),
    perform: async () => ({}),
  });
  store.appendRunEvent({ runId, kind: "finished", outcome: "failed", reason: "x" });
  const second = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: "1",
    workflow: "default",
  });
  if (!second.ok) throw new Error("no run");
  let performed = 0;
  await withIntent(store, second.runId, "k", "test", {
    probe: async () => ({ done: false }),
    perform: async () => {
      performed++;
      return {};
    },
  });
  expect(performed).toBe(1);
});

test("[projection] marker intents use the canonical keys and write once", async () => {
  const { store, runId, fx, key } = await rig();
  const args = { store, runId, source: fx.source, issueKey: key };
  expect(markerKey("set", "running")).toBe("marker:set:running");
  expect((await setMarkerIntent({ ...args, marker: "running" })).status).toBe("performed");
  expect((await setMarkerIntent({ ...args, marker: "running" })).status).toBe("skipped");
  expect((await fx.source.getIssue(key))?.markers.has("running")).toBe(true);
  expect((await clearMarkerIntent({ ...args, marker: "running" })).status).toBe("performed");
  expect((await fx.source.getIssue(key))?.markers.has("running")).toBe(false);
  expect(intentOf(store, runId, "marker:set:running")?.state).toBe("done");
  expect(intentOf(store, runId, "marker:clear:running")?.state).toBe("done");
});

test("[projection] a marker already at the provider is a probe hit, not a second write", async () => {
  const { store, runId, fx, key } = await rig();
  await fx.source.setMarker(key, "needs-human");
  const out = await setMarkerIntent({
    store,
    runId,
    source: fx.source,
    issueKey: key,
    marker: "needs-human",
  });
  expect(out.status).toBe("skipped");
  expect(intentOf(store, runId, "marker:set:needs-human")?.state).toBe("done");
});

test("[projection] an epoch suffix lets a marker be set again after it was cleared", async () => {
  const { store, runId, fx, key } = await rig();
  const args = { store, runId, source: fx.source, issueKey: key };
  await setMarkerIntent({ ...args, marker: "running" });
  await clearMarkerIntent({ ...args, marker: "running" });
  expect((await setMarkerIntent({ ...args, marker: "running", epoch: 1 })).status).toBe(
    "performed",
  );
  expect(intentOf(store, runId, "marker:set:running:1")?.state).toBe("done");
});

test("[projection] a comment ends with the argonyx-run line and a repeat is not posted twice", async () => {
  const { store, runId, fx, key } = await rig();
  const args = {
    store,
    runId,
    source: fx.source,
    issueKey: key,
    actionKey: commentKey("text", "s1"),
    body: "hello",
  };
  expect(commentKey("pause", "stuck", "s9")).toBe("comment:pause:stuck:s9");
  expect((await postCommentIntent(args)).status).toBe("performed");
  expect((await postCommentIntent(args)).status).toBe("skipped");
  const issue = await fx.source.getIssue(key);
  expect(issue?.comments).toHaveLength(1);
  expect(issue?.comments[0]?.body.trimEnd().endsWith(`argonyx-run: ${runId}/comment:text:s1`)).toBe(
    true,
  );
});

test("[projection] a comment already at the provider (crash before done) is found by its run line", async () => {
  const { store, runId, fx, key } = await rig();
  const actionKey = "comment:text:s1";
  await fx.source.postComment(key, `earlier\n\nargonyx-run: ${runId}/${actionKey}`);
  store.beginIntent({ runId, actionKey, kind: "comment" });
  const out = await postCommentIntent({
    store,
    runId,
    source: fx.source,
    issueKey: key,
    actionKey,
    body: "earlier",
  });
  expect(out.status).toBe("skipped");
  expect((await fx.source.getIssue(key))?.comments).toHaveLength(1);
});
