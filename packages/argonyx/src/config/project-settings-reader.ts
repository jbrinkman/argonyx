import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { sha256 } from "../db/hash.js";
import type { Git } from "../git/types.js";
import { type ProjectSettings, parseProjectSettings } from "./project-settings.js";

/** A project's settings file, relative to the config folder. */
export function projectSettingsPath(alias: string): string {
  return join("projects", alias, "settings.yaml");
}

export type ReadProjectSettingsResult =
  | {
      ok: true;
      settings: ProjectSettings;
      /** The file as loaded; empty when the file does not exist. */
      text: string;
      /** SHA-256 of `text`. */
      contentHash: string;
      warnings: string[];
    }
  | { ok: false; errors: string[]; warnings: string[] };

/** `origin/HEAD` when set, else `main`, else `master`. Used for delivery, never for settings. */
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
 * Reads `projects/<alias>/settings.yaml` from the config folder. It reads nothing from the
 * project repository and takes no `Git`. A missing file means defaults.
 */
export async function readProjectSettings(options: {
  configDir: string;
  alias: string;
}): Promise<ReadProjectSettingsResult> {
  const relative = projectSettingsPath(options.alias);
  let text = "";
  try {
    text = await readFile(join(options.configDir, relative), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return {
        ok: false,
        errors: [`cannot read ${relative}: ${(error as Error).message}`],
        warnings: [],
      };
    }
  }
  let raw: unknown;
  try {
    raw = text === "" ? undefined : parse(text);
  } catch (error) {
    return {
      ok: false,
      errors: [`${relative}: invalid YAML (${(error as Error).message.split("\n")[0]})`],
      warnings: [],
    };
  }
  const parsed = parseProjectSettings(raw);
  if (parsed.errors.length > 0) {
    return {
      ok: false,
      errors: parsed.errors.map((e) => `${relative}: ${e}`),
      warnings: parsed.warnings,
    };
  }
  return {
    ok: true,
    settings: parsed.settings,
    text,
    contentHash: sha256(text),
    warnings: parsed.warnings,
  };
}
