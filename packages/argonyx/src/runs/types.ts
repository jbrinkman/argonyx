import type { ProjectSettings } from "../config/project-settings.js";
import type { ProjectRecord } from "../config/registry.js";
import type { UserSettings } from "../config/user-settings.js";
import type { RunOutcome as StoredOutcome } from "../db/types.js";
import type { CodeHost, Issue, IssueSource } from "../providers/types.js";

/** Everything the manager needs about one registered project. Nothing assumes a single project. */
export interface ProjectRuntime {
  record: ProjectRecord;
  repoPath: string;
  defaultBranch: string;
  issueSource: IssueSource;
  codeHost: CodeHost;
  userSettings: UserSettings;
  /** The default-branch settings snapshot (spec 08) and the commit it was read from. */
  projectSettings: { settings: ProjectSettings; commitSha: string };
  configRepoPath: string;
}

export interface Admission {
  issue: Issue;
  workflowName: string;
  routeRule: string;
  previousRunId?: string;
  resolvedBy?: "poll" | "readmission";
}

/** What `onSettled` reports: a terminal outcome, or `paused` when the run released its slot. */
export type SettledOutcome = StoredOutcome | "paused";
