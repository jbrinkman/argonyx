import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { addSecretValue, resetSharedRedactor } from "../../src/db/redact.js";
import type { GuardRegistry } from "../../src/engine/guards.js";
import { executeRun, resumeRun } from "../../src/engine/interpreter.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { scopeGuard } from "../../src/guards/scope.js";
import { gitWorktree, restoreRefName } from "../../src/plan/worktree.js";
import { fakeGuards } from "../support/engine/fake-guards.js";
import { harness, runEvents } from "../support/engine/harness.js";
import type { Reply } from "../support/engine/scripted-agents.js";
import { FakeGit } from "../support/fake-git.js";

// The restore ref is kept on the run's repository (FakeGit), so these tests read it there.
const SCOPE = ["src/**"];
const IN_SCOPE = "src/feature.ts";
const STRAY = "notes/stray.md";
const ok = { ok: { artifact: "done", commit_message: "feat: add feature" } };

function withScope(inner: GuardRegistry): GuardRegistry {
  return {
    resolve(entry) {
      if (entry !== "scope") return inner.resolve(entry);
      const guard = scopeGuard();
      return {
        name: guard.name,
        evaluate: (input) => guard.evaluate({ ...input, taskScope: SCOPE }),
      };
    },
  };
}

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

const SCOPED = `name: t
punch_outs:
  review: { message: "Scope failed; approve to retry?" }
steps:
  - id: build
    agent: builder
    guards:
      post: [scope]
    on_exhausted: review
`;

const SCOPED_THEN_FAILING = `${SCOPED}  - id: ship
    kind: actions
    actions:
      - nope: {}
`;

/** Two attempts write a stray file and fail the scope guard, then the granted attempt is clean. */
const straySteps: Reply[] = [
  (spec, call) => {
    if (call < 3) write(spec.cwd, { [IN_SCOPE]: "export const x = 2;\n", [STRAY]: "stray\n" });
    return ok;
  },
];

function scopeRun(workflow: string) {
  const git = new FakeGit();
  const h = harness({
    workflow,
    script: { builder: straySteps },
    limits: { max_attempts: { value: 2, source: "user_settings", locator: "settings.yaml" } },
    deps: { guards: withScope(fakeGuards({})) },
  });
  git.createRepo(h.worktree, { files: { [IN_SCOPE]: "export const x = 1;\n" } });
  h.deps.worktree = gitWorktree((p) => snapshotWorktree(p, git), git);
  h.deps.snapshot = (p) => snapshotWorktree(p, git);
  const refs = () => git.repoAt(h.worktree).pins;
  return { h, git, refs };
}

test("[engine-pin] AC1: a scope-failure pause pins the saved tree under the run's restore ref", async () => {
  const { h, refs } = scopeRun(SCOPED);
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "review" });
  const detail = JSON.parse(runEvents(h.store, h.runId, "paused")[0]?.detail ?? "{}") as {
    resume?: { restoreTree?: string };
  };
  expect(refs().get(restoreRefName(h.runId))).toBe(detail.resume?.restoreTree);
});

test("[engine-pin] AC2: no restore ref remains after the pause is approved and the run succeeds", async () => {
  const { h, refs } = scopeRun(SCOPED);
  await executeRun(h.deps, h.ctx);
  expect(refs().has(restoreRefName(h.runId))).toBe(true);
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(refs().has(restoreRefName(h.runId))).toBe(false);
});

test("[engine-pin] AC2: no restore ref remains after the pause is rejected", async () => {
  const { h, refs } = scopeRun(SCOPED);
  await executeRun(h.deps, h.ctx);
  expect(refs().has(restoreRefName(h.runId))).toBe(true);
  expect(await resumeRun(h.deps, h.ctx, { kind: "rejected" })).toMatchObject({
    state: "failed",
    reason: "rejected",
  });
  expect(refs().has(restoreRefName(h.runId))).toBe(false);
});

test("[engine-pin] AC2: no restore ref remains when the run concludes as failed after approval", async () => {
  const { h, refs } = scopeRun(SCOPED_THEN_FAILING);
  await executeRun(h.deps, h.ctx);
  const out = await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(out).toMatchObject({ state: "failed" });
  expect(refs().has(restoreRefName(h.runId))).toBe(false);
});

test("[engine-pin] AC2: no restore ref remains when the run is cancelled after approval", async () => {
  const { h, refs } = scopeRun(SCOPED);
  await executeRun(h.deps, h.ctx);
  h.controller.abort();
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "cancelled" });
  expect(refs().has(restoreRefName(h.runId))).toBe(false);
});

test("[engine-pin] a refused pin does not change the pause; it is reported as a notice, not thrown", async () => {
  const { h, git } = scopeRun(SCOPED);
  git.failOn("pinTree", "fatal: refused");
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "paused", punchOut: "review" });
  expect(out.state === "paused" && out.notices?.join("\n")).toMatch(/pin/);
  expect(git.repoAt(h.worktree).pins.has(restoreRefName(h.runId))).toBe(false);
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
});

test("[engine-pin] a refused unpin does not change the run outcome", async () => {
  const { h, git } = scopeRun(SCOPED);
  await executeRun(h.deps, h.ctx);
  git.failOn("unpinRef", "fatal: refused");
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
});

test("[engine-pin] a throwing unpin does not change the run outcome", async () => {
  const { h } = scopeRun(SCOPED);
  await executeRun(h.deps, h.ctx);
  h.deps.worktree.unpin = async () => {
    throw new Error("git timed out");
  };
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
});

test("[engine-pin] a secret in a refused or thrown unpin is redacted in the warning", async () => {
  const secret = "synthetic-secret-value-123";
  addSecretValue(secret);
  try {
    for (const unpin of [
      async () => ({ ok: false as const, error: `fatal: ${secret}` }),
      async (): Promise<never> => {
        throw new Error(`timed out ${secret}`);
      },
    ]) {
      const { h } = scopeRun(SCOPED);
      await executeRun(h.deps, h.ctx);
      h.deps.worktree.unpin = unpin;
      expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
      const logged = h.warnings.filter((w) => w.includes("restore ref"));
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.join("\n")).not.toContain(secret);
    }
  } finally {
    resetSharedRedactor();
  }
});
