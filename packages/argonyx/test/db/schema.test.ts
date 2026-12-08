import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempStore } from "./helpers.js";

const AUDIT = [
  "projects",
  "project_events",
  "runs",
  "run_definitions",
  "run_events",
  "steps",
  "step_events",
  "llm_calls",
  "messages",
  "tool_calls",
  "payloads",
  "prompt_versions",
  "pricing",
  "guard_results",
  "gate_runs",
  "plan_revisions",
  "intents",
  "intent_events",
  "admission_intents",
  "admission_intent_events",
  "limit_events",
  "provider_events",
];

describe("schema", () => {
  it("rejects UPDATE and DELETE on every audit table", () => {
    const { store, path } = tempStore();
    store.close();
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA foreign_keys = OFF");
    for (const table of AUDIT) {
      // Triggers fire per row, so a row must exist; insert via a minimal legal row where needed.
      const cols = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{
        name: string;
        notnull: number;
        type: string;
        dflt_value: unknown;
        pk: number;
      }>;
      const need = cols.filter((c) => c.notnull && c.dflt_value === null);
      const names = need.map((c) => c.name).join(",");
      const values = need.map((c) => sample(table, c.name, c.type)).join(",");
      raw.exec(`INSERT INTO ${table} (${names}) VALUES (${values})`);
      expect(() => raw.exec(`UPDATE ${table} SET rowid = rowid`), `${table} update`).toThrow(
        /insert-only/,
      );
      expect(() => raw.exec(`DELETE FROM ${table}`), `${table} delete`).toThrow(/insert-only/);
    }
    raw.close();
  });

  it("keeps one row for duplicate payloads and prompt versions", () => {
    const { store } = tempStore();
    const a = store.putPayload("same", "k");
    expect(store.putPayload("same", "k")).toBe(a);
    const v1 = store.upsertPromptVersion({
      agent: "a",
      sourceLayer: "built_in",
      promptText: "p",
      settings: {},
    });
    const v2 = store.upsertPromptVersion({
      agent: "a",
      sourceLayer: "built_in",
      promptText: "p",
      settings: {},
    });
    expect(v2).toBe(v1);
  });

  it("lets operational tables be updated and deleted", () => {
    const { store, path } = tempStore();
    store.registerProject({ projectId: "p", alias: "pp", name: "n" });
    store.setPollSchedule({ project_id: "p", next_poll_at: "a", backoff_minutes: 1 });
    store.setPollSchedule({ project_id: "p", next_poll_at: "b", backoff_minutes: 2 });
    expect(store.getPollSchedule("p")?.next_poll_at).toBe("b");
    store.close();
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE poll_schedule SET backoff_minutes = 9");
    raw.exec("DELETE FROM poll_schedule");
    raw.exec("UPDATE active_runs SET issue_ref = issue_ref; DELETE FROM active_runs");
    raw.exec("UPDATE waiting_issues SET backoff_minutes = 1; DELETE FROM waiting_issues");
    raw.close();
  });
});

function sample(table: string, col: string, type: string): string {
  if (col === "kind") {
    const kinds: Record<string, string> = {
      project_events: "registered",
      run_events: "started",
      steps: "agent",
      step_events: "started",
      intent_events: "pending",
      admission_intent_events: "pending",
      provider_events: "marker_changed",
    };
    return `'${kinds[table] ?? "x"}'`;
  }
  const enums: Record<string, string> = {
    source_layer: "project",
    eval_status: "never_evaluated",
    cost_basis: "billed",
    token_source: "unknown",
    decision: "allow",
    phase: "pre",
    outcome: "pass",
  };
  if (col === "outcome" && table === "run_events") return "NULL";
  if (enums[col]) return `'${enums[col]}'`;
  if (col === "is_error" || col === "timed_out" || col === "worktree_unchanged") return "0";
  return type === "INTEGER" ? "1" : type === "REAL" ? "1.0" : `'${table}-${col}'`;
}
