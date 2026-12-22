import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { openReadOnlyStore } from "../../src/db/open.js";
import { addSecretValue, resetSharedRedactor } from "../../src/db/redact.js";
import { openDb, type Params } from "../../src/db/sqlite.js";
import { createReadOnlyStore, type Store } from "../../src/db/store.js";
import { fakeMachine, fakePathEnv, silentLogger } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { seeded, tempDir } from "./helpers.js";

const T = "2026-01-01T00:00:00.000Z";

function seedRichRun() {
  const ctx = seeded();
  const { store, runId } = ctx;
  const s1 = store.startStep({ runId, path: "plan", stepKey: "plan", kind: "plan" });
  const s2 = store.startStep({
    runId,
    path: "build",
    stepKey: "build",
    kind: "agent",
    agent: "builder",
  });
  store.recordLlmCall({
    stepId: s2,
    provider: "p",
    model: "m",
    startedAt: T,
    endedAt: T,
    usage: { input: 10, output: 20, cacheRead: 3, cost: { total: 0.25, totalFromProvider: true } },
  });
  store.recordMessages(
    store.recordLlmCall({
      stepId: s1,
      provider: "p",
      model: "m",
      startedAt: T,
      endedAt: T,
      usage: { input: 1, output: 1 },
    }),
    [{ role: "user", content: "deploy with password=hunter2" }],
  );
  store.recordGuardResult({ stepId: s2, guard: "scope", phase: "post", outcome: "pass" });
  store.recordGateRun({
    stepId: s2,
    name: "test",
    command: "pnpm test",
    shell: "sh",
    exitCode: 0,
    durationMs: 1,
    timedOut: false,
    worktreeUnchanged: true,
  });
  store.beginIntent({ runId, actionKey: "pr", kind: "create_pr" });
  store.appendStepEvent({
    stepId: s1,
    kind: "finished",
    outcome: "pass",
    resultHash: store.putPayload("{}", "r"),
  });
  store.appendRunEvent({ runId, kind: "finished", outcome: "success" });
  return ctx;
}

function runCli(path: string, args: string[]): string {
  const lines: string[] = [];
  buildProgram((l) => lines.push(l), {
    machine: fakeMachine(),
    logger: silentLogger(),
    git: new FakeGit(),
    pathEnv: fakePathEnv("/argonyx-fake"),
  }).parse(["node", "argonyx", ...args, "--db", path]);
  return lines.join("\n");
}

