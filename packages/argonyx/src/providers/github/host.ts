import type { Logger } from "../../logger.js";
import { ProviderError } from "../errors.js";
import type { ExecFn } from "../registry.js";
import type { CodeHost, PreflightResult, PullRequest } from "../types.js";
import { ghError } from "./errors.js";
import { type GhContext, preflightRepo, runGh } from "./exec.js";

export interface GithubCodeHostOptions {
  exec: ExecFn;
  logger: Logger;
  owner: string;
  repo: string;
}

const PR_STATES: Record<string, PullRequest["state"]> = {
  OPEN: "open",
  MERGED: "merged",
  CLOSED: "closed",
};

function unexpected(operation: string): ProviderError {
  return new ProviderError("transient", `${operation}: unexpected response from gh`);
}

function parseJson(operation: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw unexpected(operation);
  }
}

/** `CodeHost` over the `gh` CLI. The branch must already be pushed. */
export class GithubCodeHost implements CodeHost {
  readonly kind = "github";
  readonly requiresPush = true;
  private readonly ctx: GhContext;
  private readonly owner: string;
  private readonly repo: string;

  constructor(options: GithubCodeHostOptions) {
    this.ctx = { exec: options.exec, logger: options.logger };
    this.owner = options.owner;
    this.repo = options.repo;
  }

  private get slug(): string {
    return `${this.owner}/${this.repo}`;
  }

  private async gh(operation: string, args: readonly string[], stdin?: string): Promise<string> {
    const result = await runGh(this.ctx, args, stdin === undefined ? {} : { stdin });
    if (result.code !== 0)
      throw ghError(operation, { code: result.code, stderr: result.stderr, args });
    return result.stdout;
  }

  preflight(): Promise<PreflightResult> {
    return preflightRepo(this.ctx, this.owner, this.repo);
  }

  async defaultBranch(): Promise<string> {
    const stdout = await this.gh("defaultBranch", [
      "repo",
      "view",
      this.slug,
      "--json",
      "defaultBranchRef",
      "--jq",
      ".defaultBranchRef.name",
    ]);
    const name = stdout.trim();
    if (name === "")
      throw new ProviderError("unavailable", "defaultBranch: the repository has no default branch");
    return name;
  }

  async findPullRequest(branch: string): Promise<PullRequest | null> {
    const stdout = await this.gh("findPullRequest", [
      "pr",
      "list",
      "--repo",
      this.slug,
      "--head",
      branch,
      "--state",
      "all",
      "--json",
      "number,url,state,headRefName",
      "--limit",
      "1",
    ]);
    const list = parseJson("findPullRequest", stdout);
    if (!Array.isArray(list)) throw unexpected("findPullRequest");
    const node = list[0] as
      | { number?: unknown; url?: unknown; state?: unknown; headRefName?: unknown }
      | undefined;
    if (node === undefined) return null;
    const state = typeof node.state === "string" ? PR_STATES[node.state] : undefined;
    if (typeof node.number !== "number" || typeof node.url !== "string" || state === undefined)
      throw unexpected("findPullRequest");
    return {
      id: String(node.number),
      url: node.url,
      branch: typeof node.headRefName === "string" ? node.headRefName : branch,
      state,
    };
  }

  async openPullRequest(input: {
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequest> {
    const existing = await this.findPullRequest(input.branch);
    if (existing?.state === "open") {
      throw new ProviderError(
        "invalid",
        `openPullRequest: an open pull request already exists for branch ${input.branch}`,
      );
    }
    const stdout = await this.gh(
      "openPullRequest",
      [
        "pr",
        "create",
        "--repo",
        this.slug,
        "--head",
        input.branch,
        "--base",
        input.base,
        "--title",
        input.title,
        "--body-file",
        "-",
      ],
      input.body,
    );
    const url = /https?:\/\/\S+\/pull\/(\d+)/.exec(stdout);
    const found = await this.findPullRequest(input.branch);
    if (found !== null) return found;
    if (!url?.[0] || !url[1]) throw unexpected("openPullRequest");
    return { id: url[1], url: url[0], branch: input.branch, state: "open" };
  }

  closingReference(issueKey: string): string {
    return `Closes #${issueKey}`;
  }
}
