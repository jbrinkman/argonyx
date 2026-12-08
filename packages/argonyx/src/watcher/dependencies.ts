import { sha256 } from "../db/hash.js";
import type { Store } from "../db/store.js";
import {
  type DependencyParse,
  legacyDependencyHint,
  parseDependenciesLine,
} from "../issues/dependencies.js";
import { isProviderError, isRetryable } from "../providers/errors.js";
import type { Issue, IssueSource, IssueState } from "../providers/types.js";
import type { StructuredLogger } from "./types.js";

const MAX_DEPTH = 20;
/**
 * The most issues one cycle search may fetch. With `gh` each fetch is an API call, and the search
 * runs for every waiting issue on every recheck. Past the cap the answer is "no cycle found":
 * the issue just waits, as it would anyway.
 */
export const MAX_CYCLE_FETCHES = 50;

export type DependencyVerdict =
  | { kind: "admit" }
  | { kind: "bad"; detail: string }
  | { kind: "waiting"; open: string[] }
  /** A transient provider error: still waiting, never a failure. */
  | { kind: "retry" };

function badParse(parse: Extract<DependencyParse, { ok: false }>): string {
  return `Dependencies: ${parse.detail}`;
}

/** Follows the open dependencies' own `Dependencies:` lines; true when one leads back to `origin`. */
async function reachesOrigin(
  source: IssueSource,
  origin: string,
  start: string[],
): Promise<boolean> {
  const seen = new Set<string>([origin]);
  let frontier = start;
  let fetches = 0;
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const key of frontier) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (fetches >= MAX_CYCLE_FETCHES) return false;
      fetches += 1;
      const dep = await source.getIssue(key);
      // A closed issue is already satisfied: it is not an edge of a live cycle.
      if (!dep || dep.state === "closed") continue;
      const parsed = parseDependenciesLine(dep.body);
      if (!parsed.ok) continue; // a malformed line is a plain open dependency
      for (const ref of parsed.refs.map(String)) {
        if (ref === origin) return true;
        next.push(ref);
      }
    }
    frontier = next;
  }
  return false;
}

/**
 * Judges every issue due a check (spec 14, "Dependencies"). The states of all distinct
 * references are read in one `getIssueStates` call.
 */
export async function checkDependencies(input: {
  store: Store;
  source: IssueSource;
  logger: StructuredLogger;
  projectId: string;
  issues: readonly Issue[];
}): Promise<Map<string, DependencyVerdict>> {
  const { store, source, projectId } = input;
  const verdicts = new Map<string, DependencyVerdict>();
  const refsOf = new Map<string, string[]>();
  for (const issue of input.issues) {
    const parsed = parseDependenciesLine(issue.body);
    if (!parsed.ok) {
      verdicts.set(issue.key, { kind: "bad", detail: badParse(parsed) });
      continue;
    }
    const hint = legacyDependencyHint(issue.body);
    if (hint !== undefined) {
      const hash = sha256(issue.body);
      const seen = store
        .providerEvents(projectId, { issueRef: issue.key, kind: "dependency_hint" })
        .some(
          (e) =>
            e.detail !== null &&
            (JSON.parse(e.detail) as { body_hash?: string }).body_hash === hash,
        );
      if (!seen) {
        store.recordProviderEvent({
          projectId,
          issueRef: issue.key,
          kind: "dependency_hint",
          detail: { body_hash: hash, phrase: hint },
        });
        input.logger.info(
          { project_id: projectId, issue: issue.key },
          `issue #${issue.key} mentions a dependency ("${hint}") without a Dependencies: line; nothing is blocked`,
        );
      }
    }
    const refs = parsed.refs.map(String);
    if (refs.includes(issue.key)) {
      verdicts.set(issue.key, {
        kind: "bad",
        detail: "Dependencies: an issue cannot depend on itself",
      });
      continue;
    }
    if (refs.length === 0) verdicts.set(issue.key, { kind: "admit" });
    else refsOf.set(issue.key, refs);
  }
  if (refsOf.size === 0) return verdicts;

  const distinct = [...new Set([...refsOf.values()].flat())];
  let states: ReadonlyMap<string, IssueState>;
  try {
    states = await source.getIssueStates(distinct);
  } catch (error) {
    if (isProviderError(error) && isRetryable(error)) {
      for (const key of refsOf.keys()) verdicts.set(key, { kind: "retry" });
      return verdicts;
    }
    throw error;
  }
  for (const [key, refs] of refsOf) {
    const missing = refs.filter((r) => (states.get(r) ?? "missing") === "missing");
    if (missing.length > 0) {
      verdicts.set(key, {
        kind: "bad",
        detail: `Dependencies: ${missing.map((r) => `#${r}`).join(", ")} does not exist in this project`,
      });
      continue;
    }
    const open = refs.filter((r) => states.get(r) === "open");
    if (open.length === 0) {
      verdicts.set(key, { kind: "admit" });
      continue;
    }
    try {
      if (await reachesOrigin(source, key, open)) {
        verdicts.set(key, {
          kind: "bad",
          detail: `Dependencies: dependency cycle: ${open.map((r) => `#${r}`).join(", ")} depends back on #${key}`,
        });
        continue;
      }
    } catch (error) {
      if (isProviderError(error) && isRetryable(error)) {
        verdicts.set(key, { kind: "retry" });
        continue;
      }
      throw error;
    }
    verdicts.set(key, { kind: "waiting", open });
  }
  return verdicts;
}
