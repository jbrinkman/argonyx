/** Row types mirror the schema (snake_case columns). Inputs are camelCase. */

export type RunOutcome = "success" | "failed" | "cancelled" | "interrupted";
export type RunVerdict = "accepted" | "needed_rework";
export type RunState = "running" | "paused" | RunOutcome;
export type RunEventKind =
  | "started"
  | "paused"
  | "resumed"
  | "approved"
  | "rejected"
  | "budget_granted"
  | "issue_body_updated"
  | "finished"
  | "verdict";
export type StepKind =
  | "agent"
  | "check"
  | "plan"
  | "execute_plan"
  | "loop"
  | "punch_out"
  | "actions"
  | "task"
  | "setup";
export type StepEventKind = "started" | "finished" | "retry" | "skipped";
export type ProjectEventKind =
  | "registered"
  | "removed"
  | "unavailable"
  | "available"
  | "renamed"
  | "moved";
export type ProjectStatus = "available" | "unavailable" | "removed";
export type SourceLayer = "project" | "user" | "built_in";
export type EvalStatus = "passing" | "failing" | "never_evaluated";
export type IntentEventKind = "pending" | "done" | "failed";
export type ProviderEventKind =
  | "marker_changed"
  | "blocked"
  | "dependency_hint"
  | "admission_failed"
  | "poll_error";

export interface ProjectRow {
  project_id: string;
  alias: string;
  name: string;
  created_at: string;
}

export interface RunRow {
  run_id: string;
  project_id: string;
  issue_provider: string;
  issue_ref: string;
  run_seq: number;
  previous_run_id: string | null;
  workflow: string;
  route_rule: string | null;
  body_hash: string | null;
  profile_snapshot_hash: string | null;
  library_commit_sha: string | null;
  definition_commit_sha: string | null;
  settings_hash: string | null;
  branch: string | null;
  worktree_path: string | null;
  at: string;
}

export interface RunDefinitionRow {
  run_id: string;
  kind: string;
  name: string;
  source_layer: SourceLayer;
  content_hash: string;
  status_hash: string;
  eval_status: EvalStatus;
}

export interface RunEventRow {
  run_id: string;
  kind: RunEventKind;
  outcome: string | null;
  reason: string | null;
  actor: string | null;
  punch_out: string | null;
  detail: string | null;
  at: string;
}

export interface StepRow {
  step_id: string;
  run_id: string;
  parent_step_id: string | null;
  path: string;
  step_key: string;
  kind: StepKind;
  agent: string | null;
  attempt: number;
  at: string;
}

export interface StepEventRow {
  step_id: string;
  run_id: string;
  kind: StepEventKind;
  outcome: string | null;
  result_hash: string | null;
  reason: string | null;
  at: string;
}

export interface LlmCallRow {
  llm_call_id: string;
  step_id: string;
  run_id: string;
  seq: number;
  provider: string;
  model: string;
  prompt_version_id: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  cost_total: number | null;
  cost_basis: "billed" | "notional" | "estimated";
  token_source: "provider_reported" | "estimated" | "unknown";
  method_id: string | null;
  stop_reason: string | null;
  started_at: string;
  ended_at: string;
}

export interface MessageRow {
  message_id: string;
  llm_call_id: string;
  step_id: string;
  run_id: string;
  seq: number;
  role: string;
  content_hash: string;
}

export interface ToolCallRow {
  tool_call_id: string;
  step_id: string;
  llm_call_id: string | null;
  run_id: string;
  tool: string;
  args_hash: string;
  result_hash: string | null;
  is_error: number;
  decision: "allow" | "deny";
  deny_reason: string | null;
  started_at: string;
  ended_at: string;
}

export interface PricingRow {
  provider: string;
  model: string;
  effective_from: string;
  input_per_mtok: number;
  output_per_mtok: number;
  cache_read_per_mtok: number;
  cache_write_per_mtok: number;
  version: string;
}

export interface GuardResultRow {
  run_id: string;
  step_id: string;
  guard: string;
  phase: "pre" | "post";
  outcome: "pass" | "retry" | "fail" | "punch_out";
  reason: string | null;
  evidence_hash: string | null;
  at: string;
}

export interface GateRunRow {
  run_id: string;
  step_id: string;
  name: string;
  command_hash: string;
  shell: string;
  exit_code: number | null;
  duration_ms: number;
  timed_out: number;
  output_hash: string | null;
  worktree_unchanged: number;
  at: string;
}

export interface PlanRevisionRow {
  run_id: string;
  step_id: string;
  revision: number;
  spec_hash: string;
  plan_hash: string;
  /** Null for a revision recorded before migration 0004. */
  questions_hash: string | null;
  reason: string | null;
  at: string;
}

export interface AdmissionIntentRow {
  intent_id: string;
  project_id: string;
  issue_ref: string;
  action_key: string;
  kind: string;
  state: IntentEventKind;
  effect_ref: string | null;
}

export interface IntentRow {
  intent_id: string;
  run_id: string;
  action_key: string;
  kind: string;
  /** Latest intent event kind. */
  state: IntentEventKind;
  effect_ref: string | null;
}

export interface IntentEventRow {
  intent_id: string;
  kind: IntentEventKind;
  effect_ref: string | null;
  at: string;
}

export interface LimitEventRow {
  run_id: string | null;
  project_id: string;
  limit_key: string;
  scope: string;
  value: string;
  source: string;
  locator: string | null;
  ceiling: string | null;
  consequence: string;
  notice_hash: string;
  at: string;
}

export interface ProviderEventRow {
  project_id: string;
  issue_ref: string | null;
  kind: ProviderEventKind;
  marker: string | null;
  actor: string | null;
  detail: string | null;
  at: string;
}

export interface PollScheduleRow {
  project_id: string;
  next_poll_at: string;
  backoff_minutes: number;
}

export interface WaitingIssueRow {
  project_id: string;
  issue_ref: string;
  next_check_at: string;
  backoff_minutes: number;
  last_updated_at: string;
}

export interface RunExport {
  run: RunRow;
  state: RunState;
  definitions: RunDefinitionRow[];
  events: RunEventRow[];
  steps: Array<StepRow & { events: StepEventRow[] }>;
  llm_calls: LlmCallRow[];
  messages: MessageRow[];
  tool_calls: ToolCallRow[];
  guard_results: GuardResultRow[];
  gate_runs: GateRunRow[];
  plan_revisions: PlanRevisionRow[];
  intents: Array<IntentRow & { events: IntentEventRow[] }>;
  limit_events: LimitEventRow[];
  payload_hashes: string[];
  /** Present only with `withPayloads`. */
  payloads?: Record<string, string>;
}
