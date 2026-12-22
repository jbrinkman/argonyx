import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { type CoreNotice, createCore } from "../../src/core/create-core.js";
import { openStore } from "../../src/db/open.js";
import { sandbox } from "../config/cli-helpers.js";
import { fakeMachine, silentLogger } from "../support/core-deps.js";
import { FakeGit } from "../support/fake-git.js";
import { removeDir } from "../support/providers/file-support.js";

// The lock is lost the moment it is taken: the holder's `onCompromised` fires during acquire, which
// is the path a watcher takes when another process removes its lock. Mocked so the test is not timed.
vi.mock("../../src/watcher/lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/watcher/lock.js")>();
  return {
    ...actual,
    acquireWatchLock: async (
      _dataDir: string,
      options: { onCompromised?: (error: Error) => void } = {},
    ) => {
      options.onCompromised?.(new Error("the lock file was removed"));
      return { ok: true as const, release: async () => {} };
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await removeDir(roots.pop() as string);
});

test("[create-core] a lock lost while watching is announced as an error notice and reported as lock_lost", async () => {
  const box = await sandbox();
  roots.push(box.root);
  await mkdir(box.configRepo, { recursive: true });
  await mkdir(join(box.root, "empty-builtin"), { recursive: true });
  const notices: CoreNotice[] = [];
  const core = createCore({
    pathEnv: box.env,
    git: new FakeGit(),
    machine: fakeMachine(),
    logger: silentLogger(),
    builtInDir: join(box.root, "empty-builtin"),
    openStore: () => openStore(box.dbFile, { durable: false }),
  });
  const outcome = await core.watch({ once: true }, new AbortController().signal, (n) =>
    notices.push(n),
  );
  const message = "lost the watch lock (the lock file was removed); shutting down";
  expect(outcome).toEqual({ ok: false, reason: "lock_lost", message });
  expect(notices).toContainEqual({ level: "error", code: "lock_lost", message });
});
