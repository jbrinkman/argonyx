import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type {
  AgentSessionEvent,
  BashOperations,
  ExtensionFactory,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";

export type { AgentSessionEvent, BashOperations, ModelRuntime, ThinkingLevel };

/** An extension the caller names explicitly. Nothing is ever discovered. */
export type ExtensionRef = { factory: ExtensionFactory } | { path: string };

export interface RunLimits {
  /** Wall-clock deadline for the whole run. */
  stepTimeoutMs: number;
  /**
   * Deadline for one execution of the built-in `bash` tool. It applies only when `bash` is in
   * `tools`. Every other tool, including `submit_result`, gets no per-call deadline, so rely on
   * `stepTimeoutMs` for those.
   */
  toolTimeoutMs?: number;
  /** Invalid `submit_result` attempts allowed before `invalid_result`. Default 2. */
  maxResultRetries?: number;
}

export interface AgentRunSpec {
  /** For logs and events only. */
  name: string;
  /** The worktree. */
  cwd: string;
  /** Explicit Pi `provider/id`. The engine maps tiers. */
  model: string;
  thinking?: ThinkingLevel;
  /** The agent body, appended to Pi's base system prompt. */
  promptAppend: string;
  /** Exact allowlist of Pi tool names. An empty list is allowed. */
  tools: readonly string[];
  extensions?: readonly ExtensionRef[];
  /** Explicit skill directory paths. */
  skills?: readonly string[];
  /**
   * Where the `bash` tool runs its commands. Omitted means Pi's local shell. When set, every
   * `bash` command goes through it, still under `limits.toolTimeoutMs`.
   */
  bashOperations?: BashOperations;
  contextFiles: "project" | "none";
  /** Input with artifacts already resolved by the engine. */
  task: string;
  /** JSON Schema for the result envelope. */
  resultSchema: object;
  limits: RunLimits;
}

export interface UsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: UsageCost;
  /** Number of assistant messages summed. */
  messages: number;
}

/** One assistant message's usage, taken from its `message_end`. */
export interface UsageRecord {
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: UsageCost;
  /** Pi's `cost.totalFromProvider`: true when the cost is billed cost reported by the provider. */
  costFromProvider: boolean;
}

export interface ToolCallInfo {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

export type ToolDecision = { allow: true } | { allow: false; reason: string };

/** Structural logger type. The package never imports pino. */
export interface StructuredLogger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

/**
 * `onEvent` and `onUsage` are called in order, one at a time, and awaited before `runAgent`
 * returns. A slow hook delays the result, not the model. A hook that never settles hangs the run.
 */
export interface RunHooks {
  /** Raw Pi session events. */
  onEvent?(event: AgentSessionEvent): void | Promise<void>;
  /** Once per assistant message. */
  onUsage?(usage: UsageRecord): void | Promise<void>;
  /** A throw denies the call. */
  beforeToolCall?(call: ToolCallInfo): ToolDecision | Promise<ToolDecision>;
  logger?: StructuredLogger;
}

export interface RunOptions {
  /** The Argonyx-owned runtime for real runs. Tests omit it and get an isolated one. */
  modelRuntime?: ModelRuntime;
}

export type AgentRunResult =
  | { status: "completed"; envelope: unknown; usage: UsageTotals; finalText: string }
  | { status: "invalid_result"; errors: string[]; usage: UsageTotals; finalText: string }
  | { status: "aborted" | "timeout"; usage: UsageTotals; finalText: string }
  | { status: "error"; error: { name: string; message: string }; usage: UsageTotals };
