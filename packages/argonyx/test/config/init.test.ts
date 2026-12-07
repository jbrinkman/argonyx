import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeDir } from "../support/providers/file-support.js";
import { gitFake, run, sandbox } from "./cli-helpers.js";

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
    expect(gitFake.repoAt(box.configRepo).defaultBranch).toBe("main");
    expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe("projects: []\n");
    expect(await readFile(join(box.configRepo, "settings.yaml"), "utf8")).toMatch(/^# /);
    for (const dir of ["agents", "skills", "workflows"]) {
      expect(await readdir(join(box.configRepo, dir))).toEqual([".gitkeep"]);
    }
    expect((await readdir(box.configRepo)).sort()).toEqual(
      [".gitignore", "agents", "projects.yaml", "settings.yaml", "skills", "workflows"].sort(),
    );
    // Nothing is committed: no HEAD commit exists, and everything is untracked.
    expect(await gitFake.resolveCommit(box.configRepo, "HEAD")).toBeUndefined();
    expect(gitFake.repoAt(box.configRepo).commits.size).toBe(0);
    expect((await gitFake.statusPaths(box.configRepo)).length).toBeGreaterThan(0);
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
