import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/** Windows can hold a directory briefly: this makes `rm` fail with EBUSY a set number of times. */
const busy = vi.hoisted(() => ({ times: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    rm: async (...args: Parameters<typeof real.rm>) => {
      if (busy.times > 0) {
        busy.times -= 1;
        throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      }
      return real.rm(...args);
    },
  };
});

import {
  createWorktree,
  planWorktree,
  removeWorktree,
  worktreesDir,
} from "../../src/runs/worktrees.js";
import { FakeGit, type FakeRepo } from "../support/fake-git.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

let root: string;
let repo: string;
let git: FakeGit;
let fake: FakeRepo;

beforeEach(async () => {
  root = await makeTempDir("argonyx-wt-");
  repo = join(root, "repo");
  git = new FakeGit();
  fake = git.createRepo(repo, {
    files: { "README.md": "hello\n" },
    origin: { url: "https://example.invalid/app.git" },
  });
  fake.refs.set("refs/remotes/origin/main", fake.branchSha("main") as string);
});
afterEach(() => removeDir(root));

const base = () => ({ repoPath: repo, alias: "arg", issueKey: "7", slug: "add-export", seq: 1 });

async function make(seq = 1) {
  const planned = await planWorktree({ ...base(), seq, defaultBranch: "main", git });
  const created = await createWorktree(planned, { git });
  if (!created.ok) throw new Error(created.reason);
  return planned;
}

/** A commit that exists only on the remote's main. */
function advanceRemote(file: string): string {
  const sha = fake.commitOn("tmp-remote", { [file]: "n\n" }, "newer");
  fake.refs.delete("refs/heads/tmp-remote");
  fake.remotes.get("origin")?.heads.set("main", sha);
  return sha;
}

test("[worktrees] creates the worktree at the specified path on the specified branch from origin/default and returns the base SHA", async () => {
  const newest = advanceRemote("new.txt");
  const plan = await make();
  expect(plan.branch).toBe("argonyx/arg-7-add-export");
  expect(plan.path).toBe(join(repo, ".argonyx", "worktrees", "arg-7-r1"));
  expect(plan.baseRef).toBe("origin/main");
  expect(plan.baseSha).toBe(newest);
  expect(existsSync(join(plan.path, "new.txt"))).toBe(true);
  expect(fake.branchSha(plan.branch)).toBe(newest);
  expect(git.callsTo("worktreeAdd")[0]?.args[1]).toMatchObject({ startPoint: newest });
});

