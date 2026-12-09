import { join } from "node:path";
import { runAgent } from "@argonyx/subagents";
import type { Command } from "commander";
import { nodeExec } from "../config/exec.js";
import { loadLibrary } from "../config/library.js";
import { configFolderInsideRepo, configInsideRepoMessage } from "../config/placement.js";
import { readProjectSettings } from "../config/project-settings-reader.js";
import { resolveProjectProviders } from "../config/providers.js";
import { readPathsFile, readProjectList } from "../config/registry.js";
import { fileHashLine, settingsRecordText, updateNotice } from "../config/startup.js";
import { loadUserSettings } from "../config/user-settings.js";
import { openStore } from "../db/open.js";
import type { Store } from "../db/store.js";
import { FsSource } from "../definitions/sources.js";
import type { Git } from "../git/types.js";
import { childLogger, rootLogger } from "../logger.js";
import { dataDir, dbPath, type PathEnv, pathsFile } from "../paths.js";
import { registerBuiltinProviders } from "../providers/builtin.js";
import type { ExecFn } from "../providers/registry.js";
import { RunManager } from "../runs/manager.js";
import { RunScheduler } from "../runs/scheduler.js";
import { CapacityTracker } from "../watcher/capacity.js";
import { resolveProjectCap, updateProjectCap } from "../watcher/caps.js";
import { acquireWatchLock } from "../watcher/lock.js";
import type { WatchedProject } from "../watcher/poll.js";
import { Watcher } from "../watcher/watch.js";
import { requireConfigFolder, shippedLibraryDir } from "./config-folder.js";

export interface WatchDeps {
  write: (line: string) => void;
  pathEnv?: PathEnv;
  git: Git;
  exec?: ExecFn;
  openStore?: () => Store;
  builtInDir?: string;
}

function fail(deps: WatchDeps, message: string): void {
  deps.write(`error: ${message}`);
  process.exitCode = 1;
}

async function watch(options: { once?: boolean }, deps: WatchDeps): Promise<void> {
  const env = deps.pathEnv;
  registerBuiltinProviders();
  const configDir = requireConfigFolder(deps);
  if (configDir === undefined) return;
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
  // The lock comes first: nothing is read while an `update` could still be writing the folder.
  try {
    const { projects: records, errors } = await readProjectList(configDir);
    if (errors.length > 0) return fail(deps, errors.join("; "));
    const paths = await readPathsFile(pathsFile(env));
    if (paths.errors.length > 0) return fail(deps, paths.errors.join("; "));
    const inside = configFolderInsideRepo(
      configDir,
      records.map((r) => paths.projects[r.project_id]?.path ?? ""),
    );
    if (inside !== undefined) return fail(deps, configInsideRepoMessage(configDir, inside));
    // Everything an operator edits is read here, once. A change applies after a restart.
    const user = await loadUserSettings(configDir);
    if (user.errors.length > 0) return fail(deps, user.errors.join("; "));
    for (const warning of user.warnings) deps.write(`warning: ${warning}`);
    deps.write(fileHashLine(join(configDir, "settings.yaml"), user.text));
    const builtIn = new FsSource(deps.builtInDir ?? shippedLibraryDir());
    const loadedProjects = new Map<
      string,
      Pick<WatchedProject, "settings" | "settingsRecord" | "library">
    >();
    for (const record of records) {
      const settings = await readProjectSettings({ configDir, alias: record.alias });
      for (const warning of settings.warnings) deps.write(`warning: ${record.alias}: ${warning}`);
      if (settings.ok) {
        deps.write(
          fileHashLine(join(configDir, "projects", record.alias, "settings.yaml"), settings.text),
        );
      }
      loadedProjects.set(record.project_id, {
        settings,
        settingsRecord: settingsRecordText({
          userText: user.text,
          alias: record.alias,
          projectText: settings.ok ? settings.text : "",
        }),
        library: await loadLibrary({ configDir, alias: record.alias, builtIn }),
      });
    }
    const notice = await updateNotice({ configDir, builtIn });
    if (notice !== undefined) deps.write(notice);

    const store = (deps.openStore ?? (() => openStore(dbPath(env))))();
    try {
      const projectCaps = new Map<string, number>();
      const watched: WatchedProject[] = records.map((record) => ({
        record,
        repoPath: paths.projects[record.project_id]?.path ?? "",
        userSettings: user.settings,
        ...(loadedProjects.get(record.project_id) as NonNullable<
          ReturnType<typeof loadedProjects.get>
        >),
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
        git: deps.git,
        reportCapacity: false,
      });
      const watcher = new Watcher(
        {
          store,
          manager,
          logger: rootLogger,
          git: deps.git,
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
    }
  } finally {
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
