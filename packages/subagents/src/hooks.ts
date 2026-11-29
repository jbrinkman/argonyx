import type {
  RunHooks,
  StructuredLogger,
  ToolCallInfo,
  ToolDecision,
  UsageCost,
  UsageRecord,
  UsageTotals,
} from "./types.js";

export function emptyTotals(): UsageTotals {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    messages: 0,
  };
}

function addCost(a: UsageCost, b: UsageCost): UsageCost {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    total: a.total + b.total,
  };
}

export function addUsage(totals: UsageTotals, record: UsageRecord): UsageTotals {
  return {
    input: totals.input + record.input,
    output: totals.output + record.output,
    cacheRead: totals.cacheRead + record.cacheRead,
    cacheWrite: totals.cacheWrite + record.cacheWrite,
    totalTokens: totals.totalTokens + record.totalTokens,
    cost: addCost(totals.cost, record.cost),
    messages: totals.messages + 1,
  };
}

/** Calls a hook so that a throw or rejection is logged and never fails the run. */
export async function safely(
  logger: StructuredLogger | undefined,
  hook: string,
  fn: (() => void | Promise<void>) | undefined,
): Promise<void> {
  if (!fn) return;
  try {
    await fn();
  } catch (err) {
    logger?.warn({ hook, err: describeError(err) }, "hook threw; ignored");
  }
}

/** A failing `beforeToolCall` denies the call. */
export async function decide(hooks: RunHooks, call: ToolCallInfo): Promise<ToolDecision> {
  if (!hooks.beforeToolCall) return { allow: true };
  try {
    return await hooks.beforeToolCall(call);
  } catch (err) {
    hooks.logger?.warn(
      { hook: "beforeToolCall", err: describeError(err) },
      "beforeToolCall threw; call denied",
    );
    return { allow: false, reason: "beforeToolCall hook failed" };
  }
}

export function describeError(err: unknown): { name: string; message: string } {
  if (err instanceof Error) return { name: err.name, message: err.message };
  return { name: "Error", message: String(err) };
}
