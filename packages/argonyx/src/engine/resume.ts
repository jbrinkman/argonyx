import type { RunEventRow } from "../db/types.js";
import { artifactOf, type ResumePosition, type RunState } from "./run-state.js";

export type Rebuilt =
  | {
      ok: true;
      position: ResumePosition;
      budgetKey?: string;
      punchOut: string;
      pausedStepId?: string;
      /** Set only for a pause that came from a scope failure: the tree to restore on approval. */
      restoreTree?: string;
    }
  | { ok: false; error: string };

interface PausedDetail {
  resume?: { kind?: string; path?: string; budgetKey?: string; restoreTree?: string };
}

function parseDetail(row: RunEventRow | undefined): PausedDetail {
  if (!row?.detail) return {};
  try {
    return JSON.parse(row.detail) as PausedDetail;
  } catch {
    return {};
  }
}

/**
 * Rebuilds results, artifacts, counters, budget baselines, and the resume position from the
 * store. Nothing is read from memory, so a resume in a new process behaves like one in the old.
 */
export function rebuildFromStore(r: RunState): Rebuilt {
  const { store } = r.deps;
  const exported = store.exportRun(r.ctx.runId);
  if (!exported) return { ok: false, error: `unknown run ${r.ctx.runId}` };

  for (const step of exported.steps) {
    const skipped = step.events.some((e) => e.kind === "skipped");
    if (!skipped) r.executions += 1;
    if (step.kind === "loop") {
      r.loopRows.set(step.path, step.step_id);
    }
    if (step.kind === "agent") {
      r.attempts.set(step.path, Math.max(r.attempts.get(step.path) ?? 0, step.attempt));
    }
    // Inner steps of a loop carry `<loop path>/<name>/<n>/<i>`: the largest n is the iterations run.
    const segs = step.path.split("/");
    for (let i = 1; i + 2 <= segs.length - 1; i += 3) {
      const loopPath = segs.slice(0, i).join("/");
      const n = Number(segs[i + 1]);
      if (Number.isFinite(n))
        r.iterations.set(loopPath, Math.max(r.iterations.get(loopPath) ?? 0, n));
    }
  }

  for (const [stepKey, hash] of store.stepResults(r.ctx.runId)) {
    const text = store.getPayload(hash);
    if (text === undefined) continue;
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        const result = value as Record<string, unknown>;
        r.results.set(stepKey, result);
        const artifact = artifactOf(result);
        if (artifact !== undefined) r.artifacts.set(stepKey, artifact);
      }
    } catch {
      // A payload that is not JSON is not a step result.
    }
  }

  // A replan records a plan revision, not a step result, so the stored result still holds the
  // first spec. A later step that reads the plan step's artifact must see the latest revision.
  const latest = new Map<string, { revision: number; specHash: string }>();
  for (const row of exported.plan_revisions) {
    const best = latest.get(row.step_id);
    if (best === undefined || row.revision > best.revision) {
      latest.set(row.step_id, { revision: row.revision, specHash: row.spec_hash });
    }
  }
  for (const [stepId, { specHash }] of latest) {
    const key = exported.steps.find((s) => s.step_id === stepId)?.step_key;
    const spec = store.getPayload(specHash);
    if (key !== undefined && spec !== undefined) r.artifacts.set(key, spec);
  }

  // Replay the human-visible input in event order: a patched body, then each approval's comments.
  // A comment already in the context (same-process resume) is not added twice.
  const seen = new Map<string, number>();
  for (const c of r.ctx.input.comments) seen.set(c, (seen.get(c) ?? 0) + 1);
  for (const event of exported.events) {
    if (event.kind === "issue_body_updated") {
      const detail = JSON.parse(event.detail ?? "{}") as {
        body_hash?: string;
        original_hash?: string;
      };
      const body = detail.body_hash === undefined ? undefined : store.getPayload(detail.body_hash);
      if (body !== undefined) r.ctx.input.body = body;
      const original =
        detail.original_hash === undefined ? undefined : store.getPayload(detail.original_hash);
      if (original !== undefined) r.ctx.input.original = original;
    } else if (event.kind === "approved") {
      const comments = (JSON.parse(event.detail ?? "{}") as { comments?: string[] }).comments ?? [];
      for (const comment of comments) {
        const left = seen.get(comment) ?? 0;
        if (left > 0) seen.set(comment, left - 1);
        else r.ctx.input.comments = [...r.ctx.input.comments, comment];
      }
    }
  }

  for (const event of exported.events) {
    if (event.kind !== "budget_granted") continue;
    const d = JSON.parse(event.detail ?? "{}") as {
      budgetKey?: string;
      attempts?: number;
      iterations?: number;
    };
    if (d.budgetKey !== undefined) {
      r.baselines.set(d.budgetKey, { attempts: d.attempts ?? 0, iterations: d.iterations ?? 0 });
    }
  }

  const paused = [...exported.events].reverse().find((e) => e.kind === "paused");
  const detail = parseDetail(paused);
  const resume = detail.resume;
  if (!paused || !resume?.path || (resume.kind !== "continue" && resume.kind !== "retry")) {
    return { ok: false, error: "the paused run has no stored resume position" };
  }
  const pausedStep = [...exported.steps].reverse().find((s) => s.path === resume.path);
  return {
    ok: true,
    position: { kind: resume.kind, segs: resume.path.split("/") },
    ...(resume.budgetKey !== undefined ? { budgetKey: resume.budgetKey } : {}),
    punchOut: paused.punch_out ?? "",
    ...(pausedStep ? { pausedStepId: pausedStep.step_id } : {}),
    ...(typeof resume.restoreTree === "string" ? { restoreTree: resume.restoreTree } : {}),
  };
}
