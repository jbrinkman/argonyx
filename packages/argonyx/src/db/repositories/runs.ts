import type {
  EvalStatus,
  RunDefinitionRow,
  RunEventKind,
  RunOutcome,
  RunRow,
  RunState,
  SourceLayer,
} from "../types.js";
import { type Ctx, jsonOpt, newId, redactOpt } from "./shared.js";

export interface CreateRunInput {
  runId?: string;
  projectId: string;
  issueProvider: string;
  issueRef: string;
  workflow: string;
  previousRunId?: string;
  routeRule?: string;
  bodyHash?: string;
  profileSnapshotHash?: string;
  libraryCommitSha?: string;
  /** The hash of the settings payload that applied to the run (vibe-arg-18 D10). */
  settingsHash?: string;
  definitionCommitSha?: string;
  branch?: string;
  worktreePath?: string;
}

export type CreateRunResult =
  | { ok: true; runId: string; runSeq: number }
  | { ok: false; reason: "active_run_exists"; activeRunId: string };

export interface RunEventInput {
  runId: string;
  kind: RunEventKind;
  /** Required for `finished` (a RunOutcome) and `verdict` (a RunVerdict). */
  outcome?: string;
  reason?: string;
  actor?: string;
  punchOut?: string;
  detail?: unknown;
}

export interface RunDefinitionInput {
  kind: string;
  name: string;
  sourceLayer: SourceLayer;
  contentHash: string;
  statusHash: string;
  evalStatus: EvalStatus;
}

const STATE_KINDS = "('started','paused','resumed','finished')";
const TERMINAL: readonly string[] = ["success", "failed", "cancelled", "interrupted"];

