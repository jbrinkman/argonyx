import { userLibrarySource } from "../config/library.js";
import type { Route } from "../config/project-settings.js";
import { redact } from "../db/redact.js";
import type { DefinitionSource } from "../definitions/sources.js";
import { GitRefSource } from "../definitions/sources.js";
import type { Git } from "../git/types.js";
import type { Attributes } from "../providers/types.js";

/** The outcome of looking a workflow up. */
export type WorkflowLookup = { ok: true; exists: boolean } | { ok: false; error: string };

export interface RouteChoice {
  workflow: string;
  rule: string;
}

/** First matching route wins (labels: all listed are present; type: equal); else the default. */
export function chooseRoute(
  attributes: Attributes,
  routing: { routes: readonly Route[]; default: string },
): RouteChoice {
  for (const [i, route] of routing.routes.entries()) {
    const { labels, type } = route.match;
    if (labels !== undefined && !labels.every((l) => attributes.labels.includes(l))) continue;
    if (type !== undefined && attributes.type !== type) continue;
    return { workflow: route.workflow, rule: `routes[${i}]` };
  }
  return { workflow: routing.default, rule: "default" };
}

/**
 * Whether a workflow exists in the project (default branch), the user library, or the built-ins.
 * A layer that cannot be read is `unreadable`, never "missing": the answer is unknown, and a
 * wrong "missing" would fail the issue.
 */
export async function workflowExists(input: {
  git: Git;
  repoPath: string;
  /** The ref project settings were read from, for example `origin/main`. */
  ref: string;
  configRepoPath: string;
  builtIn: DefinitionSource;
  name: string;
}): Promise<WorkflowLookup> {
  const project = new GitRefSource({
    git: input.git,
    repoPath: input.repoPath,
    ref: input.ref,
    subdir: ".argonyx",
  });
  const sources: Array<() => Promise<DefinitionSource | undefined>> = [
    async () => project,
    async () => userLibrarySource(input.configRepoPath, input.git),
    async () => input.builtIn,
  ];
  for (const open of sources) {
    try {
      const source = await open();
      if (source && (await source.list("workflow")).includes(input.name)) {
        return { ok: true, exists: true };
      }
    } catch (error) {
      return { ok: false, error: redact(error instanceof Error ? error.message : String(error)) };
    }
  }
  return { ok: true, exists: false };
}
