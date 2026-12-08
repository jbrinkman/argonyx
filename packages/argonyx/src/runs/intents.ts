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

/** Where an intent's pending, done and failed events are kept. */
interface Ledger {
  begin(): { intentId: string; created: boolean; state: "pending" | "done" | "failed" };
  append(intentId: string, kind: "pending" | "done" | "failed", effectRef?: string): void;
  effectRef(intentId: string): string | undefined;
}

async function runIntent<T>(ledger: Ledger, opts: IntentOptions<T>): Promise<IntentOutcome<T>> {
  const begun = ledger.begin();
  if (begun.state === "done") {
    const effectRef = ledger.effectRef(begun.intentId);
    return { status: "skipped", ...(effectRef !== undefined ? { effectRef } : {}) };
  }
  // A new intent already has its `pending` event; an earlier `failed` one is retried.
  if (!begun.created && begun.state !== "pending") {
    ledger.append(begun.intentId, "pending");
  }
  const found = await opts.probe();
  if (found.done) {
    ledger.append(begun.intentId, "done", found.effectRef);
    return {
      status: "skipped",
      ...(found.effectRef !== undefined ? { effectRef: found.effectRef } : {}),
    };
  }
  try {
    const performed = await opts.perform();
    ledger.append(begun.intentId, "done", performed.effectRef);
    return {
      status: "performed",
      ...(performed.value !== undefined ? { value: performed.value } : {}),
      ...(performed.effectRef !== undefined ? { effectRef: performed.effectRef } : {}),
    };
  } catch (error) {
    ledger.append(begun.intentId, "failed");
    throw error;
  }
}

/**
 * Runs one external write exactly once per run and action key (spec 13 D5). The intent row goes
 * `pending`, then `done`; a crash between the write and `done` is recovered by the probe, which
 * asks the provider whether the effect already exists. If `perform` throws the intent is
 * recorded `failed` and the error propagates; a later call tries again.
 */
export function withIntent<T>(
  store: Store,
  runId: string,
  actionKey: string,
  kind: string,
  opts: IntentOptions<T>,
): Promise<IntentOutcome<T>> {
  return runIntent(
    {
      begin: () => store.beginIntent({ runId, actionKey, kind }),
      append: (id, k, ref) => store.appendIntentEvent(id, k, ref),
      effectRef: (id) => store.getIntent(id)?.effect_ref ?? undefined,
    },
    opts,
  );
}

/**
 * The same exactly-once write for an action that happens before any run exists (an admission
 * notice). It is recorded against the issue and the action key instead of a run.
 */
export function withAdmissionIntent<T>(
  store: Store,
  scope: { projectId: string; issueRef: string },
  actionKey: string,
  kind: string,
  opts: IntentOptions<T>,
): Promise<IntentOutcome<T>> {
  return runIntent(
    {
      begin: () => store.beginAdmissionIntent({ ...scope, actionKey, kind }),
      append: (id, k, ref) => store.appendAdmissionIntentEvent(id, k, ref),
      effectRef: (id) => store.getAdmissionIntent(id)?.effect_ref ?? undefined,
    },
    opts,
  );
}
