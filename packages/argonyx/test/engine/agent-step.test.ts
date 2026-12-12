import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { executeRun, resumeRun } from "../../src/engine/interpreter.js";
import { exported, harness, runEvents, stepRows } from "../support/engine/harness.js";

const ONE = `name: t
steps:
  - id: build
    agent: builder
`;
const COMMIT = `${ONE}    commit: true\n`;
const ONE_ATTEMPT = {
  max_attempts: { value: 1, source: "user_settings" as const, locator: "settings.yaml" },
};

test("[agent-step] an explicit model overrides the tier", async () => {
  const h = harness({
    workflow: ONE,
    agents: { builder: { model: "fake/explicit", tier: "mid" } },
    script: { builder: [{ ok: {} }] },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.scripted.calls[0]?.model).toBe("fake/explicit");
});

test("[agent-step] a tier resolves through the profile", async () => {
  const h = harness({
    workflow: ONE,
    script: { builder: [{ ok: {} }] },
    tiers: { mid: "p/mid-model" },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.scripted.calls[0]?.model).toBe("p/mid-model");
});

test("[agent-step] an unmapped tier fails the step with a message naming the profile and tier", async () => {
  const h = harness({ workflow: ONE, script: { builder: [{ ok: {} }] }, tiers: {} });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  const reason = out.state === "failed" ? out.reason : "";
  expect(reason).toContain('profile "test"');
  expect(reason).toContain('tier "mid"');
  expect(h.scripted.calls).toHaveLength(0);
});

test("[agent-step] a model not on a non-empty allowed_models list fails the step before any runner call", async () => {
  const h = harness({
    workflow: ONE,
    script: { builder: [{ ok: {} }] },
    allowedModels: ["approved/model"],
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(out.state === "failed" ? out.reason : "").toContain("allowed_models");
  expect(h.scripted.calls).toHaveLength(0);
});

test("[agent-step] a model on the allowed_models list runs", async () => {
  const h = harness({
    workflow: ONE,
    script: { builder: [{ ok: {} }] },
    allowedModels: ["fake/mid-model"],
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
});

test("[agent-step] the runner receives the agent definition, the worktree, and the resolved timeout", async () => {
  const h = harness({
    workflow: ONE,
    agents: {
      builder: {
        tools: ["read", "bash"],
        projectContext: true,
        prompt: "BUILD IT",
        result: { type: "object", required: ["x"] },
      },
    },
    script: { builder: [{ ok: { x: 1 } }] },
  });
  await executeRun(h.deps, h.ctx);
  const spec = h.scripted.calls[0];
  expect(spec).toMatchObject({
    name: "builder",
    cwd: h.worktree,
    promptAppend: "BUILD IT",
    tools: ["read", "bash"],
    contextFiles: "project",
    resultSchema: { type: "object", required: ["x"] },
    limits: { stepTimeoutMs: 600_000, maxResultRetries: 2 },
  });
});

test("[agent-step] invalid_result and timeout retry up to max_attempts with the reason passed as feedback", async () => {
  const h = harness({
    workflow: ONE,
    script: {
      builder: [{ invalid: ["missing field x"] }, { timeout: true }, { ok: { done: true } }],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  const tasks = h.scripted.calls.map((c) => c.task);
  expect(tasks).toHaveLength(3);
  expect(tasks[0]).not.toContain("## feedback");
  expect(tasks[1]).toContain(
    "## feedback\nThe previous attempt submitted an invalid result: missing field x",
  );
  expect(tasks[2]).toContain("## feedback\nThe previous attempt timed out");
  // One step row per attempt, numbered.
  expect(stepRows(h.store, h.runId, "build").map((s) => s.attempt)).toEqual([1, 2, 3]);
});

test("[agent-step] exhausting attempts applies the default on_exhausted, which fails the run", async () => {
  const h = harness({ workflow: ONE, script: { builder: [{ invalid: ["still bad"] }] } });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(out.state === "failed" ? out.reason : "").toContain("attempts_exhausted:build");
  expect(h.scripted.calls).toHaveLength(3);
});

test("[agent-step] a model error is a retryable failure", async () => {
  const h = harness({ workflow: ONE, script: { builder: [{ error: "overloaded" }, { ok: {} }] } });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.calls[1]?.task).toContain("The previous attempt failed: overloaded");
});

test("[agent-step] the stored envelope and artifact payloads are retrievable by hash and equal the agent output", async () => {
  const envelope = { summary: "did it", artifact: "# The artifact\nline two" };
  const h = harness({ workflow: ONE, script: { builder: [{ ok: envelope }] } });
  await executeRun(h.deps, h.ctx);
  const hash = h.store.stepResults(h.runId).get("build") as string;
  expect(JSON.parse(h.store.getPayload(hash) as string)).toEqual(envelope);
  const artifactHash = h.store.putPayload(envelope.artifact, "artifact");
  expect(h.store.getPayload(artifactHash)).toBe(envelope.artifact);
  expect(exported(h.store, h.runId).payload_hashes).toContain(hash);
});

test("[agent-step] later steps receive the exact stored artifact and the run input by reference", async () => {
  const artifact = "exact   text\nwith  odd spacing é";
  const h = harness({
    workflow: `name: t
steps:
  - id: plan-it
    agent: planner
  - id: build
    agent: builder
    inputs:
      plan: "\${{ steps.plan-it.artifact }}"
      issue: "\${{ run.input }}"
      mode: fast
`,
    script: { planner: [{ ok: { artifact } }], builder: [{ ok: {} }] },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const task = h.scripted.callsFor("builder")[0]?.task ?? "";
  expect(task).toContain(`## plan\n${artifact}`);
  expect(task).toContain("## issue\nAdd export\n\nPlease add an export button.");
  expect(task).toContain("## mode\nfast");
});

test("[agent-step] an input that references a step with no artifact fails the step", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - id: plan-it
    agent: planner
  - id: build
    agent: builder
    inputs:
      plan: "\${{ steps.plan-it.artifact }}"
`,
    script: { planner: [{ ok: { no: "artifact" } }], builder: [{ ok: {} }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(out.state === "failed" ? out.reason : "").toContain("unresolved_input:plan");
  expect(h.scripted.callsFor("builder")).toHaveLength(0);
});

test("[agent-step] a step with commit true commits through deps.commitAccepted after its post guards pass, and a success records the SHA", async () => {
  const order: string[] = [];
  const h = harness({
    workflow: `${COMMIT}    guards:\n      post: [verify]\n`,
    script: { builder: [{ ok: { commit_message: "feat: add export" } }] },
    guards: {
      verify: [
        () => {
          order.push("guard");
          return { outcome: "pass", reason: "ok" };
        },
      ],
    },
    deps: {
      commitAccepted: async (path, message) => {
        order.push(`commit:${message}`);
        expect(path).toBeTruthy();
        return { ok: true, sha: "abc123" };
      },
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(order).toEqual(["guard", "commit:feat: add export"]);
  const [row] = stepRows(h.store, h.runId, "build");
  expect(row?.events.at(-1)).toMatchObject({
    kind: "finished",
    outcome: "completed",
    reason: "commit abc123",
  });
});

test("[agent-step] a commit failure retries the step with the failure text as feedback", async () => {
  let n = 0;
  const h = harness({
    workflow: COMMIT,
    script: { builder: [{ ok: { commit_message: "feat: x" } }] },
    deps: {
      commitAccepted: async () =>
        ++n === 1
          ? { ok: false, feedback: "pre-commit hook failed: lint error in a.ts" }
          : { ok: true, sha: "def456" },
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.calls[1]?.task).toContain(
    "## feedback\npre-commit hook failed: lint error in a.ts",
  );
});

test("[agent-step] a step without commit never calls commitAccepted", async () => {
  let called = false;
  const h = harness({
    workflow: ONE,
    script: { builder: [{ ok: {} }] },
    deps: {
      commitAccepted: async () => {
        called = true;
        return { ok: true, sha: "x" };
      },
    },
  });
  await executeRun(h.deps, h.ctx);
  expect(called).toBe(false);
});

test("[agent-step] skills are written outside the worktree and removed when the step ends", async () => {
  const seen: string[] = [];
  const h = harness({
    workflow: ONE,
    agents: { builder: { skills: ["style"] } },
    script: {
      builder: [
        (spec) => {
          seen.push(...(spec.skills ?? []));
          return { ok: {} };
        },
      ],
    },
  });
  h.deps.definitions.skills.set("style", {
    kind: "skill",
    name: "style",
    description: "style guide",
    body: "Use tabs.",
    provenance: {
      layer: "user",
      locator: "skills/style/SKILL.md",
      contentHash: "h",
      statusHash: "h",
    },
  });
  const { existsSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  let content = "";
  const original = h.deps.runAgent;
  h.deps.runAgent = (async (spec, hooks, signal, options) => {
    content = readFileSync(join(spec.skills?.[0] ?? "", "SKILL.md"), "utf8");
    return original(spec, hooks, signal, options);
  }) as typeof original;
  await executeRun(h.deps, h.ctx);
  expect(content).toContain("Use tabs.");
  expect(seen[0]?.startsWith(h.worktree)).toBe(false);
  expect(existsSync(seen[0] ?? "")).toBe(false);
});

test("[agent-step] an unknown agent fails the run", async () => {
  const h = harness({ workflow: ONE });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "unknown_agent:builder",
  });
  void ONE_ATTEMPT;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("[agent-step] the skills directory is removed when writing a skill throws", async () => {
  const h = harness({
    workflow: ONE,
    agents: { builder: { skills: ["a", "a/SKILL.md"] } },
    script: { builder: [{ ok: {} }] },
  });
  for (const name of ["a", "a/SKILL.md"]) {
    h.deps.definitions.skills.set(name, {
      kind: "skill",
      name,
      description: "d",
      body: "b",
      provenance: { layer: "user", locator: `skills/${name}`, contentHash: "h", statusHash: "h" },
    });
  }
  // A private temp root, made after the harness so it holds only what the skills writer creates
  // (the harness's open database file would block removing it on Windows).
  const root = mkdtempSync(join(tmpdir(), "argonyx-test-root-"));
  try {
    vi.stubEnv("TMPDIR", root);
    vi.stubEnv("TEMP", root);
    vi.stubEnv("TMP", root);
    // The second skill's directory is the first skill's SKILL.md file, so creating it throws.
    await expect(executeRun(h.deps, h.ctx)).rejects.toThrow();
    expect(readdirSync(root)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

const PAUSE_ON_EXHAUST = `name: t
punch_outs:
  fix-it: { message: "Fix the cause, then approve to retry" }
steps:
  - id: build
    agent: builder
    on_exhausted: fix-it
`;

test("[agent-step-exhausted-pauses] exhausted attempts with on_exhausted leave the run paused at the punch-out, not failed", async () => {
  const h = harness({
    workflow: PAUSE_ON_EXHAUST,
    script: { builder: [{ invalid: ["still bad"] }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({
    state: "paused",
    punchOut: "fix-it",
    message: "Fix the cause, then approve to retry",
  });
  expect(h.store.getRunState(h.runId)).toBe("paused");
  expect(h.scripted.calls).toHaveLength(3);
  const [paused] = runEvents(h.store, h.runId, "paused");
  expect(paused?.punch_out).toBe("fix-it");
  expect(JSON.parse(paused?.detail ?? "{}").resume).toEqual({
    kind: "retry",
    path: "0",
    budgetKey: "0",
  });
  expect(runEvents(h.store, h.runId, "failed")).toHaveLength(0);
});

test("[budget-grant] approving the exhausted-step punch-out gives the step a full fresh max_attempts before it exhausts again", async () => {
  const h = harness({
    workflow: PAUSE_ON_EXHAUST,
    // Every attempt is invalid until the operator fixes the cause; the last entry repeats.
    script: { builder: [{ invalid: ["still bad"] }] },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "fix-it" });
  expect(h.scripted.calls).toHaveLength(3);

  // A grant gives three more attempts (max_attempts is 3 in the harness), then a second pause.
  const again = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "frank" });
  expect(again).toMatchObject({ state: "paused", punchOut: "fix-it" });
  expect(h.scripted.calls).toHaveLength(6);
  expect(runEvents(h.store, h.runId, "budget_granted")).toHaveLength(1);
});

test("[budget-grant] after approval a step that now succeeds completes the run", async () => {
  const h = harness({
    workflow: PAUSE_ON_EXHAUST,
    script: {
      builder: [{ invalid: ["bad"] }, { invalid: ["bad"] }, { invalid: ["bad"] }, { ok: {} }],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused" });
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(4);
});

test("[unchanged-failure] an agent step without on_exhausted, or with on_exhausted: fail, still fails the run on exhaustion", async () => {
  const plain = harness({ workflow: ONE, script: { builder: [{ invalid: ["bad"] }] } });
  expect(await executeRun(plain.deps, plain.ctx)).toMatchObject({ state: "failed" });
  expect(runEvents(plain.store, plain.runId, "paused")).toHaveLength(0);

  const explicit = harness({
    workflow: PAUSE_ON_EXHAUST.replace("on_exhausted: fix-it", "on_exhausted: fail"),
    script: { builder: [{ invalid: ["bad"] }] },
  });
  const out = await executeRun(explicit.deps, explicit.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(out.state === "failed" ? out.reason : "").toContain("attempts_exhausted:build");
  expect(explicit.scripted.calls).toHaveLength(3);
});

test("[agent-step-exhausted-pauses] an agent step inside a loop with on_exhausted pauses at the punch-out and approval grants a fresh budget", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  fix-it: { message: "Fix the cause" }
steps:
  - loop: lp
    max_iterations: 2
    until: "\${{ steps.work.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - id: work
        agent: worker
        on_exhausted: fix-it
`,
    script: {
      worker: [
        { invalid: ["bad"] },
        { invalid: ["bad"] },
        { invalid: ["bad"] },
        { ok: { status: "done" } },
      ],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "fix-it" });
  expect(h.scripted.callsFor("worker")).toHaveLength(3);
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(h.scripted.callsFor("worker")).toHaveLength(4);
});
