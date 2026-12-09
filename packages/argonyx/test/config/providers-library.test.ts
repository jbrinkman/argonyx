import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_PROJECT_SETTINGS } from "../../src/config/project-settings.js";
import { resolveProjectProviders } from "../../src/config/providers.js";
import type { ProjectRecord } from "../../src/config/registry.js";
import { clearProviders } from "../../src/providers/registry.js";
import { fakeLogger, makeTempDir, removeDir } from "../support/providers/file-support.js";
import { gitFake } from "./cli-helpers.js";

const noExec = async () => ({ stdout: "", stderr: "", code: 0 });

const dirs: string[] = [];
afterEach(async () => {
  clearProviders();
  while (dirs.length) await removeDir(dirs.pop() as string);
});
async function tmp(): Promise<string> {
  const d = await makeTempDir("argonyx-pl-");
  dirs.push(d);
  return d;
}

describe("resolveProjectProviders (spec 08 R9)", () => {
  const record: ProjectRecord = {
    project_id: "p1",
    name: "n",
    alias: "nn",
    path: "/repo",
    issue_source: { kind: "file" },
    code_host: { kind: "local" },
  };

  it("a record plus settings yields working providers, the file provider in its default directory (vibe-arg-19 criterion 3)", async () => {
    const dir = await tmp();
    const result = resolveProjectProviders(
      { ...record, path: join(dir, "repo") },
      DEFAULT_PROJECT_SETTINGS,
      { dataDir: join(dir, "data"), logger: fakeLogger().logger, exec: noExec, git: gitFake },
    );
    if (!result.ok) throw new Error(result.errors.join());
    expect(result.value.issueSource.kind).toBe("file");
    expect(result.value.codeHost.kind).toBe("local");
    expect(await result.value.issueSource.preflight()).toEqual({ ok: true });
    const created = await result.value.issueSource.createIssue({ title: "t", body: "b" });
    expect((await result.value.issueSource.getIssue(created.key))?.title).toBe("t");
    expect(await readdir(join(dir, "data", "issues", "p1"))).toContain("1-t.md");
  });

  it("takes the repository path from the record (vibe-arg-19 criterion 3)", async () => {
    const dir = await tmp();
    const repo = join(dir, "repo");
    // A data directory inside the record's checkout is refused by the file provider's preflight.
    const result = resolveProjectProviders({ ...record, path: repo }, DEFAULT_PROJECT_SETTINGS, {
      dataDir: join(repo, "data"),
      logger: fakeLogger().logger,
      exec: noExec,
      git: gitFake,
    });
    if (!result.ok) throw new Error(result.errors.join());
    expect((await result.value.issueSource.preflight()).ok).toBe(false);
  });

  it("merges settings labels and tuning into the github config and rejects a bad one", () => {
    const github: ProjectRecord = {
      ...record,
      issue_source: { kind: "github", owner: "o", repo: "r" },
      code_host: { kind: "github", owner: "o", repo: "r" },
    };
    const base = { dataDir: "/d", logger: fakeLogger().logger, exec: noExec, git: gitFake };
    const ok = resolveProjectProviders(
      github,
      { ...DEFAULT_PROJECT_SETTINGS, labels: { trigger: "argonyx" } },
      base,
    );
    expect(ok.ok).toBe(true);
    const bad = resolveProjectProviders(
      github,
      { ...DEFAULT_PROJECT_SETTINGS, providers: { issue_source: { nope: 1 }, code_host: {} } },
      base,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((e) => e.startsWith("issue_source: nope"))).toBe(true);
  });
});
