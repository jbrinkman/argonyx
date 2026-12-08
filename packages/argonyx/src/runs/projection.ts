import { redact } from "../db/redact.js";
import type { Store } from "../db/store.js";
import type { IssueSource, Marker } from "../providers/types.js";
import { type IntentOutcome, withIntent } from "./intents.js";

/**
 * The canonical action keys (spec 15 D8). The manager and a workflow action that write the same
 * thing use the same key, so the write happens once.
 */
export function markerKey(verb: "set" | "clear", marker: Marker, epoch = 0): string {
  return `marker:${verb}:${marker}${epoch > 0 ? `:${epoch}` : ""}`;
}

export function commentKey(kind: string, ...detail: string[]): string {
  return ["comment", kind, ...detail].join(":");
}

/** The line every comment the engine posts ends with, so recovery can find it. */
export function runLine(runId: string, actionKey: string): string {
  return `argonyx-run: ${runId}/${actionKey}`;
}

/** True when a comment's last line is an `argonyx-run:` line (the engine wrote it). */
export function isEngineComment(body: string): boolean {
  const lines = body.trimEnd().split(/\r?\n/);
  return /^argonyx-run: \S+$/.test(lines[lines.length - 1] ?? "");
}

/**
 * A failed run's origin step as the failure comment shows it: the workflow path and step key
 * (`path (key)`). The manager and the `failure` comment action both use it, so whichever posts
 * first writes the same text. Undefined when the step is unknown; callers fall back to the id.
 */
export function originLabel(
  store: Pick<Store, "exportRun">,
  runId: string,
  stepId: string,
): string | undefined {
  const step = store.exportRun(runId)?.steps.find((s) => s.step_id === stepId);
  return step ? `${step.path} (${step.step_key})` : undefined;
}

interface Base {
  store: Store;
  runId: string;
  source: IssueSource;
  issueKey: string;
}

interface MarkerArgs extends Base {
  marker: Marker;
  /**
   * A marker the manager toggles more than once in a run (`running`, `needs-human` across a
   * pause and resume) uses a new epoch each time, so the earlier `done` intent does not hide it.
   */
  epoch?: number;
}

async function markerIntent(verb: "set" | "clear", a: MarkerArgs): Promise<IntentOutcome<void>> {
  const wantPresent = verb === "set";
  return withIntent<void>(a.store, a.runId, markerKey(verb, a.marker, a.epoch ?? 0), "marker", {
    probe: async () => {
      const issue = await a.source.getIssue(a.issueKey);
      return {
        done: issue !== null && issue.markers.has(a.marker) === wantPresent,
        effectRef: a.marker,
      };
    },
    perform: async () => {
      if (wantPresent) await a.source.setMarker(a.issueKey, a.marker);
      else await a.source.clearMarker(a.issueKey, a.marker);
      return { effectRef: a.marker };
    },
  });
}

export const setMarkerIntent = (a: MarkerArgs) => markerIntent("set", a);
export const clearMarkerIntent = (a: MarkerArgs) => markerIntent("clear", a);

export interface CommentArgs extends Base {
  actionKey: string;
  /** The text without the run line; it is redacted and the run line is appended. */
  body: string;
}

export async function postCommentIntent(a: CommentArgs): Promise<IntentOutcome<void>> {
  const line = runLine(a.runId, a.actionKey);
  return withIntent<void>(a.store, a.runId, a.actionKey, "comment", {
    probe: async () => {
      const found = await a.source.findComment(a.issueKey, line);
      return found ? { done: true, effectRef: found.id } : { done: false };
    },
    perform: async () => {
      const posted = await a.source.postComment(a.issueKey, `${redact(a.body)}\n\n${line}`);
      return { effectRef: posted.id };
    },
  });
}
