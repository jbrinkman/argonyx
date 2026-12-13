import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PROJECT_SETTINGS } from "../../src/config/project-settings.js";
import { resolveProjectProviders } from "../../src/config/providers.js";
import type { ProjectRecord } from "../../src/config/registry.js";
import { clearProviders } from "../../src/providers/registry.js";
import type { CodeHost } from "../../src/providers/types.js";
import { fakeLogger, removeDir } from "../support/providers/file-support.js";
import {
  makeBranchWithCommit,
  makeTempRepo,
  type TempRepo,
} from "../support/providers/local-repo.js";

let t: TempRepo;
let issueDir: string;

const noExec = async () => ({ stdout: "", stderr: "", code: 0 });

beforeEach(async () => {
  t = await makeTempRepo();
  issueDir = join(t.root, "issue-dir");
  makeBranchWithCommit(t, "argonyx/a");
});
afterEach(async () => {
  clearProviders();
  await removeDir(t.root);
});

const record: ProjectRecord = {
  project_id: "p1",
  name: "n",
  alias: "nn",
  path: "",
  issue_source: { kind: "file" },
  code_host: { kind: "local" },
};

function providers(
  rec: ProjectRecord,
  settings: typeof DEFAULT_PROJECT_SETTINGS = DEFAULT_PROJECT_SETTINGS,
) {
  const result = resolveProjectProviders({ ...rec, path: t.repo }, settings, {
    dataDir: join(t.root, "data"),
    logger: fakeLogger().logger,
    exec: noExec,
    git: t.git,
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.value;
}

async function openReview(codeHost: CodeHost) {
  await codeHost.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
}

describe("path setting reaches the code host (AC3, config)", () => {
  it("passes the issue source path from the project record to the local host", async () => {
    const resolved = providers({
      ...record,
      issue_source: { kind: "file", path: issueDir },
    });
    await openReview(resolved.codeHost);
    expect(await readdir(join(issueDir, "reviews"))).toEqual(["argonyx-a.md"]);
  });

  it("passes the issue source path from the project settings to the local host", async () => {
    const resolved = providers(record, {
      ...DEFAULT_PROJECT_SETTINGS,
      providers: { issue_source: { path: issueDir }, code_host: {} },
    });
    await openReview(resolved.codeHost);
    expect(await readdir(join(issueDir, "reviews"))).toEqual(["argonyx-a.md"]);
  });

  it("uses the local host's own path from the project record over the issue source path", async () => {
    const hostDir = join(t.root, "host-dir");
    const resolved = providers({
      ...record,
      issue_source: { kind: "file", path: issueDir },
      code_host: { kind: "local", path: hostDir },
    });
    await openReview(resolved.codeHost);
    expect(await readdir(join(hostDir, "reviews"))).toEqual(["argonyx-a.md"]);
  });
});
