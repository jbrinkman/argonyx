/**
 * TEST FIXTURE ONLY. This is not a provider and not an implementation of `IssueSource` or
 * `CodeHost` for the interface-count rule in AGENTS.md ("a test double does not count as a
 * concrete implementation"). It exists to prove the shared contract suites pass a correct
 * implementation and fail broken ones. The real implementations are the file provider (spec 06)
 * and the gh provider (spec 07).
 */
import { withAiPrefix } from "../../../src/providers/comment-prefix.js";
import { ProviderError, type ProviderErrorKind } from "../../../src/providers/errors.js";
import type {
  CodeHost,
  Comment,
  Issue,
  IssueSource,
  IssueState,
  IssueSummary,
  Marker,
  MarkerEvent,
  NewIssue,
  PreflightResult,
  PullRequest,
} from "../../../src/providers/types.js";
import type { CodeHostFixture } from "./code-host-contract.js";
import type { IssueSourceFixture } from "./issue-source-contract.js";

export type IssueSourceFlaw =
  | "setMarkerNotIdempotent"
  | "listAdmittableIncludesClosed"
  | "listAdmittableIncludesPlain"
  | "getIssueThrowsWhenMissing"
  | "getIssueStatesMissingAsClosed"
  | "clearMarkerClearsAll"
  | "findCommentReturnsLast"
  | "findCommentNeverNull"
  | "updateBodyClearsMarkers"
  | "updateBodyTouchesWhenSame"
  | "updateBodyKeepsUpdatedAt"
  | "createIssueAddsTrigger"
  | "commentsReversed"
  | "markerEventsIgnoreSince"
  | "markerEventsNewestFirst"
  | "failNextSticky"
  | "missingIssueSilent"
  | "preflightAlwaysOk"
  | "postCommentNotStored";

export type CodeHostFlaw =
  | "findPullRequestAlwaysNull"
  | "duplicatePullRequestAllowed"
  | "closingReferenceWithoutKey"
  | "defaultBranchEmpty"
  | "branchMismatch"
  | "preflightAlwaysOk"
  | "failNextSticky";

interface StoredIssue {
  key: string;
  title: string;
  body: string;
  labels: string[];
  markers: Set<Marker>;
  state: "open" | "closed";
  createdAt: string;
  updatedAt: string;
  comments: Comment[];
  events: MarkerEvent[];
  author?: string;
}

class FailureInjector {
  private next: ProviderErrorKind | undefined;
  private readonly sticky: boolean;
  constructor(sticky: boolean) {
    this.sticky = sticky;
  }
  set(kind: ProviderErrorKind): void {
    this.next = kind;
  }
  take(): ProviderErrorKind | undefined {
    const kind = this.next;
    if (!this.sticky) this.next = undefined;
    return kind;
  }
}

class Clock {
  private last = 0;
  now(): string {
    this.last = Math.max(Date.now(), this.last + 1);
    return new Date(this.last).toISOString();
  }
}

export class MemoryIssueSource implements IssueSource {
  readonly kind = "memory";
  readonly issues = new Map<string, StoredIssue>();
  private counter = 0;
  private readonly flaws: ReadonlySet<IssueSourceFlaw>;
  private readonly clock: Clock;
  private readonly failures: FailureInjector;
  constructor(flaws: ReadonlySet<IssueSourceFlaw>, clock: Clock, failures: FailureInjector) {
    this.flaws = flaws;
    this.clock = clock;
    this.failures = failures;
  }

  private guard(): void {
    const kind = this.failures.take();
    if (kind) throw new ProviderError(kind, `injected ${kind} failure`);
  }

  private require(key: string): StoredIssue {
    const issue = this.issues.get(key);
    if (!issue) throw new ProviderError("not_found", `issue ${key} not found`);
    return issue;
  }

  /** Human-side and source-side marker changes share this so events are recorded. */
  applyMarker(issue: StoredIssue, marker: Marker, on: boolean, actor?: string): void {
    if (issue.markers.has(marker) === on) return;
    const at = this.clock.now();
    if (on) issue.markers.add(marker);
    else issue.markers.delete(marker);
    issue.events.push({
      marker,
      change: on ? "added" : "removed",
      at,
      ...(actor ? { actor } : {}),
    });
    issue.updatedAt = at;
  }

  addIssue(i: {
    title: string;
    body: string;
    labels?: readonly string[];
    markers?: Marker[];
    author?: string;
  }): string {
    const key = String(++this.counter);
    const at = this.clock.now();
    const issue: StoredIssue = {
      key,
      title: i.title,
      body: i.body,
      labels: [...(i.labels ?? [])],
      markers: new Set(),
      state: "open",
      createdAt: at,
      updatedAt: at,
      comments: [],
      events: [],
      ...(i.author === undefined ? {} : { author: i.author }),
    };
    this.issues.set(key, issue);
    for (const m of i.markers ?? []) this.applyMarker(issue, m, true, "human");
    return key;
  }

