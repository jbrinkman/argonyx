import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { changedSinceBase, diffSnapshots, snapshotWorktree } from "../../src/gates/snapshot.js";
import { commitAll, tempRepo, write } from "../support/fake-repo-fixture.js";

test("[snapshot] edits, additions, and deletions are all reported; ignored files are not", async () => {
  const { dir, git } = tempRepo({ "a.txt": "a\n", "b.txt": "b\n" });
  const before = await snapshotWorktree(dir, git);
  write(dir, "a.txt", "changed\n");
  write(dir, "new.txt", "new\n");
  rmSync(join(dir, "b.txt"));
  write(dir, "ignored/out.js", "x");
  const after = await snapshotWorktree(dir, git);
  expect(after.files["b.txt"]).toBe("deleted");
  expect(after.files["ignored/out.js"]).toBeUndefined();
  expect(await diffSnapshots(before, after, dir, git)).toEqual(["a.txt", "b.txt", "new.txt"]);
});

test("[snapshot] a committed change is reported through the head difference", async () => {
  const { dir, git } = tempRepo();
  const before = await snapshotWorktree(dir, git);
  write(dir, "c.txt", "c\n");
  await commitAll(git, dir, "feat: add c");
  const after = await snapshotWorktree(dir, git);
  expect(after.head).not.toBe(before.head);
  expect(await diffSnapshots(before, after, dir, git)).toEqual(["c.txt"]);
});

test("[snapshot] identical snapshots have no difference", async () => {
  const { dir, git } = tempRepo();
  const a = await snapshotWorktree(dir, git);
  const b = await snapshotWorktree(dir, git);
  expect(await diffSnapshots(a, b, dir, git)).toEqual([]);
});

test("[snapshot] paths with spaces and non-ASCII characters are handled", async () => {
  const { dir, git } = tempRepo();
  const before = await snapshotWorktree(dir, git);
  write(dir, "dir with space/héllo wörld.txt", "x");
  write(dir, "日本語.txt", "y");
  const after = await snapshotWorktree(dir, git);
  expect(await diffSnapshots(before, after, dir, git)).toEqual([
    "dir with space/héllo wörld.txt",
    "日本語.txt",
  ]);
});

test("[snapshot] changedSinceBase lists tracked changes, committed changes, and untracked files", async () => {
  const { dir, base, git } = tempRepo({ "a.txt": "a\n", "b.txt": "b\n" });
  write(dir, "b.txt", "b2\n");
  await commitAll(git, dir, "fix: b");
  write(dir, "a.txt", "a2\n");
  write(dir, "u.txt", "u\n");
  write(dir, "ignored/x", "x");
  expect(await changedSinceBase(dir, base, git)).toEqual(["a.txt", "b.txt", "u.txt"]);
});
