/** Abstract marker vocabulary. The engine speaks only in these; providers map them to their own mechanism. */
export type Marker = "trigger" | "running" | "needs-human" | "failed" | "done";

export const MARKERS: readonly Marker[] = ["trigger", "running", "needs-human", "failed", "done"];

/** Provider-neutral attributes, matchable by routing rules. */
export interface Attributes {
  labels: readonly string[];
  type?: string;
}

export interface IssueSummary {
  /** The provider's issue identifier, always a string ("26"). */
  key: string;
  title: string;
  /** ISO-8601. */
  updatedAt: string;
  markers: ReadonlySet<Marker>;
  attributes: Attributes;
}

export interface Comment {
  id: string;
  body: string;
  createdAt: string;
  author?: string;
}

export interface Issue extends IssueSummary {
  body: string;
  state: "open" | "closed";
  createdAt: string;
  /** When the trigger marker was set, if the provider can say. */
  triggerAppliedAt?: string;
  /** The person who opened the issue, when the provider can say. Comments are read only from them. */
  author?: string;
  comments: readonly Comment[];
}

export type IssueState = "open" | "closed" | "missing";

export interface MarkerEvent {
  marker: Marker;
  change: "added" | "removed";
  at: string;
  actor?: string;
}

/** Created without any marker. */
export interface NewIssue {
  title: string;
  body: string;
  labels?: readonly string[];
}

/** `reason` is human-readable and never contains secrets. */
export interface PreflightResult {
  ok: boolean;
  reason?: string;
}

export interface IssueSource {
  readonly kind: string;
  preflight(): Promise<PreflightResult>;
  /** Open issues with `trigger`, plus open issues with `needs-human`. */
  listAdmittable(): Promise<readonly IssueSummary[]>;
  /** Fresh read; `null` when the issue does not exist. */
  getIssue(key: string): Promise<Issue | null>;
  /** Batched. A missing issue is `"missing"`. */
  getIssueStates(keys: readonly string[]): Promise<ReadonlyMap<string, IssueState>>;
  /** Idempotent. */
  setMarker(key: string, marker: Marker): Promise<void>;
  /** Idempotent. */
  clearMarker(key: string, marker: Marker): Promise<void>;
  postComment(key: string, body: string): Promise<Comment>;
  /** First comment whose body contains the text. */
  findComment(key: string, containing: string): Promise<Comment | null>;
  createIssue(input: NewIssue): Promise<{ key: string }>;
  /** Replaces the body only; markers, labels, and comments are untouched. Idempotent. */
  updateBody(key: string, body: string): Promise<void>;
  /** Events after `since`, oldest first. */
  markerEvents(key: string, since: string): Promise<readonly MarkerEvent[]>;
}

export interface PullRequest {
  id: string;
  url: string;
  branch: string;
  state: "open" | "merged" | "closed";
}

export interface CodeHost {
  readonly kind: string;
  /** True when the branch must be pushed to a remote first. */
  readonly requiresPush: boolean;
  preflight(): Promise<PreflightResult>;
  defaultBranch(): Promise<string>;
  findPullRequest(branch: string): Promise<PullRequest | null>;
  openPullRequest(input: {
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequest>;
  /** Text for a PR body that closes the issue, e.g. "Closes #26". */
  closingReference(issueKey: string): string;
}
