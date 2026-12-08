import { join } from "node:path";
import { FsSource } from "../../src/definitions/sources.js";
import type { IssueSource } from "../../src/providers/types.js";
import { CapacityTracker } from "../../src/watcher/capacity.js";
import type { WatchedProject } from "../../src/watcher/poll.js";
import type { WatcherDeps } from "../../src/watcher/types.js";
import { Watcher } from "../../src/watcher/watch.js";
import { makeRig, PAUSING, type Rig, type RigOptions } from "../runs/rig.js";

export { PAUSING };

export interface Lines {
  info: string[];
  warn: string[];
}

export interface WatchRig extends Rig {
  deps: WatcherDeps;
  clock: { now: Date; advanceMinutes(n: number): void };
  lines: Lines;
  watched: WatchedProject;
  /** Calls to the wrapped issue source, by method name. */
  calls: Map<string, number>;
  /** Replaces behaviour of issue source methods. */
  override: Partial<Record<keyof IssueSource, (...args: never[]) => unknown>>;
  /** Polls and waits for the runs it started (do not use when a run hangs). */
  poll(): Promise<void>;
  /** Polls without waiting for runs. */
  pollNow(): Promise<void>;
  watcher: Watcher;
}

const ROUTE_FLOW = "routing:\n  default: flow\n";

/** The run rig plus a fake clock, a capturing logger, the wrapped providers, and a `Watcher`. */
export async function makeWatchRig(options: RigOptions = {}): Promise<WatchRig> {
  const rig = await makeRig({
    reportCapacity: false,
    ...options,
    settingsYaml: options.settingsYaml ?? ROUTE_FLOW,
  });
  const clock = {
    now: new Date("2026-03-01T12:00:00.000Z"),
    advanceMinutes(n: number) {
      clock.now = new Date(clock.now.getTime() + n * 60_000);
    },
  };
  const lines: Lines = { info: [], warn: [] };
  const logger = {
    debug() {},
    info: (_o: object, msg?: string) => void lines.info.push(msg ?? ""),
    warn: (_o: object, msg?: string) => void lines.warn.push(msg ?? ""),
    error: (_o: object, msg?: string) => void lines.warn.push(`ERROR ${msg ?? ""}`),
  };
  const calls = new Map<string, number>();
  const override: WatchRig["override"] = {};
  const source = new Proxy(rig.fx.source, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== "function") return value;
      const name = String(prop) as keyof IssueSource;
      return (...args: unknown[]) => {
        calls.set(name, (calls.get(name) ?? 0) + 1);
        const replaced = override[name];
        if (replaced) return (replaced as (...a: unknown[]) => unknown)(...args);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as IssueSource;
  const deps: WatcherDeps = {
    store: rig.store,
    manager: rig.manager,
    logger,
    git: rig.git,
    builtIn: new FsSource(options.builtInDir ?? join(rig.root, "builtin")),
    now: () => clock.now,
    capacity: new CapacityTracker(rig.store, logger),
    swept: new Set(),
    polling: new Map(),
  };
  const watched: WatchedProject = {
    record: rig.project.record,
    repoPath: rig.repo,
    configRepoPath: rig.configRepo,
    userSettings: rig.project.userSettings,
    providers: () => ({ ok: true, issueSource: source, codeHost: rig.project.codeHost }),
  };
  const watcher = new Watcher(deps, [watched]);
  return {
    ...rig,
    deps,
    clock,
    lines,
    watched,
    calls,
    override,
    watcher,
    async pollNow() {
      const { pollProject } = await import("../../src/watcher/poll.js");
      await pollProject(deps, watched);
    },
    async poll() {
      const { pollProject } = await import("../../src/watcher/poll.js");
      await pollProject(deps, watched);
      await rig.manager.whenIdle();
    },
  };
}
