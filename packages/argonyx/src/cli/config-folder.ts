import { fileURLToPath } from "node:url";
import { type PathEnv, resolveConfigFolder } from "../paths.js";

/** The built-in library inside this Argonyx package: the upstream `init` and `update` copy from. */
export function shippedLibraryDir(): string {
  return fileURLToPath(new URL("../../library/", import.meta.url));
}

/**
 * The config folder for a command, or undefined after printing why there is none (a pointer that
 * is malformed or names a missing folder) and setting the exit code.
 */
export function requireConfigFolder(deps: {
  write: (line: string) => void;
  pathEnv?: PathEnv;
}): string | undefined {
  const found = resolveConfigFolder(deps.pathEnv);
  if (!found.ok) {
    deps.write(`error: ${found.error}`);
    process.exitCode = 1;
    return undefined;
  }
  return found.dir;
}
