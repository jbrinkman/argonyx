import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { ModelRuntime, runAgent, StructuredLogger } from "@argonyx/subagents";
import { composeComment, failureComment } from "../actions/comment-shape.js";
import { createActionRegistry } from "../actions/registry.js";
import { type ResolvedProfile, resolveProfile, snapshotProfile } from "../config/profiles.js";
import type { Machine } from "../core/machine.js";
import { sha256 } from "../db/hash.js";
import { redact } from "../db/redact.js";
import type { Store } from "../db/store.js";
import type { RunRow } from "../db/types.js";
import type { DefinitionSet } from "../definitions/index.js";
import { executeRun, resumeRun } from "../engine/interpreter.js";
import type { ActionRegistry } from "../engine/registries.js";
import type { EngineDeps, RunOutcome as EngineOutcome, RunContext } from "../engine/types.js";
import { runGates } from "../gates/runner.js";
import type { Git } from "../git/types.js";
import { renderFinalFindings } from "../plan/findings.js";
import { restoreRefName } from "../plan/worktree.js";
import type { Issue, Marker } from "../providers/types.js";
import { buildEngineDeps, checkRunDefinitions } from "./engine-wiring.js";
import { errorText } from "./errors.js";
import { sharedModelRuntime } from "./model-runtime.js";
import {
  clearMarkerIntent,
  commentKey,
  isEngineComment,
  markerKey,
  originLabel,
  postCommentIntent,
  setMarkerIntent,
} from "./projection.js";
import { buildRunInput } from "./run-input.js";
import type { RunScheduler } from "./scheduler.js";
import { slugify } from "./slug.js";
import { type SweepReport, sweepRuns } from "./sweep.js";
import type { Admission, ProjectRuntime, SettledOutcome } from "./types.js";
import {
  createWorktree,
  planWorktree,
  removeWorktree,
  worktreeOfRow,
  worktreeRowPath,
} from "./worktrees.js";

export interface ManagerDeps {
  store: Store;
  logger: StructuredLogger;
  scheduler: RunScheduler;
  runAgent: typeof runAgent;
  git: Git;
  /** The environment, platform, scratch directory and process runner every run uses. */
  machine: Machine;
  /**
   * Replaces the delivery action registry. Default: `createActionRegistry`, built per run from
   * the run's own project, branch and issue (tests inject fakes here).
   */
  actions?: ActionRegistry;
  /**
   * Builds the one `ModelRuntime`. Unset: Pi's shared runtime (`sharedModelRuntime`), built from
   * its standard model and credential files. `null`: no runtime, for tests with scripted agents.
   */
  modelRuntime?: (() => Promise<ModelRuntime>) | null;
  profile?: { flag?: string; env?: string };
  now?: () => Date;
  newId?: () => string;
  /**
   * Whether the manager itself logs and records a limit event each time a cap refuses a run.
   * Default true. The watcher sets false: it reports a cap wait once per transition (spec 14).
   */
  reportCapacity?: boolean;
}

/** The cap that refused a start or resume, as structured data. */
export interface CapacityLimit {
  cap: "global" | "project";
  /** Runs counted against the cap. */
  running: number;
  value: number;
  /** The setting that sets the cap. */
  setting: string;
  /** Whose settings supplied it. */
  source: "user_settings" | "project_settings";
}

export type StartResult =
  | { ok: true; runId: string }
  | {
      ok: false;
      reason:
        | "active_run_exists"
        | "no_capacity"
        | "definitions_invalid"
        | "worktree_failed"
        | "provider_unavailable";
      detail?: string;
      /** Present when `reason` is `no_capacity`. */
      limit?: CapacityLimit;
    };

export type ResumeResult =
  | { ok: true; runId: string }
  | {
      ok: false;
      reason:
        | "unknown_run"
        | "not_paused"
        | "no_capacity"
        | "worktree_missing"
        | "definitions_invalid"
        | "provider_unavailable";
      detail?: string;
      /** Present when `reason` is `no_capacity`. */
      limit?: CapacityLimit;
    };

export interface Resolution {
  kind: "approved" | "rejected";
  actor?: string;
}

interface ActiveRun {
  runId: string;
  project: ProjectRuntime;
  issueRef: string;
  worktreePath: string;
  branch: string;
  controller: AbortController;
  /** Set by `shutdown`: the engine's `cancelled` is recorded as `interrupted` instead. */
  shutdown: boolean;
  /** Set by `cancel`: why and by whom, recorded on the run's `finished` event. */
  cancellation?: { reason: string; actor?: string };
  finalized: boolean;
  /** Frees the scheduler slot; safe to call more than once. */
  releaseSlot(): void;
  done: Promise<void>;
  finish(outcome: SettledOutcome): void;
  /** Drops the tracking of a run that never started: frees the slot and `done`, tells no listener. */
  abandon(): void;
}

/** The punch-out that planning reaches when its rounds run out. */
const PLAN_FAILED = "plan-failed";

/** The step path a `paused` run event resumes from, read from its stored detail. */
function resumePathOf(detail: string | null): string | undefined {
  if (detail === null) return undefined;
  try {
    const parsed = JSON.parse(detail) as { resume?: { path?: unknown } };
    return typeof parsed.resume?.path === "string" ? parsed.resume.path : undefined;
  } catch {
    return undefined;
  }
}

