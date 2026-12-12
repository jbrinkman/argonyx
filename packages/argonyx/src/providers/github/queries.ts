import { ProviderError } from "../errors.js";
import type { Comment, Issue, IssueState, IssueSummary, MarkerEvent } from "../types.js";
import { ghError } from "./errors.js";
import { type GhContext, runGh } from "./exec.js";
import { attributeLabels, type LabelMap, markerForLabel, markersOf } from "./labels.js";

export interface RepoTarget {
  owner: string;
  repo: string;
  labels: LabelMap;
}

export const MAX_COMMENTS = 1000;
export const STATE_BATCH_SIZE = 50;

export const LIST_ADMITTABLE = `query ListAdmittable($owner: String!, $repo: String!, $trigger: String!, $needsHuman: String!, $wantTriggered: Boolean!, $wantNeedsHuman: Boolean!, $afterTriggered: String, $afterNeedsHuman: String) {
  repository(owner: $owner, name: $repo) {
    triggered: issues(states: OPEN, labels: [$trigger], first: 100, after: $afterTriggered, orderBy: {field: UPDATED_AT, direction: ASC}) @include(if: $wantTriggered) {
      nodes { number title updatedAt labels(first: 50) { nodes { name } } }
      pageInfo { hasNextPage endCursor }
    }
    needsHuman: issues(states: OPEN, labels: [$needsHuman], first: 100, after: $afterNeedsHuman, orderBy: {field: UPDATED_AT, direction: ASC}) @include(if: $wantNeedsHuman) {
      nodes { number title updatedAt labels(first: 50) { nodes { name } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export const GET_ISSUE = `query GetIssue($owner: String!, $repo: String!, $n: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issue(number: $n) {
      number title body state createdAt updatedAt
      author { login }
      labels(first: 50) { nodes { name } }
      comments(first: 100, after: $after) {
        nodes { databaseId body createdAt author { login } }
        pageInfo { hasNextPage endCursor }
      }
      timelineItems(itemTypes: [LABELED_EVENT], last: 50) {
        nodes { ... on LabeledEvent { createdAt label { name } } }
      }
    }
  }
}`;

export const MARKER_TIMELINE = `query MarkerTimeline($owner: String!, $repo: String!, $n: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issue(number: $n) {
      timelineItems(itemTypes: [LABELED_EVENT, UNLABELED_EVENT], first: 100, after: $after) {
        nodes {
          __typename
          ... on LabeledEvent { createdAt actor { login } label { name } }
          ... on UnlabeledEvent { createdAt actor { login } label { name } }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

export function issueStatesDocument(keys: readonly string[]): string {
  const aliases = keys.map((key) => `i${key}: issue(number: ${key}) { state }`).join("\n    ");
  return `query IssueStates($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    ${aliases}
  }
}`;
}

/** A key is a GitHub issue number. Anything else names an issue that cannot exist. */
export function isIssueNumber(key: string): boolean {
  return /^[1-9]\d*$/.test(key);
}

interface GraphqlError {
  type?: string;
  message?: string;
}

interface GraphqlResponse {
  data?: unknown;
  errors?: GraphqlError[];
}

type Variables = Record<string, string | number | boolean | undefined>;

/** `-F` types its value (numbers, booleans); `-f` keeps a string raw. */
function variableArgs(vars: Variables): string[] {
  const args: string[] = [];
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) continue;
    args.push(typeof value === "string" ? "-f" : "-F", `${name}=${value}`);
  }
  return args;
}

function parseResponse(stdout: string): GraphqlResponse | undefined {
  try {
    const value: unknown = JSON.parse(stdout);
    return typeof value === "object" && value !== null ? (value as GraphqlResponse) : undefined;
  } catch {
    return undefined;
  }
}

const MISSING_ITEM = /could not resolve to an? (issue|pullrequest)/i;

/**
 * Runs one named GraphQL operation. Returns the response and any `NOT_FOUND` errors for a missing
 * issue, which callers turn into `null` or `missing`; every other failure throws a `ProviderError`.
 */
export async function graphql(
  ctx: GhContext,
  operation: string,
  document: string,
  vars: Variables,
): Promise<{ data: Record<string, unknown> | undefined; notFound: boolean }> {
  const args = ["api", "graphql", "-f", `query=${document}`, ...variableArgs(vars)];
  const result = await runGh(ctx, args);
  const response = parseResponse(result.stdout);
  const errors = response?.errors ?? [];
  if (result.code === 0 && errors.length === 0) {
    return { data: response?.data as Record<string, unknown> | undefined, notFound: false };
  }
  if (
    response !== undefined &&
    errors.length > 0 &&
    errors.every((e) => e.type === "NOT_FOUND" && MISSING_ITEM.test(e.message ?? ""))
  ) {
    return { data: response.data as Record<string, unknown> | undefined, notFound: true };
  }
  const messages = errors.map((e) => e.message ?? "").join("\n");
  throw ghError(operation, {
    code: result.code,
    stderr: `${result.stderr}\n${messages}`,
    args,
  });
}

function malformed(operation: string): ProviderError {
  return new ProviderError("transient", `${operation}: unexpected response from gh`);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nodesOf(value: unknown): Array<Record<string, unknown>> {
  const nodes = record(value)?.nodes;
  return Array.isArray(nodes)
    ? nodes.filter((n): n is Record<string, unknown> => record(n) !== undefined)
    : [];
}

function labelNames(value: unknown): string[] {
  return nodesOf(value).flatMap((n) => (typeof n.name === "string" ? [n.name] : []));
}

function pageInfo(value: unknown): { hasNextPage: boolean; endCursor: string | undefined } {
  const info = record(record(value)?.pageInfo);
  return {
    hasNextPage: info?.hasNextPage === true,
    endCursor: typeof info?.endCursor === "string" ? info.endCursor : undefined,
  };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function summaryOf(node: Record<string, unknown>, labels: LabelMap): IssueSummary {
  const names = labelNames(node.labels);
  return {
    key: String(node.number),
    title: str(node.title),
    updatedAt: str(node.updatedAt),
    markers: markersOf(names, labels),
    attributes: { labels: attributeLabels(names, labels) },
  };
}

/** One call in the normal case; an alias is repeated alone only while its set has more pages. */
export async function listAdmittable(ctx: GhContext, target: RepoTarget): Promise<IssueSummary[]> {
  const byKey = new Map<string, IssueSummary>();
  let wantTriggered = true;
  let wantNeedsHuman = true;
  let afterTriggered: string | undefined;
  let afterNeedsHuman: string | undefined;
  while (wantTriggered || wantNeedsHuman) {
    const { data } = await graphql(ctx, "listAdmittable", LIST_ADMITTABLE, {
      owner: target.owner,
      repo: target.repo,
      trigger: target.labels.trigger,
      needsHuman: target.labels["needs-human"],
      wantTriggered,
      wantNeedsHuman,
      afterTriggered,
      afterNeedsHuman,
    });
    const repository = record(data?.repository);
    if (repository === undefined) throw malformed("listAdmittable");
    if (wantTriggered) {
      for (const node of nodesOf(repository.triggered)) {
        const summary = summaryOf(node, target.labels);
        byKey.set(summary.key, summary);
      }
      const info = pageInfo(repository.triggered);
      wantTriggered = info.hasNextPage && info.endCursor !== undefined;
      afterTriggered = info.endCursor;
    }
    if (wantNeedsHuman) {
      for (const node of nodesOf(repository.needsHuman)) {
        const summary = summaryOf(node, target.labels);
        byKey.set(summary.key, summary);
      }
      const info = pageInfo(repository.needsHuman);
      wantNeedsHuman = info.hasNextPage && info.endCursor !== undefined;
      afterNeedsHuman = info.endCursor;
    }
  }
  return [...byKey.values()].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
}

function commentOf(node: Record<string, unknown>): Comment {
  const login = str(record(node.author)?.login);
  return {
    id: String(node.databaseId),
    body: str(node.body),
    createdAt: str(node.createdAt),
    ...(login === "" ? {} : { author: login }),
  };
}

/** A fresh read. `null` when the issue does not exist. Follows comment pages up to the cap. */
export async function fetchIssue(
  ctx: GhContext,
  target: RepoTarget,
  key: string,
): Promise<Issue | null> {
  if (!isIssueNumber(key)) return null;
  const comments: Comment[] = [];
  let first: Record<string, unknown> | undefined;
  let after: string | undefined;
  for (;;) {
    const { data, notFound } = await graphql(ctx, "getIssue", GET_ISSUE, {
      owner: target.owner,
      repo: target.repo,
      n: Number(key),
      after,
    });
    if (notFound) return null;
    const node = record(record(data?.repository)?.issue);
    if (node === undefined) throw malformed("getIssue");
    first ??= node;
    comments.push(...nodesOf(node.comments).map(commentOf));
    const info = pageInfo(node.comments);
    if (!info.hasNextPage || info.endCursor === undefined) break;
    if (comments.length >= MAX_COMMENTS) {
      ctx.logger.warn(
        { key, cap: MAX_COMMENTS },
        "issue has more comments than the cap; truncated",
      );
      break;
    }
    after = info.endCursor;
  }
  const names = labelNames(first.labels);
  const markers = markersOf(names, target.labels);
  const triggerEvents = nodesOf(first.timelineItems).filter(
    (n) => str(record(n.label)?.name) === target.labels.trigger,
  );
  const triggerAppliedAt = markers.has("trigger") ? str(triggerEvents.at(-1)?.createdAt) : "";
  const author = str(record(first.author)?.login);
  return {
    key,
    title: str(first.title),
    body: str(first.body),
    state: first.state === "CLOSED" ? "closed" : "open",
    createdAt: str(first.createdAt),
    updatedAt: str(first.updatedAt),
    markers,
    attributes: { labels: attributeLabels(names, target.labels) },
    ...(triggerAppliedAt === "" ? {} : { triggerAppliedAt }),
    ...(author === "" ? {} : { author }),
    comments: comments.slice(0, MAX_COMMENTS),
  };
}

/** Batched in groups of 50 keys. A missing or non-numeric key is `missing`. */
export async function fetchIssueStates(
  ctx: GhContext,
  target: RepoTarget,
  keys: readonly string[],
): Promise<Map<string, IssueState>> {
  const states = new Map<string, IssueState>();
  const numeric: string[] = [];
  for (const key of keys) {
    if (isIssueNumber(key)) numeric.push(key);
    else states.set(key, "missing");
  }
  for (let i = 0; i < numeric.length; i += STATE_BATCH_SIZE) {
    const batch = numeric.slice(i, i + STATE_BATCH_SIZE);
    const { data } = await graphql(ctx, "getIssueStates", issueStatesDocument(batch), {
      owner: target.owner,
      repo: target.repo,
    });
    const repository = record(data?.repository);
    if (repository === undefined) throw malformed("getIssueStates");
    for (const key of batch) {
      const state = record(repository[`i${key}`])?.state;
      states.set(key, state === "OPEN" ? "open" : state === "CLOSED" ? "closed" : "missing");
    }
  }
  return states;
}

/** Marker label events after `since`, oldest first. Throws `not_found` for a missing issue. */
export async function fetchMarkerTimeline(
  ctx: GhContext,
  target: RepoTarget,
  key: string,
  since: string,
): Promise<MarkerEvent[]> {
  const missing = () => new ProviderError("not_found", "markerEvents: the issue was not found");
  if (!isIssueNumber(key)) throw missing();
  const sinceMs = Date.parse(since);
  const events: MarkerEvent[] = [];
  let after: string | undefined;
  for (;;) {
    const { data, notFound } = await graphql(ctx, "markerEvents", MARKER_TIMELINE, {
      owner: target.owner,
      repo: target.repo,
      n: Number(key),
      after,
    });
    if (notFound) throw missing();
    const timeline = record(record(record(data?.repository)?.issue)?.timelineItems);
    if (timeline === undefined) throw malformed("markerEvents");
    for (const node of nodesOf(timeline)) {
      const marker = markerForLabel(str(record(node.label)?.name), target.labels);
      const at = str(node.createdAt);
      if (marker === undefined || !(Date.parse(at) > sinceMs)) continue;
      const actor = str(record(node.actor)?.login);
      events.push({
        marker,
        change: node.__typename === "UnlabeledEvent" ? "removed" : "added",
        at,
        ...(actor === "" ? {} : { actor }),
      });
    }
    const info = pageInfo(timeline);
    if (!info.hasNextPage || info.endCursor === undefined) break;
    after = info.endCursor;
  }
  return events;
}
