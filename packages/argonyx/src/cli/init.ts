import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { applyLibraryPlan, planLibrary } from "../config/library-sync.js";
import { FsSource } from "../definitions/sources.js";
import {
  configLocationFile,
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
}): Promise<InitResult> {
  const path = resolve(options.path);
  try {
    const existing = await readdir(path);
    if (existing.length > 0) return { ok: false, error: `${path} already exists and is not empty` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "settings.yaml"), SETTINGS_TEXT);
  await writeFile(join(path, "projects.yaml"), "projects: []\n");
  await mkdir(join(path, "projects"));
  for (const dir of LIBRARY_DIRS) await mkdir(join(path, dir));
  const planned = await planLibrary({ configDir: path, builtIn: new FsSource(options.builtInDir) });
  if (!planned.ok) return { ok: false, error: planned.errors.join("; ") };
  const done = await applyLibraryPlan({
    configDir: path,
    plan: planned.plan,
    version: options.version,
    now: options.now ?? (() => new Date()),
  });
  return { ok: true, path, copied: done.length };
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
      if (found.source === "pointer") {
        deps.write(
          `error: a config folder already exists at ${found.dir} (see ${configLocationFile(deps.pathEnv)})`,
        );
        process.exitCode = 1;
        return;
      }
      const target = options.path !== undefined ? resolve(options.path) : found.dir;
      if (options.path === undefined && existsSync(join(target, "settings.yaml"))) {
        deps.write(
          `error: the config folder ${target} is already initialized; run "argonyx update" to bring in new built-ins`,
        );
        process.exitCode = 1;
        return;
      }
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
      deps.write(`Created the config folder at ${result.path}`);
      deps.write(`Copied ${result.copied} built-in definitions into it. Edit them there.`);
      if (options.path !== undefined) {
        deps.write(`Recorded the location in ${configLocationFile(deps.pathEnv)}.`);
      }
      deps.write("Next: argonyx project add <path>");
    });
}
