/**
 * The only condition form (spec 04 D8):
 *   ${{ steps.<id>.result.<field> <op> <literal> }}
 * `<op>` is `==` or `!=`; `<literal>` is a single-quoted string, `true`, `false`, or a number.
 * No expression language. Parsing and evaluation are pure and never throw; spec 09 imports them.
 */

export type ConditionLiteral = string | boolean | number;

export interface Condition {
  step: string;
  field: string;
  op: "==" | "!=";
  literal: ConditionLiteral;
}

export type ParseResult = { ok: true; value: Condition } | { ok: false; error: string };

/**
 * A step's `if`: one condition, or a non-empty list of conditions that must all hold. The list
 * form is an AND; there is no OR.
 */
export type ConditionText = string | string[];

/** The conditions of an `if` as a list; no `if` is an empty list (no condition to hold). */
export function conditionList(text: ConditionText | undefined): string[] {
  if (text === undefined) return [];
  return Array.isArray(text) ? text : [text];
}

const FORM =
  /^\$\{\{\s*steps\.([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.result\.([A-Za-z_][A-Za-z0-9_]*)\s*(==|!=)\s*(.*?)\s*\}\}$/s;
const STRING_LITERAL = /^'([^']*)'$/;
const NUMBER_LITERAL = /^-?\d+(?:\.\d+)?$/;

const SHAPE =
  "expected ${{ steps.<id>.result.<field> == <literal> }} or != with a single-quoted string, true, false, or a number";

function parseLiteral(text: string): ConditionLiteral | undefined {
  if (text === "true") return true;
  if (text === "false") return false;
  if (NUMBER_LITERAL.test(text)) return Number(text);
  const quoted = STRING_LITERAL.exec(text);
  if (quoted) return quoted[1] as string;
  return undefined;
}

export function parseCondition(text: string): ParseResult {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, error: `empty condition; ${SHAPE}` };
  const match = FORM.exec(trimmed);
  if (!match) return { ok: false, error: `unsupported condition "${trimmed}"; ${SHAPE}` };
  const [, step, field, op, rawLiteral] = match as unknown as [
    string,
    string,
    string,
    "==" | "!=",
    string,
  ];
  const literal = parseLiteral(rawLiteral);
  if (literal === undefined) {
    return { ok: false, error: `unsupported literal "${rawLiteral}" in "${trimmed}"; ${SHAPE}` };
  }
  return { ok: true, value: { step, field, op, literal } };
}

/**
 * Pure. `results` maps a step id to its validated result object. Strict comparison, no coercion.
 * A step with no result (for example one skipped by its own `if`) makes the condition false for
 * both operators, so `!=` never passes for a step that did not run.
 */
export function evaluateCondition(
  condition: Condition,
  results: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>,
): boolean {
  const result = results[condition.step];
  if (result === undefined) return false;
  const equal = result[condition.field] === condition.literal;
  return condition.op === "==" ? equal : !equal;
}
