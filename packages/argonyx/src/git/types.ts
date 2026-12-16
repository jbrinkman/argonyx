/** A git command that ran and was refused: the expected failures a caller turns into a typed result. */
export type GitOutcome = { ok: true } | { ok: false; error: string };

/** The exit status of a command whose exit code carries the answer (`ls-remote`, `merge-base`). */
export interface GitExit {
  exitCode: number;
  stderr: string;
  /** Standard output, for the commands whose answer is printed (`ls-remote`). */
  stdout?: string;
}

export type GitText = { ok: true; output: string } | { ok: false; output: string };

export interface CommitInput {
  message: string;
  timeoutMs: number;
  env?: Record<string, string | undefined>;
  killGraceMs?: number;
}

/** The commit ran the project's hooks. `output` is the hooks' and git's combined output. */
export type CommitOutcome = { ok: true } | { ok: false; timedOut: boolean; output: string };

/** A git command failed in a way the caller did not expect (a bad repository, a spawn failure). */
export class GitError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GitError";
  }
}

/**
 * Every git operation the application performs. The real implementation (`nodeGit`) maps each
 * method to exactly one git command with an argument array and holds no logic; everything that
 * decides what to do with an answer (base-ref fallback, "is the branch pushed", exclude-file
 * management, retries) lives above this interface and is tested against `FakeGit`.
 *
 * Query methods that can be absent return `undefined`; refused commands return a `GitOutcome`;
 * anything else that fails throws `GitError`. `cwd` is a repository root or a worktree path.
 */
export interface Git {
  /** `git init -b <branch>` in `dir`. */
  init(dir: string, branch: string): Promise<GitOutcome>;
  /** True when `cwd` is inside a git repository. */
  isRepository(cwd: string): Promise<boolean>;
  /** `rev-parse --show-toplevel`. */
  topLevel(cwd: string): Promise<string | undefined>;
  /** The commit `ref` names, or undefined when it names none. */
  resolveCommit(cwd: string, ref: string): Promise<string | undefined>;
  /** `rev-list --max-parents=0 HEAD`: the root commits of the history `HEAD` reaches, sorted. Empty when `HEAD` names no commit. */
  rootCommits(cwd: string): Promise<string[]>;
  /** `rev-parse --is-shallow-repository`: true when the history is truncated. False when `cwd` is not a repository. */
  isShallow(cwd: string): Promise<boolean>;
  /** `symbolic-ref --short <ref>`, or undefined when the ref is not symbolic or missing. */
  symbolicRef(cwd: string, ref: string): Promise<string | undefined>;
  /** The URL of a remote, or undefined when it does not exist. */
  remoteUrl(cwd: string, remote: string): Promise<string | undefined>;
  /** `fetch <remote> <refspec>`. */
  fetch(cwd: string, remote: string, refspec: string): Promise<GitOutcome>;
  /** `rev-parse --git-path <name>`: as git prints it, absolute or relative to `cwd`. */
  gitPath(cwd: string, name: string): Promise<string | undefined>;
  /** `ls-remote --exit-code --heads <remote> <branch>`; `stdout` is git's `<sha>\trefs/heads/<branch>` line. */
  lsRemoteHead(cwd: string, remote: string, branch: string): Promise<GitExit>;
  /** `push <remote> <branch>`, never forced, never prompting for credentials. */
  push(cwd: string, remote: string, branch: string): Promise<GitOutcome>;
  /** `merge-base --is-ancestor <ancestor> <descendant>`. */
  isAncestor(cwd: string, ancestor: string, descendant: string): Promise<GitExit>;

  /** `worktree add --no-track -b <branch> <path> <startPoint>`. */
  worktreeAdd(
    cwd: string,
    input: { branch: string; path: string; startPoint: string },
  ): Promise<GitOutcome>;
  /** `worktree remove --force <path>`. */
  worktreeRemove(cwd: string, path: string): Promise<GitOutcome>;
  /** `worktree prune`. */
  worktreePrune(cwd: string): Promise<void>;
  /** `branch -D <branch>`. */
  branchDelete(cwd: string, branch: string): Promise<GitOutcome>;

  /** Paths `status` reports as changed or untracked, ignored files excluded, rename sources included. */
  statusPaths(cwd: string): Promise<string[]>;
  /** The blob hash of each path's current content, in order. */
  hashFiles(cwd: string, paths: readonly string[]): Promise<string[]>;
  /** Paths that differ between `base` and `head` (or the working tree when `head` is omitted). A rename reports both names. */
  diffNames(cwd: string, base: string, head?: string): Promise<string[]>;
  /** Paths whose index entry differs from `tree`, which can hold a change the working tree no longer shows. A rename reports both names. */
  diffIndexNames(cwd: string, tree: string): Promise<string[]>;
  /** Untracked, not ignored files. */
  untrackedFiles(cwd: string): Promise<string[]>;
  /** `add -N -- .` so new files show in a diff. */
  intentToAdd(cwd: string): Promise<GitOutcome>;
  /** `diff HEAD` (or `--stat`) with no colour or external diff. */
  diffHead(cwd: string, form: "patch" | "stat"): Promise<GitText>;
  /** `reset --hard HEAD`. */
  resetHard(cwd: string): Promise<GitOutcome>;
  /** `clean -fd`. Ignored files are kept. */
  clean(cwd: string): Promise<GitOutcome>;
  /** `read-tree --reset -u <tree>`: the index and the tracked files become `tree`. Untracked files are left to `clean`. A tree git does not have is refused. */
  restoreTree(cwd: string, tree: string): Promise<GitOutcome>;
  /** `update-ref <ref> <tree>`: keeps `tree` reachable under `ref`. A tree git does not have is refused. */
  pinTree(cwd: string, ref: string, tree: string): Promise<GitOutcome>;
  /** `update-ref -d <ref>`. Deleting a ref that is already gone is accepted. */
  unpinRef(cwd: string, ref: string): Promise<GitOutcome>;
  /** `read-tree <ref>`, into `indexFile` when given. */
  readTree(cwd: string, ref: string, indexFile?: string): Promise<GitOutcome>;
  /** `add -A -- .`, into `indexFile` when given. */
  addAll(cwd: string, indexFile?: string): Promise<GitOutcome>;
  /** `write-tree` from `indexFile` when given. */
  writeTree(
    cwd: string,
    indexFile?: string,
  ): Promise<{ ok: true; tree: string } | { ok: false; error: string }>;
  /** `reset -q -- <path>`: unstage one path. */
  unstage(cwd: string, path: string): Promise<GitOutcome>;
  /** `commit -F -` with the project's hooks and a fixed committer identity; never `--no-verify`. */
  commit(cwd: string, input: CommitInput): Promise<CommitOutcome>;

  /** Blob paths under `path` (or everything) at a commit. */
  lsTree(cwd: string, commit: string, path?: string): Promise<string[]>;
  /** The bytes of a blob at a commit. */
  showBlob(cwd: string, commit: string, path: string): Promise<Uint8Array>;
}
