import { join } from "node:path";
import { type CoreDeps, pathEnvOf } from "../../src/core/deps.js";
import type { Machine } from "../../src/core/machine.js";
import type { ProcessRunner } from "../../src/gates/process.js";
import { createRootLogger, type Logger } from "../../src/logger.js";
import type { PathEnv } from "../../src/paths.js";
import { fakeCommands } from "./fake-commands.js";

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
    logLevel: "silent",
    nodeEnv: undefined,
    ...overrides,
  };
}

/** The path inputs of `fakeCoreDeps(root)`, for commands that only need a `pathEnv`. */
export function fakePathEnv(root: string): PathEnv {
  return pathEnvOf(fakeCoreDeps(root));
}

/**
 * A `Machine` built from fakes: the host PATH and platform only, a scratch directory
 * under `tmpDir` (which must exist before core writes into it) and a scripted process runner.
 */
export function fakeMachine(
  processRunner: ProcessRunner = fakeCommands(),
  tmpDir: string = join("fake", "tmp"),
): Machine {
  // Only PATH and the platform come from the host, so a shell lookup behaves as it does for a real
  // run. Nothing else is inherited; tests that need more pass their own environment.
  const PATH = process.env.PATH;
  return {
    env: PATH === undefined ? {} : { PATH },
    platform: process.platform,
    tmpDir,
    processRunner,
  };
}

/** A logger that writes nothing. */
export function silentLogger(): Logger {
  return createRootLogger({ level: "silent", pretty: false, destination: 2 });
}
