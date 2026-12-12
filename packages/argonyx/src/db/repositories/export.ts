import type {
  GateRunRow,
  GuardResultRow,
  IntentEventRow,
  IntentRow,
  LimitEventRow,
  LlmCallRow,
  MessageRow,
  PlanRevisionRow,
  RunEventRow,
  RunExport,
  RunRow,
  StepEventRow,
  StepRow,
  ToolCallRow,
} from "../types.js";
import { runsRepo } from "./runs.js";
import type { Ctx } from "./shared.js";

const HASH_COLUMNS = [
  "result_hash",
  "content_hash",
  "args_hash",
  "evidence_hash",
  "command_hash",
  "output_hash",
  "spec_hash",
  "plan_hash",
  "questions_hash",
  "notice_hash",
] as const;

export function exportRepo(ctx: Ctx) {
  const { db } = ctx;
  const runs = runsRepo(ctx);

  return {
    /** All records of one run in insertion order. Payload bodies only with `withPayloads`. */
    exportRun(runId: string, options: { withPayloads?: boolean } = {}): RunExport | undefined {
      // One read transaction: a run still being written exports as a single consistent snapshot.
      return db.readTransaction(() => readRun(runId, options));
    },
  };

  function readRun(runId: string, options: { withPayloads?: boolean }): RunExport | undefined {
    const run = db.get<RunRow>("SELECT * FROM runs WHERE run_id = :runId", { runId });
    const state = runs.getRunState(runId);
    if (!run || !state) return undefined;
    const p = { runId };
    const byRun = <T>(table: string) =>
      db.all<T>(`SELECT * FROM ${table} WHERE run_id = :runId ORDER BY rowid`, p);

    const stepEvents = byRun<StepEventRow>("step_events");
    const steps = byRun<StepRow>("steps").map((s) => ({
      ...s,
      events: stepEvents.filter((e) => e.step_id === s.step_id),
    }));
    const messages = byRun<MessageRow>("messages");
    const toolCalls = byRun<ToolCallRow>("tool_calls");
    const guards = byRun<GuardResultRow>("guard_results");
    const gates = byRun<GateRunRow>("gate_runs");
    const plans = byRun<PlanRevisionRow>("plan_revisions");
    const limits = db.all<LimitEventRow>(
      "SELECT * FROM limit_events WHERE run_id = :runId ORDER BY rowid",
      p,
    );
    const intentEvents = db.all<IntentEventRow>(
      `SELECT e.* FROM intent_events e JOIN intents i ON i.intent_id = e.intent_id
         WHERE i.run_id = :runId ORDER BY e.rowid`,
      p,
    );
    const intents = db
      .all<IntentRow>(
        "SELECT intent_id, run_id, action_key, kind FROM intents WHERE run_id = :runId ORDER BY rowid",
        p,
      )
      .map((i) => {
        const events = intentEvents.filter((e) => e.intent_id === i.intent_id);
        const last = events.at(-1);
        const ref = [...events].reverse().find((e) => e.effect_ref !== null);
        return {
          ...i,
          state: last?.kind ?? "pending",
          effect_ref: ref?.effect_ref ?? null,
          events,
        };
      });

    const referenced = new Set<string>();
    const tables: object[][] = [stepEvents, messages, toolCalls, guards, gates, plans, limits];
    for (const rows of tables) {
      for (const row of rows) {
        for (const col of HASH_COLUMNS) {
          const v = (row as Record<string, unknown>)[col];
          if (typeof v === "string") referenced.add(v);
        }
      }
    }
    for (const row of db.all<{ content_hash: string }>(
      `SELECT DISTINCT pv.content_hash FROM llm_calls l JOIN prompt_versions pv
           ON pv.prompt_version_id = l.prompt_version_id WHERE l.run_id = :runId`,
      p,
    )) {
      referenced.add(row.content_hash);
    }

    const result: RunExport = {
      run,
      state,
      definitions: runs.getRunDefinitions(runId),
      events: byRun<RunEventRow>("run_events"),
      steps,
      llm_calls: byRun<LlmCallRow>("llm_calls"),
      messages,
      tool_calls: toolCalls,
      guard_results: guards,
      gate_runs: gates,
      plan_revisions: plans,
      intents,
      limit_events: limits,
      payload_hashes: [...referenced].sort(),
    };
    if (options.withPayloads) {
      result.payloads = {};
      for (const hash of result.payload_hashes) {
        const row = db.get<{ content: string }>("SELECT content FROM payloads WHERE hash = :hash", {
          hash,
        });
        if (row) result.payloads[hash] = row.content;
      }
    }
    return result;
  }
}
