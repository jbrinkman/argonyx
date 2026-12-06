import { spawn } from "node:child_process";

export const OUTPUT_CAP_BYTES = 1024 * 1024;
export const KILL_GRACE_MS = 5000;

export interface ProcessSpec {
  file: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  input?: string;
  signal?: AbortSignal;
  /** Time between SIGTERM and SIGKILL. */
  killGraceMs?: number;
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
    const finish = (exitCode: number | null, spawnError?: string) => {
      clearTimeout(timer);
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
    child.on("error", (error) => finish(null, error.message));
    child.on("close", (code) => finish(code));
  });
}
