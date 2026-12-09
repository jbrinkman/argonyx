import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeDir } from "../support/providers/file-support.js";
import { run, sandbox } from "./cli-helpers.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

describe("argonyx init (spec 08 R2, vibe-arg-18 D8)", () => {
  it("creates the config folder with settings, an empty project list, projects/, and the library directories", async () => {
    const box = await sandbox();
    roots.push(box.root);
    const { out, exitCode } = await run(box, ["init"]);
    expect(exitCode).toBe(0);
    expect(out).toContain(box.configRepo);
    expect(await readFile(join(box.configRepo, "projects.yaml"), "utf8")).toBe("projects: []\n");
    expect(await readFile(join(box.configRepo, "settings.yaml"), "utf8")).toMatch(/^# /);
    expect(await readdir(join(box.configRepo, "projects"))).toEqual([]);
    // It is not a Git repository: the config folder is plain files.
    expect(await readdir(box.configRepo)).not.toContain(".git");
    expect(await readdir(box.configRepo)).toContain("library.lock.yaml");
    // The shipped library is copied in.
    expect(await readdir(join(box.configRepo, "agents"))).toContain("builder");
    expect(await readdir(join(box.configRepo, "workflows"))).toContain("issue-to-pr");
  });

  it("--path creates the folder elsewhere", async () => {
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
