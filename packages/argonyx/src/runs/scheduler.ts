export type Acquire =
  | { ok: true }
  | {
      ok: false;
      cap: "global" | "project";
      /** Runs counted against the cap that stopped this one. */
      running: number;
      /** The cap's value. */
      value: number;
      /** The setting that sets it. */
      setting: string;
    };

export interface SchedulerOptions {
  globalCap: number;
  /** A project's cap; a project may lower it but never raise it above the global cap. */
  perProjectCap(projectId: string): number;
}

/**
 * Answers one question: is there room for another running run. It counts runs in the `running`
 * state in this process; a paused run holds no slot. Admission order is the watcher's job.
 */
export class RunScheduler {
  private readonly options: SchedulerOptions;
  private readonly perProject = new Map<string, number>();
  private total = 0;

  constructor(options: SchedulerOptions) {
    this.options = options;
  }

  tryAcquire(projectId: string): Acquire {
    const { globalCap } = this.options;
    if (this.total >= globalCap) {
      return {
        ok: false,
        cap: "global",
        running: this.total,
        value: globalCap,
        setting: "concurrency.global in the user settings.yaml",
      };
    }
    const projectCap = Math.min(this.options.perProjectCap(projectId), globalCap);
    const mine = this.perProject.get(projectId) ?? 0;
    if (mine >= projectCap) {
      return {
        ok: false,
        cap: "project",
        running: mine,
        value: projectCap,
        setting:
          "concurrency.per_project in the user settings.yaml, or concurrency.per_project in the project's .argonyx/settings.yaml (which may only lower it)",
      };
    }
    this.total += 1;
    this.perProject.set(projectId, mine + 1);
    return { ok: true };
  }

  release(projectId: string): void {
    const mine = this.perProject.get(projectId) ?? 0;
    if (mine === 0) return;
    this.perProject.set(projectId, mine - 1);
    this.total -= 1;
  }

  running(projectId?: string): number {
    return projectId === undefined ? this.total : (this.perProject.get(projectId) ?? 0);
  }
}
