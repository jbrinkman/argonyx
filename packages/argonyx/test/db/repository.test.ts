import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { RunState } from "../../src/db/types.js";
import { seeded, tempStore } from "./helpers.js";

const T = "2026-01-01T00:00:00.000Z";

describe("projects", () => {
  it("projectByAlias does not throw when the redactor left the registered detail unreadable (review comment on vibe-arg-19 D4)", () => {
    const { store } = tempStore();
    // The shared redactor turns this name into invalid JSON inside the registered event's detail.
    store.registerProject({
      projectId: "p",
      alias: "ab",
      name: 'password: a"b',
      rootCommit: "abc123",
    });
    const found = store.projectByAlias("ab");
    expect(found?.project.project_id).toBe("p");
    expect(found?.rootCommit).toBeUndefined();
  });

  it("registers, rejects duplicates, and derives status and name", () => {
    const { store } = tempStore();
    expect(store.registerProject({ projectId: "p", alias: "ab", name: "One" })).toEqual({
      ok: true,
    });
    expect(store.registerProject({ projectId: "p", alias: "cd", name: "x" })).toEqual({
      ok: false,
      reason: "project_exists",
    });
    expect(store.registerProject({ projectId: "q", alias: "ab", name: "x" })).toEqual({
      ok: false,
      reason: "alias_taken",
    });
    expect(store.projectStatus("p")).toBe("available");
    store.recordProjectEvent("p", "unavailable", { why: "moved" });
    expect(store.projectStatus("p")).toBe("unavailable");
    store.recordProjectEvent("p", "available");
    store.recordProjectEvent("p", "renamed", { name: "Two" });
    expect(store.projectStatus("p")).toBe("available");
    expect(store.getProject("p")).toMatchObject({ alias: "ab", name: "Two" });
    store.recordProjectEvent("p", "removed");
    expect(store.projectStatus("p")).toBe("removed");
    expect(store.projectStatus("nope")).toBeUndefined();
    expect(store.getProject("nope")).toBeUndefined();
  });
});

