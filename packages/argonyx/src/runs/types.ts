import type { LoadedLibrary } from "../config/library.js";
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
  /** The project settings as loaded when the watcher started (vibe-arg-18 D3). */
  projectSettings: { settings: ProjectSettings };
  /**
   * The user and project settings text as loaded at start. Every run stores it as a payload and
   * records its hash (vibe-arg-18 D10).
   */
  settingsRecord: string;
  /** The definitions loaded when the watcher started; every run of this watcher uses this set. */
  library: LoadedLibrary;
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
