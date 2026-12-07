import type { Store } from "../db/store.js";
import type { RunInput } from "../engine/types.js";
import type { Issue } from "../providers/types.js";
import { isEngineComment } from "./projection.js";
import type { ProjectRuntime } from "./types.js";

function previousOf(
  store: Store,
  runId: string,
): { input: RunInput["previous"]; finishedAt?: string } | undefined {
  const exported = store.exportRun(runId);
  if (!exported) return undefined;
  const finished = [...exported.events].reverse().find((e) => e.kind === "finished");
  // The step the run ended at: the last step that closed `failed` or `exhausted`.
  const origin = [...exported.steps]
    .reverse()
    .find((s) =>
      s.events.some(
        (e) => e.kind === "finished" && (e.outcome === "failed" || e.outcome === "exhausted"),
      ),
    );
  return {
    input: {
      runId,
      outcome: finished?.outcome ?? exported.state,
      ...(finished?.reason ? { reason: finished.reason } : {}),
      ...(origin ? { originStep: origin.step_key } : {}),
    },
    ...(finished ? { finishedAt: finished.at } : {}),
  };
}

/** Both times are ISO-8601 (the store's `at` columns and provider timestamps). */
function after(createdAt: string, since: string): boolean {
  return Date.parse(createdAt) > Date.parse(since);
}

/**
 * The run's input (spec 13 R9). Untrusted issue text for the agents; the engine's own comments
 * are left out, and with a previous run only comments newer than its finish time are kept. Prior
 * artifacts stay in the store and are not placed here.
 */
export function buildRunInput(
  store: Store,
  project: Pick<ProjectRuntime, "record">,
  issue: Issue,
  previousRunId?: string,
): RunInput {
  const previous = previousRunId === undefined ? undefined : previousOf(store, previousRunId);
  const comments = issue.comments
    .filter((c) => !isEngineComment(c.body))
    .filter((c) => previous?.finishedAt === undefined || after(c.createdAt, previous.finishedAt))
    .map((c) => c.body);
  return {
    issueKey: `${project.record.alias}-${issue.key}`,
    title: issue.title,
    body: issue.body,
    comments,
    ...(previous?.input ? { previous: previous.input } : {}),
  };
}
