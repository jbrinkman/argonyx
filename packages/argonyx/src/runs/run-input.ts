import type { Store } from "../db/store.js";
import type { IssuePrType, RunInput } from "../engine/types.js";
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

/**
 * The original issue text a run recorded when it rewrote the body (spec 53). Read from the run's
 * own `issue_body_updated` record, never from the tracker comment. The latest such event wins. A
 * run that did not rewrite the body inherits the original of the run before it, so the chain is
 * followed through `previous_run_id` until a record is found.
 */
export function originalOf(store: Store, runId: string): string | undefined {
  const seen = new Set<string>();
  for (let id: string | null = runId; id !== null && !seen.has(id); ) {
    seen.add(id);
    const exported = store.exportRun(id);
    if (!exported) return undefined;
    for (const event of [...exported.events].reverse()) {
      if (event.kind !== "issue_body_updated") continue;
      const hash = (JSON.parse(event.detail ?? "{}") as { original_hash?: string }).original_hash;
      if (hash !== undefined) return store.getPayload(hash);
    }
    id = exported.run.previous_run_id;
  }
  return undefined;
}

/** Both times are ISO-8601 (the store's `at` columns and provider timestamps). */
function after(createdAt: string, since: string): boolean {
  return Date.parse(createdAt) > Date.parse(since);
}

function recognizedIssueType(
  signal: string | undefined,
): Exclude<IssuePrType, "chore"> | undefined {
  switch (signal?.trim().toLowerCase()) {
    case "bug":
    case "fix":
      return "fix";
    case "enhancement":
    case "feature":
      return "feat";
    case "documentation":
    case "docs":
      return "docs";
    default:
      return undefined;
  }
}

function issuePrType(attributes: Issue["attributes"]): IssuePrType {
  const explicit = recognizedIssueType(attributes.type);
  if (explicit !== undefined) return explicit;

  const types = new Set(attributes.labels.map(recognizedIssueType));
  return (["fix", "feat", "docs"] as const).find((type) => types.has(type)) ?? "chore";
}

/**
 * The run's input (spec 13 R9). Untrusted issue text for the agents. Only comments by the issue's
 * author are kept (all are dropped when the author is unknown), the engine's own comments are left
 * out, and with a previous run only comments newer than its finish time are kept. Prior artifacts
 * stay in the store and are not placed here.
 */
export function buildRunInput(
  store: Store,
  project: { record: Pick<ProjectRuntime["record"], "alias"> },
  issue: Issue,
  previousRunId?: string,
): RunInput {
  const previous = previousRunId === undefined ? undefined : previousOf(store, previousRunId);
  const original = previousRunId === undefined ? undefined : originalOf(store, previousRunId);
  const comments = issue.comments
    .filter((c) => issue.author !== undefined && c.author === issue.author)
    .filter((c) => !isEngineComment(c.body))
    .filter((c) => previous?.finishedAt === undefined || after(c.createdAt, previous.finishedAt))
    .map((c) => c.body);
  return {
    issueKey: `${project.record.alias}-${issue.key}`,
    title: issue.title,
    body: issue.body,
    issuePrType: issuePrType(issue.attributes),
    ...(original !== undefined ? { original } : {}),
    comments,
    ...(previous?.input ? { previous: previous.input } : {}),
  };
}
