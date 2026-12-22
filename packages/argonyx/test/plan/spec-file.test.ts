import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import YAML from "yaml";
import type { EngineDeps } from "../../src/engine/types.js";
import { commitAccepted } from "../../src/gates/commit.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { accept } from "../../src/plan/handler.js";
import { composeSpec, discardSpecFile, writeSpecFile } from "../../src/plan/spec-file.js";
import { gitWorktree } from "../../src/plan/worktree.js";
import { harness } from "../support/engine/harness.js";
import { commitAll, tempRepo } from "../support/fake-repo-fixture.js";
import { envelope, plan, SPEC } from "./fixtures.js";

const NAME = "issue-arg-1-x.md";
const worktreeOf = (repo: ReturnType<typeof tempRepo>) =>
  gitWorktree((dir) => snapshotWorktree(dir, repo.git), repo.git, tmpdir());
const file = (dir: string) => join(dir, ".argonyx", "spec", NAME);

test("[spec-file] a rejected replacement restores the previously committed spec and leaves the tree clean", async () => {
  const repo = tempRepo();
  await writeSpecFile(repo.dir, NAME, "first spec");
  await commitAll(repo.git, repo.dir, "docs: first spec");

  const written = await writeSpecFile(repo.dir, NAME, "second spec");
  expect(written.previous).toBe("first spec\n");
  await repo.git.addAll(repo.dir); // what a rejected commit leaves behind
  expect(await discardSpecFile(worktreeOf(repo), repo.dir, NAME, written.previous)).toEqual({
    ok: true,
  });

  expect(readFileSync(file(repo.dir), "utf8")).toBe("first spec\n");
  expect(await repo.git.statusPaths(repo.dir)).toEqual([]);
});

test("[spec-file] a rejected first spec is removed because the attempt created it", async () => {
  const repo = tempRepo();
  const written = await writeSpecFile(repo.dir, NAME, "only spec");
  expect(written.previous).toBeUndefined();
  await repo.git.addAll(repo.dir);
  expect(await discardSpecFile(worktreeOf(repo), repo.dir, NAME, written.previous)).toEqual({
    ok: true,
  });
  expect(existsSync(file(repo.dir))).toBe(false);
  expect(await repo.git.statusPaths(repo.dir)).toEqual([]);
});

test("[spec-file] when unstaging fails the file is kept and the failure is reported", async () => {
  const repo = tempRepo();
  const written = await writeSpecFile(repo.dir, NAME, "spec");
  repo.git.failOn("unstage", "fatal: index.lock exists");
  const out = await discardSpecFile(worktreeOf(repo), repo.dir, NAME, written.previous);
  expect(out).toMatchObject({ ok: false });
  expect(out.ok === false ? out.error : "").toContain("index.lock");
  expect(readFileSync(file(repo.dir), "utf8")).toBe("spec\n");
});

const rig = () => {
  const repo = tempRepo();
  const h = harness({
    workflow: "name: t\nsteps:\n  - id: p\n    agent: a\n",
    deps: { worktree: worktreeOf(repo) },
  });
  h.ctx.worktreePath = repo.dir;
  return { repo, h };
};
const view = (stepId: string) => ({
  stepId,
  path: "0",
  results: new Map(),
  artifacts: new Map(),
  baseline: () => ({ attempts: 0, iterations: 0 }),
});

test("[spec-file] accept keeps the first plan's spec when a second plan's commit is rejected", async () => {
  const { repo, h } = rig();
  const stepId = h.store.startStep({
    path: "0",
    runId: h.runId,
    stepKey: "p",
    kind: "plan",
    attempt: 1,
  });
  const first = envelope({ artifact: SPEC });
  const ok = await accept(
    { ...h.deps, commitAccepted: (wt, m) => commitAccepted(repo.git, wt, m) },
    h.ctx,
    view(stepId),
    first as never,
    "initial",
  );
  expect(ok.ok).toBe(true);
  const firstWritten = readFileSync(file(repo.dir), "utf8");

  const rejecting: EngineDeps["commitAccepted"] = async (wt) => {
    await repo.git.addAll(wt);
    return { ok: false, feedback: "HOOK: no" };
  };
  const second = envelope({ artifact: `${SPEC}\nchanged\n` });
  const out = await accept(
    { ...h.deps, commitAccepted: rejecting },
    h.ctx,
    view(stepId),
    second as never,
    "replan",
  );
  expect(out).toMatchObject({ ok: false, feedback: "HOOK: no" });
  expect(readFileSync(file(repo.dir), "utf8")).toBe(firstWritten);
  expect(await repo.git.statusPaths(repo.dir)).toEqual([]);
});

test("[spec-file] AC4: the spec file accept writes has one Scope Coverage row per coverage entry", async () => {
  const { repo, h } = rig();
  const stepId = h.store.startStep({
    path: "0",
    runId: h.runId,
    stepKey: "p",
    kind: "plan",
    attempt: 1,
  });
  const coverage = [
    { requirement_id: "AC1", requirement: "Export works", tasks: ["build"] },
    { requirement_id: "AC2", requirement: "Rows match", tasks: ["validate"] },
    { requirement_id: "CN1", requirement: "Use CSV | writer", tasks: ["build", "validate"] },
  ];
  // The architect's table disagrees with coverage and has the wrong number of rows.
  const env = envelope({ artifact: SPEC, plan: plan({ coverage }) });
  const ok = await accept(
    { ...h.deps, commitAccepted: (wt, m) => commitAccepted(repo.git, wt, m) },
    h.ctx,
    view(stepId),
    env as never,
    "initial",
  );
  expect(ok.ok).toBe(true);
  const text = readFileSync(file(repo.dir), "utf8");
  const start = text.indexOf("## Scope Coverage");
  const section = text.slice(start, text.indexOf("## Deferred work"));
  const rows = section
    .split("\n")
    .filter((l) => l.startsWith("|"))
    .slice(2);
  expect(rows).toHaveLength(coverage.length);
  expect(rows).toContain("| CN1 | Use CSV \\| writer | build, validate |");
});

test("[spec-file] accept reports a cleanup failure instead of an ordinary rejection", async () => {
  const { repo, h } = rig();
  const stepId = h.store.startStep({
    path: "0",
    runId: h.runId,
    stepKey: "p",
    kind: "plan",
    attempt: 1,
  });
  const rejecting: EngineDeps["commitAccepted"] = async () => ({ ok: false, feedback: "HOOK: no" });
  repo.git.failOn("unstage", "boom");
  const out = await accept(
    { ...h.deps, commitAccepted: rejecting },
    h.ctx,
    view(stepId),
    envelope() as never,
    "initial",
  );
  expect(out).toMatchObject({ ok: false, cleanupFailed: expect.stringContaining("boom") });
});

test("[spec-file] the composed spec starts with the issue, project_id and alias lines and ends with a plan block equal to the validated plan", () => {
  const validated = plan();
  const text = composeSpec({
    artifact: SPEC,
    issueKey: "arg-7",
    projectId: "proj-9",
    projectAlias: "arg",
    plan: validated,
  });
  const lines = text.split("\n");
  expect(lines.slice(0, 3)).toEqual(["Issue: arg-7", "project_id: proj-9", "alias: arg"]);
  expect(text).toContain(SPEC);

  const open = "```argonyx-plan\n";
  const start = text.indexOf(open);
  expect(start).toBeGreaterThan(-1);
  const block = text.slice(start + open.length, text.lastIndexOf("\n```"));
  expect(text.trimEnd().endsWith("```")).toBe(true);
  expect(YAML.parse(block)).toEqual(validated);
});
