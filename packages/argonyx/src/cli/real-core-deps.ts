import { homedir, tmpdir } from "node:os";
import type { CoreDeps } from "../core/deps.js";

/**
 * The only function that reads the machine. `cli/main.ts` calls it once; nothing else in the
 * repository may read `process.env`, `process.platform`, `homedir()` or `tmpdir()` outside `src/cli/`.
 */
export function realCoreDeps(): CoreDeps {
  return {
    env: process.env,
    platform: process.platform,
    home: homedir(),
    tmpDir: tmpdir(),
    logLevel: process.env.LOG_LEVEL ?? "info",
    nodeEnv: process.env.NODE_ENV,
  };
}
