import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { readProjectList } from "../../src/config/registry.js";
import { type CoreNotice, createCore, type WatchRefusal } from "../../src/core/create-core.js";
import { openStore } from "../../src/db/open.js";
import { configLocationFile, dataDir, type PathEnv, writeConfigLocation } from "../../src/paths.js";
import { FileIssueSource } from "../../src/providers/file/source.js";
import { acquireWatchLock } from "../../src/watcher/lock.js";
import { gitFake, makeRepo, run, type Sandbox, sandbox } from "../config/cli-helpers.js";
import { fakeMachine, silentLogger } from "../support/core-deps.js";
import { removeDir } from "../support/providers/file-support.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  while (roots.length) await removeDir(roots.pop() as string);
});

async function fresh(): Promise<Sandbox> {
  const box = await sandbox();
  roots.push(box.root);
  await mkdir(box.configRepo, { recursive: true });
  // The built-in library is empty, so the update notice never depends on the shipped definitions.
  await mkdir(join(box.root, "empty-builtin"), { recursive: true });
  return box;
}

const builtIn = (box: Sandbox) => join(box.root, "empty-builtin");

/** The `[create-core]` scenarios. Each is the state `watch --once` was run against before the split. */
interface SetupResult {
  env?: PathEnv;
  comments?: () => Promise<readonly string[]>;
  release?: () => Promise<void>;
}

interface Scenario {
  name: string;
  refusal?: WatchRefusal;
  /** Sets up the sandbox; may return the path environment the run uses and what to check after. */
  setup(box: Sandbox): Promise<SetupResult>;
  /** The output lines recorded before the split, as `error:`/`warning:`-prefixed text. */
  expected(box: Sandbox): (string | RegExp)[];
  exitCode: number;
}

