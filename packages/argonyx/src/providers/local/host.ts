import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse, stringify } from "yaml";
import type { Logger } from "../../logger.js";
import { isProviderError, ProviderError } from "../errors.js";
import { errorCode } from "../file/atomic.js";
import { checkProviderDir } from "../file/dir.js";
import { splitFrontMatter } from "../file/format.js";
import type { ExecFn, ExecResult } from "../registry.js";
import type { CodeHost, PreflightResult, PullRequest } from "../types.js";

const GIT_TIMEOUT_MS = 30_000;
const FALLBACK_BRANCHES = ["main", "master"] as const;

export interface LocalCodeHostOptions {
  /** The project's checkout, inspected read-only through git. */
  repoPath: string;
  /** The provider directory; review records live in `<dir>/reviews`. */
  dir: string;
  exec: ExecFn;
  logger: Logger;
}

interface ReviewRecord {
  title: string;
  branch: string;
  base: string;
  tipSha: string;
}

/** Turns a branch name into a file-name-safe id. */
export function branchSlug(branch: string): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "branch" : slug;
}

/**
 * `CodeHost` with no pull request in the GitHub sense: "open PR" verifies the branch exists and
 * writes a Markdown review record in the provider's own storage, outside every repository.
 */
export class LocalCodeHost implements CodeHost {
  readonly kind = "local";
  readonly requiresPush = false;
  private readonly repoPath: string;
  private readonly dir: string;
  private readonly exec: ExecFn;

  constructor(options: LocalCodeHostOptions) {
    this.repoPath = options.repoPath;
    this.dir = options.dir;
    this.exec = options.exec;
  }

  async preflight(): Promise<PreflightResult> {
    const dirResult = await checkProviderDir(this.dir, this.repoPath);
    if (!dirResult.ok) return dirResult;
    try {
      const inside = await this.git(["rev-parse", "--git-dir"]);
      if (inside.code !== 0)
        return { ok: false, reason: `${this.repoPath} is not a git repository` };
      await this.defaultBranch();
    } catch (error) {
      return {
        ok: false,
        reason: isProviderError(error) ? error.message : "git is not usable for this project",
      };
    }
    return { ok: true };
  }

  async defaultBranch(): Promise<string> {
    const head = await this.git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    const name = head.stdout.trim();
    if (head.code === 0 && name !== "") return name.startsWith("origin/") ? name.slice(7) : name;
    for (const candidate of FALLBACK_BRANCHES) {
      const result = await this.git([
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${candidate}`,
      ]);
      if (result.code === 0) return candidate;
    }
    throw new ProviderError(
      "unavailable",
      "no default branch found (tried origin/HEAD, main, master)",
    );
  }

  async findPullRequest(branch: string): Promise<PullRequest | null> {
    const record = await this.readRecord(branchSlug(branch));
    if (!record || record.branch !== branch) return null;
    const ancestry = await this.git(["merge-base", "--is-ancestor", record.tipSha, record.base]);
    // Exit 0 is an ancestor and 1 is not; anything else (128) is a real git error.
    if (ancestry.code !== 0 && ancestry.code !== 1)
      throw new ProviderError(
        "unavailable",
        `could not determine the state of the review for "${branch}"`,
      );
    return {
      id: branchSlug(branch),
      url: this.recordUrl(branchSlug(branch)),
      branch,
      state: ancestry.code === 0 ? "merged" : "open",
    };
  }

  async openPullRequest(input: {
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequest> {
    const { branch, base } = input;
    if (branch === "" || branch.startsWith("-"))
      throw new ProviderError("invalid", `invalid branch name "${branch}"`);
    if (base === "" || base.startsWith("-"))
      throw new ProviderError("invalid", `invalid base branch "${base}"`);
    const tip = await this.git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    const tipSha = tip.stdout.trim();
    if (tip.code !== 0 || tipSha === "")
      throw new ProviderError("invalid", `branch "${branch}" does not exist in the checkout`);
    const baseRef = await this.git(["rev-parse", "--verify", "--quiet", `refs/heads/${base}`]);
    if (baseRef.code !== 0)
      throw new ProviderError("invalid", `base branch "${base}" does not exist in the checkout`);

    const id = branchSlug(branch);
    const front = stringify(
      { title: input.title, branch, base, tip_sha: tipSha, created_at: new Date().toISOString() },
      { lineWidth: 0 },
    );
    const text = `---\n${front}---\n${input.body}\n`;
    await mkdir(join(this.dir, "reviews"), { recursive: true });
    try {
      await writeFile(this.recordPath(id), text, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (errorCode(error) === "EEXIST")
        throw new ProviderError("invalid", `a review already exists for branch "${branch}"`);
      throw new ProviderError("unavailable", "could not write the review record", { cause: error });
    }
    return { id, url: this.recordUrl(id), branch, state: "open" };
  }

  closingReference(issueKey: string): string {
    return `Closes issue ${issueKey}`;
  }

  private recordPath(id: string): string {
    return join(this.dir, "reviews", `${id}.md`);
  }

  private recordUrl(id: string): string {
    return pathToFileURL(this.recordPath(id)).href;
  }

  private async readRecord(id: string): Promise<ReviewRecord | null> {
    let text: string;
    try {
      text = await readFile(this.recordPath(id), "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw new ProviderError("unavailable", "could not read the review record", { cause: error });
    }
    const split = splitFrontMatter(text);
    const fields = split ? (parse(split.frontMatter) as Record<string, unknown> | null) : null;
    if (
      !fields ||
      typeof fields.title !== "string" ||
      typeof fields.branch !== "string" ||
      typeof fields.base !== "string" ||
      typeof fields.tip_sha !== "string" ||
      !/^[0-9a-f]{40,64}$/.test(fields.tip_sha) ||
      fields.base === "" ||
      fields.base.startsWith("-")
    )
      throw new ProviderError("invalid", `review record ${id}.md is malformed`);
    return {
      title: fields.title,
      branch: fields.branch,
      base: fields.base,
      tipSha: fields.tip_sha,
    };
  }

  /** Runs git with an argument array and no shell, read-only, in the checkout. */
  private async git(args: readonly string[]): Promise<ExecResult> {
    try {
      return await this.exec("git", args, { cwd: this.repoPath, timeoutMs: GIT_TIMEOUT_MS });
    } catch (error) {
      throw new ProviderError("unavailable", "could not run git", { cause: error });
    }
  }
}
