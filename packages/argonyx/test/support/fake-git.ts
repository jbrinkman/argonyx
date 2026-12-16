/**
 * `FakeGit`: an in-memory `Git` that every unit test uses. No test spawns git or builds a real
 * repository. The fake keeps commits, trees, refs, remotes, worktrees and indexes in memory; the
 * only real files are the ones a test or the application writes into a worktree directory, which
 * the fake reads as that worktree's working tree (so application code that writes a spec file or a
 * gate that touches a file is seen by `statusPaths`, exactly as with git).
 *
 * Contract (each item is covered by at least one application test; see the list at the end):
 *  1. Commits and trees at a ref: `createRepo` and `FakeRepo.commitOn` build history,
 *     `resolveCommit`, `lsTree` and `showBlob` read it by sha, branch, `origin/<b>` or `HEAD`.
 *  2. Branches: `createBranch`, `branchDelete`, and worktrees that check a branch out.
 *  3. Remotes: `addRemote` with branches the remote holds, `fetch` (refspec updates the tracking
 *     ref; `failFetch` and `setReachable(false)` make it fail), `lsRemoteHead` (0 found with the
 *     `<sha>\trefs/heads/<b>` line, 2 absent, 128 unreachable), `push` (`failPush` makes it fail),
 *     `pushBranch`.
 *  4. Worktrees: `worktreeAdd` checks the start commit's files out into the directory,
 *     `worktreeRemove` (with `failTimes` injection for retries) and `worktreePrune`.
 *  5. Working-tree changes with ignore rules: `statusPaths`, `diffNames`, `diffIndexNames`, `untrackedFiles`,
 *     `hashFiles` read the worktree directory, honouring `.gitignore`, `info/exclude` and
 *     `FakeRepo.ignore`.
 *  6. Index and commit: `addAll`, `intentToAdd`, `unstage`, `commit` with an injected hook
 *     (`setCommitHook`) that rejects or times out, `resetHard`, `clean`, and a private index file
 *     for the fingerprint (`readTree`, `addAll`, `writeTree`).
 *  7. Read errors: `failOn(method, ...)` makes a method fail (a refused outcome or a `GitError`)
 *     for a path, so an unreadable worktree is testable.
 *  8. Every call is recorded in `calls` for assertions on what was and was not asked.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import {
  type CommitInput,
  type CommitOutcome,
  type Git,
  GitError,
  type GitExit,
  type GitOutcome,
  type GitText,
} from "../../src/git/types.js";

type Content = string | Uint8Array;
type Tree = Map<string, Buffer>;
const buf = (c: Content): Buffer => (typeof c === "string" ? Buffer.from(c) : Buffer.from(c));
const sha1 = (...parts: Array<string | Uint8Array>): string => {
  const h = createHash("sha1");
  for (const p of parts) h.update(p);
  return h.digest("hex");
};
const posix = (p: string): string => p.split(sep).join("/");

interface Commit {
  sha: string;
  tree: Tree;
  parents: string[];
  message: string;
}

export interface Remote {
  url: string;
  heads: Map<string, string>;
  reachable: boolean;
  fetchError?: string;
  pushError?: string;
}

interface Worktree {
  path: string;
  /** The branch checked out, or a detached sha. */
  head: { branch: string } | { sha: string };
  /** The index; undefined means "same as HEAD". */
  index?: Tree;
  intent: Set<string>;
}

export type CommitHook = (input: {
  cwd: string;
  message: string;
  staged: ReadonlyMap<string, Buffer>;
}) => { ok: false; output: string; timedOut?: boolean } | undefined;

export interface CreateRepoOptions {
  branch?: string;
  /** Files written into `root` and committed as the first commit. Omit for an unborn repository. */
  files?: Record<string, Content>;
  message?: string;
  /** A remote named `origin` that holds the same branch. */
  origin?: { url: string };
  /** Extra ignore patterns (`.gitignore` syntax subset: `dir/`, `*.ext`, an exact path). */
  ignore?: string[];
}

export class FakeRepo {
  readonly commits = new Map<string, Commit>();
  readonly refs = new Map<string, string>();
  /** Refs that keep a tree (not a commit) reachable: `pinTree` writes them, `unpinRef` removes them. */
  readonly pins = new Map<string, string>();
  readonly symbolic = new Map<string, string>();
  readonly remotes = new Map<string, Remote>();
  readonly worktrees = new Map<string, Worktree>();
  ignorePatterns: string[] = [];
  /** Set to make `isShallow` answer true, as for a clone made with `--depth`. */
  shallow = false;
  readonly root: string;
  private counter = 0;

  constructor(root: string, initialBranch: string) {
    this.root = root;
    this.worktrees.set(root, { path: root, head: { branch: initialBranch }, intent: new Set() });
  }

  get defaultBranch(): string {
    const head = this.worktrees.get(this.root)?.head;
    return head && "branch" in head ? head.branch : "main";
  }

  /** The commit a branch points at. */
  branchSha(branch: string): string | undefined {
    return this.refs.get(`refs/heads/${branch}`);
  }

