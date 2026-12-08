import type { LimitEventRow, ProviderEventKind, ProviderEventRow } from "../types.js";
import { type Ctx, jsonOpt, putPayload, redactOpt } from "./shared.js";

export interface ProviderEventInput {
  projectId: string;
  issueRef?: string;
  kind: ProviderEventKind;
  marker?: string;
  actor?: string;
  detail?: unknown;
}

export interface LimitEventInput {
  /** Absent for a limit that applies before any run exists, such as a concurrency cap. */
  runId?: string;
  projectId: string;
  limitKey: string;
  scope: string;
  value: string;
  source: string;
  locator?: string;
  ceiling?: string;
  consequence: string;
  /** The full formatted notice. Stored as a payload. */
  notice: string;
}

export function eventsRepo(ctx: Ctx) {
  const { db } = ctx;
  return {
    recordProviderEvent(input: ProviderEventInput): void {
      db.run(
        `INSERT INTO provider_events (project_id, issue_ref, kind, marker, actor, detail)
         VALUES (:projectId, :issueRef, :kind, :marker, :actor, :detail)`,
        {
          projectId: input.projectId,
          issueRef: input.issueRef,
          kind: input.kind,
          marker: input.marker,
          actor: input.actor,
          detail: jsonOpt(ctx, input.detail),
        },
      );
    },

    recordLimitEvent(input: LimitEventInput): void {
      db.run(
        `INSERT INTO limit_events (run_id, project_id, limit_key, scope, value, source, locator,
           ceiling, consequence, notice_hash)
         VALUES (:runId, :projectId, :limitKey, :scope, :value, :source, :locator,
           :ceiling, :consequence, :noticeHash)`,
        {
          runId: input.runId,
          projectId: input.projectId,
          limitKey: input.limitKey,
          scope: input.scope,
          value: ctx.redact(input.value),
          source: input.source,
          locator: redactOpt(ctx, input.locator),
          ceiling: redactOpt(ctx, input.ceiling),
          consequence: ctx.redact(input.consequence),
          noticeHash: putPayload(ctx, input.notice, "limit_notice"),
        },
      );
    },

    /** Oldest first. */
    providerEvents(
      projectId: string,
      filter: { issueRef?: string; kind?: ProviderEventKind } = {},
    ): ProviderEventRow[] {
      return db.all<ProviderEventRow>(
        `SELECT * FROM provider_events
         WHERE project_id = :projectId
           AND (:issueRef IS NULL OR issue_ref = :issueRef) AND (:kind IS NULL OR kind = :kind)
         ORDER BY rowid`,
        { projectId, issueRef: filter.issueRef, kind: filter.kind },
      );
    },

    /** Newest first. */
    recentLimitEvents(projectId?: string, since?: string): LimitEventRow[] {
      return db.all<LimitEventRow>(
        `SELECT * FROM limit_events
         WHERE (:projectId IS NULL OR project_id = :projectId) AND (:since IS NULL OR at >= :since)
         ORDER BY rowid DESC`,
        { projectId, since },
      );
    },
  };
}
