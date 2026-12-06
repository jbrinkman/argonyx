import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isProviderErrorKind } from "../../../src/providers/errors.js";
import { LocalCodeHost } from "../../../src/providers/local/host.js";
import type { ExecFn } from "../../../src/providers/registry.js";
import { fakeLogger, git, realExec, removeDir } from "../../support/providers/file-support.js";
import {
  makeBranchWithCommit,
  makeTempRepo,
  type TempRepo,
} from "../../support/providers/local-repo.js";

let t: TempRepo;
let calls: Array<{ file: string; args: readonly string[] }>;
let host: LocalCodeHost;

const exec: ExecFn = (file, args, opts) => {
  calls.push({ file, args });
  return realExec(file, args, opts);
};

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

beforeEach(async () => {
  t = await makeTempRepo();
  calls = [];
  host = new LocalCodeHost({ repoPath: t.repo, dir: t.dir, exec, logger: fakeLogger().logger });
});
afterEach(() => removeDir(t.root));

describe("LocalCodeHost", () => {
  it("does not require a push", () => {
    expect(host.requiresPush).toBe(false);
    expect(host.kind).toBe("local");
  });

  it("closingReference is 'Closes issue <key>'", () => {
    expect(host.closingReference("26")).toBe("Closes issue 26");
  });

  it("defaultBranch falls back to main, then master, and throws unavailable when neither exists", async () => {
    expect(await host.defaultBranch()).toBe("main");
    await git(t.repo, "branch", "-m", "main", "master");
    expect(await host.defaultBranch()).toBe("master");
    await git(t.repo, "branch", "-m", "master", "trunk");
    expect(isProviderErrorKind(await rejection(host.defaultBranch()), "unavailable")).toBe(true);
  });

  it("defaultBranch uses origin/HEAD when set, stripping origin/", async () => {
    await git(t.repo, "update-ref", "refs/remotes/origin/develop", "HEAD");
    await git(t.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    expect(await host.defaultBranch()).toBe("develop");
  });

  it("opening a PR for a missing branch throws invalid", async () => {
    const error = await rejection(
      host.openPullRequest({ branch: "nope", base: "main", title: "t", body: "b" }),
    );
    expect(isProviderErrorKind(error, "invalid")).toBe(true);
  });

  it("opening a PR with a nonexistent base throws invalid and leaves no record (review comment)", async () => {
    await makeBranchWithCommit(t.repo, "argonyx/a");
    const error = await rejection(
      host.openPullRequest({ branch: "argonyx/a", base: "mian", title: "t", body: "b" }),
    );
    expect(isProviderErrorKind(error, "invalid")).toBe(true);
    await expect(stat(join(t.dir, "reviews", "argonyx-a.md"))).rejects.toThrow();
    const retry = await host.openPullRequest({
      branch: "argonyx/a",
      base: "main",
      title: "t",
      body: "b",
    });
    expect(retry.state).toBe("open");
  });

  it("opening twice for one branch throws invalid", async () => {
    await makeBranchWithCommit(t.repo, "argonyx/a");
    const input = { branch: "argonyx/a", base: "main", title: "t", body: "b" };
    await host.openPullRequest(input);
    expect(isProviderErrorKind(await rejection(host.openPullRequest(input)), "invalid")).toBe(true);
  });

  it("writes a review record outside the checkout and leaves the checkout unchanged", async () => {
    await makeBranchWithCommit(t.repo, "argonyx/a");
    const before = await git(t.repo, "status", "--porcelain");
    const refsBefore = await git(t.repo, "for-each-ref");
    const pr = await host.openPullRequest({
      branch: "argonyx/a",
      base: "main",
      title: "Add a",
      body: "Closes issue 3",
    });
    expect(pr).toMatchObject({ id: "argonyx-a", branch: "argonyx/a", state: "open" });
    const record = join(t.dir, "reviews", "argonyx-a.md");
    expect(pr.url.startsWith("file://")).toBe(true);
    expect(pr.url).toContain("argonyx-a.md");
    const text = await readFile(record, "utf8");
    expect(text).toContain("title: Add a");
    expect(text).toContain("branch: argonyx/a");
    expect(text).toContain("base: main");
    expect(text).toContain(`tip_sha: ${await git(t.repo, "rev-parse", "refs/heads/argonyx/a")}`);
    expect(text).toContain("created_at:");
    expect(text).toContain("Closes issue 3");
    expect(relative(t.repo, record).startsWith("..")).toBe(true);
    expect(await git(t.repo, "status", "--porcelain")).toBe(before);
    expect(await git(t.repo, "for-each-ref")).toBe(refsBefore);
    await expect(stat(join(t.repo, ".argonyx"))).rejects.toThrow();
    expect((await readdir(t.repo)).sort()).toEqual([".git", "README.md"]);
  });

  it("findPullRequest is null with no record, open after opening, and merged after the tip is merged", async () => {
    await makeBranchWithCommit(t.repo, "argonyx/a");
    expect(await host.findPullRequest("argonyx/a")).toBeNull();
    await host.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
    expect((await host.findPullRequest("argonyx/a"))?.state).toBe("open");
    await git(t.repo, "merge", "--no-ff", "-m", "merge", "argonyx/a");
    expect((await host.findPullRequest("argonyx/a"))?.state).toBe("merged");
  });

  it("findPullRequest throws unavailable when git cannot resolve the recorded base (review comment)", async () => {
    await makeBranchWithCommit(t.repo, "argonyx/a");
    await host.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
    await git(t.repo, "branch", "-m", "main", "trunk");
    expect(
      isProviderErrorKind(await rejection(host.findPullRequest("argonyx/a")), "unavailable"),
    ).toBe(true);
  });

  it.each([
    ["a base starting with a dash", /^base: .*$/m, "base: --x"],
    ["a tip_sha that is not a hex object id", /^tip_sha: .*$/m, "tip_sha: --output=x"],
  ])(
    "findPullRequest throws invalid for a record with %s (review comment)",
    async (_name, pattern, replacement) => {
      await makeBranchWithCommit(t.repo, "argonyx/a");
      await host.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
      const record = join(t.dir, "reviews", "argonyx-a.md");
      await writeFile(record, (await readFile(record, "utf8")).replace(pattern, replacement));
      calls = [];
      expect(
        isProviderErrorKind(await rejection(host.findPullRequest("argonyx/a")), "invalid"),
      ).toBe(true);
      expect(calls.some((c) => c.args.includes("merge-base"))).toBe(false);
    },
  );

  it("round-trips title, body, and branch names whose slugs differ", async () => {
    await makeBranchWithCommit(t.repo, "feat/x");
    await host.openPullRequest({
      branch: "feat/x",
      base: "main",
      title: "T: with colon",
      body: "---\nodd body\n",
    });
    const found = await host.findPullRequest("feat/x");
    expect(found?.id).toBe("feat-x");
    expect(await host.findPullRequest("feat-x")).toBeNull();
  });

  it("uses git only through the injected ExecFn with argument arrays", async () => {
    await makeBranchWithCommit(t.repo, "argonyx/a");
    calls = [];
    await host.defaultBranch();
    await host.openPullRequest({ branch: "argonyx/a", base: "main", title: "t", body: "b" });
    await host.findPullRequest("argonyx/a");
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.file).toBe("git");
      expect(Array.isArray(call.args)).toBe(true);
      expect(call.args.every((a) => typeof a === "string")).toBe(true);
    }
  });

  it("rejects a branch or base that could be read as a git option", async () => {
    expect(
      isProviderErrorKind(
        await rejection(
          host.openPullRequest({ branch: "-x", base: "main", title: "t", body: "b" }),
        ),
        "invalid",
      ),
    ).toBe(true);
    await makeBranchWithCommit(t.repo, "ok");
    expect(
      isProviderErrorKind(
        await rejection(
          host.openPullRequest({ branch: "ok", base: "--all", title: "t", body: "b" }),
        ),
        "invalid",
      ),
    ).toBe(true);
  });

  it("preflight is ok for a repository with a default branch and a writable directory", async () => {
    expect((await host.preflight()).ok).toBe(true);
  });

  it("preflight reports a path that is not a git repository", async () => {
    const bad = new LocalCodeHost({
      repoPath: t.root,
      dir: t.dir,
      exec,
      logger: fakeLogger().logger,
    });
    const result = await bad.preflight();
    expect(result.ok).toBe(false);
    expect(result.reason?.length ?? 0).toBeGreaterThan(0);
  });

  it("preflight reports a missing default branch", async () => {
    await git(t.repo, "branch", "-m", "main", "trunk");
    expect((await host.preflight()).ok).toBe(false);
  });

  it("preflight refuses a review directory inside the checkout", async () => {
    const inside = new LocalCodeHost({
      repoPath: t.repo,
      dir: join(t.repo, "reviews"),
      exec,
      logger: fakeLogger().logger,
    });
    expect((await inside.preflight()).ok).toBe(false);
  });
});
