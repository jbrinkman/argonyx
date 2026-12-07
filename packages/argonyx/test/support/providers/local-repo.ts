import { join } from "node:path";
import { FakeGit, type FakeRepo } from "../fake-git.js";
import { makeTempDir } from "./file-support.js";

export interface TempRepo {
  root: string;
  repo: string;
  dir: string;
  git: FakeGit;
  fake: FakeRepo;
}

/** A fake repository on `main` with one commit (its files on disk), and a provider directory beside it. */
export async function makeTempRepo(): Promise<TempRepo> {
  const root = await makeTempDir("argonyx-local-");
  const repo = join(root, "repo");
  const dir = join(root, "provider");
  const git = new FakeGit();
  const fake = git.createRepo(repo, { files: { "README.md": "hello\n" }, message: "init" });
  return { root, repo, dir, git, fake };
}

/** Creates a branch with one commit off the default branch, as a person would. */
export function makeBranchWithCommit(t: TempRepo, name: string): void {
  t.fake.commitOn(name, { [`${name.replaceAll("/", "-")}.txt`]: `${name}\n` }, `work on ${name}`);
}
