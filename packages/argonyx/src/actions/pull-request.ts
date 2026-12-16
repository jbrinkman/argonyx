import { redact } from "../db/redact.js";
import type { EngineAction } from "../engine/registries.js";
import { loadPlan } from "../plan/handler.js";
import { isProviderError, isRetryable, ProviderError } from "../providers/errors.js";
import type { CodeHost, PullRequest } from "../providers/types.js";
import { withIntent } from "../runs/intents.js";
import { PR_KEY } from "./keys.js";
import { buildPrBody, type GateLine } from "./pr-body.js";
import { asStrings, executeStepsOf, fromStep, planStepId, storedResult } from "./stored.js";
import type { ActionEnv } from "./types.js";
import { ActionFailure, failure } from "./types.js";

const MAX_TITLE = 72;

/** A Conventional Commit header with a type from the project's list, an optional scope and `!`, and a non-blank subject. */
const TITLE_HEADER =
  /^(feat|fix|refactor|docs|test|perf|build|ci|chore)(\([^()\r\n]+\))?!?: \S(.*\S)?$/;

/** The title the `from` step (default `pr-title`) stored, when it is a valid title of at most 72 characters. */
function validStoredTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const title = redact(value);
  // NUL cannot be passed as a process argument, so such a title could never be delivered.
  return title.length <= MAX_TITLE && !title.includes("\0") && TITLE_HEADER.test(title)
    ? title
    : undefined;
}

/** The plan's risk rating, when the stored plan-step result holds exactly one of the three levels. */
function validStoredRisk(value: unknown): "low" | "medium" | "high" | undefined {
  return value === "low" || value === "medium" || value === "high" ? value : undefined;
}

/** Backoff before the second try, in ms; it doubles for each later try. Fixed, not a setting. */
const DELIVERY_BACKOFF_BASE_MS = 2000;
/** Upper bound on the backoff term, in ms. Fixed, not a setting. */
const DELIVERY_BACKOFF_CAP_MS = 60_000;

/** The backoff after try `attempt` (1-based) failed: 2 s, 4 s, 8 s, ... capped at 60 s. */
function backoffMs(attempt: number): number {
  return Math.min(DELIVERY_BACKOFF_CAP_MS, DELIVERY_BACKOFF_BASE_MS * 2 ** (attempt - 1));
}

/** The wait after a retryable failure. For `rate_limited` it is at least the provider's `retryAfterMs`. */
function waitMs(error: ProviderError, attempt: number): number {
  const backoff = backoffMs(attempt);
  if (error.kind === "rate_limited" && error.retryAfterMs !== undefined) {
    return Math.max(backoff, error.retryAfterMs);
  }
  return backoff;
}

/** The longest delay `setTimeout` honours; a longer one fires after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/** Waits `ms`, in timer-safe slices, and ends early when `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const wait = (left: number) => {
      timer = setTimeout(
        () => {
          if (left > MAX_TIMER_MS) return wait(left - MAX_TIMER_MS);
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        Math.min(left, MAX_TIMER_MS),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    wait(ms);
  });
}

/**
 * Opens the pull request, retrying `transient` and `rate_limited` failures up to `maxTries` total
 * tries. Any failure that ends the attempts keeps its kind and says the branch is pushed and names
 * it, so the work can be recovered. Before a retry it looks for a pull request an earlier try
 * created, because the failure can come after the creation. A cancel ends the wait and the retries.
 */
async function openPullRequestWithRetry(
  codeHost: CodeHost,
  maxTries: number,
  branch: string,
  input: { branch: string; base: string; title: string; body: string },
  signal: AbortSignal,
): Promise<PullRequest> {
  for (let attempt = 1; ; attempt++) {
    if (attempt > 1) {
      const existing = await codeHost.findPullRequest(branch).catch(() => null);
      if (existing?.state === "open") return existing;
    }
    try {
      return await codeHost.openPullRequest(input);
    } catch (error) {
      if (!isProviderError(error)) throw error;
      if (!isRetryable(error) || attempt >= maxTries) {
        throw new ProviderError(
          error.kind,
          `${error.message}. Pull-request delivery could not be confirmed. The branch ${branch} is pushed, so the completed work is on the remote.`,
          { cause: error },
        );
      }
      await sleep(waitMs(error, attempt), signal);
      if (signal.aborted) throw new ActionFailure("cancelled");
    }
  }
}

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
      // The body's plan is the `plan` argument, else the workflow's first plan step; `from` is the title step.
      const stepId = planStepId(ctx, { from: args.plan });
      const loaded = stepId === undefined ? undefined : loadPlan(deps.store, ctx.runId, stepId);
      if (stepId === undefined || loaded === undefined) return failure("no_plan");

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

      // The title is the validator's result (the `from` step, default `pr-title`), or the fallback.
      const titleResult = storedResult(deps.store, ctx.runId, fromStep(args, "pr-title"));
      const title =
        validStoredTitle(titleResult?.title) ??
        prTitle("chore", redact(ctx.input.title), ctx.input.issueKey);
      // The risk is the architect's rating stored on the plan step; an absent or unknown value is omitted.
      const risk = validStoredRisk(storedResult(deps.store, ctx.runId, stepId)?.risk);
      const body = buildPrBody({
        plan: loaded.plan,
        completed: new Set(asStrings(executed?.completed)),
        gates: [...latest.values()],
        closing: env.codeHost.closingReference(env.issueKey),
        runId: ctx.runId,
        ...(risk === undefined ? {} : { risk }),
      });

      const outcome = await withIntent(deps.store, ctx.runId, PR_KEY, "pr", {
        probe: async () => {
          const found = await env.codeHost.findPullRequest(env.branch);
          return found ? { done: true, effectRef: found.url } : { done: false };
        },
        perform: async () => {
          const pr = await openPullRequestWithRetry(
            env.codeHost,
            deps.limits.max_delivery_attempts.value,
            env.branch,
            {
              branch: env.branch,
              base: await env.codeHost.defaultBranch(),
              title,
              body,
            },
            ctx.signal,
          );
          return { effectRef: pr.url };
        },
      }).catch((error: unknown) => {
        if (error instanceof ActionFailure) return error;
        throw error;
      });
      if (outcome instanceof ActionFailure) return failure(outcome.reason, outcome.extra);
      return { ok: true, detail: { url: outcome.effectRef } };
    },
  };
}
