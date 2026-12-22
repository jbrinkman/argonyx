import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { LimitKey, ResolvedLimit, ResolvedLimits } from "../../../src/config/limits.js";
import { DEFAULT_PROJECT_SETTINGS } from "../../../src/config/project-settings.js";
import type { Store } from "../../../src/db/store.js";
import type { AgentDef, DefinitionSet, WorkflowDef } from "../../../src/definitions/resolve.js";
import { parseWorkflow } from "../../../src/definitions/schemas.js";
import type { GuardRegistry } from "../../../src/engine/guards.js";
import type {
  ActionRegistry,
  CheckRegistry,
  StepHandlerRegistry,
} from "../../../src/engine/registries.js";
import type { EngineDeps, RunContext } from "../../../src/engine/types.js";
import { tempDir, tempStore } from "../../db/helpers.js";
import { fakeActions, fakeChecks, fakeHandlers } from "./fake-actions.js";
import { fakeGuards } from "./fake-guards.js";
import { fakeWorktree } from "./fake-worktree.js";
import { type Scripted, scriptedAgents } from "./scripted-agents.js";

const code = (value: number, ceiling?: number): ResolvedLimit => ({
  value,
  source: "user_settings",
  locator: "settings.yaml: limits.defaults",
  ...(ceiling !== undefined ? { ceiling } : {}),
});

export function limits(overrides: Partial<Record<LimitKey, ResolvedLimit>> = {}): ResolvedLimits {
  return {
    step_timeout_seconds: {
      ...code(600, 7200),
      locator: "settings.yaml: limits.defaults.step_timeout_seconds",
    },
    max_attempts: { ...code(3, 10), locator: "settings.yaml: limits.defaults.max_attempts" },
    max_iterations: { ...code(5, 20), locator: "settings.yaml: limits.defaults.max_iterations" },
    max_rounds: code(3, 10),
    max_step_executions: {
      ...code(100, 500),
      locator: "settings.yaml: limits.defaults.max_step_executions",
    },
    max_replans: code(2),
    review_max_iterations: code(5),
    max_result_retries: code(2),
    follow_up_limit: code(5),
    gate_timeout_seconds: code(600),
    concurrency_global: code(4),
    concurrency_per_project: code(2),
    max_consecutive_interruptions: code(3),
    max_delivery_attempts: code(3),
    ...overrides,
  };
}

const PROVENANCE = { layer: "project" as const, contentHash: "h", statusHash: "h" };

export function agent(name: string, extra: Partial<AgentDef> = {}): AgentDef {
  return {
    kind: "agent",
    name,
    description: `${name} agent`,
    tier: "mid",
    tools: [],
    skills: [],
    result: { type: "object" },
    plannable: false,
    projectContext: false,
    prompt: `You are ${name}.`,
    provenance: { ...PROVENANCE, locator: `agents/${name}/agent.md` },
    ...extra,
  };
}

/** A workflow from YAML, parsed by the real schema. */
export function workflow(yaml: string, name = "t"): WorkflowDef {
  const parsed = parseWorkflow(parseYaml(yaml));
  if (!parsed.ok) throw new Error(`bad test workflow: ${JSON.stringify(parsed.errors)}`);
  return {
    ...parsed.value,
    name,
    provenance: { ...PROVENANCE, locator: `workflows/${name}/workflow.yaml` },
  };
}

export interface HarnessOptions {
  workflow: string;
  agents?: Record<string, Partial<AgentDef>>;
  script?: Parameters<typeof scriptedAgents>[0];
  guards?: Parameters<typeof fakeGuards>[0];
  actions?: Parameters<typeof fakeActions>[0];
  checks?: Parameters<typeof fakeChecks>[0];
  handlers?: Parameters<typeof fakeHandlers>[0];
  limits?: Partial<Record<LimitKey, ResolvedLimit>>;
  tiers?: Record<string, string>;
  allowedModels?: string[];
  deps?: Partial<EngineDeps>;
  input?: Partial<RunContext["input"]>;
}

