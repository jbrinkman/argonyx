import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FsSource, GitRefSource } from "../../src/definitions/sources.js";
import { tempDir } from "../db/helpers.js";
import { FakeGit, type FakeRepo } from "../support/fake-git.js";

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
  function repo(files: Record<string, string> = {}): {
    root: string;
    git: FakeGit;
    fake: FakeRepo;
  } {
    const root = tempDir();
    const git = new FakeGit();
    const fake = git.createRepo(root, {
      files: {
        "agents/builder/agent.md": "committed\n",
        "skills/tdd/SKILL.md": "skill\n",
        ...files,
      },
    });
    return { root, git, fake };
  }

  it("reads the ref's content and ignores uncommitted working tree changes", async () => {
    const { root, git } = repo();
    write(root, "agents/builder/agent.md", "dirty edit\n");
    write(root, "agents/untracked/agent.md", "new\n");
    const source = new GitRefSource({ git, repoPath: root, ref: "main" });
    expect(await source.list("agent")).toEqual(["builder"]);
    const files = await source.readDir("agent", "builder");
    expect(text(files[0] as { bytes: Uint8Array })).toBe("committed\n");
  });

  it("reports the commit SHA the ref names", async () => {
    const { root, git, fake } = repo();
    const source = new GitRefSource({ git, repoPath: root, ref: "main" });
    expect(await source.commitSha()).toBe(fake.branchSha("main"));
  });

  it("reads under a subdirectory when one is given", async () => {
    const root = tempDir();
    const git = new FakeGit();
    git.createRepo(root, { files: { "lib/agents/a/agent.md": "x\n" } });
    const source = new GitRefSource({ git, repoPath: root, ref: "main", subdir: "lib" });
    expect(await source.list("agent")).toEqual(["a"]);
  });

  it("normalizes CRLF to LF and does not resolve a hostile ref", async () => {
    const { root, git } = repo({ "agents/crlf/agent.md": "a\r\nb\r\n" });
    const files = await new GitRefSource({ git, repoPath: root, ref: "main" }).readDir(
      "agent",
      "crlf",
    );
    expect(text(files[0] as { bytes: Uint8Array })).toBe("a\nb\n");
    const hostile = new GitRefSource({ git, repoPath: root, ref: "main; touch pwned" });
    await expect(hostile.commitSha()).rejects.toThrow();
  });
});
