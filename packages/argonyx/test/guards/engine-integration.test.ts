import { expect, test } from "vitest";
import type { Gate } from "../../src/config/project-settings.js";
import { DEFAULT_PROJECT_SETTINGS } from "../../src/config/project-settings.js";
import { executeRun } from "../../src/engine/interpreter.js";
import { guardEngineDeps } from "../../src/guards/engine-deps.js";
import { tempDir } from "../db/helpers.js";
import { fakeMachine } from "../support/core-deps.js";
import { exported, harness } from "../support/engine/harness.js";
import { fake, fakeCommands } from "../support/fake-commands.js";
import { logSubjects, tempRepo, write } from "../support/fake-repo-fixture.js";

const node = fake;
const OK: Gate = { name: "lint", run: node("ok") };
const BAD: Gate = { name: "tests", run: node("fail", "broken_test") };

const WF = `name: t
steps:
  - id: build
    agent: builder
    gates: final
    commit: true
    guards:
      post: [schema, scope, no_binaries]
`;

function rig(finalGates: Gate[], script: NonNullable<Parameters<typeof harness>[0]["script"]>) {
  const repo = tempRepo();
  const settings = {
    ...DEFAULT_PROJECT_SETTINGS,
    gates: { after_each_task: [], final: finalGates },
    protected_paths: [".github/**"],
  };
  const h = harness({
    workflow: WF,
    script,
    deps: {
      projectSettings: settings,
      ...guardEngineDeps(settings, {
        git: repo.git,
        machine: fakeMachine(fakeCommands(), tempDir()),
      }),
    },
  });
  h.ctx.worktreePath = repo.dir;
  h.ctx.baseSha = repo.base;
  return { h, repo };
}

test("[engine-integration] a builder that edits a protected path fails the run with the origin step recorded", async () => {
  const { h, repo } = rig([OK], {
    builder: [
      (spec) => {
        write(spec.cwd, ".github/workflows/ci.yml", "evil\n");
        return { ok: { status: "pass", commit_message: "feat: sneak" } };
      },
    ],
  });
  const out = await executeRun(h.deps, h.ctx);
  const step = exported(h.store, h.runId).steps.at(-1);
  expect(out).toMatchObject({ state: "failed", originStepId: step?.step_id });
  expect(out.state === "failed" && out.reason).toContain("guard_failed:scope");
  expect(h.scripted.calls).toHaveLength(1);
  expect(logSubjects(repo.repo).join("\n")).not.toContain("sneak");
});

test("[engine-integration] a builder that edits an in-scope file and passes gates completes with a commit", async () => {
  const { h, repo } = rig([OK], {
    builder: [
      (spec) => {
        write(spec.cwd, "src/feature.ts", "export const x = 1;\n");
        return { ok: { status: "pass", commit_message: "feat: add feature" } };
      },
    ],
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toEqual({ state: "success" });
  expect(logSubjects(repo.repo)[0]).toBe("feat: add feature");
  const gates = exported(h.store, h.runId).gate_runs;
  expect(gates.map((g) => g.name)).toEqual(["lint"]);
});

test("[engine-integration] gate results reach the agent through addInputs, and a pass over a failing gate is retried", async () => {
  const { h } = rig([BAD], {
    builder: [{ ok: { status: "pass" } }, { ok: { status: "fail", summary: "tests are red" } }],
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(2);
  expect(h.scripted.calls[0]?.task).toContain("tests: FAILED");
  expect(h.scripted.calls[0]?.task).toContain("broken_test");
  expect(h.scripted.calls[1]?.task).toContain("the reported status must be fail");
});

test("[engine-integration] a final list with no gates fails the run with no_gates_configured", async () => {
  const { h } = rig([], { builder: [{ ok: { status: "pass" } }] });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(out.state === "failed" && out.reason).toContain("no_gates_configured");
  expect(h.scripted.calls).toHaveLength(0);
});

test("[engine-integration] one snapshot is taken for a two-attempt step and both attempts' guards receive it", async () => {
  const { h } = rig([OK], {
    builder: [{ ok: { status: "pass" } }],
  });
  const snapshots: string[] = [];
  const real = h.deps.snapshot;
  h.deps.snapshot = async (wt) => {
    snapshots.push(wt);
    return real ? real(wt) : { head: "", files: {} };
  };
  const seen: unknown[] = [];
  const guards = h.deps.guards;
  let first = true;
  h.deps.guards = {
    resolve(entry) {
      const guard = guards.resolve(entry);
      if (!guard || entry !== "schema") return guard;
      return {
        name: guard.name,
        async evaluate(input) {
          seen.push(input.snapshotBefore);
          if (first) {
            first = false;
            return { outcome: "retry", reason: "once more" };
          }
          return guard.evaluate(input);
        },
      };
    },
  };
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toEqual({ state: "success" });
  expect(h.scripted.calls).toHaveLength(2);
  expect(snapshots).toHaveLength(1);
  expect(seen).toHaveLength(2);
  expect(seen[0]).toBeDefined();
  expect(seen[1]).toBe(seen[0]);
});

test("[engine-integration] a write the policy denies is refused through the engine's beforeToolCall and recorded", async () => {
  let decision: unknown;
  const { h } = rig([OK], {
    builder: [
      (_spec, _call, hooks) => {
        // The engine's hook is synchronous here: the recorder wraps the synchronous policy.
        decision = hooks.beforeToolCall?.({
          toolCallId: "tc1",
          toolName: "write",
          input: { path: ".github/x.yml" },
        });
        return { ok: { status: "pass" } };
      },
    ],
  });
  await executeRun(h.deps, h.ctx);
  expect(decision).toMatchObject({ allow: false });
  const calls = exported(h.store, h.runId).tool_calls;
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ tool: "write", decision: "deny" });
  expect(calls[0]?.deny_reason).toContain("protected");
});

test("[engine-integration] a file a guard flagged on attempt 1 is still judged on attempt 2 when the agent leaves it alone", async () => {
  const { h, repo } = rig([OK], {
    builder: [
      (spec, call) => {
        if (call === 1) write(spec.cwd, "assets/logo.png", Buffer.from([0x89, 0x50, 0x00, 0x47]));
        return { ok: { status: "pass", commit_message: "feat: add logo" } };
      },
    ],
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(out.state === "failed" && out.reason).toContain("attempts_exhausted");
  expect(h.scripted.calls).toHaveLength(3);
  expect(logSubjects(repo.repo).join("\n")).not.toContain("add logo");
});