  makeCommit(tree: Tree, parents: string[], message: string): Commit {
    const lines = [...tree].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, c]) => `${p}:${sha1(c)}`);
    const sha = sha1(`${this.counter++}`, lines.join("\n"), parents.join(","), message);
    const commit = { sha, tree: new Map(tree), parents, message };
    this.commits.set(sha, commit);
    return commit;
  }

  /** A commit on `branch` (created from the default branch when new) with `changes` applied; `null` deletes. */
  commitOn(
    branch: string,
    changes: Record<string, Content | null>,
    message = `work on ${branch}`,
  ): string {
    const parent = this.branchSha(branch) ?? this.branchSha(this.defaultBranch);
    const tree: Tree = new Map(parent ? this.commits.get(parent)?.tree : []);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) tree.delete(path);
      else tree.set(path, buf(content));
    }
    const commit = this.makeCommit(tree, parent ? [parent] : [], message);
    this.refs.set(`refs/heads/${branch}`, commit.sha);
    return commit.sha;
  }

  /** A new branch at `from` (a branch name; default the default branch). */
  createBranch(name: string, from = this.defaultBranch): string {
    const sha = this.branchSha(from);
    if (!sha) throw new Error(`no branch ${from}`);
    this.refs.set(`refs/heads/${name}`, sha);
    return sha;
  }

  /** `git branch -m`. */
  renameBranch(from: string, to: string): void {
    const sha = this.branchSha(from);
    if (!sha) throw new Error(`no branch ${from}`);
    this.refs.delete(`refs/heads/${from}`);
    this.refs.set(`refs/heads/${to}`, sha);
    for (const wt of this.worktrees.values()) {
      if ("branch" in wt.head && wt.head.branch === from) wt.head = { branch: to };
    }
  }

  /** `git merge --no-ff <from>` into `into` (default branch), without touching the disk. */
  mergeBranch(from: string, into = this.defaultBranch): string {
    const a = this.branchSha(into);
    const b = this.branchSha(from);
    if (!a || !b) throw new Error("cannot merge: missing branch");
    const tree = new Map(this.commits.get(b)?.tree);
    const commit = this.makeCommit(tree, [a, b], `merge ${from}`);
    this.refs.set(`refs/heads/${into}`, commit.sha);
    return commit.sha;
  }

  addRemote(name: string, url: string, heads: string[] = [this.defaultBranch]): Remote {
    const remote: Remote = { url, heads: new Map(), reachable: true };
    for (const head of heads) {
      const sha = this.branchSha(head);
      if (sha) remote.heads.set(head, sha);
    }
    this.remotes.set(name, remote);
    return remote;
  }

  /** The remote now holds `branch` at the local branch's commit. */
  pushBranch(remote: string, branch: string): void {
    const sha = this.branchSha(branch);
    if (!sha) throw new Error(`no branch ${branch}`);
    this.mustRemote(remote).heads.set(branch, sha);
  }

  /** `origin/HEAD` points at `branch`. */
  setOriginHead(branch: string, remote = "origin"): void {
    this.symbolic.set(`refs/remotes/${remote}/HEAD`, `${remote}/${branch}`);
  }

  setReachable(remote: string, reachable: boolean): void {
    this.mustRemote(remote).reachable = reachable;
  }

  /** `push` to this remote fails with `message` until it is cleared with `null`. */
  failPush(remote: string, message: string | null = "remote: permission denied"): void {
    const r = this.mustRemote(remote);
    if (message === null) delete r.pushError;
    else r.pushError = message;
  }

  failFetch(remote: string, message: string | undefined = "could not read from remote"): void {
    const r = this.mustRemote(remote);
    if (message === undefined) delete r.fetchError;
    else r.fetchError = message;
  }

  private mustRemote(name: string): Remote {
    const r = this.remotes.get(name);
    if (!r) throw new Error(`no remote ${name}`);
    return r;
  }

  /** Files a path is checked out with, by commit. */
  treeOf(ref: string): Tree | undefined {
    const sha = this.refs.get(ref) ?? ref;
    return this.commits.get(sha)?.tree;
  }
}

interface Failure {
  message: string;
  times: number;
  path?: string;
  /** Throw `GitError` even from an outcome method, as a timeout or a missing binary does. */
  throws?: boolean;
}

export interface Call {
  method: string;
  args: unknown[];
}

const OUTCOME_METHODS = new Set([
  "init",
  "fetch",
  "worktreeAdd",
  "worktreeRemove",
  "branchDelete",
  "intentToAdd",
  "diffHead",
  "resetHard",
  "clean",
  "readTree",
  "restoreTree",
  "pinTree",
  "unpinRef",
  "addAll",
  "writeTree",
  "unstage",
  "commit",
]);

export class FakeGit implements Git {
  readonly repos = new Map<string, FakeRepo>();
  readonly calls: Call[] = [];
  private readonly failures = new Map<string, Failure[]>();
  private readonly indexes = new Map<string, Tree>();
  /** Trees `writeTree` named, by the id it returned, so `restoreTree` can find them. */
  private readonly namedTrees = new Map<string, Tree>();
  private hook: CommitHook | undefined;

