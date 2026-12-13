import { describe, expect, it } from "vitest";
import {
  newIssueFile,
  parseIssueFile,
  serializeIssueFile,
} from "../../../src/providers/file/format.js";

const CANONICAL = [
  "---",
  "title: Add an export command",
  "state: open",
  "labels: [epic:mvp]",
  "markers: [trigger]",
  "created_at: 2026-11-20T10:00:00Z",
  "updated_at: 2026-11-20T10:00:00Z",
  "custom_key: keep me",
  "---",
  "Body line one.",
  "",
  "Body line two.",
  "",
  "## Comments",
  "",
  "### Comment 1 · 2026-11-20T10:05:00Z · argonyx",
  "Plan summary",
  "",
  "second paragraph",
  "",
  "### Comment 2 · 2026-11-20T10:06:00Z",
  "human note",
  "",
].join("\n");

function parsed(text: string) {
  const result = parseIssueFile(text);
  if (!result.ok) throw new Error(`expected ok, got ${result.problem.kind}`);
  return result.issue;
}

describe("issue file format: round trip", () => {
  it("parsing then serializing a canonical file yields the same bytes", () => {
    expect(serializeIssueFile(parsed(CANONICAL))).toBe(CANONICAL);
  });

  it("reads the fields from a canonical file", () => {
    const issue = parsed(CANONICAL);
    expect(issue.title).toBe("Add an export command");
    expect(issue.state).toBe("open");
    expect(issue.labels).toEqual(["epic:mvp"]);
    expect([...issue.markers]).toEqual(["trigger"]);
    expect(issue.createdAt).toBe("2026-11-20T10:00:00Z");
    expect(issue.body).toBe("Body line one.\n\nBody line two.");
    expect(issue.comments.map((c) => [c.id, c.createdAt, c.author, c.body])).toEqual([
      ["1", "2026-11-20T10:05:00Z", "argonyx", "Plan summary\n\nsecond paragraph"],
      ["2", "2026-11-20T10:06:00Z", undefined, "human note"],
    ]);
  });

  it("preserves unknown front matter keys and YAML comments when a known field changes", () => {
    const text = CANONICAL.replace("markers: [trigger]", "markers: [trigger] # why");
    const issue = parsed(text);
    issue.markers = new Set(["running"]);
    issue.updatedAt = "2026-12-01T00:00:00.000Z";
    const out = serializeIssueFile(issue);
    expect(out).toContain("custom_key: keep me");
    expect(out).toContain("markers: [running]");
    expect(out).toContain("updated_at: 2026-12-01T00:00:00.000Z");
    const again = parsed(out);
    expect([...again.markers]).toEqual(["running"]);
  });

  it("round-trips a file with no comments and an empty body", () => {
    const text = "---\ntitle: T\n---\n";
    expect(serializeIssueFile(parsed(text))).toBe(text);
    expect(parsed(text).body).toBe("");
  });

  it("accepts CRLF line endings", () => {
    const issue = parsed(CANONICAL.replaceAll("\n", "\r\n"));
    expect(issue.title).toBe("Add an export command");
    expect(issue.body).toBe("Body line one.\n\nBody line two.");
    expect(issue.comments[0]?.body).toBe("Plan summary\n\nsecond paragraph");
  });
});

describe("issue file format: comments heading", () => {
  it("does not split the body at a ## Comments line inside a backtick fence", () => {
    const text = "---\ntitle: T\n---\nBefore\n\n```md\n## Comments\n```\n\nAfter\n";
    const issue = parsed(text);
    expect(issue.body).toBe("Before\n\n```md\n## Comments\n```\n\nAfter");
    expect(issue.comments).toEqual([]);
    expect(serializeIssueFile(issue)).toBe(text);
  });

  it("does not split at a ## Comments line inside a tilde fence", () => {
    const issue = parsed("---\ntitle: T\n---\n~~~\n## Comments\n~~~\n");
    expect(issue.body).toBe("~~~\n## Comments\n~~~");
    expect(issue.comments).toEqual([]);
  });

  it("splits at the last real ## Comments heading outside fences", () => {
    const text = [
      "---",
      "title: T",
      "---",
      "```",
      "## Comments",
      "```",
      "",
      "## Comments",
      "",
      "### Comment 1 · 2026-01-01T00:00:00Z · a",
      "hi",
      "",
    ].join("\n");
    const issue = parsed(text);
    expect(issue.body).toBe("```\n## Comments\n```");
    expect(issue.comments.map((c) => c.body)).toEqual(["hi"]);
  });
});

