import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nodeExec } from "../../src/config/exec.js";
import {
  createWorktree,
  planWorktree,
  removeWorktree,
  worktreesDir,
} from "../../src/runs/worktrees.js";
import { git, makeTempDir, removeDir } from "../support/providers/file-support.js";

// Every test runs real git commands in a temporary repository; Windows runners are slow at that.
vi.setConfig({ testTimeout: 60_000 });

let root: string;
let repo: string;
let origin: string;

beforeEach(async () => {
  root = await makeTempDir("argonyx-wt-");
  origin = join(root, "origin.git");
  repo = join(root, "repo");
  await mkdir(repo);
  await git(root, "init", "--bare", "-b", "main", origin);
  await git(repo, "init", "-b", "main");
  await writeFile(join(repo, "README.md"), "hello\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-m", "init");
  await git(repo, "remote", "add", "origin", origin);
  await git(repo, "push", "-u", "origin", "main");
});
afterEach(() => removeDir(root));

const base = () => ({ repoPath: repo, alias: "arg", issueKey: "7", slug: "add-export", seq: 1 });

async function make(seq = 1) {
  const planned = await planWorktree({ ...base(), seq, defaultBranch: "main", exec: nodeExec });
  const created = await createWorktree(planned, { exec: nodeExec });
  if (!created.ok) throw new Error(created.reason);
  return planned;
}

