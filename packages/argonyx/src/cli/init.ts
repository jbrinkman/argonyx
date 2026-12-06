import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { nodeExec } from "../config/exec.js";
import { configRepoPath, type PathEnv } from "../paths.js";
import type { ExecFn } from "../providers/registry.js";

export const LIBRARY_DIRS = ["agents", "skills", "workflows"] as const;

const SETTINGS_TEXT = `# Argonyx user settings. Only overrides belong here; defaults live in code.
# active_profile: default
# profiles:
#   default:
#     tiers:
#       reasoning: provider/model-id
#       build: provider/model-id
`;

export type InitResult = { ok: true; path: string } | { ok: false; error: string };

/** Creates the config repo. Commits nothing. Refuses a non-empty target. */
export async function initConfigRepo(options: {
  path: string;
  exec?: ExecFn;
}): Promise<InitResult> {
  const exec = options.exec ?? nodeExec;
  const path = resolve(options.path);
  try {
    const existing = await readdir(path);
    if (existing.length > 0) return { ok: false, error: `${path} already exists and is not empty` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(path, { recursive: true });
  const init = await exec("git", ["init", "-b", "main"], { cwd: path });
  if (init.code !== 0) return { ok: false, error: `git init failed: ${init.stderr.trim()}` };
  await writeFile(join(path, "settings.yaml"), SETTINGS_TEXT);
  await writeFile(join(path, "projects.yaml"), "projects: []\n");
  await writeFile(join(path, ".gitignore"), "# Nothing is ignored by default.\n");
  for (const dir of LIBRARY_DIRS) {
    await mkdir(join(path, dir));
    await writeFile(join(path, dir, ".gitkeep"), "");
  }
  return { ok: true, path };
}

export interface InitDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
  exec?: ExecFn;
}

export function registerInit(program: Command, deps: InitDeps): void {
  program
    .command("init")
    .description("create the private config repo (settings, project list, user library)")
    .option("--path <dir>", "where to create it (default: the platform config directory)")
    .action(async (options: { path?: string }) => {
      const result = await initConfigRepo({
        path: options.path ?? configRepoPath(deps.pathEnv),
        ...(deps.exec ? { exec: deps.exec } : {}),
      });
      if (!result.ok) {
        deps.write(`error: ${result.error}`);
        process.exitCode = 1;
        return;
      }
      deps.write(`Created the config repo at ${result.path}`);
      deps.write("Nothing is committed. Review the files, commit them, and add a private remote.");
      deps.write("Next: argonyx project add <path>");
    });
}
