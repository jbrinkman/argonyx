import type { StructuredLogger } from "@argonyx/subagents";
import type { Store } from "../db/store.js";
import type { DefinitionSource } from "../definitions/sources.js";
import type { Git } from "../git/types.js";
import type { RunManager } from "../runs/manager.js";
import type { CapacityTracker } from "./capacity.js";

export type { StructuredLogger };

/** What every watcher module needs. Nothing here is a global. */
export interface WatcherDeps {
  store: Store;
  manager: RunManager;
  logger: StructuredLogger;
  git: Git;
  /** The built-in library, read in place. */
  builtIn: DefinitionSource;
  now: () => Date;
  capacity: CapacityTracker;
  /** Project ids whose lost runs this process has already swept (spec 13 D6). */
  swept: Set<string>;
  /** The last effective polling values each project had once its settings were accepted. */
  polling: Map<string, { interval: number; maxBackoff: number }>;
}
