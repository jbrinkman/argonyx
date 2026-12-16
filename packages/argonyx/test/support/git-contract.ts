import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { type Git, GitError } from "../../src/git/types.js";

/**
 * How a contract run gives a repository a remote. The `Git` interface cannot create one, so each
 * implementation supplies its own setup (a bare repository for `nodeGit`, an in-memory remote for
 * `FakeGit`); the cases themselves stay written against the interface only.
 */
export interface RemoteFixture {
  /** Gives the repository at `root` a reachable `origin` that holds no branches yet. */
  attachOrigin(git: Git, root: string): void;
  /** Makes the repository's `origin` unreachable. */
  breakOrigin(git: Git, root: string): void;
}

/**
 * How a contract run drops objects nothing references, as `git gc` does once they age past its
 * expiry. `nodeGit` runs real git; `FakeGit` discards the trees no pinned ref keeps.
 */
export interface ObjectFixture {
  dropUnreachable(git: Git, root: string): void;
}

/** The ref a contract case pins a saved tree under. */
const PIN = "refs/argonyx/restore/contract-run";

/**
 * The behavior every `Git` must show, written against the interface only. The unit suite runs it
 * on `FakeGit` (so the fake cannot drift from what the application relies on) and the integration
 * suite runs the same cases on `nodeGit` against a real temporary repository.
 */