describe("runs", () => {
  const input = { projectId: "p1", issueProvider: "file", issueRef: "1", workflow: "w" };

  it("enforces one active run per issue and frees it on finish", () => {
    const { store, runId } = seeded();
    const again = store.createRun(input);
    expect(again).toEqual({ ok: false, reason: "active_run_exists", activeRunId: runId });
    expect(store.findActiveRun("p1", "1")?.run_id).toBe(runId);
    expect(store.createRun({ ...input, issueRef: "2" }).ok).toBe(true);

    store.appendRunEvent({ runId, kind: "finished", outcome: "failed", reason: "boom" });
    expect(store.findActiveRun("p1", "1")).toBeUndefined();
    const next = store.createRun({ ...input, previousRunId: runId });
    expect(next).toMatchObject({ ok: true, runSeq: 2 });
  });

  it("derives state from events in order", () => {
    const { store, runId } = seeded();
    expect(store.getRunState(runId)).toBe("running");
    store.appendRunEvent({ runId, kind: "paused", punchOut: "plan_approval" });
    expect(store.getRunState(runId)).toBe("paused");
    store.appendRunEvent({ runId, kind: "approved", actor: "me" });
    expect(store.getRunState(runId)).toBe("paused");
    store.appendRunEvent({ runId, kind: "resumed" });
    expect(store.getRunState(runId)).toBe("running");
    store.appendRunEvent({ runId, kind: "finished", outcome: "success" });
    expect(store.getRunState(runId)).toBe("success");
    store.appendRunEvent({ runId, kind: "verdict", outcome: "needed_rework" });
    expect(store.getRunState(runId)).toBe("success");
    expect(store.getRunState("missing")).toBeUndefined();
    expect(store.listRunsByState("success").map((r) => r.run_id)).toEqual([runId]);
    expect(store.listRunsByState("running")).toEqual([]);
  });

  it("lists runs by derived state, optionally scoped to a project", () => {
    const { store, runId: running } = seeded("1");
    store.registerProject({ projectId: "p2", alias: "oth", name: "Other" });
    const start = (projectId: string, issueRef: string): string => {
      const r = store.createRun({ projectId, issueProvider: "file", issueRef, workflow: "w" });
      if (!r.ok) throw new Error("seed failed");
      return r.runId;
    };
    const paused = start("p1", "2");
    store.appendRunEvent({ runId: paused, kind: "paused", punchOut: "plan_approval" });
    const resumed = start("p1", "3");
    store.appendRunEvent({ runId: resumed, kind: "paused" });
    store.appendRunEvent({ runId: resumed, kind: "resumed" });
    const failed = start("p1", "4");
    store.appendRunEvent({ runId: failed, kind: "finished", outcome: "failed" });
    const otherDone = start("p2", "1");
    store.appendRunEvent({ runId: otherDone, kind: "finished", outcome: "success" });
    const ids = (state: RunState, projectId?: string) =>
      store.listRunsByState(state, projectId).map((r) => r.run_id);

    expect(ids("running")).toEqual([running, resumed]);
    expect(ids("paused")).toEqual([paused]);
    expect(ids("failed")).toEqual([failed]);
    expect(ids("success")).toEqual([otherDone]);
    expect(ids("success", "p1")).toEqual([]);
    expect(ids("running", "p2")).toEqual([]);
    expect(ids("failed", "p1")).toEqual([failed]);
    expect(ids("cancelled")).toEqual([]);
  });

  it("rejects non-verdict events on a finished run", () => {
    const { store, runId } = seeded();
    store.appendRunEvent({ runId, kind: "finished", outcome: "failed" });
    expect(() => store.appendRunEvent({ runId, kind: "paused" })).toThrow(/already finished/);
    expect(() => store.appendRunEvent({ runId, kind: "resumed" })).toThrow(/already finished/);
    expect(() => store.appendRunEvent({ runId, kind: "finished", outcome: "success" })).toThrow(
      /already finished/,
    );
    expect(store.getRunState(runId)).toBe("failed");
    store.appendRunEvent({ runId, kind: "verdict", outcome: "accepted" });
    expect(store.getRunState(runId)).toBe("failed");
  });

  it("rejects a finished event without a terminal outcome", () => {
    const { store, runId } = seeded();
    expect(() => store.appendRunEvent({ runId, kind: "finished" })).toThrow(/outcome/);
    expect(() => store.appendRunEvent({ runId, kind: "finished", outcome: "paused" })).toThrow();
    expect(store.getRunState(runId)).toBe("running");
  });

  it("counts consecutive interrupted runs back through previous_run_id and resets", () => {
    const { store, runId } = seeded();
    expect(store.consecutiveInterruptedRuns("p1", "1")).toBe(0);
    store.appendRunEvent({ runId, kind: "finished", outcome: "interrupted" });
    expect(store.consecutiveInterruptedRuns("p1", "1")).toBe(1);
    const r2 = store.createRun({ ...input, previousRunId: runId });
    if (!r2.ok) throw new Error("x");
    store.appendRunEvent({ runId: r2.runId, kind: "finished", outcome: "interrupted" });
    expect(store.consecutiveInterruptedRuns("p1", "1")).toBe(2);
    const r3 = store.createRun({ ...input, previousRunId: r2.runId });
    if (!r3.ok) throw new Error("x");
    store.appendRunEvent({ runId: r3.runId, kind: "finished", outcome: "success" });
    expect(store.consecutiveInterruptedRuns("p1", "1")).toBe(0);
    const r4 = store.createRun({ ...input, previousRunId: r3.runId });
    if (!r4.ok) throw new Error("x");
    store.appendRunEvent({ runId: r4.runId, kind: "finished", outcome: "interrupted" });
    expect(store.consecutiveInterruptedRuns("p1", "1")).toBe(1);
  });

  it("records definitions and redacts reasons", () => {
    const { store, runId } = seeded();
    store.recordRunDefinitions(runId, [
      {
        kind: "agent",
        name: "builder",
        sourceLayer: "built_in",
        contentHash: "c",
        statusHash: "s",
        evalStatus: "never_evaluated",
      },
    ]);
    store.appendRunEvent({ runId, kind: "paused", reason: "token=abc123" });
    const exported = store.exportRun(runId);
    expect(exported?.definitions).toHaveLength(1);
    expect(exported?.events[1]?.reason).toBe("token=[REDACTED]");
  });
});

