import { nodeExec } from "../../src/config/exec.js";
import type { ProjectSettings } from "../../src/config/project-settings.js";
import { DEFAULT_PROJECT_SETTINGS } from "../../src/config/project-settings.js";
import type { GuardInput } from "../../src/engine/guards.js";
import { snapshotWorktree } from "../../src/gates/snapshot.js";
import { tempRepo } from "../gates/git-fixture.js";
import { type Harness, harness } from "../support/engine/harness.js";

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
): GuardRig {
  const repo = tempRepo(files);
  const h = harness({
    workflow: "name: t\nsteps:\n  - id: build\n    agent: builder\n",
    agents: { builder: { result: agentResult as never } },
    deps: { projectSettings: { ...DEFAULT_PROJECT_SETTINGS, ...settings } },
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
        snapshotBefore: await snapshotWorktree(repo.dir, nodeExec),
        result: { status: "pass" },
        ctx: h.ctx,
        deps: h.deps,
        ...extra,
      };
    },
  };
}
