import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentRunSpec, RunHooks } from "@argonyx/subagents";
import type { LimitKey, ResolvedLimit } from "../../../src/config/limits.js";
import { DEFAULT_PROJECT_SETTINGS } from "../../../src/config/project-settings.js";
import type { AgentDef } from "../../../src/definitions/resolve.js";
import type { Guard } from "../../../src/engine/guards.js";
import { guardEngineDeps } from "../../../src/guards/engine-deps.js";
import { createGuardRegistry } from "../../../src/guards/registry.js";
import { planChecks, planGuards, planHandlers } from "../../../src/plan/index.js";
import { tempDir } from "../../db/helpers.js";
import { GOOD_ISSUE } from "../../issues/fixtures.js";
import { fakeMachine } from "../../support/core-deps.js";
import { fakeWorktree } from "../../support/engine/fake-worktree.js";
import { harness } from "../../support/engine/harness.js";
import type { Reply } from "../../support/engine/scripted-agents.js";
import { FakeGit } from "../../support/fake-git.js";
import { COVERAGE, envelope, SPEC } from "../fixtures.js";

export const lim = (value: number): ResolvedLimit => ({
  value,
  source: "user_settings",
  locator: "settings.yaml: limits.defaults",
  ceiling: 10,
});

export function workflowYaml(execute = "", policies = ""): string {
  return `name: t
punch_outs:
  stuck: { message: "Stuck" }
${policies}steps:
  - id: plan
    plan:
      planner: architect
      reviewers: []
      max_rounds: 3
      on_exhausted: fail
  - id: build
    execute_plan: plan
${execute}`;
}

/** A plan of `tasks` where every requirement is covered by the first task. */
export function planOf(
  tasks: Array<{
    id: string;
    agent?: string;
    deps?: string[];
    description?: string;
    scope?: string[];
  }>,
  summary = "a plan",
) {
  const first = tasks[0]?.id ?? "build";
  const plan = {
    summary,
    tasks: tasks.map((t) => ({
      id: t.id,
      agent: t.agent ?? "builder",
      description: t.description ?? `do ${t.id}`,
      dependencies: t.deps ?? [],
      acceptance_criteria: [`${t.id} works`, `${t.id} is tested`],
      scope: t.scope ?? ["src/report/**"],
    })),
    coverage: COVERAGE.map((c) => ({ ...c, tasks: [first] })),
  };
  return envelope({
    plan,
    summary,
    artifact: `${SPEC.replaceAll("| build |", `| ${first} |`)}\n<!-- ${summary} -->\n`,
  });
}

export const TWO = planOf([
  { id: "build" },
  { id: "validate", agent: "validator", deps: ["build"], scope: ["src/**"] },
]);

/** A builder reply that writes `file` and reports done, with a commit message. */
export function writes(
  file: string,
  message = "feat: add the file",
  extra: Record<string, unknown> = {},
): ReplyFn {
  return (spec: AgentRunSpec, call) => {
    const full = join(spec.cwd, file);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, `attempt ${call}\n`);
    return { ok: { status: "done", summary: `wrote ${file}`, commit_message: message, ...extra } };
  };
}

export type ReplyFn = (spec: AgentRunSpec, call: number, hooks: RunHooks) => Reply;

export const PASS: Reply = { ok: { status: "pass", summary: "fine" } };
export const VALID: Reply = { ok: { status: "pass", summary: "all good" } };

export interface RigOptions {
  execute?: string;
  policies?: string;
  script: Record<string, Reply[]>;
  agents?: Record<string, Partial<AgentDef>>;
  limits?: Partial<Record<LimitKey, ResolvedLimit>>;
  noCommit?: boolean;
  /** Extra guards by name, for tests that need a guard with a side effect. */
  extraGuards?: Record<string, Guard>;
}

export function rig(options: RigOptions) {
  const dir = tempDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "a.txt"), "a\n");
  const wt = fakeWorktree();
  const repo = { dir };
  const guardDeps = guardEngineDeps(DEFAULT_PROJECT_SETTINGS, {
    git: new FakeGit(),
    machine: fakeMachine(),
    extra: planGuards,
  });
  const h = harness({
    workflow: workflowYaml(options.execute, options.policies),
    input: { body: GOOD_ISSUE },
    agents: {
      architect: {},
      builder: { plannable: true, tools: ["read", "write", "edit", "bash"] },
      validator: { plannable: true, tools: ["read"] },
      reviewer: {},
      diagnoser: {},
      ...options.agents,
    },
    script: options.script as never,
    ...(options.limits ? { limits: options.limits } : {}),
    deps: {
      ...guardDeps,
      ...wt.deps,
      guards: createGuardRegistry({
        git: new FakeGit(),
        machine: fakeMachine(),
        extra: { ...planGuards, ...options.extraGuards },
      }),
      handlers: planHandlers(),
      checks: planChecks(),
      ...(options.noCommit ? { commitAccepted: undefined as never } : {}),
    },
  });
  h.ctx.worktreePath = repo.dir;
  return { h, repo, wt };
}
