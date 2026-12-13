import { sha256 } from "../db/hash.js";
import type { EngineAction } from "../engine/registries.js";
import { validateIssueBody } from "../issues/issue-body.js";
import { withIntent } from "../runs/intents.js";
import { commentKey, postCommentIntent } from "../runs/projection.js";
import { fenced, ORIGINAL_ISSUE_INTRO } from "./comments.js";
import { fromStep, storedResult } from "./stored.js";
import type { ActionEnv } from "./types.js";
import { failure } from "./types.js";

export const ISSUE_BODY_UPDATE_KEY = "issue_body:update";

/** Providers may normalize line endings and the trailing newline; the comparison does not. */
const same = (a: string, b: string): boolean =>
  a.replace(/\r\n/g, "\n").trimEnd() === b.replace(/\r\n/g, "\n").trimEnd();

/**
 * The one place Argonyx rewrites an issue body (D2): after intake standardized a human-written
 * issue. The original text is posted as a comment first, so a crash between the two writes loses
 * nothing, and the new body must pass the issue standard in final mode.
 */
export function updateIssueAction(env: ActionEnv): EngineAction {
  return {
    name: "update_issue",
    async run(ctx, deps, args) {
      const stepId = fromStep(args, "intake");
      const artifact = storedResult(deps.store, ctx.runId, stepId)?.artifact;
      if (typeof artifact !== "string" || artifact.trim() === "") {
        return failure("no_standardized_body", { step: stepId });
      }
      const checked = validateIssueBody(artifact, { mode: "final" });
      if (!checked.ok) return failure("invalid_standardized_body", { findings: checked.findings });

      const current = await env.source.getIssue(env.issueKey);
      if (current === null) return failure("issue_missing", { issue: env.issueKey });
      const detail = { beforeHash: sha256(current.body), afterHash: sha256(artifact) };
      if (same(current.body, artifact)) return { ok: true, detail, inputPatch: { body: artifact } };

      // The one update this run is allowed has already happened, so a different artifact would be
      // skipped by the intent while the action claimed it, leaving later steps with a body the
      // tracker does not have.
      const updated = (deps.store.exportRun(ctx.runId)?.intents ?? []).some(
        (i) => i.action_key === ISSUE_BODY_UPDATE_KEY && i.state === "done",
      );
      if (updated) return failure("issue_body_already_updated", { afterHash: detail.afterHash });

      // A person edited the issue after admission: the original comment below would preserve stale
      // text and the write would discard their edit, so stop and let a human decide.
      if (!same(current.body, ctx.input.body)) {
        return failure("issue_body_changed", {
          beforeHash: sha256(ctx.input.body),
          currentHash: detail.beforeHash,
        });
      }

      // A body an earlier run already rewrote keeps that run's original, so a second rewrite does
      // not replace the source text with standardized text.
      const original = ctx.input.original ?? ctx.input.body;

      await postCommentIntent({
        store: deps.store,
        runId: ctx.runId,
        source: env.source,
        issueKey: env.issueKey,
        actionKey: commentKey("original_issue"),
        body: `${ORIGINAL_ISSUE_INTRO}\n\n${fenced(ctx.input.body)}`,
      });

      await withIntent(deps.store, ctx.runId, ISSUE_BODY_UPDATE_KEY, "issue_body", {
        probe: async () => {
          const now = await env.source.getIssue(env.issueKey);
          return { done: now !== null && same(now.body, artifact) };
        },
        perform: async () => {
          await env.source.updateBody(env.issueKey, artifact);
          deps.store.appendRunEvent({
            runId: ctx.runId,
            kind: "issue_body_updated",
            detail: {
              action: "update_issue",
              before_hash: detail.beforeHash,
              after_hash: detail.afterHash,
              body_hash: deps.store.putPayload(artifact, "issue_body"),
              // The engine's own record of the original, read back on resume and by later runs.
              original_hash: deps.store.putPayload(original, "original_issue"),
            },
          });
          return {};
        },
      });
      return { ok: true, detail, inputPatch: { body: artifact, original } };
    },
  };
}
