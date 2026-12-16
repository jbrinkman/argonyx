import { expect, test } from "vitest";
import { postCommentIntent, runLine } from "../../src/runs/projection.js";
import { makeRig, PAUSING } from "./rig.js";

/** Expected first lines, written from the spec: "[AI] " followed by the kind header. */
const FAILURE = "[AI] Argonyx run failed.";
const PUNCH_OUT = "[AI] Argonyx paused this issue and needs you to act.";
const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const OK = { ok: { status: "pass" } };

type Rig = Awaited<ReturnType<typeof makeRig>>;

const firstLine = (body = "") => body.split("\n")[0];

/** Makes every `setMarker` call fail, as during a provider outage. Comments still post. */
function outage(rig: Rig): () => void {
  const source = rig.fx.source;
  const real = source.setMarker.bind(source);
  source.setMarker = async () => {
    throw new Error("gh call failed");
  };
  return () => {
    source.setMarker = real;
  };
}

// [AC3] Failure comments built by the run manager.
test("[AC3] a provider-outage failure comment from the run manager opens with the prefixed failure header", async () => {
  const rig = await makeRig();
  const restore = outage(rig);
  const result = await rig.manager.start(rig.project, await rig.admission());
  restore();
  expect(result).toMatchObject({ ok: false, reason: "provider_unavailable" });
  const failed = (await rig.comments()).filter((c) => c.includes("/comment:failure"));
  expect(failed).toHaveLength(1);
  expect(firstLine(failed[0])).toBe(FAILURE);
});

// [AC3] An engine exception is a failure comment too.
const ACTION_WORKFLOW = `name: flow
steps:
  - id: deliver
    actions:
      - open_pull_request: { plan: plan }
`;

test("[AC3] an engine-error failure comment from the run manager opens with the prefixed failure header", async () => {
  const rig = await makeRig({
    workflow: ACTION_WORKFLOW,
    actions: {
      async open_pull_request() {
        throw new Error("action exploded");
      },
    },
  });
  await rig.manager.start(rig.project, await rig.admission());
  await rig.manager.whenIdle();
  const failed = (await rig.comments()).filter((c) => c.includes("/comment:failure"));
  expect(failed).toHaveLength(1);
  expect(firstLine(failed[0])).toBe(FAILURE);
});

// [AC3] A pause comment from the run manager opens with the prefixed punch-out header.
test("[AC3] a pause comment from the run manager opens with the prefixed punch-out header", async () => {
  const rig = await makeRig({ workflow: PAUSING, script: { worker: [OK] } });
  const result = await rig.manager.start(rig.project, await rig.admission());
  if (!result.ok) throw new Error(result.reason);
  await rig.manager.whenIdle();
  const [pause = ""] = await rig.comments();
  expect(pause).toContain("argonyx-run:");
  expect(firstLine(pause)).toBe(PUNCH_OUT);
});

// [AC1] / [CN1] / [CN3]: recovery still finds its own comment by the run line, and the stored body
// keeps the prefix, the redaction and the trailer.
/** A real run row, so intents can reference it. The run itself does not matter to these tests. */
async function realRunId(rig: Rig): Promise<string> {
  const restore = outage(rig);
  await rig.manager.start(rig.project, await rig.admission());
  restore();
  const run = rig.store.lastRunForIssue("p1", rig.key);
  if (!run) throw new Error("no run row");
  return run.run_id;
}

test("[CN1] a run comment is found by its argonyx-run line after the prefix, so recovering a pending intent posts nothing new", async () => {
  const rig = await makeRig();
  const runId = await realRunId(rig);
  const actionKey = "comment:text:recover";
  const line = runLine(runId, actionKey);
  // The comment reached the provider, then the process died before the intent was marked done.
  const posted = await rig.fx.source.postComment(
    rig.key,
    `Argonyx run failed.\n\nexplained\n\n${line}`,
  );
  rig.store.beginIntent({ runId, actionKey, kind: "comment" });
  const found = await rig.fx.source.findComment(rig.key, line);
  expect(found?.id).toBe(posted.id);
  expect(firstLine(found?.body)).toBe(FAILURE);
  const retried = await postCommentIntent({
    store: rig.store,
    runId,
    source: rig.fx.source,
    issueKey: rig.key,
    actionKey,
    body: "Argonyx run failed.\n\nexplained",
  });
  // Skipped by the probe (the intent was pending, not done), which found the comment by its line.
  expect(retried).toMatchObject({ status: "skipped", effectRef: posted.id });
  expect((await rig.comments()).filter((c) => c.includes(line))).toHaveLength(1);
});

// [CN3] Secrets stay redacted in the stored, prefixed comment.
test("[CN3] a secret in a run comment is redacted and the stored comment still opens with the prefix", async () => {
  const rig = await makeRig();
  const runId = await realRunId(rig);
  await postCommentIntent({
    store: rig.store,
    runId,
    source: rig.fx.source,
    issueKey: rig.key,
    actionKey: "comment:text:redact",
    body: `Argonyx run failed.\n\nerror token=${SECRET}`,
  });
  const trailer = runLine(runId, "comment:text:redact");
  const body = (await rig.comments()).find((c) => c.includes(trailer));
  expect(body).toBeDefined();
  expect(firstLine(body)).toBe(FAILURE);
  expect(body).not.toContain(SECRET);
});
