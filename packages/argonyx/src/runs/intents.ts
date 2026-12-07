import type { Store } from "../db/store.js";

export interface IntentOptions<T> {
  /** Has the effect already happened at the provider? */
  probe(): Promise<{ done: boolean; effectRef?: string }>;
  perform(): Promise<{ effectRef?: string; value?: T }>;
}

export interface IntentOutcome<T> {
  status: "skipped" | "performed";
  value?: T;
  effectRef?: string;
}

/**
 * Runs one external write exactly once per run and action key (spec 13 D5). The intent row goes
 * `pending`, then `done`; a crash between the write and `done` is recovered by the probe, which
 * asks the provider whether the effect already exists. If `perform` throws the intent is
 * recorded `failed` and the error propagates; a later call tries again.
 */
export async function withIntent<T>(
  store: Store,
  runId: string,
  actionKey: string,
  kind: string,
  opts: IntentOptions<T>,
): Promise<IntentOutcome<T>> {
  const begun = store.beginIntent({ runId, actionKey, kind });
  if (begun.state === "done") {
    const effectRef = store.getIntent(begun.intentId)?.effect_ref ?? undefined;
    return { status: "skipped", ...(effectRef !== undefined ? { effectRef } : {}) };
  }
  // A new intent already has its `pending` event; an earlier `failed` one is retried.
  if (!begun.created && begun.state !== "pending") {
    store.appendIntentEvent(begun.intentId, "pending");
  }
  const found = await opts.probe();
  if (found.done) {
    store.appendIntentEvent(begun.intentId, "done", found.effectRef);
    return {
      status: "skipped",
      ...(found.effectRef !== undefined ? { effectRef: found.effectRef } : {}),
    };
  }
  try {
    const performed = await opts.perform();
    store.appendIntentEvent(begun.intentId, "done", performed.effectRef);
    return {
      status: "performed",
      ...(performed.value !== undefined ? { value: performed.value } : {}),
      ...(performed.effectRef !== undefined ? { effectRef: performed.effectRef } : {}),
    };
  } catch (error) {
    store.appendIntentEvent(begun.intentId, "failed");
    throw error;
  }
}
