import type { ProjectSettings } from "../config/project-settings.js";
import type { UserSettings } from "../config/user-settings.js";
import type { WaitingIssueRow } from "../db/types.js";

const MINUTE_MS = 60_000;

export function addMinutes(from: Date, minutes: number): Date {
  return new Date(from.getTime() + minutes * MINUTE_MS);
}

/** The poll interval and the backoff ceiling: a project's value, else the user's (spec 14 D2). */
export function effectivePolling(
  user: Pick<UserSettings, "polling">,
  project: Pick<ProjectSettings, "polling"> | undefined,
): { interval: number; maxBackoff: number } {
  return {
    interval: project?.polling?.poll_interval_minutes ?? user.polling.poll_interval_minutes,
    maxBackoff: project?.polling?.poll_max_backoff_minutes ?? user.polling.poll_max_backoff_minutes,
  };
}

/** The next backoff: the base when there is none yet, else double, never past the maximum. */
export function nextBackoff(previous: number | undefined, base: number, max: number): number {
  return Math.min(previous === undefined || previous <= 0 ? base : previous * 2, max);
}

/**
 * The row for an issue whose dependency check just found it still waiting. The schedule doubles
 * (base, 2x, 4x, ...) and starts over when the issue changed since the last check (D6).
 */
export function waitingAfterCheck(
  previous: WaitingIssueRow | undefined,
  input: {
    projectId: string;
    issueRef: string;
    updatedAt: string;
    now: Date;
    base: number;
    max: number;
  },
): WaitingIssueRow {
  const changed = previous !== undefined && previous.last_updated_at !== input.updatedAt;
  const backoff = nextBackoff(
    changed ? undefined : previous?.backoff_minutes,
    input.base,
    input.max,
  );
  return {
    project_id: input.projectId,
    issue_ref: input.issueRef,
    next_check_at: addMinutes(input.now, backoff).toISOString(),
    backoff_minutes: backoff,
    last_updated_at: input.updatedAt,
  };
}

/** A waiting issue is due when its check time has come or it changed since the last check. */
export function isDue(row: WaitingIssueRow | undefined, updatedAt: string, now: Date): boolean {
  if (row === undefined) return true;
  return row.next_check_at <= now.toISOString() || row.last_updated_at !== updatedAt;
}

/** The earliest `next_check_at` among waiting issues, or undefined when none is waiting. */
export function earliestDeadline(rows: readonly WaitingIssueRow[]): string | undefined {
  return rows.map((r) => r.next_check_at).sort()[0];
}
