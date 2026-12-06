import type {
  Guard,
  GuardEntry,
  GuardInput,
  GuardRegistry,
  GuardVerdict,
} from "../../../src/engine/guards.js";

export type GuardScript = GuardVerdict | ((input: GuardInput) => GuardVerdict);

export interface FakeGuards extends GuardRegistry {
  /** Every evaluation: the guard name and its input. */
  seen: Array<{ name: string; input: GuardInput }>;
}

/** Guards by name; each name has a queue of verdicts and the last one repeats. */
export function fakeGuards(script: Record<string, GuardScript[]>): FakeGuards {
  const counts = new Map<string, number>();
  const seen: FakeGuards["seen"] = [];
  return {
    seen,
    resolve(entry: GuardEntry): Guard | undefined {
      const name = typeof entry === "string" ? entry : `command:${entry.command.name}`;
      const queue = script[name];
      if (!queue) return undefined;
      return {
        name,
        async evaluate(input) {
          const n = counts.get(name) ?? 0;
          counts.set(name, n + 1);
          seen.push({ name, input });
          const verdict = queue[Math.min(n, queue.length - 1)] as GuardScript;
          return typeof verdict === "function" ? verdict(input) : verdict;
        },
      };
    },
  };
}
