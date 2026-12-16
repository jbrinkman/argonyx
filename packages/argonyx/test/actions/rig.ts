import { join } from "node:path";
import { afterEach } from "vitest";
import { createActionRegistry } from "../../src/actions/registry.js";
import type { LimitKey, ResolvedLimit } from "../../src/config/limits.js";
import type { Store } from "../../src/db/store.js";
import type { StepKind } from "../../src/db/types.js";
import type { EngineAction } from "../../src/engine/registries.js";
import type { CodeHost, PreflightResult, PullRequest } from "../../src/providers/types.js";
import { tempDir } from "../db/helpers.js";
import { harness } from "../support/engine/harness.js";
import { FakeGit } from "../support/fake-git.js";
import { createFileIssueSourceFixture } from "../support/providers/file-fixture.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

/** An in-memory `CodeHost` for action tests; it is not a provider (the real ones are spec 06 and 07). */
export class StubCodeHost implements CodeHost {
  readonly kind = "stub";
  readonly prs: PullRequest[] = [];
  readonly opened: Array<{ branch: string; base: string; title: string; body: string }> = [];
  readonly requiresPush: boolean;
  constructor(requiresPush: boolean) {
    this.requiresPush = requiresPush;
  }
  async preflight(): Promise<PreflightResult> {
    return { ok: true };
  }
  async defaultBranch(): Promise<string> {
    return "main";
  }
  async findPullRequest(branch: string): Promise<PullRequest | null> {
    return this.prs.find((p) => p.branch === branch) ?? null;
  }
  async openPullRequest(input: {
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequest> {
    this.opened.push(input);
    const pr: PullRequest = {
      id: String(this.prs.length + 1),
      url: `https://example.test/pr/${this.prs.length + 1}`,
      branch: input.branch,
      state: "open",
    };
    this.prs.push(pr);
    return pr;
  }
  closingReference(issueKey: string): string {
    return `Closes #${issueKey}`;
  }
}

export const WORKFLOW = `name: t
steps:
  - id: intake
    agent: intake
  - id: plan
    plan:
      planner: architect
      reviewers: []
      max_rounds: 3
      on_exhausted: fail
  - id: build
    execute_plan: plan
  - id: pr-title
    agent: validator
  - id: deliver
    actions:
      - commit_and_push: {}
      - open_pull_request: { from: pr-title }
      - set_marker: { marker: done }
on_failure:
  actions:
    - set_marker: { marker: failed }
    - post_comment: { kind: failure }
`;

export const BRANCH = "arg/1-add-export";

const lim = (value: number): ResolvedLimit => ({
  value,
  source: "user_settings",
  locator: "settings.yaml: follow_up_limit",
});

export interface ActionRigOptions {
  requiresPush?: boolean;
  followUpLimit?: number;
  deliveryAttempts?: number;
  /** Remote branch the origin already holds, as a commit that is not the branch tip. */
  remoteBranchAt?: string;
}

export async function actionRig(options: ActionRigOptions = {}) {
  const limits: Partial<Record<LimitKey, ResolvedLimit>> = {
    ...(options.followUpLimit === undefined ? {} : { follow_up_limit: lim(options.followUpLimit) }),
    ...(options.deliveryAttempts === undefined
      ? {}
      : {
          max_delivery_attempts: {
            value: options.deliveryAttempts,
            source: "user_settings",
            locator: "settings.yaml: max_delivery_attempts",
          },
        }),
  };
  const h = harness({ workflow: WORKFLOW, limits, script: { intake: [], architect: [] } });
  const fx = await createFileIssueSourceFixture();
  cleanups.push(() => fx.teardown());
  const key = await fx.human.createIssue({
    title: "Add export",
    body: "Please.",
    markers: ["trigger", "running"],
  });

  const git = new FakeGit();
  const root = join(tempDir(), "repo");
  const repo = git.createRepo(root, {
    files: { "README.md": "hello\n" },
    origin: { url: "file:///origin.git" },
  });
  const worktree = join(tempDir(), "wt");
  await git.worktreeAdd(root, { branch: BRANCH, path: worktree, startPoint: "main" });
  const remote = repo.remotes.get("origin");
  if (!remote) throw new Error("no origin");
  if (options.remoteBranchAt) remote.heads.set(BRANCH, options.remoteBranchAt);

  const host = new StubCodeHost(options.requiresPush ?? true);
  const ctx = {
    ...h.ctx,
    worktreePath: worktree,
    input: { ...h.ctx.input, issueKey: `arg-${key}`, title: "Add export", body: "Please." },
  };
  const registry = createActionRegistry({
    source: fx.source,
    codeHost: host,
    git,
    issueKey: key,
    branch: BRANCH,
  });
  const action = (name: string): EngineAction => {
    const found = registry.resolve(name);
    if (!found) throw new Error(`no action ${name}`);
    return found;
  };
  const run = (
    name: string,
    args: Record<string, unknown> = {},
    info?: Parameters<EngineAction["run"]>[3],
  ) => action(name).run(ctx, h.deps, args, info);

  const comments = async () => (await fx.source.getIssue(key))?.comments.map((c) => c.body) ?? [];
  const markers = async () => [...((await fx.source.getIssue(key))?.markers ?? [])].sort();
  const intents = () => h.store.exportRun(h.runId)?.intents ?? [];

  return {
    ...h,
    ctx,
    fx,
    key,
    git,
    repo,
    remote,
    host,
    registry,
    run,
    comments,
    markers,
    intents,
    branchSha: () => repo.branchSha(BRANCH) as string,
  };
}

export type ActionRig = Awaited<ReturnType<typeof actionRig>>;

/** Records a finished step with a stored result, as the engine does, and returns its id. */
export function recordStep(
  store: Store,
  runId: string,
  stepKey: string,
  kind: StepKind,
  result: Record<string, unknown>,
): string {
  const stepId = store.startStep({ runId, path: stepKey, stepKey, kind });
  const resultHash = store.putPayload(JSON.stringify(result), "result");
  store.appendStepEvent({ stepId, kind: "finished", outcome: "completed", resultHash });
  return stepId;
}

export const PLAN = {
  summary: "Add a CSV export to the report page.",
  tasks: [
    {
      id: "build",
      agent: "builder",
      description: "implement the export",
      dependencies: [],
      acceptance_criteria: ["export works"],
      scope: ["src/report/**"],
    },
    {
      id: "validate",
      agent: "validator",
      description: "verify the export",
      dependencies: ["build"],
      acceptance_criteria: ["tests pass"],
      scope: ["src/report/**"],
    },
  ],
  coverage: [
    { requirement_id: "AC1", requirement: "Export downloads report.csv", tasks: ["build"] },
    { requirement_id: "AC2", requirement: "One row per record", tasks: ["build", "validate"] },
  ],
};

/** An accepted plan (revision `revision`) recorded the way the plan step records it. */
export function seedPlan(
  rig: Pick<ActionRig, "store" | "runId">,
  options: {
    plan?: Record<string, unknown>;
    commitType?: string;
    commitMessage?: string;
    revision?: number;
    completed?: string[];
  } = {},
): string {
  const plan: Record<string, unknown> = options.plan ?? PLAN;
  const stepId = recordStep(rig.store, rig.runId, "plan", "plan", {
    status: "ok",
    risk: "low",
    summary: "architect summary",
    ...(options.commitType ? { commit_type: options.commitType } : {}),
    ...(options.commitMessage ? { commit_message: options.commitMessage } : {}),
    task_count: 2,
    follow_up_count: Array.isArray(plan.follow_ups) ? plan.follow_ups.length : 0,
  });
  rig.store.recordPlanRevision({
    stepId,
    revision: options.revision ?? 1,
    specText: "# spec",
    planText: JSON.stringify(plan),
  });
  recordStep(rig.store, rig.runId, "build", "execute_plan", {
    status: "ok",
    completed: options.completed ?? ["build", "validate"],
    replans: 0,
    revisions: options.revision ?? 1,
  });
  return stepId;
}

/** The validator's result for the `pr-title` step, as the engine stores an agent result. */
export function seedTitle(
  rig: Pick<ActionRig, "store" | "runId">,
  result: Record<string, unknown> = { status: "pass", title: "feat: add export" },
): string {
  return recordStep(rig.store, rig.runId, "pr-title", "agent", result);
}

export function seedGateRun(
  rig: Pick<ActionRig, "store" | "runId">,
  gate: { name: string; exitCode: number; durationMs: number; timedOut?: boolean },
): void {
  const stepId = rig.store.startStep({
    runId: rig.runId,
    path: "qa",
    stepKey: "qa",
    kind: "agent",
  });
  rig.store.recordGateRun({
    stepId,
    name: gate.name,
    command: `run ${gate.name}`,
    shell: "sh",
    exitCode: gate.exitCode,
    durationMs: gate.durationMs,
    timedOut: gate.timedOut ?? false,
    worktreeUnchanged: true,
  });
}
