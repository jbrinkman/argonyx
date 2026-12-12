import type { Gate } from "../config/project-settings.js";
import { DEFAULT_GATE_TIMEOUT_SECONDS, PROJECT_SETTINGS_FILE } from "../config/project-settings.js";
import type { Guard, GuardInput, GuardVerdict } from "../engine/guards.js";
import { emitLimitNotice } from "../engine/notices.js";
import type { RunContext } from "../engine/types.js";
import type { ProcessRunner } from "../gates/process.js";
import { type GateRunResult, runGates } from "../gates/runner.js";
import type { Git } from "../git/types.js";

export type GateListName = "after_each_task" | "final";

export function isGateListName(name: string): name is GateListName {
  return name === "after_each_task" || name === "final";
}

interface GateSource {
  gates: Gate[];
  /** Where each gate's `timeout_seconds` is set, for the limit notice. */
  locator: (index: number, gate: Gate) => string;
  adjust?: string[];
}

function failureLine(r: GateRunResult): string {
  const head =
    r.reason === "timed_out"
      ? `${r.name}: timed out after ${r.timeoutSeconds} seconds`
      : r.reason === "worktree_modified"
        ? `${r.name}: changed the worktree (${(r.changedPaths ?? []).join(", ")}); gates must not modify files, so run formatters in check mode`
        : r.reason === "no_shell" || r.reason === "spawn_failed"
          ? `${r.name}: could not start (${r.output.trim()})`
          : `${r.name}: exit code ${r.exitCode ?? "none"}`;
  const out = r.output.trim();
  return out === "" || r.reason === "no_shell" || r.reason === "spawn_failed"
    ? head
    : `${head}\n${out}`;
}

/** The text an agent sees for the gate results: one line per gate, output for failures. */
export function formatGateResults(results: readonly GateRunResult[]): string {
  if (results.length === 0) return "no gates ran";
  return results
    .map((r) => {
      if (!r.ran) return `${r.name}: skipped (no matching changes)`;
      return r.passed ? `${r.name}: passed` : `${r.name}: FAILED - ${failureLine(r)}`;
    })
    .join("\n");
}

async function execute(
  input: GuardInput,
  source: GateSource,
  git: Git,
  exec?: ProcessRunner,
): Promise<GateRunResult[]> {
  const { ctx, deps } = input;
  const results = await runGates({
    gates: source.gates,
    worktreePath: input.worktreePath,
    baseSha: ctx.baseSha,
    git,
    recorder: deps.store,
    stepId: input.stepId,
    signal: ctx.signal,
    ...(exec ? { exec } : {}),
  });
  results.forEach((r) => {
    if (!r.timedOut) return;
    const index = source.gates.findIndex((g) => g.name === r.name);
    const gate = source.gates[index];
    emitLimitNotice(deps, ctx, {
      key: "gate_timeout_seconds",
      scope: `run ${ctx.runId}, step ${input.stepId}, gate ${r.name}`,
      value: r.timeoutSeconds,
      source: gate?.timeout_seconds === undefined ? "code_default" : "gate",
      locator:
        gate === undefined || gate.timeout_seconds === undefined
          ? `code default (${DEFAULT_GATE_TIMEOUT_SECONDS} seconds)`
          : source.locator(index, gate),
      effect: `the gate was killed after ${r.timeoutSeconds} seconds and counted as failed.`,
      adjust: source.adjust ?? [
        `set timeout_seconds on gate "${r.name}" in ${PROJECT_SETTINGS_FILE}`,
      ],
    });
  });
  return results;
}

function verdictOf(results: readonly GateRunResult[]): GuardVerdict {
  const failed = results.filter((r) => !r.passed);
  const evidence = { results };
  if (failed.length === 0) {
    return { outcome: "pass", reason: formatGateResults(results), evidence };
  }
  return {
    outcome: "retry",
    reason: `gates failed:\n${failed.map(failureLine).join("\n")}`,
    evidence,
  };
}

function listSource(input: GuardInput, list: GateListName): GateSource {
  return {
    gates: input.deps.projectSettings.gates[list],
    locator: (i) => `${PROJECT_SETTINGS_FILE}: gates.${list}[${i}].timeout_seconds`,
  };
}