export interface Harness {
  store: Store;
  runId: string;
  deps: EngineDeps;
  ctx: RunContext;
  scripted: Scripted;
  warnings: string[];
  controller: AbortController;
  worktree: string;
}

/** A store with one project and one running run, plus engine dependencies built from fakes. */
export function harness(options: HarnessOptions): Harness {
  const { store } = tempStore();
  store.registerProject({ projectId: "p1", alias: "arg", name: "Argonyx" });
  const created = store.createRun({
    projectId: "p1",
    issueProvider: "file",
    issueRef: "1",
    workflow: "t",
  });
  if (!created.ok) throw new Error("seed failed");
  const worktree = join(tempDir(), "wt");
  mkdirSync(worktree, { recursive: true });
  const scripted = scriptedAgents(options.script ?? {});
  const agents = new Map<string, AgentDef>();
  for (const [name, extra] of Object.entries(options.agents ?? {}))
    agents.set(name, agent(name, extra));
  for (const name of Object.keys(options.script ?? {})) {
    if (!agents.has(name)) agents.set(name, agent(name));
  }
  const definitions: DefinitionSet = {
    agents,
    skills: new Map(),
    workflows: new Map(),
    builtInLibraryHash: "x",
  };
  const warnings: string[] = [];
  let id = 0;
  const clock = new Date("2026-01-01T00:00:00Z");
  const deps: EngineDeps = {
    store,
    definitions,
    profile: { name: "test", tiers: options.tiers ?? { mid: "fake/mid-model" } },
    limits: limits(options.limits),
    allowedModels: options.allowedModels ?? [],
    tmpDir: tempDir(),
    runAgent: scripted.run as EngineDeps["runAgent"],
    guards: fakeGuards(options.guards ?? {}) as GuardRegistry,
    handlers: fakeHandlers(options.handlers ?? {}) as StepHandlerRegistry,
    actions: fakeActions(options.actions ?? {}) as ActionRegistry,
    checks: fakeChecks(options.checks ?? {}) as CheckRegistry,
    projectSettings: DEFAULT_PROJECT_SETTINGS,
    worktree: fakeWorktree().deps.worktree,
    logger: {
      debug() {},
      info() {},
      warn: (_o: object, msg?: string) => void warnings.push(msg ?? ""),
      error() {},
    },
    now: () => clock,
    newId: () => `id-${++id}`,
    ...options.deps,
  };
  const controller = new AbortController();
  const ctx: RunContext = {
    runId: created.runId,
    projectId: "p1",
    projectAlias: "arg",
    worktreePath: worktree,
    baseSha: "base",
    specFileName: "issue-arg-1-x.md",
    workflow: workflow(options.workflow),
    input: {
      issueKey: "1",
      title: "Add export",
      body: "Please add an export button.",
      comments: [],
      ...options.input,
    },
    signal: controller.signal,
  };
  return { store, runId: created.runId, deps, ctx, scripted, warnings, controller, worktree };
}

/** The `step_key`s of every started step in order, e.g. to assert the run order. */
export function startedKeys(store: Store, runId: string): string[] {
  const exp = store.exportRun(runId);
  return (exp?.steps ?? [])
    .filter((s) => !s.events.some((e) => e.kind === "skipped"))
    .map((s) => s.step_key);
}

/** The export of the run, which every test reads instead of poking at tables. */
export function exported(store: Store, runId: string) {
  const exp = store.exportRun(runId, { withPayloads: true });
  if (!exp) throw new Error("run missing");
  return exp;
}

export function stepRows(store: Store, runId: string, key: string) {
  return exported(store, runId).steps.filter((s) => s.step_key === key);
}

export function runEvents(store: Store, runId: string, kind: string) {
  return exported(store, runId).events.filter((e) => e.kind === kind);
}
