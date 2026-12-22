import { join } from "node:path";
import { runAgent } from "@argonyx/subagents";
import { nodeExec } from "../config/exec.js";
import { loadLibrary } from "../config/library.js";
import { configFolderInsideRepo, configInsideRepoMessage } from "../config/placement.js";
import { readProjectSettings } from "../config/project-settings-reader.js";
import { resolveProjectProviders } from "../config/providers.js";
import { readProjectList } from "../config/registry.js";
import { fileHashLine, settingsRecordText, updateNotice } from "../config/startup.js";
import { loadUserSettings } from "../config/user-settings.js";
import { openStore } from "../db/open.js";
import type { Store } from "../db/store.js";
import { FsSource } from "../definitions/sources.js";
import type { Git } from "../git/types.js";
import type { Logger } from "../logger.js";
import { dataDir, dbPath, type PathEnv, resolveConfigFolder } from "../paths.js";
import { registerBuiltinProviders } from "../providers/builtin.js";
import type { ExecFn } from "../providers/registry.js";
import { RunManager } from "../runs/manager.js";
import { RunScheduler } from "../runs/scheduler.js";
import { CapacityTracker } from "../watcher/capacity.js";
import { resolveProjectCap, updateProjectCap } from "../watcher/caps.js";
import { acquireWatchLock } from "../watcher/lock.js";
import type { WatchedProject } from "../watcher/poll.js";
import { Watcher } from "../watcher/watch.js";
import type { Machine } from "./machine.js";

/** Why `watch` stopped before it watched, or lost its lock. Each reason has its own message. */
export type WatchRefusal =
  | "no_config_folder"
  | "lock_held"
  | "invalid_projects"
  | "config_inside_repo"
  | "invalid_settings"
  | "lock_lost";

/**
 * How a watch ended. `lock_lost` is also announced as a `CoreNotice` when it happens, so a client
 * that prints notices must not print it a second time.
 */
export type WatchOutcome = { ok: true } | { ok: false; reason: WatchRefusal; message: string };

export type CoreNoticeLevel = "info" | "warning" | "error";

export type CoreNoticeCode =
  | "settings_warning"
  | "settings_loaded"
  | "project_settings_warning"
  | "project_settings_loaded"
  | "update_notice"
  | "lock_lost"
  /** The watcher is about to run its loop. Only non-`once` watches emit it, and clients start handling signals here. */
  | "watching";

/** Something core has to say. The text carries no prefix; a client adds `error:` or `warning:`. */
export interface CoreNotice {
  level: CoreNoticeLevel;
  code: CoreNoticeCode;
  message: string;
}

export interface WatchOptions {
  once?: boolean;
}

/** Everything core needs from its client. Nothing here is read from the machine by core itself. */
export interface CoreOptions {
  /** The path inputs: environment, platform and home. */
  pathEnv: PathEnv;
  /** The one `Git` every run uses. */
  git: Git;
  /** The machine view runs use: environment, platform, scratch directory, process runner. */
  machine: Machine;
  /** The process logger. */
  logger: Logger;
  /** The built-in library the update notice compares with. */
  builtInDir: string;
  exec?: ExecFn;
  /** Opens the audit store. Defaults to the store at the data directory's path. */
  openStore?: () => Store;
}

export interface Core {
  /**
   * Polls every registered project and admits issues as runs. Writes nothing itself: everything
   * it has to say goes to `notices`. Stops when `signal` aborts, or after one pass with `once`.
   */
  watch(
    options: WatchOptions,
    signal: AbortSignal,
    notices: (notice: CoreNotice) => void,
  ): Promise<WatchOutcome>;
}

export function createCore(options: CoreOptions): Core {
  return {
    watch: (watchOptions, signal, notices) => watch(options, watchOptions, signal, notices),
  };
}

function refused(reason: WatchRefusal, message: string): WatchOutcome {
  return { ok: false, reason, message };
}

