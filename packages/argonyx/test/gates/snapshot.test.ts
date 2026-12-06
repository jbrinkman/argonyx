import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { nodeExec } from "../../src/config/exec.js";
import { changedSinceBase, diffSnapshots, snapshotWorktree } from "../../src/gates/snapshot.js";
import { git, tempRepo, write } from "./git-fixture.js";

test("[snapshot] edits, additions, and deletions are all reported; ignored files are not", async () => {
  const { dir } = tempRepo({ "a.txt": "a\n", "b.txt": "b\n" });
  const before = await snapshotWorktree(dir, nodeExec);
  write(dir, "a.txt", "changed\n");
  write(dir, "new.txt", "new\n");
  rmSync(join(dir, "b.txt"));
  write(dir, "ignored/out.js", "x");
  const after = await snapshotWorktree(dir, nodeExec);
  expect(after.files["b.txt"]).toBe("deleted");
  expect(after.files["ignored/out.js"]).toBeUndefined();
  expect(await diffSnapshots(before, after, dir, nodeExec)).toEqual(["a.txt", "b.txt", "new.txt"]);
});

test("[snapshot] a committed change is reported through the head difference", async () => {
  const { dir } = tempRepo();
  const before = await snapshotWorktree(dir, nodeExec);
  write(dir, "c.txt", "c\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat: add c");
  const after = await snapshotWorktree(dir, nodeExec);
  expect(after.head).not.toBe(before.head);
  expect(await diffSnapshots(before, after, dir, nodeExec)).toEqual(["c.txt"]);
});

test("[snapshot] identical snapshots have no difference", async () => {
  const { dir } = tempRepo();
  const a = await snapshotWorktree(dir, nodeExec);
  const b = await snapshotWorktree(dir, nodeExec);
  expect(await diffSnapshots(a, b, dir, nodeExec)).toEqual([]);
});

test("[snapshot] paths with spaces and non-ASCII characters are handled", async () => {
  const { dir } = tempRepo();
  const before = await snapshotWorktree(dir, nodeExec);
  write(dir, "dir with space/héllo wörld.txt", "x");
  write(dir, "日本語.txt", "y");
  const after = await snapshotWorktree(dir, nodeExec);
  expect(await diffSnapshots(before, after, dir, nodeExec)).toEqual([
    "dir with space/héllo wörld.txt",
    "日本語.txt",
  ]);
});

test("[snapshot] changedSinceBase lists tracked changes, committed changes, and untracked files", async () => {
  const { dir, base } = tempRepo({ "a.txt": "a\n", "b.txt": "b\n" });
  write(dir, "b.txt", "b2\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fix: b");
  write(dir, "a.txt", "a2\n");
  write(dir, "u.txt", "u\n");
  write(dir, "ignored/x", "x");
  expect(await changedSinceBase(dir, base, nodeExec)).toEqual(["a.txt", "b.txt", "u.txt"]);
});
