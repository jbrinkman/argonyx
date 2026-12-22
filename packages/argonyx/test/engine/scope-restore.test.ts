import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import type { GuardRegistry } from "../../src/engine/guards.js";
import { executeRun, resumeRun } from "../../src/engine/interpreter.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { scopeGuard } from "../../src/guards/scope.js";
import { gitWorktree } from "../../src/plan/worktree.js";
import { fakeGuards, type GuardScript } from "../support/engine/fake-guards.js";
import { fakeWorktree } from "../support/engine/fake-worktree.js";
import { exported, harness, runEvents } from "../support/engine/harness.js";
import type { Reply } from "../support/engine/scripted-agents.js";
import { FakeGit } from "../support/fake-git.js";

// The task's scope for these tests. The real scope guard judges every change against it.
const SCOPE = ["src/**"];
const IN_SCOPE = "src/feature.ts";
const STRAY = "notes/stray.md";
const ok = { ok: { artifact: "done", commit_message: "feat: add feature" } };

/** The real scope guard, given the task scope a plan would supply. Other guards come from `inner`. */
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
    commit: true
    guards:
      post: [scope]
    on_exhausted: review
`;

const SCOPED_THEN_RISKY = `name: t
punch_outs:
  review: { message: "Scope failed; approve to retry?" }
steps:
  - id: build
    agent: builder
    commit: true
    guards:
      post: [scope, risky]
`;

const GUARDED = `name: t
punch_outs:
  review: { message: "Look at this" }
steps:
  - id: build
    agent: builder
    guards:
      post: [risky]
