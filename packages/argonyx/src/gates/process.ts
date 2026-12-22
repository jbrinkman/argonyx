import { spawn } from "node:child_process";

export const OUTPUT_CAP_BYTES = 1024 * 1024;
export const KILL_GRACE_MS = 5000;
/** How long output may keep arriving after the shell has exited. */
export const DRAIN_MS = 1500;

export interface ProcessSpec {
  file: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  input?: string;
  signal?: AbortSignal;
  /** Pass the arguments to the process unquoted (Windows only; needed for `cmd /s /c`). */
  windowsVerbatimArguments?: boolean;
  /** Time between SIGTERM and SIGKILL. */
  killGraceMs?: number;
  /** Time to wait for output after the process exits, before finalizing. */
  drainMs?: number;
}

export interface ProcessResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  /** stdout and stderr in arrival order, capped to the last 1 MiB. */
  output: string;
  durationMs: number;
  spawnError?: string;
}

/** Longest wait for one Windows taskkill to exit before the caller moves on. */
export const TASKKILL_WAIT_MS = 5000;

/**
 * Kills the process tree. On Windows it resolves when taskkill exits or errors, or after
 * TASKKILL_WAIT_MS, so the caller can wait for descendants to be gone. POSIX is synchronous.
 */
function killTree(
  platform: NodeJS.Platform,
  pid: number,
  signal: "SIGTERM" | "SIGKILL",
): Promise<void> | undefined {
  if (platform === "win32") {
    return new Promise<void>((resolve) => {
      const bound = setTimeout(resolve, TASKKILL_WAIT_MS);
      const settle = () => {
        clearTimeout(bound);
        resolve();
      };
      try {
        const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.on("error", settle);
        killer.on("exit", settle);
      } catch {
        settle();
      }
    });
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
  return undefined;
}

/** Runs one command. Code that runs project commands takes this so unit tests can script it. */
export type ProcessRunner = (spec: ProcessSpec) => Promise<ProcessResult>;

/**
 * The real `ProcessRunner`: one command with no outer shell, a timeout, and a process-tree kill on
 * expiry or abort. `platform` picks the kill and detach rules; nothing here reads the machine.
 */
export function nodeProcessRunner(options: { platform: NodeJS.Platform }): ProcessRunner {
  return (spec) => runOne(options.platform, spec);
}

function runOne(platform: NodeJS.Platform, spec: ProcessSpec): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks: Buffer[] = [];
    let size = 0;
    const keep = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      while (size > OUTPUT_CAP_BYTES && chunks.length > 1) size -= chunks.shift()?.length ?? 0;
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spec.file, [...spec.args], {
        cwd: spec.cwd,
        env: spec.env,
        detached: platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (error) {
      resolve({
        exitCode: null,
        timedOut: false,
        aborted: false,
        output: "",
        durationMs: 0,
        spawnError: String(error),
      });
      return;
    }
    let timedOut = false;
    let aborted = false;
    let escalate: NodeJS.Timeout | undefined;
    const pendingKills: Promise<void>[] = [];
    const track = (kill: Promise<void> | undefined): void => {
      if (kill !== undefined) pendingKills.push(kill);
    };
    const stop = (): void => {
      if (child.pid === undefined) return;
      track(killTree(platform, child.pid, "SIGTERM"));
      escalate = setTimeout(() => {
        if (child.pid !== undefined) track(killTree(platform, child.pid, "SIGKILL"));
      }, spec.killGraceMs ?? KILL_GRACE_MS);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, spec.timeoutMs);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    if (spec.signal?.aborted) onAbort();
    else spec.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.stdin?.on("error", () => {});
    child.stdin?.end(spec.input);
    let done = false;
    let drained = false;
    let drain: NodeJS.Timeout | undefined;
    let exitCode: number | null = null;
    const finish = (spawnError?: string) => {
      if (done) return;
      done = true;
      // Once the gate is being finalized nothing may outlive it, so a pending SIGKILL escalation
      // must not be dropped: descendants that ignored SIGTERM get SIGKILL now.
      if ((timedOut || aborted || drained) && child.pid !== undefined) {
        track(killTree(platform, child.pid, "SIGKILL"));
      }
      clearTimeout(timer);
      if (drain) clearTimeout(drain);
      if (escalate) clearTimeout(escalate);
      spec.signal?.removeEventListener("abort", onAbort);
      // On Windows the kills are awaited so descendants are gone before the caller cleans up.
      void Promise.all(pendingKills).then(() =>
        resolve({
          exitCode,
          timedOut,
          aborted,
          output: Buffer.concat(chunks).toString("utf8"),
          durationMs: Date.now() - started,
          ...(spawnError !== undefined ? { spawnError } : {}),
        }),
      );
    };
    child.on("error", (error) => finish(error.message));
    // The exit code comes from `exit`. `close` also waits for every stdio pipe to end, which a
    // background process inheriting stdout can hold open long after the shell has finished.
    child.on("exit", (code) => {
      exitCode = code;
      drain = setTimeout(() => {
        // Output still open after the drain window belongs to a leftover process: stop it.
        drained = true;
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish();
      }, spec.drainMs ?? DRAIN_MS);
    });
    child.on("close", () => finish());
  });
}
