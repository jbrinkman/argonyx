import { redact } from "../db/redact.js";
import type { EngineAction } from "../engine/registries.js";
import { loadPlan } from "../plan/handler.js";
import { withIntent } from "../runs/intents.js";
import { PR_KEY } from "./keys.js";
import { buildPrBody, type GateLine } from "./pr-body.js";
import { asStrings, executeStepsOf, planStepId, storedResult } from "./stored.js";
import type { ActionEnv } from "./types.js";
import { failure } from "./types.js";

const MAX_TITLE = 72;

/**
 * `<type>: <subject>`, a valid Conventional Commit, because the project squash-merges with the PR
 * title as the commit message. The subject is the issue title, trimmed, with its first letter
 * lowercased unless the second character is also uppercase (an acronym), no trailing period, and
 * the whole title cut at a word boundary to at most 72 characters.
 */
export function prTitle(commitType: string, issueTitle: string, issueKey: string): string {
  let subject = issueTitle.trim().replace(/[.\s]+$/, "");
  if (subject === "") subject = `update issue ${issueKey}`;
  const [first = "", second = ""] = subject;
  if (/\p{Lu}/u.test(first) && !/\p{Lu}/u.test(second)) {
    subject = first.toLowerCase() + subject.slice(1);
  }
  const prefix = `${commitType}: `;
  const room = MAX_TITLE - prefix.length;
  if (subject.length > room) {
    const at = subject.lastIndexOf(" ", room);
    subject = subject.slice(0, at > 0 ? at : room).replace(/[\s.,;:-]+$/, "");
    // Cutting can leave only punctuation, which the trim removes: use the fallback subject.
    if (subject === "") subject = `update issue ${issueKey}`.slice(0, room);
  }
  return `${prefix}${subject}`;
}

export function openPullRequestAction(env: ActionEnv): EngineAction {
  return {
    name: "open_pull_request",
    async run(ctx, deps, args) {
      const stepId = planStepId(ctx, args);
      const loaded = stepId === undefined ? undefined : loadPlan(deps.store, ctx.runId, stepId);
      if (stepId === undefined || loaded === undefined) return failure("no_plan");

      const planResult = storedResult(deps.store, ctx.runId, stepId);
      const commitType =
        typeof planResult?.commit_type === "string" ? planResult.commit_type : "chore";
      // Of the `execute_plan` steps for this plan, the latest one that ran has the result that counts.
      const executed = executeStepsOf(ctx, stepId)
        .map((id) => storedResult(deps.store, ctx.runId, id))
        .findLast((result) => result !== undefined);

      // The latest recorded result of each gate is the one the reader needs.
      const latest = new Map<string, GateLine>();
      for (const g of deps.store.exportRun(ctx.runId)?.gate_runs ?? []) {
        latest.set(g.name, {
          name: g.name,
          pass: g.exit_code === 0 && g.timed_out === 0 && g.worktree_unchanged === 1,
          durationMs: g.duration_ms,
        });
      }

      const title = prTitle(commitType, redact(ctx.input.title), ctx.input.issueKey);
      const body = buildPrBody({
        plan: loaded.plan,
        completed: new Set(asStrings(executed?.completed)),
        gates: [...latest.values()],
        closing: env.codeHost.closingReference(env.issueKey),
        runId: ctx.runId,
      });

      const outcome = await withIntent(deps.store, ctx.runId, PR_KEY, "pr", {
        probe: async () => {
          const found = await env.codeHost.findPullRequest(env.branch);
          return found ? { done: true, effectRef: found.url } : { done: false };
        },
        perform: async () => {
          const pr = await env.codeHost.openPullRequest({
            branch: env.branch,
            base: await env.codeHost.defaultBranch(),
            title,
            body,
          });
          return { effectRef: pr.url };
        },
      });
      return { ok: true, detail: { url: outcome.effectRef } };
    },
  };
}
