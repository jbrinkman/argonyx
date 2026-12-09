import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import Type from "typebox";
import Value from "typebox/value";
import { writeFileAtomic } from "./providers/file/atomic.js";

/** Everything a path function reads from the machine, injectable so tests never touch the real one. */
export interface PathEnv {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

interface Resolved {
  env: NodeJS.ProcessEnv;
  home: string;
  windows: boolean;
  join: (...parts: string[]) => string;
  isAbsolute: (path: string) => boolean;
  dirname: (path: string) => string;
}

function resolveEnv(options: PathEnv): Resolved {
  const windows = (options.platform ?? process.platform) === "win32";
  return {
    env: options.env ?? process.env,
    home: options.home ?? homedir(),
    windows,
    // The path flavor follows `platform`, not the host running this code.
    join: windows ? win32.join : posix.join,
    isAbsolute: windows ? win32.isAbsolute : posix.isAbsolute,
    dirname: windows ? win32.dirname : posix.dirname,
  };
}

/** The global store, the issue files of the file provider, and other data. */
export function dataDir(options: PathEnv = {}): string {
  const r = resolveEnv(options);
  if (r.windows) {
    return r.join(r.env.LOCALAPPDATA ?? r.join(r.home, "AppData", "Local"), "argonyx");
  }
  return r.join(r.env.XDG_DATA_HOME ?? r.join(r.home, ".local", "share"), "argonyx");
}

export function dbPath(options: PathEnv = {}): string {
  return resolveEnv(options).join(dataDir(options), "argonyx.db");
}

/** Machine-specific state: the config-location pointer. */
export function stateDir(options: PathEnv = {}): string {
  const r = resolveEnv(options);
  if (r.windows) return r.join(dataDir(options), "state");
  return r.join(r.env.XDG_STATE_HOME ?? r.join(r.home, ".local", "state"), "argonyx");
}

/** The file older versions kept project paths in. Nothing reads it; `init` removes a leftover one. */
export function legacyPathsFile(options: PathEnv = {}): string {
  return resolveEnv(options).join(stateDir(options), "paths.json");
}

/** The pointer file that records where the config folder is. */
export function configLocationFile(options: PathEnv = {}): string {
  return resolveEnv(options).join(stateDir(options), "config-location.json");
}

/** The pointer file: where the config folder is. Other keys are ignored. */
const PointerSchema = Type.Object({ config_dir: Type.String({ minLength: 1 }) });

export type ConfigFolder =
  | { ok: true; dir: string; source: "env" | "pointer" | "default" }
  | { ok: false; error: string };

/**
 * Where the config folder is: `ARGONYX_CONFIG_REPO`, else `config_dir` in the pointer file, else
 * the platform default. Reading the pointer is the one read outside the config folder. A pointer
 * that is unreadable, malformed, relative, or names a folder that is gone is an error: falling
 * back to the default would silently start a second configuration.
 */
export function resolveConfigFolder(options: PathEnv = {}): ConfigFolder {
  const r = resolveEnv(options);
  const override = r.env.ARGONYX_CONFIG_REPO;
  if (override !== undefined && override !== "") {
    // A relative value would name a different folder from every directory it is run in.
    if (!r.isAbsolute(override)) {
      return {
        ok: false,
        error: `ARGONYX_CONFIG_REPO must be an absolute path (got "${override}")`,
      };
    }
    return { ok: true, dir: override, source: "env" };
  }
  const file = configLocationFile(options);
  let text: string | undefined;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { ok: false, error: `cannot read ${file}: ${(error as Error).message}` };
    }
  }
  if (text === undefined) return { ok: true, dir: configRepoPath(options), source: "default" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error: `${file} is not valid JSON; fix it or run "argonyx config set-path <dir>"`,
    };
  }
  if (!Value.Check(PointerSchema, parsed) || !r.isAbsolute(parsed.config_dir)) {
    return {
      ok: false,
      error: `${file} must hold {"config_dir": "<absolute path>"}; fix it or run "argonyx config set-path <dir>"`,
    };
  }
  const dir = parsed.config_dir;
  if (!existsSync(dir)) {
    return {
      ok: false,
      error: `${file} names ${dir}, which does not exist; restore the folder or run "argonyx config set-path <dir>"`,
    };
  }
  return { ok: true, dir, source: "pointer" };
}

/** Writes the pointer atomically. `dir` must be absolute. */
export async function writeConfigLocation(options: PathEnv, dir: string): Promise<void> {
  const file = configLocationFile(options);
  await mkdir(resolveEnv(options).dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify({ config_dir: dir })}\n`);
}

/** The platform default config folder, or `ARGONYX_CONFIG_REPO` (the pointer is not consulted). */
export function configRepoPath(options: PathEnv = {}): string {
  const r = resolveEnv(options);
  const override = r.env.ARGONYX_CONFIG_REPO;
  if (override !== undefined && override !== "") return override;
  if (r.windows) return r.join(r.env.APPDATA ?? r.join(r.home, "AppData", "Roaming"), "argonyx");
  return r.join(r.env.XDG_CONFIG_HOME ?? r.join(r.home, ".config"), "argonyx");
}
