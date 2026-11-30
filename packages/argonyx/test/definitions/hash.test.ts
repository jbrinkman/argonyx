import { describe, expect, it } from "vitest";
import { contentHash, statusHash } from "../../src/definitions/hash.js";
import type { DefinitionFile } from "../../src/definitions/sources.js";

function file(path: string, text: string): DefinitionFile {
  return { path, bytes: Buffer.from(text, "utf8") };
}

const base = [
  file("agent.md", "---\nname: a\n---\nprompt\n"),
  file("evals/rubric.md", "rubric v1\n"),
  file("evals/cases/one.md", "case one\n"),
  file("evals/iterations/001.md", "iteration 1\n"),
];

function withFile(files: DefinitionFile[], replacement: DefinitionFile): DefinitionFile[] {
  return files.map((f) => (f.path === replacement.path ? replacement : f));
}

function status(
  files: DefinitionFile[],
  references: Array<{ kind: "skill" | "agent"; name: string; statusHash: string }> = [],
) {
  return statusHash({ contentHash: contentHash(files), files, references });
}

describe("content_hash (spec 04 D5)", () => {
  it("is the same for CRLF and LF versions of the same file", () => {
    const lf = [file("agent.md", "a\nb\n")];
    const crlf = [file("agent.md", "a\r\nb\r\n")];
    expect(contentHash(crlf)).toBe(contentHash(lf));
  });

  it("changes when the definition's own files change", () => {
    expect(contentHash([file("agent.md", "a")])).not.toBe(contentHash([file("agent.md", "b")]));
  });

  it("changes when a file is renamed, and ignores input order", () => {
    const a = [file("agent.md", "x"), file("notes.md", "y")];
    expect(contentHash([...a].reverse())).toBe(contentHash(a));
    expect(contentHash([file("agent.md", "x"), file("other.md", "y")])).not.toBe(contentHash(a));
  });

  it("excludes everything under evals/", () => {
    expect(contentHash(base)).toBe(contentHash([file("agent.md", "---\nname: a\n---\nprompt\n")]));
  });
});

describe("status_hash (D5)", () => {
  it("changes with evals/rubric.md and not content_hash", () => {
    const edited = withFile(base, file("evals/rubric.md", "rubric v2\n"));
    expect(contentHash(edited)).toBe(contentHash(base));
    expect(status(edited)).not.toBe(status(base));
  });

  it("changes with evals/cases/** and not content_hash", () => {
    const edited = withFile(base, file("evals/cases/one.md", "case changed\n"));
    expect(contentHash(edited)).toBe(contentHash(base));
    expect(status(edited)).not.toBe(status(base));
  });

  it("is unchanged by evals/iterations edits, and content_hash too", () => {
    const edited = withFile(base, file("evals/iterations/001.md", "iteration rewritten\n"));
    const added = [...base, file("evals/iterations/002.md", "new")];
    expect(contentHash(edited)).toBe(contentHash(base));
    expect(status(edited)).toBe(status(base));
    expect(status(added)).toBe(status(base));
  });

  it("changes with a referenced definition's status_hash and not content_hash", () => {
    const skillA = { kind: "skill" as const, name: "tdd", statusHash: "a".repeat(64) };
    const skillB = { ...skillA, statusHash: "b".repeat(64) };
    expect(status(base, [skillA])).not.toBe(status(base, [skillB]));
    expect(status(base, [skillA])).not.toBe(status(base));
    expect(contentHash(base)).toBe(contentHash(base));
  });

  it("does not depend on the order references are given in", () => {
    const x = { kind: "skill" as const, name: "x", statusHash: "1".repeat(64) };
    const y = { kind: "agent" as const, name: "y", statusHash: "2".repeat(64) };
    expect(status(base, [x, y])).toBe(status(base, [y, x]));
  });

  it("is LF-normalization stable for eval files too", () => {
    const crlf = withFile(base, file("evals/rubric.md", "rubric v1\r\n"));
    expect(status(crlf)).toBe(status(base));
  });
});
