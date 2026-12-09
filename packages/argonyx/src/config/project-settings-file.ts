import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { detectStack, renderSuggestion } from "./gate-templates.js";
import { projectSettingsPath } from "./project-settings-reader.js";

/** What `project add` finds for a project's settings file in the config folder (vibe-arg-18 D9). */
export type SettingsFilePlan =
  | { kind: "present"; path: string; text: string }
  | { kind: "import"; path: string; text: string; from: string }
  | { kind: "suggest"; path: string; text: string; stack: string }
  | { kind: "none"; path: string };

const REPOSITORY_SETTINGS = join(".argonyx", "settings.yaml");

/**
 * Decides what the project's settings file should be, writing nothing. An existing file in the
 * config folder always wins; else a repository `.argonyx/settings.yaml` is imported (read from
 * the working tree, the one time the repository is looked at); else a suggestion for the stack.
 */
export async function planProjectSettingsFile(options: {
  configDir: string;
  alias: string;
  repoRoot: string;
}): Promise<SettingsFilePlan> {
  const path = join(options.configDir, projectSettingsPath(options.alias));
  if (existsSync(path)) return { kind: "present", path, text: await readFile(path, "utf8") };
  const from = join(options.repoRoot, REPOSITORY_SETTINGS);
  if (existsSync(from)) return { kind: "import", path, text: await readFile(from, "utf8"), from };
  const stack = detectStack(options.repoRoot);
  if (stack !== undefined) return { kind: "suggest", path, text: renderSuggestion(stack), stack };
  return { kind: "none", path };
}

/** Writes the planned file. `wx` makes an existing file an error instead of an overwrite. */
export async function writeProjectSettingsFile(plan: SettingsFilePlan): Promise<boolean> {
  if (plan.kind === "present" || plan.kind === "none") return false;
  await mkdir(dirname(plan.path), { recursive: true });
  try {
    await writeFile(plan.path, plan.text, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  return true;
}