  // ---- test setup --------------------------------------------------------------------------

  /** `git init` + `add` + `commit` of `files` in `root`, writing them to disk. */
  createRepo(root: string, options: CreateRepoOptions = {}): FakeRepo {
    const path = resolve(root);
    const branch = options.branch ?? "main";
    const repo = new FakeRepo(path, branch);
    this.repos.set(path, repo);
    mkdirSync(path, { recursive: true });
    repo.ignorePatterns = options.ignore ?? [];
    if (options.files) {
      for (const [rel, content] of Object.entries(options.files)) writeDisk(path, rel, content);
      const tree: Tree = new Map(Object.entries(options.files).map(([p, c]) => [p, buf(c)]));
      const commit = repo.makeCommit(tree, [], options.message ?? "chore: init");
      repo.refs.set(`refs/heads/${branch}`, commit.sha);
    }
    if (options.origin) repo.addRemote("origin", options.origin.url);
    return repo;
  }

  /** A hook every `commit` runs; returning a value rejects the commit. */
  setCommitHook(hook: CommitHook | undefined): void {
    this.hook = hook;
  }

  /**
   * Makes `method` fail `times` times (default: always). A `path` limits it to calls whose `cwd` is
   * that path. Outcome methods return a refused `GitOutcome`; the others throw `GitError`.
   */
  failOn(
    method: keyof Git,
    message = "injected failure",
    options: { times?: number; path?: string; throws?: boolean } = {},
  ): void {
    const list = this.failures.get(method) ?? [];
    list.push({
      message,
      times: options.times ?? Number.POSITIVE_INFINITY,
      ...(options.path !== undefined ? { path: resolve(options.path) } : {}),
      ...(options.throws ? { throws: true } : {}),
    });
    this.failures.set(method, list);
  }

  clearFailures(): void {
    this.failures.clear();
  }

  callsTo(method: keyof Git): Call[] {
    return this.calls.filter((c) => c.method === method);
  }

  repoAt(root: string): FakeRepo {
    const repo = this.repos.get(resolve(root));
    if (!repo) throw new Error(`no fake repository at ${root}`);
    return repo;
  }

  // ---- internals ---------------------------------------------------------------------------

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  private injected(method: string, cwd: string): string | undefined {
    const list = this.failures.get(method) ?? [];
    const at = resolve(cwd);
    for (const f of list) {
      if (f.times <= 0 || (f.path !== undefined && f.path !== at)) continue;
      f.times -= 1;
      if (f.throws) throw new GitError(`git ${method} could not run: ${f.message}`);
      return f.message;
    }
    return undefined;
  }

  private ctx(cwd: string): { repo: FakeRepo; wt: Worktree } | undefined {
    const at = resolve(cwd);
    // A directory that does not exist cannot be a git working directory.
    if (!existsSync(at)) return undefined;
    let best: { repo: FakeRepo; wt: Worktree } | undefined;
    for (const repo of this.repos.values()) {
      for (const wt of repo.worktrees.values()) {
        const rel = relative(wt.path, at);
        const inside = rel === "" || (!rel.startsWith("..") && !normalize(rel).startsWith(".."));
        if (!inside || (rel !== "" && resolve(wt.path, rel) !== at)) continue;
        if (!best || wt.path.length > best.wt.path.length) best = { repo, wt };
      }
    }
    return best;
  }

  private must(cwd: string, method: string): { repo: FakeRepo; wt: Worktree } {
    const c = this.ctx(cwd);
    if (!c) throw new GitError(`git ${method} failed: not a git repository: ${cwd}`);
    return c;
  }

  private headSha(repo: FakeRepo, wt: Worktree): string | undefined {
    return "sha" in wt.head ? wt.head.sha : repo.branchSha(wt.head.branch);
  }

  private resolve(repo: FakeRepo, wt: Worktree | undefined, ref: string): string | undefined {
    if (ref === "HEAD") return wt ? this.headSha(repo, wt) : repo.branchSha(repo.defaultBranch);
    if (repo.commits.has(ref)) return ref;
    for (const name of [ref, `refs/heads/${ref}`, `refs/remotes/${ref}`, `refs/tags/${ref}`]) {
      const sha = repo.refs.get(name);
      if (sha) return sha;
    }
    return undefined;
  }

