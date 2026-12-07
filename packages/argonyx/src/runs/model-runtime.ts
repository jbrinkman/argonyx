import { createStandardModelRuntime, type ModelRuntime } from "@argonyx/subagents";

let shared: Promise<ModelRuntime> | undefined;

/**
 * One `ModelRuntime` per process, built from Pi's standard credential and model-catalog files
 * and nothing else (see `createStandardModelRuntime`). LLM provider auth stays with Pi: Argonyx
 * never reads, logs, or stores a credential value.
 */
export function sharedModelRuntime(): Promise<ModelRuntime> {
  if (shared === undefined) {
    const created = createStandardModelRuntime();
    shared = created;
    // A failed build is retried by the next caller.
    created.catch(() => {
      if (shared === created) shared = undefined;
    });
  }
  return shared;
}
