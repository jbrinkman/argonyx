import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import { nodeExec } from "../config/exec.js";
import { pathEnvOf } from "../core/deps.js";
import type { Machine } from "../core/machine.js";
import type { Store } from "../db/store.js";
import { nodeProcessRunner } from "../gates/process.js";
import { nodeGit } from "../git/node-git.js";
import type { Git } from "../git/types.js";
import { createRootLogger, type Logger } from "../logger.js";
import type { PathEnv } from "../paths.js";
import type { ExecFn } from "../providers/registry.js";
import { registerConfig } from "./config.js";
import { registerExport } from "./export.js";
import { registerInit } from "./init.js";
import { registerProject } from "./project.js";
import { registerPrune } from "./prune.js";
import { realCoreDeps } from "./real-core-deps.js";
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
    pathEnv: PathEnv;
    /** The machine view core runs with: environment, platform, scratch directory, process runner. */
    machine: Machine;
    /** The process logger; `main` builds it from the log settings. */
    logger: Logger;
    exec?: ExecFn;
    openStore?: () => Store;
    /** Answers a yes/no question; without it a question is answered no. */
    confirm?: (question: string) => Promise<boolean>;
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
  registerExport(program, { write, pathEnv: options.pathEnv });
  registerValidate(program, {
    write,
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
    ...(options.useConfigRepo ? { useConfigRepo: true } : {}),
    pathEnv: options.pathEnv,
  });
  const shared = {
    write,
    pathEnv: options.pathEnv,
    machine: options.machine,
    logger: options.logger,
    ...(options.exec ? { exec: options.exec } : {}),
    git: options.git,
  };
  registerInit(program, {
    write,
    pathEnv: options.pathEnv,
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
  });
  registerConfig(program, {
    write,
    pathEnv: options.pathEnv,
  });
  registerUpdate(program, {
    write,
    pathEnv: options.pathEnv,
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
  });
  registerProject(program, {
    ...shared,
    ...(options.openStore ? { openStore: options.openStore } : {}),
    ...(options.confirm ? { confirm: options.confirm } : {}),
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

/** Asks on the terminal. With no terminal attached the answer is no. */
async function askOnTerminal(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

export async function main(argv: string[]): Promise<void> {
  const deps = realCoreDeps();
  const machine: Machine = {
    env: deps.env,
    platform: deps.platform,
    tmpDir: deps.tmpDir,
    processRunner: nodeProcessRunner({ platform: deps.platform }),
  };
  await buildProgram(console.log, {
    git: nodeGit({ env: deps.env, platform: deps.platform }),
    pathEnv: pathEnvOf(deps),
    machine,
    logger: createRootLogger({
      level: deps.logLevel,
      pretty: deps.nodeEnv === "development",
      destination: 2,
    }),
    exec: nodeExec({ env: deps.env }),
    useConfigRepo: true,
    confirm: askOnTerminal,
  }).parseAsync(argv);
}