export function runsRepo(ctx: Ctx) {
  const { db } = ctx;

  function getRun(runId: string): RunRow | undefined {
    return db.get<RunRow>("SELECT * FROM runs WHERE run_id = :runId", { runId });
  }

  function getRunState(runId: string): RunState | undefined {
    const latest = db.get<{ kind: RunEventKind; outcome: string | null }>(
      `SELECT kind, outcome FROM run_events WHERE run_id = :runId AND kind IN ${STATE_KINDS}
       ORDER BY rowid DESC LIMIT 1`,
      { runId },
    );
    if (!latest) return undefined;
    if (latest.kind === "finished") return latest.outcome as RunOutcome;
    return latest.kind === "paused" ? "paused" : "running";
  }

  /** When the run's latest state event (started, resumed, paused, finished) was recorded. */
  function runStateAt(runId: string): string | undefined {
    return db.get<{ at: string }>(
      `SELECT at FROM run_events WHERE run_id = :runId AND kind IN ${STATE_KINDS}
       ORDER BY rowid DESC LIMIT 1`,
      { runId },
    )?.at;
  }

  function countRunEvents(runId: string, kinds: readonly RunEventKind[]): number {
    if (kinds.length === 0) return 0;
    const params: Record<string, string> = { runId };
    const marks = kinds.map((kind, i) => {
      params[`k${i}`] = kind;
      return `:k${i}`;
    });
    const row = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM run_events WHERE run_id = :runId AND kind IN (${marks.join(", ")})`,
      params,
    );
    return row?.n ?? 0;
  }

  function lastRunForIssue(projectId: string, issueRef: string): RunRow | undefined {
    return db.get<RunRow>(
      "SELECT * FROM runs WHERE project_id = :projectId AND issue_ref = :issueRef ORDER BY run_seq DESC LIMIT 1",
      { projectId, issueRef },
    );
  }

  function insertRunEvent(input: RunEventInput): void {
    db.run(
      `INSERT INTO run_events (run_id, kind, outcome, reason, actor, punch_out, detail)
       VALUES (:runId, :kind, :outcome, :reason, :actor, :punchOut, :detail)`,
      {
        runId: input.runId,
        kind: input.kind,
        outcome: input.outcome,
        reason: redactOpt(ctx, input.reason),
        actor: input.actor,
        punchOut: redactOpt(ctx, input.punchOut),
        detail: jsonOpt(ctx, input.detail),
      },
    );
  }

  return {
    getRun,
    getRunState,
    runStateAt,
    countRunEvents,
    lastRunForIssue,

    /** Inserts the run, its `started` event, and the `active_runs` row. */
    createRun(input: CreateRunInput): CreateRunResult {
      const issue = { projectId: input.projectId, issueRef: input.issueRef };
      return db.transaction((): CreateRunResult => {
        const active = db.get<{ run_id: string }>(
          "SELECT run_id FROM active_runs WHERE project_id = :projectId AND issue_ref = :issueRef",
          issue,
        );
        if (active) return { ok: false, reason: "active_run_exists", activeRunId: active.run_id };
        const runId = input.runId ?? newId();
        const seq = db.get<{ seq: number }>(
          "SELECT COALESCE(MAX(run_seq), 0) + 1 AS seq FROM runs WHERE project_id = :projectId AND issue_ref = :issueRef",
          issue,
        );
        const runSeq = seq?.seq ?? 1;
        db.run(
          `INSERT INTO runs (run_id, project_id, issue_provider, issue_ref, run_seq, previous_run_id,
             workflow, route_rule, body_hash, profile_snapshot_hash, library_commit_sha,
             definition_commit_sha, branch, worktree_path, settings_hash)
           VALUES (:runId, :projectId, :issueProvider, :issueRef, :runSeq, :previousRunId,
             :workflow, :routeRule, :bodyHash, :profileSnapshotHash, :libraryCommitSha,
             :definitionCommitSha, :branch, :worktreePath, :settingsHash)`,
          {
            runId,
            projectId: input.projectId,
            issueProvider: input.issueProvider,
            issueRef: input.issueRef,
            runSeq,
            previousRunId: input.previousRunId,
            workflow: input.workflow,
            routeRule: input.routeRule,
            bodyHash: input.bodyHash,
            profileSnapshotHash: input.profileSnapshotHash,
            libraryCommitSha: input.libraryCommitSha,
            definitionCommitSha: input.definitionCommitSha,
            branch: input.branch,
            worktreePath: input.worktreePath,
            settingsHash: input.settingsHash,
          },
        );
        db.run(
          "INSERT INTO active_runs (project_id, issue_ref, run_id) VALUES (:projectId, :issueRef, :runId)",
          { projectId: input.projectId, issueRef: input.issueRef, runId },
        );
        insertRunEvent({ runId, kind: "started" });
        return { ok: true, runId, runSeq };
      });
    },

    /**
     * A `finished` event also releases the issue's `active_runs` row. Once a run is finished only
     * a `verdict` may be appended.
     */
    appendRunEvent(input: RunEventInput): void {
      if (input.kind === "finished" && !TERMINAL.includes(input.outcome ?? "")) {
        throw new Error(
          "a finished event needs an outcome of success, failed, cancelled, or interrupted",
        );
      }
      db.transaction(() => {
        const state = getRunState(input.runId);
        if (input.kind !== "verdict" && state && TERMINAL.includes(state)) {
          throw new Error(`run ${input.runId} is already finished; only a verdict can be appended`);
        }
        insertRunEvent(input);
        if (input.kind === "finished") {
          db.run("DELETE FROM active_runs WHERE run_id = :runId", { runId: input.runId });
        }
      });
    },

    findRunByWorktreePath(projectId: string, worktreePath: string): RunRow | undefined {
      return db.get<RunRow>(
        "SELECT * FROM runs WHERE project_id = :projectId AND worktree_path = :worktreePath ORDER BY rowid DESC LIMIT 1",
        { projectId, worktreePath },
      );
    },

    /**
     * Deletes `active_runs` rows whose run already finished. A `finished` event releases its own
     * row, so this only repairs a row left behind by a crash; the startup sweep calls it.
     */
    releaseStaleActiveRuns(): number {
      return db.run(
        `DELETE FROM active_runs WHERE run_id IN (
           SELECT r.run_id FROM runs r
           JOIN run_events e ON e.rowid = (
             SELECT MAX(rowid) FROM run_events WHERE run_id = r.run_id AND kind IN ${STATE_KINDS}
           )
           WHERE e.kind = 'finished'
         )`,
      ).changes;
    },

    findActiveRun(projectId: string, issueRef: string): RunRow | undefined {
      return db.get<RunRow>(
        `SELECT r.* FROM active_runs a JOIN runs r ON r.run_id = a.run_id
         WHERE a.project_id = :projectId AND a.issue_ref = :issueRef`,
        { projectId, issueRef },
      );
    },

    listRunsByState(state: RunState, projectId?: string): RunRow[] {
      // One query: the latest state-kind event per run decides the state (same rule as getRunState).
      return db.all<RunRow>(
        `SELECT r.* FROM runs r
         JOIN run_events e ON e.rowid = (
           SELECT MAX(rowid) FROM run_events WHERE run_id = r.run_id AND kind IN ${STATE_KINDS}
         )
         WHERE (:projectId IS NULL OR r.project_id = :projectId)
           AND CASE e.kind
             WHEN 'finished' THEN e.outcome
             WHEN 'paused' THEN 'paused'
             ELSE 'running'
           END = :state
         ORDER BY r.rowid`,
        { projectId, state },
      );
    },

    /** Runs ended `interrupted` in a row, following `previous_run_id` back from the issue's last run. */
    consecutiveInterruptedRuns(projectId: string, issueRef: string): number {
      let count = 0;
      let current = lastRunForIssue(projectId, issueRef);
      while (current && getRunState(current.run_id) === "interrupted") {
        count++;
        current = current.previous_run_id ? getRun(current.previous_run_id) : undefined;
      }
      return count;
    },

    recordRunDefinitions(runId: string, definitions: RunDefinitionInput[]): void {
      db.transaction(() => {
        for (const d of definitions) {
          db.run(
            `INSERT INTO run_definitions (run_id, kind, name, source_layer, content_hash, status_hash, eval_status)
             VALUES (:runId, :kind, :name, :sourceLayer, :contentHash, :statusHash, :evalStatus)`,
            { runId, ...d },
          );
        }
      });
    },

    getRunDefinitions(runId: string): RunDefinitionRow[] {
      return db.all<RunDefinitionRow>(
        "SELECT * FROM run_definitions WHERE run_id = :runId ORDER BY rowid",
        {
          runId,
        },
      );
    },
  };
}
