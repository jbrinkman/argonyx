import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProgram } from "../../src/cli/main.js";
import type { PathEnv } from "../../src/paths.js";
import type { ExecFn } from "../../src/providers/registry.js";
import { git, makeTempDir, realExec } from "../support/providers/file-support.js";

export interface Sandbox {
  root: string;
  env: PathEnv;
  configRepo: string;
  dbFile: string;
}

/** A temporary home: config repo, data, and state directories that are never the real ones. */
export async function sandbox(): Promise<Sandbox> {
  const root = await makeTempDir("argonyx-cli-");
  const configRepo = join(root, "config", "argonyx");
  return {
    root,
    configRepo,
    dbFile: join(root, "data", "argonyx", "argonyx.db"),
    env: {
      platform: process.platform,
      home: join(root, "home"),
      env: {
        ARGONYX_CONFIG_REPO: configRepo,
        XDG_DATA_HOME: join(root, "data"),
        XDG_STATE_HOME: join(root, "state"),
        LOCALAPPDATA: join(root, "data"),
      },
    },
  };
}

export async function run(
  box: Sandbox,
  args: string[],
  exec: ExecFn = realExec,
): Promise<{ out: string; exitCode: number }> {
  const lines: string[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), { pathEnv: box.env, exec });
  program.exitOverride();
  await program.parseAsync(["node", "argonyx", ...args]);
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: lines.join("\n"), exitCode };
}

export async function makeRepo(
  parent: string,
  name: string,
  files: Record<string, string> = {},
): Promise<string> {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  await git(dir, "init", "-b", "main");
  await writeFile(join(dir, "README.md"), "x");
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  await git(dir, "add", "-A");
  await git(dir, "commit", "-m", "init");
  return dir;
}
