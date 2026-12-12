import type { ActionOutcome, EngineAction } from "../engine/registries.js";
import type { EngineDeps, RunContext } from "../engine/types.js";
import { loadPlan } from "../plan/handler.js";
import { commentKey, originLabel, postCommentIntent } from "../runs/projection.js";
import { bodyTitle } from "./create-issues.js";
import { contentCommentKey, followUpKey, hash12 } from "./keys.js";
import { asStrings, fromStep, planStepId, storedResult } from "./stored.js";
import type { ActionEnv } from "./types.js";
import { failure } from "./types.js";

/**
 * The kinds a workflow may post. `original_issue` is written only by `update_issue` and `pause`
 * only by the run manager, so a workflow cannot post either.
 */
export const WORKFLOW_COMMENT_KINDS = [
  "plan_summary",
  "pull_request",
  "follow_ups",
  "intake_questions",
  "failure",
  "text",
] as const;

export const INTAKE_INTRO =
  "The issue is missing information needed to standardize it. Answer each question in a comment (or add the details to the issue), then remove the needs-human label.";

export const ORIGINAL_ISSUE_INTRO =
  "Original issue text, preserved by Argonyx before standardizing the issue:";

export const numbered = (items: readonly string[]): string =>
  items.map((q, i) => `${i + 1}. ${q}`).join("\n");

/**
 * The original issue text in a fenced block whose fence is longer than any run of backticks or
 * tildes inside the text, so the text renders verbatim and cannot close the block early.
 */
export function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`{3,}|~{3,}/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text.replace(/\n$/, "")}\n${fence}`;
}

type Built = { key: string; body: string } | ActionOutcome;
const isBuilt = (b: Built): b is { key: string; body: string } => "key" in b;

function planSummary(ctx: RunContext, deps: EngineDeps, args: Record<string, unknown>): Built {
  const stepId = planStepId(ctx, args);
  if (stepId === undefined) return failure("no_plan_step");
  const result = storedResult(deps.store, ctx.runId, stepId);
  if (result === undefined) return failure("no_plan", { step: stepId });
  const questions = asStrings(result.questions);
  let body: string;
  if (result.status === "blocked") {
    body = [String(result.summary ?? ""), "", "Questions:", numbered(questions)].join("\n");
  } else {
    const loaded = loadPlan(deps.store, ctx.runId, stepId);
    if (!loaded) return failure("no_plan", { step: stepId });
    const { plan, revision } = loaded;
    // The revision's own questions, so a replan's summary never shows the original plan's.
    const open = loaded.questions ?? questions;
    body = [
      plan.summary,
      "",
      "Tasks:",
      ...plan.tasks.map((t) => `- ${t.id} (${t.agent}): ${t.description}`),
      ...(open.length > 0 ? ["", "Open questions:", numbered(open)] : []),
      "",
      `Follow-ups: ${plan.follow_ups?.length ?? 0}`,
      `Plan revision: ${revision}`,
    ].join("\n");
  }
  return { key: contentCommentKey("plan_summary", body), body };
}

async function pullRequestComment(env: ActionEnv): Promise<Built> {
  const pr = await env.codeHost.findPullRequest(env.branch);
  if (pr === null) return failure("no_pull_request", { branch: env.branch });
  return { key: commentKey("pull_request"), body: `Pull request: ${pr.url}` };
}

function followUpsComment(
  ctx: RunContext,
  deps: EngineDeps,
  args: Record<string, unknown>,
): Built | "none" {
  const stepId = planStepId(ctx, args);
  if (stepId === undefined) return failure("no_plan_step");
  const loaded = loadPlan(deps.store, ctx.runId, stepId);
  if (!loaded) return failure("no_plan", { step: stepId });
  const intents = deps.store.exportRun(ctx.runId)?.intents ?? [];
  const lines: string[] = [];
  for (const f of loaded.plan.follow_ups ?? []) {
    const done = intents.find(
      (i) => i.action_key === followUpKey(stepId, f.key) && i.state === "done",
    );
    if (done?.effect_ref) lines.push(`- #${done.effect_ref}: ${bodyTitle(f.body) ?? f.title}`);
  }
  if (lines.length === 0) return "none";
  return {
    key: commentKey("follow_ups"),
    body: ["Follow-up issues created (not admitted; add the trigger to start one):", ...lines].join(
      "\n",
    ),
  };
}

function intakeQuestions(ctx: RunContext, deps: EngineDeps, args: Record<string, unknown>): Built {
  const stepId = fromStep(args, "intake");
  const result = storedResult(deps.store, ctx.runId, stepId);
  const questions = asStrings(result?.questions);
  if (result === undefined || questions.length === 0)
    return failure("no_questions", { step: stepId });
  const body = [INTAKE_INTRO, "", String(result.summary ?? ""), "", numbered(questions)].join("\n");
  return { key: contentCommentKey("intake_questions", body), body };
}

export function postCommentAction(env: ActionEnv): EngineAction {
  return {
    name: "post_comment",
    async run(ctx, deps, args, info) {
      const kind = args.kind;
      if (
        typeof kind !== "string" ||
        !(WORKFLOW_COMMENT_KINDS as readonly string[]).includes(kind)
      ) {
        return failure("unsupported_kind", { kind });
      }
      let built: Built;
      switch (kind) {
        case "plan_summary":
          built = planSummary(ctx, deps, args);
          break;
        case "pull_request":
          built = await pullRequestComment(env);
          break;
        case "follow_ups": {
          const b = followUpsComment(ctx, deps, args);
          if (b === "none") return { ok: true, detail: { skipped: "no follow-ups were created" } };
          built = b;
          break;
        }
        case "intake_questions":
          built = intakeQuestions(ctx, deps, args);
          break;
        case "failure": {
          const f = info?.failure;
          if (f === undefined) return failure("no_failure_info");
          built = {
            key: commentKey("failure"),
            body: [
              `Run ${ctx.runId} failed: ${f.reason}.`,
              ...(f.originStepId
                ? [
                    `Origin step: ${originLabel(deps.store, ctx.runId, f.originStepId) ?? f.originStepId}`,
                  ]
                : []),
              ...(f.notices.length > 0 ? ["", ...f.notices] : []),
            ].join("\n"),
          };
          break;
        }
        default: {
          const text = typeof args.text === "string" ? args.text : "";
          if (text === "") return failure("empty_text");
          const where =
            info?.stepId !== undefined && info.index !== undefined
              ? `${info.loopPath !== undefined ? `${info.loopPath}/` : ""}${info.stepId}:${info.index}`
              : hash12(text);
          built = { key: commentKey("text", where), body: text };
        }
      }
      if (!isBuilt(built)) return built;
      await postCommentIntent({
        store: deps.store,
        runId: ctx.runId,
        source: env.source,
        issueKey: env.issueKey,
        actionKey: built.key,
        body: built.body,
      });
      return { ok: true, detail: { key: built.key } };
    },
  };
}
