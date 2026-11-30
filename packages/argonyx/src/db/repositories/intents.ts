import type { IntentEventKind, IntentRow } from "../types.js";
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
  };
}
