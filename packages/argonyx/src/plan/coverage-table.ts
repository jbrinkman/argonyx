import Type from "typebox";
import Value from "typebox/value";
import { type Coverage, CoverageSchema } from "./schemas.js";

const CoverageList = Type.Array(CoverageSchema);
const SCOPE_HEADING = /^ {0,3}## +Scope Coverage\s*$/i;
const LEVEL_TWO = /^ {0,3}## /;
const DEFERRED_HEADING = /^ {0,3}## +Deferred work\s*$/i;
const DESIGN_HEADING = /^ {0,3}## +Design\s*$/i;

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * For each line, whether it is part of a fenced code block (the fence lines included). A heading on
 * such a line is an example, not a section, so heading searches skip it.
 */
function fencedLines(lines: readonly string[]): boolean[] {
  const fenced: boolean[] = [];
  let open: string | undefined;
  for (const line of lines) {
    const mark = FENCE_LINE.exec(line)?.[1];
    if (open === undefined) {
      fenced.push(mark !== undefined);
      if (mark !== undefined) open = mark;
    } else {
      fenced.push(true);
      // A closing fence uses the same character, at least as long, with nothing after it.
      if (
        mark !== undefined &&
        mark[0] === open[0] &&
        mark.length >= open.length &&
        line.trim() === mark
      ) {
        open = undefined;
      }
    }
  }
  return fenced;
}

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
  const fenced = fencedLines(lines);
  const find = (heading: RegExp) => lines.findIndex((l, i) => !fenced[i] && heading.test(l));
  const start = find(SCOPE_HEADING);
  if (start >= 0) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (!fenced[i] && LEVEL_TWO.test(lines[i] as string)) {
        end = i;
        break;
      }
    }
    return [...lines.slice(0, start + 1), "", ...table, "", ...lines.slice(end)].join("\n");
  }
  const block = ["## Scope Coverage", "", ...table, ""];
  const before = find(DEFERRED_HEADING);
  const at = before >= 0 ? before : find(DESIGN_HEADING);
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
