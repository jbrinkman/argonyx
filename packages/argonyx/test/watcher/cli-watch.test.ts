import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { buildProgram } from "../../src/cli/main.js";
import { openStore } from "../../src/db/open.js";
import type { Store } from "../../src/db/store.js";
import { dataDir } from "../../src/paths.js";
import { acquireWatchLock } from "../../src/watcher/lock.js";
import { type Sandbox, sandbox } from "../config/cli-helpers.js";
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
async function watchOnce(box: Sandbox) {
  const lines: string[] = [];
  const opened: Store[] = [];
  const closes: ReturnType<typeof vi.fn>[] = [];
  process.exitCode = undefined;
  const program = buildProgram((line) => lines.push(line), {
    pathEnv: box.env,
    git: new FakeGit(),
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

test("invalid user settings exit 1 with the error, before the lock is taken", async () => {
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
