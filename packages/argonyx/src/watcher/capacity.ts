import type { Store } from "../db/store.js";
import { formatLimitNotice, type LimitNotice } from "../engine/notices.js";
import type { CapacityLimit } from "../runs/manager.js";
import type { StructuredLogger } from "./types.js";

interface ProjectState {
  limited: boolean;
  refusedThisPoll: boolean;
  started: string[];
}

/**
 * Makes a concurrency cap visible without spamming (spec 14, "Capacity visibility"). A cap wait
 * writes nothing to the tracker. On the transition into the limited state for a project it logs
 * one WARN and records one limit event; on the transition out it logs one INFO.
 */
export class CapacityTracker {
  private readonly states = new Map<string, ProjectState>();

  private readonly store: Store;
  private readonly logger: StructuredLogger;

  constructor(store: Store, logger: StructuredLogger) {
    this.store = store;
    this.logger = logger;
  }

  private state(projectId: string): ProjectState {
    let s = this.states.get(projectId);
    if (!s) {
      s = { limited: false, refusedThisPoll: false, started: [] };
      this.states.set(projectId, s);
    }
    return s;
  }

  beginPoll(projectId: string): void {
    const s = this.state(projectId);
    s.refusedThisPoll = false;
    s.started = [];
  }

  started(projectId: string, issueKey: string): void {
    this.state(projectId).started.push(issueKey);
  }

  /** A cap refused a start or resume; `waiting` are the issue keys that wait for a slot. */
  refused(projectId: string, limit: CapacityLimit, waiting: readonly string[]): void {
    const s = this.state(projectId);
    s.refusedThisPoll = true;
    if (s.limited) return;
    s.limited = true;
    const key = limit.cap === "global" ? "concurrency_global" : "concurrency_per_project";
    const notice: LimitNotice = {
      key,
      scope: `project ${projectId}; waiting for capacity: ${waiting.map((w) => `#${w}`).join(", ")}`,
      value: limit.value,
      source: "user_settings",
      locator: limit.setting,
      effect: `${limit.running} of ${limit.value} runs are active. The waiting issues start on a later poll once a run finishes or pauses. Nothing is written to the tracker.`,
      adjust: [],
    };
    const text = formatLimitNotice(notice);
    this.store.recordLimitEvent({
      projectId,
      limitKey: key,
      scope: notice.scope,
      value: String(limit.value),
      source: notice.source,
      locator: limit.setting,
      consequence: "issues wait for a free slot",
      notice: text,
    });
    this.logger.warn({ project_id: projectId }, text);
  }

  /** Ends a poll: a project that was limited and was not refused this time has recovered. */
  endPoll(projectId: string): void {
    const s = this.state(projectId);
    if (!s.limited || s.refusedThisPoll) return;
    s.limited = false;
    const started =
      s.started.length > 0 ? `; started ${s.started.map((k) => `#${k}`).join(", ")}` : "";
    this.logger.info(
      { project_id: projectId },
      `capacity is available again for project ${projectId}${started}`,
    );
  }
}
