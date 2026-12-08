import type { Issue, IssueSummary } from "../providers/types.js";
import type { CapacityLimit } from "../runs/manager.js";
import type { ProjectRuntime } from "../runs/types.js";
import { checkDependencies } from "./dependencies.js";
import { checkEligibility } from "./eligibility.js";
import { admissionNotice, noticeStillCurrent } from "./notices.js";
import { chooseRoute, workflowExists } from "./routing.js";
import { effectivePolling, isDue, waitingAfterCheck } from "./schedule.js";
import type { WatcherDeps } from "./types.js";

function stamp(issue: Issue): string {
  return issue.triggerAppliedAt ?? issue.createdAt;
}

/** Admits the project's eligible candidates, oldest trigger first (spec 14, D4 to D6, D10, D11). */
export async function admitCandidates(
  deps: WatcherDeps,
  project: ProjectRuntime,
  candidates: readonly IssueSummary[],
  ref: string,
): Promise<void> {
  const { store, manager, logger, now } = deps;
  const projectId = project.record.project_id;
  const source = project.issueSource;
  const { interval, maxBackoff } = effectivePolling(
    project.userSettings,
    project.projectSettings.settings,
  );
  const nowDate = now();

  // Waiting rows of issues that no longer have the trigger are cleared.
  const present = new Set(candidates.map((c) => c.key));
  for (const row of store.waitingIssues(projectId)) {
    if (!present.has(row.issue_ref)) store.clearWaitingIssue(projectId, row.issue_ref);
  }

  const due: Array<{ summary: IssueSummary; previousRunId?: string }> = [];
  for (const summary of candidates) {
    if (!summary.markers.has("trigger")) continue;
    if (store.findActiveRun(projectId, summary.key)) continue;
    if (noticeStillCurrent(store, projectId, summary.key, summary.updatedAt)) continue;
    if (!isDue(store.getWaitingIssue(projectId, summary.key), summary.updatedAt, nowDate)) continue;
    const eligibility = await checkEligibility({
      store,
      source,
      logger,
      projectId,
      summary,
      maxConsecutiveInterruptions: project.userSettings.max_consecutive_interruptions,
    });
    if (!eligibility.eligible) continue;
    due.push({
      summary,
      ...(eligibility.previousRunId !== undefined
        ? { previousRunId: eligibility.previousRunId }
        : {}),
    });
  }

  // The fresh read is the body the run receives.
  const fresh: Array<{ issue: Issue; previousRunId?: string }> = [];
  for (const entry of due) {
    const issue = await source.getIssue(entry.summary.key);
    // The poll list can be stale: the trigger may have been removed since it was read.
    if (issue === null || issue.state === "closed" || !issue.markers.has("trigger")) {
      store.clearWaitingIssue(projectId, entry.summary.key);
      continue;
    }
    fresh.push({
      issue,
      ...(entry.previousRunId !== undefined ? { previousRunId: entry.previousRunId } : {}),
    });
  }
  fresh.sort((a, b) => stamp(a.issue).localeCompare(stamp(b.issue)));
  if (fresh.length === 0) return;

  const verdicts = await checkDependencies({
    store,
    source,
    logger,
    projectId,
    issues: fresh.map((f) => f.issue),
  });

  let limit: CapacityLimit | undefined;
  const waitingForCapacity: string[] = [];
  try {
    for (const { issue, previousRunId } of fresh) {
      const verdict = verdicts.get(issue.key) ?? { kind: "admit" as const };
      if (verdict.kind === "bad") {
        store.clearWaitingIssue(projectId, issue.key);
        await admissionNotice({
          store,
          source,
          logger,
          projectId,
          issue,
          reason: "bad_dependency",
          detail: verdict.detail,
        });
        continue;
      }
      if (verdict.kind === "retry" || verdict.kind === "waiting") {
        const previous = store.getWaitingIssue(projectId, issue.key);
        const row = waitingAfterCheck(previous, {
          projectId,
          issueRef: issue.key,
          updatedAt: issue.updatedAt,
          now: nowDate,
          base: interval,
          max: maxBackoff,
        });
        store.setWaitingIssue(row);
        if (verdict.kind === "waiting")
          recordBlocked(deps, projectId, issue.key, verdict.open, row.next_check_at);
        continue;
      }

      const route = chooseRoute(issue.attributes, project.projectSettings.settings.routing);
      const lookup = await workflowExists({
        git: deps.git,
        repoPath: project.repoPath,
        ref,
        configRepoPath: project.configRepoPath,
        builtIn: deps.builtIn,
        name: route.workflow,
      });
      if (!lookup.ok) {
        // Unknown, not missing: say nothing to the issue and look again on the next poll.
        logger.warn(
          { project_id: projectId, issue: issue.key },
          `workflow "${route.workflow}" for issue #${issue.key} could not be read: ${lookup.error.split("\n")[0]}`,
        );
        continue;
      }
      if (!lookup.exists) {
        store.clearWaitingIssue(projectId, issue.key);
        await admissionNotice({
          store,
          source,
          logger,
          projectId,
          issue,
          reason: "missing_workflow",
          detail: `Routing chose the workflow "${route.workflow}" (${route.rule}), but no layer has it.`,
        });
        continue;
      }

      if (limit) {
        // A cap already refused an earlier issue this poll; this one waits for capacity too.
        waitingForCapacity.push(issue.key);
        continue;
      }
      const result = await manager.start(project, {
        issue,
        workflowName: route.workflow,
        routeRule: route.rule,
        ...(previousRunId !== undefined ? { previousRunId } : {}),
        resolvedBy: "poll",
      });
      if (result.ok) {
        store.clearWaitingIssue(projectId, issue.key);
        deps.capacity.started(projectId, issue.key);
        continue;
      }
      if (result.reason === "active_run_exists") continue;
      if (result.reason === "no_capacity" && result.limit) {
        // The rest of the issues still get their dependency and routing handling; only the
        // start is skipped. The cap is reported once, after the loop, with who is waiting.
        limit = result.limit;
        waitingForCapacity.push(issue.key);
        continue;
      }
      logger.warn(
        { project_id: projectId, issue: issue.key },
        `issue #${issue.key} was not started: ${result.reason}${result.detail ? ` (${result.detail})` : ""}`,
      );
      store.recordProviderEvent({
        projectId,
        issueRef: issue.key,
        kind: "admission_failed",
        detail: { reason: result.reason, message: result.detail ?? "" },
      });
    }
  } finally {
    // Reported even when a later issue's handling throws: the watcher turns off the manager's own
    // capacity reporting, so this is the only record of the refusal.
    if (limit) deps.capacity.refused(projectId, limit, waitingForCapacity);
  }
}

/** One `blocked` event and one INFO line per change of the open-dependency set. */
function recordBlocked(
  deps: WatcherDeps,
  projectId: string,
  issueKey: string,
  open: readonly string[],
  nextCheckAt: string,
): void {
  const sorted = [...open].sort();
  const last = deps.store.providerEvents(projectId, { issueRef: issueKey, kind: "blocked" }).at(-1);
  const previous = last?.detail
    ? ((JSON.parse(last.detail) as { open?: string[] }).open ?? [])
    : undefined;
  if (previous !== undefined && previous.join(",") === sorted.join(",")) return;
  deps.store.recordProviderEvent({
    projectId,
    issueRef: issueKey,
    kind: "blocked",
    detail: { open: sorted, next_check_at: nextCheckAt },
  });
  deps.logger.info(
    { project_id: projectId, issue: issueKey },
    `issue #${issueKey} is waiting for ${sorted.map((k) => `#${k}`).join(", ")}; next check at ${nextCheckAt}`,
  );
}
