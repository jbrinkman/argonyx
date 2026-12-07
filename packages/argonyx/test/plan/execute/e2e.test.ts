import { expect, test, vi } from "vitest";
import { executeRun } from "../../../src/engine/interpreter.js";
import { git } from "../../gates/git-fixture.js";
import { exported } from "../../support/engine/harness.js";
import { PASS, planOf, rig, writes } from "./rig.js";

// Every test runs real git commands in a temporary repository; Windows runners are slow at that.
vi.setConfig({ testTimeout: 60_000 });

const tasks = (checkDescription: string) => [
  { id: "model" },
  { id: "view", deps: ["model"], description: "the view" },
  {
    id: "check",
    agent: "validator",
    deps: ["view"],
    description: checkDescription,
    scope: ["src/**"],
  },
];

test("[e2e-and-docs] a scripted three-task run with a dependency, one retry, one review loop, and one replan", async () => {
  const { h, repo } = rig({
    policies: "policies:\n  builder:\n    review: { agent: reviewer }\n",
    script: {
      architect: [
        { ok: planOf(tasks("verify the first way")) },
        { ok: planOf(tasks("verify a better way"), "after the replan") },
      ],
      builder: [
        // model: a retry, then accepted.
        { ok: { status: "failed", summary: "the first try failed" } },
        writes("src/report/model.ts", "feat: add the model"),
        // view: written once, sent back by the reviewer, fixed.
        writes("src/report/view.ts", "feat: add the view"),
        writes("src/report/view.ts", "feat: add the view, handling empty data"),
      ],
      reviewer: [
        PASS,
        { ok: { status: "fail", summary: "s", artifact: "Handle empty data." } },
        PASS,
      ],
      // The validator asks for a replan once, then passes.
      validator: [
        { ok: { status: "replan", summary: "s", artifact: "The check cannot run as planned." } },
        PASS,
      ],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");

  const builder = h.scripted.callsFor("builder");
  expect(builder).toHaveLength(4);
  expect(builder[1]?.task).toContain("the first try failed");
  expect(builder[3]?.task).toContain("Handle empty data.");
  expect(h.scripted.callsFor("architect")).toHaveLength(2);
  expect(h.scripted.callsFor("architect")[1]?.task).toContain("The check cannot run as planned.");

  const subjects = git(repo.dir, "log", "--format=%s").trim().split("\n");
  expect(subjects).toEqual(
    expect.arrayContaining(["feat: add the model", "feat: add the view, handling empty data"]),
  );
  const result = JSON.parse(
    h.store.getPayload(h.store.stepResults(h.runId).get("build") as string) as string,
  );
  expect(result).toEqual({
    status: "ok",
    completed: ["model", "view", "check"],
    replans: 1,
    revisions: 1,
  });
  expect(exported(h.store, h.runId).plan_revisions).toHaveLength(2);
});
