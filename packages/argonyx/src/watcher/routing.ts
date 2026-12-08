import { userLibrarySource } from "../config/library.js";
import type { Route } from "../config/project-settings.js";
import type { DefinitionSource } from "../definitions/sources.js";
import { GitRefSource } from "../definitions/sources.js";
import type { Git } from "../git/types.js";
import type { Attributes } from "../providers/types.js";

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

/** Whether a workflow exists in the project (default branch), the user library, or the built-ins. */
export async function workflowExists(input: {
  git: Git;
  repoPath: string;
  /** The ref project settings were read from, for example `origin/main`. */
  ref: string;
  configRepoPath: string;
  builtIn: DefinitionSource;
  name: string;
}): Promise<boolean> {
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
      if (source && (await source.list("workflow")).includes(input.name)) return true;
    } catch {
      // A layer that cannot be read has no workflow to offer.
    }
  }
  return false;
}
