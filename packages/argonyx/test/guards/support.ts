import { nodeExec } from "../../src/config/exec.js";
import type { ProjectSettings } from "../../src/config/project-settings.js";
import { DEFAULT_PROJECT_SETTINGS } from "../../src/config/project-settings.js";
import type { GuardInput } from "../../src/engine/guards.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { gitWorktree } from "../../src/plan/worktree.js";
import { tempDir } from "../db/helpers.js";
import { tempRepo, write } from "../gates/git-fixture.js";
import { fakeWorktree } from "../support/engine/fake-worktree.js";
import { type Harness, harness } from "../support/engine/harness.js";

const snapshotReal = (dir: string) => snapshotWorktree(dir, nodeExec);

function plainDir(files: Record<string, string> = { "a.txt": "a\n" }): {
  dir: string;
  base: string;
} {
  const dir = tempDir();
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  return { dir, base: "base" };
}

export interface GuardRig {
  h: Harness;
  repo: { dir: string; base: string };
  /** A post-phase input whose snapshotBefore was taken now. */
  input(extra?: Partial<GuardInput>): Promise<GuardInput>;
}

/** A harness whose worktree is a real temporary git repository. */
export function guardRig(
  settings: Partial<ProjectSettings> = {},
  files?: Record<string, string>,
  agentResult: object = { type: "object" },
  options: { fake?: boolean } = {},
): GuardRig {
  // `fake` swaps git for the in-memory worktree, for guards whose logic needs no repository.
  const fake = options.fake ? fakeWorktree() : undefined;
  const repo = fake ? plainDir(files) : tempRepo(files);
  const snapshot = (dir: string) => (fake ? fake.deps.snapshot : snapshotReal)?.(dir) as never;
  const h = harness({
    workflow: "name: t\nsteps:\n  - id: build\n    agent: builder\n",
    agents: { builder: { result: agentResult as never } },
    deps: {
      projectSettings: { ...DEFAULT_PROJECT_SETTINGS, ...settings },
      worktree: fake
        ? fake.deps.worktree
        : gitWorktree((dir) => snapshotWorktree(dir, nodeExec), nodeExec),
    },
  });
  h.ctx.worktreePath = repo.dir;
  h.ctx.baseSha = repo.base;
  const stepId = h.store.startStep({
    path: "build",
    runId: h.runId,
    stepKey: "build",
    kind: "agent",
    agent: "builder",
    attempt: 1,
  });
  return {
    h,
    repo,
    async input(extra = {}) {
      return {
        phase: "post",
        stepId,
        agent: "builder",
        worktreePath: repo.dir,
        attempt: 1,
        snapshotBefore: await snapshot(repo.dir),
        result: { status: "pass" },
        ctx: h.ctx,
        deps: h.deps,
        ...extra,
      };
    },
  };
}
