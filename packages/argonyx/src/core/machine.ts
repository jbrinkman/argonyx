import type { BashOperations } from "@argonyx/subagents";
import type { ProcessRunner } from "../gates/process.js";

/**
 * What core code needs from the machine it runs on, passed in and never read ambiently: the
 * environment gates and git inherit, the platform rules, the scratch directory, and the process
 * runner that starts gate and setup commands. `cli/main.ts` builds it once from `CoreDeps`.
 */
export interface Machine {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /** Where core puts temporary files (checkpoint indexes, agent skill folders). */
  tmpDir: string;
  /** Starts gate and setup commands. Tests pass a scripted runner. */
  processRunner: ProcessRunner;
  /** Where every agent step's `bash` tool runs its commands. Unset means the local shell. */
  shell?: BashOperations;
}
