import { isProviderError, type ProviderError } from "../providers/errors.js";
import type { Issue, MarkerEvent } from "../providers/types.js";
import type { ProjectRuntime } from "../runs/types.js";
import type { WatcherDeps } from "./types.js";

function latest(
  events: readonly MarkerEvent[],
  marker: MarkerEvent["marker"],
): MarkerEvent | undefined {
  return events.filter((e) => e.marker === marker && e.change === "removed").at(-1);
}

/**
 * Applies human actions to the project's running and paused runs (spec 14, "Reconcile active
 * runs"). The runs come from the store and each issue is read fresh, because a human who removes
 * both markers drops the issue from `listAdmittable`. A provider error is not caught here: it
 * reaches the project's backoff handler, so a rate-limited provider is not read again every tick.
 */
export async function reconcileRuns(deps: WatcherDeps, project: ProjectRuntime): Promise<void> {
  const { store, manager } = deps;
  const projectId = project.record.project_id;
  const runs = [
    ...store.listRunsByState("paused", projectId),
    ...store.listRunsByState("running", projectId),
  ];
  for (const run of runs) {
    // A provider failure propagates to pollProject, which applies the project's backoff.
    const issue: Issue | null = await project.issueSource.getIssue(run.issue_ref);
    const state = store.getRunState(run.run_id);
    if (issue === null || issue.state === "closed") {
      await manager.cancel(run.run_id, "issue_closed");
      continue;
    }
    const trigger = issue.markers.has("trigger");
    if (state === "running") {
      if (!trigger) {
        // The actor is metadata. A failed history read must not keep a run going that a human
        // stopped: cancel with an unknown actor, then let the error reach the backoff handler.
        let events: readonly MarkerEvent[] = [];
        let historyError: ProviderError | undefined;
        try {
          events = await project.issueSource.markerEvents(run.issue_ref, run.at);
        } catch (error) {
          if (!isProviderError(error)) throw error;
          historyError = error;
        }
        const removal = latest(events, "trigger");
        const actor = removal?.actor;
        await recordAction(deps, projectId, run.issue_ref, "trigger", actor, "cancel", removal?.at);
        await manager.cancel(run.run_id, "trigger_removed", actor);
        if (historyError) throw historyError;
      }
      continue;
    }
    if (state !== "paused") continue;
    const needsHuman = issue.markers.has("needs-human");
    if (trigger && needsHuman) continue;
    const since = store.runStateAt(run.run_id) ?? run.at;
    const events = await project.issueSource.markerEvents(run.issue_ref, since);
    if (trigger) {
      const removal = latest(events, "needs-human");
      if (removal === undefined) {
        // No recorded removal: the marker may never have been set, or the provider lags. Absence
        // alone is not a human decision, so wait for the next poll.
        deps.logger.info(
          { project_id: projectId, issue: run.issue_ref },
          `issue #${run.issue_ref}: paused run has no needs-human marker and no recorded removal, waiting`,
        );
        continue;
      }
      const actor = removal.actor;
      await recordAction(
        deps,
        projectId,
        run.issue_ref,
        "needs-human",
        actor,
        "approve",
        removal.at,
      );
      const result = await manager.resume(project, run.run_id, {
        kind: "approved",
        ...(actor !== undefined ? { actor } : {}),
      });
      noteResume(deps, projectId, run.issue_ref, result);
    } else {
      const removal = latest(events, "trigger") ?? latest(events, "needs-human");
      const actor = removal?.actor;
      await recordAction(deps, projectId, run.issue_ref, "trigger", actor, "reject", removal?.at);
      const result = await manager.resume(project, run.run_id, {
        kind: "rejected",
        ...(actor !== undefined ? { actor } : {}),
      });
      noteResume(deps, projectId, run.issue_ref, result);
    }
  }
}

function noteResume(
  deps: WatcherDeps,
  projectId: string,
  issueRef: string,
  result: Awaited<ReturnType<WatcherDeps["manager"]["resume"]>>,
): void {
  if (result.ok) return;
  if (result.reason === "no_capacity" && result.limit) {
    deps.capacity.refused(projectId, result.limit, [issueRef]);
    return;
  }
  deps.logger.warn(
    { project_id: projectId, issue: issueRef },
    `could not resume the run for issue #${issueRef}: ${result.reason}${result.detail ? ` (${result.detail})` : ""}`,
  );
}

async function recordAction(
  deps: WatcherDeps,
  projectId: string,
  issueRef: string,
  marker: string,
  actor: string | undefined,
  action: "approve" | "reject" | "cancel",
  /** The provider's own time for the marker removal, when it reports one. */
  markerAt?: string,
): Promise<void> {
  deps.store.recordProviderEvent({
    projectId,
    issueRef,
    kind: "marker_changed",
    marker,
    ...(actor !== undefined ? { actor } : {}),
    detail: { action, ...(markerAt !== undefined ? { marker_at: markerAt } : {}) },
  });
  deps.logger.info(
    { project_id: projectId, issue: issueRef },
    `issue #${issueRef}: ${action}${actor ? ` by ${actor}` : ""} (marker ${marker} removed)`,
  );
}
