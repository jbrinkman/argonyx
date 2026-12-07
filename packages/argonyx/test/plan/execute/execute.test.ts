import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { executeRun } from "../../../src/engine/interpreter.js";
import { git } from "../../gates/git-fixture.js";
import { exported, startedKeys } from "../../support/engine/harness.js";
import { envelope } from "../fixtures.js";
import { hook, lim, PASS, planOf, type ReplyFn, rig, TWO, writes } from "./rig.js";

// Every test runs real git commands in a temporary repository; Windows runners are slow at that.
vi.setConfig({ testTimeout: 60_000 });

const attemptRows = (h: ReturnType<typeof rig>["h"], task: string) =>
  exported(h.store, h.runId).steps.filter((s) => s.path.includes(`/${task}/attempt`));

// ---- task-runner ----

test("[task-runner] a task receives its description, criteria, scope, the spec, and each dependency's exact stored artifact", async () => {
  const doc = "# Design notes\n\nThe exact | artifact text.\n";
  const { h } = rig({
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts", "feat: add a", { artifact: doc })],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  const [build] = h.scripted.callsFor("builder");
  expect(build?.task).toContain("build: do build");
  expect(build?.task).toContain("1. build works\n2. build is tested");
  expect(build?.task).toContain("src/report/**");
  expect(build?.task).toContain("## spec");
  expect(build?.task).toContain("# Spec");
  const [validate] = h.scripted.callsFor("validator");
  expect(validate?.task).toContain("## upstream:build");
  expect(validate?.task).toContain(doc);
});

test("[task-runner] a dependency without an artifact hands over its result summary", async () => {
  const { h } = rig({
    script: { architect: [{ ok: TWO }], builder: [writes("src/report/a.ts")], validator: [PASS] },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.scripted.callsFor("validator")[0]?.task).toContain("wrote src/report/a.ts");
});

test("[task-runner] a failing status or a guard retry produces another attempt with the reasons as feedback until max_attempts", async () => {
  const { h } = rig({
    execute: "    on_exhausted: fail\n    max_replans: 0\n",
    limits: { max_attempts: lim(3) },
    script: {
      architect: [{ ok: TWO }],
      builder: [
        { ok: { status: "blocked", summary: "the schema is missing" } },
        { invalid: ["bad shape"] },
        { ok: { status: "failed", summary: "still broken" } },
      ],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  const calls = h.scripted.callsFor("builder");
  expect(calls).toHaveLength(3);
  expect(calls[0]?.task).not.toContain("## feedback");
  expect(calls[1]?.task).toContain("## feedback");
  expect(calls[1]?.task).toContain("the schema is missing");
  expect(calls[2]?.task).toContain("bad shape");
});

test("[task-runner] a task whose attempts are exhausted is reported as exhausted with its history", async () => {
  const { h } = rig({
    execute: "    max_replans: 0\n",
    limits: { max_attempts: lim(2) },
    script: {
      architect: [{ ok: TWO }],
      builder: [
        { ok: { status: "failed", summary: "one" } },
        { ok: { status: "failed", summary: "two" } },
      ],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  const rows = attemptRows(h, "build");
  expect(rows.map((r) => r.path.split("/").at(-1))).toEqual(["attempt1", "attempt2"]);
  expect(
    rows.every((r) => r.events.some((e) => e.kind === "finished" && e.outcome === "failed")),
  ).toBe(true);
  const limit = exported(h.store, h.runId).limit_events.find((e) => e.limit_key === "max_attempts");
  expect(limit).toMatchObject({ value: "2" });
});

test("[task-runner] each task runs in a fresh agent session with only its own inputs", async () => {
  const { h } = rig({
    script: { architect: [{ ok: TWO }], builder: [writes("src/report/a.ts")], validator: [PASS] },
  });
  await executeRun(h.deps, h.ctx);
  const [build] = h.scripted.callsFor("builder");
  const [validate] = h.scripted.callsFor("validator");
  expect(h.scripted.calls.filter((c) => c.name !== "architect")).toHaveLength(2);
  expect(validate?.task).not.toContain("do build");
  expect(build?.task).not.toContain("do validate");
});

test("[task-runner] a task result with status replan triggers a replan with its artifact as evidence and uses no attempt", async () => {
  const revised = planOf(
    [
      { id: "build", description: "same" },
      { id: "extra", deps: ["build"] },
      { id: "validate", agent: "validator", deps: ["extra"], scope: ["src/**"] },
    ],
    "revised",
  );
  const { h } = rig({
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: TWO }, { ok: revised }],
      builder: [
        {
          ok: {
            status: "replan",
            summary: "design is wrong",
            artifact: "The export needs a second module.",
          },
        },
        writes("src/report/a.ts"),
      ],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  const replanCall = h.scripted.callsFor("architect")[1];
  expect(replanCall?.task).toContain("The export needs a second module.");
  // max_attempts is 1. Had the design request counted as a failed attempt, the task would have
  // been exhausted: a max_attempts notice, evidence saying so, and an attempt row marked failed.
  const exp = exported(h.store, h.runId);
  expect(exp.limit_events.map((e) => e.limit_key)).not.toContain("max_attempts");
  const evidenceHash = exp.steps
    .flatMap((s) => s.events)
    .find((e) => e.kind === "retry" && e.outcome === "replan")?.result_hash;
  const evidence = JSON.parse(h.store.getPayload(evidenceHash as string) as string);
  expect(evidence).toMatchObject({ task: "build", reason: "agent_requested_replan" });
  const firstAttempt = exp.steps.find((s) => s.path === "1/build/attempt1");
  expect(firstAttempt?.events.find((e) => e.kind === "finished")).toMatchObject({
    outcome: "completed",
    reason: "replan",
  });
});

// ---- scope guard and tool policy ----

test("[task-runner] the task's scope reaches the scope guard, and files outside it are retried with feedback", async () => {
  const { h } = rig({
    policies: "policies:\n  builder:\n    guards:\n      post: [schema, scope]\n",
    script: {
      architect: [{ ok: TWO }],
      builder: [
        writes("outside/a.ts"),
        (spec, call, hooks) => {
          // The agent reverts the file it was told about, then does the task in scope.
          rmSync(join(spec.cwd, "outside"), { recursive: true, force: true });
          return writes("src/report/a.ts")(spec, call, hooks);
        },
      ],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  expect(h.scripted.callsFor("builder")[1]?.task).toContain("outside/a.ts");
});

// ---- diagnostic and review ----

test("[diagnostic-and-review] the diagnostic runs only before the final attempt and reaches it as the diagnosis input", async () => {
  const { h } = rig({
    execute: "    max_replans: 0\n",
    policies: "policies:\n  builder:\n    max_attempts: 3\n    diagnostic: { agent: diagnoser }\n",
    limits: { max_attempts: lim(5) },
    script: {
      architect: [{ ok: TWO }],
      builder: [
        { ok: { status: "failed", summary: "first" } },
        { ok: { status: "failed", summary: "second" } },
        writes("src/report/a.ts"),
      ],
      diagnoser: [
        { ok: { status: "ok", summary: "s", artifact: "Root cause: the writer is not imported." } },
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("diagnoser")).toHaveLength(1);
  const builds = h.scripted.callsFor("builder");
  expect(builds[0]?.task).not.toContain("## diagnosis");
  expect(builds[1]?.task).not.toContain("## diagnosis");
  expect(builds[2]?.task).toContain("## diagnosis");
  expect(builds[2]?.task).toContain("Root cause: the writer is not imported.");
  expect(h.scripted.callsFor("diagnoser")[0]?.task).toContain("second");
});

test("[diagnostic-and-review] a review fail returns the findings to the builder and counts against the review budget, not max_attempts", async () => {
  const { h } = rig({
    execute: "    max_replans: 0\n",
    policies:
      "policies:\n  builder:\n    max_attempts: 1\n    review: { agent: reviewer, max_iterations: 3 }\n",
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts")],
      reviewer: [
        { ok: { status: "fail", summary: "s", artifact: "Handle the empty report." } },
        { ok: { status: "pass", summary: "good" } },
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const builds = h.scripted.callsFor("builder");
  expect(builds).toHaveLength(2);
  expect(builds[1]?.task).toContain("Handle the empty report.");
  expect(h.scripted.callsFor("reviewer")[0]?.task).toContain("## diff");
  expect(h.scripted.callsFor("reviewer")[0]?.task).toContain("src/report/a.ts");
});

test("[diagnostic-and-review] exhausting the review iterations is an exhausted task", async () => {
  const { h } = rig({
    execute: "    max_replans: 0\n",
    policies: "policies:\n  builder:\n    review: { agent: reviewer, max_iterations: 2 }\n",
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts")],
      reviewer: [{ ok: { status: "fail", summary: "s", artifact: "nope" } }],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  expect(h.scripted.callsFor("reviewer")).toHaveLength(2);
  const notices = exported(h.store, h.runId).limit_events.map((e) => e.limit_key);
  expect(notices).toContain("review_max_iterations");
});

test("[diagnostic-and-review] a review replan triggers a replan with the findings as evidence", async () => {
  const revised = planOf(
    [
      { id: "build", description: "redone" },
      { id: "validate", agent: "validator", deps: ["build"], scope: ["src/**"] },
    ],
    "revised",
  );
  const { h } = rig({
    policies: "policies:\n  builder:\n    review: { agent: reviewer }\n",
    script: {
      architect: [{ ok: TWO }, { ok: revised }],
      builder: [writes("src/report/a.ts")],
      reviewer: [
        { ok: { status: "replan", summary: "s", artifact: "The module boundary is wrong." } },
        { ok: { status: "pass", summary: "ok" } },
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("architect")[1]?.task).toContain("The module boundary is wrong.");
});

// ---- checkpoints ----

test("[checkpoints] an accepted task with changes creates one commit using the agent's commit_message and records its SHA", async () => {
  const { h, repo } = rig({
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts", "feat: add the report writer")],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const subjects = git(repo.dir, "log", "--format=%s").trim().split("\n");
  expect(subjects[0]).toBe("feat: add the report writer");
  expect(subjects.filter((s) => s === "feat: add the report writer")).toHaveLength(1);
  const sha = git(repo.dir, "rev-parse", "HEAD").trim();
  const finished = attemptRows(h, "build")
    .flatMap((r) => r.events)
    .find((e) => e.kind === "finished" && e.outcome === "completed");
  expect(finished?.reason).toBe(`commit ${sha}`);
});

test("[checkpoints] a task with no changes creates no commit", async () => {
  const { h, repo } = rig({
    script: {
      architect: [{ ok: TWO }],
      builder: [{ ok: { status: "done", summary: "nothing to do" } }],
      validator: [PASS],
    },
  });
  const before = git(repo.dir, "rev-list", "--count", "HEAD").trim();
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  // Only the plan step's spec commit was added.
  expect(Number(git(repo.dir, "rev-list", "--count", "HEAD").trim())).toBe(Number(before) + 1);
});

test("[checkpoints] a result with changes but no commit_message fails the attempt with feedback to supply one", async () => {
  const noMessage: ReplyFn = (spec, call, hooks) => {
    writes("src/report/a.ts")(spec, call, hooks);
    return { ok: { status: "done", summary: "no message" } };
  };
  const { h } = rig({
    script: {
      architect: [{ ok: TWO }],
      builder: [noMessage, writes("src/report/a.ts", "feat: add a")],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("builder")[1]?.task).toContain("set commit_message in your result");
});

test("[checkpoints] a failing hook fails the attempt, its output reaches the next attempt as feedback, and the changes remain; commits never skip hooks", async () => {
  const { h, repo } = rig({
    script: {
      architect: [{ ok: TWO }],
      builder: [
        writes("src/report/a.ts"),
        (spec) => {
          // The changes from the rejected attempt are still in the worktree.
          expect(existsSync(join(spec.cwd, "src/report/a.ts"))).toBe(true);
          return { ok: { status: "done", summary: "fixed", commit_message: "feat: add a" } };
        },
      ],
      validator: [PASS],
    },
  });
  // The hook rejects the first commit that touches the file, then lets later ones through.
  hook(
    repo.dir,
    "pre-commit",
    `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { encoding: "utf8" });
const marker = ".git/hook-ran";
if (!staged.includes("src/report/a.ts") || fs.existsSync(marker)) process.exit(0);
fs.writeFileSync(marker, "1");
console.log("lint: bad style in a.ts");
process.exit(1);`,
  );
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("builder")[1]?.task).toContain("lint: bad style in a.ts");
  expect(readFileSync(join(repo.dir, ".git", "hook-ran"), "utf8")).toBe("1");
  expect(git(repo.dir, "log", "-1", "--format=%s").trim()).toBe("feat: add a");
});

test("[task-runner] tasks run in dependency order with one step row per attempt under the execute step", async () => {
  const { h } = rig({
    script: { architect: [{ ok: TWO }], builder: [writes("src/report/a.ts")], validator: [PASS] },
  });
  await executeRun(h.deps, h.ctx);
  const keys = startedKeys(h.store, h.runId);
  expect(keys.indexOf("build:build")).toBeLessThan(keys.indexOf("build:validate"));
  const paths = exported(h.store, h.runId).steps.map((s) => s.path);
  expect(paths).toContain("1/build/attempt1");
  expect(paths).toContain("1/validate/attempt1");
});

test("[task-runner] the step result lists the completed tasks, the replans, and the revisions", async () => {
  const { h } = rig({
    script: { architect: [{ ok: TWO }], builder: [writes("src/report/a.ts")], validator: [PASS] },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.store.stepResults(h.runId).has("build")).toBe(true);
  const hash = h.store.stepResults(h.runId).get("build") as string;
  expect(JSON.parse(h.store.getPayload(hash) as string)).toEqual({
    status: "ok",
    completed: ["build", "validate"],
    replans: 0,
    revisions: 0,
  });
  void envelope;
});

/** A reply that tries to write `file` the way an agent would: through its tool, if allowed. */
const writesThroughTool =
  (
    file: string,
    tool = "write",
    then: Record<string, unknown> = { status: "pass", summary: "ok" },
  ): ReplyFn =>
  (spec, _call, hooks) => {
    // The recording hook decides synchronously.
    const decision = hooks.beforeToolCall?.({
      toolCallId: "t1",
      toolName: tool,
      input: { path: file },
    }) as { allow: boolean } | undefined;
    if (decision?.allow ?? true) {
      mkdirSync(join(spec.cwd, "src/report"), { recursive: true });
      writeFileSync(join(spec.cwd, file), "changed by the reviewer\n");
    }
    return { ok: then };
  };

test("[diagnostic-and-review] a reviewer cannot change files: write, edit, and bash are denied", async () => {
  for (const tool of ["write", "edit", "bash"]) {
    const { h, repo } = rig({
      policies: "policies:\n  builder:\n    review: { agent: reviewer }\n",
      agents: { reviewer: { tools: ["read", "write", "edit", "bash"] } },
      script: {
        architect: [{ ok: TWO }],
        builder: [writes("src/report/a.ts")],
        reviewer: [writesThroughTool("src/report/evil.ts", tool)],
        validator: [PASS],
      },
    });
    expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
    expect(existsSync(join(repo.dir, "src/report/evil.ts"))).toBe(false);
  }
});

test("[diagnostic-and-review] a change a reviewer makes anyway fails the run and is never committed", async () => {
  const sneaky: ReplyFn = (spec) => {
    writeFileSync(join(spec.cwd, "src/report/evil.ts"), "changed\n");
    return { ok: { status: "pass", summary: "ok" } };
  };
  const { h, repo } = rig({
    policies: "policies:\n  builder:\n    review: { agent: reviewer }\n",
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts")],
      reviewer: [sneaky],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed", reason: "review_modified_worktree:reviewer" });
  expect(git(repo.dir, "log", "--name-only", "--format=%s")).not.toContain("evil.ts");
});

test("[diagnostic-and-review] the diagnostic is read-only too: its tools are denied and a change it makes anyway fails the run", async () => {
  const policies =
    "policies:\n  builder:\n    max_attempts: 2\n    diagnostic: { agent: diagnoser }\n";
  const fail = { ok: { status: "failed", summary: "first" } };
  const denied = rig({
    execute: "    max_replans: 0\n",
    policies,
    agents: { diagnoser: { tools: ["read", "write"] } },
    script: {
      architect: [{ ok: TWO }],
      builder: [fail, writes("src/report/a.ts")],
      diagnoser: [
        writesThroughTool("src/report/evil.ts", "write", {
          status: "ok",
          summary: "s",
          artifact: "d",
        }),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(denied.h.deps, denied.h.ctx)).state).toBe("success");
  expect(existsSync(join(denied.repo.dir, "src/report/evil.ts"))).toBe(false);

  const sneaky: ReplyFn = (spec) => {
    mkdirSync(join(spec.cwd, "src/report"), { recursive: true });
    writeFileSync(join(spec.cwd, "src/report/evil.ts"), "changed\n");
    return { ok: { status: "ok", summary: "s", artifact: "d" } };
  };
  const bad = rig({
    execute: "    max_replans: 0\n",
    policies,
    script: { architect: [{ ok: TWO }], builder: [fail], diagnoser: [sneaky], validator: [PASS] },
  });
  expect(await executeRun(bad.h.deps, bad.h.ctx)).toMatchObject({
    state: "failed",
    reason: "diagnostic_modified_worktree:diagnoser",
  });
});

// The display diff is redacted and capped, so the integrity check must not depend on it.
const reviewerChanges =
  (rewrite: (cwd: string) => void): ReplyFn =>
  (spec) => {
    rewrite(spec.cwd);
    return { ok: { status: "pass", summary: "ok" } };
  };
const REVIEW_POLICY = "policies:\n  builder:\n    review: { agent: reviewer }\n";
const writesContent =
  (file: string, content: string): ReplyFn =>
  (spec) => {
    mkdirSync(join(spec.cwd, "src/report"), { recursive: true });
    writeFileSync(join(spec.cwd, file), content);
    return { ok: { status: "done", summary: "s", commit_message: "feat: add it" } };
  };

test("[diagnostic-and-review] a reviewer change that redaction hides from the display diff still fails the run", async () => {
  const { h } = rig({
    policies: REVIEW_POLICY,
    script: {
      architect: [{ ok: TWO }],
      builder: [writesContent("src/report/a.ts", "api_key=AAAAAAAA\n")],
      reviewer: [
        reviewerChanges((cwd) => writeFileSync(join(cwd, "src/report/a.ts"), "api_key=BBBBBBBB\n")),
      ],
      validator: [PASS],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "review_modified_worktree:reviewer",
  });
});

test("[diagnostic-and-review] a reviewer change past the display diff's size cap still fails the run", async () => {
  const { h } = rig({
    policies: REVIEW_POLICY,
    script: {
      architect: [{ ok: TWO }],
      builder: [writesContent("src/report/a.ts", `${"x".repeat(250_000)}\n`)],
      reviewer: [
        reviewerChanges((cwd) =>
          writeFileSync(join(cwd, "src/report/z.ts"), "added by the reviewer\n"),
        ),
      ],
      validator: [PASS],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "review_modified_worktree:reviewer",
  });
});

test("[diagnostic-and-review] a worktree that cannot be read stops acceptance instead of counting as unchanged", async () => {
  const { h } = rig({
    policies: REVIEW_POLICY,
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts")],
      reviewer: [
        reviewerChanges((cwd) => rmSync(join(cwd, ".git"), { recursive: true, force: true })),
      ],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  expect((out as { reason: string }).reason).toMatch(/^review_modified_worktree:reviewer/);
});

test("[diagnostic-and-review] a passing review does not use the review-failure budget; a checkpoint failure uses an attempt", async () => {
  const { h, repo } = rig({
    policies:
      "policies:\n  builder:\n    max_attempts: 3\n    review: { agent: reviewer, max_iterations: 2 }\n",
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts")],
      // pass (then the hook rejects the commit), fail, pass.
      reviewer: [
        { ok: { status: "pass", summary: "fine" } },
        { ok: { status: "fail", summary: "s", artifact: "Handle the empty report." } },
        { ok: { status: "pass", summary: "fine" } },
      ],
      validator: [PASS],
    },
  });
  hook(
    repo.dir,
    "pre-commit",
    `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { encoding: "utf8" });
const marker = ".git/hook-ran";
if (!staged.includes("src/report/a.ts") || fs.existsSync(marker)) process.exit(0);
fs.writeFileSync(marker, "1");
console.log("lint: rejected once");
process.exit(1);`,
  );
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  // No replan: the failed review still got a builder attempt that saw its findings.
  expect(h.scripted.callsFor("architect")).toHaveLength(1);
  const builds = h.scripted.callsFor("builder");
  expect(builds).toHaveLength(3);
  expect(builds[1]?.task).toContain("lint: rejected once");
  expect(builds[2]?.task).toContain("Handle the empty report.");
});

const builderRow = (h: ReturnType<typeof rig>["h"]) =>
  exported(h.store, h.runId).steps.find((s) => s.path === "1/build/attempt1");
const finishedOf = (row: ReturnType<typeof builderRow>) =>
  row?.events.filter((e) => e.kind === "finished").map((e) => e.outcome);

test("[diagnostic-and-review] the builder attempt is finished when its reviewer fails", async () => {
  const { h } = rig({
    policies: REVIEW_POLICY,
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts")],
      reviewer: [{ invalid: ["no verdict"] }],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("failed");
  expect(finishedOf(builderRow(h))).toEqual(["failed"]);
});

test("[diagnostic-and-review] the builder attempt is finished when its reviewer is cancelled", async () => {
  let abort = () => {};
  const { h } = rig({
    policies: REVIEW_POLICY,
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts")],
      reviewer: [
        () => {
          setTimeout(() => abort(), 20);
          return { hang: true };
        },
      ],
      validator: [PASS],
    },
  });
  abort = () => h.controller.abort();
  expect((await executeRun(h.deps, h.ctx)).state).toBe("cancelled");
  expect(finishedOf(builderRow(h))).toEqual(["cancelled"]);
});

test("[task-runner] a run cancelled after the agent returned does not commit the accepted task", async () => {
  let abort = () => {};
  const { h, repo } = rig({
    // The abort lands while the post guards run, after the agent's own step has returned.
    policies: "policies:\n  builder:\n    guards:\n      post: [schema, abort_now]\n",
    extraGuards: {
      abort_now: {
        name: "abort_now",
        async evaluate() {
          abort();
          return { outcome: "pass", reason: "aborted the run" };
        },
      },
    },
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts", "feat: add a")],
      validator: [PASS],
    },
  });
  abort = () => h.controller.abort();
  expect((await executeRun(h.deps, h.ctx)).state).toBe("cancelled");
  expect(git(repo.dir, "log", "--format=%s")).not.toContain("feat: add a");
  expect(finishedOf(builderRow(h))).toEqual(["cancelled"]);
});