async function watch(
  deps: CoreOptions,
  options: WatchOptions,
  signal: AbortSignal,
  notices: (notice: CoreNotice) => void,
): Promise<WatchOutcome> {
  registerBuiltinProviders();
  const found = resolveConfigFolder(deps.pathEnv);
  if (!found.ok) return refused("no_config_folder", found.error);
  const configDir = found.dir;

  // Core stops its own work when the caller's signal aborts, or when the lock is lost.
  const controller = new AbortController();
  const relay = (): void => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", relay, { once: true });

  const lost: { message?: string } = {};
  try {
    const lock = await acquireWatchLock(dataDir(deps.pathEnv), {
      // A watcher that lost its lock must stop: another one may be running now. Aborting runs the
      // normal shutdown, which closes the store and releases what is left.
      onCompromised: (error) => {
        lost.message = `lost the watch lock (${error.message}); shutting down`;
        notices({ level: "error", code: "lock_lost", message: lost.message });
        controller.abort();
      },
    });
    if (!lock.ok) return refused("lock_held", lock.message);
    // The lock comes first: nothing is read while an `update` could still be writing the folder.
    let outcome: WatchOutcome;
    try {
      outcome = await watchLocked(deps, configDir, options, controller.signal, notices);
    } finally {
      await lock.release();
    }
    if (outcome.ok && lost.message !== undefined) {
      return refused("lock_lost", lost.message);
    }
    return outcome;
  } finally {
    signal.removeEventListener("abort", relay);
  }
}

async function watchLocked(
  deps: CoreOptions,
  configDir: string,
  options: WatchOptions,
  signal: AbortSignal,
  notices: (notice: CoreNotice) => void,
): Promise<WatchOutcome> {
  const env = deps.pathEnv;
  const { projects: records, errors } = await readProjectList(configDir);
  if (errors.length > 0) return refused("invalid_projects", errors.join("; "));
  const inside = configFolderInsideRepo(
    configDir,
    records.map((r) => r.path),
  );
  if (inside !== undefined)
    return refused("config_inside_repo", configInsideRepoMessage(configDir, inside));
  // Everything an operator edits is read here, once. A change applies after a restart.
  const user = await loadUserSettings(configDir);
  if (user.errors.length > 0) return refused("invalid_settings", user.errors.join("; "));
  for (const warning of user.warnings) {
    notices({ level: "warning", code: "settings_warning", message: warning });
  }
  notices({
    level: "info",
    code: "settings_loaded",
    message: fileHashLine(join(configDir, "settings.yaml"), user.text),
  });
  const builtIn = new FsSource(deps.builtInDir);
  const projectCaps = new Map<string, number>();
  const watched: WatchedProject[] = [];
  for (const record of records) {
    const settings = await readProjectSettings({ configDir, alias: record.alias });
    for (const warning of settings.warnings) {
      notices({
        level: "warning",
        code: "project_settings_warning",
        message: `${record.alias}: ${warning}`,
      });
    }
    if (settings.ok) {
      notices({
        level: "info",
        code: "project_settings_loaded",
        message: fileHashLine(
          join(configDir, "projects", record.alias, "settings.yaml"),
          settings.text,
        ),
      });
    }
    watched.push({
      record,
      repoPath: record.path,
      userSettings: user.settings,
      settings,
      settingsRecord: settingsRecordText({
        userText: user.text,
        alias: record.alias,
        projectText: settings.ok ? settings.text : "",
      }),
      library: await loadLibrary({ configDir, alias: record.alias, builtIn }),
      providers: (projectSettings) => {
        const cap = projectSettings.concurrency?.per_project;
        updateProjectCap(projectCaps, record.project_id, cap);
        const resolved = resolveProjectProviders(record, projectSettings, {
          dataDir: dataDir(env),
          logger: deps.logger.child({ project_id: record.project_id }),
          exec: deps.exec ?? nodeExec({ env: env.env }),
          git: deps.git,
        });
        return resolved.ok ? { ok: true, ...resolved.value } : resolved;
      },
    });
  }
  const notice = await updateNotice({ configDir, builtIn });
  if (notice !== undefined) notices({ level: "info", code: "update_notice", message: notice });

  const store = (deps.openStore ?? (() => openStore(dbPath(env))))();
  try {
    const manager = new RunManager({
      store,
      logger: deps.logger,
      machine: deps.machine,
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
        logger: deps.logger,
        git: deps.git,
        now: () => new Date(),
        capacity: new CapacityTracker(store, deps.logger),
        swept: new Set(),
        polling: new Map(),
      },
      watched,
    );
    await watcher.sweep();
    if (options.once) {
      await watcher.runOnce(signal);
      return { ok: true };
    }
    notices({
      level: "info",
      code: "watching",
      message: `watching ${watched.length} project(s)`,
    });
    await watcher.run(signal);
    return { ok: true };
  } finally {
    store.close();
  }
}