/** The verdict for a list that has no gates: `final` fails (D8), `after_each_task` passes with a warning. */
function emptyList(input: GuardInput, list: GateListName): GuardVerdict {
  if (list === "final") {
    return {
      outcome: "fail",
      reason: `no_gates_configured: gates.final is empty in ${PROJECT_SETTINGS_FILE}`,
    };
  }
  input.deps.logger.warn(
    { run_id: input.ctx.runId, list },
    `gates.${list} is empty in ${PROJECT_SETTINGS_FILE}; no gates ran`,
  );
  return { outcome: "pass", reason: `warning: gates.${list} is empty; no gates ran` };
}

/** `gates.after_each_task` and `gates.final`: post guards that run the list. */
export function gateListGuard(list: GateListName, git: Git, exec?: ProcessRunner): Guard {
  return {
    name: `gates.${list}`,
    async evaluate(input) {
      // An agent that stops to ask for a plan change has unfinished work; its gates are not the point.
      if ((input.result as { status?: unknown } | undefined)?.status === "replan") {
        return { outcome: "pass", reason: "replan requested; the gates were not run" };
      }
      const source = listSource(input, list);
      if (source.gates.length === 0) return emptyList(input, list);
      return verdictOf(await execute(input, source, git, exec));
    },
  };
}

/** Results of `gates_run`, read by `gates_verify` of the same attempt (the same step row). */
const stored = new WeakMap<RunContext, Map<string, GateRunResult[]>>();

/** Pre guard: runs the list, stores the results, and shows them to the agent. */
export function gatesRunGuard(list: GateListName, git: Git, exec?: ProcessRunner): Guard {
  return {
    name: `gates_run:${list}`,
    async evaluate(input) {
      const source = listSource(input, list);
      if (source.gates.length === 0) return emptyList(input, list);
      const results = await execute(input, source, git, exec);
      const byStep = stored.get(input.ctx) ?? new Map<string, GateRunResult[]>();
      stored.set(input.ctx, byStep);
      byStep.set(input.stepId, results);
      return {
        outcome: "pass",
        reason: results.every((r) => r.passed)
          ? "gates passed"
          : "gates failed; the agent was told",
        evidence: { results },
        addInputs: { gate_results: formatGateResults(results) },
      };
    },
  };
}

/** Post guard: a step cannot report anything but `fail` over a failing gate. */
export function gatesVerifyGuard(list: GateListName): Guard {
  return {
    name: `gates_verify:${list}`,
    async evaluate(input) {
      if (input.deps.projectSettings.gates[list].length === 0) {
        return { outcome: "pass", reason: `gates.${list} is empty; nothing to verify` };
      }
      const results = stored.get(input.ctx)?.get(input.stepId);
      if (!results) {
        return { outcome: "fail", reason: `gates_verify:${list} ran without gates_run:${list}` };
      }
      const failing = results.filter((r) => !r.passed);
      const status = (input.result as { status?: unknown } | undefined)?.status;
      if (failing.length > 0 && status !== "fail") {
        return {
          outcome: "retry",
          reason: `gates failed; the reported status must be fail:\n${failing.map(failureLine).join("\n")}`,
          evidence: { results },
        };
      }
      return { outcome: "pass", reason: "the reported status agrees with the gates" };
    },
  };
}

/** A command declared in a workflow: one gate through the same runner and verdict mapping. */
export function commandGuard(
  command: { name: string; run: string; shell?: string; whenChanged?: string[] },
  git: Git,
  exec?: ProcessRunner,
): Guard {
  const gate: Gate = {
    name: command.name,
    run: command.run,
    ...(command.shell !== undefined ? { shell: command.shell } : {}),
    ...(command.whenChanged !== undefined ? { when_changed: command.whenChanged } : {}),
  };
  return {
    name: `command:${command.name}`,
    async evaluate(input) {
      const source: GateSource = {
        gates: [gate],
        locator: () => input.ctx.workflow.provenance.locator,
        adjust: [
          `a workflow command has no timeout setting; declare it as a gate with timeout_seconds in ${PROJECT_SETTINGS_FILE}`,
        ],
      };
      return verdictOf(await execute(input, source, git, exec));
    },
  };
}