export function gitContract(
  name: string,
  makeGit: () => Git,
  remote: RemoteFixture,
  objects: ObjectFixture,
): void {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });

  const tmp = (): string => {
    // `.native` expands Windows 8.3 short names (RUNNER~1), which git never prints.
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "argonyx-contract-")));
    dirs.push(dir);
    return dir;
  };
  const put = (root: string, rel: string, content: string): void => {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  /** Git for Windows prints forward slashes; compare paths in one separator form. */
  const samePath = (actual: string | undefined, expected: string): void => {
    const norm = (p: string | undefined) => p?.replaceAll("\\", "/");
    expect(norm(actual)).toBe(norm(expected));
  };
  /** A checked-out file may have CRLF endings under `core.autocrlf`; blob bytes stay exact. */
  const checkedOut = (path: string): string => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  const commit = (git: Git, cwd: string, message: string) =>
    git.commit(cwd, { message, timeoutMs: 60_000 });

  /** A repository on `main` with a.txt, dir/b.txt and a `.gitignore` for `ignored/`. */
  async function repo(): Promise<{ git: Git; root: string; base: string }> {
    const git = makeGit();
    const root = join(tmp(), "repo");
    mkdirSync(root);
    expect((await git.init(root, "main")).ok).toBe(true);
    put(root, ".gitignore", "ignored/\n");
    put(root, "a.txt", "a\n");
    put(root, "dir/b.txt", "b\n");
    expect((await git.addAll(root)).ok).toBe(true);
    expect(await commit(git, root, "chore: init")).toEqual({ ok: true });
    const base = await git.resolveCommit(root, "HEAD");
    expect(base).toMatch(/^[0-9a-f]{40,64}$/);
    return { git, root, base: base as string };
  }

  describe(`Git contract: ${name}`, () => {
    test("rootCommits names the first commit and keeps it as history grows (vibe-arg-19 criterion 6)", async () => {
      const { git, root, base } = await repo();
      expect(await git.rootCommits(root)).toEqual([base]);
      put(root, "c.txt", "c\n");
      expect((await git.addAll(root)).ok).toBe(true);
      expect(await commit(git, root, "chore: second")).toEqual({ ok: true });
      expect(await git.rootCommits(root)).toEqual([base]);
      expect(await git.rootCommits(tmp())).toEqual([]);
    });

    test("isShallow is false for a full repository and for a directory that is not one (vibe-arg-19 shallow history)", async () => {
      const { git, root } = await repo();
      expect(await git.isShallow(root)).toBe(false);
      expect(await git.isShallow(tmp())).toBe(false);
    });

    test("a directory that is not a repository is reported as one", async () => {
      const git = makeGit();
      const dir = tmp();
      expect(await git.isRepository(dir)).toBe(false);
      expect(await git.topLevel(dir)).toBeUndefined();
    });

    test("a directory that does not exist raises a GitError instead of answering", async () => {
      const git = makeGit();
      // The process cannot start in a missing directory, so there is no answer to give.
      await expect(git.isRepository(join(tmp(), "missing"))).rejects.toBeInstanceOf(GitError);
    });

    test("init, commit and read refs", async () => {
      const { git, root, base } = await repo();
      expect(await git.isRepository(root)).toBe(true);
      samePath(await git.topLevel(join(root, "dir")), root);
      expect(await git.resolveCommit(root, "main")).toBe(base);
      expect(await git.resolveCommit(root, "refs/heads/main")).toBe(base);
      expect(await git.resolveCommit(root, "refs/heads/nope")).toBeUndefined();
      expect(await git.resolveCommit(root, "origin/main")).toBeUndefined();
      expect(await git.remoteUrl(root, "origin")).toBeUndefined();
      expect(await git.symbolicRef(root, "refs/remotes/origin/HEAD")).toBeUndefined();
    });

    test("trees and blobs at a commit", async () => {
      const { git, root, base } = await repo();
      expect(await git.lsTree(root, base)).toEqual([".gitignore", "a.txt", "dir/b.txt"]);
      expect(await git.lsTree(root, base, "dir")).toEqual(["dir/b.txt"]);
      expect(Buffer.from(await git.showBlob(root, base, "dir/b.txt")).toString("utf8")).toBe("b\n");
      await expect(git.showBlob(root, base, "missing.txt")).rejects.toThrow();
    });

    test("status lists changed and untracked files, not ignored ones", async () => {
      const { git, root } = await repo();
      expect(await git.statusPaths(root)).toEqual([]);
      put(root, "a.txt", "changed\n");
      put(root, "new/c.txt", "c\n");
      put(root, "ignored/x.txt", "x\n");
      rmSync(join(root, "dir", "b.txt"));
      expect([...(await git.statusPaths(root))].sort()).toEqual([
        "a.txt",
        "dir/b.txt",
        "new/c.txt",
      ]);
      expect(await git.untrackedFiles(root)).toEqual(["new/c.txt"]);
    });

    test("diffNames compares a commit with the working tree or another commit", async () => {
      const { git, root, base } = await repo();
      put(root, "a.txt", "changed\n");
      put(root, "new.txt", "n\n");
      expect(await git.diffNames(root, base)).toEqual(["a.txt"]);
      expect((await git.addAll(root)).ok).toBe(true);
      expect(await commit(git, root, "feat: change")).toEqual({ ok: true });
      const head = (await git.resolveCommit(root, "HEAD")) as string;
      expect(head).not.toBe(base);
      expect(await git.diffNames(root, base, head)).toEqual(["a.txt", "new.txt"]);
      expect(await git.diffNames(root, head)).toEqual([]);
      expect((await git.isAncestor(root, base, head)).exitCode).toBe(0);
      expect((await git.isAncestor(root, head, base)).exitCode).toBe(1);
    });

    test("diffNames accepts a tree written by writeTree as its base", async () => {
      const { git, root } = await repo();
      const index = join(tmp(), "index");
      expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
      const written = await git.writeTree(root, index);
      expect(written.ok).toBe(true);
      const tree = written.ok ? written.tree : "";
      expect(await git.diffNames(root, tree)).toEqual([]);
      put(root, "a.txt", "changed\n");
      put(root, "new.txt", "n\n");
      expect((await git.intentToAdd(root)).ok).toBe(true);
      expect(await git.diffNames(root, tree)).toEqual(["a.txt", "new.txt"]);
    });

    test("diffNames reports both names of a staged rename", async () => {
      const { git, root } = await repo();
      const index = join(tmp(), "index");
      expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
      const written = await git.writeTree(root, index);
      const tree = written.ok ? written.tree : "";
      rmSync(join(root, "a.txt"));
      put(root, "renamed.txt", "a\n");
      expect((await git.addAll(root)).ok).toBe(true);
      expect(await git.diffNames(root, tree)).toEqual(["a.txt", "renamed.txt"]);
    });

    test("diffIndexNames reports a staged path that the working tree no longer differs on", async () => {
      const { git, root } = await repo();
      const index = join(tmp(), "index");
      expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
      const written = await git.writeTree(root, index);
      const tree = written.ok ? written.tree : "";
      expect(await git.diffIndexNames(root, tree)).toEqual([]);
      put(root, "staged.txt", "s\n");
      expect((await git.addAll(root)).ok).toBe(true);
      rmSync(join(root, "staged.txt"));
      expect(await git.diffNames(root, tree)).toEqual([]);
      expect(await git.diffIndexNames(root, tree)).toEqual(["staged.txt"]);
    });

    test("a file committed after the base still counts as changed since the base", async () => {
      const { git, root, base } = await repo();
      put(root, "added.txt", "x\n");
      expect((await git.addAll(root)).ok).toBe(true);
      expect(await commit(git, root, "feat: add")).toEqual({ ok: true });
      expect(await git.diffNames(root, base)).toEqual(["added.txt"]);
      expect(await git.untrackedFiles(root)).toEqual([]);
    });

    test("a staged change stays in the status after the file is put back on disk", async () => {
      const { git, root } = await repo();
      put(root, "a.txt", "changed\n");
      expect((await git.addAll(root)).ok).toBe(true);
      put(root, "a.txt", "a\n");
      expect(await git.statusPaths(root)).toEqual(["a.txt"]);
    });

    test("a tracked file stays tracked after a matching ignore rule is added", async () => {
      const { git, root } = await repo();
      put(root, ".gitignore", "ignored/\na.txt\n");
      expect(await git.statusPaths(root)).toEqual([".gitignore"]);
      expect((await git.addAll(root)).ok).toBe(true);
      expect(await commit(git, root, "chore: ignore a.txt")).toEqual({ ok: true });
      const head = (await git.resolveCommit(root, "HEAD")) as string;
      expect(await git.lsTree(root, head)).toContain("a.txt");
    });

    test("hashFiles gives the same hash for the same content", async () => {
      const { git, root } = await repo();
      put(root, "x.txt", "same\n");
      put(root, "y.txt", "same\n");
      put(root, "z.txt", "other\n");
      const [x, y, z] = await git.hashFiles(root, ["x.txt", "y.txt", "z.txt"]);
      expect(x).toBe(y);
      expect(z).not.toBe(x);
    });

    test("a commit with nothing staged is refused", async () => {
      const { git, root } = await repo();
      const out = await commit(git, root, "chore: nothing");
      expect(out.ok).toBe(false);
    });

    test("intent-to-add makes a new file show in the diff against HEAD", async () => {
      const { git, root } = await repo();
      put(root, "new.txt", "hello\n");
      put(root, "a.txt", "edited\n");
      expect((await git.intentToAdd(root)).ok).toBe(true);
      const patch = await git.diffHead(root, "patch");
      expect(patch.ok).toBe(true);
      expect(patch.output).toContain("new.txt");
      expect(patch.output).toContain("a.txt");
      expect(patch.output).toContain("hello");
      const stat = await git.diffHead(root, "stat");
      expect(stat.output).toContain("new.txt");
    });

    test("unstage puts a staged new file back to untracked", async () => {
      const { git, root } = await repo();
      put(root, "new.txt", "hello\n");
      expect((await git.addAll(root)).ok).toBe(true);
      expect((await git.unstage(root, join(root, "new.txt"))).ok).toBe(true);
      expect(await commit(git, root, "chore: x")).toMatchObject({ ok: false });
      expect(await git.untrackedFiles(root)).toEqual(["new.txt"]);
    });

    test("resetHard restores tracked files and clean removes untracked ones, keeping ignored", async () => {
      const { git, root } = await repo();
      put(root, "a.txt", "changed\n");
      put(root, "new.txt", "n\n");
      put(root, "ignored/keep.txt", "k\n");
      expect((await git.resetHard(root)).ok).toBe(true);
      expect(checkedOut(join(root, "a.txt"))).toBe("a\n");
      expect((await git.clean(root)).ok).toBe(true);
      expect(await git.statusPaths(root)).toEqual([]);
      expect(readFileSync(join(root, "ignored", "keep.txt"), "utf8")).toBe("k\n");
    });

    test("restoreTree brings tracked and untracked files back to a recorded tree, and refuses a tree it does not have", async () => {
      const { git, root } = await repo();
      // The state to return to: a tracked edit, an untracked file, and a deleted tracked file.
      put(root, "a.txt", "edited\n");
      put(root, "pre.txt", "pre\n");
      rmSync(join(root, "dir", "b.txt"));
      const index = join(tmp(), "index");
      expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
      expect((await git.addAll(root, index)).ok).toBe(true);
      const written = await git.writeTree(root, index);
      expect(written.ok).toBe(true);
      const tree = written.ok ? written.tree : "";
      // The worktree moves on: edits, a new file, and the deleted file comes back.
      put(root, "a.txt", "later\n");
      put(root, "pre.txt", "later pre\n");
      put(root, "new.txt", "n\n");
      put(root, "dir/b.txt", "b\n");
      expect((await git.restoreTree(root, tree)).ok).toBe(true);
      expect((await git.clean(root)).ok).toBe(true);
      expect(checkedOut(join(root, "a.txt"))).toBe("edited\n");
      expect(checkedOut(join(root, "pre.txt"))).toBe("pre\n");
      expect(existsSync(join(root, "new.txt"))).toBe(false);
      expect(existsSync(join(root, "dir", "b.txt"))).toBe(false);
      // A refused restore is an outcome, and it leaves the worktree as it was.
      const bad = await git.restoreTree(root, "0".repeat(40));
      expect(bad.ok).toBe(false);
      expect(checkedOut(join(root, "a.txt"))).toBe("edited\n");
    });

    test("restoreTree leaves an untracked file the tree does not hold for clean", async () => {
      const { git, root } = await repo();
      const index = join(tmp(), "index");
      expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
      const written = await git.writeTree(root, index);
      expect(written.ok).toBe(true);
      const tree = written.ok ? written.tree : "";
      put(root, "a.txt", "changed\n");
      put(root, "new.txt", "n\n");
      expect((await git.restoreTree(root, tree)).ok).toBe(true);
      expect(checkedOut(join(root, "a.txt"))).toBe("a\n");
      expect(existsSync(join(root, "new.txt"))).toBe(true);
      expect((await git.clean(root)).ok).toBe(true);
      expect(existsSync(join(root, "new.txt"))).toBe(false);
    });

    test("a pinned tree stays restorable after unreferenced objects are pruned; an unpinned one does not", async () => {
      const { git, root } = await repo();
      const index = join(tmp(), "index");
      const saveTree = async (file: string, content: string): Promise<string> => {
        expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
        put(root, file, content);
        expect((await git.addAll(root, index)).ok).toBe(true);
        const written = await git.writeTree(root, index);
        expect(written.ok).toBe(true);
        return written.ok ? written.tree : "";
      };
      const kept = await saveTree("pre.txt", "pre\n");
      expect(await git.pinTree(root, PIN, kept)).toEqual({ ok: true });
      const dropped = await saveTree("other.txt", "other\n");
      expect(dropped).not.toBe(kept);
      objects.dropUnreachable(git, root);
      // The worktree moves on before the restore.
      rmSync(join(root, "pre.txt"));
      put(root, "a.txt", "later\n");
      expect((await git.restoreTree(root, kept)).ok).toBe(true);
      expect((await git.clean(root)).ok).toBe(true);
      expect(checkedOut(join(root, "pre.txt"))).toBe("pre\n");
      expect(checkedOut(join(root, "a.txt"))).toBe("a\n");
      // Without a pin the drop takes the tree, so the restore is refused as a value.
      expect((await git.restoreTree(root, dropped)).ok).toBe(false);
    });

    test("unpinning is accepted, also for a ref that is already gone", async () => {
      const { git, root } = await repo();
      const index = join(tmp(), "index");
      expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
      const written = await git.writeTree(root, index);
      expect(written.ok).toBe(true);
      const tree = written.ok ? written.tree : "";
      expect(await git.pinTree(root, PIN, tree)).toEqual({ ok: true });
      expect(await git.unpinRef(root, PIN)).toEqual({ ok: true });
      expect(await git.unpinRef(root, PIN)).toEqual({ ok: true });
      expect(await git.unpinRef(root, "refs/argonyx/restore/never-pinned")).toEqual({ ok: true });
    });

    test("unpinning removes the ref: the tree is no longer kept once unreferenced objects are pruned", async () => {
      const { git, root } = await repo();
      // A private index, so the real index cannot keep the tree reachable.
      const index = join(tmp(), "index");
      expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
      put(root, "unique.txt", "only in this tree\n");
      expect((await git.addAll(root, index)).ok).toBe(true);
      const written = await git.writeTree(root, index);
      expect(written.ok).toBe(true);
      const tree = written.ok ? written.tree : "";
      expect(await git.pinTree(root, PIN, tree)).toEqual({ ok: true });
      expect(await git.unpinRef(root, PIN)).toEqual({ ok: true });
      objects.dropUnreachable(git, root);
      expect((await git.restoreTree(root, tree)).ok).toBe(false);
    });

    test("pinning an unknown tree is refused as a value, not thrown", async () => {
      const { git, root } = await repo();
      const out = await git.pinTree(root, PIN, "1".repeat(40));
      expect(out.ok).toBe(false);
      expect(await git.unpinRef(root, PIN)).toEqual({ ok: true });
    });

    test("a private index gives a tree that changes with the content and leaves the real index alone", async () => {
      const { git, root } = await repo();
      const index = join(tmp(), "index");
      const fingerprint = async () => {
        expect((await git.readTree(root, "HEAD", index)).ok).toBe(true);
        expect((await git.addAll(root, index)).ok).toBe(true);
        const tree = await git.writeTree(root, index);
        expect(tree.ok).toBe(true);
        return tree.ok ? tree.tree : "";
      };
      const clean = await fingerprint();
      expect(await fingerprint()).toBe(clean);
      put(root, "new.txt", "n\n");
      const dirty = await fingerprint();
      expect(dirty).not.toBe(clean);
      expect(await commit(git, root, "chore: x")).toMatchObject({ ok: false });
    });

    test("worktrees: add checks files out on a new branch; remove, prune and delete the branch", async () => {
      const { git, root, base } = await repo();
      const path = join(tmp(), "wt");
      const added = await git.worktreeAdd(root, { branch: "feature/x", path, startPoint: base });
      expect(added).toEqual({ ok: true });
      expect(checkedOut(join(path, "dir", "b.txt"))).toBe("b\n");
      expect(await git.resolveCommit(root, "refs/heads/feature/x")).toBe(base);
      expect(await git.resolveCommit(path, "HEAD")).toBe(base);
      const again = await git.worktreeAdd(root, {
        branch: "feature/x",
        path: join(tmp(), "w2"),
        startPoint: base,
      });
      expect(again.ok).toBe(false);
      expect((await git.branchDelete(root, "feature/x")).ok).toBe(false);
      expect((await git.worktreeRemove(root, path)).ok).toBe(true);
      await git.worktreePrune(root);
      expect((await git.branchDelete(root, "feature/x")).ok).toBe(true);
      expect(await git.resolveCommit(root, "refs/heads/feature/x")).toBeUndefined();
      expect((await git.branchDelete(root, "feature/x")).ok).toBe(false);
    });

    test("a commit in a worktree moves only that worktree's branch", async () => {
      const { git, root, base } = await repo();
      const path = join(tmp(), "wt");
      expect((await git.worktreeAdd(root, { branch: "work", path, startPoint: base })).ok).toBe(
        true,
      );
      put(path, "w.txt", "w\n");
      expect((await git.addAll(path)).ok).toBe(true);
      expect(await commit(git, path, "feat: w")).toEqual({ ok: true });
      expect(await git.resolveCommit(root, "main")).toBe(base);
      expect(await git.resolveCommit(root, "work")).not.toBe(base);
      expect((await git.isAncestor(root, base, "work")).exitCode).toBe(0);
    });

    test("push sends a branch and lsRemoteHead prints its sha, or exit 2 when the remote lacks it", async () => {
      const { git, root, base } = await repo();
      remote.attachOrigin(git, root);
      const path = join(tmp(), "wt");
      expect((await git.worktreeAdd(root, { branch: "feature", path, startPoint: base })).ok).toBe(
        true,
      );
      expect((await git.lsRemoteHead(root, "origin", "feature")).exitCode).toBe(2);
      expect(await git.push(root, "origin", "feature")).toEqual({ ok: true });
      const found = await git.lsRemoteHead(root, "origin", "feature");
      expect(found.exitCode).toBe(0);
      expect(found.stdout?.split(/\s+/)[0]).toBe(await git.resolveCommit(root, "feature"));
    });

    test("lsRemoteHead names an exact branch: a branch under a prefix is not a match", async () => {
      const { git, root, base } = await repo();
      remote.attachOrigin(git, root);
      const path = join(tmp(), "wt");
      expect(
        (await git.worktreeAdd(root, { branch: "team/feature", path, startPoint: base })).ok,
      ).toBe(true);
      expect(await git.push(root, "origin", "team/feature")).toEqual({ ok: true });
      expect((await git.lsRemoteHead(root, "origin", "team/feature")).exitCode).toBe(0);
      expect((await git.lsRemoteHead(root, "origin", "feature")).exitCode).toBe(2);
    });

    test("a push is never forced: a fast-forward is accepted and a rewind or other history is refused", async () => {
      const { git, root, base } = await repo();
      remote.attachOrigin(git, root);
      const first = join(tmp(), "wt1");
      expect(
        (await git.worktreeAdd(root, { branch: "feature", path: first, startPoint: base })).ok,
      ).toBe(true);
      expect(await git.push(root, "origin", "feature")).toEqual({ ok: true });
      put(first, "w.txt", "w\n");
      expect((await git.addAll(first)).ok).toBe(true);
      expect(await commit(git, first, "feat: w")).toEqual({ ok: true });
      const ahead = await git.resolveCommit(root, "feature");
      expect(ahead).not.toBe(base);
      // Adding a commit on top of the remote's is a fast-forward.
      expect(await git.push(root, "origin", "feature")).toEqual({ ok: true });
      expect(await git.lsRemoteHead(root, "origin", "feature")).toMatchObject({ exitCode: 0 });

      // Put the local branch back at the older commit: pushing it would rewind the remote.
      expect((await git.worktreeRemove(root, first)).ok).toBe(true);
      await git.worktreePrune(root);
      expect((await git.branchDelete(root, "feature")).ok).toBe(true);
      const second = join(tmp(), "wt2");
      expect(
        (await git.worktreeAdd(root, { branch: "feature", path: second, startPoint: base })).ok,
      ).toBe(true);
      expect((await git.push(root, "origin", "feature")).ok).toBe(false);
      const found = await git.lsRemoteHead(root, "origin", "feature");
      expect(found.stdout?.split(/\s+/)[0]).toBe(ahead);
    });

    test("a push of a branch that does not exist locally is refused, not thrown", async () => {
      const { git, root } = await repo();
      remote.attachOrigin(git, root);
      expect((await git.push(root, "origin", "missing")).ok).toBe(false);
    });

    test("an unreachable remote refuses a push and fails lsRemoteHead", async () => {
      const { git, root } = await repo();
      remote.attachOrigin(git, root);
      remote.breakOrigin(git, root);
      expect((await git.push(root, "origin", "main")).ok).toBe(false);
      expect((await git.lsRemoteHead(root, "origin", "main")).exitCode).not.toBe(0);
    });

    test("gitPath names the exclude file under the repository", async () => {
      const { git, root } = await repo();
      const path = await git.gitPath(root, "info/exclude");
      expect(path?.replaceAll("\\", "/")).toMatch(/\.git\/info\/exclude$/);
    });
  });
}
