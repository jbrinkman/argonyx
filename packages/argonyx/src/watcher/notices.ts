import { type CommentKind, composeComment } from "../actions/comment-shape.js";
import { PROJECT_SETTINGS_FILE } from "../config/project-settings.js";
import { sha256 } from "../db/hash.js";
import { redact } from "../db/redact.js";
import type { Store } from "../db/store.js";
import type { Issue, IssueSource } from "../providers/types.js";
import { withAdmissionIntent } from "../runs/intents.js";
import type { StructuredLogger } from "./types.js";

export type NoticeReason = "bad_dependency" | "missing_workflow" | "crash_loop" | "failure_loop";

const NOTICE_TITLE: Record<NoticeReason, string> = {
  bad_dependency: "Argonyx could not start this issue: its Dependencies line is not valid.",
  missing_workflow: "Argonyx could not start this issue: the workflow for it does not exist.",
  crash_loop:
    "Argonyx stopped retrying this issue: its runs were interrupted too many times in a row.",
  failure_loop:
    "Argonyx stopped retrying this issue: its runs failed and Argonyx could not confirm the failed marker.",
};

/** Bad dependencies and a missing workflow set `failed`; the two loops hold the issue for a human. */
const NOTICE_KIND: Record<NoticeReason, CommentKind> = {
  bad_dependency: "failure",
  missing_workflow: "failure",
  crash_loop: "punch_out",
  failure_loop: "punch_out",
};

const NEXT_STEP: Record<NoticeReason, string> = {
  bad_dependency: "Fix the issue body, then re-apply the trigger to try again.",
  missing_workflow: `Fix the routing in ${PROJECT_SETTINGS_FILE} or add the workflow, then re-apply the trigger.`,
  crash_loop: "Remove needs-human when the cause is fixed to start a new run.",
  failure_loop:
    "Remove needs-human, or re-apply the trigger, when the cause is fixed to start a new run.",
};

export function bodyHash(issue: Pick<Issue, "body">): string {
  return sha256(issue.body).slice(0, 12);
}

export interface NoticeInput {
  store: Store;
  source: IssueSource;
  logger: StructuredLogger;
  projectId: string;
  issue: Issue;
  reason: NoticeReason;
  detail: string;
  /** Replaces the body hash in the key (the crash-loop notice is keyed by the last run). */
  keySuffix?: string;
}

/**
 * A failure or hold that happens before any run exists (spec 14, "Admission notices"). One
 * comment per key (so repeated polls do not repost), the marker once, and an `admission_failed`
 * event that records the issue's `updatedAt` so the issue is skipped until it changes.
 */
export async function admissionNotice(input: NoticeInput): Promise<void> {
  const { store, source, issue, reason } = input;
  const noticeKey = `${reason}:${input.keySuffix ?? bodyHash(issue)}`;
  const line = `argonyx-admission: ${noticeKey}`;
  const detail = redact(input.detail);
  const scope = { projectId: input.projectId, issueRef: issue.key };
  // One comment per notice, ever: its intent is keyed by the notice.
  await withAdmissionIntent(store, scope, `comment:${noticeKey}`, "post_comment", {
    async probe() {
      const found = await source.findComment(issue.key, line);
      return found === null ? { done: false } : { done: true, effectRef: found.id };
    },
    async perform() {
      const body = composeComment({
        kind: NOTICE_KIND[reason],
        explanation: NOTICE_TITLE[reason],
        next: NEXT_STEP[reason],
        details: [detail],
      });
      const posted = await source.postComment(issue.key, `${body}\n\n${line}`);
      return { effectRef: posted.id };
    },
  });
  // The marker is set again whenever the notice recurs (a human may have cleared it), so each
  // occurrence is its own intent.
  const marker = reason === "crash_loop" || reason === "failure_loop" ? "needs-human" : "failed";
  const keyPrefix = `marker:${marker}:${noticeKey}:`;
  const recorded = store
    .providerEvents(input.projectId, { issueRef: issue.key, kind: "admission_failed" })
    .filter((e) => e.detail !== null && JSON.parse(e.detail).notice_key === noticeKey).length;
  // A marker intent with no matching event means an earlier notice stopped after writing the
  // marker (its final read failed). Whether the marker is still there is unknown, so that
  // occurrence is not reused: a new intent probes and, if needed, sets it again.
  const attempted = store
    .admissionIntents(input.projectId, issue.key)
    .filter((i) => i.action_key.startsWith(keyPrefix)).length;
  const occurrence = Math.max(recorded, attempted);
  await withAdmissionIntent(store, scope, `${keyPrefix}${occurrence}`, "set_marker", {
    async probe() {
      return (await source.getIssue(issue.key))?.markers.has(marker)
        ? { done: true }
        : { done: false };
    },
    async perform() {
      await source.setMarker(issue.key, marker);
      return {};
    },
  });
  // Suppress the issue only for the revision that was validated. If a human changed the body or
  // the markers (beyond the one this notice set) since, that revision was never checked, so no
  // timestamp is stored and the next poll evaluates it. The notice's own writes move `updatedAt`
  // and are expected.
  const after = await source.getIssue(issue.key);
  const expected = new Set([...issue.markers, marker]);
  const validated =
    after !== null &&
    after.body === issue.body &&
    after.markers.size === expected.size &&
    [...after.markers].every((m) => expected.has(m));
  store.recordProviderEvent({
    projectId: input.projectId,
    issueRef: issue.key,
    kind: "admission_failed",
    detail: {
      reason,
      notice_key: noticeKey,
      message: detail,
      updated_at: validated ? after.updatedAt : null,
    },
  });
  input.logger.warn(
    { project_id: input.projectId, issue: issue.key },
    `issue #${issue.key} was not admitted (${reason}): ${detail}`,
  );
}

/** True when the issue already got a notice and has not changed since (its `updatedAt` is the same). */
export function noticeStillCurrent(
  store: Store,
  projectId: string,
  issueRef: string,
  updatedAt: string,
): boolean {
  const events = store.providerEvents(projectId, { issueRef, kind: "admission_failed" });
  const last = events.at(-1);
  if (!last?.detail) return false;
  const parsed = JSON.parse(last.detail) as { updated_at?: string };
  return parsed.updated_at === updatedAt;
}
