import { describe, expect, test, vi } from "vitest";
import { sha256 } from "../../src/db/hash.js";
import { GOOD_ISSUE } from "../issues/fixtures.js";
import { actionRig, recordStep } from "./rig.js";

const ORIGINAL = "Please add an export button.\n\n```sh\nrun it\n```\n";

async function rigWithIntake(body: string = GOOD_ISSUE) {
  const rig = await actionRig();
  rig.ctx.input.body = ORIGINAL;
  await rig.fx.source.updateBody(rig.key, ORIGINAL);
  recordStep(rig.store, rig.runId, "intake", "agent", {
    status: "ok",
    summary: "standardized",
    artifact: body,
  });
  return rig;
}

describe("update_issue (R5b)", () => {
  test("the original body is posted as a comment before the body is replaced", async () => {
    const rig = await rigWithIntake();
    const out = await rig.run("update_issue", { from: "intake" });
    expect(out.ok).toBe(true);
    const issue = await rig.fx.source.getIssue(rig.key);
    expect(issue?.body.trim()).toBe(GOOD_ISSUE.trim());
    const [comment = ""] = await rig.comments();
    // [AC1] the original-issue note says what happened and that the quoted text is the original.
    expect(comment.split("\n")[0]).toBe("[AI] Information from Argonyx, nothing to do.");
    expect(comment).toMatch(/did not follow the standard/);
    expect(comment).toMatch(/rewrote it/);
    expect(comment).toMatch(/issue body now holds the rewrite/);
    expect(comment).toMatch(/text quoted below is the original/);
    expect(comment).toContain("Please add an export button.");
    expect(comment.trimEnd().split("\n").at(-1)).toBe(
      `argonyx-run: ${rig.runId}/comment:original_issue`,
    );
  });

  test("the original-issue comment fence is longer than any fence inside the body", async () => {
    const rig = await rigWithIntake();
    await rig.run("update_issue", { from: "intake" });
    const [comment = ""] = await rig.comments();
    const open = comment.split("\n").find((l) => /^`{4,}$/.test(l));
    expect(open).toBe("````");
    expect(comment).toContain("```sh\nrun it\n```");
  });

  test("a failure between the two writes leaves the original intact and the original comment posted", async () => {
    const rig = await rigWithIntake();
    vi.spyOn(rig.fx.source, "updateBody").mockRejectedValueOnce(new Error("tracker down"));
    await expect(rig.run("update_issue", { from: "intake" })).rejects.toThrow("tracker down");
    expect((await rig.fx.source.getIssue(rig.key))?.body.trim()).toBe(ORIGINAL.trim());
    expect(await rig.comments()).toHaveLength(1);
    // The retry finishes the update without a second original-issue comment.
    expect((await rig.run("update_issue", { from: "intake" })).ok).toBe(true);
    expect(await rig.comments()).toHaveLength(1);
    expect((await rig.fx.source.getIssue(rig.key))?.body.trim()).toBe(GOOD_ISSUE.trim());
  });

  test("an issue edited after admission is not overwritten and nothing is written", async () => {
    const rig = await rigWithIntake();
    const edited = "A person rewrote this while intake ran.\n";
    await rig.fx.source.updateBody(rig.key, edited);
    const out = await rig.run("update_issue", { from: "intake" });
    expect(out).toMatchObject({ ok: false, detail: { reason: "issue_body_changed" } });
    expect((await rig.fx.source.getIssue(rig.key))?.body.trim()).toBe(edited.trim());
    expect(await rig.comments()).toEqual([]);
    expect(rig.intents()).toEqual([]);
  });

  test("a standardized body that fails final-mode validation is rejected and the issue is not changed", async () => {
    const rig = await rigWithIntake("# Too thin\n\nNothing else.\n");
    const out = await rig.run("update_issue", { from: "intake" });
    expect(out).toMatchObject({ ok: false, detail: { reason: "invalid_standardized_body" } });
    expect(JSON.stringify(out.detail)).toContain("findings");
    expect((await rig.fx.source.getIssue(rig.key))?.body.trim()).toBe(ORIGINAL.trim());
    expect(await rig.comments()).toEqual([]);
  });

  test("a missing standardized body is no_standardized_body", async () => {
    const rig = await actionRig();
    recordStep(rig.store, rig.runId, "intake", "agent", { status: "blocked", summary: "s" });
    expect(await rig.run("update_issue", { from: "intake" })).toMatchObject({
      ok: false,
      detail: { reason: "no_standardized_body" },
    });
    expect(await rig.run("update_issue", { from: "nope" })).toMatchObject({
      ok: false,
      detail: { reason: "no_standardized_body" },
    });
  });

  test("running the action twice updates once and posts one original-issue comment", async () => {
    const rig = await rigWithIntake();
    const spy = vi.spyOn(rig.fx.source, "updateBody");
    await rig.run("update_issue", { from: "intake" });
    await rig.run("update_issue", { from: "intake" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await rig.comments()).toHaveLength(1);
  });

  test("a second update with a different artifact fails instead of claiming a body the tracker lacks", async () => {
    const rig = await rigWithIntake();
    const first = await rig.run("update_issue", { from: "intake" });
    expect(first.ok).toBe(true);
    // The interpreter applies the patch to the run input before the next step.
    rig.ctx.input.body = first.inputPatch?.body ?? "";
    const other = GOOD_ISSUE.replace("Export button", "Export action");
    recordStep(rig.store, rig.runId, "intake2", "agent", { status: "ok", artifact: other });
    const out = await rig.run("update_issue", { from: "intake2" });
    expect(out).toMatchObject({ ok: false, detail: { reason: "issue_body_already_updated" } });
    expect(out.inputPatch).toBeUndefined();
    expect((await rig.fx.source.getIssue(rig.key))?.body.trim()).toBe(GOOD_ISSUE.trim());
  });

  test("an identical body is a success that changes nothing", async () => {
    const rig = await actionRig();
    rig.ctx.input.body = GOOD_ISSUE;
    await rig.fx.source.updateBody(rig.key, GOOD_ISSUE);
    recordStep(rig.store, rig.runId, "intake", "agent", { status: "ok", artifact: GOOD_ISSUE });
    const spy = vi.spyOn(rig.fx.source, "updateBody");
    expect((await rig.run("update_issue", { from: "intake" })).ok).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    expect(await rig.comments()).toEqual([]);
  });

  test("the returned inputPatch replaces the run input body and the run records issue_body_updated with before and after hashes", async () => {
    const rig = await rigWithIntake();
    const before = (await rig.fx.source.getIssue(rig.key))?.body ?? "";
    const out = await rig.run("update_issue", { from: "intake" });
    expect(out.inputPatch).toEqual({ body: GOOD_ISSUE, original: ORIGINAL });
    expect(out.detail).toEqual({ beforeHash: sha256(before), afterHash: sha256(GOOD_ISSUE) });
    const events = (rig.store.exportRun(rig.runId)?.events ?? []).filter(
      (e) => e.kind === "issue_body_updated",
    );
    expect(events).toHaveLength(1);
    const detail = JSON.parse(events[0]?.detail ?? "{}");
    expect(detail).toMatchObject({ before_hash: sha256(before), after_hash: sha256(GOOD_ISSUE) });
  });

  test("the original body is stored as original_issue and its hash is on the issue_body_updated event, so the run reads it back without the tracker comment", async () => {
    const rig = await rigWithIntake();
    await rig.run("update_issue", { from: "intake" });
    const events = (rig.store.exportRun(rig.runId)?.events ?? []).filter(
      (e) => e.kind === "issue_body_updated",
    );
    expect(events).toHaveLength(1);
    const detail = JSON.parse(events[0]?.detail ?? "{}") as { original_hash?: string };
    expect(detail.original_hash).toBe(sha256(ORIGINAL));
    expect(rig.store.getPayload(detail.original_hash ?? "")).toBe(ORIGINAL);
  });

  test("an identical body returns no original, since nothing was rewritten", async () => {
    const rig = await actionRig();
    rig.ctx.input.body = GOOD_ISSUE;
    await rig.fx.source.updateBody(rig.key, GOOD_ISSUE);
    recordStep(rig.store, rig.runId, "intake", "agent", { status: "ok", artifact: GOOD_ISSUE });
    const out = await rig.run("update_issue", { from: "intake" });
    expect(out.inputPatch).toEqual({ body: GOOD_ISSUE });
  });

  test("a second rewrite keeps the original an earlier run recorded, not the standardized body", async () => {
    const rig = await rigWithIntake();
    // An earlier run recorded this original; this run starts from the body it left.
    rig.ctx.input.body = ORIGINAL;
    rig.ctx.input.original = "The very first text.";
    const out = await rig.run("update_issue", { from: "intake" });
    expect(out.inputPatch).toEqual({ body: GOOD_ISSUE, original: "The very first text." });
    const detail = JSON.parse(
      (rig.store.exportRun(rig.runId)?.events ?? []).find((e) => e.kind === "issue_body_updated")
        ?.detail ?? "{}",
    ) as { original_hash?: string };
    expect(rig.store.getPayload(detail.original_hash ?? "")).toBe("The very first text.");
  });
});
