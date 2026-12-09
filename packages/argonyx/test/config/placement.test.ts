import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { configFolderInsideRepo } from "../../src/config/placement.js";

const root = resolve("/work");

describe("configFolderInsideRepo: the config folder stays outside every repository and worktree", () => {
  it("names the repository that contains the config folder", () => {
    const repo = join(root, "app");
    expect(configFolderInsideRepo(join(repo, "cfg"), [join(root, "other"), repo])).toBe(repo);
  });

  it("treats a config folder inside a run worktree as inside its repository", () => {
    const repo = join(root, "app");
    const worktree = join(repo, ".argonyx", "worktrees", "run-1");
    expect(configFolderInsideRepo(join(worktree, "cfg"), [repo])).toBe(repo);
  });

  it("treats the repository root itself as inside", () => {
    const repo = join(root, "app");
    expect(configFolderInsideRepo(repo, [repo])).toBe(repo);
  });

  it("accepts a sibling folder, even when its name shares a prefix with a repository", () => {
    expect(configFolderInsideRepo(join(root, "app-config"), [join(root, "app")])).toBeUndefined();
  });

  it("accepts a config folder that contains a repository, and an empty list", () => {
    expect(configFolderInsideRepo(root, [join(root, "app")])).toBeUndefined();
    expect(configFolderInsideRepo(root, [])).toBeUndefined();
  });
});
