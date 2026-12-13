import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import YAML from "yaml";
import type { Plan } from "./schemas.js";
import type { Worktree } from "./worktree.js";

export interface SpecInput {
  artifact: string;
  issueKey: string;
  projectId: string;
  projectAlias: string;
  plan: Plan;
}

/**
 * The spec as the engine writes it: a header naming the issue, `project_id` and alias, the
 * architect's artifact, then the validated plan as a fenced `argonyx-plan` YAML block.
 */
export function composeSpec(input: SpecInput): string {
  const header = `Issue: ${input.issueKey}\nproject_id: ${input.projectId}\nalias: ${input.projectAlias}\n`;
  const body = input.artifact.endsWith("\n") ? input.artifact : `${input.artifact}\n`;
  const block = `\`\`\`argonyx-plan\n${YAML.stringify(input.plan)}\`\`\`\n`;
  return `${header}\n${body}\n${block}`;
}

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

/**
 * Undoes a spec write after a commit the project's hooks rejected: unstage it, then restore the
 * text the file held before, or remove it when this attempt created it. If unstaging fails the
 * file is left as it is and the failure is returned, because the worktree state is then unknown.
 */
export async function discardSpecFile(
  worktree: Pick<Worktree, "unstage">,
  worktreePath: string,
  specFileName: string,
  previous?: string,
): Promise<DiscardResult> {
  const path = specFilePath(worktreePath, specFileName);
  const reset = await worktree.unstage(worktreePath, path);
  if (!reset.ok) return { ok: false, error: `git reset failed: ${reset.error}` };
  if (previous === undefined) await rm(path, { force: true });
  else await writeFile(path, previous);
  return { ok: true };
}
