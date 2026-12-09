import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Command } from "commander";
import { applyLibraryPlan, planLibrary } from "../config/library-sync.js";
import { FsSource } from "../definitions/sources.js";
import {
  configLocationFile,
  legacyPathsFile,
  type PathEnv,
  resolveConfigFolder,
  writeConfigLocation,
} from "../paths.js";
import { shippedLibraryDir } from "./config-folder.js";
import { packageVersion } from "./version.js";

export const LIBRARY_DIRS = ["agents", "skills", "workflows"] as const;

const SETTINGS_TEXT = `# Argonyx user settings. Only overrides belong here; defaults live in code.
# active_profile: default
# profiles:
#   default:
#     tiers:
#       reasoning: provider/model-id
#       build: provider/model-id
`;

export type InitResult = { ok: true; path: string; copied: number } | { ok: false; error: string };

/**
 * Creates the config folder (settings, project list, `projects/`) and copies every built-in
 * definition into it with the same code `argonyx update` uses for `new` definitions.
 */
export async function initConfigFolder(options: {
  path: string;
  builtInDir: string;
  version: string;
  now?: () => Date;
  /** Runs between the emptiness check and the creation of the folder; lets a test stage a race. */
  afterCheck?: () => Promise<void>;
}): Promise<InitResult> {
  const path = resolve(options.path);
  let existed = false;
  try {
    const existing = await readdir(path);
    if (existing.length > 0) return { ok: false, error: `${path} already exists and is not empty` };
    existed = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await options.afterCheck?.();
  if (!existed) {
    // Create the folder itself without `recursive`, so only the process that makes it owns it: a
    // second init that lost the race fails here, before it can clean up the first one's folder.
    await mkdir(dirname(path), { recursive: true });
    try {
      await mkdir(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return { ok: false, error: `${path} already exists and is not empty` };
      }
      throw error;
    }
  }
  try {
    await writeFile(join(path, "settings.yaml"), SETTINGS_TEXT);
    await writeFile(join(path, "projects.yaml"), "projects: []\n");
    await mkdir(join(path, "projects"));
    for (const dir of LIBRARY_DIRS) await mkdir(join(path, dir));
    const planned = await planLibrary({
      configDir: path,
      builtIn: new FsSource(options.builtInDir),
    });
    if (!planned.ok) {
      await undoInit(path, existed);
      return { ok: false, error: planned.errors.join("; ") };
    }
    const done = await applyLibraryPlan({
      configDir: path,
      plan: planned.plan,
      version: options.version,
      now: options.now ?? (() => new Date()),
    });
    return { ok: true, path, copied: done.length };
  } catch (error) {
    // A half-built folder has no lock, so neither `init` nor `update` could recover it.
    await undoInit(path, existed);
    throw error;
  }
}

/** Removes what `initConfigFolder` made: the folder, or only its contents if it was already there. */
async function undoInit(path: string, existed: boolean): Promise<void> {
  if (!existed) {
    await rm(path, { recursive: true, force: true });
    return;
  }
  for (const name of await readdir(path))
    await rm(join(path, name), { recursive: true, force: true });
}

export interface InitDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
  builtInDir?: string;
}

export function registerInit(program: Command, deps: InitDeps): void {
  program
    .command("init")
    .description("create the config folder (settings, project list, and the built-in library)")
    .option("--path <dir>", "where to create it, remembered for later commands")
    .action(async (options: { path?: string }) => {
      const found = resolveConfigFolder(deps.pathEnv);
      // An existing configuration is never started over: that would silently make a second one.
      if (!found.ok) {
        deps.write(`error: ${found.error}`);
        process.exitCode = 1;
        return;
      }
      const initializedHere =
        found.source === "pointer" || existsSync(join(found.dir, "settings.yaml"));
      if (options.path === undefined && initializedHere) {
        deps.write(
          found.source === "pointer"
            ? `error: a config folder already exists at ${found.dir} (see ${configLocationFile(deps.pathEnv)})`
            : `error: the config folder ${found.dir} is already initialized; run "argonyx update" to bring in new built-ins`,
        );
        process.exitCode = 1;
        return;
      }
      // A second initialization with --path is allowed, but never silently: say where the existing
      // configuration is and that this one replaces it as the default for later commands.
      if (options.path !== undefined && initializedHere) {
        const next = resolve(options.path);
        deps.write(
          found.source === "env"
            ? `Note: ARGONYX_CONFIG_REPO selects the configuration at ${found.dir} and takes precedence over the pointer written for the new one. Initializing a new one at ${next}; later commands keep using that folder until you unset or change ARGONYX_CONFIG_REPO.`
            : `Note: Argonyx has already been initialized; its configuration is at ${found.dir}. Initializing a new one at ${next}; later commands will use it. The existing folder is left as it was; "argonyx config set-path ${found.dir}" switches back.`,
        );
      }
      const target = options.path !== undefined ? resolve(options.path) : found.dir;
      const result = await initConfigFolder({
        path: target,
        builtInDir: deps.builtInDir ?? shippedLibraryDir(),
        version: packageVersion(),
      });
      if (!result.ok) {
        deps.write(`error: ${result.error}`);
        process.exitCode = 1;
        return;
      }
      if (options.path !== undefined) await writeConfigLocation(deps.pathEnv ?? {}, result.path);
      // Older versions kept project paths here. They now live in each project's record.
      const leftover = legacyPathsFile(deps.pathEnv);
      if (existsSync(leftover)) {
        await rm(leftover, { force: true });
        deps.write(`Removed ${leftover}: project paths now live in projects.yaml.`);
      }
      deps.write(`Created the config folder at ${result.path}`);
      deps.write(`Copied ${result.copied} built-in definitions into it. Edit them there.`);
      if (options.path !== undefined) {
        deps.write(`Recorded the location in ${configLocationFile(deps.pathEnv)}.`);
      }
      deps.write("Next: argonyx project add <path> --alias <alias>");
    });
}
