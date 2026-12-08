import { describe, expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { GOOD_ISSUE, REPLACE } from "../issues/fixtures.js";
import { workflow } from "../support/engine/harness.js";
import { actionRig, PLAN, recordStep, seedPlan } from "./rig.js";

const bodyOf = (title: string, deps = "none") =>
  REPLACE("# Add CSV export to the report page", `# ${title}`).replace(
    "Dependencies: none",
    `Dependencies: ${deps}`,
  );

const followUp = (key: string, title: string, deps = "none", epic = "mvp") => ({
  key,
  title,
  body: bodyOf(title, deps),
  epic,
});

const withFollowUps = (list: unknown[]) => ({ ...PLAN, follow_ups: list });

describe("create_issues (R5)", () => {
  test("no follow-ups is a success with nothing created", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    expect(await rig.run("create_issues", { from: "plan" })).toMatchObject({
      ok: true,
      detail: { created: [] },
    });
  });

  test("created issues carry the epic label and no marker, so the watcher does not admit them", async () => {
    const rig = await actionRig();
    seedPlan(rig, { plan: withFollowUps([followUp("docs", "Document the export")]) });
    const out = await rig.run("create_issues", { from: "plan" });
    expect(out.ok).toBe(true);
    const created = (out.detail as { created: Array<{ key: string; title: string }> }).created;
    expect(created).toHaveLength(1);
    const issue = await rig.fx.source.getIssue(created[0]?.key ?? "");
    expect(issue?.title).toBe("Document the export");
    expect([...(issue?.markers ?? [])]).toEqual([]);
    expect(issue?.attributes.labels).toContain("epic:mvp");
    expect((await rig.fx.source.listAdmittable()).map((i) => i.key)).not.toContain(created[0]?.key);
  });

  test("a placeholder naming an earlier follow-up becomes its real key", async () => {
    const rig = await actionRig();
    seedPlan(rig, {
      plan: withFollowUps([
        followUp("first", "Build the first part"),
        followUp("second", "Build the second part", "#{first}"),
      ]),
    });
    const out = await rig.run("create_issues", { from: "plan" });
    expect(out.ok).toBe(true);
    const [a, b] = (out.detail as { created: Array<{ key: string }> }).created;
    const second = await rig.fx.source.getIssue(b?.key ?? "");
    expect(second?.body).toContain(`Dependencies: #${a?.key}`);
    expect(second?.body).not.toContain("#{");
  });

  test("a placeholder naming a later or absent key fails the action and creates nothing for that entry", async () => {
    for (const deps of ["#{second}", "#{ghost}"]) {
      const rig = await actionRig();
      seedPlan(rig, {
        plan: withFollowUps([
          followUp("first", "Build the first part", deps),
          followUp("second", "Build the second part"),
        ]),
      });
      const out = await rig.run("create_issues", { from: "plan" });
      expect(out).toMatchObject({ ok: false, detail: { reason: "unresolved_placeholder" } });
      expect(await rig.fx.source.getIssue("2")).toBeNull();
    }
  });

  test("an invalid body fails with the findings and creates nothing for that entry", async () => {
    const rig = await actionRig();
    seedPlan(rig, {
      plan: withFollowUps([
        followUp("good", "A fine follow-up"),
        { key: "bad", title: "Thin", body: "# Thin\n\nnothing else\n", epic: "mvp" },
      ]),
    });
    const out = await rig.run("create_issues", { from: "plan" });
    expect(out).toMatchObject({ ok: false, detail: { reason: "invalid_follow_up", key: "bad" } });
    expect((out.detail as { findings: unknown[] }).findings.length).toBeGreaterThan(0);
    expect(await rig.fx.source.getIssue("2")).not.toBeNull();
    expect(await rig.fx.source.getIssue("3")).toBeNull();
  });

  test.each([
    ["empty", ""],
    ["whitespace-only", "  "],
  ])(
    "a follow-up with an %s epic fails instead of being created without an epic label",
    async (_name, epic) => {
      const rig = await actionRig();
      seedPlan(rig, {
        plan: withFollowUps([
          followUp("good", "A fine follow-up"),
          followUp("bad", "Needs a label", "none", epic),
        ]),
      });
      const out = await rig.run("create_issues", { from: "plan" });
      expect(out).toMatchObject({ ok: false, detail: { reason: "invalid_follow_up", key: "bad" } });
      expect(JSON.stringify(out.detail)).toContain("epic");
      expect(await rig.fx.source.getIssue("2")).not.toBeNull();
      expect(await rig.fx.source.getIssue("3")).toBeNull();
    },
  );

  test("a second call for the same plan step does not create an issue twice", async () => {
    const rig = await actionRig();
    seedPlan(rig, {
      plan: withFollowUps([
        followUp("first", "Build the first part"),
        followUp("second", "Build the second part", "#{first}"),
      ]),
    });
    const a = await rig.run("create_issues", { from: "plan" });
    const b = await rig.run("create_issues", { from: "plan" });
    expect(b).toEqual(a);
    expect(await rig.fx.source.getIssue("4")).toBeNull();
    expect(rig.intents().filter((i) => i.action_key.startsWith("follow_up:plan:"))).toHaveLength(2);
  });

  test("more follow-ups than follow_up_limit fails the action with a follow_up_limit notice", async () => {
    const rig = await actionRig({ followUpLimit: 1 });
    seedPlan(rig, {
      plan: withFollowUps([followUp("one", "First one"), followUp("two", "Second one")]),
    });
    const out = await rig.run("create_issues", { from: "plan" });
    expect(out).toMatchObject({ ok: false, detail: { reason: "follow_up_limit_exceeded" } });
    expect(JSON.stringify(out.detail)).toContain("LIMIT HIT: follow-up tasks (follow_up_limit)");
    expect(await rig.fx.source.getIssue("2")).toBeNull();
    expect(rig.store.exportRun(rig.runId)?.limit_events.map((e) => e.limit_key)).toContain(
      "follow_up_limit",
    );
  });

  test("follow_up_limit holds across plan steps: a second plan's follow-up is refused, a retry of the first still succeeds", async () => {
    const rig = await actionRig({ followUpLimit: 1 });
    seedPlan(rig, { plan: withFollowUps([followUp("one", "First one")]) });
    expect((await rig.run("create_issues", { from: "plan" })).ok).toBe(true);

    const second = recordStep(rig.store, rig.runId, "plan2", "plan", {
      status: "ok",
      risk: "low",
      summary: "second plan",
    });
    rig.store.recordPlanRevision({
      stepId: second,
      revision: 1,
      specText: "# spec",
      planText: JSON.stringify(withFollowUps([followUp("two", "Second one")])),
    });
    const refused = await rig.run("create_issues", { from: "plan2" });
    expect(refused).toMatchObject({ ok: false, detail: { reason: "follow_up_limit_exceeded" } });
    expect(JSON.stringify(refused.detail)).toContain(
      "LIMIT HIT: follow-up tasks (follow_up_limit)",
    );
    expect(await rig.fx.source.getIssue("3")).toBeNull();

    // An unchanged retry of the first batch creates nothing new and still succeeds.
    expect((await rig.run("create_issues", { from: "plan" })).ok).toBe(true);
    expect(await rig.fx.source.getIssue("3")).toBeNull();
  });

  test("the follow_up_limit notice reaches the failure comment posted by on_failure", async () => {
    const rig = await actionRig({ followUpLimit: 1 });
    seedPlan(rig, {
      plan: withFollowUps([followUp("one", "First one"), followUp("two", "Second one")]),
    });
    const out = await executeRun(
      { ...rig.deps, actions: rig.registry },
      {
        ...rig.ctx,
        workflow: workflow(
          `name: t
steps:
  - id: deliver
    actions:
      - create_issues: { from: plan }
on_failure:
  actions:
    - post_comment: { kind: failure }
`,
          "deliver",
        ),
      },
    );
    expect(out).toMatchObject({ state: "failed", reason: "action_failed:create_issues" });
    const [body = ""] = await rig.comments();
    expect(body).toContain("LIMIT HIT: follow-up tasks (follow_up_limit)");
  });

  test("the follow_ups comment lists the created issue keys and titles", async () => {
    const rig = await actionRig();
    seedPlan(rig, { plan: withFollowUps([followUp("docs", "Document the export")]) });
    await rig.run("create_issues", { from: "plan" });
    expect(await rig.run("post_comment", { kind: "follow_ups", from: "plan" })).toMatchObject({
      ok: true,
    });
    const [body = ""] = await rig.comments();
    expect(body).toContain("Document the export");
    expect(body).toMatch(/#\d+/);
    expect(rig.intents().map((i) => i.action_key)).toContain("comment:follow_ups");
  });

  test("the follow_ups comment lists the title the issue was created with, not the plan's title field", async () => {
    const rig = await actionRig();
    const item = {
      ...followUp("docs", "Export documentation"),
      body: bodyOf("Document CSV export"),
    };
    seedPlan(rig, { plan: withFollowUps([item]) });
    await rig.run("create_issues", { from: "plan" });
    await rig.run("post_comment", { kind: "follow_ups", from: "plan" });
    const [body = ""] = await rig.comments();
    expect(body).toContain("Document CSV export");
    expect(body).not.toContain("Export documentation");
  });

  test("a plan that is missing is an action failure", async () => {
    const rig = await actionRig();
    expect(await rig.run("create_issues", { from: "plan" })).toMatchObject({
      ok: false,
      detail: { reason: "no_plan" },
    });
    expect(GOOD_ISSUE).toContain("Dependencies: none");
  });
});
