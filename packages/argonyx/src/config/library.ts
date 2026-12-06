import { GitRefSource } from "../definitions/sources.js";
import type { ExecFn } from "../providers/registry.js";
import { defaultBranchName } from "./project-settings-reader.js";

async function hasRef(exec: ExecFn, repoPath: string, ref: string): Promise<boolean> {
  const r = await exec(
    "git",
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
    {
      cwd: repoPath,
    },
  );
  return r.code === 0;
}

/** The ref the user library is read from: the local default branch, else `origin/<default>`. */
async function libraryRef(configRepo: string, exec: ExecFn): Promise<string | undefined> {
  const branch = await defaultBranchName(exec, configRepo);
  for (const ref of [branch, `origin/${branch}`]) {
    if (await hasRef(exec, configRepo, ref)) return ref;
  }
  return undefined;
}

/**
 * The user library at the config repo's default branch (committed content only, so uncommitted
 * edits are ignored). Undefined when the repo has no commit on its default branch yet.
 */
export async function userLibrarySource(
  configRepo: string,
  exec: ExecFn,
): Promise<GitRefSource | undefined> {
  const ref = await libraryRef(configRepo, exec);
  return ref === undefined ? undefined : new GitRefSource({ repoPath: configRepo, ref });
}

/** The commit the user library is read from, or undefined when there is none. */
export async function libraryCommitSha(
  configRepo: string,
  exec: ExecFn,
): Promise<string | undefined> {
  const source = await userLibrarySource(configRepo, exec);
  return source?.commitSha();
}

/** True when `git status --porcelain` reports anything. Runs record a warning when so. */
export async function configRepoIsDirty(configRepo: string, exec: ExecFn): Promise<boolean> {
  const r = await exec("git", ["status", "--porcelain"], { cwd: configRepo });
  if (r.code !== 0) throw new Error(`git status failed in ${configRepo}: ${r.stderr.trim()}`);
  return r.stdout.trim() !== "";
}
