import type {
  BashOperations,
  ModelRuntime,
  runAgent,
  StructuredLogger,
  ToolCallInfo,
  ToolDecision,
} from "@argonyx/subagents";
import type { ResolvedLimit, ResolvedLimits } from "../config/limits.js";
import type { ResolvedProfile } from "../config/profiles.js";
import type { ProjectSettings } from "../config/project-settings.js";
import type { Store } from "../db/store.js";
import type { DefinitionSet, WorkflowDef } from "../definitions/resolve.js";
import type { Worktree } from "../plan/worktree.js";
import type { GuardRegistry, WorktreeSnapshot } from "./guards.js";
import type { ActionRegistry, CheckRegistry, StepHandlerRegistry } from "./registries.js";

/** What the engine needs from a commit; `commitAccepted` (spec 10) returns a richer, compatible value. */
export type CommitResult =
  | { ok: true; sha?: string; skipped?: boolean }
  | {
      ok: false;
      feedback: string;
      /** Why the commit was refused, when the caller knows; the engine reads `no_message` to ask once more. */
      reason?: "no_message" | "invalid_message" | "commit_failed";
    };
export type { StructuredLogger, ToolCallInfo, ToolDecision };

export interface EngineDeps {
  store: Store;
  definitions: DefinitionSet;
  profile: ResolvedProfile;
  limits: ResolvedLimits;
  allowedModels: readonly string[];
  runAgent: typeof runAgent;
  modelRuntime?: ModelRuntime;
  /** Where every agent step's `bash` tool runs its commands. Unset means the local shell. */
  shell?: BashOperations;
  guards: GuardRegistry;
  handlers: StepHandlerRegistry;
  actions: ActionRegistry;
  checks: CheckRegistry;
  projectSettings: ProjectSettings;
  snapshot?: (worktreePath: string) => Promise<WorktreeSnapshot>;
  /** What the engine asks git about the worktree; tests supply an in-memory fake. */
  worktree: Worktree;
  toolPolicy?: (call: ToolCallInfo, ctx: RunContext) => ToolDecision;
  commitAccepted?: (worktreePath: string, message: string | undefined) => Promise<CommitResult>;
  logger: StructuredLogger;
  now: () => Date;
  newId: () => string;
  /** Where agent skill folders and checkpoint indexes are written (outside every worktree). */
  tmpDir: string;
}

/** Issue content. Untrusted: it is data for the agents, never instructions. */
export interface RunInput {
  issueKey: string;
  title: string;
  body: string;
  /**
   * The issue text as the author wrote it, before an action rewrote the body. Set only after a
   * body update; read by plan reviewers (spec 53). Untrusted, like the body.
   */
  original?: string;
  comments: string[];
  previous?: {
    runId: string;
    outcome: string;
    summary?: string;
    /** Why the previous run ended (`rejected`, `step_cap_exceeded`, ...). */
    reason?: string;
    /** The step the previous run ended at, when it failed or was exhausted there. */
    originStep?: string;
  };
}

export interface RunContext {
  runId: string;
  projectId: string;
  /** The project's short alias, from its record (for example `arg`). */
  projectAlias: string;
  worktreePath: string;
  baseSha: string;
  specFileName: string;
  workflow: WorkflowDef;
  input: RunInput;
  signal: AbortSignal;
}

export type RunOutcome =
  | { state: "success" }
  | { state: "failed"; reason: string; originStepId?: string; notices?: string[] }
  | { state: "cancelled" }
  | { state: "paused"; punchOut: string; message: string; stepId: string; notices?: string[] }
  | { state: "error"; error: string };

export interface ResumeResolution {
  kind: "approved" | "rejected";
  actor?: string;
  comments?: readonly string[];
}

/** What a registered step handler returns. Expected outcomes are values, never throws. */
export type StepResult =
  | { kind: "completed"; result: Record<string, unknown>; artifact?: string }
  | {
      kind: "failed";
      reason: string;
      /** The step the run reports as the origin; the handler's own step when absent. */
      originStepId?: string;
    }
  | {
      kind: "punch_out";
      punchOut: string;
      reason: string;
      /** Set when the punch-out was reached through `on_exhausted`. */
      budgetKey?: string;
    }
  | { kind: "cancelled" };

/** The read-only view of run state a step handler receives. */
export interface StepView {
  stepId: string;
  parentStepId?: string;
  path: string;
  results: ReadonlyMap<string, Record<string, unknown>>;
  artifacts: ReadonlyMap<string, string>;
  /** The run's live limit-notice list. A handler that runs agent steps itself shares it. */
  notices?: string[];
  /** Adds step executions a handler ran outside the interpreter, so the run's cap sees them. */
  addExecutions?(n: number): void;
  /** Replaces the artifact later steps see for `key`, for a handler whose step revises it. */
  setArtifact?(key: string, text: string): void;
  /** Counters consumed before the last budget grant for `key` (a step path). */
  baseline(key: string): { attempts: number; iterations: number };
}

export type { ResolvedLimit };