  addComment(key: string, body: string, author?: string): Comment {
    const issue = this.require(key);
    const at = this.clock.now();
    const comment: Comment = {
      id: `c${issue.comments.length + 1}`,
      body,
      createdAt: at,
      ...(author ? { author } : {}),
    };
    issue.comments.push(comment);
    issue.updatedAt = at;
    return comment;
  }

  close(key: string): void {
    const issue = this.require(key);
    issue.state = "closed";
    issue.updatedAt = this.clock.now();
  }

  private summary(i: StoredIssue): IssueSummary {
    return {
      key: i.key,
      title: i.title,
      updatedAt: i.updatedAt,
      markers: new Set(i.markers),
      attributes: { labels: [...i.labels] },
    };
  }

  async preflight(): Promise<PreflightResult> {
    const kind = this.failures.take();
    if (kind && !this.flaws.has("preflightAlwaysOk"))
      return { ok: false, reason: `memory source unavailable (${kind})` };
    return { ok: true };
  }

  async listAdmittable(): Promise<readonly IssueSummary[]> {
    this.guard();
    const includeClosed = this.flaws.has("listAdmittableIncludesClosed");
    const includePlain = this.flaws.has("listAdmittableIncludesPlain");
    return [...this.issues.values()]
      .filter((i) => includeClosed || i.state === "open")
      .filter((i) => includePlain || i.markers.has("trigger") || i.markers.has("needs-human"))
      .map((i) => this.summary(i));
  }

  async getIssue(key: string): Promise<Issue | null> {
    this.guard();
    const i = this.issues.get(key);
    if (!i) {
      if (this.flaws.has("getIssueThrowsWhenMissing"))
        throw new ProviderError("not_found", `issue ${key} not found`);
      return null;
    }
    const comments = this.flaws.has("commentsReversed")
      ? [...i.comments].reverse()
      : [...i.comments];
    return {
      ...this.summary(i),
      body: i.body,
      state: i.state,
      createdAt: i.createdAt,
      comments,
      ...(i.author === undefined ? {} : { author: i.author }),
    };
  }

  async getIssueStates(keys: readonly string[]): Promise<ReadonlyMap<string, IssueState>> {
    this.guard();
    const out = new Map<string, IssueState>();
    for (const key of keys) {
      const i = this.issues.get(key);
      out.set(
        key,
        i ? i.state : this.flaws.has("getIssueStatesMissingAsClosed") ? "closed" : "missing",
      );
    }
    return out;
  }

  private requireOrSilent(key: string): StoredIssue | undefined {
    if (this.flaws.has("missingIssueSilent") && !this.issues.has(key)) return undefined;
    return this.require(key);
  }

  async setMarker(key: string, marker: Marker): Promise<void> {
    this.guard();
    const issue = this.requireOrSilent(key);
    if (!issue) return;
    if (this.flaws.has("setMarkerNotIdempotent") && issue.markers.has(marker))
      throw new ProviderError("invalid", `marker ${marker} already set`);
    this.applyMarker(issue, marker, true);
  }

  async clearMarker(key: string, marker: Marker): Promise<void> {
    this.guard();
    const issue = this.requireOrSilent(key);
    if (!issue) return;
    if (this.flaws.has("clearMarkerClearsAll")) {
      for (const m of [...issue.markers]) this.applyMarker(issue, m, false);
      return;
    }
    this.applyMarker(issue, marker, false);
  }

  async postComment(key: string, body: string): Promise<Comment> {
    this.guard();
    const issue = this.requireOrSilent(key);
    // Like every provider, the fixture adds the AI prefix to the first line of a posted comment.
    const prefixed = withAiPrefix(body);
    if (!issue) return { id: "none", body: prefixed, createdAt: this.clock.now() };
    if (this.flaws.has("postCommentNotStored"))
      return { id: "ghost", body: prefixed, createdAt: this.clock.now() };
    return this.addComment(key, prefixed, "argonyx");
  }

  async findComment(key: string, containing: string): Promise<Comment | null> {
    this.guard();
    const issue = this.requireOrSilent(key);
    const comments = issue?.comments ?? [];
    const matches = comments.filter((c) => c.body.includes(containing));
    if (this.flaws.has("findCommentNeverNull") && matches.length === 0) return comments[0] ?? null;
    if (this.flaws.has("findCommentReturnsLast")) return matches[matches.length - 1] ?? null;
    return matches[0] ?? null;
  }