  private isIgnored(repo: FakeRepo, wt: Worktree, rel: string): boolean {
    const rules = [...repo.ignorePatterns];
    for (const file of [join(wt.path, ".gitignore"), join(repo.root, ".git", "info", "exclude")]) {
      if (existsSync(file)) rules.push(...readFileSync(file, "utf8").split(/\r?\n/));
    }
    for (const raw of rules) {
      const rule = raw.trim();
      if (rule === "" || rule.startsWith("#")) continue;
      const base = rel.split("/").at(-1) ?? rel;
      if (rule.endsWith("/")) {
        const dir = rule.replace(/^\//, "");
        if (rel.startsWith(dir) || rel.includes(`/${dir}`)) return true;
      } else if (rule.includes("*")) {
        const re = new RegExp(
          `^${rule.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
        );
        if (re.test(base) || re.test(rel)) return true;
      } else if (rel === rule || base === rule) return true;
    }
    return false;
  }

  /**
   * The files on disk under the worktree, by relative posix path. Ignore rules hide only untracked
   * files: a path the index tracks (or marked intent-to-add) stays visible, as in git.
   */
  private disk(repo: FakeRepo, wt: Worktree): Tree {
    const out: Tree = new Map();
    const index = this.indexTree(repo, wt);
    const tracked = (rel: string): boolean => index.has(rel) || wt.intent.has(rel);
    const trackedUnder = (rel: string): boolean =>
      [...index.keys(), ...wt.intent].some((p) => p.startsWith(`${rel}/`));
    const walk = (dir: string): void => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git") continue;
        const full = join(dir, entry.name);
        const rel = posix(relative(wt.path, full));
        if (entry.isDirectory()) {
          if (!this.isIgnored(repo, wt, `${rel}/`) || trackedUnder(rel)) walk(full);
        } else if (entry.isFile() && (tracked(rel) || !this.isIgnored(repo, wt, rel)))
          out.set(rel, readFileSync(full));
      }
    };
    walk(wt.path);
    return out;
  }

  private headTree(repo: FakeRepo, wt: Worktree): Tree {
    const sha = this.headSha(repo, wt);
    return (sha ? repo.commits.get(sha)?.tree : undefined) ?? new Map();
  }

  /** What the index holds: its own tree once something was staged, otherwise HEAD's. */
  private indexTree(repo: FakeRepo, wt: Worktree): Tree {
    return wt.index ?? this.headTree(repo, wt);
  }

  /** Like `git status`: a path differs in the index from HEAD, or on disk from the index. */
  private changes(
    repo: FakeRepo,
    wt: Worktree,
  ): { path: string; kind: "new" | "modified" | "deleted" }[] {
    const head = this.headTree(repo, wt);
    const index = this.indexTree(repo, wt);
    const disk = this.disk(repo, wt);
    const out: { path: string; kind: "new" | "modified" | "deleted" }[] = [];
    for (const path of new Set([...head.keys(), ...index.keys(), ...disk.keys()])) {
      const h = head.get(path);
      const i = index.get(path);
      const d = disk.get(path);
      if (!h && !i) {
        if (d) out.push({ path, kind: "new" });
      } else if (!d) {
        out.push({ path, kind: "deleted" });
      } else if (!h) {
        out.push({ path, kind: "new" });
      } else if (!i || !i.equals(h) || !i.equals(d)) {
        out.push({ path, kind: "modified" });
      }
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  private treeId(tree: Tree): string {
    return sha1(
      [...tree]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([p, c]) => `${p}:${sha1(c)}`)
        .join("\n"),
    );
  }

  private checkout(wt: Worktree, tree: Tree): void {
    for (const [rel, content] of tree) {
      const full = join(wt.path, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }

  // ---- Git ---------------------------------------------------------------------------------

  async init(dir: string, branch: string): Promise<GitOutcome> {
    this.record("init", dir, branch);
    const fail = this.injected("init", dir);
    if (fail) return { ok: false, error: fail };
    this.createRepo(dir, { branch });
    return { ok: true };
  }

  async isRepository(cwd: string): Promise<boolean> {
    this.record("isRepository", cwd);
    if (this.ctx(cwd) !== undefined) return true;
    // Like the real git, which cannot start a process in a directory that is not there.
    if (!existsSync(cwd)) throw new GitError(`git rev-parse could not run: ${cwd} does not exist`);
    return false;
  }

  async topLevel(cwd: string): Promise<string | undefined> {
    this.record("topLevel", cwd);
    return this.ctx(cwd)?.wt.path;
  }

  async resolveCommit(cwd: string, ref: string): Promise<string | undefined> {
    this.record("resolveCommit", cwd, ref);
    const fail = this.injected("resolveCommit", cwd);
    if (fail) throw new GitError(fail);
    const c = this.ctx(cwd);
    return c ? this.resolve(c.repo, c.wt, ref) : undefined;
  }

  async rootCommits(cwd: string): Promise<string[]> {
    this.record("rootCommits", cwd);
    const c = this.ctx(cwd);
    const head = c && this.resolve(c.repo, c.wt, "HEAD");
    if (!c || head === undefined) return [];
    const roots = new Set<string>();
    const seen = new Set<string>();
    const stack = [head];
    while (stack.length) {
      const sha = stack.pop() as string;
      if (seen.has(sha)) continue;
      seen.add(sha);
      const parents = c.repo.commits.get(sha)?.parents ?? [];
      if (parents.length === 0) roots.add(sha);
      stack.push(...parents);
    }
    return [...roots].sort();
  }

  async isShallow(cwd: string): Promise<boolean> {
    this.record("isShallow", cwd);
    return this.ctx(cwd)?.repo.shallow ?? false;
  }

  async symbolicRef(cwd: string, ref: string): Promise<string | undefined> {
    this.record("symbolicRef", cwd, ref);
    return this.ctx(cwd)?.repo.symbolic.get(ref);
  }

  async remoteUrl(cwd: string, remote: string): Promise<string | undefined> {
    this.record("remoteUrl", cwd, remote);
    return this.ctx(cwd)?.repo.remotes.get(remote)?.url;
  }

  async fetch(cwd: string, remote: string, refspec: string): Promise<GitOutcome> {
    this.record("fetch", cwd, remote, refspec);
    const fail = this.injected("fetch", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    const r = c?.repo.remotes.get(remote);
    if (!c || !r)
      return { ok: false, error: `fatal: '${remote}' does not appear to be a git repository` };
    if (r.fetchError !== undefined || !r.reachable) {
      return { ok: false, error: r.fetchError ?? "fatal: could not read from remote repository" };
    }
    const match = /^\+?refs\/heads\/([^:]+):(.+)$/.exec(refspec);
    const sha = match ? r.heads.get(match[1] as string) : undefined;
    if (!match || sha === undefined) {
      return { ok: false, error: `fatal: couldn't find remote ref ${match?.[1] ?? refspec}` };
    }
    c.repo.refs.set(match[2] as string, sha);
    return { ok: true };
  }

  async gitPath(cwd: string, name: string): Promise<string | undefined> {
    this.record("gitPath", cwd, name);
    const c = this.ctx(cwd);
    return c ? join(c.repo.root, ".git", name) : undefined;
  }

  async lsRemoteHead(cwd: string, remote: string, branch: string): Promise<GitExit> {
    this.record("lsRemoteHead", cwd, remote, branch);
    const r = this.ctx(cwd)?.repo.remotes.get(remote);
    if (!r || !r.reachable) return { exitCode: 128, stderr: "fatal: unable to access remote" };
    const sha = r.heads.get(branch);
    return sha === undefined
      ? { exitCode: 2, stderr: "", stdout: "" }
      : { exitCode: 0, stderr: "", stdout: `${sha}\trefs/heads/${branch}\n` };
  }

  async push(cwd: string, remote: string, branch: string): Promise<GitOutcome> {
    this.record("push", cwd, remote, branch);
    const c = this.ctx(cwd);
    const r = c?.repo.remotes.get(remote);
    if (!c || !r)
      return { ok: false, error: `fatal: '${remote}' does not appear to be a git repository` };
    if (!r.reachable) return { ok: false, error: r.pushError ?? "fatal: unable to access remote" };
    if (r.pushError !== undefined) return { ok: false, error: r.pushError };
    const sha = c.repo.branchSha(branch);
    if (!sha) return { ok: false, error: `error: src refspec ${branch} does not match any` };
    // Like a push without force: creating the branch, pushing the same commit, or adding commits on
    // top of the remote's are accepted; anything else is refused and leaves the remote alone.
    const existing = r.heads.get(branch);
    if (existing !== undefined && existing !== sha && !this.reaches(c.repo, sha, existing)) {
      return {
        ok: false,
        error: ` ! [rejected]        ${branch} -> ${branch} (non-fast-forward)`,
      };
    }
    r.heads.set(branch, sha);
    return { ok: true };
  }

  /** True when `ancestor` is `from` or one of its ancestors in this repository's history. */
  private reaches(repo: FakeRepo, from: string, ancestor: string): boolean {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const sha = stack.pop() as string;
      if (sha === ancestor) return true;
      if (seen.has(sha)) continue;
      seen.add(sha);
      stack.push(...(repo.commits.get(sha)?.parents ?? []));
    }
    return false;
  }

  async isAncestor(cwd: string, ancestor: string, descendant: string): Promise<GitExit> {
    this.record("isAncestor", cwd, ancestor, descendant);
    const c = this.ctx(cwd);
    const a = c && this.resolve(c.repo, c.wt, ancestor);
    const d = c && this.resolve(c.repo, c.wt, descendant);
    if (!c || !a || !d) return { exitCode: 128, stderr: "fatal: Not a valid commit name" };
    const seen = new Set<string>();
    const stack = [d];
    while (stack.length) {
      const sha = stack.pop() as string;
      if (sha === a) return { exitCode: 0, stderr: "" };
      if (seen.has(sha)) continue;
      seen.add(sha);
      stack.push(...(c.repo.commits.get(sha)?.parents ?? []));
    }
    return { exitCode: 1, stderr: "" };
  }

  async worktreeAdd(
    cwd: string,
    input: { branch: string; path: string; startPoint: string },
  ): Promise<GitOutcome> {
    this.record("worktreeAdd", cwd, input);
    const fail = this.injected("worktreeAdd", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    const path = resolve(input.path);
    if (c.repo.refs.has(`refs/heads/${input.branch}`)) {
      return { ok: false, error: `fatal: a branch named '${input.branch}' already exists` };
    }
    if (existsSync(path) && readdirSync(path).length > 0) {
      return { ok: false, error: `fatal: '${path}' already exists` };
    }
    const sha = this.resolve(c.repo, c.wt, input.startPoint);
    if (!sha) return { ok: false, error: `fatal: invalid reference: ${input.startPoint}` };
    c.repo.refs.set(`refs/heads/${input.branch}`, sha);
    const wt: Worktree = { path, head: { branch: input.branch }, intent: new Set() };
    c.repo.worktrees.set(path, wt);
    mkdirSync(path, { recursive: true });
    this.checkout(wt, c.repo.commits.get(sha)?.tree ?? new Map());
    return { ok: true };
  }

  async worktreeRemove(cwd: string, path: string): Promise<GitOutcome> {
    this.record("worktreeRemove", cwd, path);
    const fail = this.injected("worktreeRemove", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    const at = resolve(path);
    if (!c || at === c.repo.root || !c.repo.worktrees.has(at)) {
      return { ok: false, error: `fatal: '${path}' is not a working tree` };
    }
    rmSync(at, { recursive: true, force: true });
    c.repo.worktrees.delete(at);
    return { ok: true };
  }

  async worktreePrune(cwd: string): Promise<void> {
    this.record("worktreePrune", cwd);
    const c = this.ctx(cwd);
    if (!c) return;
    for (const [path] of c.repo.worktrees) {
      if (path !== c.repo.root && !existsSync(path)) c.repo.worktrees.delete(path);
    }
  }

  async branchDelete(cwd: string, branch: string): Promise<GitOutcome> {
    this.record("branchDelete", cwd, branch);
    const fail = this.injected("branchDelete", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c || !c.repo.refs.has(`refs/heads/${branch}`)) {
      return { ok: false, error: `error: branch '${branch}' not found` };
    }
    for (const wt of c.repo.worktrees.values()) {
      if ("branch" in wt.head && wt.head.branch === branch) {
        return {
          ok: false,
          error: `error: cannot delete branch '${branch}' used by worktree at '${wt.path}'`,
        };
      }
    }
    c.repo.refs.delete(`refs/heads/${branch}`);
    return { ok: true };
  }

  async statusPaths(cwd: string): Promise<string[]> {
    this.record("statusPaths", cwd);
    const fail = this.injected("statusPaths", cwd);
    if (fail) throw new GitError(`git status failed: ${fail}`);
    const c = this.must(cwd, "status");
    return this.changes(c.repo, c.wt).map((x) => x.path);
  }

  async hashFiles(cwd: string, paths: readonly string[]): Promise<string[]> {
    this.record("hashFiles", cwd, paths);
    const fail = this.injected("hashFiles", cwd);
    if (fail) throw new GitError(`git hash-object failed: ${fail}`);
    const c = this.must(cwd, "hash-object");
    return paths.map((p) => {
      const full = join(c.wt.path, p);
      if (!existsSync(full)) throw new GitError(`git hash-object failed: could not open '${p}'`);
      return sha1(readFileSync(full));
    });
  }

  async diffNames(cwd: string, base: string, head?: string): Promise<string[]> {
    this.record("diffNames", cwd, base, head);
    const fail = this.injected("diffNames", cwd);
    if (fail) throw new GitError(`git diff failed: ${fail}`);
    const c = this.must(cwd, "diff");
    const a = this.diffBase(c.repo, c.wt, base);
    if (!a) throw new GitError(`git diff failed: bad revision '${base}'`);
    let b: Tree;
    if (head !== undefined) {
      const to = this.diffBase(c.repo, c.wt, head);
      if (!to) throw new GitError(`git diff failed: bad revision '${head}'`);
      b = to;
    } else {
      // The working tree against `base`: the paths the index tracks (or marked intent-to-add).
      const disk = this.disk(c.repo, c.wt);
      const index = this.indexTree(c.repo, c.wt);
      b = new Map();
      for (const [p, content] of disk) if (index.has(p) || c.wt.intent.has(p)) b.set(p, content);
    }
    const names = new Set<string>();
    for (const p of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(p);
      const y = b.get(p);
      if (!x || !y || !x.equals(y)) names.add(p);
    }
    return [...names].sort();
  }

  /** The tree a `diff` base names: a commit (or ref to one), or a tree `writeTree` wrote. */
  private diffBase(repo: FakeRepo, wt: Worktree, ref: string): Tree | undefined {
    const sha = this.resolve(repo, wt, ref);
    if (sha) return repo.commits.get(sha)?.tree ?? new Map();
    return this.namedTrees.get(ref) ?? this.committedTree(repo, ref);
  }

  async diffIndexNames(cwd: string, tree: string): Promise<string[]> {
    this.record("diffIndexNames", cwd, tree);
    const fail = this.injected("diffIndexNames", cwd);
    if (fail) throw new GitError(`git diff failed: ${fail}`);
    const c = this.must(cwd, "diff");
    const a = this.diffBase(c.repo, c.wt, tree);
    if (!a) throw new GitError(`git diff failed: bad revision '${tree}'`);
    const b = this.indexTree(c.repo, c.wt);
    const names = new Set<string>();
    for (const p of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(p);
      const y = b.get(p);
      if (!x || !y || !x.equals(y)) names.add(p);
    }
    return [...names].sort();
  }

  async untrackedFiles(cwd: string): Promise<string[]> {
    this.record("untrackedFiles", cwd);
    const fail = this.injected("untrackedFiles", cwd);
    if (fail) throw new GitError(`git ls-files failed: ${fail}`);
    const c = this.must(cwd, "ls-files");
    const index = this.indexTree(c.repo, c.wt);
    return [...this.disk(c.repo, c.wt).keys()]
      .filter((p) => !index.has(p) && !c.wt.intent.has(p))
      .sort();
  }

  async intentToAdd(cwd: string): Promise<GitOutcome> {
    this.record("intentToAdd", cwd);
    const fail = this.injected("intentToAdd", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    const index = this.indexTree(c.repo, c.wt);
    for (const x of this.changes(c.repo, c.wt)) {
      if (x.kind === "new" && !index.has(x.path)) c.wt.intent.add(x.path);
    }
    return { ok: true };
  }

  async diffHead(cwd: string, form: "patch" | "stat"): Promise<GitText> {
    this.record("diffHead", cwd, form);
    const fail = this.injected("diffHead", cwd);
    if (fail) return { ok: false, output: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, output: "fatal: not a git repository" };
    const head = this.headTree(c.repo, c.wt);
    const index = this.indexTree(c.repo, c.wt);
    const disk = this.disk(c.repo, c.wt);
    const lines: string[] = [];
    for (const x of this.changes(c.repo, c.wt)) {
      if (x.kind === "new" && !c.wt.intent.has(x.path) && !index.has(x.path)) continue;
      if (form === "stat") {
        lines.push(` ${x.path} | 1 +`);
        continue;
      }
      lines.push(`diff --git a/${x.path} b/${x.path}`);
      const before = head.get(x.path)?.toString("utf8").split("\n") ?? [];
      const after = disk.get(x.path)?.toString("utf8").split("\n") ?? [];
      for (const l of before) lines.push(`-${l}`);
      for (const l of after) lines.push(`+${l}`);
    }
    if (form === "stat" && lines.length > 0) lines.push(` ${lines.length} file(s) changed`);
    return { ok: true, output: lines.length > 0 ? `${lines.join("\n")}\n` : "" };
  }

  async resetHard(cwd: string): Promise<GitOutcome> {
    this.record("resetHard", cwd);
    const fail = this.injected("resetHard", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    // Tracked files go back to HEAD; an untracked file stays until `clean`.
    this.checkout(c.wt, this.headTree(c.repo, c.wt));
    delete c.wt.index;
    c.wt.intent.clear();
    return { ok: true };
  }

  async clean(cwd: string): Promise<GitOutcome> {
    this.record("clean", cwd);
    const fail = this.injected("clean", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    // Like `git clean`: a file the index does not track (or mark intent-to-add) is removed.
    const index = this.indexTree(c.repo, c.wt);
    for (const p of this.disk(c.repo, c.wt).keys()) {
      if (!index.has(p) && !c.wt.intent.has(p)) rmSync(join(c.wt.path, p), { force: true });
    }
    return { ok: true };
  }

  async restoreTree(cwd: string, tree: string): Promise<GitOutcome> {
    this.record("restoreTree", cwd, tree);
    const fail = this.injected("restoreTree", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    const target = this.namedTrees.get(tree) ?? this.committedTree(c.repo, tree);
    if (!target) return { ok: false, error: `fatal: failed to unpack tree object ${tree}` };
    // Like `read-tree --reset -u`: a tracked file the tree does not hold is removed; an untracked
    // one stays for `clean`.
    for (const p of this.indexTree(c.repo, c.wt).keys()) {
      if (!target.has(p)) rmSync(join(c.wt.path, p), { force: true });
    }
    this.checkout(c.wt, target);
    c.wt.index = new Map(target);
    c.wt.intent.clear();
    return { ok: true };
  }

  /**
   * Drops the written trees no pinned ref keeps, as `git gc` does to unreachable objects. Trees a
   * commit holds stay, as they stay reachable through the commit.
   */
  discardUnpinnedTrees(): void {
    const pinned = new Set<string>();
    for (const repo of this.repos.values()) for (const id of repo.pins.values()) pinned.add(id);
    for (const id of [...this.namedTrees.keys()]) {
      if (!pinned.has(id)) this.namedTrees.delete(id);
    }
  }

  /** The tree of a commit in `repo`, when `id` names one by its tree id. */
  private committedTree(repo: FakeRepo, id: string): Tree | undefined {
    for (const commit of repo.commits.values()) {
      if (this.treeId(commit.tree) === id) return commit.tree;
    }
    return undefined;
  }

  async pinTree(cwd: string, ref: string, tree: string): Promise<GitOutcome> {
    this.record("pinTree", cwd, ref, tree);
    const fail = this.injected("pinTree", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    // Like `update-ref`: a tree git does not have cannot be pinned.
    const known = this.namedTrees.has(tree) || this.committedTree(c.repo, tree) !== undefined;
    if (!known) {
      return {
        ok: false,
        error: `fatal: trying to write ref '${ref}' with nonexistent object ${tree}`,
      };
    }
    c.repo.pins.set(ref, tree);
    return { ok: true };
  }

  async unpinRef(cwd: string, ref: string): Promise<GitOutcome> {
    this.record("unpinRef", cwd, ref);
    const fail = this.injected("unpinRef", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    c.repo.pins.delete(ref);
    return { ok: true };
  }

  async readTree(cwd: string, ref: string, indexFile?: string): Promise<GitOutcome> {
    this.record("readTree", cwd, ref, indexFile);
    const fail = this.injected("readTree", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    const sha = c && this.resolve(c.repo, c.wt, ref);
    if (!c || !sha) return { ok: false, error: `fatal: failed to unpack tree object ${ref}` };
    const tree = new Map(c.repo.commits.get(sha)?.tree);
    if (indexFile === undefined) c.wt.index = tree;
    else this.indexes.set(indexFile, tree);
    return { ok: true };
  }

  async addAll(cwd: string, indexFile?: string): Promise<GitOutcome> {
    this.record("addAll", cwd, indexFile);
    const fail = this.injected("addAll", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    const tree = new Map(this.disk(c.repo, c.wt));
    if (indexFile === undefined) {
      c.wt.index = tree;
      c.wt.intent.clear();
    } else this.indexes.set(indexFile, tree);
    return { ok: true };
  }

  async writeTree(
    cwd: string,
    indexFile?: string,
  ): Promise<{ ok: true; tree: string } | { ok: false; error: string }> {
    this.record("writeTree", cwd, indexFile);
    const fail = this.injected("writeTree", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    const tree =
      indexFile === undefined
        ? (c.wt.index ?? this.headTree(c.repo, c.wt))
        : this.indexes.get(indexFile);
    if (!tree) return { ok: false, error: "error: index file missing" };
    const id = this.treeId(tree);
    this.namedTrees.set(id, new Map(tree));
    return { ok: true, tree: id };
  }

  async unstage(cwd: string, path: string): Promise<GitOutcome> {
    this.record("unstage", cwd, path);
    const fail = this.injected("unstage", cwd);
    if (fail) return { ok: false, error: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, error: "fatal: not a git repository" };
    const rel = posix(relative(c.wt.path, resolve(c.wt.path, path)));
    const head = this.headTree(c.repo, c.wt);
    const index = c.wt.index ?? new Map(head);
    if (head.has(rel)) index.set(rel, head.get(rel) as Buffer);
    else index.delete(rel);
    c.wt.index = index;
    c.wt.intent.delete(rel);
    return { ok: true };
  }

  async commit(cwd: string, input: CommitInput): Promise<CommitOutcome> {
    this.record("commit", cwd, input);
    const fail = this.injected("commit", cwd);
    if (fail) return { ok: false, timedOut: false, output: fail };
    const c = this.ctx(cwd);
    if (!c) return { ok: false, timedOut: false, output: "fatal: not a git repository" };
    const head = this.headTree(c.repo, c.wt);
    const staged = c.wt.index ?? head;
    if (this.treeId(staged) === this.treeId(head)) {
      return { ok: false, timedOut: false, output: "nothing to commit, working tree clean" };
    }
    const rejected = this.hook?.({ cwd, message: input.message, staged });
    if (rejected) {
      return { ok: false, timedOut: rejected.timedOut === true, output: rejected.output };
    }
    const parent = this.headSha(c.repo, c.wt);
    const commit = c.repo.makeCommit(staged, parent ? [parent] : [], input.message);
    if ("branch" in c.wt.head) c.repo.refs.set(`refs/heads/${c.wt.head.branch}`, commit.sha);
    else c.wt.head = { sha: commit.sha };
    c.wt.index = new Map(staged);
    c.wt.intent.clear();
    return { ok: true };
  }

  async lsTree(cwd: string, commit: string, path?: string): Promise<string[]> {
    this.record("lsTree", cwd, commit, path);
    const fail = this.injected("lsTree", cwd);
    if (fail) throw new GitError(`git ls-tree failed: ${fail}`);
    const c = this.must(cwd, "ls-tree");
    const sha = this.resolve(c.repo, c.wt, commit);
    const tree = sha ? c.repo.commits.get(sha)?.tree : undefined;
    if (!tree) throw new GitError(`git ls-tree failed: Not a valid object name ${commit}`);
    const all = [...tree.keys()].sort();
    if (path === undefined || path === "") return all;
    return all.filter((p) => p === path || p.startsWith(`${path}/`));
  }

  async showBlob(cwd: string, commit: string, path: string): Promise<Uint8Array> {
    this.record("showBlob", cwd, commit, path);
    const fail = this.injected("showBlob", cwd);
    if (fail) throw new GitError(`git show failed: ${fail}`);
    const c = this.must(cwd, "show");
    const sha = this.resolve(c.repo, c.wt, commit);
    const content = sha ? c.repo.commits.get(sha)?.tree.get(path) : undefined;
    if (!content)
      throw new GitError(`git show failed: path '${path}' does not exist in '${commit}'`);
    return new Uint8Array(content);
  }
}

function writeDisk(root: string, rel: string, content: Content): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** For tests that only need a method's classification. */
export const isOutcomeMethod = (method: string): boolean => OUTCOME_METHODS.has(method);
