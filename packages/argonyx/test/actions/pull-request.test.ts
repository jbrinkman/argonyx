import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { prTitle } from "../../src/actions/pull-request.js";
import { validateCommitMessage } from "../../src/gates/commit-message.js";
import { workflow } from "../support/engine/harness.js";
import { actionRig, recordStep, seedGateRun, seedPlan } from "./rig.js";

describe("pull request title (D6)", () => {
  test.each([
    ["feat", "Add export", "feat: add export"],
    ["feat", "A new flag", "feat: a new flag"],
    ["fix", "API change", "fix: API change"],
    ["fix", "  Trim me.  ", "fix: trim me"],
    ["chore", "X", "chore: x"],
    ["docs", "iOS support", "docs: iOS support"],
  ])("%s + %j gives %j", (type, subject, expected) => {
    expect(prTitle(type, subject, "1")).toBe(expected);
  });

  test("a long title is cut at a word boundary within 72 characters and stays a valid Conventional Commit", () => {
    const long =
      "Make the nightly export of every customer report finish within the agreed window on large accounts";
    const title = prTitle("feat", long, "1");
    expect(title.length).toBeLessThanOrEqual(72);
    expect(title.startsWith("feat: make the nightly export")).toBe(true);
    expect(long.toLowerCase()).toContain(title.slice("feat: ".length).slice(1).toLowerCase());
    expect(title).not.toMatch(/\s$/);
    expect(validateCommitMessage(title)).toEqual({ ok: true, findings: [] });
  });

  test("one very long word is cut hard at the limit", () => {
    const title = prTitle("fix", `Z${"a".repeat(100)}`, "1");
    expect(title).toHaveLength(72);
  });

  test("an empty issue title still gives a valid title", () => {
    expect(validateCommitMessage(prTitle("chore", "   ", "7")).ok).toBe(true);
  });

  test("a title whose truncation leaves only punctuation falls back to the issue key", () => {
    const title = prTitle("feat", `- ${"a".repeat(100)}`, "7");
    expect(title).toBe("feat: update issue 7");
    expect(validateCommitMessage(title)).toEqual({ ok: true, findings: [] });
  });
});