function capacityLimit(slot: {
  cap: "global" | "project";
  running: number;
  value: number;
  setting: string;
  source: "user_settings" | "project_settings";
}): CapacityLimit {
  return {
    cap: slot.cap,
    running: slot.running,
    value: slot.value,
    setting: slot.setting,
    source: slot.source,
  };
}

export class RunManager {
  private readonly deps: ManagerDeps;
  private readonly store: Store;
  private readonly git: Git;
  private readonly machine: Machine;
  private readonly active = new Map<string, ActiveRun>();
  private readonly projects = new Map<string, ProjectRuntime>();
  private readonly listeners: Array<(runId: string, outcome: SettledOutcome) => void> = [];

  constructor(deps: ManagerDeps) {
    this.deps = deps;
    this.store = deps.store;
    this.git = deps.git;
    this.machine = deps.machine;
  }

  onSettled(listener: (runId: string, outcome: SettledOutcome) => void): void {
    this.listeners.push(listener);
  }

  /** Resolves when no run started or resumed by this manager is still in flight. */
  async whenIdle(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.all([...this.active.values()].map((a) => a.done));
    }
  }

  // ---- start ---------------------------------------------------------------------------------

  async start(project: ProjectRuntime, admission: Admission): Promise<StartResult> {
    const projectId = project.record.project_id;
    this.projects.set(projectId, project);
    const slot = this.deps.scheduler.tryAcquire(projectId);
    if (!slot.ok) {
      const detail = this.noCapacity(project, admission.issue.key, slot);
      return { ok: false, reason: "no_capacity", detail, limit: capacityLimit(slot) };
    }
    let held = true;
    const release = () => {
      if (held) {
        held = false;
        this.deps.scheduler.release(projectId);
      }
    };
    try {
      const result = await this.startHeld(project, admission, release);
      if (!result.ok) release();
      return result;
    } catch (error) {
      release();
      throw error;
    }
  }

  private noCapacity(
    project: ProjectRuntime,
    issueKey: string,
    slot: Extract<ReturnType<RunScheduler["tryAcquire"]>, { ok: false }>,
  ): string {
    const which = slot.cap === "global" ? "global" : "per-project";
    const detail = `${which} concurrency cap reached: ${slot.running} of ${slot.value} runs active (set by ${slot.setting}); issue ${issueKey} waits for the next poll`;
    const projectId = project.record.project_id;
    if (this.deps.reportCapacity === false) return detail;
    this.deps.logger.warn({ project_id: projectId, issue: issueKey }, detail);
    this.store.recordLimitEvent({
      projectId,
      limitKey: slot.cap === "global" ? "concurrency_global" : "concurrency_per_project",
      scope: `project ${projectId}, issue ${issueKey}`,
      value: String(slot.value),
      source: slot.source,
      locator: slot.setting,
      consequence: "the run was not started; the watcher admits it when a slot frees",
      notice: detail,
    });
    return detail;
  }

  /**
   * The database frees an issue's claim when a run records `finished`, before that run has cleared
   * its tracker markers. A new run for the same issue waits for that cleanup, so the old run's
   * late `clear running` cannot remove the new run's marker. Other issues are not delayed.
   */
  private async afterTerminalCleanup(projectId: string, issueRef: string): Promise<void> {
    for (const a of [...this.active.values()]) {
      if (a.project.record.project_id !== projectId || a.issueRef !== issueRef) continue;
      const state = this.store.getRunState(a.runId);
      // A running or paused run still holds the claim: the claim check refuses the new run.
      if (state === "running" || state === "paused") continue;
      await a.done;
    }
  }

  private async startHeld(
    project: ProjectRuntime,
    admission: Admission,
    release: () => void,
  ): Promise<StartResult> {
    const { store, deps } = this;
    const projectId = project.record.project_id;
    const { issue } = admission;
    await this.afterTerminalCleanup(projectId, issue.key);
    if (store.findActiveRun(projectId, issue.key)) {
      return { ok: false, reason: "active_run_exists" };
    }
    const profile = resolveProfile(project.userSettings, {
      flag: deps.profile?.flag,
      env: deps.profile?.env,
    });
    if (!profile.ok) return { ok: false, reason: "definitions_invalid", detail: profile.error };

    const previous = store.lastRunForIssue(projectId, issue.key);
    const seq = (previous?.run_seq ?? 0) + 1;
    let plan: Awaited<ReturnType<typeof planWorktree>>;
    try {
      plan = await planWorktree({
        repoPath: project.repoPath,
        alias: project.record.alias,
        issueKey: issue.key,
        slug: slugify(issue.title),
        seq,
        defaultBranch: project.defaultBranch,
        git: this.git,
      });
    } catch (error) {
      return { ok: false, reason: "worktree_failed", detail: errorText(error) };
    }
    for (const warning of plan.warnings) deps.logger.warn({ project_id: projectId }, warning);
    const snapshot = snapshotProfile(profile.profile);
    const runId = (deps.newId ?? randomUUID)();
    const created = store.createRun({
      runId,
      projectId,
      issueProvider: project.issueSource.kind,
      issueRef: issue.key,
      workflow: admission.workflowName,
      routeRule: admission.routeRule,
      ...(admission.previousRunId !== undefined ? { previousRunId: admission.previousRunId } : {}),
      bodyHash: store.putPayload(issue.body, "issue_body"),
      profileSnapshotHash: snapshot.hash,
      settingsHash: store.putPayload(project.settingsRecord, "settings"),
      definitionCommitSha: plan.baseSha,
      branch: plan.branch,
      worktreePath: worktreeRowPath(project.repoPath, plan.path),
    });
    if (!created.ok) return { ok: false, reason: "active_run_exists" };
    deps.logger.info(
      { project_id: projectId, run_id: runId, resolved_by: admission.resolvedBy },
      `run ${runId} admitted for issue ${issue.key} on workflow ${admission.workflowName}`,
    );

    const active = this.track({
      runId,
      project,
      issueRef: issue.key,
      worktreePath: plan.path,
      branch: plan.branch,
      release,
    });

    try {
      const made = await createWorktree(plan, { git: this.git });
      if (!made.ok) {
        const detail = `${made.reason}: ${made.detail}`;
        await this.endFailed(active, "worktree_failed", { detail });
        return { ok: false, reason: "worktree_failed", detail };
      }

      try {
        await this.mark(active, "set", "running", 0, true);
        for (const stale of ["failed", "done", "needs-human"] as const) {
          await this.mark(active, "clear", stale, 0, true);
        }
      } catch (error) {
        const detail = errorText(error);
        await this.endFailed(active, "provider_unavailable", { detail, discard: true });
        return { ok: false, reason: "provider_unavailable", detail };
      }

      const loaded = checkRunDefinitions({
        library: project.library,
        profile: profile.profile,
        workflowRules: project.projectSettings.settings.workflow_rules,
      });
      this.recordDefinitions(runId, loaded.set);
      for (const warning of loaded.warnings) this.deps.logger.warn({ run_id: runId }, warning);
      const workflow = loaded.set.workflows.get(admission.workflowName);
      const errors = [
        ...loaded.errors,
        ...(workflow ? [] : [`workflow "${admission.workflowName}" was not found in any layer`]),
      ];
      if (errors.length > 0 || !workflow) {
        await this.endFailed(active, "definitions_invalid", { detail: errors.join("; ") });
        return { ok: false, reason: "definitions_invalid", detail: errors.join("; ") };
      }

      const input = buildRunInput(store, project, issue, admission.previousRunId);
      const background = async (): Promise<void> => {
        const setup = await this.runSetup(active, plan.baseSha);
        if (setup !== "ok" || active.finalized) return;
        const prepared = await this.prepare(active, loaded.set, workflow, profile.profile, {
          baseSha: plan.baseSha,
          specFileName: `issue-${project.record.alias}-${issue.key}-${slugify(issue.title)}.md`,
          input,
        });
        await this.drive(active, () => executeRun(prepared.deps, prepared.ctx));
      };
      void background().catch((error) => this.crashed(active, error));
      return { ok: true, runId };
    } catch (error) {
      // An unexpected failure after the run is claimed: settle it so the issue and slot are freed.
      await this.crashed(active, error);
      throw error;
    }
  }

  /** Registers the in-flight run and returns it. `release` frees its scheduler slot once. */
  private track(init: {
    runId: string;
    project: ProjectRuntime;
    issueRef: string;
    worktreePath: string;
    branch: string;
    release: () => void;
  }): ActiveRun {
    let settle: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const run: ActiveRun = {
      runId: init.runId,
      project: init.project,
      issueRef: init.issueRef,
      worktreePath: init.worktreePath,
      branch: init.branch,
      controller: new AbortController(),
      shutdown: false,
      finalized: false,
      releaseSlot: init.release,
      done,
      finish: (outcome) => {
        if (run.finalized) return;
        run.finalized = true;
        run.releaseSlot();
        this.active.delete(run.runId);
        settle();
        for (const listener of this.listeners) {
          try {
            listener(run.runId, outcome);
          } catch (error) {
            this.deps.logger.error(
              { run_id: run.runId },
              `onSettled listener threw: ${errorText(error)}`,
            );
          }
        }
      },
      abandon: () => {
        if (run.finalized) return;
        run.finalized = true;
        run.releaseSlot();
        this.active.delete(run.runId);
        settle();
      },
    };
    this.active.set(run.runId, run);
    return run;
  }

  /** What differs between what the run recorded at start and what this watcher loaded now. */
  private driftSinceStart(run: RunRow, set: DefinitionSet, settingsRecord: string): string[] {
    const drift: string[] = [];
    const recordedList = this.store.exportRun(run.run_id)?.definitions ?? [];
    for (const recorded of recordedList) {
      const group =
        recorded.kind === "agent"
          ? set.agents
          : recorded.kind === "skill"
            ? set.skills
            : set.workflows;
      const now = group.get(recorded.name);
      if (!now) drift.push(`${recorded.kind} "${recorded.name}" is gone since the run started`);
      else if (now.provenance.contentHash !== recorded.content_hash) {
        drift.push(`${recorded.kind} "${recorded.name}" changed since the run started`);
      }
    }
    // A definition added since the start would reach the plan's catalog without being recorded.
    const recordedKeys = new Set(recordedList.map((r) => `${r.kind}:${r.name}`));
    for (const [kind, group] of [
      ["agent", set.agents],
      ["skill", set.skills],
      ["workflow", set.workflows],
    ] as const) {
      for (const name of group.keys()) {
        if (!recordedKeys.has(`${kind}:${name}`)) {
          drift.push(`${kind} "${name}" was added since the run started`);
        }
      }
    }
    if (run.settings_hash !== null && sha256(redact(settingsRecord)) !== run.settings_hash) {
      drift.push("the settings changed since the run started");
    }
    return drift;
  }

  private recordDefinitions(runId: string, set: DefinitionSet): void {
    const rows = [
      ...[...set.agents.values()].map((d) => ["agent", d] as const),
      ...[...set.skills.values()].map((d) => ["skill", d] as const),
      ...[...set.workflows.values()].map((d) => ["workflow", d] as const),
    ].map(([kind, d]) => ({
      kind,
      name: d.name,
      sourceLayer: d.provenance.layer,
      contentHash: d.provenance.contentHash,
      statusHash: d.provenance.statusHash,
      // Stage 3 adds eval tables; until then nothing has been evaluated.
      evalStatus: "never_evaluated" as const,
    }));
    this.store.recordRunDefinitions(runId, rows);
  }

  private async runSetup(active: ActiveRun, baseSha: string): Promise<"ok" | "ended"> {
    const { store } = this;
    const setup = active.project.projectSettings.settings.setup;
    if (setup.length === 0) return "ok";
    const stepId = store.startStep({
      runId: active.runId,
      path: "setup",
      stepKey: "setup",
      kind: "setup",
    });
    const results = await runGates({
      gates: setup,
      kind: "setup",
      worktreePath: active.worktreePath,
      baseSha,
      git: this.git,
      recorder: store,
      stepId,
      signal: active.controller.signal,
      machine: this.machine,
    });
    const failed = results.find((r) => !r.passed);
    if (!failed) {
      store.appendStepEvent({ stepId, kind: "finished", outcome: "completed" });
      return "ok";
    }
    store.appendStepEvent({
      stepId,
      kind: "finished",
      outcome: failed.reason === "cancelled" ? "cancelled" : "failed",
      reason: failed.reason ?? `exit code ${failed.exitCode}`,
    });
    if (failed.reason === "cancelled") {
      if (active.shutdown) {
        // Same translation as the engine path: a shutdown is `interrupted`, never `cancelled`.
        if (store.getRunState(active.runId) === "running") {
          store.appendRunEvent({
            runId: active.runId,
            kind: "finished",
            outcome: "interrupted",
            reason: "shutdown",
          });
        }
        active.releaseSlot();
        await this.interruptedPath(active);
        active.finish("interrupted");
      } else {
        await this.concludeCancelled(active);
      }
      return "ended";
    }
    const why =
      failed.reason === "timed_out"
        ? `timed out after ${failed.timeoutSeconds} seconds (the entry's timeout_seconds)`
        : failed.reason === "worktree_modified"
          ? `modified tracked or non-ignored files: ${(failed.changedPaths ?? []).join(", ")}`
          : `exited with code ${failed.exitCode ?? "unknown"}`;
    await this.endFailed(active, "setup_failed", {
      detail: `${failed.name}: ${why}`,
      notices: ["Output tail:", "```", failed.output, "```"],
      originStepId: stepId,
    });
    return "ended";
  }

  // ---- engine assembly and outcome handling --------------------------------------------------

  private async prepare(
    active: ActiveRun,
    definitions: DefinitionSet,
    workflow: NonNullable<ReturnType<DefinitionSet["workflows"]["get"]>>,
    profile: ResolvedProfile,
    run: { baseSha: string; specFileName: string; input: RunContext["input"] },
  ): Promise<{ deps: EngineDeps; ctx: RunContext }> {
    const factory =
      this.deps.modelRuntime === undefined ? sharedModelRuntime : this.deps.modelRuntime;
    const modelRuntime = factory ? await factory() : undefined;
    const engineDeps = buildEngineDeps({
      store: this.engineStore(active),
      project: active.project,
      definitions,
      workflow,
      profile,
      runAgent: this.deps.runAgent,
      modelRuntime,
      actions:
        this.deps.actions ??
        createActionRegistry({
          source: active.project.issueSource,
          codeHost: active.project.codeHost,
          git: this.git,
          issueKey: active.issueRef,
          branch: active.branch,
        }),
      logger: this.deps.logger,
      now: this.deps.now ?? (() => new Date()),
      newId: this.deps.newId ?? randomUUID,
      git: this.git,
      machine: this.machine,
    });
    const ctx: RunContext = {
      runId: active.runId,
      projectId: active.project.record.project_id,
      projectAlias: active.project.record.alias,
      worktreePath: active.worktreePath,
      baseSha: run.baseSha,
      specFileName: run.specFileName,
      workflow,
      input: run.input,
      signal: active.controller.signal,
    };
    return { deps: engineDeps, ctx };
  }

  /** The engine's store: during a shutdown, `cancelled` is recorded as `interrupted`. */
  private engineStore(active: ActiveRun): Store {
    const { store } = this;
    return {
      ...store,
      appendRunEvent: (input) => {
        if (input.kind !== "finished" || input.outcome !== "cancelled") {
          return store.appendRunEvent(input);
        }
        if (active.shutdown) {
          return store.appendRunEvent({ ...input, outcome: "interrupted", reason: "shutdown" });
        }
        const { cancellation } = active;
        return store.appendRunEvent({
          ...input,
          ...(cancellation ? { reason: cancellation.reason } : {}),
          ...(cancellation?.actor !== undefined ? { actor: cancellation.actor } : {}),
        });
      },
    };
  }

  private async drive(active: ActiveRun, run: () => Promise<EngineOutcome>): Promise<void> {
    // Shutdown or a cancel may have closed the run while `prepare` was still waiting.
    if (active.finalized) return;
    let outcome: EngineOutcome;
    try {
      outcome = await run();
    } catch (error) {
      await this.crashed(active, error);
      return;
    }
    if (active.finalized) return;
    await this.handleOutcome(active, outcome);
  }

  /** An exception from the engine: the run fails with `engine_error` and a redacted message. */
  private async crashed(active: ActiveRun, error: unknown): Promise<void> {
    if (active.finalized) return;
    this.deps.logger.error({ run_id: active.runId }, `engine error: ${errorText(error)}`);
    try {
      await this.engineError(active, errorText(error));
    } catch (recordError) {
      // The terminal event may not be in SQLite, so no outcome is reported: only the in-memory
      // ownership is dropped. A run left open is closed as interrupted by the next startup sweep.
      this.deps.logger.error(
        { run_id: active.runId },
        `could not record the engine error: ${errorText(recordError)}`,
      );
      active.abandon();
    }
  }

  private async engineError(active: ActiveRun, message: string): Promise<void> {
    const state = this.store.getRunState(active.runId);
    if (state === "running" || state === "paused") {
      this.store.appendRunEvent({
        runId: active.runId,
        kind: "finished",
        outcome: "failed",
        reason: "engine_error",
        detail: { message },
      });
    }
    await this.failedPath(active, { reason: "engine_error", detail: message });
    active.finish("failed");
  }

  /** The findings of the final rejected planning round, for the plan-failed pause comment. */
  private planFindings(runId: string): string[] {
    const events = this.store.exportRun(runId)?.events ?? [];
    const pause = [...events].reverse().find((e) => e.kind === "paused");
    const path = resumePathOf(pause?.detail ?? null) ?? "";
    return [renderFinalFindings(this.store, runId, path).text];
  }

  private async handleOutcome(active: ActiveRun, outcome: EngineOutcome): Promise<void> {
    const { store } = this;
    active.releaseSlot();
    try {
      switch (outcome.state) {
        case "paused": {
          const epoch = this.phase(active.runId);
          const body = composeComment({
            kind: "punch_out",
            explanation:
              "The run has paused at a step that needs you, and it will not continue until you act.",
            next: outcome.message,
            details: [
              `Punch-out: ${outcome.punchOut}`,
              `Step: ${outcome.stepId}`,
              ...(outcome.notices ?? []),
              ...(outcome.punchOut === PLAN_FAILED ? this.planFindings(active.runId) : []),
            ],
          });
          await this.safely("pause comment", () =>
            postCommentIntent({
              store,
              runId: active.runId,
              source: active.project.issueSource,
              issueKey: active.issueRef,
              actionKey: commentKey("pause", outcome.punchOut, outcome.stepId),
              body,
            }),
          );
          await this.mark(active, "set", "needs-human", epoch);
          await this.mark(active, "clear", "running", epoch);
          // A cancel that arrived during the writes above only aborted the signal (the run was
          // already paused in the store), so close it here. A shutdown leaves it paused.
          if (active.controller.signal.aborted && !active.shutdown) {
            await this.concludeCancelled(active);
            return;
          }
          active.finish("paused");
          return;
        }
        case "success": {
          const epoch = this.phase(active.runId);
          await this.mark(active, "clear", "running", epoch);
          await this.mark(active, "clear", "needs-human", epoch);
          await this.removeTree(active, { keepBranch: true });
          active.finish("success");
          return;
        }
        case "cancelled": {
          if (active.shutdown) {
            await this.interruptedPath(active);
            active.finish("interrupted");
          } else {
            await this.concludeCancelled(active);
          }
          return;
        }
        case "failed": {
          const origin = outcome.originStepId
            ? originLabel(store, active.runId, outcome.originStepId)
            : undefined;
          await this.failedPath(active, {
            reason: outcome.reason,
            ...(origin ? { origin } : {}),
            ...(outcome.notices ? { notices: outcome.notices } : {}),
          });
          active.finish("failed");
          return;
        }
        case "error": {
          await this.engineError(active, outcome.error);
          return;
        }
      }
    } catch (error) {
      this.deps.logger.error(
        { run_id: active.runId },
        `outcome handling failed: ${errorText(error)}`,
      );
      active.finish(this.terminalOr(active.runId, "failed"));
    }
  }

  private terminalOr(runId: string, fallback: SettledOutcome): SettledOutcome {
    const state = this.store.getRunState(runId);
    return state === undefined || state === "running" ? fallback : state;
  }

  private async concludeCancelled(active: ActiveRun): Promise<void> {
    const state = this.store.getRunState(active.runId);
    if (state === "running" || state === "paused") {
      const { cancellation } = active;
      this.store.appendRunEvent({
        runId: active.runId,
        kind: "finished",
        outcome: "cancelled",
        ...(cancellation ? { reason: cancellation.reason } : {}),
        ...(cancellation?.actor !== undefined ? { actor: cancellation.actor } : {}),
      });
    }
    await this.unpinRestore(active.project.repoPath, active.runId);
    active.releaseSlot();
    const epoch = this.phase(active.runId);
    await this.mark(active, "clear", "running", epoch);
    await this.mark(active, "clear", "needs-human", epoch);
    active.finish("cancelled");
  }

  /**
   * Removes the run's restore ref (a scope pause pins its saved tree there). Refs are shared by every
   * worktree of the repository, so the repository path works whether or not the worktree is still
   * there. A refused removal is logged: the cancellation never depends on it.
   */
  private async unpinRestore(repoPath: string, runId: string): Promise<void> {
    try {
      const out = await this.git.unpinRef(repoPath, restoreRefName(runId));
      if (!out.ok) {
        this.deps.logger.warn({ run_id: runId }, `could not remove restore ref: ${out.error}`);
      }
    } catch (error) {
      // A git timeout or spawn failure rejects; the cancellation must still finish.
      this.deps.logger.warn({ run_id: runId }, `could not remove restore ref: ${errorText(error)}`);
    }
  }

  /** A shutdown or lost run: clear `running` and discard the worktree and its unpushed branch. */
  private async interruptedPath(active: ActiveRun): Promise<void> {
    const epoch = this.phase(active.runId);
    await this.mark(active, "clear", "running", epoch);
    await this.removeTree(active, {});
  }

  /** Finishes the run `failed` and projects it. `discard` also removes the (untouched) worktree. */
  private async endFailed(
    active: ActiveRun,
    reason: string,
    opts: {
      detail?: string;
      notices?: readonly string[];
      originStepId?: string;
      discard?: boolean;
    },
  ): Promise<void> {
    this.store.appendRunEvent({
      runId: active.runId,
      kind: "finished",
      outcome: "failed",
      reason,
      ...(opts.detail !== undefined ? { detail: { message: opts.detail } } : {}),
    });
    active.releaseSlot();
    const origin = opts.originStepId
      ? originLabel(this.store, active.runId, opts.originStepId)
      : undefined;
    await this.failedPath(active, {
      reason,
      ...(origin ? { origin } : {}),
      ...(opts.detail !== undefined ? { detail: opts.detail } : {}),
      ...(opts.notices?.length ? { notices: opts.notices } : {}),
    });
    if (opts.discard) await this.removeTree(active, {});
    active.finish("failed");
  }

  /** Projects a failed run: the failed marker and the failure comment, built by the shared shape. */
  private async failedPath(
    active: ActiveRun,
    opts: {
      reason: string;
      origin?: string;
      notices?: readonly string[];
      detail?: string;
    },
  ): Promise<void> {
    const { store } = this;
    const epoch = this.phase(active.runId);
    await this.mark(active, "clear", "running", epoch);
    await this.mark(active, "clear", "needs-human", epoch);
    // The workflow's `on_failure` actions use the same keys, so these are skipped when they ran.
    await this.mark(active, "set", "failed", 0);
    // One provider outage fails each re-admitted run the same way: only the first posts the comment.
    if (opts.reason === "provider_unavailable" && this.outageCommentPosted(active.runId)) return;
    const body = failureComment({
      runId: active.runId,
      reason: opts.reason,
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.detail !== undefined ? { detail: opts.detail } : {}),
      ...(opts.notices?.length ? { notices: opts.notices } : {}),
    });
    await this.safely("failure comment", () =>
      postCommentIntent({
        store,
        runId: active.runId,
        source: active.project.issueSource,
        issueKey: active.issueRef,
        actionKey: commentKey("failure"),
        body,
      }),
    );
  }

  /**
   * True when an earlier run in this run's chain (following `previous_run_id`) already failed by
   * the same outage: each run ended `provider_unavailable` with its `failed` marker unconfirmed,
   * and one of them attempted the failure comment. A run that skipped its comment passes the
   * check on to the runs before it, so a chain of N outage failures posts one comment.
   */
  private outageCommentPosted(runId: string): boolean {
    const { store } = this;
    let previousId = store.getRun(runId)?.previous_run_id ?? undefined;
    while (previousId !== undefined) {
      const previous = store.getRun(previousId);
      if (!previous) return false;
      const end = store.runFinishedReason(previousId);
      if (end?.outcome !== "failed" || end.reason !== "provider_unavailable") return false;
      const marker = store.intentForAction(previousId, markerKey("set", "failed"));
      if (marker?.state === "done") return false;
      if (store.intentForAction(previousId, commentKey("failure"))) return true;
      previousId = previous.previous_run_id ?? undefined;
    }
    return false;
  }

  // ---- marker and worktree helpers -----------------------------------------------------------

  /** Pauses and resumes so far: the epoch that keeps repeated marker toggles distinct intents. */
  private phase(runId: string): number {
    return this.store.countRunEvents(runId, ["paused", "resumed"]);
  }

  /** A marker write. With `strict` a provider failure throws; otherwise it is logged. */
  private async mark(
    active: ActiveRun,
    verb: "set" | "clear",
    marker: Marker,
    epoch: number,
    strict = false,
  ): Promise<void> {
    const args = {
      store: this.store,
      runId: active.runId,
      source: active.project.issueSource,
      issueKey: active.issueRef,
      marker,
      epoch,
    };
    const call = () => (verb === "set" ? setMarkerIntent(args) : clearMarkerIntent(args));
    if (strict) await call();
    else await this.safely(`${verb} ${marker}`, call);
  }

  /** The tracker is a projection of SQLite state, so a failed write is logged and not fatal. */
  private async safely(what: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      this.deps.logger.warn({}, `could not ${what} on the tracker: ${errorText(error)}`);
    }
  }

  private async removeTree(
    active: Pick<ActiveRun, "project" | "worktreePath" | "branch">,
    opts: { keepBranch?: boolean },
  ): Promise<void> {
    const out = await removeWorktree({
      repoPath: active.project.repoPath,
      path: active.worktreePath,
      branch: active.branch,
      git: this.git,
      ...(opts.keepBranch ? { keepBranch: true } : {}),
    });
    for (const warning of out.warnings) this.deps.logger.warn({}, warning);
  }

  // ---- resume --------------------------------------------------------------------------------

  async resume(
    project: ProjectRuntime,
    runId: string,
    resolution: Resolution,
  ): Promise<ResumeResult> {
    const { store, deps } = this;
    const projectId = project.record.project_id;
    this.projects.set(projectId, project);
    // The run stays `paused` in the store until the engine records `resumed`, so the store
    // alone cannot tell an overlapping approval from a fresh one. This check and `track` run
    // in the same synchronous stretch, so a second caller always sees the first one's entry.
    if (this.active.has(runId)) {
      return {
        ok: false,
        reason: "not_paused",
        detail: `run ${runId} is already being resumed by this process`,
      };
    }
    const run = store.getRun(runId);
    // A run of another project is reported as unknown, so its id is never confirmed to exist.
    if (!run || run.project_id !== projectId) return { ok: false, reason: "unknown_run" };
    if (store.getRunState(runId) !== "paused") {
      return { ok: false, reason: "not_paused", detail: `run ${runId} is not paused` };
    }
    const worktreePath = worktreeOfRow(project.repoPath, run.worktree_path ?? "");
    if (worktreePath === "" || !existsSync(worktreePath)) {
      return { ok: false, reason: "worktree_missing", detail: worktreePath };
    }
    const slot = deps.scheduler.tryAcquire(projectId);
    if (!slot.ok) {
      return {
        ok: false,
        reason: "no_capacity",
        detail: this.noCapacity(project, run.issue_ref, slot),
        limit: capacityLimit(slot),
      };
    }
    let held = true;
    const release = () => {
      if (held) {
        held = false;
        deps.scheduler.release(projectId);
      }
    };
    try {
      const active = this.track({
        runId,
        project,
        issueRef: run.issue_ref,
        worktreePath,
        branch: run.branch ?? "",
        release,
      });
      const failed = (r: ResumeResult & { ok: false }): ResumeResult => {
        // Nothing changed: the run stays paused and the next poll retries.
        active.abandon();
        return r;
      };
      let issue: Issue | null;
      try {
        issue = await project.issueSource.getIssue(run.issue_ref);
      } catch (error) {
        return failed({
          ok: false,
          reason: "provider_unavailable",
          detail: errorText(error),
        });
      }
      if (!issue) {
        return failed({
          ok: false,
          reason: "provider_unavailable",
          detail: "the issue no longer exists",
        });
      }
      const profile = resolveProfile(project.userSettings, {
        flag: deps.profile?.flag,
        env: deps.profile?.env,
      });
      // A rejection does not depend on the changed definitions or settings, so it ends the run
      // even when they block an approval. Otherwise the paused run would keep the issue's claim.
      const refuse = async (detail: string): Promise<ResumeResult> => {
        if (resolution.kind !== "rejected") {
          return failed({ ok: false, reason: "definitions_invalid", detail });
        }
        active.abandon();
        await this.cancel(
          runId,
          `rejected while the definitions or settings had changed: ${detail}`,
          resolution.actor,
        );
        return { ok: true, runId };
      };
      if (!profile.ok) return refuse(profile.error);
      const loaded = checkRunDefinitions({
        library: project.library,
        profile: profile.profile,
        workflowRules: project.projectSettings.settings.workflow_rules,
      });
      for (const warning of loaded.warnings) deps.logger.warn({ run_id: runId }, warning);
      const workflow = loaded.set.workflows.get(run.workflow);
      if (loaded.errors.length > 0 || !workflow) {
        const detail = [
          ...loaded.errors,
          ...(workflow ? [] : [`workflow "${run.workflow}" not found`]),
        ].join("; ");
        return refuse(detail);
      }

      // The definitions and settings must be the ones the run started with. A stored resume
      // position only means something against the same workflow, and the audit rows describe what
      // ran. On a change the run stays paused: restore the file, or cancel and re-run the issue.
      const drift = this.driftSinceStart(run, loaded.set, project.settingsRecord);
      if (drift.length > 0) {
        return refuse(
          `${drift.join("; ")}; restore it, or cancel this run and run the issue again`,
        );
      }

      const pausedAt = [...(store.exportRun(runId)?.events ?? [])]
        .reverse()
        .find((e) => e.kind === "paused")?.at;
      const fresh = (c: Issue["comments"][number]) =>
        pausedAt !== undefined && Date.parse(c.createdAt) > Date.parse(pausedAt);
      const answers = issue.comments
        .filter(
          (c) =>
            issue.author !== undefined &&
            c.author === issue.author &&
            !isEngineComment(c.body) &&
            fresh(c),
        )
        .map((c) => c.body);
      // The same input the run started with: comments from before the pause, filtered by the
      // previous run (if any), and carrying `previous`. The answers reach the engine separately.
      const input = buildRunInput(
        store,
        project,
        { ...issue, comments: issue.comments.filter((c) => !fresh(c)) },
        run.previous_run_id ?? undefined,
      );

      if (resolution.kind === "approved") {
        const epoch = this.phase(runId);
        try {
          // `running` goes first: if either write fails the paused run keeps a visible marker
          // (`needs-human`, or both), and a retry in the same epoch skips the intent that is
          // already done and performs the other one.
          await this.mark(active, "set", "running", epoch, true);
          await this.mark(active, "clear", "needs-human", epoch, true);
        } catch (error) {
          return failed({
            ok: false,
            reason: "provider_unavailable",
            detail: errorText(error),
          });
        }
      }

      const background = async (): Promise<void> => {
        const prepared = await this.prepare(active, loaded.set, workflow, profile.profile, {
          baseSha: run.definition_commit_sha ?? "",
          specFileName: this.specFileName(project, run, issue),
          input,
        });
        await this.drive(active, () =>
          resumeRun(prepared.deps, prepared.ctx, {
            kind: resolution.kind,
            ...(resolution.actor !== undefined ? { actor: resolution.actor } : {}),
            comments: answers,
          }),
        );
      };
      void background().catch((error) => this.crashed(active, error));
      return { ok: true, runId };
    } catch (error) {
      // Nothing was started: the run stays paused, so only the ownership and the slot are dropped.
      this.active.get(runId)?.abandon();
      release();
      throw error;
    }
  }

  /** `issue-<alias>-<n>-<slug>.md`, with the slug recovered from the run's branch. */
  private specFileName(project: ProjectRuntime, run: RunRow, issue: Issue): string {
    const stem = `argonyx/${project.record.alias}-${run.issue_ref}-`;
    let slug = run.branch?.startsWith(stem) ? run.branch.slice(stem.length) : slugify(issue.title);
    if (run.run_seq > 1 && slug.endsWith(`-r${run.run_seq}`)) {
      slug = slug.slice(0, -`-r${run.run_seq}`.length);
    }
    return `issue-${project.record.alias}-${run.issue_ref}-${slug === "" ? "issue" : slug}.md`;
  }

  // ---- cancel, shutdown, sweep ---------------------------------------------------------------

  /** `actor` is who asked for the cancellation, when the provider can say. */
  async cancel(runId: string, rawReason: string, actor?: string): Promise<void> {
    // The reason is operator text: redact it once, before it is logged, thrown or stored.
    const reason = redact(rawReason);
    const active = this.active.get(runId);
    if (active) {
      this.deps.logger.info({ run_id: runId }, `cancelling run ${runId}: ${reason}`);
      active.cancellation = { reason, ...(actor !== undefined ? { actor } : {}) };
      active.controller.abort(new Error(reason));
      await active.done;
      return;
    }
    const run = this.store.getRun(runId);
    const project = run ? this.projects.get(run.project_id) : undefined;
    if (!run || this.store.getRunState(runId) !== "paused") return;
    this.store.appendRunEvent({
      runId,
      kind: "finished",
      outcome: "cancelled",
      reason,
      ...(actor !== undefined ? { actor } : {}),
    });
    if (!project) return;
    await this.unpinRestore(project.repoPath, runId);
    const stub = this.stubActive(project, run);
    const epoch = this.phase(runId);
    await this.mark(stub, "clear", "running", epoch);
    await this.mark(stub, "clear", "needs-human", epoch);
    this.settleDetached(runId, "cancelled");
  }

  private stubActive(project: ProjectRuntime, run: RunRow): ActiveRun {
    return {
      runId: run.run_id,
      project,
      issueRef: run.issue_ref,
      worktreePath: worktreeOfRow(project.repoPath, run.worktree_path ?? ""),
      branch: run.branch ?? "",
      controller: new AbortController(),
      shutdown: false,
      finalized: false,
      releaseSlot: () => {},
      done: Promise.resolve(),
      finish: () => {},
      abandon: () => {},
    };
  }

  private settleDetached(runId: string, outcome: SettledOutcome): void {
    for (const listener of this.listeners) {
      try {
        listener(runId, outcome);
      } catch (error) {
        this.deps.logger.error({ run_id: runId }, `onSettled listener threw: ${errorText(error)}`);
      }
    }
  }

  async shutdown(graceMs: number): Promise<void> {
    const running = [...this.active.values()];
    for (const a of running) {
      a.shutdown = true;
      a.controller.abort(new Error("shutdown"));
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(running.map((a) => a.done)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, graceMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    for (const a of running) {
      if (a.finalized) continue;
      // SQLite decides the cleanup policy, never the in-memory flag: a run can already have a
      // durable outcome while its own cleanup is still running.
      const durable = this.store.getRunState(a.runId);
      if (durable === "paused") {
        // A shutdown leaves a paused run paused and resumable.
        a.releaseSlot();
        a.finish("paused");
        continue;
      }
      if (durable !== undefined && durable !== "running") {
        // Another path owns this run's cleanup and finishes it; a second one would, for example,
        // remove the worktree a failed run keeps.
        this.deps.logger.info(
          { run_id: a.runId },
          `run ${a.runId} already ended ${durable}; its own cleanup finishes it`,
        );
        continue;
      }
      // It did not settle in time: close it ourselves; whatever the engine does later is ignored.
      try {
        this.store.appendRunEvent({
          runId: a.runId,
          kind: "finished",
          outcome: "interrupted",
          reason: "shutdown",
        });
      } catch (error) {
        // Not recorded, so not closed: drop the ownership only. The next startup sweep closes it.
        this.deps.logger.warn({ run_id: a.runId }, `could not close run: ${errorText(error)}`);
        a.abandon();
        continue;
      }
      a.releaseSlot();
      await this.interruptedPath(a);
      a.finish("interrupted");
    }
  }

  async sweep(projects: ProjectRuntime[]): Promise<SweepReport> {
    for (const p of projects) this.projects.set(p.record.project_id, p);
    return sweepRuns({
      store: this.store,
      git: this.git,
      logger: this.deps.logger,
      projects,
      owned: new Set(this.active.keys()),
    });
  }
}