test("[worktrees] the base is fetched with an explicit refspec that updates the tracking ref", async () => {
  advanceRemote("newer.txt");
  const plan = await planWorktree({ ...base(), defaultBranch: "main", git });
  expect(git.callsTo("fetch")[0]?.args.slice(1)).toEqual([
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  expect(plan.warnings).toEqual([]);
});

test("[worktrees] the worktree starts at the planned base SHA even when the base ref moves before it is created", async () => {
  const planned = await planWorktree({ ...base(), defaultBranch: "main", git });
  const moved = advanceRemote("later.txt");
  fake.refs.set("refs/remotes/origin/main", moved);
  expect(moved).not.toBe(planned.baseSha);
  const created = await createWorktree(planned, { git });
  if (!created.ok) throw new Error(created.reason);
  expect(fake.branchSha(planned.branch)).toBe(planned.baseSha);
  expect(existsSync(join(planned.path, "later.txt"))).toBe(false);
});

test("[worktrees] a rerun gets the -r<seq> branch suffix and a fresh worktree", async () => {
  const first = await make(1);
  const second = await make(2);
  expect(second.branch).toBe("argonyx/arg-7-add-export-r2");
  expect(second.path).toBe(join(repo, ".argonyx", "worktrees", "arg-7-r2"));
  expect(second.path).not.toBe(first.path);
  expect(existsSync(second.path)).toBe(true);
  expect(existsSync(first.path)).toBe(true);
});

test("[worktrees] AC4 the exclude entry is added once", async () => {
  await make(1);
  await make(2);
  const exclude = await readFile(join(repo, ".git", "info", "exclude"), "utf8");
  expect(exclude.split("\n").filter((l) => l.trim() === ".argonyx/worktrees/")).toHaveLength(1);
});

test("[worktrees] AC4 falls back to the local default branch when there is no origin", async () => {
  fake.remotes.delete("origin");
  const plan = await make();
  expect(plan.baseRef).toBe("main");
  expect(plan.baseSha).toBe(fake.branchSha("main"));
  expect(plan.warnings).toEqual([]);
  expect(git.callsTo("fetch")).toHaveLength(0);
});

test("[worktrees] AC4 a failed fetch is a warning and the local branch is used", async () => {
  fake.failFetch("origin", "could not read from remote");
  const plan = await planWorktree({ ...base(), defaultBranch: "main", git });
  expect(plan.warnings).toHaveLength(1);
  expect(plan.warnings[0]).toContain("could not read from remote");
  expect(plan.baseRef).toBe("main");
  expect(plan.baseSha).toBe(fake.branchSha("main"));
});

test("[worktrees] AC4 a fetch that cannot run (a timeout) is a warning and the local branch is used", async () => {
  git.failOn("fetch", "timed out after 120000ms", { throws: true });
  const plan = await planWorktree({ ...base(), defaultBranch: "main", git });
  expect(plan.warnings).toHaveLength(1);
  expect(plan.warnings[0]).toContain("timed out");
  expect(plan.baseRef).toBe("main");
  expect(plan.baseSha).toBe(fake.branchSha("main"));
});

test("[worktrees] a failed fetch with no local branch uses the stale remote ref", async () => {
  fake.failFetch("origin");
  fake.refs.delete("refs/heads/main");
  const plan = await planWorktree({ ...base(), defaultBranch: "main", git });
  expect(plan.baseRef).toBe("origin/main");
});

test("[worktrees] planning fails when the default branch cannot be resolved", async () => {
  fake.remotes.delete("origin");
  fake.refs.delete("refs/heads/main");
  fake.refs.delete("refs/remotes/origin/main");
  await expect(planWorktree({ ...base(), defaultBranch: "main", git })).rejects.toThrow(
    /cannot resolve the default branch/,
  );
});

test("[worktrees] refuses an existing path unless reclaiming, and reclaims a finished run's worktree", async () => {
  const plan = await make();
  expect(await createWorktree(plan, { git })).toMatchObject({ ok: false, reason: "path_exists" });
  const reclaimed = await createWorktree(plan, { git, reclaim: true });
  expect(reclaimed.ok).toBe(true);
  expect(existsSync(plan.path)).toBe(true);
});

test("[worktrees] refuses an existing branch when the directory is gone", async () => {
  const plan = await make();
  await rm(plan.path, { recursive: true, force: true });
  const out = await createWorktree(plan, { git });
  expect(out).toMatchObject({ ok: false, reason: "branch_exists", detail: plan.branch });
});

test("[worktrees] a refusal from git is reported as git_failed with its message", async () => {
  const plan = await planWorktree({ ...base(), defaultBranch: "main", git });
  git.failOn("worktreeAdd", "fatal: disk full");
  expect(await createWorktree(plan, { git })).toEqual({
    ok: false,
    reason: "git_failed",
    detail: "fatal: disk full",
  });
});

test("[worktrees] AC4 removeWorktree deletes an unpushed branch", async () => {
  const plan = await make();
  const out = await removeWorktree({ ...plan, git });
  expect(out).toMatchObject({ removed: true, branchDeleted: true });
  expect(existsSync(plan.path)).toBe(false);
  expect(fake.branchSha(plan.branch)).toBeUndefined();
});

test("[worktrees] AC4 removeWorktree keeps a branch that exists on the remote", async () => {
  const plan = await make();
  fake.pushBranch("origin", plan.branch);
  const out = await removeWorktree({ ...plan, git });
  expect(out).toMatchObject({ removed: true, branchDeleted: false });
  expect(fake.branchSha(plan.branch)).toBeDefined();
});

test("[worktrees] AC4 an unreachable remote keeps the branch and warns", async () => {
  const plan = await make();
  fake.setReachable("origin", false);
  const out = await removeWorktree({ ...plan, git });
  expect(out).toMatchObject({ removed: true, branchDeleted: false });
  expect(out.warnings.join("\n")).toContain("keeping the branch");
  expect(fake.branchSha(plan.branch)).toBeDefined();
});

test("[worktrees] with no origin the branch counts as unpushed and is deleted", async () => {
  const plan = await make();
  fake.remotes.delete("origin");
  const out = await removeWorktree({ ...plan, git });
  expect(out.branchDeleted).toBe(true);
});

test("[worktrees] removeWorktree with keepBranch removes the directory and leaves the branch", async () => {
  const plan = await make();
  const out = await removeWorktree({ ...plan, git, keepBranch: true });
  expect(out).toMatchObject({ removed: true, branchDeleted: false });
  expect(existsSync(plan.path)).toBe(false);
  expect(fake.branchSha(plan.branch)).toBeDefined();
});

test("[worktrees] removeWorktree deletes a pushed branch when the caller says it is unpushed", async () => {
  const plan = await make();
  fake.pushBranch("origin", plan.branch);
  const out = await removeWorktree({ ...plan, git, unpushed: true });
  expect(out.branchDeleted).toBe(true);
  expect(git.callsTo("lsRemoteHead")).toHaveLength(0);
});

test("[worktrees] removeWorktree on a directory already deleted by hand still deletes the unpushed branch", async () => {
  const plan = await make();
  await rm(plan.path, { recursive: true, force: true });
  const out = await removeWorktree({ ...plan, git });
  expect(out).toMatchObject({ removed: true, branchDeleted: true });
  expect(fake.branchSha(plan.branch)).toBeUndefined();
});

test("[worktrees] AC4 worktree removal retries until git lets go", async () => {
  const plan = await make();
  git.failOn("worktreeRemove", "Permission denied", { times: 2 });
  busy.times = 2;
  const out = await removeWorktree({ ...plan, git, retryDelayMs: 1 });
  expect(out).toMatchObject({ removed: true, branchDeleted: true });
  expect(git.callsTo("worktreeRemove")).toHaveLength(3);
});

test("[worktrees] AC4 removal gives up after the attempts, keeps the branch and points at prune", async () => {
  const plan = await make();
  git.failOn("worktreeRemove", "Permission denied");
  busy.times = 10;
  const out = await removeWorktree({ ...plan, git, retryDelayMs: 1, attempts: 2 });
  busy.times = 0;
  expect(git.callsTo("worktreeRemove")).toHaveLength(2);
  expect(out).toMatchObject({ removed: false, branchDeleted: false });
  expect(out.warnings.join("\n")).toContain("argonyx prune will retry");
  expect(fake.branchSha(plan.branch)).toBeDefined();
});

test("[worktrees] worktreesDir is under the repo's .argonyx", () => {
  expect(worktreesDir("/r")).toBe(join("/r", ".argonyx", "worktrees"));
});
