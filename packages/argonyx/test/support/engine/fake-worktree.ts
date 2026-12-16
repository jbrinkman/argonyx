import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { redact } from "../../../src/db/redact.js";
import type { CommitResult, EngineDeps } from "../../../src/engine/types.js";
import { validateCommitMessage } from "../../../src/gates/commit-message.js";
import type { WorktreeSnapshot } from "../../../src/gates/snapshot.js";
import type { Worktree } from "../../../src/plan/worktree.js";

/** Directories git would never list: the repository itself and the engine's worktrees. */
const DIFF_CAP = 1000;
const IGNORED = new Set([".git", ".argonyx/worktrees"]);

interface Commit {
  message: string;
  paths: string[];
}

interface State {
  /** The content of every committed file. */
  committed: Map<string, Buffer>;
  commits: Commit[];
}

const hash = (buf: Buffer): string => createHash("sha1").update(buf).digest("hex");

function scan(root: string, rel = ""): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (IGNORED.has(path)) continue;
    if (entry.isDirectory()) {
      for (const [p, b] of scan(root, path)) out.set(p, b);
    } else {
      out.set(path, readFileSync(join(root, path)));
    }
  }
  return out;
}

export interface FakeWorktree {
  /** The pieces the engine's dependencies take; spread into `deps`. */
  deps: Pick<EngineDeps, "worktree" | "snapshot" | "commitAccepted">;
  /** The messages of the commits made since the worktree was first touched, oldest first. */
  commits(path: string): string[];
  /** From now on git "cannot read" this worktree: its fingerprint is an error. */
  makeUnreadable(path: string): void;
  /** Every path any commit made since the first touch included, sorted. */
  committedPaths(path: string): string[];
  /** The restore pins held now, by run id, with the tree each one keeps reachable. */
  pins(): ReadonlyMap<string, string>;
  /** Every path that differs from the last commit, sorted. */
  dirty(path: string): string[];
  /**
   * Makes the next commits fail the way a rejecting git hook does: `reject` gets the paths about to
   * be committed and the message, and returns the feedback to refuse with, or undefined to allow.
   */
  onCommit(reject: (paths: string[], message: string | undefined) => string | undefined): void;
}

/**
 * An in-memory stand-in for git over a plain directory: the files on disk are the working copy and
 * the fake remembers what was "committed". The first call for a path takes its current content as
 * the baseline. No process is spawned and no repository exists.
 */
