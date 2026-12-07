import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { nodeExec } from "../../src/config/exec.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import {
  changeSummary,
  diffSinceCheckpoint,
  discardUncommitted,
  sameFingerprint,
  worktreeFingerprint,
} from "../../src/plan/checkpoint.js";
import { gitWorktree } from "../../src/plan/worktree.js";
import { git, tempRepo, write } from "../gates/git-fixture.js";

// These are the only tests of the engine's git commands. Everything that merely uses a worktree
// is tested against the in-memory fake (test/support/engine/fake-worktree.ts).

test("[checkpoint] the diff shows edits and new files since HEAD, and leaves the index usable", async () => {
  const { dir } = tempRepo({ "a.txt": "one\n" });
  write(dir, "a.txt", "two\n");
  write(dir, "new/b.txt", "brand new\n");
  const diff = await diffSinceCheckpoint(dir);
  expect(diff).toContain("+two");
  expect(diff).toContain("new/b.txt");
  expect(diff).toContain("+brand new");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: next");
  expect(git(dir, "status", "--porcelain").trim()).toBe("");
});

test("[checkpoint] the diff is redacted and capped, and a failing git is reported in its place", async () => {
  const { dir } = tempRepo();
  write(dir, "big.txt", `${"x".repeat(250_000)}\n`);
  const capped = await diffSinceCheckpoint(dir);
  expect(capped.length).toBeLessThan(201_000);
  expect(capped).toContain("(diff truncated)");
  const empty = await diffSinceCheckpoint(join(dir, "does-not-exist"));
  expect(empty).toContain("the diff could not be read");
});

test("[checkpoint] the change summary lists changed files, and says so when there are none", async () => {
  const { dir } = tempRepo({ "a.txt": "one\n" });
  expect(await changeSummary(dir)).toBe("(no changes)");
  write(dir, "a.txt", "two\n");
  expect(await changeSummary(dir)).toContain("a.txt");
});

test("[checkpoint] a discard restores tracked files and removes new ones, but keeps ignored files", async () => {
  const { dir } = tempRepo({ "a.txt": "one\n" });
  write(dir, "a.txt", "changed\n");
  write(dir, "partial/new.ts", "half\n");
  write(dir, "ignored/cache.bin", "keep me\n");
  expect(await discardUncommitted(dir)).toEqual({ ok: true });
  expect(git(dir, "status", "--porcelain").trim()).toBe("");
  expect(git(dir, "show", "HEAD:a.txt")).toBe("one\n");
  expect(existsSync(join(dir, "ignored/cache.bin"))).toBe(true);
  expect(existsSync(join(dir, "partial/new.ts"))).toBe(false);
});

test("[checkpoint] a discard in a directory git cannot read is an error, not success", async () => {
  const { dir } = tempRepo();
  const out = await discardUncommitted(join(dir, "missing"));
  expect(out.ok).toBe(false);
});

test("[checkpoint] the fingerprint is stable when nothing changes and differs for edits, new files and deletions", async () => {
  const { dir } = tempRepo({ "a.txt": "one\n", "b.txt": "b\n" });
  const clean = await worktreeFingerprint(dir);
  expect(clean.ok).toBe(true);
  expect(sameFingerprint(clean, await worktreeFingerprint(dir))).toBe(true);
  write(dir, "a.txt", "two\n");
  const edited = await worktreeFingerprint(dir);
  expect(sameFingerprint(clean, edited)).toBe(false);
  write(dir, "c.txt", "new\n");
  const added = await worktreeFingerprint(dir);
  expect(sameFingerprint(edited, added)).toBe(false);
  rmSync(join(dir, "b.txt"));
  expect(sameFingerprint(added, await worktreeFingerprint(dir))).toBe(false);
});

test("[checkpoint] the fingerprint sees changes past the diff's size cap, which the diff cannot show", async () => {
  const { dir } = tempRepo();
  write(dir, "big.txt", `${"x".repeat(250_000)}\n`);
  const before = await worktreeFingerprint(dir);
  writeFileSync(join(dir, "z.txt"), "added later\n");
  expect(sameFingerprint(before, await worktreeFingerprint(dir))).toBe(false);
});

test("[checkpoint] the fingerprint leaves the real index untouched", async () => {
  const { dir } = tempRepo();
  write(dir, "new.txt", "x\n");
  await worktreeFingerprint(dir);
  expect(git(dir, "status", "--porcelain").trim()).toBe("?? new.txt");
});

test("[checkpoint] an unreadable worktree has no fingerprint and never counts as unchanged", async () => {
  const { dir } = tempRepo();
  const ok = await worktreeFingerprint(dir);
  const bad = await worktreeFingerprint(join(dir, "missing"));
  expect(bad.ok).toBe(false);
  expect(sameFingerprint(bad, bad)).toBe(false);
  expect(sameFingerprint(ok, bad)).toBe(false);
});

test("[checkpoint] the git worktree reports the paths changed since a snapshot, commits included", async () => {
  const { dir } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, nodeExec), nodeExec);
  const before = await snapshotWorktree(dir, nodeExec);
  write(dir, "src/x.ts", "x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat: x");
  write(dir, "src/y.ts", "y\n");
  expect(await worktree.changedSince(before, dir)).toEqual(["src/x.ts", "src/y.ts"]);
});
