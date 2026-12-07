import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  configRepoIsDirty,
  libraryCommitSha,
  userLibrarySource,
} from "../../src/config/library.js";
import { DEFAULT_PROJECT_SETTINGS } from "../../src/config/project-settings.js";
import { resolveProjectProviders } from "../../src/config/providers.js";
import type { ProjectRecord } from "../../src/config/registry.js";
import { clearProviders } from "../../src/providers/registry.js";
import { fakeLogger, makeTempDir, removeDir } from "../support/providers/file-support.js";
import { gitFake, makeRepo } from "./cli-helpers.js";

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
    issue_source: { kind: "file" },
    code_host: { kind: "local" },
  };

  it("a record plus settings plus paths.json yields working providers through the registry", async () => {
    const dir = await tmp();
    const data = join(dir, "data");
    const issues = join(dir, "issues");
    const result = resolveProjectProviders(
      record,
      DEFAULT_PROJECT_SETTINGS,
      { path: join(dir, "repo"), provider_paths: { issue_source: issues } },
      { dataDir: data, logger: fakeLogger().logger, exec: noExec, git: gitFake },
    );
    if (!result.ok) throw new Error(result.errors.join());
    expect(result.value.issueSource.kind).toBe("file");
    expect(result.value.codeHost.kind).toBe("local");
    expect(await result.value.issueSource.preflight()).toEqual({ ok: true });
    const created = await result.value.issueSource.createIssue({ title: "t", body: "b" });
    expect((await result.value.issueSource.getIssue(created.key))?.title).toBe("t");
  });

  it("without provider_paths the file provider uses the data directory", async () => {
    const dir = await tmp();
    const result = resolveProjectProviders(
      record,
      DEFAULT_PROJECT_SETTINGS,
      { path: join(dir, "repo") },
      { dataDir: join(dir, "data"), logger: fakeLogger().logger, exec: noExec, git: gitFake },
    );
    if (!result.ok) throw new Error(result.errors.join());
    await result.value.issueSource.createIssue({ title: "t", body: "b" });
    expect(await readdir(join(dir, "data", "issues", "p1"))).toContain("1-t.md");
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
      { path: "/r" },
      base,
    );
    expect(ok.ok).toBe(true);
    const bad = resolveProjectProviders(
      github,
      { ...DEFAULT_PROJECT_SETTINGS, providers: { issue_source: { nope: 1 }, code_host: {} } },
      { path: "/r" },
      base,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((e) => e.startsWith("issue_source: nope"))).toBe(true);
  });

  it("reports a project with no path entry", () => {
    const r = resolveProjectProviders(record, DEFAULT_PROJECT_SETTINGS, undefined, {
      dataDir: "/d",
      logger: fakeLogger().logger,
      exec: noExec,
      git: gitFake,
    });
    expect(r.ok).toBe(false);
  });
});

describe("user library wiring (spec 08 R8)", () => {
  it("reads the default branch, ignores uncommitted edits, and reports its SHA", async () => {
    const dir = await tmp();
    const repo = await makeRepo(dir, "cfg", {
      "agents/a/agent.md": "committed",
    });
    const source = await userLibrarySource(repo, gitFake);
    if (!source) throw new Error("no source");
    await writeFile(join(repo, "agents", "a", "agent.md"), "uncommitted edit");
    await mkdir(join(repo, "agents", "b"));
    await writeFile(join(repo, "agents", "b", "agent.md"), "new");
    const fresh = await userLibrarySource(repo, gitFake);
    expect(await fresh?.list("agent")).toEqual(["a"]);
    const files = await fresh?.readDir("agent", "a");
    expect(Buffer.from(files?.[0]?.bytes ?? []).toString()).toBe("committed");
    expect(await libraryCommitSha(repo, gitFake)).toBe(await gitFake.resolveCommit(repo, "HEAD"));
  });

  it("a config repo with no commit has no library source", async () => {
    const dir = await tmp();
    await gitFake.init(dir, "main");
    expect(await userLibrarySource(dir, gitFake)).toBeUndefined();
    expect(await libraryCommitSha(dir, gitFake)).toBeUndefined();
  });

  it("configRepoIsDirty is true after an uncommitted edit and false when clean", async () => {
    const dir = await tmp();
    const repo = await makeRepo(dir, "cfg");
    expect(await configRepoIsDirty(repo, gitFake)).toBe(false);
    await writeFile(join(repo, "settings.yaml"), "x: 1\n");
    expect(await configRepoIsDirty(repo, gitFake)).toBe(true);
  });
});
