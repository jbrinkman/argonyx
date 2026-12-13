import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import Value from "typebox/value";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerBuiltinProviders } from "../../../src/providers/builtin.js";
import { fileConfigSchema } from "../../../src/providers/file/module.js";
import { localConfigSchema } from "../../../src/providers/local/module.js";
import {
  clearProviders,
  resolveCodeHost,
  resolveIssueSource,
} from "../../../src/providers/registry.js";
import { removeDir } from "../../support/providers/file-support.js";
import {
  makeBranchWithCommit,
  makeTempRepo,
  type TempRepo,
} from "../../support/providers/local-repo.js";
import { must, providerContext } from "./path-context.js";

let t: TempRepo;
const dataDir = () => join(t.root, "data");

beforeEach(async () => {
  t = await makeTempRepo();
  registerBuiltinProviders();
});
afterEach(async () => {
  clearProviders();
  await removeDir(t.root);
});

describe("path setting: config schemas (AC1)", () => {
  const schemas = [
    ["file", fileConfigSchema],
    ["local", localConfigSchema],
  ] as const;

  it.each(schemas)("AC1: the %s schema accepts an absolute path", (_kind, schema) => {
    expect(Value.Check(schema, { path: join(t.root, "issues") })).toBe(true);
  });

  it.each(schemas)(
    "AC1: the %s schema judges a drive path by the platform's own rules, not by pattern",
    (_kind, schema) => {
      const windows = process.platform === "win32";
      // `C:/issues` would resolve under the working directory off Windows, so it must be refused there.
      expect(Value.Check(schema, { path: "C:/issues" })).toBe(windows);
      expect(Value.Check(schema, { path: "C:\\Temp\\issues" })).toBe(windows);
    },
  );

  it.each(schemas)(
    "AC1: the %s schema rejects a relative path with a message naming path",
    (kind) => {
      const ctx = providerContext({ projectId: "p1", repoPath: t.repo, dataDir: dataDir() });
      const result =
        kind === "file"
          ? resolveIssueSource("file", ctx, { path: join("issues", "here") })
          : resolveCodeHost("local", ctx, { path: join("reviews", "here") });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors.join("\n")).toMatch(/^path: /m);
      expect(result.errors.join("\n")).not.toMatch(/is not allowed/);
    },
  );
});

describe("path setting: directories", () => {
  it("AC3: a local host with no path writes review records in reviews under the issue source's directory", async () => {
    makeBranchWithCommit(t, "argonyx/a");
    const sourceDir = join(t.root, "issue-dir");
    const ctx = providerContext({
      projectId: "p1",
      repoPath: t.repo,
      dataDir: dataDir(),
      git: t.git,
      peer: { kind: "file", config: { path: sourceDir } },
    });
    const host = must(resolveCodeHost("local", ctx, {}));

    await host.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
    expect(await readdir(join(sourceDir, "reviews"))).toEqual(["argonyx-a.md"]);
    await expect(stat(join(dataDir(), "issues", "p1"))).rejects.toThrow();
  });

  it("AC3: a local host with its own path writes review records in reviews under that path", async () => {
    makeBranchWithCommit(t, "argonyx/a");
    const sourceDir = join(t.root, "issue-dir");
    const hostDir = join(t.root, "host-dir");
    const ctx = providerContext({
      projectId: "p1",
      repoPath: t.repo,
      dataDir: dataDir(),
      git: t.git,
      peer: { kind: "file", config: { path: sourceDir } },
    });
    const host = must(resolveCodeHost("local", ctx, { path: hostDir }));

    await host.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
    expect(await readdir(join(hostDir, "reviews"))).toEqual(["argonyx-a.md"]);
    await expect(stat(join(sourceDir, "reviews"))).rejects.toThrow();
  });

  it("AC4: a file issue source whose path is inside the registered checkout fails preflight with a reason", async () => {
    const ctx = providerContext({ projectId: "p1", repoPath: t.repo, dataDir: dataDir() });
    const source = must(resolveIssueSource("file", ctx, { path: join(t.repo, "issues") }));
    const result = await source.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("inside");
  });

  it("AC4: a local host whose path is inside the registered checkout fails preflight with a reason", async () => {
    const ctx = providerContext({
      projectId: "p1",
      repoPath: t.repo,
      dataDir: dataDir(),
      git: t.git,
    });
    const host = must(resolveCodeHost("local", ctx, { path: join(t.repo, "reviews") }));
    const result = await host.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("inside");
  });

  it("AC5: with no path set, the file source and the local host use <dataDir>/issues/<project_id>", async () => {
    makeBranchWithCommit(t, "argonyx/a");
    const defaultDir = join(dataDir(), "issues", "p1");
    const ctx = providerContext({
      projectId: "p1",
      repoPath: t.repo,
      dataDir: dataDir(),
      git: t.git,
    });

    const source = must(resolveIssueSource("file", ctx, {}));
    const { key } = await source.createIssue({ title: "Default", body: "b" });
    expect((await readdir(defaultDir)).some((f) => f.startsWith(`${key}-`))).toBe(true);

    const host = must(resolveCodeHost("local", ctx, {}));
    await host.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
    expect(await readdir(join(defaultDir, "reviews"))).toEqual(["argonyx-a.md"]);
  });
});
