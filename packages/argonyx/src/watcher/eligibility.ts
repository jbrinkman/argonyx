import type { Store } from "../db/store.js";
import type { IssueSource, IssueSummary } from "../providers/types.js";
import { admissionNotice } from "./notices.js";
import type { StructuredLogger } from "./types.js";

export type Eligibility =
  | { eligible: true; previousRunId?: string }
  | { eligible: false; reason: string };

const MINUTE_MS = 60_000;

/** True when `a` is a later instant than `b`. An unparsable time is never newer. */
export function isNewerThan(a: string, b: string): boolean {
  const left = Date.parse(a);
  const right = Date.parse(b);
  return !Number.isNaN(left) && !Number.isNaN(right) && left > right;
}

export interface EligibilityInput {
  store: Store;
  source: IssueSource;
  logger: StructuredLogger;
  projectId: string;
  summary: IssueSummary;
  maxConsecutiveInterruptions: number;
  maxConsecutiveUnconfirmedFailures: number;
  unconfirmedFailureBackoffMinutes: number;
  /** The injected clock: the back-off is measured against it. */
  now: Date;
}

/**
 * Re-entry rules for an open issue with the trigger and no active run (spec 14, "Eligibility").
 * Posts the `crash_loop` and `failure_loop` notices when it is the first time an issue reaches
 * its cap.
 */
export async function checkEligibility(input: EligibilityInput): Promise<Eligibility> {
  const { store, source, summary, projectId } = input;
  const last = store.lastRunForIssue(projectId, summary.key);
  if (!last) return { eligible: true };
  const outcome = store.getRunState(last.run_id);
  const finishedAt = store.runStateAt(last.run_id) ?? "";
  // The fresh read is only needed when a rule depends on when the trigger was applied.
  const triggerIsNewer = async (): Promise<boolean> => {
    const issue = await source.getIssue(summary.key);
    return issue?.triggerAppliedAt !== undefined && isNewerThan(issue.triggerAppliedAt, finishedAt);
  };

  if (outcome === "interrupted") {
    // A new trigger application starts a new run with a fresh count.
    if (await triggerIsNewer()) return { eligible: true };
    const count = store.consecutiveInterruptedRuns(projectId, summary.key);
    if (count < input.maxConsecutiveInterruptions)
      return { eligible: true, previousRunId: last.run_id };
    if (summary.markers.has("needs-human")) {
      return { eligible: false, reason: "crash loop: waiting for a human to remove needs-human" };
    }
    const issue = await source.getIssue(summary.key);
    if (!issue) return { eligible: false, reason: "issue no longer exists" };
    // The hold counts as released only if it was confirmed applied: the notice comment can
    // succeed while setting needs-human fails, and then nobody has released anything.
    const holdPrefix = `marker:needs-human:crash_loop:${last.run_id}:`;
    const holdApplied = store
      .admissionIntents(projectId, summary.key)
      .some((i) => i.action_key.startsWith(holdPrefix) && i.state === "done");
    // needs-human is gone after a confirmed hold: a human cleared it. The count starts over.
    if (holdApplied) return { eligible: true };
    await admissionNotice({
      store,
      source,
      logger: input.logger,
      projectId,
      issue,
      reason: "crash_loop",
      keySuffix: last.run_id,
      detail: `The last ${count} runs for this issue were interrupted (the limit is ${input.maxConsecutiveInterruptions}, max_consecutive_interruptions).`,
    });
    return { eligible: false, reason: "crash loop cap reached" };
  }

  if (outcome === "failed") {
    const unconfirmed = store.consecutiveUnconfirmedFailedRuns(projectId, summary.key);
    if (unconfirmed > 0) return unconfirmedFailure(input, last.run_id, unconfirmed, finishedAt);
  }

  // failed, cancelled, success (a run that is still running or paused is an active run).
  const blocked = summary.markers.has("failed") || summary.markers.has("done");
  if (!blocked) return { eligible: true, previousRunId: last.run_id };
  if (await triggerIsNewer()) return { eligible: true, previousRunId: last.run_id };
  return { eligible: false, reason: `last run ${outcome}; the trigger has not been re-applied` };
}

/**
 * The last `count` runs failed and none of them confirmed the `failed` marker. Below the cap the
 * issue waits a back-off of `backoff x 2^(count-1)` minutes after the last run finished. At the
 * cap it is held until a human removes `needs-human` or re-applies the trigger, and the hold
 * posts one `failure_loop` notice. A release starts a run with no `previousRunId`, so the count
 * restarts at 0.
 */
async function unconfirmedFailure(
  input: EligibilityInput,
  lastRunId: string,
  count: number,
  finishedAt: string,
): Promise<Eligibility> {
  const { store, source, summary, projectId } = input;
  const issue = await source.getIssue(summary.key);
  // A new trigger application starts a new run with a fresh count.
  if (issue?.triggerAppliedAt !== undefined && isNewerThan(issue.triggerAppliedAt, finishedAt)) {
    return { eligible: true };
  }
  if (summary.markers.has("failed") || summary.markers.has("done")) {
    return { eligible: false, reason: "last run failed; the trigger has not been re-applied" };
  }
  if (count < input.maxConsecutiveUnconfirmedFailures) {
    const waitMs = input.unconfirmedFailureBackoffMinutes * 2 ** (count - 1) * MINUTE_MS;
    const retryAt = Date.parse(finishedAt) + waitMs;
    if (input.now.getTime() < retryAt) {
      return {
        eligible: false,
        reason: `unconfirmed failure back-off: next start at ${new Date(retryAt).toISOString()}`,
      };
    }
    return { eligible: true, previousRunId: lastRunId };
  }
  if (summary.markers.has("needs-human")) {
    return { eligible: false, reason: "failure loop: waiting for a human to remove needs-human" };
  }
  if (!issue) return { eligible: false, reason: "issue no longer exists" };
  // Released only if the hold was confirmed applied: the notice can post while setting
  // needs-human fails, and then nobody has released anything.
  const holdPrefix = `marker:needs-human:failure_loop:${lastRunId}:`;
  const holdApplied = store
    .admissionIntents(projectId, summary.key)
    .some((i) => i.action_key.startsWith(holdPrefix) && i.state === "done");
  // needs-human is gone after a confirmed hold: a human cleared it. The count starts over.
  if (holdApplied) return { eligible: true };
  await admissionNotice({
    store,
    source,
    logger: input.logger,
    projectId,
    issue,
    reason: "failure_loop",
    keySuffix: lastRunId,
    detail: `The last ${count} runs for this issue failed and Argonyx could not confirm the failed marker (the limit is ${input.maxConsecutiveUnconfirmedFailures}, max_consecutive_unconfirmed_failures).`,
  });
  return { eligible: false, reason: "failure loop cap reached" };
}
