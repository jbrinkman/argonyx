import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseProjectSettings,
  validateProjectSettings,
} from "../../src/config/project-settings.js";
import {
  defaultBranchName,
  readProjectSettings,
} from "../../src/config/project-settings-reader.js";
import { DEFAULT_USER_SETTINGS } from "../../src/config/user-settings.js";
import { FakeGit, type FakeRepo } from "../support/fake-git.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await removeDir(dirs.pop() as string);
});

const SETTINGS = ".argonyx/settings.yaml";
const git = new FakeGit();

async function repo(settingsYaml?: string): Promise<{ dir: string; fake: FakeRepo }> {
  const parent = await makeTempDir("argonyx-ps-");
  dirs.push(parent);
  const dir = join(parent, "repo");
  const fake = git.createRepo(dir, {
    files: { "f.txt": "x", ...(settingsYaml !== undefined ? { [SETTINGS]: settingsYaml } : {}) },
  });
  return { dir, fake };
}

describe("readProjectSettings (spec 08 R5)", () => {
  it("does not see a working-tree change, and sees one committed to the default branch", async () => {
    const { dir, fake } = await repo("limits: { max_attempts: 2 }\n");
    // The working tree says 1; only the committed 2 counts.
    writeFileSync(join(dir, SETTINGS), "limits: { max_attempts: 1 }\n");
    const before = await readProjectSettings({ repoPath: dir, git });
    if (!before.ok) throw new Error(before.errors.join());
    expect(before.settings.limits.max_attempts).toBe(2);
    expect(before.source).toBe("local");

    fake.commitOn("main", { [SETTINGS]: "limits: { max_attempts: 1 }\n" }, "lower");
    const after = await readProjectSettings({ repoPath: dir, git });
    if (!after.ok) throw new Error(after.errors.join());
    expect(after.settings.limits.max_attempts).toBe(1);
    expect(after.commitSha).toBe(fake.branchSha("main"));
    expect(after.commitSha).not.toBe(before.commitSha);
  });

  it("prefers origin/<default> over the local branch", async () => {
    const { dir, fake } = await repo("limits: { max_attempts: 2 }\n");
    fake.addRemote("origin", "https://example.test/o/r.git");
    await git.fetch(dir, "origin", "+refs/heads/main:refs/remotes/origin/main");
    fake.commitOn("main", { [SETTINGS]: "limits: { max_attempts: 1 }\n" }, "local only");
    const r = await readProjectSettings({ repoPath: dir, git });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.source).toBe("origin");
    expect(r.settings.limits.max_attempts).toBe(2);
  });

  it("a missing settings file returns defaults and no error", async () => {
    const { dir } = await repo();
    const r = await readProjectSettings({ repoPath: dir, git });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.settings.routing.default).toBe("issue-to-pr");
    expect(r.settings.gates).toEqual({ after_each_task: [], final: [] });
    expect(r.warnings).toEqual([]);
  });

  it("an invalid file returns an error value", async () => {
    const { dir } = await repo("limits: { max_attempts: many }\n");
    const r = await readProjectSettings({ repoPath: dir, git });
    expect(r.ok).toBe(false);
  });

  it("an unreadable default branch is an error value naming the branch", async () => {
    const { dir } = await repo("");
    const empty = new FakeGit();
    await empty.init(dir, "main");
    const r = await readProjectSettings({ repoPath: dir, git: empty });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toContain('default branch "main" was not found');
  });
});

describe("defaultBranchName", () => {
  it("uses origin/HEAD when it is set", async () => {
    const { dir, fake } = await repo("");
    fake.addRemote("origin", "u", []);
    fake.refs.set("refs/remotes/origin/develop", fake.branchSha("main") as string);
    fake.setOriginHead("develop");
    expect(await defaultBranchName(git, dir)).toBe("develop");
  });

  it("falls back to main, then master, then main when nothing exists", async () => {
    const { dir, fake } = await repo("");
    expect(await defaultBranchName(git, dir)).toBe("main");
    fake.renameBranch("main", "master");
    expect(await defaultBranchName(git, dir)).toBe("master");
    fake.renameBranch("master", "trunk");
    expect(await defaultBranchName(git, dir)).toBe("main");
  });
});

describe("validateProjectSettings (spec 08 R5)", () => {
  const user = DEFAULT_USER_SETTINGS;
  it("rejects a per-project cap above the global cap", () => {
    const { settings } = parseProjectSettings({ concurrency: { per_project: 11 } });
    expect(validateProjectSettings(settings, user)).toEqual([
      "concurrency.per_project: 11 is above the global cap 10",
    ]);
  });
  it("rejects limits above ceilings", () => {
    const { settings } = parseProjectSettings({ limits: { max_attempts: 6 } });
    expect(validateProjectSettings(settings, user)).toEqual([
      "limits.max_attempts: 6 is above the ceiling 5",
    ]);
  });
  it("rejects a poll interval below 1 (schema) and malformed gates", () => {
    expect(parseProjectSettings({ polling: { poll_interval_minutes: 0 } }).errors).toHaveLength(1);
    const gates = parseProjectSettings({ gates: { final: [{ name: "x" }] } });
    expect(gates.errors).toEqual(["gates.final[0].run: is required"]);
  });
  it("unknown keys warn and are not an error", () => {
    const r = parseProjectSettings({ extra: 1 });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual(["extra: unknown key"]);
  });
  it("accepts a lowered cap and lowered limits", () => {
    const { settings } = parseProjectSettings({
      concurrency: { per_project: 1 },
      limits: { max_attempts: 2 },
    });
    expect(validateProjectSettings(settings, user)).toEqual([]);
  });
});
