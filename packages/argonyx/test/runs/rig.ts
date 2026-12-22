import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRunResult, BashOperations } from "@argonyx/subagents";
import { afterEach } from "vitest";
import { parse as parseYaml } from "yaml";
import { loadLibrary } from "../../src/config/library.js";
import { parseProjectSettings } from "../../src/config/project-settings.js";
import { settingsRecordText } from "../../src/config/startup.js";
import { DEFAULT_USER_SETTINGS, type UserSettings } from "../../src/config/user-settings.js";
import { FsSource } from "../../src/definitions/sources.js";
import type { ActionRegistry, EngineAction } from "../../src/engine/registries.js";
import { nodeProcessRunner, type ProcessRunner } from "../../src/gates/process.js";
import { LocalCodeHost } from "../../src/providers/local/host.js";
import type { Marker } from "../../src/providers/types.js";
import { type ManagerDeps, RunManager } from "../../src/runs/manager.js";
import { postCommentIntent, setMarkerIntent } from "../../src/runs/projection.js";
import { RunScheduler } from "../../src/runs/scheduler.js";
import type { Admission, ProjectRuntime } from "../../src/runs/types.js";
import { tempStore } from "../db/helpers.js";
import { agentMd, libraryYaml } from "../definitions/fixtures.js";
import type { Reply } from "../support/engine/scripted-agents.js";
import { type Scripted, scriptedAgents } from "../support/engine/scripted-agents.js";
import { FakeGit } from "../support/fake-git.js";
import { createFileIssueSourceFixture } from "../support/providers/file-fixture.js";
import { makeTempDir, removeDir } from "../support/providers/file-support.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

/** `node scripts/setup.mjs <arg>`: appends the arg to the ignored setup.log; `fail` exits 3. */
const SETUP_SCRIPT = `import { appendFileSync } from "node:fs";
const arg = process.argv[2] ?? "";
appendFileSync("setup.log", \`\${arg}\\n\`);
if (arg.startsWith("fail")) {
  console.log("setup exploded: " + arg);
  process.exit(3);
}
`;

export const FLOW = `name: flow
punch_outs:
  approve: { message: "Approve the work?" }
steps:
  - id: work
    agent: worker
  - id: finish
    actions:
      - set_marker: { marker: done }
`;

export const PAUSING = `name: flow
punch_outs:
  approve: { message: "Approve the work?" }
steps:
  - id: work
    agent: worker
  - id: gate
    punch_out: approve
  - id: after
    agent: worker
  - id: finish
    actions:
      - set_marker: { marker: done }
`;

export interface RigOptions {
  workflow?: string;
  /** Extra files committed to the project's default branch. */
  files?: Record<string, string>;
  /** The project's `projects/arg/settings.yaml` in the config folder. */
  settingsYaml?: string;
  /** The user `settings.yaml` text the settings record carries. */
  userSettingsYaml?: string;
  script?: Record<string, Reply[]>;
  globalCap?: number;
  perProjectCap?: number;
  /** Where the per-project cap comes from; default the user settings. */
  perProjectCapSource?: "project_settings";
  /** Replaces the scripted agent runner. */
  runAgent?: Scripted["run"];
  /**
   * The manager's `modelRuntime` option. Default `null`: scripted agents, and no read of the
   * machine's Pi configuration. `"default"` leaves the option unset, as production code would.
   */
  modelRuntime?: ManagerDeps["modelRuntime"] | "default";
  userSettings?: Partial<UserSettings>;
  actions?: Record<string, EngineAction["run"]>;
  /** The built-in library directory to read in place; default: an empty library (just `library.yaml`). */
  builtInDir?: string;
  /** The manager's `exec` option: the process runner for gates and setup (tests pass `fakeCommands()`). */
  exec?: ProcessRunner;
  /** The body of the issue the rig creates; default "Please.". */
  issueBody?: string;
  /** The author of the issue the rig creates; default "alice". `null` creates it with no known author. */
  issueAuthor?: string | null;
  /** Leave the manager's `actions` option unset, so it builds the real delivery registry. */
  realActions?: boolean;
  /** The manager's `reportCapacity` option (the watcher turns it off). */
  reportCapacity?: boolean;
  /** The machine's executor for agent `bash` commands; unset means the local shell. */
  shell?: BashOperations;
}