describe("steps, llm calls, tools", () => {
  it("records steps and the latest result per step key", () => {
    const { store, runId } = seeded();
    const s1 = store.startStep({
      runId,
      path: "build",
      stepKey: "build",
      kind: "agent",
      agent: "builder",
    });
    const h1 = store.putPayload('{"v":1}', "result");
    store.appendStepEvent({ stepId: s1, kind: "finished", outcome: "fail", resultHash: h1 });
    const s2 = store.startStep({
      runId,
      path: "build",
      stepKey: "build",
      kind: "agent",
      attempt: 2,
    });
    const h2 = store.putPayload('{"v":2}', "result");
    store.appendStepEvent({ stepId: s2, kind: "finished", outcome: "pass", resultHash: h2 });
    const s3 = store.startStep({ runId, path: "x", stepKey: "other", kind: "check" });
    store.appendStepEvent({ stepId: s3, kind: "skipped" });
    expect([...store.stepResults(runId)]).toEqual([["build", h2]]);
    expect(() => store.appendStepEvent({ stepId: "nope", kind: "started" })).toThrow(
      /unknown step/,
    );
  });

  it("stores messages once and tool calls with decisions", () => {
    const { store, runId } = seeded();
    const stepId = store.startStep({ runId, path: "a", stepKey: "a", kind: "agent" });
    const promptId = store.upsertPromptVersion({
      agent: "builder",
      sourceLayer: "project",
      promptText: "You are x",
      settings: { t: 1 },
    });
    const other = store.upsertPromptVersion({
      agent: "builder",
      sourceLayer: "project",
      promptText: "You are x",
      settings: { t: 2 },
    });
    expect(other).not.toBe(promptId);
    const call = (usage = { input: 5, output: 5 }) =>
      store.recordLlmCall({
        stepId,
        provider: "p",
        model: "m",
        promptVersionId: promptId,
        usage,
        startedAt: T,
        endedAt: T,
        stopReason: "stop",
      });
    const c1 = call();
    const history = [{ role: "user", content: "hi" }];
    expect(store.recordMessages(c1, history)).toHaveLength(1);
    store.recordMessage({ llmCallId: c1, role: "assistant", content: "calling tool" });
    store.recordMessage({ llmCallId: c1, role: "tool_result", content: "result Bearer abc.def" });
    const c2 = call();
    const resent = [
      ...history,
      { role: "assistant", content: "calling tool" },
      { role: "tool_result", content: "result Bearer abc.def" },
      { role: "user", content: "next" },
    ];
    expect(store.recordMessages(c2, resent)).toHaveLength(1);
    const exported = store.exportRun(runId);
    expect(exported?.messages.map((m) => [m.seq, m.role, m.llm_call_id === c2])).toEqual([
      [0, "user", false],
      [1, "assistant", false],
      [2, "tool_result", false],
      [3, "user", true],
    ]);
    const result = exported?.messages[2]?.content_hash ?? "";
    expect(store.getPayload(result)).toBe("result Bearer [REDACTED]");

    store.recordToolCall({
      stepId,
      llmCallId: c1,
      tool: "bash",
      args: { cmd: "ls" },
      result: "ok",
      decision: "allow",
      startedAt: T,
      endedAt: T,
    });
    store.recordToolCall({
      stepId,
      tool: "rm",
      args: { p: "/" },
      decision: "deny",
      denyReason: "not allowed",
      isError: true,
      startedAt: T,
      endedAt: T,
    });
    const calls = store.exportRun(runId)?.tool_calls ?? [];
    expect(calls.map((c) => [c.tool, c.decision, c.is_error, c.result_hash === null])).toEqual([
      ["bash", "allow", 0, false],
      ["rm", "deny", 1, true],
    ]);
    expect(store.getPayload(calls[0]?.args_hash ?? "")).toBe('{"cmd":"ls"}');
  });
});

