import { describe, expect, it } from "vitest";
import { isProviderErrorKind } from "../../../src/providers/errors.js";
import { DEFAULT_LABELS } from "../../../src/providers/github/labels.js";
import {
  fetchIssue,
  fetchIssueStates,
  fetchMarkerTimeline,
  GET_ISSUE,
  listAdmittable,
} from "../../../src/providers/github/queries.js";
import type { ExecFn, ExecResult } from "../../../src/providers/registry.js";
import { fakeLogger } from "../../support/providers/file-support.js";

const target = { owner: "o", repo: "r", labels: DEFAULT_LABELS };

interface Call {
  args: readonly string[];
  operation: string;
  vars: Record<string, string>;
}

/** An exec stub that answers each call from a script and records what was asked. */
function scripted(responses: Array<ExecResult | ((call: Call) => ExecResult)>) {
  const calls: Call[] = [];
  const exec: ExecFn = async (_file, args) => {
    const query = args.find((a) => a.startsWith("query="))?.slice("query=".length) ?? "";
    const vars: Record<string, string> = {};
    for (let i = 0; i < args.length; i++) {
      if ((args[i] === "-f" || args[i] === "-F") && !args[i + 1]?.startsWith("query=")) {
        const [k, ...v] = (args[i + 1] ?? "").split("=");
        vars[k ?? ""] = v.join("=");
      }
    }
    const call = { args, operation: /^\s*query\s+(\w+)/.exec(query)?.[1] ?? "", vars };
    calls.push(call);
    const next = responses[calls.length - 1];
    if (!next) throw new Error(`unexpected gh call #${calls.length}: ${call.operation}`);
    return typeof next === "function" ? next(call) : next;
  };
  return { ctx: { exec, logger: fakeLogger().logger }, calls, fakeLogger };
}

const ok = (data: unknown): ExecResult => ({
  stdout: JSON.stringify({ data }),
  stderr: "",
  code: 0,
});

const page = (numbers: number[], next: string | null = null, labels: string[] = []) => ({
  nodes: numbers.map((n) => ({
    number: n,
    title: `Issue ${n}`,
    updatedAt: `2026-12-01T00:00:${String(n % 60).padStart(2, "0")}Z`,
    labels: { nodes: labels.map((name) => ({ name })) },
  })),
  pageInfo: { hasNextPage: next !== null, endCursor: next },
});

