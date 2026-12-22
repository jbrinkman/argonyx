// biome-ignore lint/style/noRestrictedImports: realCoreDeps is the one reader of the machine
import { homedir, tmpdir } from "node:os";
import type { PathEnv } from "../paths.js";

/**
 * Everything core reads from the machine, passed in once. Core code takes its roots and
 * environment from here and never reads `process` or `os` itself. Later boundary work adds the
 * git, exec, process-runner and shell executors to this object.
 */
export interface CoreDeps {
  /** The environment variables path rules and gates read. */
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
  /** Where core puts temporary files (checkpoints, agent scratch space). */
  tmpDir: string;
}

/** The path inputs of a `CoreDeps`, in the shape the path functions take. */
export function pathEnvOf(deps: CoreDeps): PathEnv {
  return { env: deps.env, platform: deps.platform, home: deps.home };
}

/**
 * The only function that reads the machine. `cli/main.ts` calls it once; nothing else in core
 * or the CLI may read `process.env`, `process.platform`, `homedir()` or `tmpdir()`.
 */
export function realCoreDeps(): CoreDeps {
  return {
    // biome-ignore lint/style/noProcessEnv: realCoreDeps is the one reader of the machine
    env: process.env,
    platform: process.platform,
    home: homedir(),
    tmpDir: tmpdir(),
  };
}