`;

/** One fake worktree shared by the worktree, snapshot, and commit dependencies, with a spy on restore. */
function setup(options: {
  workflow?: string;
  script: Reply[];
  guards?: Record<string, GuardScript[]>;
  /** Use the real scope guard (the default); false leaves `scope` to the scripted `guards`. */
  realScope?: boolean;
}) {
  const fw = fakeWorktree();
  const restore = vi.fn(fw.deps.worktree.restore);
  const h = harness({
    workflow: options.workflow ?? SCOPED,
    script: { builder: options.script },
    limits: { max_attempts: { value: 2, source: "user_settings", locator: "settings.yaml" } },
    deps: {
      ...fw.deps,
      worktree: { ...fw.deps.worktree, restore },
      guards:
        options.realScope === false
          ? fakeGuards(options.guards ?? {})
          : withScope(fakeGuards(options.guards ?? {})),
    },
  });
  return { h, fw, restore };
}

const pausedDetail = (store: ReturnType<typeof setup>["h"]["store"], runId: string) =>
  JSON.parse(runEvents(store, runId, "paused")[0]?.detail ?? "{}") as {
    resume?: Record<string, unknown>;
  };

test("[engine-restore] AC1: after a scope failure and approval, the worktree equals its pre-step state before the next attempt", async () => {
  let strayAtRetry: boolean | undefined;
  let inScopeAtRetry: boolean | undefined;
  const { h, restore } = setup({
    script: [
      (spec, call) => {
        if (call === 3) {
          strayAtRetry = existsSync(join(spec.cwd, STRAY));
          inScopeAtRetry = existsSync(join(spec.cwd, IN_SCOPE));
          return ok;
        }
        write(spec.cwd, { [IN_SCOPE]: "export const x = 1;\n", [STRAY]: "out of scope\n" });
        return ok;
      },
    ],
  });

  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "review" });
  expect(existsSync(join(h.worktree, STRAY))).toBe(true);
  expect(typeof pausedDetail(h.store, h.runId).resume?.restoreTree).toBe("string");

  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  // The approval record says it reset the worktree, so an audit shows the person's edits were dropped.
  expect(JSON.parse(runEvents(h.store, h.runId, "resumed")[0]?.detail ?? "{}")).toEqual({
    restoresWorktree: true,
  });
  expect(restore).toHaveBeenCalledTimes(1);
  expect(strayAtRetry).toBe(false);
  expect(inScopeAtRetry).toBe(false);
  expect(existsSync(join(h.worktree, STRAY))).toBe(false);
  // Two attempts before the pause, then the granted budget's first attempt.
  expect(h.scripted.callsFor("builder")).toHaveLength(3);
});

test("[engine-restore] AC1: over gitWorktree and FakeGit, approval restores a dirty pre-step tree and keeps ignored files", async () => {
  const { h } = setup({
    script: [
      (spec, call) => {
        if (call < 3) write(spec.cwd, { [IN_SCOPE]: "export const x = 2;\n", [STRAY]: "stray\n" });
        return ok;
      },
    ],
  });
  // The chain under test is resumeRun -> gitWorktree.restore -> FakeGit, not the hand-written fake.
  const git = new FakeGit();
  git.createRepo(h.worktree, {
    files: { [IN_SCOPE]: "export const x = 1;\n" },
    ignore: ["cache/"],
  });
  h.deps.worktree = gitWorktree((p) => snapshotWorktree(p, git), git, tmpdir());
  h.deps.snapshot = (p) => snapshotWorktree(p, git);
  // Before the step: a person's uncommitted edit and an ignored build cache.
  write(h.worktree, { [IN_SCOPE]: "export const x = 1.5;\n", "cache/build.bin": "cache\n" });

  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "review" });
  expect(existsSync(join(h.worktree, STRAY))).toBe(true);
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(git.callsTo("restoreTree")).toHaveLength(1);
  expect(existsSync(join(h.worktree, STRAY))).toBe(false);
  expect(readFileSync(join(h.worktree, IN_SCOPE), "utf8")).toBe("export const x = 1.5;\n");
  expect(existsSync(join(h.worktree, "cache", "build.bin"))).toBe(true);
});

test("[engine-restore] AC2: a no-edit retry after approval does not commit the earlier out-of-scope file", async () => {
  const { h, fw } = setup({
    script: [
      (spec, call) => {
        if (call < 3) write(spec.cwd, { [IN_SCOPE]: "export const x = 1;\n", [STRAY]: "stray\n" });
        return ok;
      },
    ],
  });

  await executeRun(h.deps, h.ctx);
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  const committed = fw.committedPaths(h.worktree);
  expect(committed).not.toContain(STRAY);
  expect(committed.every((p) => p.startsWith("src/"))).toBe(true);
});

test("[engine-restore] AC3: a pause that did not come from a scope failure resumes with no restore and keeps human edits", async () => {
  const { h, restore } = setup({
    workflow: GUARDED,
    script: [ok],
    guards: {
      risky: [
        { outcome: "punch_out", reason: "needs eyes", punchOut: "review" },
        { outcome: "pass", reason: "fine now" },
      ],
    },
  });

  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "review" });
  expect(pausedDetail(h.store, h.runId).resume).not.toHaveProperty("restoreTree");
  write(h.worktree, { "notes/human.md": "my hand-written notes\n" });

  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(restore).not.toHaveBeenCalled();
  expect(runEvents(h.store, h.runId, "resumed")[0]?.detail ?? null).toBeNull();
  expect(readFileSync(join(h.worktree, "notes/human.md"), "utf8")).toBe("my hand-written notes\n");
  expect(h.scripted.callsFor("builder")).toHaveLength(2);
});

test("[engine-restore] AC1: a scope guard that itself punches out is a scope failure, and approval restores", async () => {
  const { h, restore } = setup({
    realScope: false,
    script: [
      (spec, call) => {
        if (call === 1) write(spec.cwd, { [STRAY]: "out of scope\n" });
        return ok;
      },
    ],
    guards: {
      scope: [
        { outcome: "punch_out", reason: "scope needs a person", punchOut: "review" },
        { outcome: "pass", reason: "in scope" },
      ],
    },
  });

  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "review" });
  expect(typeof pausedDetail(h.store, h.runId).resume?.restoreTree).toBe("string");
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(restore).toHaveBeenCalledTimes(1);
  expect(existsSync(join(h.worktree, STRAY))).toBe(false);
});

test("[engine-restore] AC1: a scope retry on one attempt and another guard's punch-out on the next still restores on approval", async () => {
  const { h, restore } = setup({
    workflow: SCOPED_THEN_RISKY,
    script: [
      (spec, call) => {
        if (call === 1)
          write(spec.cwd, { [IN_SCOPE]: "export const x = 1;\n", [STRAY]: "stray\n" });
        // The second attempt reverts the stray file, so the scope guard passes.
        if (call === 2) rmSync(join(spec.cwd, STRAY), { force: true });
        return ok;
      },
    ],
    guards: {
      risky: [
        { outcome: "punch_out", reason: "needs eyes", punchOut: "review" },
        { outcome: "pass", reason: "fine now" },
      ],
    },
  });

  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "review" });
  expect(h.scripted.callsFor("builder")).toHaveLength(2);
  // The scope retry on attempt 1 is remembered: the pause carries the tree to restore.
  expect(typeof pausedDetail(h.store, h.runId).resume?.restoreTree).toBe("string");

  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(restore).toHaveBeenCalledTimes(1);
});

test("[engine-restore] a rejected resolution after a scope failure does not restore the worktree", async () => {
  const { h, restore } = setup({
    script: [
      (spec) => {
        write(spec.cwd, { [STRAY]: "stray\n" });
        return ok;
      },
    ],
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused" });
  const out = await resumeRun(h.deps, h.ctx, { kind: "rejected" });
  expect(out).toMatchObject({ state: "failed", reason: "rejected" });
  expect(restore).not.toHaveBeenCalled();
  expect(existsSync(join(h.worktree, STRAY))).toBe(true);
});

test("[engine-restore] a refused restore concludes the run as failed with a reason and nothing is thrown", async () => {
  const { h, restore } = setup({
    script: [
      (spec) => {
        write(spec.cwd, { [STRAY]: "stray\n" });
        return ok;
      },
    ],
  });
  await executeRun(h.deps, h.ctx);
  restore.mockResolvedValueOnce({ ok: false, error: "boom" });

  const out = await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(out.state).toBe("failed");
  expect(out.state === "failed" ? out.reason : "").toContain("boom");
  expect(h.store.getRunState(h.runId)).toBe("failed");
  expect(runEvents(h.store, h.runId, "budget_granted")).toHaveLength(0);
  expect(h.scripted.callsFor("builder")).toHaveLength(2);
});

test("[engine-restore] a scope step whose worktree cannot be fingerprinted fails with a typed reason", async () => {
  const { h, fw } = setup({ script: [ok] });
  fw.makeUnreadable(h.worktree);
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  expect(out.state === "failed" ? out.reason : "").toContain("scope_baseline_failed");
  expect(h.scripted.callsFor("builder")).toHaveLength(0);
  expect(exported(h.store, h.runId).steps).toHaveLength(1);
});
