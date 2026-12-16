import { redact } from "../db/redact.js";
import type { Store } from "../db/store.js";
import {
  latestRejection,
  RAW_OUTPUT_NOTE,
  type RejectionItem,
  type RejectionSource,
} from "./handler.js";

/** Largest findings body, in characters, that a punch-out comment carries. */
export const FINDINGS_CAP = 6000;

export const TRUNCATED_MARKER = `[truncated: findings longer than ${FINDINGS_CAP} characters]`;

export type RenderedFindings =
  | { status: "found"; round: number; text: string; truncated: boolean }
  | { status: "none"; text: string };

const LABEL: Record<RejectionSource, string> = {
  reviewer: "Reviewer",
  rule: "Plan rule",
  schema: "Schema",
};

/** Display order: author-facing reviewer findings first, then rules, then schema. */
const ORDER: readonly RejectionSource[] = ["reviewer", "rule", "schema"];

function noneText(runId: string): string {
  return `No findings were recorded for the final planning round of run ${runId}. Look the run up by its id to see its planning record.`;
}

/** Payloads recorded before `items` carry the architect's raw output (spec text) after the findings. */
function withoutRawOutput(findings: string): string {
  const at = findings.indexOf(RAW_OUTPUT_NOTE);
  return at === -1 ? findings : findings.slice(0, at);
}

/**
 * Builds the findings block for a plan-failed punch-out from the final rejected round.
 * Reads only stored results (never the spec or plan), redacts, orders and labels them,
 * and caps the body. Returns a value rather than throwing: a missing or unreadable
 * payload is a normal case.
 */
export function renderFinalFindings(store: Store, runId: string, path: string): RenderedFindings {
  let latest: ReturnType<typeof latestRejection>;
  try {
    latest = latestRejection(store, runId, path);
  } catch {
    latest = undefined;
  }
  if (latest === undefined) return { status: "none", text: noneText(runId) };

  const { round, rejection } = latest;
  const items: RejectionItem[] =
    rejection.items !== undefined && rejection.items.length > 0
      ? rejection.items
      : [{ source: "rule", text: withoutRawOutput(rejection.findings) }];

  const sections: string[] = [];
  for (const source of ORDER) {
    for (const item of items) {
      if (item.source !== source) continue;
      const text = redact(item.text).trim();
      if (text === "") continue;
      sections.push(`${LABEL[source]}:\n${text}`);
    }
  }
  if (sections.length === 0) return { status: "none", text: noneText(runId) };

  let body = sections.join("\n\n");
  const truncated = body.length > FINDINGS_CAP;
  if (truncated) body = `${body.slice(0, FINDINGS_CAP)}\n\n${TRUNCATED_MARKER}`;

  const text = `Findings from planning round ${round}, the final rejected round:\n\n${body}`;
  return { status: "found", round, text, truncated };
}
