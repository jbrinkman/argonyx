import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { stringify } from "yaml";
import { buildProgram } from "../../src/cli/main.js";
import { readProjectList } from "../../src/config/registry.js";
import { openStore } from "../../src/db/open.js";
import type { Store } from "../../src/db/store.js";
import { dataDir } from "../../src/paths.js";
import { acquireWatchLock } from "../../src/watcher/lock.js";
import { makeRepo, run, type Sandbox, sandbox } from "../config/cli-helpers.js";
import { fakeMachine, silentLogger } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { removeDir } from "../support/providers/file-support.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) await removeDir(roots.pop() as string);
});

async function setup() {
  const box = await sandbox();
  roots.push(box.root);
  await mkdir(box.configRepo, { recursive: true });
  return box;
}

/** Runs `argonyx watch --once` through the real program, with the fake git and a spied store. */
async function watchOnce(box: Sandbox, builtInDir?: string) {
  const lines: string[] = [];
  const opened: Store[] = [];
  const closes: ReturnType<typeof vi.fn>[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), {
    machine: fakeMachine(),
    logger: silentLogger(),
    pathEnv: box.env,
    git: new FakeGit(),
    ...(builtInDir ? { builtInDir } : {}),
    openStore: () => {
      const store = openStore(box.dbFile, { durable: false });
      const close = vi.fn(store.close);
      closes.push(close);
      const spied = { ...store, close };
      opened.push(spied);
      return spied;
    },
  });
  program.exitOverride();
  await program.parseAsync(["node", "argonyx", "watch", "--once"]);
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: lines.join("\n"), exitCode, opened, closes };
}

test("watch --once with nothing registered exits 0, closes the store, and releases the lock", async () => {
  const box = await setup();
  const result = await watchOnce(box);
  expect(result.exitCode).toBe(0);
  expect(result.closes).toHaveLength(1);
  expect(result.closes[0]).toHaveBeenCalledTimes(1);
  const again = await acquireWatchLock(dataDir(box.env));
  expect(again.ok).toBe(true);
  if (again.ok) await again.release();
});

test("a second watcher exits 1 with an already running message and never opens the store", async () => {
  const box = await setup();
  const held = await acquireWatchLock(dataDir(box.env), { pid: 4242 });
  expect(held.ok).toBe(true);
  const result = await watchOnce(box);
  expect(result.exitCode).toBe(1);
  expect(result.out).toContain("already running");
  expect(result.out).toContain("4242");
  expect(result.opened).toHaveLength(0);
  if (held.ok) await held.release();
});

test("a held watch lock is reported before any settings or library are read (vibe-arg-18 D12)", async () => {
  const box = await setup();
  await writeFile(join(box.configRepo, "settings.yaml"), "concurrency:\n  global: 0\n");
  const held = await acquireWatchLock(dataDir(box.env), { pid: 4242 });
  expect(held.ok).toBe(true);
  const result = await watchOnce(box);
  expect(result.exitCode).toBe(1);
  expect(result.out).toContain("already running");
  expect(result.out).not.toContain("concurrency");
  if (held.ok) await held.release();
});

test("invalid user settings exit 1 with the error and release the lock the watcher took first", async () => {
  const box = await setup();
  await writeFile(join(box.configRepo, "settings.yaml"), "concurrency:\n  global: 0\n");
  const result = await watchOnce(box);
  expect(result.exitCode).toBe(1);
  expect(result.out).toContain("error:");
  expect(result.out).toContain("concurrency");
  expect(result.opened).toHaveLength(0);
  const free = await acquireWatchLock(dataDir(box.env));
  expect(free.ok).toBe(true);
  if (free.ok) await free.release();
});

test("watch refuses a config folder inside a registered repository and takes nothing", async () => {
  const box = await setup();
  expect((await run(box, ["init"])).exitCode).toBe(0);
  const repo = await makeRepo(box.root, "app");
  expect(
    (await run(box, ["project", "add", repo, "--provider", "file", "--alias", "app"])).exitCode,
  ).toBe(0);
  // The registered repository now sits above the config folder.
  const [record] = (await readProjectList(box.configRepo)).projects;
  const file = join(box.configRepo, "projects.yaml");
  await writeFile(file, stringify({ projects: [{ ...record, path: box.root }] }));
  const result = await watchOnce(box);
  expect(result.exitCode).toBe(1);
  expect(result.out).toContain(box.configRepo);
  expect(result.out).toMatch(/outside/);
  expect(result.opened).toHaveLength(0);
  const free = await acquireWatchLock(dataDir(box.env));
  expect(free.ok).toBe(true);
  if (free.ok) await free.release();
});

async function builtInLibrary(root: string): Promise<string> {
  const dir = join(root, "builtin");
  await mkdir(join(dir, "agents", "alpha"), { recursive: true });
  await writeFile(join(dir, "library.yaml"), "schema_version: 1\n");
  await writeFile(
    join(dir, "agents", "alpha", "agent.md"),
    "---\nname: alpha\ndescription: a\ntier: build\ntools: [read]\n---\nYou are alpha.\n",
  );
  return dir;
}

async function filesOf(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
      const next = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(next);
      else out[next] = await readFile(join(dir, next), "utf8");
    }
  };
  await walk("");
  return out;
}

test("[library-at-start] prints one line with the number of definitions that have updates, and nothing when there are none, and never changes a file", async () => {
  const box = await sandbox();
  roots.push(box.root);
  const builtIn = await builtInLibrary(box.root);
  expect((await run(box, ["init"], undefined, { builtInDir: builtIn })).exitCode).toBe(0);
  const quiet = await watchOnce(box, builtIn);
  expect(quiet.exitCode).toBe(0);
  expect(quiet.out).not.toMatch(/have updates/);

  // The built-in changes upstream, and a new one appears.
  await writeFile(
    join(builtIn, "agents", "alpha", "agent.md"),
    "---\nname: alpha\ndescription: a\ntier: build\ntools: [read]\n---\nYou are better alpha.\n",
  );
  await mkdir(join(builtIn, "agents", "beta"), { recursive: true });
  await writeFile(
    join(builtIn, "agents", "beta", "agent.md"),
    "---\nname: beta\ndescription: b\ntier: build\ntools: [read]\n---\nYou are beta.\n",
  );
  const before = await filesOf(box.configRepo);
  const noisy = await watchOnce(box, builtIn);
  const notices = noisy.out.split("\n").filter((l) => /have updates/.test(l));
  expect(notices).toEqual(["2 definitions have updates; run argonyx update list"]);
  expect(await filesOf(box.configRepo)).toEqual(before);
});

test("[settings-at-start] the watcher prints each settings file it loaded with its hash", async () => {
  const box = await setup();
  await writeFile(join(box.configRepo, "settings.yaml"), "# mine\n");
  const { out } = await watchOnce(box);
  expect(out).toMatch(/loaded .*settings\.yaml \(sha256 [0-9a-f]{64}\)/);
});
