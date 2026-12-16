import { RETIRED_COMMENT_KINDS } from "../definitions/validate.js";
import type { ActionOutcome, EngineAction } from "../engine/registries.js";
import type { EngineDeps, RunContext } from "../engine/types.js";
import { loadPlan } from "../plan/handler.js";
import { commentKey, originLabel, postCommentIntent } from "../runs/projection.js";
import { composeComment, failureComment } from "./comment-shape.js";
import { bodyTitle } from "./create-issues.js";
import { contentCommentKey, followUpKey, hash12 } from "./keys.js";
import { asStrings, fromStep, planStepId, storedResult } from "./stored.js";
import type { ActionEnv } from "./types.js";
import { failure } from "./types.js";

/**
 * The kinds a workflow may post. `original_issue` is written only by `update_issue` and `pause`
 * only by the run manager, so a workflow cannot post either. `plan_summary` was renamed to
 * `plan_questions` and is refused (see `RETIRED_COMMENT_KINDS`).
 */
export const WORKFLOW_COMMENT_KINDS = [
  "plan_questions",
  "follow_ups",
  "intake_questions",
  "failure",
  "text",
] as const;

/** How a reader answers a punch-out comment. Shared by every punch-out this module posts. */
const RESUME_ANSWERS =
  "Answer each question in a comment on this issue (or add the details to the issue), then remove the needs-human label to resume the run.";

/** The original-issue note: what happened, what is in the issue body, and what the quote is. */
export const ORIGINAL_ISSUE_INTRO = composeComment({
  kind: "note",
  explanation: [
    "The issue did not follow the standard issue structure, so Argonyx rewrote it.",
    "The issue body now holds the rewrite. The text quoted below is the original issue, as it was written before the rewrite.",
  ].join("\n"),
  next: "No action is needed.",
});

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

/** The questions of a blocked plan: a punch-out. An accepted plan has no comment at all. */
function planQuestions(ctx: RunContext, deps: EngineDeps, args: Record<string, unknown>): Built {
  const stepId = planStepId(ctx, args);
  if (stepId === undefined) return failure("no_plan_step");
  const result = storedResult(deps.store, ctx.runId, stepId);
  if (result === undefined) return failure("no_plan", { step: stepId });
  if (result.status !== "blocked") return failure("no_questions", { step: stepId });
  const questions = asStrings(result.questions);
  const body = composeComment({
    kind: "punch_out",
    explanation: [
      "The planning agent could not plan this issue yet, so the run is paused. Its summary and its questions are below.",
      "",
      String(result.summary ?? ""),
      "",
      "Questions:",
      numbered(questions),
    ].join("\n"),
    next: RESUME_ANSWERS,
    details: [`Plan step: ${stepId}`],
  });
  return { key: contentCommentKey("plan_questions", body), body };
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
  const body = composeComment({
    kind: "note",
    explanation:
      "Argonyx created these follow-up issues from the plan. They are not admitted: add the trigger label to any of them to start a run.",
    next: "No action is needed to keep them.",
    details: lines,
  });
  return { key: commentKey("follow_ups"), body };
}

/** The questions of a blocked intake: a punch-out. */
function intakeQuestions(ctx: RunContext, deps: EngineDeps, args: Record<string, unknown>): Built {
  const stepId = fromStep(args, "intake");
  const result = storedResult(deps.store, ctx.runId, stepId);
  const questions = asStrings(result?.questions);
  if (result === undefined || questions.length === 0)
    return failure("no_questions", { step: stepId });
  const body = composeComment({
    kind: "punch_out",
    explanation: [
      "The issue is missing information needed to standardize it, so the run is paused. Its summary and its questions are below.",
      "",
      String(result.summary ?? ""),
      "",
      "Questions:",
      numbered(questions),
    ].join("\n"),
    next: RESUME_ANSWERS,
    details: [`Intake step: ${stepId}`],
  });
  return { key: contentCommentKey("intake_questions", body), body };
}

export function postCommentAction(env: ActionEnv): EngineAction {
  return {
    name: "post_comment",
    async run(ctx, deps, args, info) {
      const kind = args.kind;
      if (typeof kind === "string" && RETIRED_COMMENT_KINDS.has(kind)) {
        const renamed = RETIRED_COMMENT_KINDS.get(kind) ?? "";
        return failure("unsupported_kind", {
          kind,
          renamed_to: renamed,
          hint: `${kind} was renamed to ${renamed}; the step must use kind: ${renamed}`,
        });
      }
      if (
        typeof kind !== "string" ||
        !(WORKFLOW_COMMENT_KINDS as readonly string[]).includes(kind)
      ) {
        return failure("unsupported_kind", { kind });
      }
      let built: Built;
      switch (kind) {
        case "plan_questions":
          built = planQuestions(ctx, deps, args);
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
          const origin =
            f.originStepId === undefined
              ? undefined
              : (originLabel(deps.store, ctx.runId, f.originStepId) ?? f.originStepId);
          built = {
            key: commentKey("failure"),
            body: failureComment({
              runId: ctx.runId,
              reason: f.reason,
              ...(origin === undefined ? {} : { origin }),
              notices: f.notices,
            }),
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
          built = {
            key: commentKey("text", where),
            body: composeComment({
              kind: "note",
              explanation: text,
              next: "Nothing is needed from you unless the text above asks for something.",
            }),
          };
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
