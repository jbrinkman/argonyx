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

function killTree(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" }).on("error", () => {});
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

/** Runs one command. Code that runs project commands takes this so unit tests can script it. */
export type ProcessRunner = (spec: ProcessSpec) => Promise<ProcessResult>;

/** Runs one command with no outer shell, a timeout, and a process-tree kill on expiry or abort. */
export function runProcess(spec: ProcessSpec): Promise<ProcessResult> {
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
        detached: process.platform !== "win32",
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
    const stop = (): void => {
      if (child.pid === undefined) return;
      killTree(child.pid, "SIGTERM");
      escalate = setTimeout(
        () => child.pid !== undefined && killTree(child.pid, "SIGKILL"),
        spec.killGraceMs ?? KILL_GRACE_MS,
      );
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
        killTree(child.pid, "SIGKILL");
      }
      clearTimeout(timer);
      if (drain) clearTimeout(drain);
      if (escalate) clearTimeout(escalate);
      spec.signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode,
        timedOut,
        aborted,
        output: Buffer.concat(chunks).toString("utf8"),
        durationMs: Date.now() - started,
        ...(spawnError !== undefined ? { spawnError } : {}),
      });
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
