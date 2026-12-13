import { expect, test } from "vitest";
import { executeRun } from "../../../src/engine/interpreter.js";
import { lim, PASS, rig, TWO, writes } from "./rig.js";

const READ_ONLY = ["read", "grep", "find", "ls"];
const NO_MESSAGE = { commit_message: undefined };

test("[commit-recovery] a planned task that changes files and omits commit_message gets one read-only correction and does not spend an attempt", async () => {
  const { h, wt } = rig({
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: TWO }],
      builder: [
        writes("src/report/a.ts", "feat: unused", NO_MESSAGE),
        { ok: { commit_message: "feat: add a" } },
      ],
      validator: [PASS],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  const [attempt, correction] = h.scripted.callsFor("builder");
  expect(h.scripted.callsFor("builder")).toHaveLength(2);
  expect(correction?.tools).toEqual(READ_ONLY);
  expect(correction?.resultSchema).toMatchObject({ required: ["commit_message"] });
  expect(wt.commits(h.ctx.worktreePath).at(-1)).toBe("feat: add a");
  expect(wt.commits(h.ctx.worktreePath)).not.toContain("feat: unused");
  // The correction sees the task and the attempt's own summary, not only the issue.
  expect(correction?.task).toContain("build: do build");
  expect(correction?.task).toContain("## summary\nwrote src/report/a.ts");
  expect(attempt?.tools).not.toEqual(READ_ONLY);
});

test("[commit-recovery] a task whose correction also lacks a message fails the attempt with the same feedback", async () => {
  const { h } = rig({
    execute: "    on_exhausted: fail\n    max_replans: 0\n",
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: TWO }],
      builder: [writes("src/report/a.ts", "feat: unused", NO_MESSAGE), { ok: {} }],
      validator: [PASS],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  expect(h.scripted.callsFor("builder")).toHaveLength(2);
});
