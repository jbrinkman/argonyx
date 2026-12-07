import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";
import { FakeGit, type FakeRepo } from "./fake-git.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

export function write(repo: string, rel: string, content: string | Buffer): void {
  const full = join(repo, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

export interface TempFakeRepo {
  dir: string;
  base: string;
  git: FakeGit;
  repo: FakeRepo;
}

/** A FakeGit repository in a temporary directory with one commit holding `files`, `ignored/` ignored. */
export function tempRepo(files: Record<string, string> = { "a.txt": "a\n" }): TempFakeRepo {
  const dir = mkdtempSync(join(tmpdir(), "argonyx-fake-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const git = new FakeGit();
  const repo = git.createRepo(dir, { files, ignore: ["ignored/"] });
  return { dir, git, repo, base: repo.branchSha("main") as string };
}

/** What a person (or an accepted task) does: stage everything and commit. */
export async function commitAll(git: FakeGit, dir: string, message: string): Promise<void> {
  await git.addAll(dir);
  const r = await git.commit(dir, { message, timeoutMs: 1000 });
  if (!r.ok) throw new Error(r.output);
}

/** The first line of each commit message on `branch`, newest first. */
export function logSubjects(repo: FakeRepo, branch = "main"): string[] {
  const out: string[] = [];
  let sha = repo.branchSha(branch);
  while (sha) {
    const commit = repo.commits.get(sha);
    if (!commit) break;
    out.push(commit.message.split("\n")[0] ?? "");
    sha = commit.parents[0];
  }
  return out;
}

/** The paths the newest commit on `branch` changed against its parent. */
export function headChanges(repo: FakeRepo, branch = "main"): string[] {
  const commit = repo.commits.get(repo.branchSha(branch) ?? "");
  const parent = commit?.parents[0] ? repo.commits.get(commit.parents[0]) : undefined;
  if (!commit) return [];
  const names = new Set<string>();
  for (const [path, content] of commit.tree) {
    if (!parent?.tree.get(path)?.equals(content)) names.add(path);
  }
  for (const path of parent?.tree.keys() ?? []) if (!commit.tree.has(path)) names.add(path);
  return [...names].sort();
}
