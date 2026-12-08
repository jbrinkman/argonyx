import type { AdmissionIntentRow, IntentEventKind, IntentRow } from "../types.js";
import { type Ctx, newId } from "./shared.js";

export interface BeginIntentInput {
  runId: string;
  actionKey: string;
  kind: string;
}

/** `created` is false when the run already had an intent for this action key. */
export interface BeginIntentResult {
  intentId: string;
  created: boolean;
  state: IntentEventKind;
}

const INTENT_SELECT = `
  SELECT i.intent_id, i.run_id, i.action_key, i.kind,
    (SELECT e.kind FROM intent_events e WHERE e.intent_id = i.intent_id ORDER BY e.rowid DESC LIMIT 1) AS state,
    (SELECT e.effect_ref FROM intent_events e
       WHERE e.intent_id = i.intent_id AND e.effect_ref IS NOT NULL ORDER BY e.rowid DESC LIMIT 1) AS effect_ref
  FROM intents i`;

export interface BeginAdmissionIntentInput {
  projectId: string;
  issueRef: string;
  actionKey: string;
  kind: string;
}

const ADMISSION_SELECT = `
  SELECT i.intent_id, i.project_id, i.issue_ref, i.action_key, i.kind,
    (SELECT e.kind FROM admission_intent_events e WHERE e.intent_id = i.intent_id ORDER BY e.rowid DESC LIMIT 1) AS state,
    (SELECT e.effect_ref FROM admission_intent_events e
       WHERE e.intent_id = i.intent_id AND e.effect_ref IS NOT NULL ORDER BY e.rowid DESC LIMIT 1) AS effect_ref
  FROM admission_intents i`;

export function intentsRepo(ctx: Ctx) {
  const { db } = ctx;

  function getIntent(intentId: string): IntentRow | undefined {
    return db.get<IntentRow>(`${INTENT_SELECT} WHERE i.intent_id = :intentId`, { intentId });
  }

  return {
    getIntent,

    /** Creates the intent with a `pending` event, or returns the existing one for the run and key. */
    beginIntent(input: BeginIntentInput): BeginIntentResult {
      return db.transaction(() => {
        const existing = db.get<IntentRow>(
          `${INTENT_SELECT} WHERE i.run_id = :runId AND i.action_key = :actionKey`,
          {
            runId: input.runId,
            actionKey: input.actionKey,
          },
        );
        if (existing)
          return { intentId: existing.intent_id, created: false, state: existing.state };
        const intentId = newId();
        db.run(
          "INSERT INTO intents (intent_id, run_id, action_key, kind) VALUES (:intentId, :runId, :actionKey, :kind)",
          { intentId, runId: input.runId, actionKey: input.actionKey, kind: input.kind },
        );
        db.run("INSERT INTO intent_events (intent_id, kind) VALUES (:intentId, 'pending')", {
          intentId,
        });
        return { intentId, created: true, state: "pending" };
      });
    },

    appendIntentEvent(intentId: string, kind: IntentEventKind, effectRef?: string): void {
      db.run(
        "INSERT INTO intent_events (intent_id, kind, effect_ref) VALUES (:intentId, :kind, :effectRef)",
        {
          intentId,
          kind,
          effectRef: effectRef === undefined ? null : ctx.redact(effectRef),
        },
      );
    },

    pendingIntents(runId: string): IntentRow[] {
      return db
        .all<IntentRow>(`${INTENT_SELECT} WHERE i.run_id = :runId ORDER BY i.rowid`, { runId })
        .filter((i) => i.state === "pending");
    },

    // ---- admission intents: external writes made before any run exists ----------------------

    getAdmissionIntent(intentId: string): AdmissionIntentRow | undefined {
      return db.get<AdmissionIntentRow>(`${ADMISSION_SELECT} WHERE i.intent_id = :intentId`, {
        intentId,
      });
    },

    /** Creates the intent with a `pending` event, or returns the existing one for the issue and key. */
    beginAdmissionIntent(input: BeginAdmissionIntentInput): BeginIntentResult {
      return db.transaction(() => {
        const existing = db.get<AdmissionIntentRow>(
          `${ADMISSION_SELECT}
           WHERE i.project_id = :projectId AND i.issue_ref = :issueRef AND i.action_key = :actionKey`,
          { projectId: input.projectId, issueRef: input.issueRef, actionKey: input.actionKey },
        );
        if (existing)
          return { intentId: existing.intent_id, created: false, state: existing.state };
        const intentId = newId();
        db.run(
          `INSERT INTO admission_intents (intent_id, project_id, issue_ref, action_key, kind)
           VALUES (:intentId, :projectId, :issueRef, :actionKey, :kind)`,
          {
            intentId,
            projectId: input.projectId,
            issueRef: input.issueRef,
            actionKey: input.actionKey,
            kind: input.kind,
          },
        );
        db.run(
          "INSERT INTO admission_intent_events (intent_id, kind) VALUES (:intentId, 'pending')",
          {
            intentId,
          },
        );
        return { intentId, created: true, state: "pending" };
      });
    },

    appendAdmissionIntentEvent(intentId: string, kind: IntentEventKind, effectRef?: string): void {
      db.run(
        "INSERT INTO admission_intent_events (intent_id, kind, effect_ref) VALUES (:intentId, :kind, :effectRef)",
        { intentId, kind, effectRef: effectRef === undefined ? null : ctx.redact(effectRef) },
      );
    },

    /** Oldest first; one issue's, or the whole project's. */
    admissionIntents(projectId: string, issueRef?: string): AdmissionIntentRow[] {
      return db.all<AdmissionIntentRow>(
        `${ADMISSION_SELECT}
         WHERE i.project_id = :projectId AND (:issueRef IS NULL OR i.issue_ref = :issueRef)
         ORDER BY i.rowid`,
        { projectId, issueRef },
      );
    },
  };
}