describe("listAdmittable", () => {
  it("makes one call when both result sets fit one page", async () => {
    const s = scripted([
      ok({
        repository: {
          triggered: page([1], null, ["argonyx", "epic:mvp"]),
          needsHuman: page([2], null, ["argonyx:needs-human"]),
        },
      }),
    ]);
    const result = await listAdmittable(s.ctx, target);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.operation).toBe("ListAdmittable");
    expect(result.map((i) => i.key).sort()).toEqual(["1", "2"]);
  });

  it("follows pagination only for the set that does not fit", async () => {
    const s = scripted([
      ok({
        repository: {
          triggered: page([1, 2], "c1", ["argonyx"]),
          needsHuman: page([9], null, ["argonyx:needs-human"]),
        },
      }),
      (call) => {
        expect(call.vars.wantTriggered).toBe("true");
        expect(call.vars.wantNeedsHuman).toBe("false");
        expect(call.vars.afterTriggered).toBe("c1");
        return ok({ repository: { triggered: page([3], null, ["argonyx"]) } });
      },
    ]);
    const result = await listAdmittable(s.ctx, target);
    expect(s.calls).toHaveLength(2);
    expect(result.map((i) => i.key).sort()).toEqual(["1", "2", "3", "9"]);
  });

  it("maps marker labels to markers and keeps only other labels as attributes", async () => {
    const s = scripted([
      ok({
        repository: {
          triggered: page([1], null, ["argonyx", "argonyx:running", "epic:mvp", "bug"]),
          needsHuman: page([], null),
        },
      }),
    ]);
    const [summary] = await listAdmittable(s.ctx, target);
    expect([...(summary?.markers ?? [])].sort()).toEqual(["running", "trigger"]);
    expect(summary?.attributes.labels).toEqual(["epic:mvp", "bug"]);
    expect(summary?.title).toBe("Issue 1");
  });

  it("merges an issue that appears in both sets once, with all its markers", async () => {
    const both = ["argonyx", "argonyx:needs-human"];
    const s = scripted([
      ok({ repository: { triggered: page([4], null, both), needsHuman: page([4], null, both) } }),
    ]);
    const result = await listAdmittable(s.ctx, target);
    expect(result).toHaveLength(1);
    expect(result[0]?.markers.size).toBe(2);
  });

  it("uses configured label names", async () => {
    const labels = { ...DEFAULT_LABELS, trigger: "go-argonyx" };
    const s = scripted([
      ok({
        repository: {
          triggered: page([1], null, ["go-argonyx", "argonyx"]),
          needsHuman: page([], null),
        },
      }),
    ]);
    const [summary] = await listAdmittable(s.ctx, { ...target, labels });
    expect(s.calls[0]?.vars.trigger).toBe("go-argonyx");
    expect([...(summary?.markers ?? [])]).toEqual(["trigger"]);
    expect(summary?.attributes.labels).toEqual(["argonyx"]);
  });

  it("throws unavailable when the repository cannot be resolved", async () => {
    const s = scripted([
      {
        stdout: JSON.stringify({
          data: { repository: null },
          errors: [
            {
              type: "NOT_FOUND",
              message: "Could not resolve to a Repository with the name 'o/r'.",
            },
          ],
        }),
        stderr: "GraphQL: Could not resolve to a Repository with the name 'o/r'.",
        code: 1,
      },
    ]);
    const error = await listAdmittable(s.ctx, target).catch((e: unknown) => e);
    expect(isProviderErrorKind(error, "unavailable")).toBe(true);
  });
});

function issueNode(overrides: Record<string, unknown> = {}) {
  return {
    number: 5,
    title: "Hello",
    body: "Body",
    state: "OPEN",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:10:00Z",
    labels: { nodes: [{ name: "argonyx" }, { name: "epic:mvp" }] },
    comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    timelineItems: { nodes: [] },
    ...overrides,
  };
}

const comments = (from: number, count: number, next: string | null) => ({
  nodes: Array.from({ length: count }, (_, i) => ({
    databaseId: from + i,
    body: `c${from + i}`,
    createdAt: "2026-12-01T00:05:00Z",
    author: i % 2 === 0 ? { login: "alice" } : null,
  })),
  pageInfo: { hasNextPage: next !== null, endCursor: next },
});

