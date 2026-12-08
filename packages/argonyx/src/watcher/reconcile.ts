import { isProviderError } from "../providers/errors.js";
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
 * both markers drops the issue from `listAdmittable`.
 */
export async function reconcileRuns(deps: WatcherDeps, project: ProjectRuntime): Promise<void> {
  const { store, manager, logger } = deps;
  const projectId = project.record.project_id;
  const runs = [
    ...store.listRunsByState("paused", projectId),
    ...store.listRunsByState("running", projectId),
  ];
  for (const run of runs) {
    let issue: Issue | null;
    try {
      issue = await project.issueSource.getIssue(run.issue_ref);
    } catch (error) {
      if (!isProviderError(error)) throw error;
      logger.warn(
        { project_id: projectId, run_id: run.run_id },
        `could not read issue #${run.issue_ref}: ${error.message}`,
      );
      continue;
    }
    const state = store.getRunState(run.run_id);
    if (issue === null || issue.state === "closed") {
      await manager.cancel(run.run_id, "issue_closed");
      continue;
    }
    const trigger = issue.markers.has("trigger");
    if (state === "running") {
      if (!trigger) {
        const events = await project.issueSource.markerEvents(run.issue_ref, run.at);
        const actor = latest(events, "trigger")?.actor;
        await recordAction(deps, projectId, run.issue_ref, "trigger", actor, "cancel");
        await manager.cancel(run.run_id, "trigger_removed", actor);
      }
      continue;
    }
    if (state !== "paused") continue;
    const needsHuman = issue.markers.has("needs-human");
    if (trigger && needsHuman) continue;
    const since = store.runStateAt(run.run_id) ?? run.at;
    const events = await project.issueSource.markerEvents(run.issue_ref, since);
    if (trigger) {
      const actor = latest(events, "needs-human")?.actor;
      await recordAction(deps, projectId, run.issue_ref, "needs-human", actor, "approve");
      const result = await manager.resume(project, run.run_id, {
        kind: "approved",
        ...(actor !== undefined ? { actor } : {}),
      });
      noteResume(deps, projectId, run.issue_ref, result);
    } else {
      const actor = (latest(events, "trigger") ?? latest(events, "needs-human"))?.actor;
      await recordAction(deps, projectId, run.issue_ref, "trigger", actor, "reject");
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
): Promise<void> {
  deps.store.recordProviderEvent({
    projectId,
    issueRef,
    kind: "marker_changed",
    marker,
    ...(actor !== undefined ? { actor } : {}),
    detail: { action },
  });
  deps.logger.info(
    { project_id: projectId, issue: issueRef },
    `issue #${issueRef}: ${action}${actor ? ` by ${actor}` : ""} (marker ${marker} removed)`,
  );
}