describe("export", () => {
  afterEach(() => {
    resetSharedRedactor();
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("lists steps, LLM calls with cost fields, checks, and intents in order", () => {
    const { store, path, runId } = seedRichRun();
    store.close();
    const ro = openReadOnlyStore(path);
    const e = ro.exportRun(runId);
    ro.close();
    expect(e?.state).toBe("success");
    expect(e?.steps.map((s) => s.step_key)).toEqual(["plan", "build"]);
    expect(e?.steps[0]?.events.map((x) => x.kind)).toEqual(["started", "finished"]);
    expect(e?.llm_calls[0]).toMatchObject({
      input_tokens: 10,
      output_tokens: 20,
      cache_read_tokens: 3,
      cost_total: 0.25,
      cost_basis: "billed",
      token_source: "provider_reported",
    });
    expect(e?.guard_results).toHaveLength(1);
    expect(e?.gate_runs).toHaveLength(1);
    expect(e?.intents[0]).toMatchObject({ action_key: "pr", state: "pending" });
    expect(e?.payloads).toBeUndefined();
    expect(e?.payload_hashes.length).toBeGreaterThan(0);
  });

  it("AC5: exports each plan revision's questions with that revision, from insert-only rows", () => {
    const { store, path, runId } = seeded();
    const stepId = store.startStep({ runId, path: "plan", stepKey: "plan", kind: "plan" });
    // Variables, not object literals: the input type gains `questions` with this change.
    const initial = {
      stepId,
      revision: 1,
      specText: "# spec one",
      planText: '{"version":1}',
      reason: "initial",
      questions: ["Which locale?"],
    };
    const replan = {
      stepId,
      revision: 2,
      specText: "# spec two",
      planText: '{"version":2}',
      reason: "replan:two",
      questions: [],
    };
    store.recordPlanRevision(initial);
    store.recordPlanRevision(replan);
    store.close();
    const ro = openReadOnlyStore(path);
    const e = ro.exportRun(runId, { withPayloads: true });
    ro.close();
    const [first, second] = e?.plan_revisions ?? [];
    expect(first).toMatchObject({ revision: 1, reason: "initial" });
    expect(second).toMatchObject({ revision: 2, reason: "replan:two" });
    const questionsOf = (row: { questions_hash: string | null } | undefined) =>
      JSON.parse(e?.payloads?.[row?.questions_hash ?? ""] ?? "null");
    expect(first?.questions_hash).toEqual(expect.any(String));
    expect(questionsOf(first)).toEqual(["Which locale?"]);
    expect(questionsOf(second)).toEqual([]);
  });

  it("returns undefined for an unknown run", () => {
    const { store } = seeded();
    expect(store.exportRun("nope")).toBeUndefined();
  });

  it("prints payload bodies only with --with-payloads, redacted", () => {
    const { store, path, runId } = seedRichRun();
    store.close();
    const plain = JSON.parse(runCli(path, ["export", "run", runId]));
    expect(plain.payloads).toBeUndefined();
    const full = JSON.parse(runCli(path, ["export", "run", runId, "--with-payloads"]));
    const bodies = Object.values(full.payloads as Record<string, string>);
    expect(bodies).toContain("deploy with password=[REDACTED]");
    expect(JSON.stringify(full)).not.toContain("hunter2");
  });

  it("redacts a secret registered after the data was written", () => {
    const { store, path, runId } = seedRichRun();
    store.close();
    addSecretValue("pnpm test");
    const out = runCli(path, ["export", "run", runId, "--with-payloads"]);
    expect(out).not.toContain("pnpm test");
  });

  it("reports a missing database file and exits 1", () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const path = join(tempDir(), "missing.db");
    const out = runCli(path, ["export", "run", "r1"]);
    expect(stderr).toHaveBeenCalledWith(`no database at ${path}`);
    expect(process.exitCode).toBe(1);
    expect(out).toBe("");
  });

  it("reports an unknown run id and exits 1", () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, path } = seeded();
    store.close();
    const out = runCli(path, ["export", "run", "nope"]);
    expect(stderr).toHaveBeenCalledWith("run not found: nope");
    expect(process.exitCode).toBe(1);
    expect(out).toBe("");
  });

  it("exports one consistent snapshot while the run is still being written", () => {
    const { store, path, runId } = seedRichRun();
    const stepId = store.exportRun(runId)?.steps[1]?.step_id ?? "";
    const ro = openDb(path, { readOnly: true });
    let reads = 0;
    // A write lands between the export's first and later reads.
    const racing = {
      ...ro,
      all: <T>(sql: string, params?: Params): T[] => {
        const rows = ro.all<T>(sql, params);
        if (++reads === 1) {
          store.recordLlmCall({
            stepId,
            provider: "late",
            model: "m",
            startedAt: T,
            endedAt: T,
            usage: { input: 1, output: 1 },
          });
        }
        return rows;
      },
    };
    const exported = createReadOnlyStore(racing).exportRun(runId);
    expect(exported?.llm_calls.map((c) => c.provider)).not.toContain("late");
    expect(store.exportRun(runId)?.llm_calls.map((c) => c.provider)).toContain("late");
    ro.close();
  });

  it("opens a read transaction on a read-only connection", () => {
    const { store, path } = seeded();
    store.close();
    const ro = openDb(path, { readOnly: true });
    expect(ro.readTransaction(() => ro.get<{ x: number }>("SELECT 1 AS x"))).toEqual({ x: 1 });
    ro.close();
  });

  it("cannot write through the read-only connection", () => {
    const { store, path } = seeded();
    store.close();
    const ro = openReadOnlyStore(path);
    expect(() => (ro as unknown as Store).putPayload("x", "k")).toThrow(/readonly/i);
    ro.close();
  });
});
