import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { executeRun } from "../../../src/engine/interpreter.js";
import { exported } from "../../support/engine/harness.js";
import { lim, PASS, planOf, rig, writes } from "./rig.js";

const PLAN = planOf([
  { id: "build", scope: ["src/report/**"] },
  { id: "validate", agent: "validator", deps: ["build"], scope: ["lib/**"] },
]);

const FIX = (scopeFrom: string) => `  - id: fix
    agent: builder
    commit: true
    scope_from: ${scopeFrom}
    guards:
      post: [schema, scope]
`;

test("[scope] a QA fix that edits outside every task scope of the accepted plan is rejected before the commit", async () => {
  const { h, repo, wt } = rig({
    execute: FIX("plan"),
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: PLAN }],
      builder: [
        writes("src/report/a.ts", "feat: add a"),
        writes("docs/outside.md", "fix: touch docs"),
      ],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  expect(wt.commits(repo.dir)).not.toContain("fix: touch docs");
  const rows = exported(h.store, h.runId).guard_results.filter((g) => g.guard === "scope");
  expect(rows.at(-1)).toMatchObject({ outcome: "retry" });
  expect(rows.at(-1)?.reason).toContain("docs/outside.md");
});

test("[scope] a QA fix inside the union of the task scopes is committed", async () => {
  const { h, repo, wt } = rig({
    execute: FIX("plan"),
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: PLAN }],
      builder: [
        writes("src/report/a.ts", "feat: add a"),
        // Inside the validate task's scope, not the build task's.
        writes("lib/b.ts", "fix: touch lib"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(wt.commits(repo.dir)).toContain("fix: touch lib");
});

test("[scope] a builder that requests a replan and edits outside its scope in the same attempt is still rejected by the scope guard", async () => {
  const { h } = rig({
    policies: "policies:\n  builder:\n    guards:\n      post: [schema, scope]\n",
    limits: { max_attempts: lim(2) },
    script: {
      architect: [{ ok: PLAN }],
      builder: [
        writes("outside/a.ts", "feat: x", {
          status: "replan",
          needed_paths: ["outside/a.ts"],
          reason: "need it",
        }),
        (spec, call, hooks) => {
          // The builder reverts the stray file, as the retry feedback tells it to, then does the task.
          rmSync(join(spec.cwd, "outside"), { recursive: true, force: true });
          return writes("src/report/a.ts")(spec, call, hooks);
        },
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  // The request was not honoured: the scope guard sent it back as a retry, so no replan ran.
  expect(h.scripted.callsFor("architect")).toHaveLength(1);
  const attempt1 = exported(h.store, h.runId).steps.find((s) => s.path === "1/build/attempt1");
  expect(attempt1?.events.find((e) => e.kind === "finished")).toMatchObject({ outcome: "failed" });
});

test("[scope] a scope_from step shows the builder the union of the task scopes as a scope input", async () => {
  const { h } = rig({
    execute: FIX("plan"),
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: PLAN }],
      builder: [writes("src/report/a.ts", "feat: add a"), writes("lib/b.ts", "fix: touch lib")],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const [build, fix] = h.scripted.callsFor("builder");
  // The fix step is the builder's second call; the first is the build task, which has its own scope.
  expect(fix?.task).toMatch(/scope[\s\S]*src\/report\/\*\*[\s\S]*lib\/\*\*/);
  expect(build?.task).toContain("src/report/**");
  expect(build?.task).not.toContain("lib/**");
});
