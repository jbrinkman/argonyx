import type { AgentRunResult, AgentRunSpec, RunHooks, UsageTotals } from "@argonyx/subagents";

export const NO_USAGE: UsageTotals = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  messages: 0,
};

export type Reply =
  | { ok: Record<string, unknown> }
  | { invalid: string[] }
  | { timeout: true }
  | { error: string }
  /** Waits until the signal aborts, then reports `aborted`. */
  | { hang: true }
  | ((spec: AgentRunSpec, call: number, hooks: RunHooks) => Reply);

export interface Scripted {
  /** Stands in for `runAgent`. */
  run: (spec: AgentRunSpec, hooks: object, signal: AbortSignal) => Promise<AgentRunResult>;
  /** Every spec the engine passed, in call order. */
  calls: AgentRunSpec[];
  callsFor(agent: string): AgentRunSpec[];
}

function resolve(
  reply: Reply,
  spec: AgentRunSpec,
  call: number,
  hooks: RunHooks,
): Exclude<Reply, (spec: AgentRunSpec, call: number, hooks: RunHooks) => Reply> {
  return typeof reply === "function" ? resolve(reply(spec, call, hooks), spec, call, hooks) : reply;
}

/** Scripted agents: each agent name has a queue of replies; the last one repeats. */
export function scriptedAgents(script: Record<string, Reply[]>): Scripted {
  const calls: AgentRunSpec[] = [];
  const counts = new Map<string, number>();
  const run: Scripted["run"] = async (spec, hooks, signal) => {
    calls.push(spec);
    const n = counts.get(spec.name) ?? 0;
    counts.set(spec.name, n + 1);
    const queue = script[spec.name];
    if (!queue || queue.length === 0) {
      return {
        status: "error",
        error: { name: "Error", message: `no script for ${spec.name}` },
        usage: NO_USAGE,
      };
    }
    const reply = resolve(
      queue[Math.min(n, queue.length - 1)] as Reply,
      spec,
      n + 1,
      hooks as RunHooks,
    );
    if ("ok" in reply) {
      return { status: "completed", envelope: reply.ok, usage: NO_USAGE, finalText: "" };
    }
    if ("invalid" in reply) {
      return { status: "invalid_result", errors: reply.invalid, usage: NO_USAGE, finalText: "" };
    }
    if ("timeout" in reply) return { status: "timeout", usage: NO_USAGE, finalText: "" };
    if ("error" in reply) {
      return { status: "error", error: { name: "Error", message: reply.error }, usage: NO_USAGE };
    }
    await new Promise<void>((done) => {
      if (signal.aborted) return done();
      signal.addEventListener("abort", () => done(), { once: true });
    });
    return { status: "aborted", usage: NO_USAGE, finalText: "" };
  };
  return {
    run: run as Scripted["run"],
    calls,
    callsFor: (agent) => calls.filter((c) => c.name === agent),
  };
}
