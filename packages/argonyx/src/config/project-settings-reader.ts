import { parse } from "yaml";
import type { ExecFn } from "../providers/registry.js";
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

async function git(exec: ExecFn, repoPath: string, args: string[]) {
  return exec("git", args, { cwd: repoPath });
}

async function refExists(exec: ExecFn, repoPath: string, ref: string): Promise<boolean> {
  const r = await git(exec, repoPath, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return r.code === 0;
}

/** `origin/HEAD` when set, else `main`, else `master`. */
export async function defaultBranchName(exec: ExecFn, repoPath: string): Promise<string> {
  const head = await git(exec, repoPath, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head.code === 0) {
    const name = head.stdout.trim().replace(/^origin\//, "");
    if (name !== "") return name;
  }
  for (const candidate of ["main", "master"]) {
    if (
      (await refExists(exec, repoPath, `origin/${candidate}`)) ||
      (await refExists(exec, repoPath, candidate))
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
  exec: ExecFn;
}): Promise<ReadProjectSettingsResult> {
  const { repoPath, exec } = options;
  const branch = await defaultBranchName(exec, repoPath);
  let source: "origin" | "local";
  let ref: string;
  if (await refExists(exec, repoPath, `origin/${branch}`)) {
    source = "origin";
    ref = `origin/${branch}`;
  } else if (await refExists(exec, repoPath, branch)) {
    source = "local";
    ref = branch;
  } else {
    return {
      ok: false,
      errors: [`default branch "${branch}" was not found in ${repoPath}`],
      warnings: [],
    };
  }
  const sha = await git(exec, repoPath, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  if (sha.code !== 0) {
    return { ok: false, errors: [`cannot resolve ${ref}`], warnings: [] };
  }
  const commitSha = sha.stdout.trim();
  // `git show` of a path that is absent exits non-zero; ls-tree tells absence from other failures.
  const listed = await git(exec, repoPath, [
    "ls-tree",
    "--name-only",
    commitSha,
    "--",
    PROJECT_SETTINGS_PATH,
  ]);
  let parsed: ParsedProjectSettings;
  if (listed.code === 0 && listed.stdout.trim() === "") {
    parsed = parseProjectSettings(undefined);
  } else {
    const shown = await git(exec, repoPath, ["show", `${commitSha}:${PROJECT_SETTINGS_PATH}`]);
    if (shown.code !== 0) {
      return {
        ok: false,
        errors: [`cannot read ${PROJECT_SETTINGS_PATH} at ${ref}`],
        warnings: [],
      };
    }
    let raw: unknown;
    try {
      raw = parse(shown.stdout);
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
