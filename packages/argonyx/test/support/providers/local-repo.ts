import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git, makeTempDir } from "./file-support.js";

export interface TempRepo {
  root: string;
  repo: string;
  dir: string;
}

/** A temporary git repository on `main` with one commit, and a provider directory beside it. */
export async function makeTempRepo(): Promise<TempRepo> {
  const root = await makeTempDir("argonyx-local-");
  const repo = join(root, "repo");
  const dir = join(root, "provider");
  await mkdir(repo);
  await git(repo, "init", "-b", "main");
  await writeFile(join(repo, "README.md"), "hello\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-m", "init");
  return { root, repo, dir };
}

/** Creates a branch with one commit, then returns to main, as a person would. */
export async function makeBranchWithCommit(repo: string, name: string): Promise<void> {
  await git(repo, "checkout", "-b", name);
  await writeFile(join(repo, `${name.replaceAll("/", "-")}.txt`), `${name}\n`);
  await git(repo, "add", "-A");
  await git(repo, "commit", "-m", `work on ${name}`);
  await git(repo, "checkout", "main");
}
