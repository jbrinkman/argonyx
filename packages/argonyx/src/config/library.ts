import { GitRefSource } from "../definitions/sources.js";
import type { Git } from "../git/types.js";
import { defaultBranchName } from "./project-settings-reader.js";

/** The ref the user library is read from: the local default branch, else `origin/<default>`. */
async function libraryRef(configRepo: string, git: Git): Promise<string | undefined> {
  const branch = await defaultBranchName(git, configRepo);
  for (const ref of [branch, `origin/${branch}`]) {
    if ((await git.resolveCommit(configRepo, ref)) !== undefined) return ref;
  }
  return undefined;
}

/**
 * The user library at the config repo's default branch (committed content only, so uncommitted
 * edits are ignored). Undefined when the repo has no commit on its default branch yet.
 */
export async function userLibrarySource(
  configRepo: string,
  git: Git,
): Promise<GitRefSource | undefined> {
  const ref = await libraryRef(configRepo, git);
  return ref === undefined ? undefined : new GitRefSource({ git, repoPath: configRepo, ref });
}

/** The commit the user library is read from, or undefined when there is none. */
export async function libraryCommitSha(configRepo: string, git: Git): Promise<string | undefined> {
  const source = await userLibrarySource(configRepo, git);
  return source?.commitSha();
}

/** True when the config repo has any uncommitted change. Runs record a warning when so. */
export async function configRepoIsDirty(configRepo: string, git: Git): Promise<boolean> {
  return (await git.statusPaths(configRepo)).length > 0;
}
