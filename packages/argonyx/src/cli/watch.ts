import { fileURLToPath } from "node:url";
import { runAgent } from "@argonyx/subagents";
import type { Command } from "commander";
import { nodeExec } from "../config/exec.js";
import { resolveProjectProviders } from "../config/providers.js";
import { readPathsFile, readProjectList } from "../config/registry.js";
import { loadUserSettings } from "../config/user-settings.js";
import { openStore } from "../db/open.js";
import type { Store } from "../db/store.js";
import { FsSource } from "../definitions/sources.js";
import type { Git } from "../git/types.js";
import { childLogger, rootLogger } from "../logger.js";
import { configRepoPath, dataDir, dbPath, type PathEnv, pathsFile } from "../paths.js";
import { registerBuiltinProviders } from "../providers/builtin.js";
import type { ExecFn } from "../providers/registry.js";
import { RunManager } from "../runs/manager.js";
import { RunScheduler } from "../runs/scheduler.js";
import { CapacityTracker } from "../watcher/capacity.js";
import { resolveProjectCap, updateProjectCap } from "../watcher/caps.js";
import { acquireWatchLock } from "../watcher/lock.js";
import type { WatchedProject } from "../watcher/poll.js";
import { Watcher } from "../watcher/watch.js";

export interface WatchDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
  git: Git;
  exec?: ExecFn;
  openStore?: () => Store;
  builtInDir?: string;
}

function shippedLibraryDir(): string {
  return fileURLToPath(new URL("../../library/", import.meta.url));
}

function fail(deps: WatchDeps, message: string): void {
  deps.write(`error: ${message}`);
  process.exitCode = 1;
}

async function watch(options: { once?: boolean }, deps: WatchDeps): Promise<void> {
  const env = deps.pathEnv;
  registerBuiltinProviders();
  const configRepo = configRepoPath(env);
  const { projects: records, errors } = await readProjectList(configRepo);
  if (errors.length > 0) return fail(deps, errors.join("; "));
  const paths = await readPathsFile(pathsFile(env));
  if (paths.errors.length > 0) return fail(deps, paths.errors.join("; "));
  const user = await loadUserSettings(configRepo);
  if (user.errors.length > 0) return fail(deps, user.errors.join("; "));
  for (const warning of user.warnings) deps.write(`warning: ${warning}`);

  const controller = new AbortController();
  const lock = await acquireWatchLock(dataDir(env), {
    // A watcher that lost its lock must stop: another one may be running now. Aborting runs the
    // normal shutdown, which closes the store and releases what is left.
    onCompromised: (error) => {
      deps.write(`error: lost the watch lock (${error.message}); shutting down`);
      process.exitCode = 1;
      controller.abort();
    },
  });
  if (!lock.ok) return fail(deps, lock.message);
  const store = (deps.openStore ?? (() => openStore(dbPath(env))))();
  try {
    const projectCaps = new Map<string, number>();
    const watched: WatchedProject[] = records.map((record) => ({
      record,
      repoPath: paths.projects[record.project_id]?.path ?? "",
      configRepoPath: configRepo,
      userSettings: user.settings,
      providers: (settings) => {
        const cap = settings.concurrency?.per_project;
        updateProjectCap(projectCaps, record.project_id, cap);
        const resolved = resolveProjectProviders(
          record,
          settings,
          paths.projects[record.project_id],
          {
            dataDir: dataDir(env),
            logger: childLogger({ project_id: record.project_id }),
            exec: deps.exec ?? nodeExec,
            git: deps.git,
          },
        );
        return resolved.ok ? { ok: true, ...resolved.value } : resolved;
      },
    }));
    const manager = new RunManager({
      store,
      logger: rootLogger,
      scheduler: new RunScheduler({
        globalCap: user.settings.concurrency.global,
        perProjectCap: (id) =>
          resolveProjectCap(projectCaps, id, user.settings.concurrency.per_project),
      }),
      runAgent,
      builtIn: new FsSource(deps.builtInDir ?? shippedLibraryDir()),
      git: deps.git,
      reportCapacity: false,
    });
    const watcher = new Watcher(
      {
        store,
        manager,
        logger: rootLogger,
        git: deps.git,
        builtIn: new FsSource(deps.builtInDir ?? shippedLibraryDir()),
        now: () => new Date(),
        capacity: new CapacityTracker(store, rootLogger),
        swept: new Set(),
        polling: new Map(),
      },
      watched,
    );
    await watcher.sweep();
    if (options.once) {
      await watcher.runOnce(controller.signal);
      return;
    }
    let signals = 0;
    const onSignal = (): void => {
      signals += 1;
      if (signals > 1) process.exit(1);
      deps.write("shutting down; send the signal again to exit immediately");
      controller.abort();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
      deps.write(`watching ${watched.length} project(s)`);
      await watcher.run(controller.signal);
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  } finally {
    store.close();
    await lock.release();
  }
}

/** `argonyx watch`: polls every registered project and admits issues as runs. */
export function registerWatch(program: Command, deps: WatchDeps): void {
  program
    .command("watch")
    .description("watch every registered project's issue source and run admitted issues")
    .option("--once", "poll every project once, wait for the runs it started, and exit")
    .action((options: { once?: boolean }) => watch(options, deps));
}
