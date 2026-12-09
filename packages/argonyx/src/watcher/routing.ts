import type { Route } from "../config/project-settings.js";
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
