import { parseDependenciesLine } from "./dependencies.js";
import { stripFences } from "./fences.js";

export type IssueBodyMode = "final" | "followup" | "input";

export interface IssueFinding {
  code: string;
  message: string;
  line?: number;
}

export interface IssueBodyValidation {
  ok: boolean;
  findings: IssueFinding[];
}

const VAGUE_WORD =
  /(?<![\w])(properly|appropriate(?:ly)?|gracefully|fast|robust|as needed|should work)(?![\w])|(?<![\w])etc\./i;
const PROVENANCE = /sha256:|<!--\s*hash|provenance:/i;
const MAX_TITLE = 70;
const MAX_SCOPE = 6;
const MAX_CRITERIA = 8;

interface Section {
  level: number;
  title: string;
  line: number;
  /** Line indexes (0-based) of the section body, up to the next heading. */
  from: number;
  to: number;
}

function sectionsOf(lines: string[]): Section[] {
  const out: Section[] = [];
  lines.forEach((text, i) => {
    const m = /^(#{1,6}) +(.*?)\s*#*\s*$/.exec(text);
    if (!m) return;
    out.push({
      level: (m[1] as string).length,
      title: (m[2] as string).trim(),
      line: i + 1,
      from: i + 1,
      to: lines.length,
    });
  });
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1];
    if (next) (out[i] as Section).to = next.line - 1;
  }
  return out;
}

export interface ListItem {
  text: string;
  line: number;
  /** The item and its indented continuation lines. */
  block: string[];
}

const BULLET = /^([-*+]|\d+[.)])\s+(.*)$/;

/** The top-level list items of lines[from, to): an item and the lines indented under it. */
export function listItems(
  lines: string[],
  from: number,
  to: number,
  numbered?: boolean,
): ListItem[] {
  const items: ListItem[] = [];
  let active: ListItem | undefined;
  for (let i = from; i < to; i++) {
    const text = lines[i] as string;
    const m = BULLET.exec(text);
    if (m) {
      const isNumber = /^\d/.test(m[1] as string);
      if (numbered === undefined || numbered === isNumber) {
        active = { text: (m[2] as string).trim(), line: i + 1, block: [text] };
        items.push(active);
      } else {
        active = undefined;
      }
      continue;
    }
    // An indented line continues the active item; unindented prose ends it.
    if (/^[ \t]+\S/.test(text)) active?.block.push(text);
    else if (text.trim() !== "") active = undefined;
  }
  return items;
}

function sectionNamed(sections: Section[], level: number, title: string): Section | undefined {
  return sections.find((s) => s.level === level && s.title.toLowerCase() === title.toLowerCase());
}

function hasVerify(item: ListItem): boolean {
  return item.block.slice(1).some((l) => /^[ \t]+verify:/i.test(l));
}

