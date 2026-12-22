import { join } from "node:path";
import { buildProgram } from "../../src/cli/main.js";
import type { PathEnv } from "../../src/paths.js";
import type { ExecFn } from "../../src/providers/registry.js";
import { fakeMachine, silentLogger } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { makeTempDir } from "../support/providers/file-support.js";

/** The fake git every CLI test in a file shares; each repository lives in its own temporary directory. */
export const gitFake = new FakeGit();

const noExternalTools: ExecFn = async () => ({ stdout: "", stderr: "", code: 0 });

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
  exec: ExecFn = noExternalTools,
  extra: { builtInDir?: string; confirm?: (question: string) => Promise<boolean> } = {},
): Promise<{ out: string; exitCode: number }> {
  const lines: string[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), {
    machine: fakeMachine(),
    logger: silentLogger(),
    pathEnv: box.env,
    exec,
    git: gitFake,
    ...(extra.builtInDir ? { builtInDir: extra.builtInDir } : {}),
    ...(extra.confirm ? { confirm: extra.confirm } : {}),
  });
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
  gitFake.createRepo(dir, { files: { "README.md": "x", ...files } });
  return dir;
}
