import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git, removeDir } from "../support/providers/file-support.js";
import { run, sandbox } from "./cli-helpers.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

describe("argonyx init (spec 08 R2)", () => {
  it("creates a git repo with settings, an empty project list, and library directories, committing nothing", async () => {
    const box = await sandbox();
    roots.push(box.root);
    const { out, exitCode } = await run(box, ["init"]);
    expect(exitCode).toBe(0);
    expect(out).toContain(box.configRepo);
    expect((await stat(join(box.configRepo, ".git"))).isDirectory()).toBe(true);
    expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe("projects: []\n");
    expect(await readFile(join(box.configRepo, "settings.yaml"), "utf8")).toMatch(/^# /);
    for (const dir of ["agents", "skills", "workflows"]) {
      expect(await readdir(join(box.configRepo, dir))).toEqual([".gitkeep"]);
    }
    expect((await readdir(box.configRepo)).sort()).toEqual(
      [
        ".git",
        ".gitignore",
        "agents",
        "projects.yaml",
        "settings.yaml",
        "skills",
        "workflows",
      ].sort(),
    );
    // Nothing is committed: no HEAD commit exists, and everything is untracked.
    await expect(git(box.configRepo, "rev-parse", "--verify", "HEAD")).rejects.toThrow();
    expect(await git(box.configRepo, "branch", "--show-current")).toBe("main");
    expect(await git(box.configRepo, "ls-files")).toBe("");
  });

  it("--path creates the repo elsewhere", async () => {
    const box = await sandbox();
    roots.push(box.root);
    const target = join(box.root, "elsewhere");
    const { exitCode } = await run(box, ["init", "--path", target]);
    expect(exitCode).toBe(0);
    expect((await stat(join(target, "projects.yaml"))).isFile()).toBe(true);
  });

  it("refuses a non-empty target and changes nothing", async () => {
    const box = await sandbox();
    roots.push(box.root);
    await mkdir(box.configRepo, { recursive: true });
    await writeFile(join(box.configRepo, "mine.txt"), "keep");
    const { out, exitCode } = await run(box, ["init"]);
    expect(exitCode).toBe(1);
    expect(out).toMatch(/not empty/);
    expect(await readdir(box.configRepo)).toEqual(["mine.txt"]);
  });

  it("accepts an existing empty directory", async () => {
    const box = await sandbox();
    roots.push(box.root);
    await mkdir(box.configRepo, { recursive: true });
    expect((await run(box, ["init"])).exitCode).toBe(0);
  });
});
