import type { Logger } from "../../logger.js";
import { withAiPrefix } from "../comment-prefix.js";
import { ProviderError } from "../errors.js";
import type { ExecFn } from "../registry.js";
import type {
  Comment,
  Issue,
  IssueSource,
  IssueState,
  IssueSummary,
  Marker,
  MarkerEvent,
  NewIssue,
  PreflightResult,
} from "../types.js";
import { MARKERS } from "../types.js";
import { ghError } from "./errors.js";
import { type GhContext, preflightRepo, runGh } from "./exec.js";
import { LABEL_STYLES, type LabelMap, resolveLabels } from "./labels.js";
import {
  fetchIssue,
  fetchIssueStates,
  fetchMarkerTimeline,
  isIssueNumber,
  listAdmittable,
  type RepoTarget,
} from "./queries.js";

export interface GithubIssueSourceOptions {
  exec: ExecFn;
  logger: Logger;
  owner: string;
  repo: string;
  labels?: Partial<Record<Marker, string>> | undefined;
}

/** A `gh edit` failure that means the label itself does not exist (not the issue). */
function isMissingLabel(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  if (lower.includes("could not resolve to an issue")) return false;
  return (
    /could not (add|remove) label/.test(lower) ||
    /label.*not found/.test(lower) ||
    /'[^']*' not found/.test(lower) ||
    lower.includes("could not resolve to a label")
  );
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function commentOfRest(value: unknown): Comment | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const node = value as { id?: unknown; body?: unknown; created_at?: unknown; user?: unknown };
  if (typeof node.id !== "number" && typeof node.id !== "string") return undefined;
  const login = str((node.user as { login?: unknown } | null | undefined)?.login);
  return {
    id: String(node.id),
    body: str(node.body),
    createdAt: str(node.created_at),
    ...(login === "" ? {} : { author: login }),
  };
}

function parseJson(operation: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError("transient", `${operation}: unexpected response from gh`);
  }
}

/** `IssueSource` over the `gh` CLI. Labels are the markers; SQLite remains the source of truth. */
export class GithubIssueSource implements IssueSource {
  readonly kind = "github";
  private readonly ctx: GhContext;
  private readonly owner: string;
  private readonly repo: string;
  private readonly labels: LabelMap;
  private readonly target: RepoTarget;
  private ensured: Promise<void> | undefined;

  constructor(options: GithubIssueSourceOptions) {
    this.ctx = { exec: options.exec, logger: options.logger };
    this.owner = options.owner;
    this.repo = options.repo;
    this.labels = resolveLabels(options.labels);
    this.target = { owner: this.owner, repo: this.repo, labels: this.labels };
  }

  private get slug(): string {
    return `${this.owner}/${this.repo}`;
  }

  /** Runs `gh` and throws a classified `ProviderError` for a non-zero exit. */
  private async gh(operation: string, args: readonly string[], stdin?: string): Promise<string> {
    const result = await runGh(this.ctx, args, stdin === undefined ? {} : { stdin });
    if (result.code !== 0)
      throw ghError(operation, { code: result.code, stderr: result.stderr, args });
    return result.stdout;
  }

  private requireKey(operation: string, key: string): void {
    if (!isIssueNumber(key))
      throw new ProviderError("not_found", `${operation}: the issue was not found`);
  }

  async preflight(): Promise<PreflightResult> {
    return preflightRepo(this.ctx, this.owner, this.repo);
  }

  listAdmittable(): Promise<readonly IssueSummary[]> {
    return listAdmittable(this.ctx, this.target);
  }

  getIssue(key: string): Promise<Issue | null> {
    return fetchIssue(this.ctx, this.target, key);
  }

  async getIssueStates(keys: readonly string[]): Promise<ReadonlyMap<string, IssueState>> {
    return fetchIssueStates(this.ctx, this.target, keys);
  }

