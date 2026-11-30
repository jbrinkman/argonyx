import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FsSource, GitRefSource } from "../../src/definitions/sources.js";
import { tempDir } from "../db/helpers.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function write(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

function text(file: { bytes: Uint8Array }): string {
  return Buffer.from(file.bytes).toString("utf8");
}

describe("FsSource (spec 04 R2)", () => {
  it("lists definition names per kind and reads a definition's files, with LF line endings", async () => {
    const root = tempDir();
    write(root, "agents/builder/agent.md", "---\r\nname: builder\r\n---\r\nbody\r\n");
    write(root, "agents/builder/evals/rubric.md", "rubric\n");
    write(root, "agents/planner/agent.md", "x");
    write(root, "skills/tdd/SKILL.md", "skill");
    write(root, "workflows/default/workflow.yaml", "name: default\n");
    const source = new FsSource(root);
    expect(await source.list("agent")).toEqual(["builder", "planner"]);
    expect(await source.list("skill")).toEqual(["tdd"]);
    expect(await source.list("workflow")).toEqual(["default"]);
    const files = await source.readDir("agent", "builder");
    expect(files.map((f) => f.path)).toEqual(["agent.md", "evals/rubric.md"]);
    expect(text(files[0] as { bytes: Uint8Array })).toBe("---\nname: builder\n---\nbody\n");
  });

  it("lists nothing for a missing root or kind directory", async () => {
    const source = new FsSource(join(tempDir(), "absent"));
    expect(await source.list("agent")).toEqual([]);
  });
});

describe("GitRefSource (R2)", () => {
  function repo(): string {
    const root = tempDir();
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.email", "t@example.com");
    git(root, "config", "user.name", "t");
    git(root, "config", "commit.gpgsign", "false");
    write(root, "agents/builder/agent.md", "committed\n");
    write(root, "skills/tdd/SKILL.md", "skill\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");
    return root;
  }

  it("reads the ref's content and ignores uncommitted working tree changes", async () => {
    const root = repo();
    write(root, "agents/builder/agent.md", "dirty edit\n");
    write(root, "agents/untracked/agent.md", "new\n");
    const source = new GitRefSource({ repoPath: root, ref: "main" });
    expect(await source.list("agent")).toEqual(["builder"]);
    const files = await source.readDir("agent", "builder");
    expect(text(files[0] as { bytes: Uint8Array })).toBe("committed\n");
  });

  it("reports the commit SHA that git rev-parse gives for the ref", async () => {
    const root = repo();
    const source = new GitRefSource({ repoPath: root, ref: "main" });
    expect(await source.commitSha()).toBe(git(root, "rev-parse", "main^{commit}"));
  });

  it("reads under a subdirectory when one is given", async () => {
    const root = tempDir();
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.email", "t@example.com");
    git(root, "config", "user.name", "t");
    git(root, "config", "commit.gpgsign", "false");
    write(root, "lib/agents/a/agent.md", "x\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");
    const source = new GitRefSource({ repoPath: root, ref: "main", subdir: "lib" });
    expect(await source.list("agent")).toEqual(["a"]);
  });

  it("normalizes CRLF to LF and does not use a shell for a hostile ref", async () => {
    const root = repo();
    write(root, "agents/crlf/agent.md", "a\r\nb\r\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "crlf");
    const files = await new GitRefSource({ repoPath: root, ref: "main" }).readDir("agent", "crlf");
    expect(text(files[0] as { bytes: Uint8Array })).toBe("a\nb\n");
    const hostile = new GitRefSource({ repoPath: root, ref: "main; touch pwned" });
    await expect(hostile.commitSha()).rejects.toThrow();
  });
});
