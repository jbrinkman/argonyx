import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { gitWorktree, restoreRefName } from "../../src/plan/worktree.js";
import { tempRepo, write } from "../support/fake-repo-fixture.js";

// `Worktree.restore` is built on `Git`, so these run against FakeGit; the real `read-tree` is
// covered by the shared Git contract in the integration suite.

test("[worktree] restore returns the worktree to a recorded fingerprint, keeping ignored files", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  write(dir, "a.txt", "two\n");
  write(dir, "pre.txt", "pre\n");
  const recorded = await worktree.fingerprint(dir);
  expect(recorded.ok).toBe(true);
  if (!recorded.ok) return;

  write(dir, "a.txt", "later\n");
  write(dir, "pre.txt", "later pre\n");
  write(dir, "new.txt", "n\n");
  rmSync(join(dir, "pre.txt"));
  write(dir, "ignored/cache.bin", "keep me\n");

  expect(await worktree.restore(dir, recorded.tree)).toEqual({ ok: true });
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("two\n");
  expect(readFileSync(join(dir, "pre.txt"), "utf8")).toBe("pre\n");
  expect(existsSync(join(dir, "new.txt"))).toBe(false);
  expect(existsSync(join(dir, "ignored", "cache.bin"))).toBe(true);
});

test("[worktree] a refused restore is returned as { ok: false, error } and does not throw", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  git.failOn("restoreTree", "fatal: failed to unpack tree object");
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({
    ok: false,
    error: expect.stringContaining("fatal: failed to unpack tree object"),
  });
});

test("[worktree] a tree git does not hold is refused as a value", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  writeFileSync(join(dir, "a.txt"), "two\n");
  const out = await worktree.restore(dir, "0".repeat(40));
  expect(out.ok).toBe(false);
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("two\n");
});

test("[worktree] a refused restore leaves untracked files alone: clean is never asked", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  write(dir, "mine.txt", "keep\n");
  git.failOn("restoreTree", "fatal: Unable to create index.lock");
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({ ok: false, error: expect.stringContaining("index.lock") });
  expect(git.callsTo("clean")).toEqual([]);
  expect(existsSync(join(dir, "mine.txt"))).toBe(true);
});

test("[worktree] a refused clean after the tree was read back is returned as a value", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  git.failOn("clean", "fatal: could not remove");
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({ ok: false, error: expect.stringContaining("could not remove") });
});

test("[worktree] restore keeps a file the saved tree's ignore rule hides, even when a failed attempt dropped the rule", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n", ".gitignore": "cache/\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  write(dir, "cache/build.bin", "keep me\n");
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  // The failed attempt removes the rule, so the cache is no longer ignored.
  write(dir, ".gitignore", "\n");
  expect(await worktree.restore(dir, recorded.tree)).toEqual({ ok: true });
  expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("cache/\n");
  expect(existsSync(join(dir, "cache", "build.bin"))).toBe(true);
});

test("[worktree] restore refuses when a failed attempt dropped an ignore rule and staged the hidden file with addAll", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n", ".gitignore": "cache/\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  write(dir, "cache/build.bin", "keep me\n");
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  write(dir, ".gitignore", "\n");
  expect((await git.addAll(dir)).ok).toBe(true);
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({ ok: false, error: expect.stringMatching(/ignore/) });
  expect(git.callsTo("restoreTree")).toEqual([]);
  expect(readFileSync(join(dir, "cache", "build.bin"), "utf8")).toBe("keep me\n");
});

test("[worktree] restore refuses when a failed attempt dropped an ignore rule and marked the hidden file intent-to-add", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n", ".gitignore": "cache/\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  write(dir, "cache/build.bin", "keep me\n");
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  write(dir, ".gitignore", "\n");
  expect((await git.intentToAdd(dir)).ok).toBe(true);
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({ ok: false, error: expect.stringMatching(/ignore/) });
  expect(git.callsTo("restoreTree")).toEqual([]);
  expect(readFileSync(join(dir, "cache", "build.bin"), "utf8")).toBe("keep me\n");
});

test("[worktree] restore refuses when the dropped ignore rule was staged and the .gitignore put back on disk only", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n", ".gitignore": "cache/\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  write(dir, "cache/build.bin", "keep me\n");
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  write(dir, ".gitignore", "\n");
  expect((await git.addAll(dir)).ok).toBe(true);
  write(dir, ".gitignore", "cache/\n");
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({ ok: false, error: expect.stringMatching(/ignore/) });
  expect(git.callsTo("restoreTree")).toEqual([]);
  expect(readFileSync(join(dir, "cache", "build.bin"), "utf8")).toBe("keep me\n");
});

test("[worktree] restore refuses when a hidden nested .gitignore was staged beside the root one", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n", ".gitignore": "cache/\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  write(dir, "cache/.gitignore", "x\n");
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  write(dir, ".gitignore", "\n");
  expect((await git.addAll(dir)).ok).toBe(true);
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({ ok: false, error: expect.stringMatching(/ignore/) });
  expect(git.callsTo("restoreTree")).toEqual([]);
  expect(readFileSync(join(dir, "cache", ".gitignore"), "utf8")).toBe("x\n");
});

test("[worktree] a failed diff during the restore check is returned as { ok: false, error }, not thrown", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  write(dir, "a.txt", "two\n");
  git.failOn("diffNames", "fatal: unable to read tree");
  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({
    ok: false,
    error: expect.stringContaining("unable to read tree"),
  });
  expect(git.callsTo("restoreTree")).toEqual([]);
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("two\n");
});

test("[worktree] restore fails when a file the attempt hid with its own ignore rule is left behind", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  // The saved tree has no .gitignore; the attempt adds one that hides the file it strays with.
  write(dir, ".gitignore", "*.log\n");
  write(dir, "stray.log", "out of scope\n");

  const out = await worktree.restore(dir, recorded.tree);
  expect(out).toEqual({ ok: false, error: expect.stringContaining("stray.log") });
});

test("[worktree] pin keeps a fingerprint under the run's restore ref; unpin removes it", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  const recorded = await worktree.fingerprint(dir);
  if (!recorded.ok) throw new Error("the fingerprint should be readable");
  expect(await worktree.pin(dir, "run-1", recorded.tree)).toEqual({ ok: true });
  expect(git.repoAt(dir).pins.get(restoreRefName("run-1"))).toBe(recorded.tree);
  expect(await worktree.unpin(dir, "run-1")).toEqual({ ok: true });
  expect(git.repoAt(dir).pins.has(restoreRefName("run-1"))).toBe(false);
});

test("[worktree] a refused pin or unpin is returned as { ok: false, error }, not thrown", async () => {
  const { dir, git } = tempRepo({ "a.txt": "one\n" });
  const worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  // A tree git does not have is refused by update-ref.
  const refused = await worktree.pin(dir, "run-1", "1".repeat(40));
  expect(refused.ok).toBe(false);
  git.failOn("unpinRef", "fatal: cannot lock ref");
  expect(await worktree.unpin(dir, "run-1")).toEqual({
    ok: false,
    error: expect.stringContaining("cannot lock ref"),
  });
});
