import type { PollScheduleRow, WaitingIssueRow } from "../types.js";
import type { Ctx } from "./shared.js";

export function scheduleRepo(ctx: Ctx) {
  const { db } = ctx;
  return {
    getPollSchedule(projectId: string): PollScheduleRow | undefined {
      return db.get<PollScheduleRow>("SELECT * FROM poll_schedule WHERE project_id = :projectId", {
        projectId,
      });
    },

    setPollSchedule(row: PollScheduleRow): void {
      db.run(
        `INSERT INTO poll_schedule (project_id, next_poll_at, backoff_minutes)
         VALUES (:project_id, :next_poll_at, :backoff_minutes)
         ON CONFLICT (project_id) DO UPDATE SET
           next_poll_at = excluded.next_poll_at, backoff_minutes = excluded.backoff_minutes`,
        { ...row },
      );
    },

    getWaitingIssue(projectId: string, issueRef: string): WaitingIssueRow | undefined {
      return db.get<WaitingIssueRow>(
        "SELECT * FROM waiting_issues WHERE project_id = :projectId AND issue_ref = :issueRef",
        { projectId, issueRef },
      );
    },

    setWaitingIssue(row: WaitingIssueRow): void {
      db.run(
        `INSERT INTO waiting_issues (project_id, issue_ref, next_check_at, backoff_minutes, last_updated_at)
         VALUES (:project_id, :issue_ref, :next_check_at, :backoff_minutes, :last_updated_at)
         ON CONFLICT (project_id, issue_ref) DO UPDATE SET
           next_check_at = excluded.next_check_at, backoff_minutes = excluded.backoff_minutes,
           last_updated_at = excluded.last_updated_at`,
        { ...row },
      );
    },

    clearWaitingIssue(projectId: string, issueRef: string): void {
      db.run("DELETE FROM waiting_issues WHERE project_id = :projectId AND issue_ref = :issueRef", {
        projectId,
        issueRef,
      });
    },

    waitingIssues(projectId: string): WaitingIssueRow[] {
      return db.all<WaitingIssueRow>(
        "SELECT * FROM waiting_issues WHERE project_id = :projectId ORDER BY issue_ref",
        { projectId },
      );
    },

    dueWaitingIssues(projectId: string, now: string): WaitingIssueRow[] {
      return db.all<WaitingIssueRow>(
        `SELECT * FROM waiting_issues WHERE project_id = :projectId AND next_check_at <= :now
         ORDER BY next_check_at, issue_ref`,
        { projectId, now },
      );
    },
  };
}
