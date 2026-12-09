import { mkdir, writeFile } from "node:fs/promises";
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
import { sha256 } from "../../src/db/hash.js";
import { FakeGit } from "../support/fake-git.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await removeDir(dirs.pop() as string);
});

const git = new FakeGit();

async function configWith(alias: string, settingsYaml?: string): Promise<string> {
  const dir = await makeTempDir("argonyx-ps-");
  dirs.push(dir);
  await mkdir(join(dir, "projects", alias), { recursive: true });
  if (settingsYaml !== undefined) {
    await writeFile(join(dir, "projects", alias, "settings.yaml"), settingsYaml);
  }
  return dir;
}

describe("readProjectSettings reads the config folder (vibe-arg-18 criterion 4)", () => {
  it("reads projects/<alias>/settings.yaml and returns its text and hash", async () => {
    const text = "limits: { max_attempts: 2 }\n";
    const dir = await configWith("arg", text);
    const r = await readProjectSettings({ configDir: dir, alias: "arg" });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.settings.limits.max_attempts).toBe(2);
    expect(r.text).toBe(text);
    expect(r.contentHash).toBe(sha256(text));
  });

  it("never reads the project repository: a settings file there is ignored", async () => {
    const dir = await configWith("arg");
    const repo = await makeTempDir("argonyx-repo-");
    dirs.push(repo);
    await mkdir(join(repo, ".argonyx"));
    await writeFile(join(repo, ".argonyx", "settings.yaml"), "limits: { max_attempts: 1 }\n");
    const r = await readProjectSettings({ configDir: dir, alias: "arg" });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.settings.limits.max_attempts).toBeUndefined();
  });

  it("a missing file returns defaults with the hash of the empty string", async () => {
    const dir = await configWith("arg");
    const r = await readProjectSettings({ configDir: dir, alias: "arg" });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.settings.routing.default).toBe("issue-to-pr");
    expect(r.settings.gates).toEqual({ after_each_task: [], final: [] });
    expect(r.text).toBe("");
    expect(r.contentHash).toBe(sha256(""));
    expect(r.warnings).toEqual([]);
  });

  it("an invalid file returns an error value naming the file", async () => {
    const dir = await configWith("arg", "limits: { max_attempts: many }\n");
    const r = await readProjectSettings({ configDir: dir, alias: "arg" });
    expect(r.ok).toBe(false);
    const broken = await configWith("arg", "limits: [unclosed\n");
    const b = await readProjectSettings({ configDir: broken, alias: "arg" });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.errors.join()).toMatch(/settings\.yaml/);
  });
});

describe("defaultBranchName", () => {
  it("uses origin/HEAD when it is set", async () => {
    const dir = await makeTempDir("argonyx-ps-");
    dirs.push(dir);
    const fake = git.createRepo(join(dir, "repo"), { files: { "f.txt": "x" } });
    fake.addRemote("origin", "u", []);
    fake.refs.set("refs/remotes/origin/develop", fake.branchSha("main") as string);
    fake.setOriginHead("develop");
    expect(await defaultBranchName(git, join(dir, "repo"))).toBe("develop");
  });

  it("falls back to main, then master, then main when nothing exists", async () => {
    const dir = await makeTempDir("argonyx-ps-");
    dirs.push(dir);
    const repo = join(dir, "repo");
    const fake = git.createRepo(repo, { files: { "f.txt": "x" } });
    expect(await defaultBranchName(git, repo)).toBe("main");
    fake.renameBranch("main", "master");
    expect(await defaultBranchName(git, repo)).toBe("master");
    fake.renameBranch("master", "trunk");
    expect(await defaultBranchName(git, repo)).toBe("main");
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