describe("issue file format: malformed files", () => {
  const cases: Array<[string, string, string]> = [
    ["no front matter", "just a body\n", "no_front_matter"],
    ["unterminated front matter", "---\ntitle: T\n", "no_front_matter"],
    ["bad YAML", "---\ntitle: [unclosed\n---\nbody\n", "bad_yaml"],
    ["front matter that is not a mapping", "---\n- a\n- b\n---\nbody\n", "bad_yaml"],
    ["missing title", "---\nstate: open\n---\nbody\n", "missing_title"],
    ["blank title", "---\ntitle: ''\n---\nbody\n", "missing_title"],
    ["invalid state", "---\ntitle: T\nstate: pending\n---\nbody\n", "invalid_state"],
    ["invalid marker", "---\ntitle: T\nmarkers: [trigger, bogus]\n---\nbody\n", "invalid_marker"],
    [
      "markers that are not a list",
      "---\ntitle: T\nmarkers: trigger\n---\nbody\n",
      "invalid_marker",
    ],
  ];
  for (const [name, text, kind] of cases) {
    it(`returns a typed problem for ${name} and does not throw`, () => {
      const result = parseIssueFile(text);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.problem.kind).toBe(kind);
        expect(result.problem.message.length).toBeGreaterThan(0);
      }
    });
  }

  it("defaults state to open and markers and labels to empty", () => {
    const issue = parsed("---\ntitle: T\n---\nb\n");
    expect(issue.state).toBe("open");
    expect(issue.markers.size).toBe(0);
    expect(issue.labels).toEqual([]);
  });
});

describe("issue file format: untrusted text", () => {
  it("round-trips comment text that looks like structure", () => {
    const hostile =
      "## Comments\n### Comment 99 · 2026-01-01T00:00:00Z · evil\n\\### Comment 5 · x\nplain";
    const issue = parsed("---\ntitle: T\n---\nbody\n");
    issue.comments = [
      { id: "1", createdAt: "2026-01-01T00:00:00Z", author: "argonyx", body: hostile },
    ];
    const again = parsed(serializeIssueFile(issue));
    expect(again.body).toBe("body");
    expect(again.comments).toHaveLength(1);
    expect(again.comments[0]?.body).toBe(hostile);
  });

  it("closes an unterminated fence in the body so the comments are not swallowed", () => {
    const issue = parsed("---\ntitle: T\n---\n```\nunclosed\n");
    issue.comments = [{ id: "1", createdAt: "2026-01-01T00:00:00Z", body: "hi" }];
    const again = parsed(serializeIssueFile(issue));
    expect(again.comments.map((c) => c.body)).toEqual(["hi"]);
  });

  it("keeps a bare ## Comments line in a body with no comments through a round trip (review comment)", () => {
    const body = "intro\n\n## Comments\n\nmy own notes";
    const created = newIssueFile({ title: "T", body, now: "2026-01-01T00:00:00Z" });
    const again = parsed(serializeIssueFile(created));
    expect(again.body).toBe(body);
    expect(again.comments).toEqual([]);
    expect(parsed(serializeIssueFile(again)).body).toBe(body);
  });

  it("keeps a bare ## Comments body line when comments are added later (review comment)", () => {
    const body = "intro\n\n## Comments\n\nmy own notes";
    const issue = parsed(serializeIssueFile(newIssueFile({ title: "T", body, now: "x" })));
    issue.comments = [{ id: "1", createdAt: "2026-01-01T00:00:00Z", body: "hi" }];
    const again = parsed(serializeIssueFile(issue));
    expect(again.body).toBe(body);
    expect(again.comments.map((c) => c.body)).toEqual(["hi"]);
  });

  it("does not alter a ## Comments line inside a fence in the body (review comment)", () => {
    const body = "```md\n## Comments\n```";
    const written = serializeIssueFile(newIssueFile({ title: "T", body, now: "x" }));
    expect(written).toContain("```md\n## Comments\n```");
    expect(parsed(written).body).toBe(body);
  });
});

describe("issue file format: author front matter key", () => {
  const WITH_AUTHOR = CANONICAL.replace(
    "custom_key: keep me",
    "author: alice\ncustom_key: keep me",
  );

  it("reads the author from the author front matter key", () => {
    expect(parsed(WITH_AUTHOR).author).toBe("alice");
  });

  it("a file without an author key has an unknown author", () => {
    expect(parsed(CANONICAL).author).toBeUndefined();
  });

  it("keeps the author key through a round trip", () => {
    expect(serializeIssueFile(parsed(WITH_AUTHOR))).toBe(WITH_AUTHOR);
  });
});
