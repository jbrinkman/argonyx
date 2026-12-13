import { redact } from "./redact.js";
import { checksRepo } from "./repositories/checks.js";
import { eventsRepo } from "./repositories/events.js";
import { exportRepo } from "./repositories/export.js";
import { intentsRepo } from "./repositories/intents.js";
import { llmRepo } from "./repositories/llm.js";
import { payloadsRepo } from "./repositories/payloads.js";
import { projectsRepo } from "./repositories/projects.js";
import { runsRepo } from "./repositories/runs.js";
import { scheduleRepo } from "./repositories/schedule.js";
import type { Ctx } from "./repositories/shared.js";
import { stepsRepo } from "./repositories/steps.js";
import type { Db } from "./sqlite.js";

export interface StoreOptions {
  /** Defaults to the shared redactor, which `addSecretValue` configures. */
  redact?: (text: string) => string;
  now?: () => string;
}

function buildStore(db: Db, options: StoreOptions) {
  const ctx: Ctx = {
    db,
    now: options.now ?? (() => new Date().toISOString()),
    redact: options.redact ?? redact,
  };
  return {
    ...projectsRepo(ctx),
    ...runsRepo(ctx),
    ...stepsRepo(ctx),
    ...llmRepo(ctx),
    ...payloadsRepo(ctx),
    ...checksRepo(ctx),
    ...intentsRepo(ctx),
    ...eventsRepo(ctx),
    ...scheduleRepo(ctx),
    ...exportRepo(ctx),
    close: () => db.close(),
  };
}

export type Store = ReturnType<typeof buildStore>;

/** The methods safe on a read-only connection. */
export type ReadOnlyStore = Pick<
  Store,
  | "getProject"
  | "projectStatus"
  | "projectUnavailableReason"
  | "getRun"
  | "getRunState"
  | "runStateAt"
  | "countRunEvents"
  | "findActiveRun"
  | "findRunByWorktreePath"
  | "listRunsByState"
  | "lastRunForIssue"
  | "consecutiveInterruptedRuns"
  | "consecutiveUnconfirmedFailedRuns"
  | "runFinishedReason"
  | "intentForAction"
  | "stepResults"
  | "getPayload"
  | "getIntent"
  | "pendingIntents"
  | "admissionIntents"
  | "recentLimitEvents"
  | "priceFor"
  | "exportRun"
  | "close"
>;

export function createStore(db: Db, options: StoreOptions = {}): Store {
  return buildStore(db, options);
}

export function createReadOnlyStore(db: Db, options: StoreOptions = {}): ReadOnlyStore {
  return buildStore(db, options);
}
