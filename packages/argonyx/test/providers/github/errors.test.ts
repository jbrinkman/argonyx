import { describe, expect, it } from "vitest";
import { classifyGhFailure, describeKind, ghError } from "../../../src/providers/github/errors.js";

const ISSUE_REST = ["api", "repos/o/r/issues/5/comments", "-X", "POST"];

describe("classifyGhFailure (spec 07 classification table)", () => {
  const cases: Array<{
    name: string;
    stderr: string;
    args: string[];
    kind: string;
    retryAfterMs?: number;
  }> = [
    {
      name: "primary rate limit text",
      stderr: "gh: API rate limit exceeded for user (HTTP 403)",
      args: ISSUE_REST,
      kind: "rate_limited",
    },
    {
      name: "secondary rate limit text",
      stderr: "You have exceeded a secondary rate limit.",
      args: ISSUE_REST,
      kind: "rate_limited",
    },
    {
      name: "HTTP 429",
      stderr: "gh: Too Many Requests (HTTP 429)",
      args: ISSUE_REST,
      kind: "rate_limited",
    },
    {
      name: "HTTP 403 with a rate-limit header",
      stderr: "gh: Forbidden (HTTP 403)\nX-RateLimit-Remaining: 0",
      args: ISSUE_REST,
      kind: "rate_limited",
    },
    {
      name: "Retry-After becomes retryAfterMs",
      stderr: "gh: rate limit (HTTP 429)\nRetry-After: 30",
      args: ISSUE_REST,
      kind: "rate_limited",
      retryAfterMs: 30_000,
    },
    {
      name: "HTTP 403 without a rate-limit marker is a permissions failure (review comment)",
      stderr: "gh: Resource not accessible by integration (HTTP 403)",
      args: ISSUE_REST,
      kind: "unauthorized",
    },
    {
      name: "HTTP 401",
      stderr: "gh: Unauthorized (HTTP 401)",
      args: ISSUE_REST,
      kind: "unauthorized",
    },
    {
      name: "gh auth login hint",
      stderr: "To get started with GitHub CLI, please run:  gh auth login",
      args: ["repo", "view", "o/r"],
      kind: "unauthorized",
    },
    { name: "bad credentials", stderr: "Bad credentials", args: ISSUE_REST, kind: "unauthorized" },
    {
      name: "requires authentication",
      stderr: "GraphQL: Requires authentication",
      args: ["api", "graphql"],
      kind: "unauthorized",
    },
    {
      name: "authentication text",
      stderr: "authentication required",
      args: ISSUE_REST,
      kind: "unauthorized",
    },
    {
      name: "could not resolve to a Repository",
      stderr: "GraphQL: Could not resolve to a Repository with the name 'o/r'.",
      args: ["api", "graphql"],
      kind: "unavailable",
    },
    {
      name: "404 on repo view",
      stderr: "gh: Not Found (HTTP 404)",
      args: ["repo", "view", "o/r"],
      kind: "unavailable",
    },
    {
      name: "404 on label create",
      stderr: "gh: Not Found (HTTP 404)",
      args: ["label", "create", "x"],
      kind: "unavailable",
    },
    {
      name: "404 on pr list",
      stderr: "gh: Not Found (HTTP 404)",
      args: ["pr", "list"],
      kind: "unavailable",
    },
    {
      name: "404 on an issue comment path",
      stderr: "gh: Not Found (HTTP 404)",
      args: ISSUE_REST,
      kind: "not_found",
    },
    {
      name: "404 on an issue REST path without comments",
      stderr: "gh: Not Found (HTTP 404)",
      args: ["api", "repos/o/r/issues/5"],
      kind: "not_found",
    },
    {
      name: "could not resolve to an Issue",
      stderr: "GraphQL: Could not resolve to an Issue with the number of 9.",
      args: ["issue", "edit", "9"],
      kind: "not_found",
    },
    {
      name: "could not resolve to a PullRequest",
      stderr: "GraphQL: Could not resolve to a PullRequest with the number of 9.",
      args: ["pr", "view", "9"],
      kind: "not_found",
    },
    { name: "HTTP 502", stderr: "gh: Bad Gateway (HTTP 502)", args: ISSUE_REST, kind: "transient" },
    { name: "timeout", stderr: "operation timed out", args: ISSUE_REST, kind: "transient" },
    { name: "connection", stderr: "connection reset by peer", args: ISSUE_REST, kind: "transient" },
    { name: "EOF", stderr: "unexpected EOF", args: ISSUE_REST, kind: "transient" },
    {
      name: "no such host",
      stderr: "dial tcp: lookup api.github.com: no such host",
      args: ISSUE_REST,
      kind: "transient",
    },
    { name: "network", stderr: "network is unreachable", args: ISSUE_REST, kind: "transient" },
    {
      name: "unknown failures are conservatively transient",
      stderr: "something nobody has seen before",
      args: ISSUE_REST,
      kind: "transient",
    },
  ];

  for (const c of cases) {
    it(`${c.name} -> ${c.kind}`, () => {
      const result = classifyGhFailure({ code: 1, stderr: c.stderr, args: c.args });
      expect(result.kind).toBe(c.kind);
      if (c.retryAfterMs !== undefined) expect(result.retryAfterMs).toBe(c.retryAfterMs);
    });
  }
});

describe("ghError diagnostic (errors-diagnostic)", () => {
  it("includes the exit code and the HTTP status when stderr has one", () => {
    const error = ghError("openPullRequest", {
      code: 1,
      stderr: "gh: Bad Gateway (HTTP 502)",
      args: ["pr", "create"],
    });
    expect(error.kind).toBe("transient");
    expect(error.message).toContain("exit 1");
    expect(error.message).toContain("HTTP 502");
  });

  it("includes only the exit code when stderr has no HTTP status", () => {
    const error = ghError("openPullRequest", {
      code: 2,
      stderr: "connection reset by peer",
      args: ["pr", "create"],
    });
    expect(error.message).toContain("exit 2");
    expect(error.message).not.toContain("HTTP");
  });

  it("never carries stderr text or a cause, even when stderr holds a token-like placeholder", () => {
    const placeholder = "ghp_PLACEHOLDER_TOKEN_VALUE";
    const error = ghError("openPullRequest", {
      code: 1,
      stderr: `connection reset while using ${placeholder} (HTTP 502)`,
      args: ["pr", "create"],
    });
    expect(error.message).not.toContain(placeholder);
    expect(error.message).not.toContain("connection reset");
    expect(error.message).toContain("HTTP 502");
    expect(error.cause).toBeUndefined();
  });

  it("keeps the describeKind text unchanged", () => {
    expect(describeKind("transient")).toBe("gh call failed");
    expect(describeKind("rate_limited")).toBe("GitHub rate limit reached");
  });
});

describe("ghError", () => {
  it("builds a message from the classification and operation, never from stderr", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const error = ghError("getIssue", {
      code: 1,
      stderr: `Bad credentials for token ${secret}`,
      args: ["api", "graphql"],
    });
    expect(error.kind).toBe("unauthorized");
    expect(error.message).toContain("getIssue");
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain("Bad credentials");
    expect(JSON.stringify(error.cause ?? null)).not.toContain(secret);
  });

  it("carries retryAfterMs for a rate-limit failure", () => {
    const error = ghError("postComment", {
      code: 1,
      stderr: "HTTP 429\nRetry-After: 12",
      args: ISSUE_REST,
    });
    expect(error.kind).toBe("rate_limited");
    expect(error.retryAfterMs).toBe(12_000);
  });
});
