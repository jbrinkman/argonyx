import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseProjectSettings,
  validateProjectSettings,
} from "../../src/config/project-settings.js";
import { readProjectSettings } from "../../src/config/project-settings-reader.js";
import { DEFAULT_USER_SETTINGS } from "../../src/config/user-settings.js";
import type { ExecFn } from "../../src/providers/registry.js";
import { git, makeTempDir, realExec, removeDir } from "../support/providers/file-support.js";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await removeDir(dirs.pop() as string);
});

async function repo(settingsYaml?: string): Promise<string> {
  // A directory name with shell metacharacters proves no shell is involved.
  const parent = await makeTempDir("argonyx-ps-");
  dirs.push(parent);
  const dir = join(parent, "repo $(x) & y");
  await mkdir(dir);
  await git(dir, "init", "-b", "main");
  if (settingsYaml !== undefined) {
    await mkdir(join(dir, ".argonyx"));
    await writeFile(join(dir, ".argonyx", "settings.yaml"), settingsYaml);
  }
  await writeFile(join(dir, "f.txt"), "x");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-m", "init");
  return dir;
}

describe("readProjectSettings (spec 08 R5)", () => {
  it("does not see a working-tree change, and sees one committed to the default branch", async () => {
    const dir = await repo("limits: { max_attempts: 2 }\n");
    const settingsFile = join(dir, ".argonyx", "settings.yaml");
    await writeFile(settingsFile, "limits: { max_attempts: 1 }\n");
    const before = await readProjectSettings({ repoPath: dir, exec: realExec });
    if (!before.ok) throw new Error(before.errors.join());
    expect(before.settings.limits.max_attempts).toBe(2);
    expect(before.source).toBe("local");

    await git(dir, "commit", "-am", "lower");
    const after = await readProjectSettings({ repoPath: dir, exec: realExec });
    if (!after.ok) throw new Error(after.errors.join());
    expect(after.settings.limits.max_attempts).toBe(1);
    expect(after.commitSha).toBe(await git(dir, "rev-parse", "HEAD"));
    expect(after.commitSha).not.toBe(before.commitSha);
  });

  it("prefers origin/<default> over the local branch", async () => {
    const dir = await repo("limits: { max_attempts: 2 }\n");
    const origin = await makeTempDir("argonyx-origin-");
    dirs.push(origin);
    await git(origin, "init", "--bare", "-b", "main");
    await git(dir, "remote", "add", "origin", origin);
    await git(dir, "push", "origin", "main");
    await git(dir, "fetch", "origin");
    await writeFile(join(dir, ".argonyx", "settings.yaml"), "limits: { max_attempts: 1 }\n");
    await git(dir, "commit", "-am", "local only");
    const r = await readProjectSettings({ repoPath: dir, exec: realExec });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.source).toBe("origin");
    expect(r.settings.limits.max_attempts).toBe(2);
  });

  it("a missing settings file returns defaults and no error", async () => {
    const dir = await repo();
    const r = await readProjectSettings({ repoPath: dir, exec: realExec });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.settings.routing.default).toBe("issue-to-pr");
    expect(r.settings.gates).toEqual({ after_each_task: [], final: [] });
    expect(r.warnings).toEqual([]);
  });

  it("an invalid file returns an error value", async () => {
    const dir = await repo("limits: { max_attempts: many }\n");
    const r = await readProjectSettings({ repoPath: dir, exec: realExec });
    expect(r.ok).toBe(false);
  });

  it("invokes git with argument arrays and no shell", async () => {
    const dir = await repo("");
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const spy: ExecFn = (file, args, opts) => {
      calls.push({ file, args });
      return realExec(file, args, opts);
    };
    await readProjectSettings({ repoPath: dir, exec: spy });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.file).toBe("git");
      expect(Array.isArray(call.args)).toBe(true);
    }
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
