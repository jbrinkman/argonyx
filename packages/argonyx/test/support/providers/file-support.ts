import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { Logger } from "../../../src/logger.js";
import type { ExecFn } from "../../../src/providers/registry.js";

export async function makeTempDir(prefix = "argonyx-file-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

export interface FakeLogger {
  logger: Logger;
  warn: ReturnType<typeof vi.fn>;
}

/** A logger stand-in that records warnings. */
export function fakeLogger(): FakeLogger {
  const warn = vi.fn();
  const noop = vi.fn();
  const stub = { warn, info: noop, debug: noop, error: noop, trace: noop, fatal: noop };
  const logger = { ...stub, child: () => logger } as unknown as Logger;
  return { logger, warn };
}

/** A real `execFile` wrapper (no shell) for tests that use a temporary git repository. */
export const realExec: ExecFn = (file, args, opts = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        cwd: opts.cwd,
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
        ...(opts.maxBuffer === undefined ? {} : { maxBuffer: opts.maxBuffer }),
      },
      (error, stdout, stderr) => {
        if (error && typeof (error as { code?: unknown }).code !== "number") {
          reject(error);
          return;
        }
        const code = error ? ((error as { code?: number }).code ?? 1) : 0;
        resolve({ stdout, stderr, code });
      },
    );
  });

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await realExec(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { cwd },
  );
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