describe("fetchIssue", () => {
  it("maps the issue, its comments, and triggerAppliedAt", async () => {
    const s = scripted([
      ok({
        repository: {
          issue: issueNode({
            comments: comments(1, 2, null),
            timelineItems: {
              nodes: [
                { createdAt: "2026-12-01T00:01:00Z", label: { name: "argonyx" } },
                { createdAt: "2026-12-01T00:02:00Z", label: { name: "epic:mvp" } },
                { createdAt: "2026-12-01T00:03:00Z", label: { name: "argonyx" } },
              ],
            },
          }),
        },
      }),
    ]);
    const issue = await fetchIssue(s.ctx, target, "5");
    expect(s.calls[0]?.operation).toBe("GetIssue");
    expect(issue?.key).toBe("5");
    expect(issue?.body).toBe("Body");
    expect(issue?.state).toBe("open");
    expect([...(issue?.markers ?? [])]).toEqual(["trigger"]);
    expect(issue?.attributes.labels).toEqual(["epic:mvp"]);
    expect(issue?.triggerAppliedAt).toBe("2026-12-01T00:03:00Z");
    expect(issue?.comments.map((c) => c.id)).toEqual(["1", "2"]);
    expect(issue?.comments[0]?.author).toBe("alice");
    expect(issue?.comments[1]?.author).toBeUndefined();
  });

  it("maps the issue's own author login to Issue.author, and leaves it unset when the login is null", async () => {
    const s = scripted([ok({ repository: { issue: issueNode({ author: { login: "alice" } }) } })]);
    expect((await fetchIssue(s.ctx, target, "5"))?.author).toBe("alice");
    const t = scripted([ok({ repository: { issue: issueNode({ author: null }) } })]);
    expect((await fetchIssue(t.ctx, target, "5"))?.author).toBeUndefined();
  });

  it("GET_ISSUE selects the issue's own author login, not only the comments' authors", () => {
    const issueHead = GET_ISSUE.slice(0, GET_ISSUE.indexOf("comments("));
    expect(issueHead).toMatch(/author\s*\{\s*login\s*\}/);
  });

  it("omits triggerAppliedAt when the trigger marker is not on the issue", async () => {
    const s = scripted([
      ok({
        repository: {
          issue: issueNode({
            labels: { nodes: [] },
            timelineItems: {
              nodes: [{ createdAt: "2026-12-01T00:01:00Z", label: { name: "argonyx" } }],
            },
          }),
        },
      }),
    ]);
    expect((await fetchIssue(s.ctx, target, "5"))?.triggerAppliedAt).toBeUndefined();
  });

  it("returns null for a NOT_FOUND error", async () => {
    const s = scripted([
      {
        stdout: JSON.stringify({
          data: { repository: { issue: null } },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository", "issue"],
              message: "Could not resolve to an Issue with the number of 9.",
            },
          ],
        }),
        stderr: "gh: Could not resolve to an Issue with the number of 9.",
        code: 1,
      },
    ]);
    expect(await fetchIssue(s.ctx, target, "9")).toBeNull();
  });

  it("returns null for a key that is not an issue number without calling gh", async () => {
    const s = scripted([]);
    expect(await fetchIssue(s.ctx, target, "does-not-exist-9999")).toBeNull();
    expect(s.calls).toHaveLength(0);
  });

  it("follows comment pagination until complete", async () => {
    const s = scripted([
      ok({ repository: { issue: issueNode({ comments: comments(1, 100, "p1") }) } }),
      (call) => {
        expect(call.vars.after).toBe("p1");
        return ok({ repository: { issue: issueNode({ comments: comments(101, 30, null) }) } });
      },
    ]);
    const issue = await fetchIssue(s.ctx, target, "5");
    expect(s.calls).toHaveLength(2);
    expect(issue?.comments).toHaveLength(130);
    expect(issue?.comments.at(-1)?.id).toBe("130");
  });

  it("caps comments at 1000 and warns", async () => {
    const pages = Array.from({ length: 11 }, (_, i) =>
      ok({ repository: { issue: issueNode({ comments: comments(i * 100 + 1, 100, `p${i}`) }) } }),
    );
    const s = scripted(pages);
    const fake = fakeLogger();
    const issue = await fetchIssue({ ...s.ctx, logger: fake.logger }, target, "5");
    expect(issue?.comments).toHaveLength(1000);
    expect(s.calls).toHaveLength(10);
    expect(fake.warn).toHaveBeenCalled();
  });

  it("throws a classified error for a failure that is not NOT_FOUND", async () => {
    const s = scripted([{ stdout: "", stderr: "gh: Bad Gateway (HTTP 502)", code: 1 }]);
    const error = await fetchIssue(s.ctx, target, "5").catch((e: unknown) => e);
    expect(isProviderErrorKind(error, "transient")).toBe(true);
  });
});

