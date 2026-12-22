import { expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { createGuardRegistry } from "../../src/guards/registry.js";
import { fakeMachine } from "../support/core-deps.js";
import { harness } from "../support/engine/harness.js";
import { commitAll, tempRepo, write } from "../support/fake-repo-fixture.js";

// The pr-title step as the issue-to-pr workflow declares it, after a step that holds the plan and
// the spec. The marker strings are distinct, so the prompt check cannot match by accident.
const WORKFLOW = `name: t
steps:
  - id: plan
    agent: architect
  - id: pr-title
    agent: validator
    guards:
      pre:
        - pr_changes
      post:
        - schema
`;

const PLAN_MARKER = "PLANMARK-7731";
const SPEC_MARKER = "SPECMARK-4402";
const COMMIT_MARKER = "COMMITMARK-9148";

test("[pr-title] the pr-title task holds the issue and the changed paths, and no commit message, plan or spec", async () => {
  const repo = tempRepo({ "a.txt": "a\n" });
  // A committed change (carries a commit message marker) and an untracked change.
  write(repo.dir, "src/export/csv.ts", "export const csv = 1;\n");
  await commitAll(repo.git, repo.dir, `feat: ${COMMIT_MARKER} add the csv writer`);
  write(repo.dir, "src/export/new-button.ts", "export const button = 1;\n");

  const h = harness({
    workflow: WORKFLOW,
    agents: { architect: {}, validator: {} },
    script: {
      architect: [
        {
          ok: {
            status: "ok",
            risk: "low",
            summary: `plan ${PLAN_MARKER}`,
            commit_type: "docs",
            commit_message: `docs: ${SPEC_MARKER} add the spec`,
            artifact: `# Spec ${SPEC_MARKER}`,
            plan: { summary: `plan ${PLAN_MARKER}`, tasks: [], coverage: [] },
          },
        },
      ],
      validator: [{ ok: { status: "pass", summary: "fine", title: "feat: add export" } }],
    },
    deps: { guards: createGuardRegistry({ git: repo.git, machine: fakeMachine() }) },
    input: { title: "Add export", body: "Please add an export button." },
  });
  h.ctx.worktreePath = repo.dir;
  h.ctx.baseSha = repo.base;

  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");

  const [call] = h.scripted.callsFor("validator");
  const task = call?.task ?? "";
  expect(task).toContain("Add export");
  expect(task).toContain("Please add an export button.");
  expect(task).toContain("src/export/csv.ts");
  expect(task).toContain("src/export/new-button.ts");
  expect(task).not.toContain(COMMIT_MARKER);
  expect(task).not.toContain(PLAN_MARKER);
  expect(task).not.toContain(SPEC_MARKER);
});