  /** Creates or updates every marker label, once per instance; a failure is not remembered. */
  private ensureLabels(force = false): Promise<void> {
    if (this.ensured === undefined || force) {
      const attempt = (async () => {
        for (const marker of MARKERS) {
          const style = LABEL_STYLES[marker];
          await this.gh("setMarker", [
            "label",
            "create",
            this.labels[marker],
            "--repo",
            this.slug,
            "--color",
            style.color,
            "--description",
            style.description,
            "--force",
          ]);
        }
      })();
      this.ensured = attempt;
      attempt.catch(() => {
        if (this.ensured === attempt) this.ensured = undefined;
      });
    }
    return this.ensured;
  }

  async setMarker(key: string, marker: Marker): Promise<void> {
    this.requireKey("setMarker", key);
    await this.ensureLabels();
    const args = ["issue", "edit", key, "--repo", this.slug, "--add-label", this.labels[marker]];
    const first = await runGh(this.ctx, args);
    if (first.code === 0) return;
    if (!isMissingLabel(first.stderr)) {
      throw ghError("setMarker", { code: first.code, stderr: first.stderr, args });
    }
    await this.ensureLabels(true);
    await this.gh("setMarker", args);
  }

  async clearMarker(key: string, marker: Marker): Promise<void> {
    this.requireKey("clearMarker", key);
    const args = ["issue", "edit", key, "--repo", this.slug, "--remove-label", this.labels[marker]];
    const result = await runGh(this.ctx, args);
    if (result.code === 0 || isMissingLabel(result.stderr)) return;
    throw ghError("clearMarker", { code: result.code, stderr: result.stderr, args });
  }

  async postComment(key: string, body: string): Promise<Comment> {
    this.requireKey("postComment", key);
    const stdout = await this.gh(
      "postComment",
      ["api", `repos/${this.slug}/issues/${key}/comments`, "-X", "POST", "-F", "body=@-"],
      withAiPrefix(body),
    );
    const comment = commentOfRest(parseJson("postComment", stdout));
    if (comment === undefined)
      throw new ProviderError("transient", "postComment: unexpected response from gh");
    return comment;
  }

  async findComment(key: string, containing: string): Promise<Comment | null> {
    this.requireKey("findComment", key);
    const stdout = await this.gh("findComment", [
      "api",
      "--paginate",
      // A field makes `gh api` a POST unless the method is forced; 100 is the largest page.
      "-X",
      "GET",
      "-F",
      "per_page=100",
      `repos/${this.slug}/issues/${key}/comments`,
      "--jq",
      ".[]",
    ]);
    for (const line of stdout.split("\n")) {
      if (line.trim() === "") continue;
      const comment = commentOfRest(parseJson("findComment", line));
      if (comment?.body.includes(containing)) return comment;
    }
    return null;
  }

  async createIssue(input: NewIssue): Promise<{ key: string }> {
    // `-f` keeps the title a raw string; `-F` would read a value starting with "@" as a file.
    const args = [
      "api",
      `repos/${this.slug}/issues`,
      "-X",
      "POST",
      "-f",
      `title=${input.title}`,
      "-F",
      "body=@-",
    ];
    for (const label of input.labels ?? []) args.push("-f", `labels[]=${label}`);
    const stdout = await this.gh("createIssue", args, input.body);
    const number = (parseJson("createIssue", stdout) as { number?: unknown } | null)?.number;
    if (typeof number !== "number")
      throw new ProviderError("transient", "createIssue: unexpected response from gh");
    return { key: String(number) };
  }

  async updateBody(key: string, body: string): Promise<void> {
    this.requireKey("updateBody", key);
    const current = await this.getIssue(key);
    if (current === null)
      throw new ProviderError("not_found", "updateBody: the issue was not found");
    if (current.body === body) return;
    await this.gh(
      "updateBody",
      ["issue", "edit", key, "--repo", this.slug, "--body-file", "-"],
      body,
    );
  }

  markerEvents(key: string, since: string): Promise<readonly MarkerEvent[]> {
    return fetchMarkerTimeline(this.ctx, this.target, key, since);
  }
}
