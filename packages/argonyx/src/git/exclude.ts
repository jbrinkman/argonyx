import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, normalize, resolve } from "node:path";
import type { Git } from "./types.js";

/**
 * Adds `line` to the repository's `info/exclude` unless it is already there. Returns true when it
 * wrote. A repository's own ignore rules are never touched, so the user's working copy stays clean.
 */
export async function ensureExcluded(git: Git, repoPath: string, line: string): Promise<boolean> {
  const raw = await git.gitPath(repoPath, "info/exclude");
  if (raw === undefined) throw new Error(`cannot locate the git exclude file in ${repoPath}`);
  // `--git-path` prints forward slashes on Windows; normalize before use.
  const file = isAbsolute(raw) ? normalize(raw) : resolve(repoPath, normalize(raw));
  let current = "";
  try {
    current = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (current.split(/\r?\n/).some((existing) => existing.trim() === line)) return false;
  await mkdir(dirname(file), { recursive: true });
  const lead = current === "" || current.endsWith("\n") ? "" : "\n";
  await appendFile(file, `${lead}${line}\n`);
  return true;
}
