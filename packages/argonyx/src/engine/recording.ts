import type {
  AgentSessionEvent,
  RunHooks,
  StructuredLogger,
  ToolCallInfo,
  ToolDecision,
  UsageRecord,
  UsageTotals,
} from "@argonyx/subagents";
import type { Store } from "../db/store.js";

export interface RecordingIds {
  stepId: string;
  promptVersionId?: string;
}

export interface RecordingOptions {
  /** Decides each tool call. Without it every call is allowed (spec 10 supplies the policy). */
  beforeToolCall?: (call: ToolCallInfo) => ToolDecision;
  logger?: StructuredLogger;
  now?: () => Date;
  /**
   * Messages already stored for the step by an earlier session of the same attempt. This
   * recorder's first message is stored after them, not at position 0.
   */
  historyBase?: number;
}

export interface Recorder {
  hooks: RunHooks;
  /** Usage summed from `onUsage`. */
  usage(): { messages: number; totalTokens: number; cost: number };
  /** How many of this recorder's messages have been handed to the store. */
  stored(): number;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === undefined ? "" : JSON.stringify(content);
  return content
    .map((block: unknown) => {
      if (typeof block !== "object" || block === null) return String(block);
      const b = block as Record<string, unknown>;
      if (typeof b.text === "string") return b.text;
      if (b.type === "toolCall")
        return `[tool call ${String(b.name)} ${JSON.stringify(b.arguments)}]`;
      if (typeof b.thinking === "string") return b.thinking;
      return JSON.stringify(b);
    })
    .join("\n");
}

interface PiMessage {
  role: string;
  content?: unknown;
  provider?: string;
  model?: string;
  stopReason?: string;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost?: { total?: number; totalFromProvider?: boolean };
  };
}

/**
 * Builds the runner hooks that write one step attempt to the store: an `llm_calls` row per
 * assistant message (with only the messages new since the previous call), a `tool_calls` row per
 * tool execution, and a row for every denied call. Text passes through the store's redaction.
 */
export function recordingHooks(
  store: Store,
  ids: RecordingIds,
  options: RecordingOptions = {},
): Recorder {
  const now = options.now ?? (() => new Date());
  const history: Array<{ role: string; content: string }> = [];
  const totals = { messages: 0, totalTokens: 0, cost: 0 };
  const open = new Map<string, { call: ToolCallInfo; startedAt: string }>();
  const denied = new Set<string>();
  let lastCallId: string | undefined;
  let stored = 0;
  let lastStart = now().toISOString();

  function onMessageEnd(message: PiMessage): void {
    const content = textOf(message.content);
    history.push({ role: message.role, content });
    if (message.role !== "assistant") return;
    const endedAt = now().toISOString();
    const usage = message.usage;
    const llmCallId = store.recordLlmCall({
      stepId: ids.stepId,
      provider: message.provider ?? "unknown",
      model: message.model ?? "unknown",
      ...(ids.promptVersionId !== undefined ? { promptVersionId: ids.promptVersionId } : {}),
      usage: usage
        ? {
            input: usage.input,
            output: usage.output,
            cacheRead: usage.cacheRead,
            cacheWrite: usage.cacheWrite,
            ...(usage.cost?.total !== undefined ? { cost: { total: usage.cost.total } } : {}),
            costFromProvider: usage.cost?.totalFromProvider === true,
          }
        : null,
      estimateFrom: {
        requestText: history
          .slice(0, -1)
          .map((m) => m.content)
          .join("\n"),
        responseText: content,
      },
      ...(message.stopReason !== undefined ? { stopReason: message.stopReason } : {}),
      startedAt: lastStart,
      endedAt,
    });
    store.recordMessages(llmCallId, history, options.historyBase ?? 0);
    stored = history.length;
    lastCallId = llmCallId;
    lastStart = endedAt;
  }

  function onToolEnd(event: Extract<AgentSessionEvent, { type: "tool_execution_end" }>): void {
    if (denied.has(event.toolCallId)) return;
    const started = open.get(event.toolCallId);
    open.delete(event.toolCallId);
    const at = now().toISOString();
    store.recordToolCall({
      stepId: ids.stepId,
      ...(lastCallId !== undefined ? { llmCallId: lastCallId } : {}),
      tool: event.toolName,
      args: started?.call.input ?? {},
      result: event.result,
      isError: event.isError,
      decision: "allow",
      startedAt: started?.startedAt ?? at,
      endedAt: at,
    });
  }

  const hooks: RunHooks = {
    ...(options.logger ? { logger: options.logger } : {}),
    onEvent(event) {
      if (event.type === "message_end") onMessageEnd(event.message as unknown as PiMessage);
      else if (event.type === "tool_execution_end") onToolEnd(event);
    },
    onUsage(usage: UsageRecord) {
      totals.messages += 1;
      totals.totalTokens += usage.totalTokens;
      totals.cost += usage.cost.total;
    },
    beforeToolCall(call) {
      const decision: ToolDecision = options.beforeToolCall
        ? options.beforeToolCall(call)
        : { allow: true };
      const at = now().toISOString();
      if (decision.allow) {
        open.set(call.toolCallId, { call, startedAt: at });
      } else {
        denied.add(call.toolCallId);
        store.recordToolCall({
          stepId: ids.stepId,
          ...(lastCallId !== undefined ? { llmCallId: lastCallId } : {}),
          tool: call.toolName,
          args: call.input,
          isError: true,
          decision: "deny",
          denyReason: decision.reason,
          startedAt: at,
          endedAt: at,
        });
      }
      return decision;
    },
  };
  return { hooks, usage: () => ({ ...totals }), stored: () => stored };
}

export type { UsageTotals };
