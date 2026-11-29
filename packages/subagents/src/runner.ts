import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { addUsage, describeError, emptyTotals, safely } from "./hooks.js";
import { createLockedSession } from "./isolation.js";
import { createIsolatedModelRuntime } from "./model-runtime.js";
import { createSubmitResultTool, SUBMIT_RESULT } from "./submit-result.js";
import type {
  AgentRunResult,
  AgentRunSpec,
  RunHooks,
  RunOptions,
  UsageRecord,
  UsageTotals,
} from "./types.js";

const DEFAULT_RESULT_RETRIES = 2;
const FOLLOW_UP = `Call ${SUBMIT_RESULT} with your result.`;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) =>
      c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : "",
    )
    .join("");
}

function usageRecord(message: {
  provider: string;
  model: string;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cost: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      total: number;
      totalFromProvider?: boolean;
    };
  };
}): UsageRecord {
  const { usage } = message;
  return {
    provider: message.provider,
    model: message.model,
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    totalTokens: usage.totalTokens,
    cost: {
      input: usage.cost.input,
      output: usage.cost.output,
      cacheRead: usage.cost.cacheRead,
      cacheWrite: usage.cost.cacheWrite,
      total: usage.cost.total,
    },
    costFromProvider: usage.cost.totalFromProvider === true,
  };
}

/**
 * Runs one agent step in an in-process Pi session and returns a validated result envelope.
 * Expected outcomes come back as typed statuses; nothing here throws for them.
 */
export async function runAgent(
  spec: AgentRunSpec,
  hooks: RunHooks,
  signal: AbortSignal,
  options: RunOptions = {},
): Promise<AgentRunResult> {
  let usage: UsageTotals = emptyTotals();
  let finalText = "";
  const retries = spec.limits.maxResultRetries ?? DEFAULT_RESULT_RETRIES;
  const { logger } = hooks;

  const internal = new AbortController();
  let stop: "aborted" | "timeout" | "gave_up" | undefined;
  const halt = (reason: NonNullable<typeof stop>) => {
    stop ??= reason;
    internal.abort();
  };
  const onCallerAbort = () => halt("aborted");
  if (signal.aborted) return { status: "aborted", usage, finalText };
  signal.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => halt("timeout"), spec.limits.stepTimeoutMs);

  let hookQueue: Promise<void> = Promise.resolve();
  const enqueue = (hook: string, fn: () => void | Promise<void>) => {
    hookQueue = hookQueue.then(() => safely(logger, hook, fn));
  };

  let agentDir: string | undefined;
  let session: AgentSession | undefined;
  const invalidErrors: string[] = [];
  try {
    agentDir = await mkdtemp(join(tmpdir(), "argonyx-agent-"));
    const modelRuntime = options.modelRuntime ?? (await createIsolatedModelRuntime(agentDir));
    const { tool, slot } = createSubmitResultTool(spec.resultSchema);
    const created = await createLockedSession({
      spec,
      hooks,
      modelRuntime,
      agentDir,
      submitTool: tool,
    });
    session = created.session;
    const live = session;

    const slash = spec.model.indexOf("/");
    const provider = spec.model.slice(0, slash);
    const modelId = spec.model.slice(slash + 1);
    const model = slash > 0 ? live.modelRuntime.getModel(provider, modelId) : undefined;
    if (!model) throw new Error(`model not found: ${spec.model}`);
    if (live.model?.provider !== model.provider || live.model.id !== model.id) {
      await live.setModel(model);
    }

    live.subscribe((event: AgentSessionEvent) => {
      enqueue("onEvent", () => hooks.onEvent?.(event));
      if (event.type === "message_end" && event.message.role === "assistant") {
        const record = usageRecord(event.message);
        usage = addUsage(usage, record);
        enqueue("onUsage", () => hooks.onUsage?.(record));
      }
      if (
        event.type === "tool_execution_end" &&
        event.toolName === SUBMIT_RESULT &&
        event.isError
      ) {
        const result = event.result as { content?: unknown } | undefined;
        invalidErrors.push(textOf(result?.content) || "invalid result");
        if (invalidErrors.length > retries) halt("gave_up");
      }
    });

    internal.signal.addEventListener("abort", () => void live.abort(), { once: true });
    if (internal.signal.aborted) throw new Error("aborted before start");

    const modelFailure = (): string | undefined => {
      const last = live.messages.at(-1);
      return last?.role === "assistant" && last.stopReason === "error"
        ? (last.errorMessage ?? "model request failed")
        : undefined;
    };

    await live.prompt(spec.task);
    let followUps = 0;
    while (!slot.submitted && !stop && !modelFailure() && followUps < retries) {
      followUps += 1;
      await live.prompt(FOLLOW_UP);
    }
    finalText = live.getLastAssistantText() ?? "";

    const failure = modelFailure();
    if (failure !== undefined && !slot.submitted && !stop) {
      return { status: "error", error: { name: "ModelError", message: failure }, usage };
    }

    if (stop === "aborted" || stop === "timeout") return { status: stop, usage, finalText };
    if (slot.submitted) return { status: "completed", envelope: slot.envelope, usage, finalText };
    return {
      status: "invalid_result",
      errors: invalidErrors.length > 0 ? invalidErrors : ["no result submitted"],
      usage,
      finalText,
    };
  } catch (err) {
    if (stop === "aborted" || stop === "timeout") return { status: stop, usage, finalText };
    if (stop === "gave_up") {
      return { status: "invalid_result", errors: invalidErrors, usage, finalText };
    }
    logger?.error({ agent: spec.name, err: describeError(err) }, "agent run failed");
    return { status: "error", error: describeError(err), usage };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onCallerAbort);
    session?.dispose();
    await hookQueue;
    if (agentDir) await rm(agentDir, { recursive: true, force: true });
  }
}