const SHA_EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const scenarios: Scenario[] = [
  {
    name: "nothing registered",
    async setup() {
      return {};
    },
    expected: (box) => [`loaded ${join(box.configRepo, "settings.yaml")} (sha256 ${SHA_EMPTY})`],
    exitCode: 0,
  },
  {
    name: "invalid user settings",
    refusal: "invalid_settings",
    async setup(box) {
      await writeFile(join(box.configRepo, "settings.yaml"), "concurrency:\n  global: 0\n");
      return {};
    },
    expected: () => ["error: concurrency.global: must be an integer of at least 1"],
    exitCode: 1,
  },
  {
    name: "unknown user settings key",
    async setup(box) {
      await writeFile(join(box.configRepo, "settings.yaml"), "bogus_key: 1\n");
      return {};
    },
    expected: (box) => [
      "warning: bogus_key: unknown key",
      `loaded ${join(box.configRepo, "settings.yaml")} (sha256 e55fc808e386765da1d1d3ab60c85a06115ed52fca33796c38a2389b56ce72cc)`,
    ],
    exitCode: 0,
  },
  {
    name: "lock held by another watcher",
    refusal: "lock_held",
    async setup(box) {
      const held = await acquireWatchLock(dataDir(box.env), { pid: 4242 });
      expect(held.ok).toBe(true);
      return { release: async () => (held.ok ? held.release() : undefined) };
    },
    expected: (box) => [
      new RegExp(
        `^error: argonyx watch is already running: process 4242 \\(started .+\\) holds ${escapeRe(join(dataDir(box.env), "watch.lock"))}$`,
      ),
    ],
    exitCode: 1,
  },
  {
    name: "config folder inside a registered repository",
    refusal: "config_inside_repo",
    async setup(box) {
      await run(box, ["init"]);
      const repo = await makeRepo(box.root, "app");
      await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"]);
      const [record] = (await readProjectList(box.configRepo)).projects;
      await writeFile(
        join(box.configRepo, "projects.yaml"),
        `projects:\n  - ${JSON.stringify({ ...record, path: box.root })}\n`,
      );
      return {};
    },
    expected: (box) => [
      `error: the config folder ${box.configRepo} is inside the repository ${box.root}; it must be outside every repository and worktree. Move it (argonyx config set-path <dir>) or choose another location`,
    ],
    exitCode: 1,
  },
  {
    name: "invalid project list",
    refusal: "invalid_projects",
    async setup(box) {
      await writeFile(join(box.configRepo, "projects.yaml"), "projects: 5\n");
      return {};
    },
    expected: () => ["error: projects.yaml: projects must be a list"],
    exitCode: 1,
  },
  {
    name: "no config folder",
    refusal: "no_config_folder",
    async setup(box) {
      const env: PathEnv = {
        ...box.env,
        env: { XDG_DATA_HOME: join(box.root, "data"), XDG_STATE_HOME: join(box.root, "state") },
      };
      await writeConfigLocation(env, join(box.root, "gone"));
      return { env };
    },
    expected: (box) => [
      `error: ${configLocationFile(box.env)} names ${join(box.root, "gone")}, which does not exist; restore the folder or run "argonyx config set-path <dir>"`,
    ],
    exitCode: 1,
  },
  {
    name: "a bad-dependency issue is refused with a comment and nothing runs",
    async setup(box) {
      await run(box, ["init"]);
      const repo = await makeRepo(box.root, "app");
      await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"]);
      const [record] = (await readProjectList(box.configRepo)).projects;
      const source = new FileIssueSource({
        dir: join(dataDir(box.env), "issues", record?.project_id as string),
        repoPath: repo,
        logger: silentLogger(),
      });
      const { key } = await source.createIssue({ title: "bad", body: "Dependencies: 12" });
      await source.setMarker(key, "trigger");
      return {
        comments: async () => (await source.getIssue(key))?.comments.map((c) => c.body) ?? [],
      };
    },
    expected: (box) => [
      `loaded ${join(box.configRepo, "settings.yaml")} (sha256 343b64bf4c44081b62f55787dcc1bde74d4680792646e24a6d7edff2c067b2ae)`,
      `loaded ${join(box.configRepo, "projects", "app", "settings.yaml")} (sha256 ${SHA_EMPTY})`,
    ],
    exitCode: 0,
  },
];

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Compares lines, where an expected entry may be a pattern (a line with a timestamp in it). */
function expectLines(actual: readonly string[], expected: readonly (string | RegExp)[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((line, i) => {
    if (typeof line === "string") expect(actual[i]).toBe(line);
    else expect(actual[i]).toMatch(line);
  });
}

/** Runs `argonyx watch --once` through the real program, the way the CLI did before the split. */
async function cliOnce(box: Sandbox, env: PathEnv) {
  const lines: string[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), {
    machine: fakeMachine(),
    logger: silentLogger(),
    pathEnv: env,
    git: gitFake,
    builtInDir: builtIn(box),
    openStore: () => openStore(box.dbFile, { durable: false }),
  });
  program.exitOverride();
  await program.parseAsync(["node", "argonyx", "watch", "--once"]);
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: lines, exitCode };
}

function coreFor(box: Sandbox, env: PathEnv) {
  return createCore({
    pathEnv: env,
    git: gitFake,
    machine: fakeMachine(),
    logger: silentLogger(),
    builtInDir: builtIn(box),
    openStore: () => openStore(box.dbFile, { durable: false }),
  });
}

describe("[create-core] the CLI output and exit code of watch --once do not change", () => {
  for (const scenario of scenarios) {
    test(`[create-core] ${scenario.name}: same lines and exit code as before the split`, async () => {
      const box = await fresh();
      const setup = await scenario.setup(box);
      try {
        const result = await cliOnce(box, setup.env ?? box.env);
        expectLines(result.out, scenario.expected(box));
        expect(result.exitCode).toBe(scenario.exitCode);
        if (setup.comments) {
          const bodies = await setup.comments();
          expect(bodies).toHaveLength(1);
          expect(bodies[0]).toMatch(/argonyx-admission: bad_dependency:/);
        }
      } finally {
        await setup.release?.();
      }
    });
  }
});

