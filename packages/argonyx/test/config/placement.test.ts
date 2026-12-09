import { mkdir, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configFolderInsideRepo } from "../../src/config/placement.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

const temps: string[] = [];
afterEach(async () => {
  while (temps.length) await removeDir(temps.pop() as string);
});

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

  it("follows a symbolic link: a config folder linked into a repository is inside it", async () => {
    const base = await makeTempDir("argonyx-placement-");
    temps.push(base);
    const repo = join(base, "app");
    await mkdir(join(repo, "cfg"), { recursive: true });
    const link = join(base, "config-link");
    // A junction needs no privilege on Windows; elsewhere it is a plain directory link.
    await symlink(join(repo, "cfg"), link, "junction");
    expect(configFolderInsideRepo(link, [repo])).toBe(repo);
    // A path below the link that does not exist yet is inside as well.
    expect(configFolderInsideRepo(join(link, "new"), [repo])).toBe(repo);
  });

  it("recognises a repository reached through a link as the same place", async () => {
    const base = await makeTempDir("argonyx-placement-");
    temps.push(base);
    const repo = join(base, "app");
    await mkdir(join(repo, "cfg"), { recursive: true });
    const repoLink = join(base, "app-link");
    await symlink(repo, repoLink, "junction");
    expect(configFolderInsideRepo(join(repo, "cfg"), [repoLink])).toBe(repoLink);
  });
});
