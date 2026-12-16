import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  COMMENT_HEADERS,
  composeComment,
  DETAILS_HEADING,
  explainFailure,
  FAILURE_REASONS,
  failureComment,
  GENERIC_FAILURE,
} from "../../src/actions/comment-shape.js";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const RETRY = "re-add the trigger label";
const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

/** The prose of a composed comment: everything before the Details heading. */
function prose(body: string): string {
  const at = body.indexOf(`\n${DETAILS_HEADING}\n`);
  expect(at).toBeGreaterThan(0);
  return body.slice(0, at);
}

/**
 * Failure reason codes as the source writes them: `reason: "x"`, `failure("x")`, and
 * `reason: `x:...``. Pass verdicts (`outcome: "pass"`) are not failures and are skipped.
 */
function reasonCodesInSource(): Set<string> {
  const patterns = [
    /\breason: "([a-z][a-z_]*)"/g,
    /\bfailure\(\s*"([a-z][a-z_]*)"/g,
    /\bnew ActionFailure\(\s*"([a-z][a-z_]*)"/g,
    /(?:\breason: |\bfail\(|\bfailFlow\(\w+, )`([a-z][a-z_]*):/g,
  ];
  const codes = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) {
        const text = readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => !line.includes('outcome: "pass"'))
          .join("\n");
        for (const pattern of patterns)
          for (const m of text.matchAll(pattern)) codes.add(m[1] ?? "");
      }
    }
  };
  walk(SRC);
  codes.delete("");
  return codes;
}

describe("comment kinds", () => {
  // Spec AC2: every comment's first line says what kind it is.
  test("[AC2] the first line of a composed comment is the header of its kind", () => {
    for (const kind of ["punch_out", "failure", "note"] as const) {
      const body = composeComment({
        kind,
        explanation: "Something happened.",
        next: "Do the next thing.",
        details: ["Detail: value"],
      });
      expect(body.split("\n")[0]).toBe(COMMENT_HEADERS[kind]);
    }
  });

  test("[AC2] the headers say punch-out, failure, or information note", () => {
    expect(COMMENT_HEADERS.punch_out).toBe("Argonyx paused this issue and needs you to act.");
    expect(COMMENT_HEADERS.failure).toBe("Argonyx run failed.");
    expect(COMMENT_HEADERS.note).toBe("Information from Argonyx, nothing to do.");
  });

  test("[AC2] explanation and next step come before the Details heading, details after it", () => {
    const body = composeComment({
      kind: "note",
      explanation: "Why this was posted.",
      next: "Nothing to do.",
      details: ["Code: some_code", "Step: a/b"],
    });
    const lines = body.split("\n");
    const heading = lines.indexOf(DETAILS_HEADING);
    expect(heading).toBeGreaterThan(0);
    expect(lines.indexOf("Why this was posted.")).toBeLessThan(heading);
    expect(lines.indexOf("Nothing to do.")).toBeLessThan(heading);
    expect(lines.slice(heading + 1)).toEqual(
      expect.arrayContaining(["Code: some_code", "Step: a/b"]),
    );
  });
});

describe("failure comments", () => {
  // Spec AC4: prose has no reason code, step path or run id; they appear only in the details.
  test("[AC4] for every known reason, the prose has no code, step path or run id", () => {
    const runId = "run-7f3c9a1e-0000-4000-8000-000000000001";
    const origin = "plan/gates_run/final";
    for (const reason of Object.keys(FAILURE_REASONS)) {
      const body = failureComment({ runId, reason, origin, detail: "some detail" });
      const text = prose(body);
      expect(text, reason).not.toContain(runId);
      expect(text, reason).not.toContain(origin);
      expect(text, reason).not.toMatch(new RegExp(`\\b${reason}\\b`));
      expect(text, reason).toContain(RETRY);
      const details = body.slice(body.indexOf(`\n${DETAILS_HEADING}\n`));
      expect(details, reason).toContain(runId);
      expect(details, reason).toContain(reason);
    }
  });

  // Spec AC3 / AC5: an unknown code gets the generic sentence and the retry next step.
  test("[AC5] an unknown reason code gets the generic explanation and the re-add-trigger next step", () => {
    const unknown = "made_up_reason_zz9";
    const explained = explainFailure(unknown);
    expect(explained.known).toBe(false);
    expect(explained.sentence).toBe(GENERIC_FAILURE.sentence);
    expect(explained.next).toBe(GENERIC_FAILURE.next);
    expect(GENERIC_FAILURE.sentence.length).toBeGreaterThan(0);
    expect(GENERIC_FAILURE.next).toContain(RETRY);
    const body = failureComment({ runId: "run-1", reason: unknown });
    expect(prose(body)).toContain(GENERIC_FAILURE.sentence);
    expect(prose(body)).toContain(RETRY);
    expect(prose(body)).not.toContain(unknown);
  });

  test("[AC5] every known reason's next step says to re-add the trigger label", () => {
    for (const [reason, entry] of Object.entries(FAILURE_REASONS)) {
      expect(entry.next, reason).toContain(RETRY);
    }
  });

  // Spec AC5 / t1: every reason code produced in src has a table entry.
  test("[AC5] every reason code produced in src has a table entry", () => {
    const missing = [...reasonCodesInSource()].filter(
      (code) => !Object.hasOwn(FAILURE_REASONS, code),
    );
    expect(missing).toEqual([]);
  });

  // Review comment: expected outcomes (exhausted attempts, human rejection) are known reasons.
  test("[AC5] attempts_exhausted and rejected reasons are known, with or without a suffix", () => {
    for (const reason of [
      "attempts_exhausted:implement: gates failed",
      "attempts_exhausted",
      "rejected",
    ]) {
      expect(explainFailure(reason).known, reason).toBe(true);
    }
  });

  test("[AC4] a prefixed reason is explained by its prefix", () => {
    expect(explainFailure("guard_failed:gates_run:final: no_gates_configured").known).toBe(true);
    expect(explainFailure("guard_failed:gates_run:final: no_gates_configured").sentence).toBe(
      explainFailure("guard_failed:other").sentence,
    );
  });

  // Spec CN2: secrets stay redacted in every section, including the details.
  test("[CN2] a secret-shaped detail value is absent from the posted body", () => {
    const body = failureComment({
      runId: "run-2",
      reason: "engine_error",
      detail: `push failed with token=${SECRET}`,
    });
    expect(body).not.toContain(SECRET);
  });
});
