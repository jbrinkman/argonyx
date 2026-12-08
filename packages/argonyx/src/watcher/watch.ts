import { errorText } from "../runs/errors.js";
import { type PollResult, pollProject, prepareProject, type WatchedProject } from "./poll.js";
import { addMinutes, effectivePolling, nextBackoff } from "./schedule.js";
import type { WatcherDeps } from "./types.js";

export const TICK_MS = 5000;
export const SHUTDOWN_GRACE_MS = 30_000;

export interface WatcherOptions {
  tickMs?: number;
  shutdownGraceMs?: number;
  /** Waits `ms`, or until `signal` aborts. Default: a real timer. Tests pass a fake clock. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function realSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** The long-running loop (spec 14, "Process"). One loop, one process, round-robin over projects. */
export class Watcher {
  private lastServed = -1;
  private readonly deps: WatcherDeps;
  private readonly projects: readonly WatchedProject[];
  private readonly options: WatcherOptions;

  constructor(
    deps: WatcherDeps,
    projects: readonly WatchedProject[],
    options: WatcherOptions = {},
  ) {
    this.deps = deps;
    this.projects = projects;
    this.options = options;
  }

  /** Closes runs lost to a crash (spec 13). Projects that cannot be prepared are skipped. */
  async sweep(): Promise<void> {
    const runtimes = [];
    for (const project of this.projects) {
      const prepared = await prepareProject(this.deps, project).catch(() => undefined);
      if (prepared?.ok) runtimes.push(prepared.runtime);
    }
    await this.deps.manager.sweep(runtimes);
    // A project that could not be prepared is swept by its first successful poll instead.
    for (const runtime of runtimes) this.deps.swept.add(runtime.record.project_id);
  }

  private isDue(project: WatchedProject): boolean {
    const row = this.deps.store.getPollSchedule(project.record.project_id);
    return row === undefined || row.next_poll_at <= this.deps.now().toISOString();
  }

  private async pollSafely(project: WatchedProject): Promise<PollResult | "error"> {
    try {
      return await pollProject(this.deps, project);
    } catch (error) {
      const id = project.record.project_id;
      this.deps.logger.error(
        { project_id: id },
        `poll of ${project.record.alias} failed unexpectedly: ${errorText(error)}`,
      );
      const previous = this.deps.store.getPollSchedule(id)?.backoff_minutes;
      // The project's own values when a poll once got past its settings, else the user's.
      const { interval, maxBackoff } =
        this.deps.polling.get(id) ?? effectivePolling(project.userSettings, undefined);
      // The first failure waits one interval, each next one doubles, and a stored value from
      // before the interval was raised never goes below it.
      const minutes = Math.min(
        Math.max(nextBackoff(previous, interval, maxBackoff), interval),
        maxBackoff,
      );
      this.deps.store.setPollSchedule({
        project_id: id,
        next_poll_at: addMinutes(this.deps.now(), minutes).toISOString(),
        backoff_minutes: minutes,
      });
      return "error";
    }
  }

  /**
   * One tick: from the project after the last one served, poll each project that is due, once
   * each. Returns the aliases polled, in order.
   */
  async tick(): Promise<string[]> {
    const polled: string[] = [];
    const n = this.projects.length;
    const start = this.lastServed;
    let first: number | undefined;
    for (let step = 1; step <= n; step++) {
      const index = (start + step) % n;
      const project = this.projects[index] as WatchedProject;
      if (!this.isDue(project)) continue;
      first ??= index;
      await this.pollSafely(project);
      polled.push(project.record.alias);
    }
    // The next tick starts after the first project served now, so the project that goes first
    // rotates even when every project is due every time.
    if (first !== undefined) this.lastServed = first;
    return polled;
  }

  /**
   * `--once`: poll every project once, ignoring the schedule, and wait for the runs it started.
   * An aborted `signal` (a lost watch lock) stops further admissions and ends the wait, so the
   * manager shuts down instead of letting runs continue without the lock.
   */
  async runOnce(signal?: AbortSignal): Promise<void> {
    for (const project of this.projects) {
      if (signal?.aborted) break;
      await this.pollSafely(project);
    }
    await Promise.race([this.deps.manager.whenIdle(), aborted(signal)]);
    await this.deps.manager.shutdown(this.options.shutdownGraceMs ?? SHUTDOWN_GRACE_MS);
  }

  /** Ticks until `signal` aborts, then shuts the manager down. */
  async run(signal: AbortSignal): Promise<void> {
    const sleep = this.options.sleep ?? realSleep;
    while (!signal.aborted) {
      await this.tick();
      await sleep(this.options.tickMs ?? TICK_MS, signal);
    }
    await this.deps.manager.shutdown(this.options.shutdownGraceMs ?? SHUTDOWN_GRACE_MS);
  }
}

/** Resolves when `signal` aborts; never resolves without one. Its listener is left to the signal. */
function aborted(signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return new Promise<void>(() => {});
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
}
