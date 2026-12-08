import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { nodeGit } from "../src/git/node-git.js";
import { gitContract } from "../test/support/git-contract.js";

// The same contract the unit suite runs on FakeGit, here on the real implementation.
gitContract("nodeGit", () => nodeGit());

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const tmp = (): string => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "argonyx-nodegit-")));
  dirs.push(dir);
  return dir;
};

/** A stand-in setup command; the code under test only ever goes through `nodeGit`. */
const raw = (cwd: string, ...args: string[]): string =>
  execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trim();

function seededRepo(): { root: string; remote: string } {
  const base = tmp();
  const remote = join(base, "remote.git");
  const root = join(base, "repo");
  mkdirSync(root);
  raw(base, "init", "-q", "--bare", "-b", "main", remote);
  raw(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "a\n");
  raw(root, "add", "-A");
  raw(root, "commit", "-q", "-m", "init");
  raw(root, "remote", "add", "origin", remote);
  raw(root, "push", "-q", "origin", "main");
  return { root, remote };
}

describe("nodeGit against a local bare remote", () => {
  test("remote url, fetch with a refspec, and ls-remote exit codes", async () => {
    const git = nodeGit();
    const { root, remote } = seededRepo();
    expect(await git.remoteUrl(root, "origin")).toBe(remote);
    expect(await git.remoteUrl(root, "upstream")).toBeUndefined();
    const fetched = await git.fetch(root, "origin", "+refs/heads/main:refs/remotes/origin/main");
    expect(fetched).toEqual({ ok: true });
    expect(await git.resolveCommit(root, "origin/main")).toBe(
      await git.resolveCommit(root, "main"),
    );
    expect((await git.lsRemoteHead(root, "origin", "main")).exitCode).toBe(0);
    expect((await git.lsRemoteHead(root, "origin", "nope")).exitCode).toBe(2);
    rmSync(remote, { recursive: true, force: true });
    expect((await git.lsRemoteHead(root, "origin", "main")).exitCode).not.toBe(0);
    expect((await git.fetch(root, "origin", "+refs/heads/main:refs/remotes/origin/main")).ok).toBe(
      false,
    );
  });

  test("push sends a branch, ls-remote prints its sha, and a refused push is a typed failure", async () => {
    const git = nodeGit();
    const { root, remote } = seededRepo();
    raw(root, "branch", "feature");
    expect((await git.lsRemoteHead(root, "origin", "feature")).exitCode).toBe(2);
    expect(await git.push(root, "origin", "feature")).toEqual({ ok: true });
    const found = await git.lsRemoteHead(root, "origin", "feature");
    expect(found.exitCode).toBe(0);
    expect(found.stdout?.split(/\s+/)[0]).toBe(await git.resolveCommit(root, "feature"));
    // A branch that does not exist locally, and a remote that is gone, are refusals, not throws.
    expect((await git.push(root, "origin", "missing")).ok).toBe(false);
    rmSync(remote, { recursive: true, force: true });
    expect((await git.push(root, "origin", "feature")).ok).toBe(false);
  });

  test("origin/HEAD is read as a short symbolic ref", async () => {
    const git = nodeGit();
    const { root } = seededRepo();
    raw(root, "fetch", "-q", "origin");
    raw(root, "remote", "set-head", "origin", "main");
    expect(await git.symbolicRef(root, "refs/remotes/origin/HEAD")).toBe("origin/main");
  });
});

describe("nodeGit commit", () => {
  test("runs the project's hooks, never bypasses them, and commits as Argonyx", async () => {
    const git = nodeGit();
    const { root } = seededRepo();
    const hooks = join(root, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho hook says no\nexit 1\n", {
      mode: 0o755,
    });
    writeFileSync(join(root, "b.txt"), "b\n");
    expect((await git.addAll(root)).ok).toBe(true);
    const rejected = await git.commit(root, { message: "feat: b", timeoutMs: 60_000 });
    expect(rejected).toMatchObject({ ok: false, timedOut: false });
    expect(rejected.ok ? "" : rejected.output).toContain("hook says no");
    rmSync(join(hooks, "pre-commit"));
    expect(await git.commit(root, { message: "feat: b", timeoutMs: 60_000 })).toEqual({ ok: true });
    expect(raw(root, "log", "-1", "--format=%an <%ae>")).toBe(
      "Argonyx <argonyx@users.noreply.local>",
    );
  });

  test("a hook that outlives the timeout is reported as timed out", async () => {
    const git = nodeGit();
    const { root } = seededRepo();
    const hooks = join(root, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
    writeFileSync(join(root, "b.txt"), "b\n");
    await git.addAll(root);
    const out = await git.commit(root, { message: "feat: b", timeoutMs: 500, killGraceMs: 200 });
    expect(out).toMatchObject({ ok: false, timedOut: true });
  });
});
