import { sha256 } from "../db/hash.js";
import type { DefinitionSource } from "../definitions/sources.js";
import { type LibraryPlan, planLibrary } from "./library-sync.js";

/**
 * The text a run records about the settings that applied to it (vibe-arg-18 D10): the user and
 * project settings files exactly as the watcher loaded them at start.
 */
export function settingsRecordText(input: {
  userText: string;
  alias: string;
  projectText: string;
}): string {
  return [
    "# settings.yaml",
    input.userText,
    `# projects/${input.alias}/settings.yaml`,
    input.projectText,
  ].join("\n");
}

export function fileHashLine(path: string, text: string): string {
  return `loaded ${path} (sha256 ${sha256(text)})`;
}

/**
 * The line the watcher prints at start when built-in changes are waiting (vibe-arg-18 D11), or
 * undefined when there are none. Reads nothing back to the caller's definitions.
 */
export async function updateNotice(options: {
  configDir: string;
  builtIn: DefinitionSource;
}): Promise<string | undefined> {
  const planned = await planLibrary(options);
  if (!planned.ok) return undefined;
  return updateNoticeFor(planned.plan);
}

export function updateNoticeFor(plan: LibraryPlan): string | undefined {
  const waiting = plan.reports.filter(
    (r) => r.state === "update available" || r.state === "new" || r.state === "conflict",
  ).length;
  if (waiting === 0) return undefined;
  return `${waiting} definitions have updates; run argonyx update list`;
}