describe("[create-core] each refusal is a distinct WatchOutcome reason with the same message", () => {
  for (const scenario of scenarios.filter((s) => s.refusal !== undefined)) {
    test(`[create-core] ${scenario.name} is reported as ${scenario.refusal}`, async () => {
      const box = await fresh();
      const setup = await scenario.setup(box);
      try {
        const outcome = await coreFor(box, setup.env ?? box.env).watch(
          { once: true },
          new AbortController().signal,
          () => {},
        );
        const [expected] = scenario.expected(box);
        expect(outcome.ok).toBe(false);
        if (outcome.ok || expected === undefined) return;
        expect(outcome.reason).toBe(scenario.refusal);
        if (typeof expected === "string") expect(`error: ${outcome.message}`).toBe(expected);
        else expect(`error: ${outcome.message}`).toMatch(expected);
      } finally {
        await setup.release?.();
      }
    });
  }

  test("[create-core] the refusal reasons are all distinct", () => {
    const reasons = scenarios.flatMap((s) => (s.refusal ? [s.refusal] : []));
    expect(new Set(reasons).size).toBe(reasons.length);
    expect(new Set(reasons)).toEqual(
      new Set([
        "no_config_folder",
        "lock_held",
        "invalid_projects",
        "config_inside_repo",
        "invalid_settings",
      ]),
    );
  });
});

describe("[create-core] Core.watch prints nothing and reports through notices", () => {
  test("[create-core] a watch with warnings and settings lines writes nothing to stdout or stderr", async () => {
    const box = await fresh();
    await writeFile(join(box.configRepo, "settings.yaml"), "bogus_key: 1\n");
    const stdout = vi.spyOn(process.stdout, "write");
    const stderr = vi.spyOn(process.stderr, "write");
    const log = vi.spyOn(console, "log");
    const notices: CoreNotice[] = [];
    const outcome = await coreFor(box, box.env).watch(
      { once: true },
      new AbortController().signal,
      (n) => notices.push(n),
    );
    expect(outcome).toEqual({ ok: true });
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(notices).toEqual([
      { level: "warning", code: "settings_warning", message: "bogus_key: unknown key" },
      {
        level: "info",
        code: "settings_loaded",
        message: `loaded ${join(box.configRepo, "settings.yaml")} (sha256 e55fc808e386765da1d1d3ab60c85a06115ed52fca33796c38a2389b56ce72cc)`,
      },
    ]);
  });

  test("[create-core] a watch reads no process environment variable while it runs", async () => {
    const box = await fresh();
    // Built before the trap: the test's own fakes read PATH from the host environment.
    const core = coreFor(box, box.env);
    const original = process.env;
    const reads: string[] = [];
    // The core reads everything from its `PathEnv`; a read of the process environment is a leak.
    process.env = new Proxy(original, {
      get(target, key) {
        if (typeof key === "string") reads.push(key);
        return Reflect.get(target, key);
      },
    });
    try {
      await core.watch({ once: true }, new AbortController().signal, () => {});
    } finally {
      process.env = original;
    }
    expect(reads).toEqual([]);
  });

  test("[create-core] a non-once watch announces it is watching, and a once watch does not", async () => {
    const box = await fresh();
    const stopped = new AbortController();
    stopped.abort();
    const live: CoreNotice[] = [];
    await coreFor(box, box.env).watch({}, stopped.signal, (n) => live.push(n));
    expect(live).toContainEqual({
      level: "info",
      code: "watching",
      message: "watching 0 project(s)",
    });
    const once: CoreNotice[] = [];
    await coreFor(box, box.env).watch({ once: true }, stopped.signal, (n) => once.push(n));
    expect(once.map((n) => n.code)).not.toContain("watching");
  });
});
