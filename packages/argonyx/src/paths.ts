import { homedir } from "node:os";
import { posix, win32 } from "node:path";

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
}

function resolveEnv(options: PathEnv): Resolved {
  const windows = (options.platform ?? process.platform) === "win32";
  return {
    env: options.env ?? process.env,
    home: options.home ?? homedir(),
    windows,
    // The path flavor follows `platform`, not the host running this code.
    join: windows ? win32.join : posix.join,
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

/** Machine-specific state such as `paths.json`. */
export function stateDir(options: PathEnv = {}): string {
  const r = resolveEnv(options);
  if (r.windows) return r.join(dataDir(options), "state");
  return r.join(r.env.XDG_STATE_HOME ?? r.join(r.home, ".local", "state"), "argonyx");
}

export function pathsFile(options: PathEnv = {}): string {
  return resolveEnv(options).join(stateDir(options), "paths.json");
}

/** The private config repo: `ARGONYX_CONFIG_REPO`, else the platform config directory. */
export function configRepoPath(options: PathEnv = {}): string {
  const r = resolveEnv(options);
  const override = r.env.ARGONYX_CONFIG_REPO;
  if (override !== undefined && override !== "") return override;
  if (r.windows) return r.join(r.env.APPDATA ?? r.join(r.home, "AppData", "Roaming"), "argonyx");
  return r.join(r.env.XDG_CONFIG_HOME ?? r.join(r.home, ".config"), "argonyx");
}
