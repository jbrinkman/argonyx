import { join } from "node:path";
import { type CoreDeps, pathEnvOf } from "../../src/core/deps.js";
import type { PathEnv } from "../../src/paths.js";

/**
 * Core dependencies built from fakes: every root sits under `root`, the environment is empty (so
 * the XDG and AppData defaults apply) and the platform is fixed. Touches no real directory.
 */
export function fakeCoreDeps(root: string, overrides: Partial<CoreDeps> = {}): CoreDeps {
  return {
    env: {},
    platform: "linux",
    home: join(root, "home"),
    tmpDir: join(root, "tmp"),
    ...overrides,
  };
}

/** The path inputs of `fakeCoreDeps(root)`, for commands that only need a `pathEnv`. */
export function fakePathEnv(root: string): PathEnv {
  return pathEnvOf(fakeCoreDeps(root));
}
