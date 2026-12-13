import { ProviderError, type ProviderErrorKind } from "../errors.js";

export interface GhFailure {
  code: number;
  stderr: string;
  /** The argument array of the failed call; used to tell a repository-level 404 from an issue-level one. */
  args: readonly string[];
}

export interface GhClassification {
  kind: ProviderErrorKind;
  retryAfterMs?: number;
}

/** `gh` subcommands that address the repository itself. */
const REPO_LEVEL = new Set(["repo", "label", "pr"]);

function retryAfterMs(stderr: string): number | undefined {
  const match = /retry-after:?\s*(\d+)/i.exec(stderr);
  if (!match?.[1]) return undefined;
  return Number(match[1]) * 1000;
}

function isIssueLevel(args: readonly string[]): boolean {
  if (args[0] === "issue") return true;
  // The REST path may follow flags such as --paginate, so look at every argument.
  return args[0] === "api" && args.some((a) => /^repos\/[^/]+\/[^/]+\/issues\/\d+/.test(a));
}

/**
 * Classifies a failed `gh` call from its exit code, stderr, and arguments. Pure; the result
 * carries no text from stderr.
 */
export function classifyGhFailure(failure: GhFailure): GhClassification {
  const text = failure.stderr;
  const lower = text.toLowerCase();
  const first = failure.args[0] ?? "";

  if (
    lower.includes("rate limit") ||
    /\bhttp 429\b/.test(lower) ||
    (/\bhttp 403\b/.test(lower) && lower.includes("ratelimit"))
  ) {
    const retry = retryAfterMs(text);
    return retry === undefined
      ? { kind: "rate_limited" }
      : { kind: "rate_limited", retryAfterMs: retry };
  }
  if (
    /\bhttp 401\b/.test(lower) ||
    // A 403 that is not a rate limit (checked above) is a permissions failure; retrying won't help.
    /\bhttp 403\b/.test(lower) ||
    lower.includes("authentication") ||
    lower.includes("gh auth login") ||
    lower.includes("bad credentials") ||
    lower.includes("requires authentication")
  ) {
    return { kind: "unauthorized" };
  }
  if (lower.includes("could not resolve to a repository")) return { kind: "unavailable" };
  if (lower.includes("could not resolve to an issue")) return { kind: "not_found" };
  if (lower.includes("could not resolve to a pullrequest")) return { kind: "not_found" };
  if (/\bhttp 404\b/.test(lower) || lower.includes("not found")) {
    if (isIssueLevel(failure.args)) return { kind: "not_found" };
    if (REPO_LEVEL.has(first)) return { kind: "unavailable" };
    return { kind: "not_found" };
  }
  return { kind: "transient" };
}

const MESSAGES: Record<ProviderErrorKind, string> = {
  rate_limited: "GitHub rate limit reached",
  unauthorized: 'gh is not authenticated or lacks access (run "gh auth login")',
  unavailable: "the repository is not reachable through gh",
  not_found: "the issue or pull request was not found",
  transient: "gh call failed",
  invalid: "invalid request",
};

/** Text for a failure of the given kind. Shared by `ProviderError` messages and preflight reasons. */
export function describeKind(kind: ProviderErrorKind): string {
  return MESSAGES[kind];
}

/**
 * The diagnostic for a failed call: the exit code, and the HTTP status only when stderr contains
 * one. Built from numbers alone, so no stderr text can reach it.
 */
function diagnostic(failure: GhFailure): string {
  const exit = Number.isSafeInteger(failure.code) ? String(failure.code) : "unknown";
  const http = /\bHTTP (\d{3})\b/i.exec(failure.stderr);
  return http?.[1] ? `exit ${exit}, HTTP ${http[1]}` : `exit ${exit}`;
}

/**
 * Builds the `ProviderError` for a failed call. The message comes from the classification, the
 * operation name and the numeric diagnostic, never from stderr text, so a token echoed in an error
 * cannot leak. No `cause` is kept.
 */
export function ghError(operation: string, failure: GhFailure): ProviderError {
  const { kind, retryAfterMs: retry } = classifyGhFailure(failure);
  return new ProviderError(kind, `${operation}: ${describeKind(kind)} (${diagnostic(failure)})`, {
    ...(retry === undefined ? {} : { retryAfterMs: retry }),
  });
}
