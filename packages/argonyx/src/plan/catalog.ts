import type { DefinitionSet } from "../definitions/resolve.js";
import type { CatalogAgent } from "./rules.js";

/** The plannable agents, sorted by name. */
export function catalogAgents(definitions: DefinitionSet): CatalogAgent[] {
  return [...definitions.agents.values()]
    .filter((a) => a.plannable)
    .map((a) => ({
      name: a.name,
      description: a.description,
      tools: [...a.tools],
      ...(a.tier !== undefined ? { tier: a.tier } : {}),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The catalog as the stable text block passed to the architect as `agent_catalog`. */
export function buildCatalog(definitions: DefinitionSet): string {
  return catalogAgents(definitions)
    .map(
      (a) =>
        `- ${a.name}: ${a.description} (tools: ${a.tools.length > 0 ? a.tools.join(", ") : "none"}; tier: ${a.tier ?? "none"})`,
    )
    .join("\n");
}
