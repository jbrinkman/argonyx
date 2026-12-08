import { describe, expect, it } from "vitest";
import { parseStatusPaths, splitNul } from "../../src/git/status.js";

describe("parseStatusPaths (git status --porcelain=v1 -z)", () => {
  it("returns the path of each entry", () => {
    expect(parseStatusPaths(" M a.txt\0?? b.txt\0A  dir/c.txt\0")).toEqual([
      "a.txt",
      "b.txt",
      "dir/c.txt",
    ]);
  });

  it("includes both paths of a rename or copy", () => {
    expect(parseStatusPaths("R  new.txt\0old.txt\0 M x\0C  copy.txt\0src.txt\0")).toEqual([
      "new.txt",
      "old.txt",
      "x",
      "copy.txt",
      "src.txt",
    ]);
  });

  it("keeps spaces and newlines inside a path", () => {
    expect(parseStatusPaths("?? a b\nc.txt\0")).toEqual(["a b\nc.txt"]);
  });

  it("is empty for empty output", () => {
    expect(parseStatusPaths("")).toEqual([]);
  });
});

describe("splitNul", () => {
  it("drops the empty trailing entry", () => {
    expect(splitNul("a\0b\0")).toEqual(["a", "b"]);
    expect(splitNul("")).toEqual([]);
  });
});