export async function makeRig(options: RigOptions = {}) {
  const root = await makeTempDir("argonyx-runs-");
  cleanups.push(() => removeDir(root));
  const repo = join(root, "repo");
  const fake = new FakeGit();
  const files: Record<string, string> = {
    ".gitignore": "setup.log\nnode_modules/\n",
    "README.md": "hello\n",
    "scripts/setup.mjs": SETUP_SCRIPT,
    ...options.files,
  };
  const fakeRepo = fake.createRepo(repo, {
    files,
    origin: { url: join(root, "origin.git") },
  });
  fakeRepo.setOriginHead("main");
  // The remote tracking ref, as after a push with -u.
  fakeRepo.refs.set("refs/remotes/origin/main", fakeRepo.branchSha("main") as string);

  const builtIn = join(root, "builtin");
  await mkdir(builtIn);
  await writeFile(join(builtIn, "library.yaml"), libraryYaml());

  // Everything an operator edits lives in the config folder, outside the repository.
  const configRepo = join(root, "config");
  const projectDir = join(configRepo, "projects", "arg");
  await mkdir(join(projectDir, "workflows", "flow"), { recursive: true });
  await mkdir(join(projectDir, "agents", "worker"), { recursive: true });
  await writeFile(join(projectDir, "workflows", "flow", "workflow.yaml"), options.workflow ?? FLOW);
  await writeFile(join(projectDir, "agents", "worker", "agent.md"), agentMd("worker"));
  await writeFile(join(configRepo, "settings.yaml"), options.userSettingsYaml ?? "");
  if (options.settingsYaml) {
    await writeFile(join(projectDir, "settings.yaml"), options.settingsYaml);
  }

  const { store, path: dbPath } = tempStore();
  // The scratch directory core writes into (checkpoint indexes, skill folders), inside the rig root.
  const tmpDir = join(root, "tmp");
  await mkdir(tmpDir);
  store.registerProject({ projectId: "p1", alias: "arg", name: "Argonyx" });
  const fx = await createFileIssueSourceFixture();
  cleanups.push(() => fx.teardown());
  const dir = join(root, "provider");
  await mkdir(dir);

  const parsed = parseProjectSettings(
    options.settingsYaml ? parseYaml(options.settingsYaml) : undefined,
  );
  const builtInSource = new FsSource(options.builtInDir ?? builtIn);
  /** What the watcher does at start: read the config folder once. */
  const loadStartup = async () => {
    const projectText = await readFile(join(projectDir, "settings.yaml"), "utf8").catch(() => "");
    return {
      settingsRecord: settingsRecordText({
        userText: await readFile(join(configRepo, "settings.yaml"), "utf8"),
        alias: "arg",
        projectText,
      }),
      library: await loadLibrary({ configDir: configRepo, alias: "arg", builtIn: builtInSource }),
    };
  };
  const startup = await loadStartup();
  const userSettings: UserSettings = {
    ...DEFAULT_USER_SETTINGS,
    profiles: { default: { tiers: { mid: "fake/mid-model" } } },
    ...options.userSettings,
  };
  const project: ProjectRuntime = {
    record: {
      project_id: "p1",
      name: "Argonyx",
      alias: "arg",
      path: repo,
      issue_source: { kind: "file" },
      code_host: { kind: "local" },
    },
    repoPath: repo,
    defaultBranch: "main",
    issueSource: fx.source,
    codeHost: new LocalCodeHost({ repoPath: repo, dir, git: fake }),
    userSettings,
    projectSettings: { settings: parsed.settings },
    ...startup,
  };

  const scripted = scriptedAgents(options.script ?? { worker: [{ ok: { status: "pass" } }] });
  const scheduler = new RunScheduler({
    globalCap: options.globalCap ?? 4,
    perProjectCap: () =>
      options.perProjectCapSource
        ? { value: options.perProjectCap ?? 4, source: options.perProjectCapSource }
        : (options.perProjectCap ?? 4),
  });
  const actions: ActionRegistry = {
    resolve(name): EngineAction | undefined {
      const custom = options.actions?.[name];
      if (custom) return { name, run: custom };
      if (name === "set_marker") {
        return {
          name,
          async run(ctx, _deps, args) {
            await setMarkerIntent({
              store,
              runId: ctx.runId,
              source: fx.source,
              issueKey: ctx.input.issueKey.replace(/^arg-/, ""),
              marker: args.marker as Marker,
            });
            return { ok: true };
          },
        };
      }
      if (name === "post_comment") {
        return {
          name,
          async run(ctx, _deps, args) {
            if (args.marker === "explode") throw new Error("kaboom token=hunter2hunter2");
            await postCommentIntent({
              store,
              runId: ctx.runId,
              source: fx.source,
              issueKey: ctx.input.issueKey.replace(/^arg-/, ""),
              actionKey: `comment:text:${String(args.kind)}`,
              body: String(args.text ?? ""),
            });
            return { ok: true };
          },
        };
      }
      return undefined;
    },
  };
  const warnings: string[] = [];
  /** Every warning and error message the manager logged. */
  const logged: string[] = [];
  /** Every info message the manager logged. */
  const infos: string[] = [];
  const logger = {
    debug() {},
    info: (_o: object, msg?: string) => void infos.push(msg ?? ""),
    warn: (_o: object, msg?: string) => {
      warnings.push(msg ?? "");
      logged.push(msg ?? "");
    },
    error: (_o: object, msg?: string) => void logged.push(msg ?? ""),
  };
  let n = 0;
  const manager = new RunManager({
    store,
    logger,
    scheduler,
    runAgent: (options.runAgent ?? scripted.run) as never,
    git: fake,
    machine: {
      env: process.env,
      platform: process.platform,
      tmpDir,
      processRunner: options.exec ?? nodeProcessRunner({ platform: process.platform }),
      ...(options.shell ? { shell: options.shell } : {}),
    },
    ...(options.realActions ? {} : { actions }),
    ...(options.modelRuntime === "default" ? {} : { modelRuntime: options.modelRuntime ?? null }),
    newId: () => `id-${++n}`,
    ...(options.reportCapacity === undefined ? {} : { reportCapacity: options.reportCapacity }),
  });
  const settled: Array<{ runId: string; outcome: string }> = [];
  manager.onSettled((runId, outcome) => void settled.push({ runId, outcome }));

  const author = "alice";
  const issueAuthor = options.issueAuthor === null ? undefined : (options.issueAuthor ?? author);
  const key = await fx.human.createIssue({
    title: "Add export",
    body: options.issueBody ?? "Please.",
    markers: ["trigger"],
    ...(issueAuthor === undefined ? {} : { author: issueAuthor }),
  });
  const admission = async (issueKey = key, extra: Partial<Admission> = {}): Promise<Admission> => {
    const issue = await fx.source.getIssue(issueKey);
    if (!issue) throw new Error("no issue");
    return { issue, workflowName: "flow", routeRule: "default", resolvedBy: "poll", ...extra };
  };
  const markers = async (issueKey = key) =>
    [...((await fx.source.getIssue(issueKey))?.markers ?? [])].sort();
  const comments = async (issueKey = key) =>
    (await fx.source.getIssue(issueKey))?.comments.map((c) => c.body) ?? [];
  const setupLog = async (worktree: string) => {
    const path = join(worktree, "setup.log");
    return existsSync(path) ? (await readFile(path, "utf8")).split("\n").filter(Boolean) : [];
  };
  return {
    root,
    author,
    repo,
    git: fake,
    store,
    fx,
    key,
    project,
    manager,
    scheduler,
    scripted,
    warnings,
    logged,
    infos,
    settled,
    admission,
    markers,
    comments,
    setupLog,
    configRepo,
    projectDir,
    loadStartup,
    dbPath,
  };
}

export type Rig = Awaited<ReturnType<typeof makeRig>>;

/** An agent runner that never returns, whatever the signal says. */
export const ignoresAbort: Scripted["run"] = () => new Promise<AgentRunResult>(() => {});

export async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}
