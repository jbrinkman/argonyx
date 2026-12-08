import { redact } from "../db/redact.js";
import type { EngineAction } from "../engine/registries.js";
import { withIntent } from "../runs/intents.js";
import { PUSH_KEY } from "./keys.js";
import type { ActionEnv } from "./types.js";
import { ActionFailure, failure } from "./types.js";

const MAX_GIT_MESSAGE = 500;

/** The sha on the first line of `git ls-remote` output. */
function remoteSha(stdout: string | undefined): string | undefined {
  const first = (stdout ?? "").split(/\r?\n/)[0]?.split(/\s+/)[0];
  return first ? first : undefined;
}

/**
 * Pushes the run branch. It never commits: every change was committed by an accepted, checked
 * step (so every commit passed the project's hooks), so a dirty worktree is a failure. It never
 * forces, never overwrites a remote branch at another commit, and passes no credential (git's own
 * setup is used, with prompting off).
 */
export function commitAndPushAction(env: ActionEnv): EngineAction {
  return {
    name: "commit_and_push",
    async run(ctx, deps) {
      const cwd = ctx.worktreePath;
      const dirty = await env.git.statusPaths(cwd);
      if (dirty.length > 0) return failure("uncommitted_changes", { files: dirty });
      const head = await env.git.resolveCommit(cwd, "HEAD");
      if (head === undefined) return failure("no_head");
      const remote = env.remote ?? "origin";

      if (!env.codeHost.requiresPush) {
        await withIntent(deps.store, ctx.runId, PUSH_KEY, "push", {
          probe: async () => ({ done: true, effectRef: head }),
          perform: async () => ({ effectRef: head }),
        });
        return { ok: true, detail: { sha: head, pushed: false } };
      }

      let onRemote: string | undefined;
      try {
        const outcome = await withIntent(deps.store, ctx.runId, PUSH_KEY, "push", {
          probe: async () => {
            const found = await env.git.lsRemoteHead(cwd, remote, env.branch);
            onRemote = found.exitCode === 0 ? remoteSha(found.stdout) : undefined;
            return onRemote === head ? { done: true, effectRef: head } : { done: false };
          },
          perform: async () => {
            if (onRemote !== undefined) {
              throw new ActionFailure("branch_exists_diverged", {
                branch: env.branch,
                remote_sha: onRemote,
                local_sha: head,
              });
            }
            const pushed = await env.git.push(cwd, remote, env.branch);
            if (!pushed.ok) {
              throw new ActionFailure("push_failed", {
                message: redact(pushed.error).slice(0, MAX_GIT_MESSAGE),
              });
            }
            return { effectRef: head };
          },
        });
        return { ok: true, detail: { sha: head, pushed: outcome.status === "performed" } };
      } catch (error) {
        if (error instanceof ActionFailure) return failure(error.reason, error.extra);
        throw error;
      }
    },
  };
}
