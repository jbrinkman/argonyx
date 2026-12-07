import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gateEnv } from "../gates/env.js";
import { runProcess } from "../gates/process.js";

export function specFilePath(worktreePath: string, specFileName: string): string {
  return join(worktreePath, ".argonyx", "spec", specFileName);
}

/** Writes the spec to `<worktree>/.argonyx/spec/<name>`, creating directories. */
export async function writeSpecFile(
  worktreePath: string,
  specFileName: string,
  text: string,
): Promise<string> {
  const path = specFilePath(worktreePath, specFileName);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text.endsWith("\n") ? text : `${text}\n`);
  return path;
}

/** Removes the spec file and unstages it, after a commit the project's hooks rejected. */
export async function discardSpecFile(worktreePath: string, specFileName: string): Promise<void> {
  const path = specFilePath(worktreePath, specFileName);
  await runProcess({
    file: "git",
    args: ["reset", "-q", "--", path],
    cwd: worktreePath,
    env: gateEnv(),
    timeoutMs: 60_000,
  });
  await rm(path, { force: true });
}
