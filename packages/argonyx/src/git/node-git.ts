import { execFile } from "node:child_process";
import { gateEnv } from "../gates/env.js";
import { runProcess } from "../gates/process.js";
import { parseStatusPaths, splitNul } from "./status.js";
import { type Git, GitError, type GitExit, type GitOutcome } from "./types.js";

const TIMEOUT_MS = 120_000;
const MAX_BUFFER = 64 * 1024 * 1024;

interface Ran {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** One git invocation with an argument array and no shell. A non-zero exit is a result. */
function run(
  cwd: string,
  args: readonly string[],
  options: { input?: string; env?: Record<string, string> } = {},
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      [...args],
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env },
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        encoding: "buffer",
      },
      (error, stdout, stderr) => {
        if (error && typeof (error as { code?: unknown }).code !== "number") {
          reject(new GitError(`git ${args[0]} could not run: ${error.message}`, { cause: error }));
          return;
        }
        const code = error ? ((error as { code?: number }).code ?? 1) : 0;
        resolve({ code, stdout, stderr: stderr.toString("utf8") });
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input);
  });
}

const text = (r: Ran): string => r.stdout.toString("utf8");
const outcome = (r: Ran): GitOutcome =>
  r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() };
const exit = (r: Ran): GitExit => ({ exitCode: r.code, stderr: r.stderr, stdout: text(r) });

async function must(
  cwd: string,
  args: readonly string[],
  options?: { input?: string; env?: Record<string, string> },
): Promise<Ran> {
  const r = await run(cwd, args, options);
  if (r.code !== 0) throw new GitError(`git ${args[0]} failed: ${r.stderr.trim()}`);
  return r;
}

const indexEnv = (indexFile: string | undefined): { env?: Record<string, string> } =>
  indexFile === undefined ? {} : { env: { GIT_INDEX_FILE: indexFile } };

/**
 * The real `Git`: one command per method, argument arrays, typed results. It holds no logic and
 * is not covered by unit tests; `test-integration/node-git.test.ts` runs the shared Git contract
 * against it on a temporary repository (nightly, on demand, and on pull requests that touch it).
 */
