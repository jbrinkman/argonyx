import { Command } from "commander";
import type { Store } from "../db/store.js";
import { nodeGit } from "../git/node-git.js";
import type { Git } from "../git/types.js";
import type { PathEnv } from "../paths.js";
import type { ExecFn } from "../providers/registry.js";
import { registerConfig } from "./config.js";
import { registerExport } from "./export.js";
import { registerInit } from "./init.js";
import { registerProject } from "./project.js";
import { registerPrune } from "./prune.js";
import { registerUpdate } from "./update.js";
import { registerValidate } from "./validate.js";
import { packageVersion } from "./version.js";
import { registerWatch } from "./watch.js";

export { packageVersion };

export function buildProgram(
  write: (line: string) => void = console.log,
  options: {
    /** The one `Git` every command uses. `main` builds the real one; tests pass `FakeGit`. */
    git: Git;
    builtInDir?: string;
    pathEnv?: PathEnv;
    exec?: ExecFn;
    openStore?: () => Store;
    /** `main` sets this so `validate` reads the config folder by default. */
    useConfigRepo?: boolean;
  },
): Command {
  const program = new Command("argonyx").description("Argonyx workflow runner");
  program
    .command("version")
    .description("print the Argonyx version")
    .action(() => {
      write(packageVersion());
    });
  registerExport(program, { write });
  registerValidate(program, {
    write,
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
    ...(options.useConfigRepo ? { useConfigRepo: true } : {}),
    ...(options.pathEnv ? { pathEnv: options.pathEnv } : {}),
  });
  const shared = {
    write,
    ...(options.pathEnv ? { pathEnv: options.pathEnv } : {}),
    ...(options.exec ? { exec: options.exec } : {}),
    git: options.git,
  };
  registerInit(program, {
    write,
    ...(options.pathEnv ? { pathEnv: options.pathEnv } : {}),
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
  });
  registerConfig(program, {
    write,
    ...(options.pathEnv ? { pathEnv: options.pathEnv } : {}),
  });
  registerUpdate(program, {
    write,
    ...(options.pathEnv ? { pathEnv: options.pathEnv } : {}),
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
  });
  registerProject(program, {
    ...shared,
    ...(options.openStore ? { openStore: options.openStore } : {}),
  });
  registerPrune(program, {
    ...shared,
    ...(options.openStore ? { openStore: options.openStore } : {}),
  });
  registerWatch(program, {
    ...shared,
    ...(options.openStore ? { openStore: options.openStore } : {}),
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
  });
  return program;
}

export async function main(argv: string[]): Promise<void> {
  await buildProgram(console.log, { git: nodeGit(), useConfigRepo: true }).parseAsync(argv);
}
