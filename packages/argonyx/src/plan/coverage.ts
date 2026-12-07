import { stripFences } from "../issues/fences.js";
import { listItems } from "../issues/issue-body.js";
import type { Coverage, PlanTask } from "./schemas.js";

export interface Requirement {
  id: string;
  text: string;
}

function headingRange(lines: string[], level: number, title: string): [number, number] | undefined {
  const marker = "#".repeat(level);
  const start = lines.findIndex((l) => new RegExp(`^${marker} +${title}\\s*#*\\s*$`, "i").test(l));
  if (start < 0) return undefined;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6}) /.exec(lines[i] as string);
    if (m && (m[1] as string).length <= level) {
      end = i;
      break;
    }
  }
  return [start + 1, end];
}

/**
 * The requirements the engine assigns ids to, in document order: numbered Acceptance Criteria
 * (AC), In Scope entries (SC), and Constraints entries (CN).
 */
export function extractRequirements(body: string): Requirement[] {
  const lines = stripFences(body);
  const out: Requirement[] = [];
  const take = (prefix: string, range: [number, number] | undefined, numbered?: boolean) => {
    if (!range) return;
    listItems(lines, range[0], range[1], numbered).forEach((item, i) => {
      out.push({ id: `${prefix}${i + 1}`, text: item.text });
    });
  };
  take("AC", headingRange(lines, 2, "Acceptance Criteria"), true);
  take("SC", headingRange(lines, 3, "In Scope"));
  take("CN", headingRange(lines, 2, "Constraints"));
  return out;
}

export function renderRequirements(requirements: readonly Requirement[]): string {
  return requirements.map((r) => `${r.id}: ${r.text}`).join("\n");
}

/** Findings for `scope_coverage`: ids are validated, the requirement text is not. */
export function coverageFindings(
  requirements: readonly Requirement[],
  coverage: readonly Coverage[],
  tasks: readonly PlanTask[],
): string[] {
  const findings: string[] = [];
  const known = new Set(requirements.map((r) => r.id));
  const taskIds = new Set(tasks.map((t) => t.id));
  const seen = new Map<string, number>();
  for (const entry of coverage)
    seen.set(entry.requirement_id, (seen.get(entry.requirement_id) ?? 0) + 1);
  for (const r of requirements) {
    const n = seen.get(r.id) ?? 0;
    if (n === 0) findings.push(`scope_coverage: ${r.id} is not covered by any coverage entry`);
    if (n > 1)
      findings.push(
        `scope_coverage: ${r.id} appears in ${n} coverage entries; it needs exactly one`,
      );
  }
  for (const entry of coverage) {
    if (!known.has(entry.requirement_id)) {
      findings.push(
        `scope_coverage: ${entry.requirement_id} is not a requirement id the engine assigned`,
      );
      continue;
    }
    const valid = entry.tasks.filter((t) => taskIds.has(t));
    if (entry.tasks.length === 0 || valid.length === 0) {
      findings.push(
        `scope_coverage: ${entry.requirement_id} names no task that exists in the plan`,
      );
    } else if (valid.length !== entry.tasks.length) {
      const bad = entry.tasks.filter((t) => !taskIds.has(t));
      findings.push(
        `scope_coverage: ${entry.requirement_id} names unknown task(s): ${bad.join(", ")}`,
      );
    }
  }
  return findings;
}
