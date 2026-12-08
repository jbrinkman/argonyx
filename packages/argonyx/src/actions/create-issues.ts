import { emitLimitNotice } from "../engine/notices.js";
import type { EngineAction } from "../engine/registries.js";
import { stripFences } from "../issues/fences.js";
import { validateIssueBody } from "../issues/issue-body.js";
import { loadPlan } from "../plan/handler.js";
import { withIntent } from "../runs/intents.js";
import { followUpKey } from "./keys.js";
import { planStepId } from "./stored.js";
import type { ActionEnv } from "./types.js";
import { failure } from "./types.js";

const DEPENDENCIES = /^[ \t]*dependencies:/i;

/**
 * Replaces each `#{k}` on the `Dependencies:` line (outside fenced code) with the real number of
 * the earlier follow-up `k`. A placeholder for a key that was not created earlier is returned so
 * the action can fail on it.
 */
export function resolvePlaceholders(
  body: string,
  created: ReadonlyMap<string, string>,
): { ok: true; body: string } | { ok: false; placeholder: string } {
  const visible = stripFences(body);
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let missing: string | undefined;
  for (const [i, line] of lines.entries()) {
    if (!DEPENDENCIES.test(visible[i] ?? "")) continue;
    lines[i] = line.replace(/#\{([^}]*)\}/g, (token, key: string) => {
      const real = created.get(key);
      if (real === undefined) {
        missing ??= token;
        return token;
      }
      return `#${real}`;
    });
  }
  return missing === undefined
    ? { ok: true, body: lines.join("\n") }
    : { ok: false, placeholder: missing };
}

/** The `# ` heading of an issue body, without the marker. */
export function bodyTitle(body: string): string | undefined {
  for (const line of stripFences(body)) {
    const m = /^# +(.+?)\s*#*\s*$/.exec(line);
    if (m) return m[1];
  }
  return undefined;
}

/**
 * Creates a plan's follow-ups as new issues, in order. They get no trigger marker, so a human
 * decides whether to admit each one (D3). There is no search to probe with, so the intent's
 * `done` event is the only guard; an interrupted run that is re-planned may create duplicates,
 * which is a documented, accepted risk (spec 15 section 11).
 */
export function createIssuesAction(env: ActionEnv): EngineAction {
  return {
    name: "create_issues",
    async run(ctx, deps, args) {
      const stepId = planStepId(ctx, args);
      const loaded = stepId === undefined ? undefined : loadPlan(deps.store, ctx.runId, stepId);
      if (stepId === undefined || loaded === undefined) return failure("no_plan");
      const followUps = loaded.plan.follow_ups ?? [];
      if (followUps.length === 0) return { ok: true, detail: { created: [] } };

      const limit = deps.limits.follow_up_limit;
      // The limit is per run: follow-ups already created by any plan step count, and so do this
      // batch's not-yet-created ones. Keys already done stay out of the additional count, so an
      // unchanged retry of a partly created batch still succeeds.
      const doneKeys = new Set(
        (deps.store.exportRun(ctx.runId)?.intents ?? [])
          .filter((i) => i.action_key.startsWith("follow_up:") && i.state === "done")
          .map((i) => i.action_key),
      );
      const pending = followUps.filter((f) => !doneKeys.has(followUpKey(stepId, f.key))).length;
      const total = doneKeys.size + pending;
      if (total > limit.value) {
        const notice = emitLimitNotice(deps, ctx, {
          key: "follow_up_limit",
          scope: `run ${ctx.runId}, step ${stepId}`,
          value: limit.value,
          source: limit.source,
          locator: limit.locator,
          ...(limit.ceiling !== undefined ? { ceiling: limit.ceiling } : {}),
          effect: `the run would have ${total} follow-ups; no further follow-ups were created and the run fails`,
          adjust: [],
        });
        return {
          ...failure("follow_up_limit_exceeded", { count: total, notice }),
          notices: [notice],
        };
      }

      const real = new Map<string, string>();
      const created: Array<{ key: string; title: string }> = [];
      for (const f of followUps) {
        const resolved = resolvePlaceholders(f.body, real);
        if (!resolved.ok) {
          return failure("unresolved_placeholder", {
            key: f.key,
            placeholder: resolved.placeholder,
            created,
          });
        }
        const checked = validateIssueBody(resolved.body, { mode: "final" });
        if (!checked.ok) {
          return failure("invalid_follow_up", { key: f.key, findings: checked.findings, created });
        }
        // Every issue carries exactly one epic label. The plan rules reject an empty epic; this is
        // the backstop, so a missing one is visible instead of an unlabelled issue.
        const epic = f.epic.trim();
        if (epic === "") {
          return failure("invalid_follow_up", {
            key: f.key,
            findings: ["the follow-up has an empty epic, so it cannot get its epic label"],
            created,
          });
        }
        const title = bodyTitle(resolved.body) ?? f.title;
        const outcome = await withIntent(
          deps.store,
          ctx.runId,
          followUpKey(stepId, f.key),
          "follow_up",
          {
            probe: async () => ({ done: false }),
            perform: async () => {
              const made = await env.source.createIssue({
                title,
                body: resolved.body,
                labels: [`epic:${epic}`],
              });
              return { effectRef: made.key };
            },
          },
        );
        if (outcome.effectRef === undefined) {
          throw new Error(`follow-up ${f.key} has no recorded issue key`);
        }
        real.set(f.key, outcome.effectRef);
        created.push({ key: outcome.effectRef, title });
      }
      return { ok: true, detail: { created } };
    },
  };
}