export function fakeWorktree(): FakeWorktree {
  const states = new Map<string, State>();
  const unreadable = new Set<string>();
  /** The content each fingerprint named, so `restore` can return to it. */
  const trees = new Map<string, Map<string, Buffer>>();
  const pinned = new Map<string, string>();
  let reject: Parameters<FakeWorktree["onCommit"]>[0] = () => undefined;

  const stateOf = (path: string): State => {
    let s = states.get(path);
    if (!s) {
      s = { committed: scan(path), commits: [] };
      states.set(path, s);
    }
    return s;
  };

  const changes = (path: string): { paths: string[]; now: Map<string, Buffer> } => {
    const s = stateOf(path);
    const now = scan(path);
    const paths = new Set<string>();
    for (const [p, b] of now) if (s.committed.get(p)?.equals(b) !== true) paths.add(p);
    for (const p of s.committed.keys()) if (!now.has(p)) paths.add(p);
    return { paths: [...paths].sort(), now };
  };

  const snapshot = async (path: string): Promise<WorktreeSnapshot> => {
    const s = stateOf(path);
    const { paths, now } = changes(path);
    const files: Record<string, string> = {};
    for (const p of paths) {
      const buf = now.get(p);
      files[p] = buf === undefined ? "deleted" : hash(buf);
    }
    return { head: `c${s.commits.length}`, files };
  };

  const worktree: Worktree = {
    async diffSinceCheckpoint(path) {
      const { paths, now } = changes(path);
      const text = redact(
        paths.map((p) => `--- ${p}\n${now.get(p)?.toString("utf8") ?? "(deleted)"}`).join("\n"),
      );
      // Like the real diff, long output is cut, so a test can check the integrity backstop.
      return text.length > DIFF_CAP ? `${text.slice(0, DIFF_CAP)}\n... (diff truncated)` : text;
    },
    async changeSummary(path) {
      const { paths } = changes(path);
      return paths.length === 0 ? "(no changes)" : paths.map((p) => ` ${p}`).join("\n");
    },
    async discardUncommitted(path) {
      const s = stateOf(path);
      const { now } = changes(path);
      for (const p of now.keys()) if (!s.committed.has(p)) rmSync(join(path, p), { force: true });
      for (const [p, b] of s.committed) {
        mkdirSync(dirname(join(path, p)), { recursive: true });
        writeFileSync(join(path, p), b);
      }
      return { ok: true };
    },
    async pin(_path, runId, tree) {
      if (!trees.has(tree)) return { ok: false, error: "unknown tree" };
      pinned.set(runId, tree);
      return { ok: true };
    },
    async unpin(_path, runId) {
      pinned.delete(runId);
      return { ok: true };
    },
    async unstage() {
      return { ok: true };
    },
    async fingerprint(path) {
      if (unreadable.has(path))
        return { ok: false, error: "git read-tree failed: not a git repository" };
      const s = stateOf(path);
      const { now } = changes(path);
      const lines = [...now].map(([p, b]) => `${p}:${hash(b)}`).sort();
      const tree = hash(Buffer.from(`c${s.commits.length}\n${lines.join("\n")}`));
      trees.set(tree, now);
      return { ok: true, tree };
    },
    async restore(path, tree) {
      const saved = trees.get(tree);
      if (!saved) return { ok: false, error: "unknown tree" };
      const { now } = changes(path);
      for (const p of now.keys()) if (!saved.has(p)) rmSync(join(path, p), { force: true });
      for (const [p, b] of saved) {
        mkdirSync(dirname(join(path, p)), { recursive: true });
        writeFileSync(join(path, p), b);
      }
      return { ok: true };
    },
    async changedSince(before, path) {
      const s = stateOf(path);
      const current = await snapshot(path);
      const out = new Set<string>();
      for (const k of new Set([...Object.keys(before.files), ...Object.keys(current.files)])) {
        if (before.files[k] !== current.files[k]) out.add(k);
      }
      const from = Number(before.head.slice(1));
      for (const c of s.commits.slice(from)) for (const p of c.paths) out.add(p);
      return [...out].sort();
    },
  };

  const commitAccepted = async (
    path: string,
    message: string | undefined,
  ): Promise<CommitResult> => {
    const s = stateOf(path);
    const { paths, now } = changes(path);
    if (paths.length === 0) return { ok: true, skipped: true };
    // The message rules are the real commit helper's contract (spec 10), and pure.
    if (message === undefined || message.trim() === "") {
      return { ok: false, reason: "no_message", feedback: "set commit_message in your result" };
    }
    const checked = validateCommitMessage(message);
    if (!checked.ok) return { ok: false, feedback: checked.findings.join("; ") };
    const feedback = reject(paths, message);
    if (feedback !== undefined) return { ok: false, feedback };
    s.committed = now;
    s.commits.push({ message: message ?? "", paths });
    return { ok: true, sha: `c${s.commits.length}` };
  };

  return {
    deps: { worktree, snapshot, commitAccepted },
    commits: (path) => stateOf(path).commits.map((c) => c.message),
    committedPaths: (path) => [...new Set(stateOf(path).commits.flatMap((c) => c.paths))].sort(),
    dirty: (path) => changes(path).paths,
    pins: () => pinned,
    makeUnreadable: (path) => void unreadable.add(path),
    onCommit(fn) {
      reject = fn;
    },
  };
}
