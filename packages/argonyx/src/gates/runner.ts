import type { Gate, SetupEntry } from "../config/project-settings.js";
import { DEFAULT_GATE_TIMEOUT_SECONDS } from "../config/project-settings.js";
import type { Machine } from "../core/machine.js";
import type { GateRunInput } from "../db/repositories/checks.js";
import type { Git } from "../git/types.js";
import { gateEnv } from "./env.js";
import { matchesAny } from "./globs.js";
import { onPath, resolveShell } from "./shell.js";
import { changedSinceBase, diffSnapshots, snapshotWorktree } from "./snapshot.js";
import { redactedTail } from "./tail.js";

export interface GateRunResult {
  name: string;
  ran: boolean;
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  worktreeUnchanged: boolean;
  /** The last 4000 characters of the combined output. */
  output: string;
  /** The timeout that applied, for the limit notice. */
  timeoutSeconds: number;
  /** Set for a failure that is not a plain non-zero exit. */
  reason?: "worktree_modified" | "timed_out" | "no_shell" | "spawn_failed" | "cancelled";
  /** The paths a gate changed, for `worktree_modified`. */
  changedPaths?: string[];
}

export interface GateRecorder {
  recordGateRun(input: GateRunInput): void;
}

export interface RunGatesOptions {
  gates: ReadonlyArray<Gate | SetupEntry>;
  /** `setup` names rows `setup:<name>`; setup entries have no `when_changed`. */
  kind?: "gate" | "setup";
  worktreePath: string;
  baseSha: string;
  git: Git;
  recorder: GateRecorder;
  stepId: string;
  signal?: AbortSignal;
  /** Stop at the first failure. Default true. */
  stopOnFail?: boolean;
  /** The environment and process runner gates run with; passed in, never read here. */
  machine: Machine;
  killGraceMs?: number;
}

/**
 * Runs the listed gates (or setup commands) in order. Each runs under three rules: it may not
 * change the worktree, it runs with a timeout, and its command text comes from the caller (the
 * project's settings in the config folder), never from issue text or agent output.
 */
export async function runGates(opts: RunGatesOptions): Promise<GateRunResult[]> {
  const results: GateRunResult[] = [];
  const kind = opts.kind ?? "gate";
  const stopOnFail = opts.stopOnFail ?? true;
  let changed: string[] | undefined;
  for (const gate of opts.gates) {
    const name = kind === "setup" ? `setup:${gate.name}` : gate.name;
    const timeoutSeconds = gate.timeout_seconds ?? DEFAULT_GATE_TIMEOUT_SECONDS;
    const base = { name, timeoutSeconds, exitCode: null, timedOut: false };
    const whenChanged = kind === "gate" ? (gate as Gate).when_changed : undefined;
    if (whenChanged !== undefined) {
      changed ??= await changedSinceBase(opts.worktreePath, opts.baseSha, opts.git);
      if (!changed.some((path) => matchesAny(path, whenChanged))) {
        results.push({
          ...base,
          ran: false,
          passed: true,
          durationMs: 0,
          worktreeUnchanged: true,
          output: "",
        });
        continue;
      }
    }
    const result = await runOne(opts, gate, name, timeoutSeconds);
    results.push(result);
    changed = undefined;
    if (!result.passed && stopOnFail) break;
  }
  return results;
}

async function runOne(
  opts: RunGatesOptions,
  gate: Gate | SetupEntry,
  name: string,
  timeoutSeconds: number,
): Promise<GateRunResult> {
  const record = (r: GateRunResult, shell: string, full?: string): GateRunResult => {
    opts.recorder.recordGateRun({
      stepId: opts.stepId,
      name,
      command: gate.run,
      shell,
      exitCode: r.exitCode,
      durationMs: r.durationMs,
      timedOut: r.timedOut,
      output: full ?? r.output,
      worktreeUnchanged: r.worktreeUnchanged,
    });
    return r;
  };
  const { machine } = opts;
  const resolved = resolveShell(gate.shell, gate.run, (name) => onPath(name, machine));
  const failed = (output: string, reason: GateRunResult["reason"]): GateRunResult => ({
    name,
    ran: true,
    passed: false,
    exitCode: null,
    durationMs: 0,
    timedOut: false,
    worktreeUnchanged: true,
    output,
    timeoutSeconds,
    ...(reason !== undefined ? { reason } : {}),
  });
  if (!resolved.ok) return record(failed(resolved.error, "no_shell"), gate.shell ?? "sh");

  const before = await snapshotWorktree(opts.worktreePath, opts.git);
  const run = await machine.processRunner({
    file: resolved.file,
    args: resolved.args,
    windowsVerbatimArguments: resolved.verbatim,
    cwd: opts.worktreePath,
    env: gateEnv(machine.env),
    timeoutMs: timeoutSeconds * 1000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.killGraceMs !== undefined ? { killGraceMs: opts.killGraceMs } : {}),
  });
  const after = await snapshotWorktree(opts.worktreePath, opts.git);
  const changedPaths = await diffSnapshots(before, after, opts.worktreePath, opts.git);
  const unchanged = changedPaths.length === 0;

  let reason: GateRunResult["reason"];
  if (run.spawnError !== undefined) reason = "spawn_failed";
  else if (run.aborted) reason = "cancelled";
  else if (run.timedOut) reason = "timed_out";
  else if (!unchanged) reason = "worktree_modified";
  const output = redactedTail(run.spawnError !== undefined ? run.spawnError : run.output);
  return record(
    {
      name,
      ran: true,
      passed: run.exitCode === 0 && !run.timedOut && !run.aborted && unchanged,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      timedOut: run.timedOut,
      worktreeUnchanged: unchanged,
      output,
      timeoutSeconds,
      ...(reason !== undefined ? { reason } : {}),
      ...(!unchanged ? { changedPaths } : {}),
    },
    resolved.label,
    run.spawnError !== undefined ? run.spawnError : run.output,
  );
}
