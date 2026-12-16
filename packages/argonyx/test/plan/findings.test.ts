import { expect, test } from "vitest";
import { FINDINGS_CAP, renderFinalFindings } from "../../src/plan/findings.js";
import type { Rejection } from "../../src/plan/handler.js";

const RUN = "run-abc123";
const PATH = "plan";

interface FakeRow {
  path: string;
  kind: string;
  events: Array<{
    kind: string;
    outcome: string | null;
    result_hash: string | null;
    reason: string | null;
  }>;
}

/** A minimal in-memory stand-in for the two store reads the renderer uses. */
function fakeStore(rejections: Array<{ round: number; rejection: Rejection | string }>) {
  const payloads = new Map<string, string>();
  const events: FakeRow["events"] = [];
  rejections.forEach(({ round, rejection }, i) => {
    const hash = `h${i}`;
    payloads.set(hash, typeof rejection === "string" ? rejection : JSON.stringify(rejection));
    events.push({
      kind: "retry",
      outcome: "rejected",
      result_hash: hash,
      reason: `round-${round}`,
    });
  });
  const steps: FakeRow[] = [{ path: PATH, kind: "plan", events }];
  return {
    exportRun: (runId: string) => (runId === RUN ? { steps } : undefined),
    getPayload: (hash: string) => payloads.get(hash),
  } as unknown as Parameters<typeof renderFinalFindings>[0];
}

const SECRET = "sk-test1234567890abcdefgh";

test("[findings AC1/AC2] reviewer, rule and schema findings render in that order, labelled, with the round", () => {
  const store = fakeStore([
    {
      round: 3,
      rejection: {
        findings: "ignored",
        items: [
          { source: "schema", text: "schema: task id must match pattern" },
          { source: "reviewer", text: "The issue never says which API is meant." },
          { source: "rule", text: "deferred_none rule failed" },
        ],
      },
    },
  ]);
  const out = renderFinalFindings(store, RUN, PATH);
  expect(out.status).toBe("found");
  if (out.status !== "found") return;
  expect(out.round).toBe(3);
  expect(out.text).toContain("round 3");
  const r = out.text.indexOf("Reviewer:");
  const ru = out.text.indexOf("Plan rule:");
  const s = out.text.indexOf("Schema:");
  expect(r).toBeGreaterThan(-1);
  expect(ru).toBeGreaterThan(r);
  expect(s).toBeGreaterThan(ru);
  expect(out.text).toContain("The issue never says which API is meant.");
  expect(out.text).toContain("deferred_none rule failed");
});

test("[findings AC3] plan text is never rendered and findings over the cap are cut with a truncated marker", () => {
  const spec = "PLAN-SECRET-BODY ".repeat(1200); // about 20 KB
  const long = "x".repeat(FINDINGS_CAP * 2);
  const store = fakeStore([
    { round: 1, rejection: { findings: long, items: [{ source: "reviewer", text: long }], spec } },
  ]);
  const out = renderFinalFindings(store, RUN, PATH);
  expect(out.status).toBe("found");
  if (out.status !== "found") return;
  expect(out.text).not.toContain("PLAN-SECRET-BODY");
  expect(out.text).toContain("truncated");
  expect(out.truncated).toBe(true);
  expect(out.text.length).toBeLessThan(FINDINGS_CAP + 1000);
});

test("[findings AC4] a secret-shaped string in a finding is redacted", () => {
  const store = fakeStore([
    {
      round: 2,
      rejection: { findings: `key ${SECRET}`, items: [{ source: "rule", text: `key ${SECRET}` }] },
    },
  ]);
  const out = renderFinalFindings(store, RUN, PATH);
  expect(out.text).not.toContain(SECRET);
  expect(out.text).toContain("[REDACTED]");
});

test("[findings AC5] no recorded payload yields a notice naming the run id, without throwing", () => {
  const store = fakeStore([]);
  const out = renderFinalFindings(store, RUN, PATH);
  expect(out.status).toBe("none");
  expect(out.text).toContain(RUN);
  expect(out.text).toContain("No findings were recorded");
});

test("[findings AC5] an unparsable stored payload yields the same notice, without throwing", () => {
  const store = fakeStore([{ round: 1, rejection: "{not json" }]);
  const out = renderFinalFindings(store, RUN, PATH);
  expect(out.status).toBe("none");
  expect(out.text).toContain(RUN);
});

test("[findings AC6] a legacy payload without items still renders its findings text", () => {
  const store = fakeStore([{ round: 2, rejection: { findings: "Legacy finding text here." } }]);
  const out = renderFinalFindings(store, RUN, PATH);
  expect(out.status).toBe("found");
  if (out.status !== "found") return;
  expect(out.round).toBe(2);
  expect(out.text).toContain("Legacy finding text here.");
});

test("[findings AC3] a legacy payload without items does not render the architect's raw output that was appended to its findings", () => {
  const raw = JSON.stringify({ status: "ok", artifact: "SPEC-TEXT-FROM-ARCHITECT", plan: "bad" });
  const store = fakeStore([
    {
      round: 2,
      rejection: {
        findings: `schema: plan must be an object\n\nYour previous output was not a valid plan (shown truncated):\n${raw}`,
      },
    },
  ]);
  const out = renderFinalFindings(store, RUN, PATH);
  expect(out.status).toBe("found");
  if (out.status !== "found") return;
  expect(out.text).toContain("schema: plan must be an object");
  expect(out.text).not.toContain("SPEC-TEXT-FROM-ARCHITECT");
  expect(out.text).not.toContain("previous output was not a valid plan");
});
