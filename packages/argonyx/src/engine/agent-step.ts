import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRunResult, AgentRunSpec, ThinkingLevel } from "@argonyx/subagents";
import type { ResolvedLimit } from "../config/limits.js";
import type { AgentDef } from "../definitions/resolve.js";
import type { AgentStep } from "../definitions/schemas.js";
import { applyGuards, type GuardEntry, guardEntryName, type WorktreeSnapshot } from "./guards.js";
import { effectiveStepTimeout, lowered } from "./limits.js";
import { recordingHooks } from "./recording.js";
import {
  baselineOf,
  emit,
  type Flow,
  failFlow,
  finishStep,
  OK,
  openStep,
  type RunState,
  stop,
  storeResult,
} from "./run-state.js";
import { buildTaskPrompt, renderRunInput } from "./task-prompt.js";
import type { EngineDeps } from "./types.js";

export interface AgentStepEnv {
  step: AgentStep;
  path: string;
  parent?: string;
  /** The position is reached again after a budget grant. */
  retrying: boolean;
  /** The task's scope globs, given to guards as `taskScope` (spec 12). */
  taskScope?: string[];
  /** Named inputs the caller adds after the step's own, already delimited where they need it. */
  extraInputs?: Array<[string, string]>;
  /** Replaces the engine's tool policy for this step, for a step whose scope came from a plan. */
  toolPolicy?: EngineDeps["toolPolicy"];
  /** A snapshot taken once for a caller that runs several attempts of one task (spec 12). */
  snapshot?: WorktreeSnapshot;
  /**
   * The step does not commit, but its caller commits the result later (a planned task): ask once
   * for a missing `commit_message` inside this attempt, as a committing step does.
   */
  recoverCommitMessage?: boolean;
}

/**
 * Runs exactly one attempt and hands the outcome back instead of looping (spec 12): the caller
 * owns attempts, acceptance, and what counts against which budget.
 */
export interface OnceOptions {
  feedback?: string;
  maxAttempts: ResolvedLimit;
  /** Attempts the caller has counted, this one included, for the timeout notice. */
  used: number;
}

export type OnceResult =
  | { k: "attempted"; stepId: string; resultHash: string; result: Record<string, unknown> }
  | { k: "retry"; stepId: string; reason: string }
  /** A guard asked for a punch-out; the caller decides how the run pauses. */
  | { k: "punch_out"; stepId: string; punchOut: string; reason: string };

type Attempt =
  | { k: "ok"; resultHash: string; result: Record<string, unknown>; commit?: string }
  | { k: "retry"; reason: string; guard?: string }
  | { k: "fail"; reason: string }
  | { k: "punch_out"; punchOut: string; reason: string; guard?: string }
  | { k: "cancelled" };

/** The read-only tools a message correction runs with, so the worktree cannot change. */
const CORRECTION_TOOLS = ["read", "grep", "find", "ls"];
const CORRECTION_SCHEMA = {
  type: "object",
  required: ["commit_message"],
  properties: { commit_message: { type: "string" } },
};
const CORRECTION_TASK =
  "The changes are already made and the work is complete. Reply with only the Conventional Commit message for them in commit_message. Do not change any file.";

