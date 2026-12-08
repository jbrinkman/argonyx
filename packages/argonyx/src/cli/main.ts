import { readFileSync } from "node:fs";
import { Command } from "commander";
import type { Store } from "../db/store.js";
import { nodeGit } from "../git/node-git.js";
import type { Git } from "../git/types.js";
import type { PathEnv } from "../paths.js";
import type { ExecFn } from "../providers/registry.js";
import { registerExport } from "./export.js";
import { registerInit } from "./init.js";
import { registerProject } from "./project.js";
import { registerPrune } from "./prune.js";
import { registerValidate } from "./validate.js";
import { registerWatch } from "./watch.js";

export function packageVersion(): string {
  const url = new URL("../../package.json", import.meta.url);
  const pkg = JSON.parse(readFileSync(url, "utf8")) as { version: string };
  return pkg.version;
}

export function buildProgram(
  write: (line: string) => void = console.log,
  options: {
    /** The one `Git` every command uses. `main` builds the real one; tests pass `FakeGit`. */
    git: Git;
    builtInDir?: string;
    pathEnv?: PathEnv;
    exec?: ExecFn;
    openStore?: () => Store;
    /** `main` sets this so `validate` reads the config repo's user library by default. */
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
    git: options.git,
  });
  const shared = {
    write,
    ...(options.pathEnv ? { pathEnv: options.pathEnv } : {}),
    ...(options.exec ? { exec: options.exec } : {}),
    git: options.git,
  };
  registerInit(program, shared);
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
