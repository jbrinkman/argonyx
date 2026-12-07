import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { Logger } from "../../../src/logger.js";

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

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