/** Validates an issue body against the Argonyx issue standard (D10). All findings come together. */
export function validateIssueBody(
  body: string,
  options: { mode: IssueBodyMode },
): IssueBodyValidation {
  const { mode } = options;
  const findings: IssueFinding[] = [];
  const add = (code: string, message: string, line?: number) =>
    findings.push({ code, message, ...(line !== undefined ? { line } : {}) });
  const lines = stripFences(body);
  const sections = sectionsOf(lines);

  // 1. exactly one title before any `##`.
  const firstH2 = sections.find((s) => s.level >= 2);
  const titles = sections.filter(
    (s) => s.level === 1 && (firstH2 === undefined || s.line < firstH2.line),
  );
  const anyH1 = sections.filter((s) => s.level === 1);
  if (titles.length !== 1 || anyH1.length !== 1) {
    add(
      "title",
      titles.length === 0
        ? "the body needs exactly one `# ` title line before any `##` heading"
        : "the body must have exactly one `# ` title line, before any `##` heading",
      (anyH1[1] ?? titles[1] ?? anyH1[0])?.line,
    );
  } else {
    const t = titles[0] as Section;
    if (t.title.length > MAX_TITLE) {
      add(
        "title_length",
        `the title is ${t.title.length} characters; the limit is ${MAX_TITLE}`,
        t.line,
      );
    }
  }

  // 2. required sections.
  const problem = sectionNamed(sections, 2, "Problem Statement");
  const context = sectionNamed(sections, 2, "Context");
  const scope = sectionNamed(sections, 2, "Scope");
  const inScope = sectionNamed(sections, 3, "In Scope");
  const outScope = sectionNamed(sections, 3, "Out of Scope");
  const criteria = sectionNamed(sections, 2, "Acceptance Criteria");
  const constraints = sectionNamed(sections, 2, "Constraints");
  const empty = (s: Section) => lines.slice(s.from, s.to).every((l) => l.trim() === "");
  for (const [section, name] of [
    [problem, "Problem Statement"],
    [context, "Context"],
  ] as const) {
    if (!section) add("missing_section", `the \`## ${name}\` section is missing`);
    else if (empty(section))
      add("empty_section", `the \`## ${name}\` section is empty`, section.line);
  }
  if (!scope) add("missing_section", "the `## Scope` section is missing");
  if (!inScope) add("missing_section", "the `### In Scope` section is missing");
  if (!outScope) add("missing_section", "the `### Out of Scope` section is missing");
  if (!criteria) add("missing_section", "the `## Acceptance Criteria` section is missing");
  if (inScope && outScope && inScope.line > outScope.line) {
    add("section_order", "`### In Scope` must come before `### Out of Scope`", outScope.line);
  }
  if (problem && context && context.line < problem.line) {
    add("section_order", "`## Problem Statement` must come before `## Context`", context.line);
  }
  if (context && scope && scope.line < context.line) {
    add("section_order", "`## Context` must come before `## Scope`", scope.line);
  }
  // The Scope section runs to the next heading of its own level or higher.
  const scopeEnd = scope
    ? (sections.find((s) => s.line > scope.line && s.level <= 2)?.line ?? lines.length + 1)
    : 0;
  for (const sub of [inScope, outScope]) {
    if (scope && sub && (sub.line < scope.line || sub.line > scopeEnd)) {
      add("section_order", `\`### ${sub.title}\` must sit under \`## Scope\``, sub.line);
    }
  }
  if (scope && criteria && criteria.line < scope.line) {
    add("section_order", "`## Acceptance Criteria` must come after `## Scope`", criteria.line);
  }
  if (criteria && constraints && constraints.line < criteria.line) {
    add(
      "section_order",
      "`## Constraints` must come after `## Acceptance Criteria`",
      constraints.line,
    );
  }

  // 3. scope sizes.
  if (inScope) {
    const items = listItems(lines, inScope.from, inScope.to);
    if (items.length > MAX_SCOPE) {
      add(
        "in_scope_size",
        `In Scope has ${items.length} entries; the limit is ${MAX_SCOPE}`,
        inScope.line,
      );
    }
  }
  if (outScope && listItems(lines, outScope.from, outScope.to).length < 1) {
    add("out_of_scope_empty", "Out of Scope needs at least one entry", outScope.line);
  }

  // 4 and 6. acceptance criteria.
  if (criteria) {
    const items = listItems(lines, criteria.from, criteria.to, true);
    if (items.length < 1 || items.length > MAX_CRITERIA) {
      add(
        "criteria_count",
        `Acceptance Criteria has ${items.length} numbered items; it needs 1 to ${MAX_CRITERIA}`,
        criteria.line,
      );
    }
    for (const item of items) {
      if (!hasVerify(item)) {
        add(
          "verify_missing",
          `acceptance criterion "${clip(item.text)}" has no indented \`Verify:\` line`,
          item.line,
        );
      }
      // Neither the list marker's number nor a digit in the Verify line is a quantified bound.
      const content = [
        item.text,
        ...item.block.slice(1).filter((l) => !/^[ \t]+verify:/i.test(l)),
      ].join("\n");
      const vague = vagueTerm(content);
      if (vague !== undefined && !/\d/.test(content)) {
        add(
          "vague_term",
          `acceptance criterion "${clip(item.text)}" uses the vague term "${vague}" with no quantified bound`,
          item.line,
        );
      }
    }
  }

  // 5. constraints.
  if (constraints) {
    for (const item of listItems(lines, constraints.from, constraints.to)) {
      if (!hasVerify(item)) {
        add(
          "verify_missing",
          `constraint "${clip(item.text)}" has no indented \`Verify:\` line`,
          item.line,
        );
      }
    }
  }

  // 7. dependencies.
  const deps = parseDependenciesLine(lines.join("\n"));
  if (!deps.ok) {
    const placeholderOk = mode === "followup" && deps.reason === "unresolved_placeholder";
    if (!placeholderOk) add(`dependencies_${deps.reason}`, deps.detail, dependencyLine(lines));
  } else if (mode !== "input" && dependencyLine(lines) === undefined) {
    add(
      "dependencies_missing",
      "the body needs a `Dependencies:` line (`Dependencies: none` is the explicit form)",
    );
  }
  if (mode === "followup" && !deps.ok && deps.reason === "unresolved_placeholder") {
    // Placeholders are allowed, but every other token must still be well formed.
    const value = dependencyValue(lines);
    for (const token of (value ?? "").split(",").map((t) => t.trim())) {
      if (
        token !== "" &&
        !/^#\d+$/.test(token) &&
        !/^#\{[^}]*\}$/.test(token) &&
        token.toLowerCase() !== "none"
      ) {
        add(
          "dependencies_bad_reference",
          `"${token}" is not "#<number>" or "#{key}"`,
          dependencyLine(lines),
        );
      }
    }
  }

  // 8. provenance markers.
  lines.forEach((text, i) => {
    if (PROVENANCE.test(text))
      add("provenance_marker", "the body must not carry a provenance marker or hash", i + 1);
  });

  return { ok: findings.length === 0, findings };
}

function vagueTerm(text: string): string | undefined {
  const m = VAGUE_WORD.exec(text);
  return m ? (m[0] as string) : undefined;
}

function clip(text: string): string {
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function dependencyLine(lines: string[]): number | undefined {
  const i = lines.findIndex((l) => /^[ \t]*dependencies:/i.test(l));
  return i < 0 ? undefined : i + 1;
}

function dependencyValue(lines: string[]): string | undefined {
  const l = lines.find((x) => /^[ \t]*dependencies:/i.test(x));
  return l === undefined ? undefined : l.replace(/^[ \t]*dependencies:/i, "");
}

/** The findings as a plain list, one per line, for step artifacts and guard reasons. */
export function formatFindings(findings: readonly IssueFinding[]): string {
  return findings
    .map((f) => `- ${f.code}${f.line !== undefined ? ` (line ${f.line})` : ""}: ${f.message}`)
    .join("\n");
}
