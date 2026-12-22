import type { PathEnv } from "../paths.js";

/**
 * Everything core reads from the machine, passed in once. Core code takes its roots, environment
 * and logging settings from here and never reads `process` or `os` itself. The one function that
 * fills this object, `realCoreDeps()`, lives under `src/cli/` and is called once in `cli/main.ts`.
 */
export interface CoreDeps {
  /** The environment variables path rules, gates and git read. */
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
  /** Where core puts temporary files (checkpoints, agent scratch space). */
  tmpDir: string;
  /** The pino level the process logs at. */
  logLevel: string;
  /** `NODE_ENV` as the process was started; `development` turns on pretty logs. */
  nodeEnv: string | undefined;
}

/** The path inputs of a `CoreDeps`, in the shape the path functions take. */
export function pathEnvOf(deps: CoreDeps): PathEnv {
  return { env: deps.env, platform: deps.platform, home: deps.home };
}
