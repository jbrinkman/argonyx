import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The real path of `path`. Links in the part that exists resolve; a missing tail keeps its names. */
function canonical(path: string): string {
  const absolute = resolve(path);
  let existing = absolute;
  const tail: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return absolute;
    tail.unshift(basename(existing));
    existing = parent;
  }
  return join(realpathSync.native(existing), ...tail);
}

/** True when `child` is `parent` or lies below it, after links resolve. Compares path segments, never string prefixes. */
function isInside(child: string, parent: string): boolean {
  const rel = relative(canonical(parent), canonical(child));
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The registered repository that contains the config folder, or undefined when it is outside all
 * of them. Run worktrees live under `<repo>/.argonyx/worktrees`, so a folder inside a worktree is
 * inside its repository. Operator settings and gates must stay outside every repository and
 * worktree (AGENTS.md), so a caller that finds one refuses to go on.
 */
export function configFolderInsideRepo(
  configDir: string,
  repoPaths: readonly string[],
): string | undefined {
  return repoPaths.find((repo) => repo !== "" && isInside(configDir, repo));
}

/** The message every caller prints for a config folder inside a repository. */
export function configInsideRepoMessage(configDir: string, repo: string): string {
  return `the config folder ${configDir} is inside the repository ${repo}; it must be outside every repository and worktree. Move it (argonyx config set-path <dir>) or choose another location`;
}