test("[worktrees] creates the worktree at the specified path on the specified branch from origin/default, untracked, and returns the base SHA", async () => {
  // A newer commit exists only on origin: the worktree must start from it.
  const other = join(root, "other");
  await git(root, "clone", origin, other);
  await writeFile(join(other, "new.txt"), "n\n");
  await git(other, "add", "-A");
  await git(other, "commit", "-m", "newer");
  await git(other, "push", "origin", "main");
  const newest = await git(other, "rev-parse", "HEAD");

  const plan = await make();
  expect(plan.branch).toBe("argonyx/arg-7-add-export");
  expect(plan.path).toBe(join(repo, ".argonyx", "worktrees", "arg-7-r1"));
  expect(plan.baseSha).toBe(newest);
  expect(existsSync(join(plan.path, "new.txt"))).toBe(true);
  expect(await git(plan.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(plan.branch);
  const upstream = await nodeExec(
    "git",
    ["rev-parse", "--abbrev-ref", `${plan.branch}@{upstream}`],
    {
      cwd: repo,
    },
  );
  expect(upstream.code).not.toBe(0);
});

test("[worktrees] the base is the freshly fetched default branch even when the fetch refspec is restricted", async () => {
  // A single-branch clone of another branch: a bare `fetch origin main` would only set FETCH_HEAD.
  await git(repo, "config", "remote.origin.fetch", "+refs/heads/other:refs/remotes/origin/other");
  const other = join(root, "other");
  await git(root, "clone", origin, other);
  await writeFile(join(other, "newer.txt"), "n\n");
  await git(other, "add", "-A");
  await git(other, "commit", "-m", "newer");
  await git(other, "push", "origin", "main");
  const newest = await git(other, "rev-parse", "HEAD");

  const plan = await planWorktree({ ...base(), defaultBranch: "main", exec: nodeExec });
  expect(plan.baseRef).toBe("origin/main");
  expect(plan.baseSha).toBe(newest);
  expect(plan.warnings).toEqual([]);
});

test("[worktrees] the worktree starts at the planned base SHA even when the base ref moves before it is created", async () => {
  const planned = await planWorktree({ ...base(), defaultBranch: "main", exec: nodeExec });
  // The remote default branch advances between planning and creation.
  const other = join(root, "other");
  await git(root, "clone", origin, other);
  await writeFile(join(other, "later.txt"), "l\n");
  await git(other, "add", "-A");
  await git(other, "commit", "-m", "later");
  await git(other, "push", "origin", "main");
  await git(repo, "fetch", "origin");
  const moved = await git(repo, "rev-parse", planned.baseRef);
  expect(moved).not.toBe(planned.baseSha);

  const created = await createWorktree(planned, { exec: nodeExec });
  if (!created.ok) throw new Error(created.reason);
  expect(await git(planned.path, "rev-parse", "HEAD")).toBe(planned.baseSha);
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

test("[worktrees] the exclude entry is added once and no tracked file changes", async () => {
  await make(1);
  await make(2);
  const exclude = await readFile(join(repo, ".git", "info", "exclude"), "utf8");
  expect(exclude.split("\n").filter((l) => l.trim() === ".argonyx/worktrees/")).toHaveLength(1);
  expect(await git(repo, "status", "--porcelain")).toBe("");
});

test("[worktrees] falls back to the local default branch when there is no origin", async () => {
  await git(repo, "remote", "remove", "origin");
  const plan = await make();
  expect(plan.baseSha).toBe(await git(repo, "rev-parse", "main"));
  expect(plan.warnings).toEqual([]);
});

test("[worktrees] a failed fetch is a warning and the local branch is used", async () => {
  await git(repo, "remote", "set-url", "origin", join(root, "missing.git"));
  const plan = await planWorktree({ ...base(), defaultBranch: "main", exec: nodeExec });
  expect(plan.warnings.length).toBeGreaterThan(0);
  expect(plan.baseSha).toBe(await git(repo, "rev-parse", "main"));
});

test("[worktrees] refuses an existing path or branch unless reclaiming", async () => {
  const plan = await make();
  const again = await createWorktree(plan, { exec: nodeExec });
  expect(again).toMatchObject({ ok: false, reason: "path_exists" });
  const reclaimed = await createWorktree(plan, { exec: nodeExec, reclaim: true });
  expect(reclaimed.ok).toBe(true);
  expect(existsSync(plan.path)).toBe(true);
});

test("[worktrees] removeWorktree deletes an unpushed branch", async () => {
  const plan = await make();
  const out = await removeWorktree({ ...plan, exec: nodeExec });
  expect(out).toMatchObject({ removed: true, branchDeleted: true });
  expect(existsSync(plan.path)).toBe(false);
  const branches = await git(repo, "branch", "--list", plan.branch);
  expect(branches).toBe("");
});

test("[worktrees] removeWorktree keeps a branch that exists on the remote", async () => {
  const plan = await make();
  await git(plan.path, "push", "origin", `${plan.branch}:${plan.branch}`);
  const out = await removeWorktree({ ...plan, exec: nodeExec });
  expect(out).toMatchObject({ removed: true, branchDeleted: false });
  expect(await git(repo, "branch", "--list", plan.branch)).toContain(plan.branch);
});

test("[worktrees] removeWorktree with keepBranch removes the directory and leaves the branch", async () => {
  const plan = await make();
  const out = await removeWorktree({ ...plan, exec: nodeExec, keepBranch: true });
  expect(out).toMatchObject({ removed: true, branchDeleted: false });
  expect(await git(repo, "branch", "--list", plan.branch)).toContain(plan.branch);
});

test("[worktrees] removeWorktree deletes a pushed branch when the caller says it is unpushed", async () => {
  const plan = await make();
  await git(plan.path, "push", "origin", `${plan.branch}:${plan.branch}`);
  const out = await removeWorktree({ ...plan, exec: nodeExec, unpushed: true });
  expect(out.branchDeleted).toBe(true);
});

test("[worktrees] removeWorktree on a directory already deleted by hand still deletes the unpushed branch", async () => {
  const plan = await make();
  await rm(plan.path, { recursive: true, force: true });
  const out = await removeWorktree({ ...plan, exec: nodeExec });
  expect(out).toMatchObject({ removed: true, branchDeleted: true });
  expect(await git(repo, "branch", "--list", plan.branch)).toBe("");
});

test("[worktrees] worktreesDir is under the repo's .argonyx", () => {
  expect(worktreesDir("/r")).toBe(join("/r", ".argonyx", "worktrees"));
});
