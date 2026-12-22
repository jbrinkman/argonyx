import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import {
  changeSummary,
  diffSinceCheckpoint,
  discardUncommitted,
  sameFingerprint,
  worktreeFingerprint,
} from "../../src/plan/checkpoint.js";
import { gitWorktree } from "../../src/plan/worktree.js";
import { commitAll, tempRepo, write } from "../support/fake-repo-fixture.js";

// The checkpoint logic runs against FakeGit; the real commands are covered by the integration suite.

test("[checkpoint] the diff shows edits and new files since HEAD, and leaves the index usable", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  write(dir, "a.txt", "two\n");
  write(dir, "new/b.txt", "brand new\n");
  const diff = await diffSinceCheckpoint(git, dir);
  expect(diff).toContain("+two");
  expect(diff).toContain("new/b.txt");
  expect(diff).toContain("+brand new");
  await commitAll(git, dir, "chore: next");
  expect(await git.statusPaths(dir)).toEqual([]);
});

test("[checkpoint] the diff is redacted and capped, and a failing git is reported in its place", async () => {
  const { dir, git } = tempRepo();
  write(dir, "big.txt", `${"x".repeat(250_000)}\n`);
  const capped = await diffSinceCheckpoint(git, dir);
  expect(capped.length).toBeLessThan(201_000);
  expect(capped).toContain("(diff truncated)");
  const empty = await diffSinceCheckpoint(git, join(dir, "does-not-exist"));
  expect(empty).toContain("the diff could not be read");
});

test("[checkpoint] a git that cannot run is reported as evidence, not thrown, by the diff and the summary", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  write(dir, "a.txt", "two\n");
  git.failOn("diffHead", "timed out after 120000ms", { throws: true });
  expect(await diffSinceCheckpoint(git, dir)).toContain("the diff could not be read");
  expect(await diffSinceCheckpoint(git, dir)).toContain("timed out");
  expect(await changeSummary(git, dir)).toContain("timed out");
  git.clearFailures();
  git.failOn("intentToAdd", "spawn git ENOENT", { throws: true });
  expect(await diffSinceCheckpoint(git, dir)).toContain("+two");
});

test("[checkpoint] the change summary lists changed files, and says so when there are none", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  expect(await changeSummary(git, dir)).toBe("(no changes)");
  write(dir, "a.txt", "two\n");
  expect(await changeSummary(git, dir)).toContain("a.txt");
});

test("[checkpoint] a discard restores tracked files and removes new ones, but keeps ignored files", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  write(dir, "a.txt", "changed\n");
  write(dir, "partial/new.ts", "half\n");
  write(dir, "ignored/cache.bin", "keep me\n");
  expect(await discardUncommitted(git, dir)).toEqual({ ok: true });
  expect(await git.statusPaths(dir)).toEqual([]);
  expect(Buffer.from(await git.showBlob(dir, "HEAD", "a.txt")).toString()).toBe("one\n");
  expect(existsSync(join(dir, "ignored/cache.bin"))).toBe(true);
  expect(existsSync(join(dir, "partial/new.ts"))).toBe(false);
});

test("[checkpoint] a discard in a directory git cannot read is an error, not success", async () => {
  const { dir, git } = tempRepo();
  const out = await discardUncommitted(git, join(dir, "missing"));
  expect(out.ok).toBe(false);
});

test("[checkpoint] the fingerprint is stable when nothing changes and differs for edits, new files and deletions", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n", "b.txt": "b\n" });
  const clean = await worktreeFingerprint(git, dir, tmpdir());
  expect(clean.ok).toBe(true);
  expect(sameFingerprint(clean, await worktreeFingerprint(git, dir, tmpdir()))).toBe(true);
  write(dir, "a.txt", "two\n");
  const edited = await worktreeFingerprint(git, dir, tmpdir());
  expect(sameFingerprint(clean, edited)).toBe(false);
  write(dir, "c.txt", "new\n");
  const added = await worktreeFingerprint(git, dir, tmpdir());
  expect(sameFingerprint(edited, added)).toBe(false);
  rmSync(join(dir, "b.txt"));
  expect(sameFingerprint(added, await worktreeFingerprint(git, dir, tmpdir()))).toBe(false);
});

test("[checkpoint] the fingerprint sees changes past the diff's size cap, which the diff cannot show", async () => {
  const { dir, git } = tempRepo();
  write(dir, "big.txt", `${"x".repeat(250_000)}\n`);
  const before = await worktreeFingerprint(git, dir, tmpdir());
  writeFileSync(join(dir, "z.txt"), "added later\n");
  expect(sameFingerprint(before, await worktreeFingerprint(git, dir, tmpdir()))).toBe(false);
});

test("[checkpoint] the fingerprint leaves the real index untouched", async () => {
  const { dir, git } = tempRepo();
  write(dir, "new.txt", "x\n");
  await worktreeFingerprint(git, dir, tmpdir());
  expect(await git.statusPaths(dir)).toEqual(["new.txt"]);
  expect(git.callsTo("readTree").every((c) => c.args[2] !== undefined)).toBe(true);
});

test("[checkpoint] an unreadable worktree has no fingerprint and never counts as unchanged", async () => {
  const { dir, git } = tempRepo();
  const ok = await worktreeFingerprint(git, dir, tmpdir());
  const bad = await worktreeFingerprint(git, join(dir, "missing"), tmpdir());
  expect(bad.ok).toBe(false);
  expect(sameFingerprint(bad, bad)).toBe(false);
  expect(sameFingerprint(ok, bad)).toBe(false);
});

test("[checkpoint] the git worktree reports the paths changed since a snapshot, commits included", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  const before = await snapshotWorktree(dir, git);
  write(dir, "src/x.ts", "x\n");
  await commitAll(git, dir, "feat: x");
  write(dir, "src/y.ts", "y\n");
  expect(await worktree.changedSince(before, dir)).toEqual(["src/x.ts", "src/y.ts"]);
});
