import Type from "typebox";
import Value from "typebox/value";
import { type Coverage, CoverageSchema } from "./schemas.js";

const CoverageList = Type.Array(CoverageSchema);
const SCOPE_HEADING = /^## +Scope Coverage\s*$/i;
const LEVEL_TWO = /^## /;
const DEFERRED_HEADING = /^## +Deferred work\s*$/i;
const DESIGN_HEADING = /^## +Design\s*$/i;

/** One table cell: a requirement's text on one line, with its pipes escaped. */
function cell(text: string): string {
  return text.replace(/\r?\n/g, " ").trim().replace(/\|/g, "\\|");
}

/** The Scope Coverage table for `coverage`, one row per entry, in coverage order. */
function renderTable(coverage: readonly Coverage[]): string[] {
  return [
    "| # | Requirement | Delivered by |",
    "|---|---|---|",
    ...coverage.map(
      (c) => `| ${c.requirement_id} | ${cell(c.requirement)} | ${c.tasks.join(", ")} |`,
    ),
  ];
}

/**
 * Returns `spec` with its `## Scope Coverage` section replaced by a table rendered from `coverage`.
 * A spec without the section gets one before `## Deferred work`, else before `## Design`, else at
 * the end. Every other line is left as it was.
 */
export function renderCoverageTable(spec: string, coverage: readonly Coverage[]): string {
  const lines = spec.replace(/\r\n/g, "\n").split("\n");
  const table = renderTable(coverage);
  const start = lines.findIndex((l) => SCOPE_HEADING.test(l));
  if (start >= 0) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (LEVEL_TWO.test(lines[i] as string)) {
        end = i;
        break;
      }
    }
    return [...lines.slice(0, start + 1), "", ...table, "", ...lines.slice(end)].join("\n");
  }
  const block = ["## Scope Coverage", "", ...table, ""];
  const before = lines.findIndex((l) => DEFERRED_HEADING.test(l));
  const at = before >= 0 ? before : lines.findIndex((l) => DESIGN_HEADING.test(l));
  if (at < 0) {
    const base = lines.at(-1) === "" ? lines : [...lines, ""];
    return [...base, ...block].join("\n");
  }
  const lead = at > 0 && lines[at - 1] !== "" ? [""] : [];
  return [...lines.slice(0, at), ...lead, ...block, ...lines.slice(at)].join("\n");
}

/**
 * Applies `renderCoverageTable` to an `ok` envelope whose coverage is well formed, so every later
 * reader (rules, reviewers, the written spec, the stored revision) sees the same text. Anything
 * else is returned unchanged, and the plan rules report it. Applying it twice changes nothing.
 */
export function withCoverageTable<T>(envelope: T): T {
  if (typeof envelope !== "object" || envelope === null) return envelope;
  const e = envelope as Record<string, unknown>;
  if (e.status !== "ok" || typeof e.artifact !== "string") return envelope;
  const plan = e.plan as Record<string, unknown> | undefined;
  if (typeof plan !== "object" || plan === null) return envelope;
  if (!Value.Check(CoverageList, plan.coverage)) return envelope;
  const artifact = renderCoverageTable(e.artifact, plan.coverage as Coverage[]);
  return { ...e, artifact } as T;
}
