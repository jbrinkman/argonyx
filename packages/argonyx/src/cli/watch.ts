import type { Command } from "commander";
import { type CoreNotice, type CoreOptions, createCore } from "../core/create-core.js";
import { shippedLibraryDir } from "./config-folder.js";

/** What `argonyx watch` needs: the core wiring, and where its lines are written. */
export interface WatchDeps extends Omit<CoreOptions, "builtInDir"> {
  write: (line: string) => void;
  /** Defaults to the library shipped with this Argonyx version. */
  builtInDir?: string;
}

/** Errors and warnings carry their prefix; every other notice is printed as it is. */
function printNotice(write: (line: string) => void, notice: CoreNotice): void {
  if (notice.level === "error") write(`error: ${notice.message}`);
  else if (notice.level === "warning") write(`warning: ${notice.message}`);
  else write(notice.message);
}

/** `argonyx watch`: polls every registered project and admits issues as runs. */
export function registerWatch(program: Command, deps: WatchDeps): void {
  const core = createCore({
    pathEnv: deps.pathEnv,
    git: deps.git,
    machine: deps.machine,
    logger: deps.logger,
    builtInDir: deps.builtInDir ?? shippedLibraryDir(),
    ...(deps.exec ? { exec: deps.exec } : {}),
    ...(deps.openStore ? { openStore: deps.openStore } : {}),
  });
  program
    .command("watch")
    .description("watch every registered project's issue source and run admitted issues")
    .option("--once", "poll every project once, wait for the runs it started, and exit")
    .action(async (options: { once?: boolean }) => {
      const controller = new AbortController();
      let signals = 0;
      const onSignal = (): void => {
        signals += 1;
        if (signals > 1) process.exit(1);
        deps.write("shutting down; send the signal again to exit immediately");
        controller.abort();
      };
      let listening = false;
      try {
        const outcome = await core.watch(options, controller.signal, (notice) => {
          printNotice(deps.write, notice);
          // Signals stop the watcher once it is watching; before that they end the process as usual.
          if (notice.code === "watching" && !listening) {
            process.on("SIGINT", onSignal);
            process.on("SIGTERM", onSignal);
            listening = true;
          }
        });
        if (!outcome.ok) {
          // A lost lock was already announced as a notice when it happened.
          if (outcome.reason !== "lock_lost") deps.write(`error: ${outcome.message}`);
          process.exitCode = 1;
        }
      } finally {
        if (listening) {
          process.off("SIGINT", onSignal);
          process.off("SIGTERM", onSignal);
        }
      }
    });
}
