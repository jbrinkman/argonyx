import { parse } from "yaml";
import type { Git } from "../git/types.js";
import {
  type ParsedProjectSettings,
  type ProjectSettings,
  parseProjectSettings,
} from "./project-settings.js";

export const PROJECT_SETTINGS_PATH = ".argonyx/settings.yaml";

export type ReadProjectSettingsResult =
  | {
      ok: true;
      settings: ProjectSettings;
      commitSha: string;
      source: "origin" | "local";
      warnings: string[];
    }
  | { ok: false; errors: string[]; warnings: string[] };

/** `origin/HEAD` when set, else `main`, else `master`. */
export async function defaultBranchName(git: Git, repoPath: string): Promise<string> {
  const head = await git.symbolicRef(repoPath, "refs/remotes/origin/HEAD");
  if (head !== undefined) {
    const name = head.replace(/^origin\//, "");
    if (name !== "") return name;
  }
  for (const candidate of ["main", "master"]) {
    if (
      (await git.resolveCommit(repoPath, `origin/${candidate}`)) !== undefined ||
      (await git.resolveCommit(repoPath, candidate)) !== undefined
    ) {
      return candidate;
    }
  }
  return "main";
}

/**
 * Reads `.argonyx/settings.yaml` from the default branch through git, never from the working tree.
 * Prefers `origin/<default>` and falls back to the local branch when there is no remote.
 */
export async function readProjectSettings(options: {
  repoPath: string;
  git: Git;
}): Promise<ReadProjectSettingsResult> {
  const { repoPath, git } = options;
  const branch = await defaultBranchName(git, repoPath);
  let source: "origin" | "local";
  let ref: string;
  if ((await git.resolveCommit(repoPath, `origin/${branch}`)) !== undefined) {
    source = "origin";
    ref = `origin/${branch}`;
  } else if ((await git.resolveCommit(repoPath, branch)) !== undefined) {
    source = "local";
    ref = branch;
  } else {
    return {
      ok: false,
      errors: [`default branch "${branch}" was not found in ${repoPath}`],
      warnings: [],
    };
  }
  const commitSha = await git.resolveCommit(repoPath, ref);
  if (commitSha === undefined) {
    return { ok: false, errors: [`cannot resolve ${ref}`], warnings: [] };
  }
  // Reading a path that is absent fails; listing the tree tells absence from other failures.
  const listed = await settingsListing(git, repoPath, commitSha);
  let parsed: ParsedProjectSettings;
  if (listed.ok && listed.paths.length === 0) {
    parsed = parseProjectSettings(undefined);
  } else {
    const shown = await settingsText(git, repoPath, commitSha);
    if (shown === undefined) {
      return {
        ok: false,
        errors: [`cannot read ${PROJECT_SETTINGS_PATH} at ${ref}`],
        warnings: [],
      };
    }
    let raw: unknown;
    try {
      raw = parse(shown);
    } catch (error) {
      return {
        ok: false,
        errors: [
          `${PROJECT_SETTINGS_PATH}: invalid YAML (${(error as Error).message.split("\n")[0]})`,
        ],
        warnings: [],
      };
    }
    parsed = parseProjectSettings(raw);
  }
  if (parsed.errors.length > 0)
    return { ok: false, errors: parsed.errors, warnings: parsed.warnings };
  return { ok: true, settings: parsed.settings, commitSha, source, warnings: parsed.warnings };
}

async function settingsListing(
  git: Git,
  repoPath: string,
  commitSha: string,
): Promise<{ ok: true; paths: string[] } | { ok: false }> {
  try {
    return { ok: true, paths: await git.lsTree(repoPath, commitSha, PROJECT_SETTINGS_PATH) };
  } catch {
    return { ok: false };
  }
}

async function settingsText(
  git: Git,
  repoPath: string,
  commitSha: string,
): Promise<string | undefined> {
  try {
    return Buffer.from(await git.showBlob(repoPath, commitSha, PROJECT_SETTINGS_PATH)).toString(
      "utf8",
    );
  } catch {
    return undefined;
  }
}