export function nodeGit(): Git {
  return {
    async init(dir, branch) {
      return outcome(await run(dir, ["init", "-b", branch]));
    },
    async isRepository(cwd) {
      return (await run(cwd, ["rev-parse", "--git-dir"])).code === 0;
    },
    async topLevel(cwd) {
      const r = await run(cwd, ["rev-parse", "--show-toplevel"]);
      return r.code === 0 ? text(r).trim() : undefined;
    },
    async resolveCommit(cwd, ref) {
      const r = await run(cwd, [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        `${ref}^{commit}`,
      ]);
      return r.code === 0 ? text(r).trim() : undefined;
    },
    async commitsSince(cwd, base) {
      const history = text(
        await must(cwd, [
          "log",
          "--reverse",
          "--format=%H%x00%P%x00%B",
          "-z",
          "--end-of-options",
          `${base}..HEAD`,
          "--",
        ]),
      );
      if (history === "") return [];
      const fields = history.split("\0");
      fields.pop();
      const commits = [];
      for (let i = 0; i < fields.length; i += 3) {
        const sha = fields[i];
        const firstParent = fields[i + 1]?.split(" ")[0];
        const message = fields[i + 2];
        if (sha === undefined || message === undefined)
          throw new GitError("git log returned incomplete commit evidence");
        commits.push({ sha, ...(firstParent ? { firstParent } : {}), message: message.trimEnd() });
      }
      return commits;
    },
    async commitPaths(cwd, sha) {
      return splitNul(
        text(
          await must(cwd, [
            "diff-tree",
            "--root",
            "--no-commit-id",
            "--name-only",
            "--diff-merges=first-parent",
            "-r",
            "-z",
            "--end-of-options",
            sha,
            "--",
          ]),
        ),
      );
    },
    async rootCommits(cwd) {
      const r = await run(cwd, ["rev-list", "--max-parents=0", "HEAD", "--"]);
      return r.code === 0
        ? text(r)
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l !== "")
            .sort()
        : [];
    },
    async isShallow(cwd) {
      const r = await run(cwd, ["rev-parse", "--is-shallow-repository"]);
      return r.code === 0 && text(r).trim() === "true";
    },
    async symbolicRef(cwd, ref) {
      const r = await run(cwd, ["symbolic-ref", "--short", ref]);
      return r.code === 0 ? text(r).trim() : undefined;
    },
    async remoteUrl(cwd, remote) {
      const r = await run(cwd, ["remote", "get-url", remote]);
      return r.code === 0 ? text(r).trim() : undefined;
    },
    async fetch(cwd, remote, refspec) {
      return outcome(await run(cwd, ["fetch", remote, refspec]));
    },
    async gitPath(cwd, name) {
      const r = await run(cwd, ["rev-parse", "--git-path", name]);
      return r.code === 0 ? text(r).trim() : undefined;
    },
    async lsRemoteHead(cwd, remote, branch) {
      // `ls-remote` matches a pattern against the end of each ref name, so the short name would
      // also find `team/<branch>`. The full ref name finds exactly this branch.
      return exit(
        await run(cwd, ["ls-remote", "--exit-code", "--heads", remote, `refs/heads/${branch}`]),
      );
    },
    async push(cwd, remote, branch) {
      // An explicit, non-forced refspec: a bare branch name would follow the user's
      // `remote.<name>.push` mapping (and its force flag) to another ref.
      const ref = `refs/heads/${branch}`;
      return outcome(await run(cwd, ["push", remote, `${ref}:${ref}`]));
    },
    async isAncestor(cwd, ancestor, descendant) {
      return exit(await run(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]));
    },
    async worktreeAdd(cwd, input) {
      return outcome(
        await run(cwd, [
          "worktree",
          "add",
          "--no-track",
          "-b",
          input.branch,
          input.path,
          input.startPoint,
        ]),
      );
    },
    async worktreeRemove(cwd, path) {
      return outcome(await run(cwd, ["worktree", "remove", "--force", path]));
    },
    async worktreePrune(cwd) {
      await run(cwd, ["worktree", "prune"]);
    },
    async branchDelete(cwd, branch) {
      return outcome(await run(cwd, ["branch", "-D", "--end-of-options", branch]));
    },
    async statusPaths(cwd) {
      const r = await must(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
      return parseStatusPaths(text(r));
    },
    async hashFiles(cwd, paths) {
      const r = await must(cwd, ["hash-object", "--stdin-paths"], {
        input: `${paths.join("\n")}\n`,
      });
      return text(r)
        .split("\n")
        .filter((line) => line !== "");
    },
    async diffNames(cwd, base, head) {
      const refs = head === undefined ? [base] : [base, head];
      return splitNul(text(await must(cwd, ["diff", "--name-only", "-z", ...refs])));
    },
    async untrackedFiles(cwd) {
      return splitNul(text(await must(cwd, ["ls-files", "--others", "--exclude-standard", "-z"])));
    },
    async intentToAdd(cwd) {
      return outcome(await run(cwd, ["add", "-N", "--", "."]));
    },
    async diffHead(cwd, form) {
      const r = await run(cwd, [
        "diff",
        "HEAD",
        ...(form === "stat" ? ["--stat"] : ["--no-ext-diff"]),
        "--no-color",
      ]);
      return { ok: r.code === 0, output: r.code === 0 ? text(r) : r.stderr };
    },
    async resetHard(cwd) {
      return outcome(await run(cwd, ["reset", "--hard", "-q", "HEAD"]));
    },
    async clean(cwd) {
      return outcome(await run(cwd, ["clean", "-fdq"]));
    },
    async restoreTree(cwd, tree) {
      return outcome(await run(cwd, ["read-tree", "--reset", "-u", tree]));
    },
    async readTree(cwd, ref, indexFile) {
      return outcome(await run(cwd, ["read-tree", ref], indexEnv(indexFile)));
    },
    async addAll(cwd, indexFile) {
      return outcome(await run(cwd, ["add", "-A", "--", "."], indexEnv(indexFile)));
    },
    async writeTree(cwd, indexFile) {
      const r = await run(cwd, ["write-tree"], indexEnv(indexFile));
      return r.code === 0
        ? { ok: true, tree: text(r).trim() }
        : { ok: false, error: r.stderr.trim() };
    },
    async unstage(cwd, path) {
      return outcome(await run(cwd, ["reset", "-q", "--", path]));
    },
    async commit(cwd, input) {
      const r = await runProcess({
        file: "git",
        args: [
          "-c",
          "user.name=Argonyx",
          "-c",
          "user.email=argonyx@users.noreply.local",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "-F",
          "-",
        ],
        cwd,
        env: gateEnv(input.env),
        timeoutMs: input.timeoutMs,
        input: input.message,
        ...(input.killGraceMs !== undefined ? { killGraceMs: input.killGraceMs } : {}),
      });
      if (r.exitCode === 0 && !r.timedOut && r.spawnError === undefined) return { ok: true };
      return { ok: false, timedOut: r.timedOut, output: r.spawnError ?? r.output };
    },
    async lsTree(cwd, commit, path) {
      const args = ["ls-tree", "-r", "-z", "--name-only", commit];
      if (path !== undefined && path !== "") args.push("--", path);
      return splitNul(text(await must(cwd, args)));
    },
    async showBlob(cwd, commit, path) {
      return new Uint8Array((await must(cwd, ["show", `${commit}:${path}`])).stdout);
    },
  };
}
