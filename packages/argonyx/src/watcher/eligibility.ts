import type { Store } from "../db/store.js";
import type { IssueSource, IssueSummary } from "../providers/types.js";
import { admissionNotice } from "./notices.js";
import type { StructuredLogger } from "./types.js";

export type Eligibility =
  | { eligible: true; previousRunId?: string }
  | { eligible: false; reason: string };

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
}

/**
 * Re-entry rules for an open issue with the trigger and no active run (spec 14, "Eligibility").
 * Posts the `crash_loop` notice when it is the first time an issue reaches the interruption cap.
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

  // failed, cancelled, success (a run that is still running or paused is an active run).
  const blocked = summary.markers.has("failed") || summary.markers.has("done");
  if (!blocked) return { eligible: true, previousRunId: last.run_id };
  if (await triggerIsNewer()) return { eligible: true, previousRunId: last.run_id };
  return { eligible: false, reason: `last run ${outcome}; the trigger has not been re-applied` };
}
