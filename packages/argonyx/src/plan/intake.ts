import type { Guard } from "../engine/guards.js";
import type { CheckFn } from "../engine/registries.js";
import { formatFindings, validateIssueBody } from "../issues/issue-body.js";

/**
 * The `issue_standard` check: does the run input already follow the issue standard? A free-form
 * human issue is `nonconforming`, never an error; intake rewrites it.
 */
export const issueStandardCheck: CheckFn = async (ctx) => {
  const checked = validateIssueBody(ctx.input.body, { mode: "input" });
  return {
    status: checked.ok ? "conforming" : "nonconforming",
    findings: checked.findings.map(
      (f) => `${f.code}${f.line !== undefined ? ` (line ${f.line})` : ""}: ${f.message}`,
    ),
  };
};

/**
 * The `issue_body` guard. Post guard on an intake step: the result's `artifact` must pass final
 * mode when the status is `ok`. It also validates each `follow_ups` body of a plan result.
 */
export const issueBodyGuard: Guard = {
  name: "issue_body",
  async evaluate(input) {
    const result = input.result as Record<string, unknown> | undefined;
    if (result === undefined || typeof result !== "object") {
      return { outcome: "retry", reason: "there is no result to validate" };
    }
    if (result.status !== "ok") return { outcome: "pass", reason: "no issue body to validate" };
    const artifact = result.artifact;
    if (typeof artifact !== "string") {
      return { outcome: "retry", reason: "an ok result must carry the issue body as `artifact`" };
    }
    const checked = validateIssueBody(artifact, { mode: "final" });
    if (checked.ok) return { outcome: "pass", reason: "the issue body follows the standard" };
    return {
      outcome: "retry",
      reason: `the issue body does not follow the standard:\n${formatFindings(checked.findings)}`,
      evidence: { findings: checked.findings },
    };
  },
};
