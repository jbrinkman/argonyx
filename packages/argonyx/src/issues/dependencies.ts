import { stripFences } from "./fences.js";

export type DependencyParse =
  | { ok: true; none: boolean; refs: number[] }
  | {
      ok: false;
      reason: "multiple_lines" | "bad_reference" | "unresolved_placeholder";
      detail: string;
    };

const LINE = /^[ \t]*dependencies:(.*)$/i;

function dependencyLines(body: string): string[] {
  const out: string[] = [];
  for (const line of stripFences(body)) {
    const m = LINE.exec(line);
    if (m) out.push(m[1] as string);
  }
  return out;
}

/** The raw value of the single `Dependencies:` line outside fenced code, if there is exactly one. */
export function dependenciesValue(body: string): string | undefined {
  const lines = dependencyLines(body);
  return lines.length === 1 ? (lines[0] as string).trim() : undefined;
}

/** The strict `Dependencies:` grammar (D11). No line at all means no dependencies. */
export function parseDependenciesLine(body: string): DependencyParse {
  const lines = dependencyLines(body);
  if (lines.length === 0) return { ok: true, none: true, refs: [] };
  if (lines.length > 1) {
    return {
      ok: false,
      reason: "multiple_lines",
      detail: `found ${lines.length} Dependencies: lines; exactly one is allowed`,
    };
  }
  const value = (lines[0] as string).trim();
  if (value.toLowerCase() === "none") return { ok: true, none: true, refs: [] };
  const refs: number[] = [];
  for (const raw of value.split(",")) {
    const token = raw.trim();
    if (/^#\{[^}]*\}$/.test(token)) {
      return {
        ok: false,
        reason: "unresolved_placeholder",
        detail: `${token} is an unresolved placeholder`,
      };
    }
    const m = /^#(\d+)$/.exec(token);
    if (!m) {
      return {
        ok: false,
        reason: "bad_reference",
        detail: `"${token}" is not "#<number>" (the value must be "none" or comma-separated "#<number>" references)`,
      };
    }
    const n = Number(m[1]);
    if (!refs.includes(n)) refs.push(n);
  }
  return { ok: true, none: false, refs };
}

const LEGACY = [/depends on \[?issue #\d+\]?/i, /blocked by:\s*#\d+/i];

/** The legacy phrase found when the body has no `Dependencies:` line; such prose blocks nothing. */
export function legacyDependencyHint(body: string): string | undefined {
  if (dependencyLines(body).length > 0) return undefined;
  const text = stripFences(body).join("\n");
  for (const pattern of LEGACY) {
    const m = pattern.exec(text);
    if (m) return m[0];
  }
  return undefined;
}