const REFERENCE = /\$\{\{\s*(run\.input|steps\.([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.artifact)\s*\}\}/g;

/** Expands the step's `gates` shorthand into the pre and post guards it stands for. */
export function expandGuards(step: AgentStep): { pre: GuardEntry[]; post: GuardEntry[] } {
  const pre: GuardEntry[] = [...(step.guards?.pre ?? [])];
  const post: GuardEntry[] = [...(step.guards?.post ?? [])];
  if (step.gates !== undefined) {
    pre.push(`gates_run:${step.gates}`);
    post.push(`gates_verify:${step.gates}`);
  }
  return { pre, post };
}

export function resolveModel(
  r: RunState,
  agent: AgentDef,
): { ok: true; model: string } | { ok: false; reason: string } {
  const { profile, allowedModels } = r.deps;
  let model: string | undefined = agent.model;
  if (model === undefined) {
    if (agent.tier === undefined) {
      return { ok: false, reason: `agent ${agent.name} sets neither a tier nor a model` };
    }
    model = Object.hasOwn(profile.tiers, agent.tier) ? profile.tiers[agent.tier] : undefined;
    if (model === undefined) {
      return {
        ok: false,
        reason: `profile "${profile.name}" maps no model for tier "${agent.tier}" (agent ${agent.name})`,
      };
    }
  }
  if (allowedModels.length > 0 && !allowedModels.includes(model)) {
    return {
      ok: false,
      reason: `model ${model} (agent ${agent.name}) is not in allowed_models: ${allowedModels.join(", ")}`,
    };
  }
  return { ok: true, model };
}

function resolveInputs(
  r: RunState,
  step: AgentStep,
): { ok: true; inputs: Array<[string, string]> } | { ok: false; reason: string } {
  const out: Array<[string, string]> = [];
  for (const [name, template] of Object.entries(step.inputs ?? {})) {
    let missing: string | undefined;
    const text = template.replace(REFERENCE, (_all, whole: string, stepId?: string) => {
      if (whole === "run.input") return renderRunInput(r.ctx.input);
      const artifact = stepId === undefined ? undefined : r.artifacts.get(stepId);
      if (artifact === undefined) missing = stepId;
      return artifact ?? "";
    });
    if (missing !== undefined) {
      return { ok: false, reason: `unresolved_input:${name}: step ${missing} has no artifact` };
    }
    out.push([name, text]);
  }
  return { ok: true, inputs: out };
}

/** Writes each referenced skill to a per-run directory outside the worktree. */
async function writeSkills(
  r: RunState,
  agent: AgentDef,
): Promise<{ dir?: string; paths: string[]; missing?: string }> {
  if (agent.skills.length === 0) return { paths: [] };
  const dir = await mkdtemp(join(r.deps.tmpDir, "argonyx-skills-"));
  const paths: string[] = [];
  try {
    for (const name of agent.skills) {
      const skill = r.deps.definitions.skills.get(name);
      if (!skill) return { dir, paths, missing: name };
      const skillDir = join(dir, name);
      await mkdir(skillDir, { recursive: true });
      const header = `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n`;
      await writeFile(join(skillDir, "SKILL.md"), header + skill.body);
      paths.push(skillDir);
    }
  } catch (error) {
    // The caller never receives `dir` on a throw, so its cleanup cannot remove it.
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { dir, paths };
}

function feedbackOf(result: AgentRunResult): string {
  switch (result.status) {
    case "invalid_result":
      return `The previous attempt submitted an invalid result: ${result.errors.join("; ")}`;
    case "timeout":
      return "The previous attempt timed out before it submitted a result.";
    case "error":
      return `The previous attempt failed: ${result.error.message}`;
    default:
      return "";
  }
}

/** Runs one agent step: attempts, guards, retries with feedback, and exhaustion. */
export async function runAgentStep(r: RunState, env: AgentStepEnv): Promise<Flow> {
  return (await runAgentCore(r, env)) as Flow;
}

/** One attempt of an agent step, for a caller that owns the attempt loop. */
export function runAgentOnce(
  r: RunState,
  env: AgentStepEnv,
  once: OnceOptions,
): Promise<Flow | OnceResult> {
  return runAgentCore(r, env, once);
}

async function runAgentCore(
  r: RunState,
  env: AgentStepEnv,
  once?: OnceOptions,
): Promise<Flow | OnceResult> {
  const { deps, ctx } = r;
  const { step, path } = env;
  const agent = deps.definitions.agents.get(step.agent);
  const stepScope = `run ${ctx.runId}, step ${path} (agent ${step.agent})`;

  const fail = (reason: string, stepId?: string): Flow => {
    if (stepId !== undefined) finishStep(r, stepId, "failed", { reason });
    return failFlow(r, reason, stepId);
  };
  const opened = (attempt: number) =>
    openStep(r, {
      path,
      stepKey: step.id,
      kind: "agent",
      agent: step.agent,
      attempt,
      ...(env.parent !== undefined ? { parent: env.parent } : {}),
    });

  let attempt = r.attempts.get(path) ?? 0;
  if (!agent) {
    const o = opened(attempt + 1);
    return o.ok ? fail(`unknown_agent:${step.agent}`, o.stepId) : o.flow;
  }
  const model = resolveModel(r, agent);
  if (!model.ok) {
    const o = opened(attempt + 1);
    return o.ok ? fail(model.reason, o.stepId) : o.flow;
  }
  const inputs = resolveInputs(r, step);
  if (!inputs.ok) {
    const o = opened(attempt + 1);
    return o.ok ? fail(inputs.reason, o.stepId) : o.flow;
  }

  const workflowLocator = ctx.workflow.provenance.locator;
  const timeout = effectiveStepTimeout(
    deps.limits.step_timeout_seconds,
    step,
    agent,
    `${workflowLocator}: steps.${step.id}.timeout_seconds`,
  );
  const maxAttempts = once?.maxAttempts ?? lowered(deps.limits.max_attempts, undefined);
  const base = baselineOf(r, path).attempts;
  const guards = expandGuards(step);
  const skills = await writeSkills(r, agent);

  try {
    if (skills.missing !== undefined) {
      const o = opened(attempt + 1);
      return o.ok ? fail(`unknown_skill:${skills.missing}`, o.stepId) : o.flow;
    }
    const promptVersionId = deps.store.upsertPromptVersion({
      agent: agent.name,
      sourceLayer: agent.provenance.layer,
      promptText: agent.prompt,
      settings: {
        tier: agent.tier,
        model: model.model,
        thinking: agent.thinking,
        tools: agent.tools,
      },
    });

    const policy = env.toolPolicy ?? deps.toolPolicy;
    // One baseline for the whole step: a file a guard flagged on an earlier attempt must not
    // become the baseline of the next one.
    const snapshot =
      env.snapshot ?? (deps.snapshot ? await deps.snapshot(ctx.worktreePath) : undefined);
    // A step with a scope guard keeps the worktree as it was before its first attempt, so a
    // resume after a scope failure can restore it (the pause carries this tree).
    let scopeTree: string | undefined;
    if (!once && [...guards.pre, ...guards.post].some((g) => guardEntryName(g) === "scope")) {
      const print = await deps.worktree.fingerprint(ctx.worktreePath);
      if (!print.ok) {
        const o = opened(attempt + 1);
        return o.ok ? fail(`scope_baseline_failed: ${print.error}`, o.stepId) : o.flow;
      }
      scopeTree = print.tree;
    }
    // Set when the scope guard retries or punches out on any attempt of this step run.
    let scopeFailed = false;
    let feedback: string | undefined = once?.feedback;
    // Messages already stored per step, so a second session in the same attempt (the correction)
    // is stored after the first one's messages instead of overwriting their positions.
    const storedMessages = new Map<string, number>();
    const invoke = async (s: AgentRunSpec, stepId: string): Promise<AgentRunResult> => {
      const recorder = recordingHooks(
        deps.store,
        { stepId, promptVersionId },
        {
          logger: deps.logger,
          now: deps.now,
          historyBase: storedMessages.get(stepId) ?? 0,
          ...(policy ? { beforeToolCall: (call) => policy(call, ctx) } : {}),
        },
      );
      try {
        return await deps.runAgent(
          s,
          recorder.hooks,
          ctx.signal,
          deps.modelRuntime ? { modelRuntime: deps.modelRuntime } : {},
        );
      } finally {
        storedMessages.set(stepId, (storedMessages.get(stepId) ?? 0) + recorder.stored());
      }
    };
    for (;;) {
      attempt += 1;
      r.attempts.set(path, attempt);
      const o = opened(attempt);
      if (!o.ok) return o.flow;
      const stepId = o.stepId;

      const runAttempt = async (): Promise<Attempt> => {
        const guardBase = {
          stepId,
          agent: step.agent,
          worktreePath: ctx.worktreePath,
          attempt,
          ...(snapshot ? { snapshotBefore: snapshot } : {}),
          ...(env.taskScope !== undefined ? { taskScope: env.taskScope } : {}),
        };

        const pre = await applyGuards(deps, ctx, guards.pre, { ...guardBase, phase: "pre" });
        if (pre.k !== "pass") return pre;
        const named: Array<[string, string]> = [
          ...inputs.inputs,
          ...(env.extraInputs ?? []),
          ...Object.entries(pre.addInputs),
        ];
        if (feedback !== undefined) named.push(["feedback", feedback]);

        const spec: AgentRunSpec = {
          name: agent.name,
          cwd: ctx.worktreePath,
          model: model.model,
          ...(agent.thinking !== undefined ? { thinking: agent.thinking as ThinkingLevel } : {}),
          promptAppend: agent.prompt,
          tools: agent.tools,
          skills: skills.paths,
          contextFiles: agent.projectContext ? "project" : "none",
          task: buildTaskPrompt(ctx.input, named),
          resultSchema: agent.result,
          ...(deps.shell ? { bashOperations: deps.shell } : {}),
          limits: {
            stepTimeoutMs: timeout.value * 1000,
            maxResultRetries: deps.limits.max_result_retries.value,
          },
        };
        const startedAt = deps.now().getTime();
        const run = await invoke(spec, stepId);

        if (run.status === "aborted" || ctx.signal.aborted) return { k: "cancelled" };
        if (run.status === "timeout") {
          const remaining = Math.max(0, maxAttempts.value - (once?.used ?? attempt - base));
          emit(r, {
            key: "step_timeout_seconds",
            scope: stepScope,
            value: timeout.value,
            source: timeout.source,
            locator: timeout.locator,
            ...(timeout.ceiling !== undefined ? { ceiling: timeout.ceiling } : {}),
            effect: `the step was stopped after ${timeout.value} seconds and counted as a failed attempt; ${remaining} attempt${remaining === 1 ? "" : "s"} remain${remaining === 1 ? "s" : ""}.`,
            adjust: [],
          });
          return { k: "retry", reason: feedbackOf(run) };
        }
        if (run.status !== "completed") return { k: "retry", reason: feedbackOf(run) };

        const envelope = run.envelope;
        if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
          return { k: "retry", reason: "The result must be a JSON object." };
        }
        const result = envelope as Record<string, unknown>;
        const artifact = typeof result.artifact === "string" ? result.artifact : undefined;
        const resultHash = storeResult(r, step.id, result, artifact);

        const post = await applyGuards(deps, ctx, guards.post, {
          ...guardBase,
          phase: "post",
          result,
        });
        if (post.k !== "pass") return post;

        // Asks once, read-only, for the missing message of work that is already done. It runs inside
        // this attempt, under what is left of the attempt's own time, and never counts as an attempt.
        const askForMessage = async (): Promise<{ cancelled: true } | { message?: string }> => {
          const remainingMs = timeout.value * 1000 - (deps.now().getTime() - startedAt);
          if (remainingMs <= 0) return {};
          const summary = typeof result.summary === "string" ? result.summary : undefined;
          const asked = await invoke(
            {
              ...spec,
              tools: [...CORRECTION_TOOLS],
              resultSchema: CORRECTION_SCHEMA,
              limits: { ...spec.limits, stepTimeoutMs: remainingMs },
              task: buildTaskPrompt(ctx.input, [
                ...named.filter(([name]) => name !== "feedback"),
                ...(summary !== undefined
                  ? ([["summary", summary]] as Array<[string, string]>)
                  : []),
                ["correction", CORRECTION_TASK],
              ]),
            },
            stepId,
          );
          if (asked.status === "aborted" || ctx.signal.aborted) return { cancelled: true };
          const reply = asked.status === "completed" ? asked.envelope : undefined;
          const message =
            typeof reply === "object" && reply !== null && !Array.isArray(reply)
              ? (reply as Record<string, unknown>).commit_message
              : undefined;
          return typeof message === "string" ? { message } : {};
        };

        let commit: string | undefined;
        let accepted = result;
        if (step.commit && deps.commitAccepted) {
          const message =
            typeof result.commit_message === "string" ? result.commit_message : undefined;
          let committed = await deps.commitAccepted(ctx.worktreePath, message);
          if (!committed.ok && committed.reason === "no_message") {
            const again = await askForMessage();
            if ("cancelled" in again) return { k: "cancelled" };
            committed = await deps.commitAccepted(ctx.worktreePath, again.message);
          }
          if (!committed.ok) return { k: "retry", reason: committed.feedback };
          commit = committed.sha;
        } else if (
          env.recoverCommitMessage &&
          deps.commitAccepted &&
          typeof result.commit_message !== "string"
        ) {
          // The caller commits at acceptance. Probing without a message commits nothing: it only
          // says whether there are changes that would need one.
          const probe = await deps.commitAccepted(ctx.worktreePath, undefined);
          if (!probe.ok && probe.reason === "no_message") {
            const again = await askForMessage();
            if ("cancelled" in again) return { k: "cancelled" };
            if (again.message !== undefined)
              accepted = { ...result, commit_message: again.message };
          }
        }
        return {
          k: "ok",
          resultHash,
          result: accepted,
          ...(commit !== undefined ? { commit } : {}),
        };
      };
      const outcome = await runAttempt();
      if ((outcome.k === "retry" || outcome.k === "punch_out") && outcome.guard === "scope") {
        scopeFailed = true;
      }

      switch (outcome.k) {
        case "ok":
          if (once) {
            return {
              k: "attempted",
              stepId,
              resultHash: outcome.resultHash,
              result: outcome.result,
            };
          }
          finishStep(r, stepId, "completed", {
            resultHash: outcome.resultHash,
            ...(outcome.commit !== undefined ? { reason: `commit ${outcome.commit}` } : {}),
          });
          return OK;
        case "cancelled":
          finishStep(r, stepId, "cancelled");
          return stop({ state: "cancelled" });
        case "fail":
          return fail(outcome.reason, stepId);
        case "punch_out": {
          finishStep(r, stepId, "punched_out", { reason: outcome.reason });
          if (once) {
            return { k: "punch_out", stepId, punchOut: outcome.punchOut, reason: outcome.reason };
          }
          const restoreTree = scopeFailed ? scopeTree : undefined;
          if (restoreTree !== undefined) await pinScopeTree(r, restoreTree);
          return pauseAt(r, outcome.punchOut, outcome.reason, stepId, path, path, restoreTree);
        }
        case "retry": {
          if (once) {
            deps.store.appendStepEvent({
              stepId,
              kind: "retry",
              outcome: "retry",
              reason: outcome.reason,
            });
            return { k: "retry", stepId, reason: outcome.reason };
          }
          if (attempt - base >= maxAttempts.value) {
            finishStep(r, stepId, "exhausted", { reason: outcome.reason });
            const punchOut = step.onExhausted;
            const paused = punchOut !== undefined && punchOut !== "fail";
            emit(r, {
              key: "max_attempts",
              scope: stepScope,
              value: maxAttempts.value,
              source: maxAttempts.source,
              locator: maxAttempts.locator,
              ...(maxAttempts.ceiling !== undefined ? { ceiling: maxAttempts.ceiling } : {}),
              effect: paused
                ? `the step failed ${maxAttempts.value} times and has no attempts left; the run paused at punch-out ${punchOut}, and approval grants a fresh attempt budget.`
                : `the step failed ${maxAttempts.value} times and has no attempts left; the run failed.`,
              adjust: [],
            });
            const reason = `attempts_exhausted:${step.id}: ${outcome.reason}`;
            if (paused) {
              const restoreTree = scopeFailed ? scopeTree : undefined;
              if (restoreTree !== undefined) await pinScopeTree(r, restoreTree);
              return pauseAt(r, punchOut, reason, stepId, path, path, restoreTree);
            }
            return failFlow(r, reason, stepId);
          }
          deps.store.appendStepEvent({
            stepId,
            kind: "retry",
            outcome: "retry",
            reason: outcome.reason,
          });
          feedback = outcome.reason;
        }
      }
    }
  } finally {
    if (skills.dir) await rm(skills.dir, { recursive: true, force: true });
  }
}

/**
 * Keeps the tree a scope-failure pause will restore reachable until the pause resolves. A refused
 * pin does not change the pause: it is reported as a notice and never thrown.
 */
async function pinScopeTree(r: RunState, tree: string): Promise<void> {
  const pinned = await r.deps.worktree.pin(r.ctx.worktreePath, r.ctx.runId, tree);
  if (!pinned.ok) {
    r.notices.push(
      `The saved worktree state could not be pinned (${pinned.error}); approval may fail if git prunes it.`,
    );
  }
}

/**
 * Appends the `paused` event and returns the paused outcome. `restoreTree` is set only for a pause
 * that came from a scope failure: approval restores the worktree to it before the step runs again.
 */
export function pauseAt(
  r: RunState,
  punchOut: string,
  reason: string,
  stepId: string,
  path: string,
  budgetKey: string | undefined,
  restoreTree?: string,
): Flow {
  const { deps, ctx } = r;
  if (!Object.hasOwn(ctx.workflow.punchOuts, punchOut)) {
    return failFlow(r, `undeclared_punch_out:${punchOut}`, stepId);
  }
  const message = (ctx.workflow.punchOuts[punchOut] as { message: string }).message;
  deps.store.appendRunEvent({
    runId: ctx.runId,
    kind: "paused",
    punchOut,
    reason,
    detail: {
      punch_out: punchOut,
      message,
      resume: {
        ...(budgetKey === undefined
          ? { kind: "continue", path }
          : { kind: "retry", path, budgetKey }),
        ...(restoreTree !== undefined ? { restoreTree } : {}),
      },
    },
  });
  return stop({
    state: "paused",
    punchOut,
    message,
    stepId,
    ...(r.notices.length > 0 ? { notices: [...r.notices] } : {}),
  });
}
