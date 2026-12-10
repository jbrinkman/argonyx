import { PROJECT_SETTINGS_FILE } from "../config/project-settings.js";
/** Which settings file supplied a cap. */
export type CapSource = "user_settings" | "project_settings";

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
      /** Whose settings supplied the cap that stopped this run. */
      source: CapSource;
    };

export interface SchedulerOptions {
  globalCap: number;
  /**
   * A project's cap; a project may lower it but never raise it above the global cap. A bare
   * number is the user's setting; the object form says the project's own settings lowered it.
   */
  perProjectCap(projectId: string): number | { value: number; source: CapSource };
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
        source: "user_settings",
      };
    }
    const configured = this.options.perProjectCap(projectId);
    const { value, source } =
      typeof configured === "number"
        ? { value: configured, source: "user_settings" as const }
        : configured;
    const projectCap = Math.min(value, globalCap);
    const mine = this.perProject.get(projectId) ?? 0;
    if (mine >= projectCap) {
      return {
        ok: false,
        cap: "project",
        running: mine,
        value: projectCap,
        setting:
          source === "project_settings"
            ? `concurrency.per_project in the project's ${PROJECT_SETTINGS_FILE} (a project may only lower the user's value)`
            : `concurrency.per_project in the user settings.yaml, or concurrency.per_project in the project's ${PROJECT_SETTINGS_FILE} (which may only lower it)`,
        // A cap lowered by the global cap is the user's setting whoever asked for more.
        source: projectCap < value ? "user_settings" : source,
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