describe("fetchIssueStates", () => {
  it("maps OPEN, CLOSED, and a NOT_FOUND alias to open, closed, missing", async () => {
    const s = scripted([
      {
        stdout: JSON.stringify({
          data: { repository: { i1: { state: "OPEN" }, i2: { state: "CLOSED" }, i3: null } },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository", "i3"],
              message: "Could not resolve to an Issue with the number of 3.",
            },
          ],
        }),
        stderr: "gh: Could not resolve to an Issue with the number of 3.",
        code: 1,
      },
    ]);
    const states = await fetchIssueStates(s.ctx, target, ["1", "2", "3", "not-a-number"]);
    expect(s.calls[0]?.operation).toBe("IssueStates");
    expect(states.get("1")).toBe("open");
    expect(states.get("2")).toBe("closed");
    expect(states.get("3")).toBe("missing");
    expect(states.get("not-a-number")).toBe("missing");
    expect(states.size).toBe(4);
  });

  it("batches 50 keys per call", async () => {
    const keys = Array.from({ length: 120 }, (_, i) => String(i + 1));
    const answer = (call: Call) => {
      const repository: Record<string, unknown> = {};
      for (const m of (call.args.find((a) => a.startsWith("query=")) ?? "").matchAll(/i(\d+):/g))
        repository[`i${m[1]}`] = { state: "OPEN" };
      return ok({ repository });
    };
    const s = scripted([answer, answer, answer]);
    const states = await fetchIssueStates(s.ctx, target, keys);
    expect(s.calls).toHaveLength(3);
    expect(states.size).toBe(120);
    expect([...states.values()].every((v) => v === "open")).toBe(true);
  });

  it("makes no call for an empty list", async () => {
    const s = scripted([]);
    expect((await fetchIssueStates(s.ctx, target, [])).size).toBe(0);
    expect(s.calls).toHaveLength(0);
  });
});

describe("fetchMarkerTimeline", () => {
  const event = (type: string, at: string, label: string, actor: string | null = "bob") => ({
    __typename: type,
    createdAt: at,
    actor: actor === null ? null : { login: actor },
    label: { name: label },
  });
  const timeline = (nodes: unknown[], next: string | null = null) =>
    ok({
      repository: {
        issue: {
          timelineItems: { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } },
        },
      },
    });

  it("filters to marker labels and times after since, mapped to added and removed", async () => {
    const s = scripted([
      timeline([
        event("LabeledEvent", "2026-12-01T00:00:01Z", "argonyx"),
        event("LabeledEvent", "2026-12-01T00:00:05Z", "epic:mvp"),
        event("LabeledEvent", "2026-12-01T00:00:10Z", "argonyx:running", null),
        event("UnlabeledEvent", "2026-12-01T00:00:20Z", "argonyx"),
      ]),
    ]);
    const events = await fetchMarkerTimeline(s.ctx, target, "5", "2026-12-01T00:00:01Z");
    expect(s.calls[0]?.operation).toBe("MarkerTimeline");
    expect(events).toEqual([
      { marker: "running", change: "added", at: "2026-12-01T00:00:10Z" },
      { marker: "trigger", change: "removed", at: "2026-12-01T00:00:20Z", actor: "bob" },
    ]);
  });

  it("follows pagination", async () => {
    const s = scripted([
      timeline([event("LabeledEvent", "2026-12-01T00:00:10Z", "argonyx")], "n1"),
      (call) => {
        expect(call.vars.after).toBe("n1");
        return timeline([event("UnlabeledEvent", "2026-12-01T00:00:20Z", "argonyx")]);
      },
    ]);
    const events = await fetchMarkerTimeline(s.ctx, target, "5", "2026-12-01T00:00:00Z");
    expect(events.map((e) => e.change)).toEqual(["added", "removed"]);
  });

  it("throws not_found for a missing issue", async () => {
    const s = scripted([
      {
        stdout: JSON.stringify({
          data: { repository: { issue: null } },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository", "issue"],
              message: "Could not resolve to an Issue with the number of 9.",
            },
          ],
        }),
        stderr: "gh: Could not resolve to an Issue with the number of 9.",
        code: 1,
      },
    ]);
    const error = await fetchMarkerTimeline(s.ctx, target, "9", "2026-12-01T00:00:00Z").catch(
      (e: unknown) => e,
    );
    expect(isProviderErrorKind(error, "not_found")).toBe(true);
  });

  it("throws not_found for a key that is not an issue number without calling gh", async () => {
    const s = scripted([]);
    const error = await fetchMarkerTimeline(s.ctx, target, "nope", "2026-12-01T00:00:00Z").catch(
      (e: unknown) => e,
    );
    expect(isProviderErrorKind(error, "not_found")).toBe(true);
    expect(s.calls).toHaveLength(0);
  });
});
