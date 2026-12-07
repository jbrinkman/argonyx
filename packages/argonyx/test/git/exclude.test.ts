import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureExcluded } from "../../src/git/exclude.js";
import { FakeGit } from "../support/fake-git.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await removeDir(dirs.pop() as string);
});

async function setup() {
  const root = await makeTempDir("argonyx-excl-");
  dirs.push(root);
  const git = new FakeGit();
  git.createRepo(root);
  return { root, git, file: join(root, ".git", "info", "exclude") };
}

describe("ensureExcluded", () => {
  it("creates the exclude file with the entry when there is none", async () => {
    const { root, git, file } = await setup();
    expect(await ensureExcluded(git, root, ".argonyx/worktrees/")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(".argonyx/worktrees/\n");
  });

  it("adds the entry once: a second call changes nothing", async () => {
    const { root, git, file } = await setup();
    await ensureExcluded(git, root, ".argonyx/worktrees/");
    expect(await ensureExcluded(git, root, ".argonyx/worktrees/")).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(".argonyx/worktrees/\n");
  });

  it("starts the entry on a new line when the file lacks a trailing newline", async () => {
    const { root, git, file } = await setup();
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(file, "*.log");
    await ensureExcluded(git, root, "x/");
    expect(readFileSync(file, "utf8")).toBe("*.log\nx/\n");
  });

  it("recognises an existing entry written with CRLF line endings", async () => {
    const { root, git, file } = await setup();
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(file, "x/\r\ny/\r\n");
    expect(await ensureExcluded(git, root, "x/")).toBe(false);
  });

  it("resolves a relative path git prints against the repository, with forward slashes", async () => {
    const { root, file } = await setup();
    const relative = new FakeGit();
    relative.gitPath = async () => ".git/info/exclude";
    expect(await ensureExcluded(relative, root, "z/")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("z/\n");
  });

  it("throws when git cannot locate the exclude file", async () => {
    const { root } = await setup();
    const none = new FakeGit();
    none.gitPath = async () => undefined;
    await expect(ensureExcluded(none, root, "z/")).rejects.toThrow(/exclude file/);
  });
});
