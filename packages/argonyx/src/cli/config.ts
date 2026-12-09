import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import {
  configLocationFile,
  type PathEnv,
  resolveConfigFolder,
  writeConfigLocation,
} from "../paths.js";

export interface ConfigDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
}

function fail(deps: ConfigDeps, message: string): void {
  deps.write(`error: ${message}`);
  process.exitCode = 1;
}

export function registerConfig(program: Command, deps: ConfigDeps): void {
  const config = program.command("config").description("where the config folder is");
  config
    .command("path")
    .description("print the config folder and which rule found it")
    .action(() => {
      const found = resolveConfigFolder(deps.pathEnv);
      if (!found.ok) return fail(deps, found.error);
      const why = {
        env: "ARGONYX_CONFIG_REPO",
        pointer: `the pointer file ${configLocationFile(deps.pathEnv)}`,
        default: "the platform default",
      }[found.source];
      deps.write(found.dir);
      deps.write(`found through ${why}`);
    });
  config
    .command("set-path")
    .description("point Argonyx at a config folder that was moved")
    .argument("<dir>", "the config folder")
    .action(async (dir: string) => {
      const target = resolve(dir);
      if (!existsSync(join(target, "settings.yaml"))) {
        return fail(deps, `${target} holds no settings.yaml, so it is not a config folder`);
      }
      await writeConfigLocation(deps.pathEnv ?? {}, target);
      // The variable outranks the pointer, so say what later commands will actually use.
      const effective = resolveConfigFolder(deps.pathEnv);
      if (effective.ok && effective.source === "env") {
        deps.write(`The pointer file ${configLocationFile(deps.pathEnv)} now names ${target}.`);
        deps.write(
          `warning: ARGONYX_CONFIG_REPO is set (${effective.dir}) and still takes precedence; unset it to use ${target}.`,
        );
        return;
      }
      deps.write(
        `The config folder is now ${target} (recorded in ${configLocationFile(deps.pathEnv)}).`,
      );
    });
}
