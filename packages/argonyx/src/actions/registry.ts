import type { ActionRegistry, EngineAction } from "../engine/registries.js";
import { postCommentAction } from "./comments.js";
import { createIssuesAction } from "./create-issues.js";
import { clearMarkerAction, setMarkerAction } from "./markers.js";
import { openPullRequestAction } from "./pull-request.js";
import { commitAndPushAction } from "./push.js";
import type { ActionEnv } from "./types.js";
import { updateIssueAction } from "./update-issue.js";

const BUILDERS: Record<string, (env: ActionEnv) => EngineAction> = {
  set_marker: setMarkerAction,
  clear_marker: clearMarkerAction,
  post_comment: postCommentAction,
  commit_and_push: commitAndPushAction,
  open_pull_request: openPullRequestAction,
  create_issues: createIssuesAction,
  update_issue: updateIssueAction,
};

/** The action names this registry resolves; a test asserts they equal spec 04's `KNOWN_ACTIONS`. */
export const KNOWN_ACTIONS: ReadonlySet<string> = new Set(Object.keys(BUILDERS));

/**
 * The delivery actions bound to one run's project: its tracker, code host, git and branch. The
 * manager builds one per run, so nothing here is shared between projects.
 */
export function createActionRegistry(env: ActionEnv): ActionRegistry {
  return {
    resolve(name) {
      return Object.hasOwn(BUILDERS, name) ? BUILDERS[name]?.(env) : undefined;
    },
  };
}
