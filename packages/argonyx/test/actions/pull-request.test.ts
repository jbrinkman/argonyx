import { describe, expect, test } from "vitest";
import { prTitle } from "../../src/actions/pull-request.js";
import { validateCommitMessage } from "../../src/gates/commit-message.js";
import { workflow } from "../support/engine/harness.js";
import { actionRig, PLAN, recordStep, seedGateRun, seedPlan, seedTitle } from "./rig.js";

const ALLOWED_TYPES = ["feat", "fix", "refactor", "docs", "test", "perf", "build", "ci", "chore"];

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

describe("open_pull_request title from the pr-title step (R4)", () => {
  test("a valid title of at most 72 characters is the PR title unchanged", async () => {
    const rig = await actionRig();
    seedPlan(rig, { commitType: "feat" });
    seedTitle(rig, { status: "pass", title: "fix(report): stream the CSV export" });
    const out = await rig.run("open_pull_request", {});
    expect(out).toMatchObject({ ok: true, detail: { url: "https://example.test/pr/1" } });
    expect(rig.host.opened).toHaveLength(1);
    expect(rig.host.opened[0]).toMatchObject({
      branch: "arg/1-add-export",
      base: "main",
      title: "fix(report): stream the CSV export",
    });
  });

  test("a title of exactly 72 characters is accepted", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const title = `feat: ${"a".repeat(66)}`;
    expect(title).toHaveLength(72);
    seedTitle(rig, { status: "pass", title });
    await rig.run("open_pull_request", {});
    expect(rig.host.opened[0]?.title).toBe(title);
  });

  test.each([
    ["a wrong type", { status: "pass", title: "release: add export" }],
    ["a title over 72 characters", { status: "pass", title: `feat: ${"a".repeat(67)}` }],
    ["an empty subject", { status: "pass", title: "feat: " }],
    ["no colon after the type", { status: "pass", title: "feat add export" }],
    ["a non-string title", { status: "pass", title: 42 }],
    ["a title with a NUL character", { status: "pass", title: "feat: add\u0000export" }],
    ["a NUL character in the scope", { status: "pass", title: "feat(a\u0000b): add export" }],
    ["a title with no field", { status: "pass" }],
  ])(
    "%s yields the chore fallback from the issue subject and the action does not throw",
    async (_label, result) => {
      const rig = await actionRig();
      seedPlan(rig, { commitType: "feat" });
      seedTitle(rig, result);
      const out = await rig.run("open_pull_request", {});
      expect(out).toMatchObject({ ok: true, detail: { url: "https://example.test/pr/1" } });
      expect(rig.host.opened[0]?.title).toBe("chore: add export");
    },
  );

  test("a missing pr-title step yields the chore fallback from the issue subject", async () => {
    const rig = await actionRig();
    seedPlan(rig, { commitType: "feat" });
    const out = await rig.run("open_pull_request", {});
    expect(out).toMatchObject({ ok: true });
    expect(rig.host.opened[0]?.title).toBe("chore: add export");
  });

  test("the title is read from the step named by from, defaulting to pr-title", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    recordStep(rig.store, rig.runId, "headline", "agent", {
      status: "pass",
      title: "docs: explain the export",
    });
    await rig.run("open_pull_request", { from: "headline" });
    expect(rig.host.opened[0]?.title).toBe("docs: explain the export");
  });

  test("the body's plan is the `plan` argument, else the workflow's first plan step, never the highest revision of another plan step (review)", async () => {
    const rig = await actionRig();
    seedPlan(rig, { plan: { ...PLAN, summary: "First plan summary." } });
    const second = recordStep(rig.store, rig.runId, "plan-2", "plan", { status: "ok" });
    rig.store.recordPlanRevision({
      stepId: second,
      revision: 5,
      specText: "# spec 2",
      planText: JSON.stringify({ ...PLAN, summary: "Second plan summary." }),
    });
    seedTitle(rig);
    await rig.run("open_pull_request", {});
    expect(rig.host.opened[0]?.body).toContain("First plan summary.");
    expect(rig.host.opened[0]?.body).not.toContain("Second plan summary.");

    const other = await actionRig();
    seedPlan(other, { plan: { ...PLAN, summary: "First plan summary." } });
    const second2 = recordStep(other.store, other.runId, "plan-2", "plan", { status: "ok" });
    other.store.recordPlanRevision({
      stepId: second2,
      revision: 1,
      specText: "# spec 2",
      planText: JSON.stringify({ ...PLAN, summary: "Second plan summary." }),
    });
    seedTitle(other);
    await other.run("open_pull_request", { plan: "plan-2" });
    expect(other.host.opened[0]?.body).toContain("Second plan summary.");
    expect(other.host.opened[0]?.body).not.toContain("First plan summary.");
  });

  test("the title is independent of the plan's commit_type and of the commit messages", async () => {
    const titles = new Set<string>();
    for (const commitType of ALLOWED_TYPES) {
      const rig = await actionRig();
      seedPlan(rig, { commitType, commitMessage: `${commitType}: a commit message` });
      seedTitle(rig, { status: "pass", title: "refactor: split the export writer" });
      await rig.run("open_pull_request", {});
      titles.add(rig.host.opened[0]?.title ?? "");
    }
    expect([...titles]).toEqual(["refactor: split the export writer"]);
  });

  test("the title is redacted before it is validated and sent", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    seedTitle(rig, { status: "pass", title: "fix: handle password=hunter2hunter2" });
    await rig.run("open_pull_request", {});
    expect(rig.host.opened[0]?.title).not.toContain("hunter2hunter2");
    expect(rig.host.opened[0]?.title).toMatch(/^fix: /);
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
    const out = await rig.run("open_pull_request", {});
    expect(out).toMatchObject({ ok: true, detail: { url: existing.url } });
    expect(rig.host.opened).toHaveLength(0);
  });

  test("a repeat opens nothing new and returns the same URL", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    seedTitle(rig);
    const first = await rig.run("open_pull_request", {});
    const second = await rig.run("open_pull_request", {});
    expect(second).toEqual(first);
    expect(rig.host.opened).toHaveLength(1);
    expect(rig.intents().filter((i) => i.action_key === "pr")).toHaveLength(1);
  });

  test("the body has Summary, Tasks, Acceptance and Validation from stored artifacts and the closing reference on its own line", async () => {
    const rig = await actionRig();
    seedPlan(rig, { completed: ["build"] });
    seedTitle(rig);
    seedGateRun(rig, { name: "lint", exitCode: 0, durationMs: 1200 });
    seedGateRun(rig, { name: "test", exitCode: 1, durationMs: 34_000 });
    await rig.run("open_pull_request", {});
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
    expect(lines).toContain(`Closes #${rig.key}`);
    expect(lines.at(-1)).toBe(`argonyx-run: ${rig.runId}/pr`);
  });

  test("task statuses come from the execute_plan step that ran, not the first one declared", async () => {
    const rig = await actionRig();
    seedPlan(rig, { completed: ["build"] });
    seedTitle(rig);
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
    await action.run(ctx, rig.deps, {});
    expect(rig.host.opened[0]?.body).toContain("build: implement the export (completed)");
  });

  test("when two execute_plan steps both ran, the statuses come from the later one", async () => {
    const rig = await actionRig();
    seedPlan(rig, { completed: ["build"] });
    seedTitle(rig);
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
    await action.run(ctx, rig.deps, {});
    const body = rig.host.opened[0]?.body ?? "";
    expect(body).toContain("validate: verify the export (completed)");
    expect(body).toContain("build: implement the export (not completed)");
  });

  /** Opens the PR for a run whose plan step stored `risk` (as the architect's result does) and returns the body. */
  async function bodyWithStoredRisk(risk: unknown): Promise<string> {
    const rig = await actionRig();
    const stepId = recordStep(rig.store, rig.runId, "plan", "plan", {
      status: "ok",
      risk,
      summary: "architect summary",
      task_count: 2,
      follow_up_count: 0,
    });
    rig.store.recordPlanRevision({
      stepId,
      revision: 1,
      specText: "# spec",
      planText: JSON.stringify(PLAN),
    });
    recordStep(rig.store, rig.runId, "build", "execute_plan", {
      status: "ok",
      completed: ["build", "validate"],
      replans: 0,
      revisions: 1,
    });
    seedTitle(rig);
    await rig.run("open_pull_request", {});
    return rig.host.opened[0]?.body ?? "";
  }

  test.each(["low", "medium", "high"])(
    "the body states the risk %s stored on the plan step",
    async (level) => {
      const body = await bodyWithStoredRisk(level);
      expect(body.split("\n")).toContain(`Risk: ${level}`);
    },
  );

  test.each(["critical", "HIGH", "", 7, undefined])(
    "a stored risk of %j gives no Risk line",
    async (risk) => {
      const body = await bodyWithStoredRisk(risk);
      expect(body).not.toMatch(/Risk:/);
    },
  );

  test("with no gate results the Validation section says so", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    seedTitle(rig);
    await rig.run("open_pull_request", {});
    expect(rig.host.opened[0]?.body).toMatch(/## Validation\n+No gate results/);
  });

  test("the latest result of a gate is the one listed", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    seedTitle(rig);
    seedGateRun(rig, { name: "test", exitCode: 1, durationMs: 1000 });
    seedGateRun(rig, { name: "test", exitCode: 0, durationMs: 2000 });
    await rig.run("open_pull_request", {});
    const body = rig.host.opened[0]?.body ?? "";
    expect(body).toContain("test: pass (2.0s)");
    expect(body).not.toContain("test: fail");
  });

  test("the body is redacted", async () => {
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
    seedTitle(rig);
    await rig.run("open_pull_request", {});
    expect(rig.host.opened[0]?.body).not.toContain("hunter2hunter2");
  });

  test("a secret in the issue title never reaches the PR title on the fallback path", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const action = rig.registry.resolve("open_pull_request");
    if (!action) throw new Error("no open_pull_request action");
    const ctx = { ...rig.ctx, input: { ...rig.ctx.input, title: "Fix password=hunter2hunter2" } };
    await action.run(ctx, rig.deps, {});
    expect(rig.host.opened[0]?.title).not.toContain("hunter2hunter2");
  });

  test("a run with no accepted plan is an action failure", async () => {
    const rig = await actionRig();
    expect(await rig.run("open_pull_request", {})).toMatchObject({
      ok: false,
      detail: { reason: "no_plan" },
    });
    expect(rig.host.opened).toHaveLength(0);
  });
});
