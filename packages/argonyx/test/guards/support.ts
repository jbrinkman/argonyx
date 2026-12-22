import { tmpdir } from "node:os";
import type { ProjectSettings } from "../../src/config/project-settings.js";
import { DEFAULT_PROJECT_SETTINGS } from "../../src/config/project-settings.js";
import type { GuardInput } from "../../src/engine/guards.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { gitWorktree } from "../../src/plan/worktree.js";
import { type Harness, harness } from "../support/engine/harness.js";
import { type TempFakeRepo, tempRepo } from "../support/fake-repo-fixture.js";

export interface GuardRig {
  h: Harness;
  repo: TempFakeRepo;
  /** A post-phase input whose snapshotBefore was taken now. */
  input(extra?: Partial<GuardInput>): Promise<GuardInput>;
}

/** A harness whose worktree is a FakeGit repository in a temporary directory. */
export function guardRig(
  settings: Partial<ProjectSettings> = {},
  files?: Record<string, string>,
  agentResult: object = { type: "object" },
): GuardRig {
  const repo = tempRepo(files);
  const snapshot = (dir: string) => snapshotWorktree(dir, repo.git);
  const h = harness({
    workflow: "name: t\nsteps:\n  - id: build\n    agent: builder\n",
    agents: { builder: { result: agentResult as never } },
    deps: {
      projectSettings: { ...DEFAULT_PROJECT_SETTINGS, ...settings },
      worktree: gitWorktree(snapshot, repo.git, tmpdir()),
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