  async createIssue(input: NewIssue): Promise<{ key: string }> {
    this.guard();
    const key = this.addIssue({
      title: input.title,
      body: input.body,
      ...(input.labels ? { labels: input.labels } : {}),
    });
    if (this.flaws.has("createIssueAddsTrigger"))
      this.applyMarker(this.require(key), "trigger", true);
    return { key };
  }

  async updateBody(key: string, body: string): Promise<void> {
    this.guard();
    const issue = this.requireOrSilent(key);
    if (!issue) return;
    if (issue.body === body && !this.flaws.has("updateBodyTouchesWhenSame")) return;
    issue.body = body;
    if (!this.flaws.has("updateBodyKeepsUpdatedAt")) issue.updatedAt = this.clock.now();
    if (this.flaws.has("updateBodyClearsMarkers")) issue.markers.clear();
  }

  async markerEvents(key: string, since: string): Promise<readonly MarkerEvent[]> {
    this.guard();
    const issue = this.requireOrSilent(key);
    const events = (issue?.events ?? []).filter(
      (e) => this.flaws.has("markerEventsIgnoreSince") || Date.parse(e.at) > Date.parse(since),
    );
    return this.flaws.has("markerEventsNewestFirst") ? [...events].reverse() : events;
  }
}

export function createMemoryIssueSourceFixture(
  flaws: readonly IssueSourceFlaw[] = [],
): IssueSourceFixture {
  const set = new Set(flaws);
  const failures = new FailureInjector(set.has("failNextSticky"));
  const source = new MemoryIssueSource(set, new Clock(), failures);
  return {
    source,
    human: {
      createIssue: async (i) => source.addIssue(i),
      addMarker: async (key, m) => {
        source.applyMarker(source.issues.get(key) as StoredIssue, m, true, "human");
      },
      removeMarker: async (key, m) => {
        source.applyMarker(source.issues.get(key) as StoredIssue, m, false, "human");
      },
      close: async (key) => source.close(key),
      comment: async (key, body, author) => {
        source.addComment(key, body, author);
      },
    },
    failNext: (kind) => failures.set(kind),
    advanceTime: () => new Promise((resolve) => setTimeout(resolve, 15)),
    teardown: async () => {},
  };
}

export class MemoryCodeHost implements CodeHost {
  readonly kind = "memory";
  readonly requiresPush = false;
  readonly branches = new Set<string>();
  private readonly prs = new Map<string, PullRequest>();
  private readonly flaws: ReadonlySet<CodeHostFlaw>;
  private readonly failures: FailureInjector;
  constructor(flaws: ReadonlySet<CodeHostFlaw>, failures: FailureInjector) {
    this.flaws = flaws;
    this.failures = failures;
  }

  private guard(): void {
    const kind = this.failures.take();
    if (kind) throw new ProviderError(kind, `injected ${kind} failure`);
  }

  async preflight(): Promise<PreflightResult> {
    const kind = this.failures.take();
    if (kind && !this.flaws.has("preflightAlwaysOk"))
      return { ok: false, reason: `memory host unavailable (${kind})` };
    return { ok: true };
  }

  async defaultBranch(): Promise<string> {
    this.guard();
    return this.flaws.has("defaultBranchEmpty") ? "" : "main";
  }

  async findPullRequest(branch: string): Promise<PullRequest | null> {
    this.guard();
    if (this.flaws.has("findPullRequestAlwaysNull")) return null;
    return this.prs.get(branch) ?? null;
  }

  async openPullRequest(input: {
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequest> {
    this.guard();
    if (!this.branches.has(input.branch))
      throw new ProviderError("invalid", `branch ${input.branch} does not exist`);
    if (this.prs.has(input.branch) && !this.flaws.has("duplicatePullRequestAllowed"))
      throw new ProviderError("invalid", `a pull request for ${input.branch} already exists`);
    const id = String(this.prs.size + 1);
    const pr: PullRequest = {
      id,
      url: `memory://pull/${id}`,
      branch: this.flaws.has("branchMismatch") ? `${input.branch}-x` : input.branch,
      state: "open",
    };
    this.prs.set(input.branch, pr);
    return pr;
  }

  closingReference(issueKey: string): string {
    return this.flaws.has("closingReferenceWithoutKey")
      ? "Closes the issue"
      : `Closes #${issueKey}`;
  }
}

export function createMemoryCodeHostFixture(flaws: readonly CodeHostFlaw[] = []): CodeHostFixture {
  const set = new Set(flaws);
  const failures = new FailureInjector(set.has("failNextSticky"));
  const host = new MemoryCodeHost(set, failures);
  return {
    host,
    human: {
      makeBranchWithCommit: async (name) => {
        host.branches.add(name);
      },
    },
    failNext: (kind) => failures.set(kind),
    teardown: async () => {},
  };
}