describe("checks, intents, events, schedule", () => {
  it("records guard, gate, and plan results", () => {
    const { store, runId } = seeded();
    const stepId = store.startStep({ runId, path: "g", stepKey: "g", kind: "check" });
    store.recordGuardResult({
      stepId,
      guard: "scope",
      phase: "post",
      outcome: "retry",
      reason: "out of scope",
      evidence: { files: ["a"] },
    });
    store.recordGateRun({
      stepId,
      name: "test",
      command: "pnpm test",
      shell: "sh",
      exitCode: 1,
      durationMs: 5,
      timedOut: false,
      output: "fail",
      worktreeUnchanged: true,
    });
    store.recordPlanRevision({
      stepId,
      revision: 1,
      specText: "spec",
      planText: "plan",
      reason: "initial",
    });
    const e = store.exportRun(runId);
    expect(e?.guard_results[0]).toMatchObject({
      guard: "scope",
      outcome: "retry",
      step_id: stepId,
    });
    expect(e?.gate_runs[0]).toMatchObject({ exit_code: 1, timed_out: 0, worktree_unchanged: 1 });
    expect(e?.plan_revisions[0]).toMatchObject({ revision: 1 });
    expect(store.getPayload(e?.gate_runs[0]?.command_hash ?? "")).toBe("pnpm test");
  });

  it("makes intents idempotent per run and key", () => {
    const { store, runId } = seeded();
    const a = store.beginIntent({ runId, actionKey: "pr", kind: "create_pr" });
    expect(a).toMatchObject({ created: true, state: "pending" });
    expect(store.beginIntent({ runId, actionKey: "pr", kind: "create_pr" })).toEqual({
      ...a,
      created: false,
    });
    const b = store.beginIntent({ runId, actionKey: "comment", kind: "comment" });
    expect(store.pendingIntents(runId).map((i) => i.action_key)).toEqual(["pr", "comment"]);
    store.appendIntentEvent(a.intentId, "done", "pr#7");
    expect(store.getIntent(a.intentId)).toMatchObject({ state: "done", effect_ref: "pr#7" });
    store.appendIntentEvent(b.intentId, "failed");
    expect(store.pendingIntents(runId)).toEqual([]);
    expect(store.getIntent("x")).toBeUndefined();
  });

  it("stores limit events with the notice as a payload, newest first", () => {
    const { store, runId } = seeded();
    const base = {
      projectId: "p1",
      scope: "run",
      value: "5",
      source: "default",
      consequence: "paused",
    };
    store.recordLimitEvent({
      ...base,
      runId,
      limitKey: "max_steps",
      locator: "settings.yaml:3",
      ceiling: "10",
      notice: "limit one",
    });
    store.recordLimitEvent({ ...base, limitKey: "max_concurrent", notice: "limit two" });
    const events = store.recentLimitEvents("p1");
    expect(events.map((e) => e.limit_key)).toEqual(["max_concurrent", "max_steps"]);
    expect(events[0]?.run_id).toBeNull();
    expect(events[1]).toMatchObject({
      scope: "run",
      value: "5",
      source: "default",
      locator: "settings.yaml:3",
      ceiling: "10",
      consequence: "paused",
    });
    expect(store.getPayload(events[1]?.notice_hash ?? "")).toBe("limit one");
    expect(store.recentLimitEvents("other")).toEqual([]);
    expect(store.recentLimitEvents("p1", "2999-01-01T00:00:00Z")).toEqual([]);
  });

  it("records provider events", () => {
    const { store, path } = seeded();
    store.recordProviderEvent({
      projectId: "p1",
      issueRef: "1",
      kind: "marker_changed",
      marker: "trigger",
      actor: "me",
      detail: { from: null },
    });
    store.recordProviderEvent({
      projectId: "p1",
      kind: "poll_error",
      detail: { error: "token=abc" },
    });
    store.close();
    const raw = new DatabaseSync(path, { readOnly: true });
    const rows = raw
      .prepare("SELECT kind, marker, actor, detail FROM provider_events ORDER BY rowid")
      .all();
    raw.close();
    expect(rows).toEqual([
      { kind: "marker_changed", marker: "trigger", actor: "me", detail: '{"from":null}' },
      { kind: "poll_error", marker: null, actor: null, detail: '{"error":"token=[REDACTED]"}' },
    ]);
  });

  it("stores schedule rows in place", () => {
    const { store } = seeded();
    expect(store.getPollSchedule("p1")).toBeUndefined();
    const w = {
      project_id: "p1",
      issue_ref: "9",
      next_check_at: "2026-01-02",
      backoff_minutes: 5,
      last_updated_at: T,
    };
    store.setWaitingIssue(w);
    store.setWaitingIssue({ ...w, issue_ref: "10", next_check_at: "2026-02-01" });
    expect(store.dueWaitingIssues("p1", "2026-01-15").map((r) => r.issue_ref)).toEqual(["9"]);
    store.setWaitingIssue({ ...w, next_check_at: "2026-03-01" });
    expect(store.getWaitingIssue("p1", "9")?.next_check_at).toBe("2026-03-01");
    store.clearWaitingIssue("p1", "9");
    expect(store.getWaitingIssue("p1", "9")).toBeUndefined();
  });
});