describe("open_pull_request (R4)", () => {
  test.each(["docs", "fix"])(
    "[AC1, AC2, AC4] delivers an enhancement title despite %s commits",
    async (commitType) => {
      const rig = await actionRig();
      seedPlan(rig, { commitType });
      const cwd = rig.ctx.worktreePath;
      writeFileSync(join(cwd, "task.txt"), "completed\n");
      expect(await rig.git.addAll(cwd)).toMatchObject({ ok: true });
      expect(
        await rig.git.commit(cwd, {
          message: `${commitType}: describe the task`,
          timeoutMs: 1000,
        }),
      ).toMatchObject({ ok: true });
      const action = rig.registry.resolve("open_pull_request");
      if (!action) throw new Error("no open_pull_request action");
      const input = { ...rig.ctx.input, issuePrType: "feat" as const };
      const out = await action.run({ ...rig.ctx, input }, rig.deps, { from: "plan" });
      expect(out).toMatchObject({ ok: true, detail: { url: "https://example.test/pr/1" } });
      expect(rig.host.opened).toHaveLength(1);
      expect(rig.host.opened[0]).toMatchObject({
        branch: "arg/1-add-export",
        base: "main",
        title: "feat: add export",
      });
      expect(validateCommitMessage(rig.host.opened[0]?.title ?? "").ok).toBe(true);
    },
  );

  test("the commit type defaults to chore", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    await rig.run("open_pull_request", { from: "plan" });
    expect(rig.host.opened[0]?.title).toBe("chore: add export");
  });

  test("an existing PR for the branch is reused and no second PR is opened", async () => {
    const rig = await actionRig();
    seedPlan(rig, { commitType: "feat" });
    const existing = await rig.host.openPullRequest({
      branch: "arg/1-add-export",
      base: "main",
      title: "earlier",
      body: "earlier",
    });
    rig.host.opened.length = 0;
    const out = await rig.run("open_pull_request", { from: "plan" });
    expect(out).toMatchObject({ ok: true, detail: { url: existing.url } });
    expect(rig.host.opened).toHaveLength(0);
  });

  test("a repeat opens nothing new and returns the same URL", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const first = await rig.run("open_pull_request", { from: "plan" });
    const second = await rig.run("open_pull_request", { from: "plan" });
    expect(second).toEqual(first);
    expect(rig.host.opened).toHaveLength(1);
    expect(rig.intents().filter((i) => i.action_key === "pr")).toHaveLength(1);
  });

  test("the body has Summary, Tasks, Acceptance and Validation from stored artifacts and the closing reference on its own line", async () => {
    const rig = await actionRig();
    seedPlan(rig, { completed: ["build"] });
    seedGateRun(rig, { name: "lint", exitCode: 0, durationMs: 1200 });
    seedGateRun(rig, { name: "test", exitCode: 1, durationMs: 34_000 });
    await rig.run("open_pull_request", { from: "plan" });
    const body = rig.host.opened[0]?.body ?? "";
    const lines = body.split("\n");
    expect(lines).toContain("## Summary");
    expect(body).toContain("Add a CSV export to the report page.");
    expect(lines).toContain("## Tasks");
    expect(body).toContain("build: implement the export (completed)");
    expect(body).toContain("validate: verify the export (not completed)");
    expect(lines).toContain("## Acceptance");
    expect(body).toContain("AC1: Export downloads report.csv (tasks: build)");
    expect(body).toContain("AC2: One row per record (tasks: build, validate)");
    expect(lines).toContain("## Validation");
    expect(body).toContain("lint: pass (1.2s)");
    expect(body).toContain("test: fail (34.0s)");
    expect(lines).toContain("Closes #" + rig.key);
    expect(lines.at(-1)).toBe(`argonyx-run: ${rig.runId}/pr`);
  });

  test("task statuses come from the execute_plan step that ran, not the first one declared", async () => {
    const rig = await actionRig();
    seedPlan(rig, { completed: ["build"] });
    const action = rig.registry.resolve("open_pull_request");
    if (!action) throw new Error("no open_pull_request action");
    // `fast` is declared first and was skipped (no recorded result); `build` ran.
    const ctx = {
      ...rig.ctx,
      workflow: workflow(
        `name: t
steps:
  - id: plan
    plan:
      planner: architect
      reviewers: []
      max_rounds: 3
      on_exhausted: fail
  - id: fast
    if: \${{ steps.plan.result.risk == 'high' }}
    execute_plan: plan
  - id: build
    execute_plan: plan
`,
        "build",
      ),
    };
    await action.run(ctx, rig.deps, { from: "plan" });
    expect(rig.host.opened[0]?.body).toContain("build: implement the export (completed)");
  });

  test("when two execute_plan steps both ran, the statuses come from the later one", async () => {
    const rig = await actionRig();
    seedPlan(rig, { completed: ["build"] });
    // The second step ran after the first and finished the other task of the (revised) plan.
    recordStep(rig.store, rig.runId, "finish", "execute_plan", {
      status: "ok",
      completed: ["validate"],
      replans: 1,
      revisions: 2,
    });
    const action = rig.registry.resolve("open_pull_request");
    if (!action) throw new Error("no open_pull_request action");
    const ctx = {
      ...rig.ctx,
      workflow: workflow(
        `name: t
steps:
  - id: plan
    plan:
      planner: architect
      reviewers: []
      max_rounds: 3
      on_exhausted: fail
  - id: build
    execute_plan: plan
  - id: finish
    execute_plan: plan
`,
        "build",
      ),
    };
    await action.run(ctx, rig.deps, { from: "plan" });
    const body = rig.host.opened[0]?.body ?? "";
    expect(body).toContain("validate: verify the export (completed)");
    expect(body).toContain("build: implement the export (not completed)");
  });

  test("with no gate results the Validation section says so", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    await rig.run("open_pull_request", { from: "plan" });
    expect(rig.host.opened[0]?.body).toMatch(/## Validation\n+No gate results/);
  });

  test("the latest result of a gate is the one listed", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    seedGateRun(rig, { name: "test", exitCode: 1, durationMs: 1000 });
    seedGateRun(rig, { name: "test", exitCode: 0, durationMs: 2000 });
    await rig.run("open_pull_request", { from: "plan" });
    const body = rig.host.opened[0]?.body ?? "";
    expect(body).toContain("test: pass (2.0s)");
    expect(body).not.toContain("test: fail");
  });

  test("the title and body are redacted", async () => {
    const rig = await actionRig();
    seedPlan(rig, {
      plan: {
        summary: "uses password=hunter2hunter2 in the plan",
        tasks: [
          {
            id: "build",
            agent: "builder",
            description: "do it",
            dependencies: [],
            acceptance_criteria: ["a"],
            scope: ["src/**"],
          },
        ],
        coverage: [{ requirement_id: "AC1", requirement: "r", tasks: ["build"] }],
      },
    });
    await rig.run("open_pull_request", { from: "plan" });
    expect(rig.host.opened[0]?.body).not.toContain("hunter2hunter2");
  });

  test("a secret in the issue title never reaches the PR title", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const action = rig.registry.resolve("open_pull_request");
    if (!action) throw new Error("no open_pull_request action");
    const ctx = { ...rig.ctx, input: { ...rig.ctx.input, title: "Fix password=hunter2hunter2" } };
    await action.run(ctx, rig.deps, { from: "plan" });
    expect(rig.host.opened[0]?.title).not.toContain("hunter2hunter2");
  });

  test("a run with no accepted plan is an action failure", async () => {
    const rig = await actionRig();
    expect(await rig.run("open_pull_request", { from: "plan" })).toMatchObject({
      ok: false,
      detail: { reason: "no_plan" },
    });
    expect(rig.host.opened).toHaveLength(0);
  });
});
