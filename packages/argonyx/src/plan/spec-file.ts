import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gateEnv } from "../gates/env.js";
import { type ProcessResult, runProcess } from "../gates/process.js";

export function specFilePath(worktreePath: string, specFileName: string): string {
  return join(worktreePath, ".argonyx", "spec", specFileName);
}

/**
 * Writes the spec to `<worktree>/.argonyx/spec/<name>`, creating directories. Returns the text the
 * file held before (`undefined` when this call created it) so a rejection can put it back.
 */
export async function writeSpecFile(
  worktreePath: string,
  specFileName: string,
  text: string,
): Promise<{ path: string; previous?: string }> {
  const path = specFilePath(worktreePath, specFileName);
  await mkdir(dirname(path), { recursive: true });
  const previous = await readFile(path, "utf8").catch(() => undefined);
  await writeFile(path, text.endsWith("\n") ? text : `${text}\n`);
  return { path, ...(previous !== undefined ? { previous } : {}) };
}

export type DiscardResult = { ok: true } | { ok: false; error: string };

export interface DiscardOptions {
  /** Unstages the path. Replaceable so a test can make it fail without touching git. */
  reset?: (worktreePath: string, path: string) => Promise<ProcessResult>;
}

const gitReset = (worktreePath: string, path: string): Promise<ProcessResult> =>
  runProcess({
    file: "git",
    args: ["reset", "-q", "--", path],
    cwd: worktreePath,
    env: gateEnv(),
    timeoutMs: 60_000,
  });

/**
 * Undoes a spec write after a commit the project's hooks rejected: unstage it, then restore the
 * text the file held before, or remove it when this attempt created it. If unstaging fails the
 * file is left as it is and the failure is returned, because the worktree state is then unknown.
 */
export async function discardSpecFile(
  worktreePath: string,
  specFileName: string,
  previous?: string,
  options: DiscardOptions = {},
): Promise<DiscardResult> {
  const path = specFilePath(worktreePath, specFileName);
  const reset = await (options.reset ?? gitReset)(worktreePath, path);
  if (reset.exitCode !== 0 || reset.timedOut || reset.spawnError !== undefined) {
    const detail = reset.spawnError ?? (reset.timedOut ? "timed out" : reset.output.trim());
    return { ok: false, error: `git reset failed: ${detail}` };
  }
  if (previous === undefined) await rm(path, { force: true });
  else await writeFile(path, previous);
  return { ok: true };
}
