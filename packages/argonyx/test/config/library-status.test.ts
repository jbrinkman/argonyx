import { describe, expect, it } from "vitest";
import { parseLibraryLock, renderLibraryLock } from "../../src/config/library-lock.js";
import { libraryStatus, type StatusInput } from "../../src/config/library-status.js";

const entry = { kind: "agent" as const, name: "builder", upstream: "B", installed: "I" };

function statusOf(input: Partial<StatusInput>) {
  const found = libraryStatus({
    lock: [
      {
        kind: "agent",
        name: "builder",
        upstream_hash: "B",
        installed_hash: "I",
        argonyx_version: "0",
      },
    ],
    local: new Map([["agent:builder", "I"]]),
    upstream: new Map([["agent:builder", "B"]]),
    ...input,
  });
  return found.find((r) => r.name === "builder")?.state;
}

describe("library status (vibe-arg-18 criterion 3, decided from hashes only)", () => {
  it("is current when the copy and the built-in are both unchanged since the copy", () => {
    expect(statusOf({})).toBe("current");
  });

  it("is update available when the operator has not edited it and the built-in changed", () => {
    expect(statusOf({ upstream: new Map([["agent:builder", "B2"]]) })).toBe("update available");
  });

  it("is modified, not an update, when the operator edited it and the built-in did not change", () => {
    expect(statusOf({ local: new Map([["agent:builder", "L"]]) })).toBe("modified");
  });

  it("is a conflict when it was edited locally and the built-in also changed", () => {
    expect(
      statusOf({
        local: new Map([["agent:builder", "L"]]),
        upstream: new Map([["agent:builder", "B2"]]),
      }),
    ).toBe("conflict");
  });

  it("is new when the built-in is absent from the lock", () => {
    expect(statusOf({ lock: [] })).toBe("new");
  });

  it("is missing when it is in the lock and the local file is gone", () => {
    expect(statusOf({ local: new Map() })).toBe("missing");
  });

  it("is removed upstream when it is in the lock and no longer a built-in", () => {
    expect(statusOf({ upstream: new Map() })).toBe("removed upstream");
  });

  it("reads no files: the inputs are plain maps and the result is one record per definition", () => {
    const found = libraryStatus({
      lock: [],
      local: new Map(),
      upstream: new Map([
        ["agent:a", "1"],
        ["workflow:w", "2"],
      ]),
    });
    expect(found.map((r) => `${r.kind}/${r.name}:${r.state}`)).toEqual([
      "agent/a:new",
      "workflow/w:new",
    ]);
  });
});

describe("library lock file", () => {
  it("round-trips entries", () => {
    const text = renderLibraryLock([
      {
        kind: entry.kind,
        name: entry.name,
        upstream_hash: "B",
        installed_hash: "I",
        argonyx_version: "1.2.3",
      },
    ]);
    const parsed = parseLibraryLock(text);
    expect(parsed.errors).toEqual([]);
    expect(parsed.lock).toEqual([
      {
        kind: "agent",
        name: "builder",
        upstream_hash: "B",
        installed_hash: "I",
        argonyx_version: "1.2.3",
      },
    ]);
  });

  it("accepts an unknown key with a warning", () => {
    const parsed = parseLibraryLock(
      "definitions:\n  - kind: agent\n    name: a\n    upstream_hash: B\n    installed_hash: I\n    argonyx_version: '1'\n    extra: 1\nfuture: true\n",
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.lock).toHaveLength(1);
    expect(parsed.warnings.join(" ")).toMatch(/extra/);
    expect(parsed.warnings.join(" ")).toMatch(/future/);
  });

  it("treats an absent file as an empty lock and a malformed one as an error", () => {
    expect(parseLibraryLock(undefined)).toEqual({ lock: [], errors: [], warnings: [] });
    expect(parseLibraryLock("definitions: 3").errors.length).toBeGreaterThan(0);
    expect(parseLibraryLock(": : :").errors.length).toBeGreaterThan(0);
  });
});
